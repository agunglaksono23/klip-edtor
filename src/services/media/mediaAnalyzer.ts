import type { AssetCategory, CampaignBrief, MediaAsset } from '../../types/clip';
import {
  detectClipSilenceIntervals,
  extractSingleClipAudioWavBase64,
  formatTranscriptHintFromSubtitles,
  type RawTimedSubtitle,
} from '../../utils/audioTools';
import { detectBgmBeats } from '../../utils/beatDetector';
import { inferAssetCategory } from '../../utils/briefEngine';
import { findPeakMomentsInAsset } from '../../utils/localSmartAnalyzer';
import { captureSampleFramesForAi, captureTimestampedStoryboard } from '../../utils/mediaUtils';
import { cleanSequentialDuplicateSubtitles } from '../../utils/overlayStyles';
import {
  computeAssetFingerprint,
  CURRENT_ANALYSIS_VERSION,
  getCachedAssetAnalysis,
  setCachedAssetAnalysis,
} from '../production/productionState';
import {
  runBoundedConcurrency,
  throwIfAborted,
  withRetryBackoff,
} from '../production/productionRecovery';
import type {
  AssetAnalysisResult,
  AudioProfile,
  ProcessingProvenance,
  VisualProfile,
} from '../types';

export interface MediaAnalysisOptions {
  brief: CampaignBrief;
  aiEnabled: boolean;
  concurrency?: number;
  maxStoryboardBatchSize?: number;
  maxAudioChunks?: number;
  signal?: AbortSignal;
  transcriptCache?: Map<string, RawTimedSubtitle[]>;
  transcribeClip?: (
    asset: MediaAsset,
    wavBase64: string,
    mimeType: string,
    durationSec: number,
    brief: CampaignBrief,
    signal?: AbortSignal
  ) => Promise<RawTimedSubtitle[]>;
  onProgress?: (
    done: number,
    total: number,
    assetName: string,
    operation: string,
    provenance: ProcessingProvenance
  ) => void;
}

export interface AudioChunkWindow {
  start: number;
  end: number;
  durationSec: number;
}

/**
 * Splits long audio/video durations into bounded overlapping chunks so speech
 * beyond 45-55 seconds (podcasts, interviews, webinars, films, vlogs) is
 * transcribed cleanly instead of being silently truncated.
 */
export function planAudioTranscriptionChunks(
  durationSec: number,
  chunkDurationSec = 45,
  overlapSec = 0.5,
  maxChunks = 8
): AudioChunkWindow[] {
  const safeDur = Math.max(0, Number.isFinite(durationSec) ? durationSec : 0);
  if (safeDur < 0.5) return [];
  const winLen = Math.max(10, Math.min(50, chunkDurationSec));
  const overlap = Math.max(0, Math.min(2, overlapSec));
  const limit = Math.max(1, Math.min(20, Math.round(maxChunks)));

  if (safeDur <= winLen + 1) {
    return [{ start: 0, end: Number(safeDur.toFixed(2)), durationSec: Number(safeDur.toFixed(2)) }];
  }

  const chunks: AudioChunkWindow[] = [];
  const step = Math.max(5, winLen - overlap);
  let cursor = 0;

  while (cursor < safeDur - 0.5 && chunks.length < limit) {
    const end = Math.min(safeDur, cursor + winLen);
    chunks.push({
      start: Number(cursor.toFixed(2)),
      end: Number(end.toFixed(2)),
      durationSec: Number((end - cursor).toFixed(2)),
    });
    if (end >= safeDur - 0.25) break;
    cursor += step;
  }

  return chunks;
}

function buildEmptyAudioProfile(): AudioProfile {
  return {
    hasAudio: false,
    speechPresence: 0,
    speechSegments: [],
    silenceIntervals: [],
    estimatedLoudnessDb: null,
    peakAmplitude: null,
    clippingRatio: 0,
    hasBackgroundMusic: false,
    noiseFloor: null,
    audioPeaks: [],
  };
}

/**
 * Estimates local audio profile (peaks, silence intervals, BGM beats when audio asset)
 * cleanly reusing existing audioTools, localSmartAnalyzer, and beatDetector utilities.
 */
async function analyzeAssetAudioLocal(
  asset: MediaAsset,
  signal?: AbortSignal
): Promise<AudioProfile> {
  throwIfAborted(signal, 'analyzing_assets');
  const isAudioAsset = asset.kind === 'audio' || asset.category === 'music';
  const isBumper = asset.category === 'bumper' || asset.name.toLowerCase().includes('bumper');
  const profile = buildEmptyAudioProfile();

  if (typeof window === 'undefined' || asset.sizeBytes > 120 * 1024 * 1024) {
    return profile;
  }

  try {
    if (isAudioAsset) {
      const beatRes = await detectBgmBeats(asset.file, Math.min(90, Math.max(5, asset.duration))).catch(
        () => ({ beats: [], bpm: 0, confidence: 0 })
      );
      profile.hasAudio = true;
      profile.hasBackgroundMusic = true;
      profile.beats = beatRes.beats;
      profile.bpm = beatRes.bpm;
      profile.beatConfidence = beatRes.confidence;
      return profile;
    }

    if (asset.duration >= 1.5 && !isBumper) {
      const peaks = await findPeakMomentsInAsset(asset.file, 0, asset.duration, 5, 5).catch(() => []);
      profile.audioPeaks = peaks;
      profile.hasAudio = peaks.length > 0;
      const probeLen = Math.min(asset.duration, 180);
      const speechRes = await detectClipSilenceIntervals(asset.file, 0, probeLen).catch(() => null);
      if (speechRes) {
        const silences: AudioProfile['silenceIntervals'] = [];
        let cursor = 0;
        for (const sp of speechRes.intervals) {
          if (sp.start > cursor + 0.15) {
            silences.push({ start: Number(cursor.toFixed(2)), end: Number(sp.start.toFixed(2)) });
          }
          cursor = Math.max(cursor, sp.end);
        }
        if (cursor < probeLen - 0.15) {
          silences.push({ start: Number(cursor.toFixed(2)), end: Number(probeLen.toFixed(2)) });
        }
        profile.silenceIntervals = silences;
        const speechRatio =
          probeLen > 0 ? Math.max(0, Math.min(1, 1 - speechRes.savedSec / probeLen)) : 0;
        profile.speechPresence = Number(speechRatio.toFixed(2));
        if (speechRes.intervals.length > 0 && !profile.hasAudio) {
          profile.hasAudio = true;
        }
      }
      profile.speechSegments =
        peaks.length > 0
          ? peaks.map((p) => ({
              start: p.start,
              end: p.end,
              confidence: Math.min(1, Math.max(0.35, p.score)),
            }))
          : (speechRes?.intervals ?? []).map((sp) => ({
              start: sp.start,
              end: sp.end,
              confidence: 0.65,
            }));
    } else if (isBumper) {
      profile.hasAudio = true;
      profile.speechPresence = 0;
    }
  } catch {
    // Graceful partial profile — never crash whole production
  }

  return profile;
}

function buildBaselineVisualProfile(asset: MediaAsset): VisualProfile | undefined {
  if (asset.kind !== 'video') return undefined;
  const width = asset.width || 0;
  const height = asset.height || 0;
  const aspectRatio = width > 0 && height > 0 ? Number((width / height).toFixed(3)) : 0;
  // Resolution-based baseline quality estimate (refined by rendered frame probe in QC stage)
  const resolutionScore =
    width >= 1080 || height >= 1080 ? 0.9 : width >= 720 || height >= 720 ? 0.78 : width > 0 ? 0.62 : 0.7;
  return {
    width,
    height,
    aspectRatio,
    shotBoundaries: [],
    facePresence: 0,
    visualQuality: resolutionScore,
    motionIntensity: 0.5,
    blurScore: 0.2,
    lightingScore: 0.65,
    dominantColors: [],
    hasEmbeddedSubtitles: Boolean(asset.hasBakedSubtitles),
    importantObjects: [],
  };
}

/**
 * Engine 02 entry point: analyzes EVERY uploaded asset with bounded concurrency,
 * fingerprint-based persistent caching, chunked audio transcription, and storyboard
 * preparation for batched AI Vision scanning (no 12-asset limit!).
 */
export async function analyzeAllAssets(
  assets: MediaAsset[],
  opts: MediaAnalysisOptions
): Promise<AssetAnalysisResult[]> {
  if (assets.length === 0) return [];
  const concurrency = Math.max(1, Math.min(3, opts.concurrency ?? 2));
  let doneCount = 0;

  const results = await runBoundedConcurrency(
    assets,
    concurrency,
    async (asset): Promise<AssetAnalysisResult> => {
      throwIfAborted(opts.signal, 'analyzing_assets');
      const fingerprint = computeAssetFingerprint(asset);
      const briefContextKey = `${(opts.brief.castList ?? []).map((c) => c.name).join(',')}|${(opts.brief.bannedWords ?? []).join(',')}`;
      const cached = getCachedAssetAnalysis(fingerprint);
      const cachedTranscript = opts.transcriptCache?.get(asset.id);
      const cacheContextOk = !cached?.briefContextKey || cached.briefContextKey === briefContextKey;

      if (
        cached &&
        cacheContextOk &&
        cached.status === 'analyzed' &&
        (!opts.aiEnabled || cached.transcriptRows.length > 0 || cached.inferredCategory === 'bumper' || asset.kind === 'audio')
      ) {
        doneCount++;
        opts.onProgress?.(doneCount, assets.length, asset.name, `Memakai cache analisa: ${asset.name}`, cached.provenance);
        return {
          ...cached,
          transcriptRows: cachedTranscript && cachedTranscript.length > 0 ? cachedTranscript : cached.transcriptRows,
        };
      }

      opts.onProgress?.(doneCount, assets.length, asset.name, `Menganalisa media lokal: ${asset.name}`, 'deterministic');

      const inferred = inferAssetCategory(asset.name, asset.kind);
      const category: AssetCategory = asset.category !== 'other' ? asset.category : inferred;
      const isBumper = category === 'bumper' || asset.name.toLowerCase().includes('bumper');

      const audio = await analyzeAssetAudioLocal(asset, opts.signal);
      const visual = buildBaselineVisualProfile(asset);

      let transcriptRows: AssetAnalysisResult['transcriptRows'] =
        cachedTranscript?.map((r) => ({ ...r, confidence: 0.85 })) ??
        cached?.transcriptRows ??
        [];
      let transcriptSource: AssetAnalysisResult['transcriptSource'] =
        transcriptRows.length > 0
          ? cachedTranscript && cachedTranscript.length > 0
            ? 'ai'
            : cached?.transcriptSource && cached.transcriptSource !== 'none'
              ? cached.transcriptSource
              : 'ai'
          : 'none';
      let provenance: ProcessingProvenance =
        transcriptRows.length > 0
          ? cached?.provenance && cached.provenance !== 'deterministic'
            ? cached.provenance
            : 'ai'
          : 'deterministic';

      const assetWarnings: string[] = [];
      let failedChunks = 0;
      let lastChunkErrMsg = '';
      // Chunked Audio-First AI transcription (skips bumpers & BGM; reports truncation & errors honestly)
      if (
        opts.aiEnabled &&
        opts.transcribeClip &&
        asset.kind === 'video' &&
        !isBumper &&
        asset.duration >= 2.5 &&
        asset.sizeBytes <= 180 * 1024 * 1024 &&
        transcriptRows.length === 0 &&
        typeof window !== 'undefined'
      ) {
        const maxChunks = opts.maxAudioChunks ?? 8;
        const chunks = planAudioTranscriptionChunks(
          asset.duration,
          45,
          0.5,
          maxChunks
        );
        const lastCoveredSec = chunks.length > 0 ? chunks[chunks.length - 1].end : 0;
        if (asset.duration > lastCoveredSec + 5) {
          assetWarnings.push(
            `Transkripsi "${asset.name}" dibatasi hingga ~${Math.round(lastCoveredSec)} dtk dari total ${Math.round(asset.duration)} dtk.`
          );
        }
        const collected: RawTimedSubtitle[] = [];
        for (let ci = 0; ci < chunks.length; ci++) {
          throwIfAborted(opts.signal, 'analyzing_assets');
          const chunk = chunks[ci];
          if (chunks.length > 1) {
            opts.onProgress?.(
              doneCount,
              assets.length,
              asset.name,
              `Transkrip audio ${ci + 1}/${chunks.length} (${Math.round(chunk.start)}s–${Math.round(chunk.end)}s): ${asset.name}`,
              'ai'
            );
          }
          try {
            const clipWav = await extractSingleClipAudioWavBase64(
              asset.file,
              chunk.start,
              chunk.end,
              45
            );
            const { value: rows } = await withRetryBackoff(
              () =>
                opts.transcribeClip!(
                  asset,
                  clipWav.base64,
                  clipWav.mimeType,
                  clipWav.durationSec,
                  opts.brief,
                  opts.signal
                ),
              { maxRetries: 1, baseDelayMs: 650, signal: opts.signal, stage: 'analyzing_assets' }
            );
            for (const r of rows) {
              const s = Math.max(chunk.start, Math.min(chunk.end - 0.1, chunk.start + Math.max(0, Number(r.start) || 0)));
              const e = Math.max(s + 0.18, Math.min(chunk.end, chunk.start + Math.max(0.25, Number(r.end) || 0.5)));
              const text = String(r.text || '').trim();
              if (!text) continue;
              collected.push({
                start: Number(s.toFixed(2)),
                end: Number(e.toFixed(2)),
                text,
                ...(r.highlightWord ? { highlightWord: r.highlightWord } : {}),
              });
            }
          } catch (err) {
            if (err instanceof Error && err.name === 'AbortError') throw err;
            failedChunks++;
            lastChunkErrMsg = err instanceof Error ? err.message : 'kesalahan jaringan/server';
          }
        }
        if (failedChunks > 0) {
          assetWarnings.push(
            `Transkrip audio "${asset.name}" gagal pada ${failedChunks}/${chunks.length} segmen (${lastChunkErrMsg}).`
          );
        }

        if (collected.length > 0) {
          const deduped = cleanSequentialDuplicateSubtitles(
            collected
              .sort((a, b) => a.start - b.start)
              .map((r, idx) => ({
                id: `tx-${asset.id}-${idx}`,
                start: r.start,
                end: r.end,
                text: r.text,
                ...(r.highlightWord ? { highlightWord: r.highlightWord } : {}),
              }))
          );
          const cleanRows: RawTimedSubtitle[] = deduped.map((r) => ({
            start: r.start,
            end: r.end,
            text: r.text,
            ...(r.highlightWord ? { highlightWord: r.highlightWord } : {}),
          }));
          transcriptRows = cleanRows.map((r) => ({ ...r, confidence: 0.88 }));
          transcriptSource = 'ai';
          provenance = 'ai';
          opts.transcriptCache?.set(asset.id, cleanRows);
          audio.speechSegments = cleanRows.map((r) => ({
            start: r.start,
            end: r.end,
            text: r.text,
            confidence: 0.88,
          }));
          audio.hasAudio = true;
        }
      }

      const result: AssetAnalysisResult = {
        analysisVersion: CURRENT_ANALYSIS_VERSION,
        assetId: asset.id,
        fingerprint,
        name: asset.name,
        kind: asset.kind,
        duration: asset.duration,
        sizeBytes: asset.sizeBytes,
        inferredCategory: category,
        categoryConfidence: asset.aiScanned ? 0.9 : category === 'other' ? 0.45 : 0.65,
        visualSummary: asset.visualSummary || '',
        matchesBrief: asset.matchesBrief ?? true,
        briefNote: asset.briefNote,
        aiOrderRank: asset.aiOrderRank ?? 50,
        visual,
        audio,
        transcriptRows,
        transcriptSource,
        analyzedAt: Date.now(),
        provenance,
        status: failedChunks > 0 && transcriptRows.length === 0 ? 'partial' : 'analyzed',
        ...(assetWarnings.length > 0 ? { warnings: assetWarnings } : {}),
        briefContextKey,
      };

      setCachedAssetAnalysis(result);
      doneCount++;
      opts.onProgress?.(doneCount, assets.length, asset.name, `Selesai analisa: ${asset.name}`, provenance);
      return result;
    },
    opts.signal
  );

  return results;
}

export interface ScanBatchPayloadItem {
  id: string;
  name: string;
  duration: number;
  width?: number;
  height?: number;
  storyboard?: string;
  frameTimestamps?: number[];
  frames?: string[];
  audioPeaks?: Array<{ start: number; end: number; score: number }>;
}

/**
 * Splits any number of video assets into balanced batches (eliminating the old
 * 12-asset cap!) while keeping each request well below serverless payload limits.
 */
export function buildAssetScanBatches(
  videoAssets: MediaAsset[],
  batchSize = 6
): MediaAsset[][] {
  if (videoAssets.length === 0) return [];
  const safeSize = Math.max(1, Math.min(8, batchSize));
  const batches: MediaAsset[][] = [];
  for (let i = 0; i < videoAssets.length; i += safeSize) {
    batches.push(videoAssets.slice(i, i + safeSize));
  }
  return batches;
}

/**
 * Builds timestamped JPEG contact-sheet payloads for a single scan batch,
 * respecting the per-request byte ceiling without dropping any video silently.
 */
export async function prepareStoryboardBatchPayload(
  batch: MediaAsset[],
  analysisMap: Map<string, AssetAnalysisResult>,
  maxTotalBytes = 3_600_000,
  signal?: AbortSignal
): Promise<ScanBatchPayloadItem[]> {
  const payload: ScanBatchPayloadItem[] = [];
  let totalBytes = 0;
  const count = batch.length;
  const baseFrames = count >= 6 ? 6 : count >= 4 ? 9 : 12;
  const baseQuality = count >= 6 ? 0.64 : count >= 4 ? 0.72 : 0.78;

  for (const v of batch) {
    throwIfAborted(signal, 'understanding_scenes');
    const analysis = analysisMap.get(v.id);
    const peaks = analysis?.audio.audioPeaks ?? [];
    const remaining = maxTotalBytes - totalBytes;
    if (remaining < 90_000 || typeof document === 'undefined') {
      payload.push({
        id: v.id,
        name: v.name,
        duration: v.duration,
        width: v.width,
        height: v.height,
        audioPeaks: peaks.length > 0 ? peaks : undefined,
      });
      continue;
    }

    const compact = remaining < 450_000;
    const isPortrait = Boolean(v.width && v.height && v.height > v.width * 1.05);
    const peakMidpoints = peaks.map((p) => Number(((p.start + p.end) / 2).toFixed(1)));
    const board = await captureTimestampedStoryboard(
      v.objectUrl,
      v.duration,
      compact ? 4 : baseFrames,
      compact ? 0.55 : baseQuality,
      peakMidpoints,
      isPortrait
    );

    if (board && board.base64) {
      totalBytes += board.base64.length;
      payload.push({
        id: v.id,
        name: v.name,
        duration: v.duration,
        width: v.width,
        height: v.height,
        storyboard: board.base64,
        frameTimestamps: board.frameTimestamps,
        audioPeaks: peaks.length > 0 ? peaks : undefined,
      });
    } else {
      const frames = await captureSampleFramesForAi(v.objectUrl, v.duration, 3);
      totalBytes += frames.reduce((s, f) => s + f.length, 0);
      payload.push({
        id: v.id,
        name: v.name,
        duration: v.duration,
        width: v.width,
        height: v.height,
        frames,
        audioPeaks: peaks.length > 0 ? peaks : undefined,
      });
    }
  }

  return payload;
}

export function buildTranscriptHintForBatch(
  batch: MediaAsset[],
  analysisMap: Map<string, AssetAnalysisResult>,
  maxChars = 2800
): string {
  const entries: Array<{ assetName: string; rows: RawTimedSubtitle[] }> = [];
  for (const v of batch) {
    const rows = analysisMap.get(v.id)?.transcriptRows ?? [];
    if (rows.length === 0) continue;
    entries.push({
      assetName: v.name,
      rows: rows.map((r) => ({
        start: r.start,
        end: r.end,
        text: r.text,
        ...(r.highlightWord ? { highlightWord: r.highlightWord } : {}),
      })),
    });
  }

  return formatTranscriptHintFromSubtitles(entries, maxChars);
}
