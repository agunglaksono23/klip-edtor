import type {
  AiEditDirection,
  CampaignBrief,
  CueSheetItem,
  MediaAsset,
  SequenceProject,
  SubtitleSegment,
} from '../../types/clip';
import {
  buildSequenceSlots,
  inferAssetCategory,
} from '../../utils/briefEngine';
import {
  offsetSubtitleSegments,
  sliceAndOffsetSubtitles,
  type RawTimedSubtitle,
} from '../../utils/audioTools';
import { sanitizeAiCueSheet, snapCueSheetToTranscriptBoundaries } from '../../utils/cueSheetEngine';
import {
  chunkSubtitlesForViral,
  cleanSequentialDuplicateSubtitles,
  readJsonSafe,
  scrubBannedWords,
} from '../../utils/overlayStyles';
import { sanitizeAiEditDirection } from '../../utils/viralStyles';
import { trackSubjectKeyframesInClip } from '../../utils/faceTracker';
import { detectBgmBeats, snapClipsToBeats } from '../../utils/beatDetector';
import { parseMasterBrief } from '../brief/briefIntelligence';
import { buildCreativeDirection } from '../director/creativeDirector';
import {
  buildMasterEDL,
  generateTimelineProject,
  optimizeEDL,
  recalcEDLSequenceTimes,
} from '../editing/masterEDL';
import {
  analyzeAllAssets,
  buildAssetScanBatches,
  buildTranscriptHintForBatch,
  prepareStoryboardBatchPayload,
  type ScanBatchPayloadItem,
} from '../media/mediaAnalyzer';
import { buildSemanticAssetIndex } from '../media/semanticAssetAnalyzer';
import { buildPublicationPackage } from '../publication/publicationPackage';
import { critiqueRenderedVideo } from '../quality/videoCritic';
import { executeValidatedRender } from '../rendering/renderOrchestrator';
import { runSelfRevisionLoop } from '../revision/selfRevisionEngine';
import { planBestStory } from '../storytelling/storyIntelligence';
import { ProductionProgressBus } from './productionProgress';
import {
  classifyProductionError,
  throwIfAborted,
  withRetryBackoff,
} from './productionRecovery';
import {
  computeAssetsSignature,
  computeBriefSignatureFull,
  createInitialJobState,
  finalizeJobState,
  markStageComplete,
  markStageStart,
  persistJobState,
} from './productionState';
import {
  extractAIMetaFromResponse,
  summarizeAIUsage,
  type AIUsageRecord,
} from '../ai/aiTaskRouter';
import {
  detectDeviceCapabilities,
  resolveRenderProfileSettings,
} from '../capabilities/deviceCapabilities';
import type {
  AssetAnalysisResult,
  MasterEDL,
  ProcessingProvenance,
  ProductionBriefSpec,
  ProductionJobState,
  ProductionLogEntry,
  ProductionRunResult,
  QCFinding,
  RenderExecutionResult,
  RenderProfileFps,
  RenderProfileResolution,
  RenderQualityProfile,
  SemanticAssetIndex,
  StoryPlan,
} from '../types';

export interface ScanBatchResponse {
  overallSummary?: string;
  storyArc?: string;
  suggestedHook?: string;
  hookOptions?: string[];
  suggestedCaption?: string;
  cueSheet?: CueSheetItem[];
  editDirection?: Partial<AiEditDirection>;
  assets?: Array<{
    id: string;
    category?: MediaAsset['category'];
    hasBakedSubtitles?: boolean;
    visualSummary?: string;
    orderRank?: number;
    matchesBrief?: boolean;
    briefNote?: string;
  }>;
}

export interface ProductionAdapters {
  parseBriefWithAi?: (chunkText: string, signal?: AbortSignal) => Promise<Partial<CampaignBrief>>;
  transcribeClip?: (
    asset: MediaAsset,
    wavBase64: string,
    mimeType: string,
    durationSec: number,
    brief: CampaignBrief,
    signal?: AbortSignal
  ) => Promise<RawTimedSubtitle[]>;
  scanAssetsBatch?: (
    payload: {
      brief: CampaignBrief;
      assets: ScanBatchPayloadItem[];
      transcriptHint?: string;
    },
    signal?: AbortSignal
  ) => Promise<ScanBatchResponse>;
  renderSequence?: (
    project: SequenceProject,
    assets: MediaAsset[],
    opts: {
      resolution: RenderProfileResolution;
      fps: RenderProfileFps;
      normalizeLoudness: boolean;
      previewCanvas?: HTMLCanvasElement | null;
      signal?: AbortSignal;
      onProgress?: (pct: number, message: string) => void;
    }
  ) => Promise<RenderExecutionResult>;
  critiqueFrames?: (payload: {
    briefSummary: string;
    hookText: string;
    caption: string;
    durationSec: number;
    framesBase64: string[];
  }) => Promise<Array<Partial<QCFinding>>>;
}

export interface RunAutonomousProductionInput {
  brief: CampaignBrief;
  assets: MediaAsset[];
  baseProject: SequenceProject;
  aiEnabled: boolean;
  shouldRender: boolean;
  qualityProfile?: RenderQualityProfile;
  resolution?: RenderProfileResolution;
  fps?: RenderProfileFps;
  maxRevisions?: number;
  preferredCandidateId?: string;
  startFromStage?: 'planning_story' | 'building_edl' | 'rendering';
  previousResult?: ProductionRunResult | null;
  previewCanvas?: HTMLCanvasElement | null;
  transcriptCache?: Map<string, RawTimedSubtitle[]>;
  signal?: AbortSignal;
  progressBus?: ProductionProgressBus;
  onJobUpdate?: (job: ProductionJobState) => void;
  adapters?: ProductionAdapters;
}

/**
 * Default browser adapters calling existing Express/Vercel server routes.
 * NOTE: Strictly respects Source Policy — NEVER triggers Google Search trend
 * research or injects external web trends during autonomous production.
 */
/**
 * Builds the exact HTTP payload contract expected by `/api/analyze-brief`
 * so the server reliably triggers the 3-tier `isSubtitleOnly` pipeline
 * (`gemini-3.5-transcribe` -> `gemini-helium` -> `gemini-3.5-flash-lite`).
 */
export function buildTranscribeRequestPayload(input: {
  assetName: string;
  wavBase64: string;
  mimeType: string;
  durationSec: number;
  brief: CampaignBrief;
}) {
  return {
    brief: input.brief,
    audioBase64: input.wavBase64,
    audioMimeType: input.mimeType,
    durationSeconds: Math.max(0.5, Number(input.durationSec) || 0.5),
    niche: input.brief.mode,
    sourceTitle: input.assetName,
    subtitleOnly: true as const,
  };
}

export function createDefaultBrowserAdapters(
  onUsage?: (record: AIUsageRecord) => void
): ProductionAdapters {
  return {
    parseBriefWithAi: async (chunkText, signal) => {
      const res = await fetch('/api/parse-brief', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rawBrief: chunkText }),
        signal,
      });
      const json = await readJsonSafe<Record<string, unknown>>(res);
      if (!json.ok || !json.data) throw new Error(String(json.error || `HTTP ${res.status}`));
      const rec = extractAIMetaFromResponse(json.data, 'brief_parsing', 'text_reasoning', 'parsing_brief');
      if (rec) onUsage?.(rec);
      const parsed = (json.data.brief ?? json.data) as Partial<CampaignBrief>;
      return parsed;
    },

    transcribeClip: async (asset, wavBase64, mimeType, durationSec, brief, signal) => {
      const res = await fetch('/api/analyze-brief', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          buildTranscribeRequestPayload({
            assetName: asset.name,
            wavBase64,
            mimeType,
            durationSec,
            brief,
          })
        ),
        signal,
      });
      const json = await readJsonSafe<
        {
          subtitles?: RawTimedSubtitle[];
          clips?: Array<{ subtitles?: RawTimedSubtitle[] }>;
          error?: string;
        } & Record<string, unknown>
      >(res);
      if (!json.ok || !json.data) throw new Error(json.error || `HTTP ${res.status}`);
      const rec = extractAIMetaFromResponse(
        json.data,
        'transcript_extraction',
        'audio_transcript',
        'analyzing_assets'
      );
      if (rec) onUsage?.(rec);
      const rawSubs = Array.isArray(json.data.subtitles)
        ? json.data.subtitles
        : json.data.clips?.[0]?.subtitles;
      if (!Array.isArray(rawSubs)) return [];
      return rawSubs
        .map((s) => ({
          start: Math.max(0, Number(s.start) || 0),
          end: Math.max((Number(s.start) || 0) + 0.25, Number(s.end) || 0.5),
          text: String(s.text || '').trim(),
          highlightWord: s.highlightWord ? String(s.highlightWord) : undefined,
        }))
        .filter((s) => s.text.length > 0);
    },

    scanAssetsBatch: async (payload, signal) => {
      const res = await fetch('/api/scan-assets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal,
      });
      const json = await readJsonSafe<ScanBatchResponse & { error?: string } & Record<string, unknown>>(res);
      if (!json.ok || !json.data) throw new Error(json.error || `HTTP ${res.status}`);
      const rec = extractAIMetaFromResponse(
        json.data,
        'vision_scene_analysis',
        'storyboard_vision',
        'understanding_scenes'
      );
      if (rec) onUsage?.(rec);
      return json.data;
    },

    renderSequence: async (project, assets, opts) => {
      return executeValidatedRender(project, assets, {
        resolution: opts.resolution,
        fps: opts.fps,
        normalizeLoudness: opts.normalizeLoudness,
        previewCanvas: opts.previewCanvas,
        sampleFramesForAi: true,
        signal: opts.signal,
        onProgress: (p, engine) => {
          opts.onProgress?.(p.percent, `[${engine === 'webcodecs' ? 'MP4' : 'WebM'}] ${p.currentClipTitle}`);
        },
      });
    },

    critiqueFrames: async (payload) => {
      const res = await fetch('/api/critique-render', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await readJsonSafe<{ findings?: Array<Partial<QCFinding>>; error?: string } & Record<string, unknown>>(res);
      if (!json.ok || !json.data) throw new Error(json.error || `HTTP ${res.status}`);
      const rec = extractAIMetaFromResponse(
        json.data,
        'render_critique',
        'keyframe_vision',
        'inspecting'
      );
      if (rec) onUsage?.(rec);
      return Array.isArray(json.data.findings) ? json.data.findings : [];
    },
  };
}

function mergeSubtitleRowsForEDL(
  edl: MasterEDL,
  analysisMap: Map<string, AssetAnalysisResult>,
  bannedWords: string[]
): SubtitleSegment[] {
  const combined: RawTimedSubtitle[] = [];
  for (const item of edl.items) {
    if (item.category === 'bumper') continue;
    const rows = analysisMap.get(item.assetId)?.transcriptRows ?? [];
    if (rows.length === 0) continue;
    const sliced = sliceAndOffsetSubtitles(
      rows,
      item.sourceStart,
      item.sourceEnd,
      item.seqStart,
      item.seqEnd,
      item.speed
    );
    combined.push(...sliced);
  }
  if (combined.length === 0) return [];
  const rawSegments: SubtitleSegment[] = combined
    .map((r, idx) => ({
      id: `sub-auto-${idx}-${Date.now()}`,
      start: Number(r.start.toFixed(2)),
      end: Number(Math.min(edl.bodyDurationSec, Math.max(r.start + 0.3, r.end)).toFixed(2)),
      text: scrubBannedWords(r.text, bannedWords).clean,
      highlightWord: r.highlightWord,
    }))
    .filter((s) => s.text.length > 0 && s.start < edl.bodyDurationSec - 0.12);

  const deduped = cleanSequentialDuplicateSubtitles(rawSegments);
  return chunkSubtitlesForViral(deduped, 3);
}

/**
 * Full 10-Engine Autonomous AI Video Production Orchestrator:
 *   ONE BRIEF + USER-UPLOADED MATERIALS
 *     → MASTER BRIEF INTELLIGENCE (01)
 *     → MEDIA INTELLIGENCE (02)
 *     → SEMANTIC ASSET INTELLIGENCE (03, batched >12 assets)
 *     → STORY INTELLIGENCE (04, multi-candidate scoring)
 *     → AI CREATIVE DIRECTOR (05)
 *     → MASTER EDL & EDITING (06)
 *     → RENDER & VALIDATION (07)
 *     → AI VIDEO CRITIC & QC (08)
 *     → SELF-REVISION LOOP (09, max 3 cycles)
 *     → PUBLICATION PACKAGE (10)
 */
export async function runAutonomousProduction(
  input: RunAutonomousProductionInput
): Promise<ProductionRunResult> {
  const bus = input.progressBus ?? new ProductionProgressBus();
  const aiUsage: AIUsageRecord[] = [];
  const logs: ProductionLogEntry[] = [];
  const addLog = (
    stage: ProductionLogEntry['stage'],
    message: string,
    opts: { level?: ProductionLogEntry['level']; provenance?: ProcessingProvenance; model?: string; latencyMs?: number } = {}
  ) => {
    const entry: ProductionLogEntry = {
      id: `log-${Date.now()}-${logs.length + 1}`,
      timestamp: Date.now(),
      level: opts.level ?? 'info',
      stage,
      message,
      provenance: opts.provenance,
      model: opts.model,
      latencyMs: opts.latencyMs,
    };
    logs.push(entry);
    if (logs.length > 160) logs.splice(0, logs.length - 160);
  };

  const adapters =
    input.adapters ??
    createDefaultBrowserAdapters((rec) => {
      aiUsage.push(rec);
      addLog(
        (rec.stage as ProductionLogEntry['stage']) || 'system',
        `AI call ${rec.task} → ${rec.model}${rec.usedFallback ? ` (fallback${rec.fallbackReason ? `: ${rec.fallbackReason}` : ''})` : ''} (${rec.latencyMs}ms)`,
        { provenance: rec.usedFallback ? 'fallback' : 'ai', model: rec.model, latencyMs: rec.latencyMs }
      );
    });

  const deviceCapabilities = await detectDeviceCapabilities(input.aiEnabled);
  const qualityProfile: RenderQualityProfile =
    input.qualityProfile ?? deviceCapabilities.recommendedRenderProfile;
  const resolvedProfile = resolveRenderProfileSettings(qualityProfile, deviceCapabilities);
  const maxRevisions = Math.max(0, Math.min(3, input.maxRevisions ?? 3));
  const resolution: RenderProfileResolution = input.resolution ?? resolvedProfile.resolution;
  const fps: RenderProfileFps = input.fps ?? resolvedProfile.fps;
  const transcriptCache = input.transcriptCache ?? new Map<string, RawTimedSubtitle[]>();

  const prev = input.previousResult ?? null;
  const canReuseAnalysis =
    Boolean(prev) &&
    (input.startFromStage === 'planning_story' ||
      input.startFromStage === 'building_edl' ||
      input.startFromStage === 'rendering');
  const canReuseStory =
    Boolean(prev) &&
    (input.startFromStage === 'building_edl' || input.startFromStage === 'rendering');

  let job = createInitialJobState(input.baseProject.id, maxRevisions);
  const syncJob = (next: ProductionJobState) => {
    job = { ...next, logs: [...logs] };
    persistJobState(job);
    input.onJobUpdate?.(job);
  };
  const emit = (
    stage: NonNullable<ProductionJobState['currentStage']>,
    operation: string,
    extra: {
      assetName?: string;
      completedUnits?: number;
      totalUnits?: number;
      stageProgress?: number;
      provenance?: ProcessingProvenance;
      warning?: string;
    } = {}
  ) => {
    const ev = bus.emit({
      jobId: job.jobId,
      status: stage,
      stage,
      operation,
      ...extra,
    });
    if (extra.warning) {
      addLog(stage, extra.warning, { level: 'warning', provenance: extra.provenance });
    }
    syncJob({
      ...job,
      status: stage,
      currentStage: stage,
      currentOperation: operation,
      currentAssetName: extra.assetName ?? job.currentAssetName,
      stageProgress: ev.stageProgress,
      warnings: extra.warning ? Array.from(new Set([...job.warnings, extra.warning])) : job.warnings,
      updatedAt: Date.now(),
    });
  };

  addLog(
    'system',
    `Strategi eksekusi: ${deviceCapabilities.executionStrategyLabel} · Profil render ${qualityProfile} (${resolution}p @ ${fps}fps).`,
    { provenance: input.aiEnabled ? 'hybrid' : 'deterministic' }
  );

  let activeStage: NonNullable<ProductionJobState['currentStage']> = 'ingesting';

  try {
    // ========================================================================
    // STAGE 0: INGEST & VALIDATION
    // ========================================================================
    activeStage = 'ingesting';
    syncJob(markStageStart(job, 'ingesting', 'Memeriksa bahan video & konfigurasi...'));
    throwIfAborted(input.signal, 'ingesting');

    const videoAssets = input.assets.filter((a) => a.kind === 'video');
    if (videoAssets.length === 0) {
      throw new Error('Upload minimal 1 video terlebih dahulu sebelum menjalankan produksi otomatis.');
    }

    syncJob({
      ...markStageComplete(
        job,
        'ingesting',
        'done',
        `${videoAssets.length} video & ${input.assets.length - videoAssets.length} audio siap diproses.`,
        'deterministic'
      ),
      briefSignature: computeBriefSignatureFull(input.brief),
      assetsSignature: computeAssetsSignature(input.assets),
    });

    // ========================================================================
    // ENGINE 01–03: MASTER BRIEF, MEDIA & SEMANTIC ANALYSIS (or cached reuse)
    // ========================================================================
    let briefSpec: ProductionBriefSpec;
    let finalAnalyses: AssetAnalysisResult[];
    let analysisMap: Map<string, AssetAnalysisResult>;
    let updatedAssets: MediaAsset[];
    let semanticIndex: SemanticAssetIndex;
    const scanHookOptions: string[] = [];
    let scanPreferredHook = '';
    let scanStoryArc = '';
    let scanCaption = '';
    let scanDirectionRaw: Partial<AiEditDirection> | null = null;
    let sceneProvenance: ProcessingProvenance = 'deterministic';

    if (canReuseAnalysis && prev) {
      briefSpec = prev.briefSpec;
      finalAnalyses = prev.assetAnalyses;
      analysisMap = new Map(finalAnalyses.map((a) => [a.assetId, a]));
      updatedAssets = prev.updatedAssets;
      semanticIndex = prev.semanticIndex;
      sceneProvenance = semanticIndex.builtWith;
      scanPreferredHook = prev.storyPlan.selected.hookText;
      scanStoryArc = prev.storyPlan.selected.storyArc;
      scanCaption = prev.masterEDL.caption;
      addLog('system', `Menggunakan ulang cache analisa Brief & ${finalAnalyses.length} media (mulai dari tahap ${input.startFromStage}).`, { provenance: sceneProvenance });
      syncJob(markStageComplete(job, 'parsing_brief', 'skipped', 'Menggunakan hasil Master Brief sebelumnya (cached).', briefSpec.parsedWith));
      syncJob(markStageComplete(job, 'analyzing_assets', 'skipped', `Cache ${finalAnalyses.length} media dipakai ulang.`, 'deterministic'));
      syncJob(markStageComplete(job, 'understanding_scenes', 'skipped', `Cache ${semanticIndex.moments.length} momen dipakai ulang.`, sceneProvenance));
    } else {
      // ENGINE 01: MASTER BRIEF INTELLIGENCE
      activeStage = 'parsing_brief';
      syncJob(markStageStart(job, 'parsing_brief', 'Mengurai seluruh aturan & konflik master brief...'));
      throwIfAborted(input.signal, 'parsing_brief');

      briefSpec = await parseMasterBrief(input.brief, {
        aiEnabled: input.aiEnabled,
        aiParser: adapters.parseBriefWithAi,
        assets: input.assets,
        signal: input.signal,
        onProgress: (done, total, prov) => {
          emit('parsing_brief', `Mengurai segmen brief ${done}/${total}`, {
            completedUnits: done,
            totalUnits: total,
            provenance: prov,
          });
        },
      });

      const briefStatus =
        briefSpec.conflicts.some((c) => !c.resolvedAutomatically) ||
        briefSpec.missingRequiredMaterials.length > 0
          ? 'warning'
          : 'done';
      if (briefSpec.coverageWarnings.length > 0) {
        syncJob({
          ...job,
          warnings: Array.from(new Set([...job.warnings, ...briefSpec.coverageWarnings])),
        });
      }
      addLog('parsing_brief', `Genre terdeteksi: ${briefSpec.detectedGenre ?? briefSpec.mode} · ${briefSpec.rules.filter((r) => r.mandatory).length} aturan wajib.`, { provenance: briefSpec.parsedWith });
      syncJob(
        markStageComplete(
          job,
          'parsing_brief',
          briefStatus,
          `Genre: ${briefSpec.detectedGenre ?? briefSpec.mode} · ${briefSpec.rules.filter((r) => r.mandatory).length} aturan wajib (${briefSpec.chunkCount} segmen).`,
          briefSpec.parsedWith
        )
      );

      // ENGINE 02: MEDIA INTELLIGENCE
      activeStage = 'analyzing_assets';
      syncJob(
        markStageStart(
          job,
          'analyzing_assets',
          `Menganalisa audio, puncak energi & metadata ${input.assets.length} file...`
        )
      );
      throwIfAborted(input.signal, 'analyzing_assets');

      const assetAnalyses = await analyzeAllAssets(input.assets, {
        brief: briefSpec.normalizedBrief,
        aiEnabled: input.aiEnabled,
        concurrency: 2,
        signal: input.signal,
        transcriptCache,
        transcribeClip: adapters.transcribeClip,
        onProgress: (done, total, assetName, operation, prov) => {
          emit('analyzing_assets', operation, {
            assetName,
            completedUnits: done,
            totalUnits: total,
            provenance: prov,
          });
        },
      });

      analysisMap = new Map(assetAnalyses.map((a) => [a.assetId, a]));
      const anyAiTranscript = assetAnalyses.some((a) => a.transcriptSource === 'ai');
      const mediaProv: ProcessingProvenance = anyAiTranscript ? 'hybrid' : 'deterministic';
      addLog('analyzing_assets', `${assetAnalyses.length} file selesai dianalisa (${assetAnalyses.filter((a) => a.transcriptRows.length > 0).length} memiliki dialog).`, { provenance: mediaProv });
      syncJob(
        markStageComplete(
          job,
          'analyzing_assets',
          'done',
          `${assetAnalyses.length} file dianalisa (${assetAnalyses.filter((a) => a.transcriptRows.length > 0).length} memiliki transkrip dialog).`,
          mediaProv
        )
      );

      // ENGINE 03: SEMANTIC ASSET INTELLIGENCE
      activeStage = 'understanding_scenes';
      syncJob(
        markStageStart(
          job,
          'understanding_scenes',
          `Memahami adegan & kategori dari ${videoAssets.length} video secara bertahap...`
        )
      );
      throwIfAborted(input.signal, 'understanding_scenes');

      for (const an of analysisMap.values()) {
        if (an.warnings && an.warnings.length > 0) {
          for (const w of an.warnings) {
            emit('analyzing_assets', w, { warning: w, provenance: an.provenance });
          }
        }
      }

      updatedAssets = input.assets.map((asset) => {
        const an = analysisMap.get(asset.id);
        if (!an) return asset;
        return {
          ...asset,
          category: asset.category !== 'other' ? asset.category : an.inferredCategory,
        };
      });

      const updatedVideos = updatedAssets.filter((a) => a.kind === 'video');
      const batches = buildAssetScanBatches(updatedVideos, 6);
      const mergedAiCueItems: CueSheetItem[] = [];

      if (input.aiEnabled && adapters.scanAssetsBatch && batches.length > 0) {
        let anyBatchSuccess = false;
        let anyBatchFail = false;

        for (let bIdx = 0; bIdx < batches.length; bIdx++) {
          throwIfAborted(input.signal, 'understanding_scenes');
          const batch = batches[bIdx];
          emit(
            'understanding_scenes',
            `Memindai storyboard contact sheet batch ${bIdx + 1}/${batches.length} (${batch.length} video)`,
            {
              completedUnits: bIdx,
              totalUnits: batches.length,
              provenance: 'ai',
            }
          );

          try {
            const payloadAssets = await prepareStoryboardBatchPayload(
              batch,
              analysisMap,
              3_600_000,
              input.signal
            );
            const transcriptHint = buildTranscriptHintForBatch(batch, analysisMap, 2800);
            const { value: scanRes } = await withRetryBackoff(
              () =>
                adapters.scanAssetsBatch!(
                  {
                    brief: briefSpec.normalizedBrief,
                    assets: payloadAssets,
                    transcriptHint: transcriptHint || undefined,
                  },
                  input.signal
                ),
              {
                maxRetries: 1,
                baseDelayMs: 900,
                signal: input.signal,
                stage: 'understanding_scenes',
              }
            );

            anyBatchSuccess = true;
            if (Array.isArray(scanRes.assets)) {
              const byId = new Map(scanRes.assets.map((x) => [x.id, x]));
              updatedAssets = updatedAssets.map((a) => {
                const hit = byId.get(a.id);
                if (!hit) return a;
                const safeCat = hit.category ?? inferAssetCategory(a.name, a.kind);
                const prevAn = analysisMap.get(a.id);
                if (prevAn) {
                  analysisMap.set(a.id, {
                    ...prevAn,
                    inferredCategory: safeCat,
                    categoryConfidence: 0.9,
                    visualSummary: hit.visualSummary || prevAn.visualSummary,
                    matchesBrief: hit.matchesBrief ?? true,
                    briefNote: hit.briefNote,
                    aiOrderRank: hit.orderRank ?? prevAn.aiOrderRank,
                    provenance: 'ai',
                  });
                }
                return {
                  ...a,
                  category: safeCat,
                  hasBakedSubtitles: Boolean(hit.hasBakedSubtitles),
                  visualSummary: hit.visualSummary || a.visualSummary,
                  aiOrderRank: hit.orderRank ?? a.aiOrderRank,
                  matchesBrief: hit.matchesBrief ?? true,
                  briefNote: hit.briefNote,
                  aiScanned: true,
                };
              });
            }

            if (Array.isArray(scanRes.cueSheet) && scanRes.cueSheet.length > 0) {
              const cleanCues = sanitizeAiCueSheet(
                scanRes.cueSheet,
                updatedAssets,
                briefSpec.normalizedBrief
              );
              mergedAiCueItems.push(...cleanCues);
            }

            if (Array.isArray(scanRes.hookOptions)) {
              scanHookOptions.push(...scanRes.hookOptions.filter((h) => typeof h === 'string' && h.trim()));
            }
            const nextHook = scanRes.suggestedHook?.trim() || '';
            if (nextHook && (!scanPreferredHook || nextHook.length > scanPreferredHook.length + 4)) {
              scanPreferredHook = nextHook;
            }
            const nextArc = scanRes.storyArc?.trim() || '';
            if (nextArc && (!scanStoryArc || nextArc.length > scanStoryArc.length)) {
              scanStoryArc = nextArc;
            }
            const nextCaption = scanRes.suggestedCaption?.trim() || '';
            if (nextCaption && (!scanCaption || nextCaption.length > scanCaption.length)) {
              scanCaption = nextCaption;
            }
            if (scanRes.editDirection) {
              const incomingNoteLen = String((scanRes.editDirection as Record<string, unknown>).directorNote ?? '').length;
              const currentNoteLen = scanDirectionRaw
                ? String((scanDirectionRaw as Record<string, unknown>).directorNote ?? '').length
                : -1;
              if (!scanDirectionRaw || incomingNoteLen > currentNoteLen) {
                scanDirectionRaw = scanRes.editDirection;
              }
            }
          } catch (err) {
            if (err instanceof Error && err.name === 'AbortError') throw err;
            anyBatchFail = true;
            const warnMsg = `Batch AI Vision ${bIdx + 1}/${batches.length} gagal (${err instanceof Error ? err.message.slice(0, 80) : 'error'}) — memakai analisa lokal untuk batch ini.`;
            emit('understanding_scenes', warnMsg, { warning: warnMsg, provenance: 'fallback' });
          }
        }

        sceneProvenance =
          anyBatchSuccess && !anyBatchFail
            ? 'hybrid'
            : anyBatchSuccess
              ? 'fallback'
              : anyBatchFail
                ? 'fallback'
                : 'deterministic';
      }

      const allTranscripts = updatedVideos
        .map((v) => ({
          assetId: v.id,
          rows: analysisMap.get(v.id)?.transcriptRows ?? [],
        }))
        .filter((x) => x.rows.length > 0);
      const snappedAiCues =
        allTranscripts.length > 0 && mergedAiCueItems.length > 0
          ? snapCueSheetToTranscriptBoundaries(
              mergedAiCueItems,
              new Map(allTranscripts.map((x) => [x.assetId, x.rows])),
              updatedAssets,
              briefSpec.normalizedBrief
            )
          : mergedAiCueItems;

      finalAnalyses = Array.from(analysisMap.values());
      semanticIndex = buildSemanticAssetIndex(
        updatedAssets,
        finalAnalyses,
        snappedAiCues,
        briefSpec.normalizedBrief,
        sceneProvenance
      );

      addLog('understanding_scenes', `${semanticIndex.moments.length} momen terpetakan (${semanticIndex.duplicates.length} grup duplikat).`, { provenance: sceneProvenance });
      syncJob(
        markStageComplete(
          job,
          'understanding_scenes',
          sceneProvenance === 'fallback' ? 'warning' : 'done',
          `${semanticIndex.moments.length} momen terpetakan (${semanticIndex.duplicates.length} grup duplikat terdeteksi).`,
          sceneProvenance
        )
      );
    }

    // ========================================================================
    // ENGINE 04 & 05: STORY INTELLIGENCE & AI CREATIVE DIRECTOR
    // ========================================================================
    let storyPlan: StoryPlan;
    let direction;

    if (canReuseStory && prev) {
      storyPlan = prev.storyPlan;
      direction = prev.direction;
      syncJob(markStageComplete(job, 'planning_story', 'skipped', `Alur "${storyPlan.selected.title}" dipakai ulang.`, storyPlan.builtWith));
      syncJob(markStageComplete(job, 'directing', 'skipped', `Arahan kreatif "${direction.styleId}" dipakai ulang.`, direction.provenance));
    } else {
      activeStage = 'planning_story';
      syncJob(markStageStart(job, 'planning_story', 'Menyusun & menilai beberapa opsi alur cerita...'));
      throwIfAborted(input.signal, 'planning_story');

      const aiMomentIds = semanticIndex.moments
        .filter((m) => m.momentId.startsWith('mom-ai-'))
        .map((m) => m.momentId);

      storyPlan = planBestStory({
        spec: briefSpec,
        semanticIndex,
        assets: updatedAssets,
        assetAnalyses: Array.from(analysisMap.values()),
        aiPreferredHook: scanPreferredHook || undefined,
        aiHookOptions: Array.from(new Set(scanHookOptions)),
        aiStoryArc: scanStoryArc || undefined,
        aiOrderedMomentIds: aiMomentIds.length > 0 ? aiMomentIds : undefined,
        preferredCandidateId: input.preferredCandidateId,
      });

      addLog('planning_story', `Alur terpilih: "${storyPlan.selected.title}" (${storyPlan.selected.score.weightedTotal}/100).`, { provenance: storyPlan.builtWith });
      syncJob(
        markStageComplete(
          job,
          'planning_story',
          'done',
          `Terpilih "${storyPlan.selected.title}" (${storyPlan.selected.score.weightedTotal}/100 dari ${storyPlan.candidates.length} kandidat).`,
          storyPlan.builtWith
        )
      );

      activeStage = 'directing';
      syncJob(markStageStart(job, 'directing', 'Menentukan arahan visual, warna, transisi & SFX...'));
      throwIfAborted(input.signal, 'directing');

      const sanitizedAiDir = scanDirectionRaw
        ? sanitizeAiEditDirection(scanDirectionRaw, briefSpec.mode)
        : null;
      direction = buildCreativeDirection(briefSpec, sanitizedAiDir);

      addLog('directing', `Preset "${direction.styleId}", ritme ${direction.cuttingRhythm}, transisi ${direction.transitionStrategy}, SFX ${direction.audioStrategy.sfxPack}.`, { provenance: direction.provenance });
      syncJob(
        markStageComplete(
          job,
          'directing',
          'done',
          `Preset "${direction.styleId}", ritme ${direction.cuttingRhythm}, transisi ${direction.transitionStrategy}.`,
          direction.provenance
        )
      );
    }

    // ========================================================================
    // ENGINE 06: MASTER EDL & EDITING EXECUTION
    // ========================================================================
    activeStage = 'building_edl';
    syncJob(markStageStart(job, 'building_edl', 'Menyusun Master EDL tervalidasi...'));
    throwIfAborted(input.signal, 'building_edl');

    let masterEDL = buildMasterEDL({
      projectId: input.baseProject.id,
      spec: briefSpec,
      storyPlan,
      direction,
      assets: updatedAssets,
      caption: scanCaption || undefined,
      hashtags: briefSpec.constraints.requiredHashtags,
    });
    const currentAnalyses = Array.from(analysisMap.values());
    masterEDL = optimizeEDL(masterEDL, updatedAssets, briefSpec, currentAnalyses);

    syncJob(
      markStageComplete(
        job,
        'building_edl',
        masterEDL.validationErrors.length > 0 ? 'warning' : 'done',
        `${masterEDL.items.length} klip, total ${masterEDL.totalDurationSec.toFixed(1)}s.`,
        'deterministic'
      )
    );

    activeStage = 'editing';
    syncJob(markStageStart(job, 'editing', 'Menyinkronkan subtitle, framing & BGM...'));
    throwIfAborted(input.signal, 'editing');

    // Sync real transcript subtitles strictly to final EDL item windows
    const mappedSubs = mergeSubtitleRowsForEDL(
      masterEDL,
      analysisMap,
      briefSpec.constraints.bannedWords
    );
    if (mappedSubs.length > 0) {
      masterEDL = optimizeEDL({ ...masterEDL, subtitles: mappedSubs }, updatedAssets, briefSpec, currentAnalyses);
    }

    // Optional browser-only subject framing & BGM beat-snap
    let workingProject = generateTimelineProject(masterEDL, input.baseProject);
    if (typeof window !== 'undefined' && direction.framingStrategy.enableFaceTracking) {
      const updatedClips = [...workingProject.clips];
      for (let i = 0; i < updatedClips.length; i++) {
        throwIfAborted(input.signal, 'editing');
        const clip = updatedClips[i];
        if (clip.category === 'bumper' || clip.fitMode === 'fit-blur') continue;
        const asset = updatedAssets.find((a) => a.id === clip.assetId);
        if (!asset || asset.kind !== 'video') continue;
        try {
          const tracked = await trackSubjectKeyframesInClip(asset.objectUrl, clip.startTime, clip.endTime);
          if (tracked && tracked.confidence >= 0.52) {
            updatedClips[i] = {
              ...clip,
              focusX: tracked.focusX,
              focusY: tracked.focusY,
              focusEndX: tracked.focusEndX,
              focusEndY: tracked.focusEndY,
            };
          }
        } catch {
          // Keep default safe framing
        }
      }
      workingProject = { ...workingProject, clips: updatedClips };
      // Mirror tracked focus back into canonical MasterEDL
      masterEDL = {
        ...masterEDL,
        items: masterEDL.items.map((item) => {
          const c = updatedClips.find((x) => x.id === item.edlItemId);
          if (!c) return item;
          return {
            ...item,
            focusStart: { x: c.focusX, y: c.focusY },
            focusEnd:
              typeof c.focusEndX === 'number' && typeof c.focusEndY === 'number'
                ? { x: c.focusEndX, y: c.focusEndY }
                : undefined,
          };
        }),
      };
    }

    if (
      typeof window !== 'undefined' &&
      direction.framingStrategy.enableBeatSync &&
      workingProject.bgmAssetId
    ) {
      const bgm = updatedAssets.find((a) => a.id === workingProject.bgmAssetId);
      const bgmAnalysis = bgm ? analysisMap.get(bgm.id) : undefined;
      if (bgm) {
        try {
          const beats =
            bgmAnalysis?.audio.beats && bgmAnalysis.audio.beats.length > 0
              ? bgmAnalysis.audio.beats
              : (await detectBgmBeats(bgm.file, 60)).beats;
          if (beats.length >= 4) {
            const snapped = snapClipsToBeats(
              workingProject.clips,
              beats,
              workingProject.bgmStartOffset || 0
            );
            const durAfter = buildSequenceSlots(snapped.clips).reduce((m, s) => Math.max(m, s.seqEnd), 0);
            if (durAfter <= briefSpec.constraints.maxDurationSec + 0.3) {
              const nextItems = recalcEDLSequenceTimes(
                masterEDL.items.map((it) => {
                  const sc = snapped.clips.find((c) => c.id === it.edlItemId);
                  return sc ? { ...it, sourceStart: sc.startTime, sourceEnd: sc.endTime } : it;
                })
              );
              const snappedEDL = {
                ...masterEDL,
                items: nextItems.items,
                totalDurationSec: nextItems.totalDurationSec,
                bodyDurationSec: nextItems.bodyDurationSec,
              };
              const resyncedSubs = mergeSubtitleRowsForEDL(
                snappedEDL,
                analysisMap,
                briefSpec.constraints.bannedWords
              );
              masterEDL = {
                ...snappedEDL,
                subtitles: resyncedSubs.length > 0 ? resyncedSubs : snappedEDL.subtitles,
              };
              workingProject = {
                ...workingProject,
                clips: snapped.clips,
                subtitles: masterEDL.subtitles,
              };
            }
          }
        } catch {
          // Optional beat-snap failure is non-blocking
        }
      }
    }

    // Keep offset helper referenced only via clean pipeline sync
    void offsetSubtitleSegments;

    syncJob(
      markStageComplete(
        job,
        'editing',
        'done',
        `${masterEDL.subtitles.length} baris subtitle & ${masterEDL.sfxCues.length} SFX cue terpasang.`,
        'deterministic'
      )
    );

    // ========================================================================
    // ENGINE 07: RENDERING & VALIDATION
    // ========================================================================
    let renderResult: RenderExecutionResult | null = null;
    if (input.shouldRender && adapters.renderSequence) {
      activeStage = 'rendering';
      syncJob(markStageStart(job, 'rendering', `Merender video akhir ${resolution}p @ ${fps}fps...`));
      throwIfAborted(input.signal, 'rendering');

      renderResult = await adapters.renderSequence(workingProject, updatedAssets, {
        resolution,
        fps,
        normalizeLoudness: direction.audioStrategy.normalizeLoudness,
        previewCanvas: input.previewCanvas,
        signal: input.signal,
        onProgress: (pct, message) => {
          emit('rendering', message, {
            stageProgress: Math.max(0, Math.min(1, pct / 100)),
            provenance: 'deterministic',
          });
        },
      });

      syncJob(
        markStageComplete(
          job,
          'rendering',
          renderResult.inspection.verified ? 'done' : 'warning',
          `${renderResult.extension.toUpperCase()} ${renderResult.width}x${renderResult.height}, ${renderResult.durationSec.toFixed(1)}s (${renderResult.engine}).`,
          'deterministic'
        )
      );
    } else {
      syncJob(
        markStageComplete(
          job,
          'rendering',
          'skipped',
          'Mode susun timeline — render MP4 dilewati sampai diminta.',
          'deterministic'
        )
      );
    }

    // ========================================================================
    // ENGINE 08 & 09: POST-RENDER AI VIDEO CRITIC & SELF-REVISION LOOP
    // ========================================================================
    activeStage = 'inspecting';
    syncJob(markStageStart(job, 'inspecting', 'Menginspeksi kepatuhan brief & kualitas hasil...'));
    throwIfAborted(input.signal, 'inspecting');

    const aiCriticFn = input.aiEnabled ? adapters.critiqueFrames : undefined;

    const revisionOutcome = await runSelfRevisionLoop({
      initialEDL: masterEDL,
      baseProject: workingProject,
      assets: updatedAssets,
      spec: briefSpec,
      initialRender: renderResult,
      maxRevisions,
      signal: input.signal,
      aiCritic: aiCriticFn,
      rerender:
        input.shouldRender && adapters.renderSequence
          ? async (revisedProject, revIdx) => {
              emit('revising', `Render ulang otomatis (Revisi #${revIdx})...`, {
                completedUnits: revIdx,
                totalUnits: maxRevisions,
                provenance: 'deterministic',
              });
              return adapters.renderSequence!(revisedProject, updatedAssets, {
                resolution,
                fps,
                normalizeLoudness: direction.audioStrategy.normalizeLoudness,
                previewCanvas: input.previewCanvas,
                signal: input.signal,
                onProgress: (pct, message) => {
                  emit('revising', `[Revisi #${revIdx}] ${message}`, {
                    stageProgress: Math.max(0, Math.min(1, pct / 100)),
                  });
                },
              });
            }
          : undefined,
      onRevisionEvent: (revIdx, actions, qc) => {
        emit(
          'revising',
          `Revisi #${revIdx}: ${actions.map((a) => a.type).join(', ')} → kepatuhan ${qc.scores.mandatoryComplianceScore}/100`,
          {
            completedUnits: revIdx,
            totalUnits: maxRevisions,
            provenance: qc.criticProvenance,
          }
        );
      },
    });

    masterEDL = revisionOutcome.finalEDL;
    workingProject = revisionOutcome.finalProject;
    renderResult = revisionOutcome.finalRender;
    const qcReport = revisionOutcome.finalQC;

    syncJob(
      markStageComplete(
        job,
        'inspecting',
        qcReport.scores.publicationStatus === 'BLOCKED'
          ? 'warning'
          : qcReport.scores.publicationStatus === 'READY_WITH_WARNINGS'
            ? 'warning'
            : 'done',
        qcReport.summary,
        qcReport.criticProvenance
      )
    );

    syncJob({
      ...markStageComplete(
        job,
        'revising',
        revisionOutcome.revisions.length > 0 ? 'done' : 'skipped',
        revisionOutcome.revisions.length > 0
          ? `${revisionOutcome.revisions.length} siklus revisi otomatis (${revisionOutcome.stoppedReason}).`
          : `Tidak perlu revisi tambahan (${revisionOutcome.stoppedReason}).`,
        qcReport.criticProvenance
      ),
      revisionCount: revisionOutcome.revisions.length,
      edlSignature: `${masterEDL.items.length}:${masterEDL.totalDurationSec}`,
    });

    // ========================================================================
    // ENGINE 10: PUBLICATION PACKAGE
    // ========================================================================
    activeStage = 'finalizing';
    syncJob(markStageStart(job, 'finalizing', 'Menyusun paket publikasi lengkap...'));
    throwIfAborted(input.signal, 'finalizing');

    const publicationPackage = await buildPublicationPackage({
      project: workingProject,
      assets: updatedAssets,
      spec: briefSpec,
      edl: masterEDL,
      storyPlan,
      renderResult,
      qcReport,
      revisions: revisionOutcome.revisions,
      generateThumbnail: true,
    });

    syncJob(
      markStageComplete(
        job,
        'finalizing',
        'done',
        `Paket siap (${publicationPackage.containerFormat.toUpperCase()}, ${qcReport.scores.publicationStatus}).`,
        'deterministic'
      )
    );

    const hasWarnings =
      job.warnings.length > 0 || qcReport.scores.publicationStatus !== 'READY';
    syncJob(
      finalizeJobState(
        job,
        hasWarnings ? 'completed_with_warnings' : 'completed',
        qcReport.summary
      )
    );

    const usageSummary = summarizeAIUsage(aiUsage);
    const analysisMethodSummary =
      usageSummary.methodsUsed.length > 0
        ? usageSummary.methodsUsed.join(' + ')
        : 'Analisa Sinyal Lokal (Audio Energy & Heuristic Metadata)';

    return {
      job,
      briefSpec,
      assetAnalyses: finalAnalyses,
      semanticIndex,
      storyPlan,
      direction,
      masterEDL,
      project: workingProject,
      renderResult,
      qcReport,
      revisions: revisionOutcome.revisions,
      publicationPackage,
      updatedAssets,
      aiUsage,
      deviceCapabilities,
      logs,
      analysisMethodSummary,
      qualityProfile,
    };
  } catch (err) {
    const info = classifyProductionError(err, activeStage);
    const isCancel = info.code === 'cancelled';
    if (!isCancel) {
      job = markStageComplete(job, activeStage, 'failed', info.message);
    }
    syncJob(
      finalizeJobState(
        job,
        isCancel ? 'cancelled' : 'failed',
        isCancel ? 'Produksi dibatalkan oleh pengguna.' : info.message,
        info
      )
    );
    throw err;
  }
}

/**
 * Re-renders, re-inspects, and rebuilds the Publication Package after a user
 * makes manual timeline edits inside the studio (preserving their exact cuts).
 */
export async function rerenderAndInspectManualEdit(input: {
  project: SequenceProject;
  assets: MediaAsset[];
  previousResult: ProductionRunResult;
  resolution?: RenderProfileResolution;
  fps?: RenderProfileFps;
  aiEnabled: boolean;
  previewCanvas?: HTMLCanvasElement | null;
  signal?: AbortSignal;
  adapters?: ProductionAdapters;
}): Promise<ProductionRunResult> {
  const adapters = input.adapters ?? createDefaultBrowserAdapters();
  const resolution = input.resolution ?? 1080;
  const fps = input.fps ?? 30;
  const prev = input.previousResult;

  // Rebuild EDL strictly from user's edited timeline clips
  const slots = buildSequenceSlots(input.project.clips);
  const editedItems = slots.map((s, idx) => ({
    edlItemId: s.clip.id,
    order: idx,
    assetId: s.clip.assetId,
    assetName: s.clip.title,
    category: s.clip.category,
    sourceStart: s.clip.startTime,
    sourceEnd: s.clip.endTime,
    seqStart: s.seqStart,
    seqEnd: s.seqEnd,
    narrativeRole: s.clip.cueRole ?? (s.clip.category === 'bumper' ? 'bumper' : 'setup'),
    speed: s.clip.speed || 1,
    fitMode: s.clip.fitMode,
    focusStart: { x: s.clip.focusX, y: s.clip.focusY },
    focusEnd:
      typeof s.clip.focusEndX === 'number' && typeof s.clip.focusEndY === 'number'
        ? { x: s.clip.focusEndX, y: s.clip.focusEndY }
        : undefined,
    zoom: s.clip.zoom,
    kenBurnsZoom: s.clip.kenBurnsZoom,
    flipX: s.clip.flipX,
    transitionIn: input.project.transitionStyle ?? 'crossfade',
    colorGrade: input.project.colorGrade ?? 'none',
    subtitleIds: input.project.subtitles
      .filter((sub) => sub.end > s.seqStart + 0.05 && sub.start < s.seqEnd - 0.05)
      .map((sub) => sub.id),
    audioGain: s.clip.volume ?? 1,
    hasBakedSubtitles: s.clip.hasBakedSubtitles,
    rationale: s.clip.cueReason ?? 'Disunting manual di Studio.',
    lockedByUser: true,
  }));
  const timed = recalcEDLSequenceTimes(editedItems);
  const editedEDL: MasterEDL = {
    ...prev.masterEDL,
    items: timed.items,
    totalDurationSec: timed.totalDurationSec,
    bodyDurationSec: timed.bodyDurationSec,
    subtitles: input.project.subtitles,
    caption: input.project.caption,
    hashtags: input.project.hashtags,
    hookText: input.project.hookText,
    bgmAssetId: input.project.bgmAssetId,
    bgmVolume: input.project.bgmVolume,
    bgmStartOffset: input.project.bgmStartOffset,
    updatedAt: Date.now(),
  };

  const renderResult = adapters.renderSequence
    ? await adapters.renderSequence(input.project, input.assets, {
        resolution,
        fps,
        normalizeLoudness: prev.direction.audioStrategy.normalizeLoudness,
        previewCanvas: input.previewCanvas,
        signal: input.signal,
      })
    : null;

  const qcReport = await critiqueRenderedVideo({
    edl: editedEDL,
    spec: prev.briefSpec,
    renderResult,
    revisionIndex: prev.revisions.length,
    aiCritic: input.aiEnabled ? adapters.critiqueFrames : undefined,
  });

  const publicationPackage = await buildPublicationPackage({
    project: input.project,
    assets: input.assets,
    spec: prev.briefSpec,
    edl: editedEDL,
    storyPlan: prev.storyPlan,
    renderResult,
    qcReport,
    revisions: prev.revisions,
    generateThumbnail: true,
  });

  return {
    ...prev,
    masterEDL: editedEDL,
    project: input.project,
    renderResult,
    qcReport,
    publicationPackage,
    updatedAssets: input.assets,
  };
}
