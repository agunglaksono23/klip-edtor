import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AutonomousProductionModal } from './components/AutonomousProductionModal';
import { BriefLibraryView } from './components/BriefLibraryView';
import { ExportModal } from './components/ExportModal';
import { GuideView } from './components/GuideView';
import { InspectorPanel } from './components/InspectorPanel';
import { MediaBinPanel } from './components/MediaBinPanel';
import { PreviewStage } from './components/PreviewStage';
import { QueueView } from './components/QueueView';
import { TopBar } from './components/TopBar';
import { planAudioTranscriptionChunks } from './services/media/mediaAnalyzer';
import {
  rerenderAndInspectManualEdit,
  runAutonomousProduction,
} from './services/production/productionOrchestrator';
import { loadPersistedJobState } from './services/production/productionState';
import type {
  ProductionJobState,
  ProductionRunResult,
  RenderProfileResolution,
  RenderQualityProfile,
} from './services/types';
import { CLIPPING_MODE_META, INITIAL_BRIEFS } from './data/seedData';
import type {
  AiEditDirection,
  AppView,
  AssetCategory,
  CampaignBrief,
  CueSheetItem,
  MediaAsset,
  ScoredHookOption,
  SequenceProject,
  TimelineClip,
  TrendResearchResult,
  ViralStylePresetId,
  ViralityScoreBreakdown,
} from './types/clip';
import {
  analyzeMaterialReadiness,
  applyAutoPunchZoom,
  autoBuildSequenceFromBrief,
  buildSequenceSlots,
  ensureHookContainsBriefKeyword,
  inferAssetCategory,
  parseRawBriefText,
  remapSubtitlesForSilenceCut,
  resolveClipAtSequenceTime,
  type SourceSpanReplacement,
} from './utils/briefEngine';
import {
  chunkSubtitlesForViral,
  cleanSequentialDuplicateSubtitles,
  enforceBriefCaption,
  findMissingSubtitleSlotIndices,
  parseSrtContent,
  readJsonSafe,
  scrubBannedWords,
} from './utils/overlayStyles';
import {
  directionToProjectPatch,
  getRecommendedPresetForMode,
  getViralStylePreset,
  presetToProjectPatch,
  sanitizeAiEditDirection,
} from './utils/viralStyles';
import {
  detectClipSilenceIntervals,
  extractClipSequenceAudioWavBase64,
  extractSingleClipAudioWavBase64,
  formatTranscriptHintFromSubtitles,
  offsetSubtitleSegments,
  sliceAndOffsetSubtitles,
  splitClipBySpeechIntervals,
  type RawTimedSubtitle,
} from './utils/audioTools';
import {
  captureSampleFramesForAi,
  captureTimestampedStoryboard,
  captureVideoThumbnail,
  computeAudioWaveformPeaks,
  fastProbeMedia,
  isPlayheadInsideClip,
} from './utils/mediaUtils';
import {
  cueSheetToTimelineClips,
  resolveSafeFitMode,
  sanitizeAiCueSheet,
  snapCueSheetToTranscriptBoundaries,
} from './utils/cueSheetEngine';
import {
  deleteMediaAssetFromIdb,
  loadActiveWorkspaceLocal,
  loadMediaAssetsFromIdb,
  saveActiveWorkspaceLocal,
  saveMediaAssetsToIdb,
  saveMediaAssetToIdb,
} from './utils/projectStorage';
import { generateBatchVariations } from './utils/batchGenerator';
import { detectBgmBeats, snapClipsToBeats } from './utils/beatDetector';
import { findPeakMomentsInAsset } from './utils/localSmartAnalyzer';
import { trackSubjectKeyframesInClip } from './utils/faceTracker';

const STORAGE_BRIEFS_KEY = 'klipsiap_custom_briefs_v3';
const STORAGE_QUEUE_KEY = 'klipsiap_sequence_queue_v3';

function aspectRatioToNumber(ratio: string): number {
  if (ratio === '16:9') return 16 / 9;
  if (ratio === '4:5') return 4 / 5;
  if (ratio === '1:1') return 1;
  return 9 / 16;
}

function sanitizeAiSubtitleRows(raw: unknown): RawTimedSubtitle[] {
  if (!Array.isArray(raw)) return [];
  const rows: RawTimedSubtitle[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const s = item as Record<string, unknown>;
    const text = String(s.text || '').trim();
    if (!text) continue;
    const rawStart = Number(s.start);
    const rawEnd = Number(s.end);
    if (!Number.isFinite(rawStart) || !Number.isFinite(rawEnd)) continue;
    const start = Math.max(0, rawStart);
    const end = Math.max(start + 0.25, rawEnd);
    rows.push({
      start,
      end,
      text,
      highlightWord: s.highlightWord ? String(s.highlightWord) : undefined,
    });
  }
  return rows;
}

function createInitialProject(brief: CampaignBrief): SequenceProject {
  const stylePreset = getRecommendedPresetForMode(brief.mode);
  const stylePatch = presetToProjectPatch(stylePreset);
  return {
    id: `proj-${Date.now()}`,
    title: 'Klip Baru',
    briefId: brief.id,
    aspectRatio: brief.aspectRatio,
    clips: [],
    bgmAssetId: null,
    bgmVolume: 0.25,
    bgmStartOffset: 0,
    subtitles: [],
    captionStyle: stylePreset.captionStyle,
    subtitlePositionY: stylePreset.subtitlePositionY,
    subtitleFont: stylePreset.subtitleFont,
    subtitleSize: stylePreset.subtitleSize,
    subtitleUppercase: stylePreset.subtitleUppercase,
    hookText: '',
    hookStyle: stylePreset.hookStyle,
    hookFont: stylePreset.hookFont,
    showHookBanner: false,
    hookDurationSec: 3.5,
    persistentLabel: brief.optionalScreenLabel,
    showPersistentLabel: Boolean(brief.optionalScreenLabel),
    ctaBannerText: brief.requiredCta,
    showCtaEndCard: false,
    ctaEndDurationSec: 3,
    suppressOverlaysOnBumper: true,
    ...stylePatch,
    watermarkText: '',
    caption: brief.requiredCta || '',
    hashtags: [...brief.requiredHashtags],
    selectedNarrative: brief.narratives[0] ?? '',
    createdAt: Date.now(),
  };
}

function normalizeLoadedProject(raw: SequenceProject): SequenceProject {
  const fallback = getRecommendedPresetForMode('universal');
  return {
    ...raw,
    subtitlePositionY: typeof raw.subtitlePositionY === 'number' ? raw.subtitlePositionY : 0.66,
    hookStyle: raw.hookStyle ?? fallback.hookStyle,
    hookFont: raw.hookFont ?? fallback.hookFont,
    subtitleFont: raw.subtitleFont ?? fallback.subtitleFont,
    subtitleSize: raw.subtitleSize ?? fallback.subtitleSize,
    subtitleUppercase: raw.subtitleUppercase ?? fallback.subtitleUppercase,
    suppressOverlaysOnBumper: raw.suppressOverlaysOnBumper ?? true,
    viralStylePreset: raw.viralStylePreset ?? fallback.id,
    colorGrade: raw.colorGrade ?? fallback.colorGrade,
    transitionStyle: raw.transitionStyle ?? fallback.transitionStyle,
    sfxPack: raw.sfxPack ?? fallback.sfxPack,
    sfxVolume: typeof raw.sfxVolume === 'number' ? raw.sfxVolume : fallback.sfxVolume,
    bgmDucking: raw.bgmDucking ?? fallback.bgmDucking,
    showProgressBar: raw.showProgressBar ?? fallback.showProgressBar,
    progressBarColor: raw.progressBarColor ?? fallback.progressBarColor,
    vignetteIntensity:
      typeof raw.vignetteIntensity === 'number' ? raw.vignetteIntensity : fallback.vignetteIntensity,
    letterboxBars: raw.letterboxBars ?? fallback.letterboxBars,
    cutShake: raw.cutShake ?? fallback.cutShake,
    cueSheet: Array.isArray(raw.cueSheet) ? raw.cueSheet : undefined,
    hookOptions: Array.isArray(raw.hookOptions) ? raw.hookOptions : undefined,
  };
}

function loadSavedBriefs(): CampaignBrief[] {
  try {
    const raw = localStorage.getItem(STORAGE_BRIEFS_KEY);
    if (!raw) return INITIAL_BRIEFS;
    const custom = JSON.parse(raw) as CampaignBrief[];
    if (!Array.isArray(custom)) return INITIAL_BRIEFS;
    return [...INITIAL_BRIEFS, ...custom.filter((b) => b.isCustom)];
  } catch {
    return INITIAL_BRIEFS;
  }
}

function loadSavedQueue(): SequenceProject[] {
  try {
    const raw = localStorage.getItem(STORAGE_QUEUE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as SequenceProject[];
    return Array.isArray(parsed) ? parsed.map(normalizeLoadedProject) : [];
  } catch {
    return [];
  }
}

function computeRawBriefSig(rawBrief: string): string {
  const t = rawBrief.trim();
  if (!t) return '';
  return `${t.length}:${t.slice(0, 240)}:${t.slice(-240)}`;
}

function computeBriefSignature(brief: CampaignBrief): string {
  const castSig = (brief.castList ?? [])
    .map((c) => `${c.name.trim()}:${c.role.trim()}`)
    .join(',');
  return [
    brief.id,
    brief.mode,
    brief.title.trim(),
    computeRawBriefSig(brief.rawBrief),
    castSig,
    (brief.requiredHookKeywords ?? []).join(','),
    (brief.requiredHashtags ?? []).join(','),
  ].join('|');
}

function clipsMatchSourceRanges(a: TimelineClip[], b: TimelineClip[]): boolean {
  if (a.length === 0 || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (
      a[i].assetId !== b[i].assetId ||
      Math.abs(a[i].startTime - b[i].startTime) > 0.08 ||
      Math.abs(a[i].endTime - b[i].endTime) > 0.08
    ) {
      return false;
    }
  }
  return true;
}

export default function App() {
  const [activeView, setActiveView] = useState<AppView>('studio');
  const [briefs, setBriefs] = useState<CampaignBrief[]>(loadSavedBriefs);
  // Default to Universal Free Mode (never hardcoded to a single brand campaign!)
  const [activeBrief, setActiveBrief] = useState<CampaignBrief>(INITIAL_BRIEFS[0]);
  const [queue, setQueue] = useState<SequenceProject[]>(loadSavedQueue);

  const [assets, setAssets] = useState<MediaAsset[]>([]);
  const [project, setProject] = useState<SequenceProject>(() =>
    createInitialProject(INITIAL_BRIEFS[0])
  );
  const [selectedClipId, setSelectedClipId] = useState<string | null>(null);
  const [selectedSubtitleId, setSelectedSubtitleId] = useState<string | null>(null);
  const [subtitleFocusNonce, setSubtitleFocusNonce] = useState<number>(0);
  const [draftSavedPulse, setDraftSavedPulse] = useState<boolean>(false);
  const [draftToast, setDraftToast] = useState<string | null>(null);

  const playheadRefValue = useRef(0);
  const playbackBusyRef = useRef(false);
  const thumbQueueRunning = useRef(false);
  const pendingThumbs = useRef<Array<{ id: string; url: string; duration: number }>>([]);
  const uploadSectionRef = useRef<HTMLDivElement | null>(null);

  const [transcript, setTranscript] = useState<string>('');
  const [isAnalyzing, setIsAnalyzing] = useState<boolean>(false);
  const [isExtractingAudio, setIsExtractingAudio] = useState<boolean>(false);
  const [isCuttingSilence, setIsCuttingSilence] = useState<boolean>(false);
  const [isScanningAssets, setIsScanningAssets] = useState<boolean>(false);
  const [isFullAutoRunning, setIsFullAutoRunning] = useState<boolean>(false);
  const [fullAutoStageText, setFullAutoStageText] = useState<string | null>(null);
  const [aiHealthError, setAiHealthError] = useState<string | null>(null);
  const [aiConfigured, setAiConfigured] = useState<boolean | null>(null);
  const [aiScanSummary, setAiScanSummary] = useState<string | null>(null);
  const [aiScanError, setAiScanError] = useState<string | null>(null);
  const [pacingNotice, setPacingNotice] = useState<string | null>(null);
  const [analyzeStatus, setAnalyzeStatus] = useState<string | null>(null);
  const [analyzeError, setAnalyzeError] = useState<string | null>(null);
  const [autoEditNotice, setAutoEditNotice] = useState<string | null>(null);
  const [isResearchingTrends, setIsResearchingTrends] = useState<boolean>(false);
  const [trendError, setTrendError] = useState<string | null>(null);

  const [exportOpen, setExportOpen] = useState<boolean>(false);
  const [autonomousOpen, setAutonomousOpen] = useState<boolean>(false);
  const [isAutonomousRunning, setIsAutonomousRunning] = useState<boolean>(false);
  const [productionJob, setProductionJob] = useState<ProductionJobState | null>(() =>
    loadPersistedJobState()
  );
  const [productionResult, setProductionResult] = useState<ProductionRunResult | null>(null);
  const [productionError, setProductionError] = useState<string | null>(null);
  const productionAbortRef = useRef<AbortController | null>(null);
  const [seekCommand, setSeekCommand] = useState<{ seqTime: number; nonce: number } | null>(null);
  const [bgmPeaks, setBgmPeaks] = useState<number[]>([]);
  const [bgmBeats, setBgmBeats] = useState<number[]>([]);
  const [bgmBpm, setBgmBpm] = useState<number>(0);
  const [isRunningLocalSmart, setIsRunningLocalSmart] = useState<boolean>(false);
  const quickUploadRef = useRef<HTMLInputElement>(null);
  const assetsRef = useRef<MediaAsset[]>([]);
  const perClipTranscriptRef = useRef<Map<string, RawTimedSubtitle[]>>(new Map());
  assetsRef.current = assets;

  // Lightweight Undo / Redo snapshot stack (max 25 steps)
  const pastRef = useRef<SequenceProject[]>([]);
  const futureRef = useRef<SequenceProject[]>([]);
  const projectRef = useRef<SequenceProject>(project);
  projectRef.current = project;
  const [historyMeta, setHistoryMeta] = useState({ canUndo: false, canRedo: false });

  const syncHistoryMeta = useCallback(() => {
    setHistoryMeta({
      canUndo: pastRef.current.length > 0,
      canRedo: futureRef.current.length > 0,
    });
  }, []);

  const recordHistory = useCallback(
    (snapshot: SequenceProject) => {
      pastRef.current.push(snapshot);
      if (pastRef.current.length > 25) {
        pastRef.current.shift();
      }
      futureRef.current = [];
      syncHistoryMeta();
    },
    [syncHistoryMeta]
  );

  const handleCommitHistory = useCallback(() => {
    recordHistory(projectRef.current);
  }, [recordHistory]);

  const handleUndo = useCallback(() => {
    const prev = pastRef.current.pop();
    if (!prev) return;
    futureRef.current.push(projectRef.current);
    setProject(prev);
    syncHistoryMeta();
  }, [syncHistoryMeta]);

  const handleRedo = useCallback(() => {
    const next = futureRef.current.pop();
    if (!next) return;
    pastRef.current.push(projectRef.current);
    setProject(next);
    syncHistoryMeta();
  }, [syncHistoryMeta]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) {
          handleRedo();
        } else {
          handleUndo();
        }
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd') {
        e.preventDefault();
        if (selectedSubtitleId) {
          setProject((prev) => {
            const idx = prev.subtitles.findIndex((s) => s.id === selectedSubtitleId);
            if (idx < 0) return prev;
            recordHistory(prev);
            const orig = prev.subtitles[idx];
            const len = Math.max(0.5, orig.end - orig.start);
            const clone = {
              ...orig,
              id: `sub-dup-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
              start: Number(orig.end.toFixed(2)),
              end: Number((orig.end + len).toFixed(2)),
            };
            const copy = [...prev.subtitles];
            copy.splice(idx + 1, 0, clone);
            setSelectedSubtitleId(clone.id);
            return { ...prev, subtitles: copy };
          });
        } else if (selectedClipId) {
          setProject((prev) => {
            const idx = prev.clips.findIndex((c) => c.id === selectedClipId);
            if (idx < 0) return prev;
            recordHistory(prev);
            const orig = prev.clips[idx];
            const clone: TimelineClip = {
              ...orig,
              id: `tclip-dup-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
              title: `${orig.title} (salin)`.slice(0, 42),
            };
            const copy = [...prev.clips];
            copy.splice(idx + 1, 0, clone);
            setSelectedClipId(clone.id);
            return { ...prev, clips: copy };
          });
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleUndo, handleRedo, selectedClipId, selectedSubtitleId, recordHistory]);

  // Decode real BGM audio waveform peaks & detect musical beats locally (100% free!)
  useEffect(() => {
    let cancelled = false;
    if (!project.bgmAssetId) {
      setBgmPeaks([]);
      setBgmBeats([]);
      setBgmBpm(0);
      return;
    }
    const bgmAsset = assets.find((a) => a.id === project.bgmAssetId);
    if (!bgmAsset) {
      setBgmPeaks([]);
      setBgmBeats([]);
      setBgmBpm(0);
      return;
    }
    computeAudioWaveformPeaks(bgmAsset.file, 96)
      .then((peaks) => {
        if (!cancelled) setBgmPeaks(peaks);
      })
      .catch(() => {
        if (!cancelled) setBgmPeaks([]);
      });
    detectBgmBeats(bgmAsset.file, 90)
      .then((res) => {
        if (!cancelled) {
          setBgmBeats(res.beats);
          setBgmBpm(res.bpm);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setBgmBeats([]);
          setBgmBpm(0);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [project.bgmAssetId, assets]);

  const readiness = useMemo(
    () => analyzeMaterialReadiness(activeBrief, assets),
    [activeBrief, assets]
  );

  const selectedClip = useMemo(
    () => project.clips.find((c) => c.id === selectedClipId) ?? project.clips[0] ?? null,
    [project.clips, selectedClipId]
  );

  // Restore saved active project, transcript, brief & uploaded media from IndexedDB on mount
  const workspaceHydratedRef = useRef(false);
  useEffect(() => {
    let cancelled = false;
    const savedLocal = loadActiveWorkspaceLocal();
    if (savedLocal.activeBrief && savedLocal.activeBrief.id) {
      setActiveBrief(savedLocal.activeBrief);
    } else if (savedLocal.activeBriefId) {
      const matched = briefs.find((b) => b.id === savedLocal.activeBriefId);
      if (matched) setActiveBrief(matched);
    }
    if (savedLocal.transcript) {
      setTranscript(savedLocal.transcript);
    }
    if (savedLocal.project && Array.isArray(savedLocal.project.clips)) {
      setProject(normalizeLoadedProject(savedLocal.project));
    }

    loadMediaAssetsFromIdb()
      .then((restored) => {
        if (cancelled) {
          restored.forEach((a) => URL.revokeObjectURL(a.objectUrl));
          return;
        }
        if (restored.length > 0) {
          setAssets((prev) => {
            const existingIds = new Set(prev.map((p) => p.id));
            const unique = restored.filter((r) => !existingIds.has(r.id));
            return unique.length > 0 ? [...prev, ...unique] : prev;
          });
          // Re-queue missing thumbnails silently in background
          let queuedAny = false;
          for (const asset of restored) {
            if (asset.kind === 'video' && !asset.thumbnailUrl) {
              pendingThumbs.current.push({
                id: asset.id,
                url: asset.objectUrl,
                duration: asset.duration,
              });
              queuedAny = true;
            }
          }
          if (queuedAny) {
            setTimeout(() => {
              drainThumbnailQueue();
            }, 350);
          }
        }
      })
      .finally(() => {
        if (!cancelled) workspaceHydratedRef.current = true;
      });

    return () => {
      cancelled = true;
    };
    // Run strictly once on mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Debounced auto-save active project, transcript, and brief so refresh never loses work
  useEffect(() => {
    if (!workspaceHydratedRef.current) return;
    const timer = window.setTimeout(() => {
      saveActiveWorkspaceLocal(project, transcript, activeBrief.id, activeBrief);
    }, 380);
    return () => window.clearTimeout(timer);
  }, [project, transcript, activeBrief]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_BRIEFS_KEY, JSON.stringify(briefs.filter((b) => b.isCustom)));
    } catch {
      // Ignore quota errors
    }
  }, [briefs]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_QUEUE_KEY, JSON.stringify(queue));
    } catch {
      // Ignore quota errors
    }
  }, [queue]);

  useEffect(() => {
    return () => {
      assetsRef.current.forEach((a) => URL.revokeObjectURL(a.objectUrl));
    };
  }, []);

  // Silent server AI readiness check (surfaces clear actionable banner ONLY if broken)
  useEffect(() => {
    let cancelled = false;
    fetch('/api/health')
      .then(async (res) => {
        const parsed = await readJsonSafe<{ ok?: boolean; aiConfigured?: boolean; error?: string }>(res);
        if (cancelled) return;
        if (!parsed.ok || !parsed.data?.ok) {
          setAiConfigured(false);
          const statusInfo = `HTTP ${res.status}`;
          const detail =
            parsed.data?.error || (res.status === 404 ? 'route /api/health tidak ditemukan' : '');
          setAiHealthError(
            `Endpoint AI gagal merespons (${statusInfo}${detail ? `: ${detail}` : ''}). Cek log deployment atau pastikan perubahan terbaru sudah di-deploy.`
          );
        } else if (!parsed.data.aiConfigured) {
          setAiConfigured(false);
          setAiHealthError(
            'GEMINI_API_KEY belum terdeteksi di server yang sedang aktif ini. Pastikan sudah terpasang di environment deployment Anda lalu Redeploy.'
          );
        } else {
          setAiConfigured(true);
          setAiHealthError(null);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setAiConfigured(false);
          const msg = err instanceof Error ? err.message : '';
          setAiHealthError(
            `Tidak bisa terhubung ke endpoint /api/health${msg ? ` (${msg})` : ''}. Periksa koneksi atau status deployment.`
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Process thumbnails strictly one-by-one ONLY when user is NOT playing/scrubbing (zero decoder contention!)
  const drainThumbnailQueue = useCallback(async () => {
    if (thumbQueueRunning.current) return;
    thumbQueueRunning.current = true;
    try {
      while (pendingThumbs.current.length > 0) {
        if (playbackBusyRef.current) {
          await new Promise((r) => setTimeout(r, 350));
          continue;
        }
        const job = pendingThumbs.current.shift();
        if (!job) break;
        const thumb = await captureVideoThumbnail(job.url, job.duration);
        if (thumb) {
          setAssets((prev) =>
            prev.map((a) => {
              if (a.id !== job.id) return a;
              const updated = { ...a, thumbnailUrl: thumb };
              saveMediaAssetToIdb(updated).catch(() => {});
              return updated;
            })
          );
        }
        await new Promise((r) => setTimeout(r, 120));
      }
    } finally {
      thumbQueueRunning.current = false;
    }
  }, []);

  const handleUploadFiles = useCallback(
    async (files: FileList | File[], defaultCategory?: AssetCategory) => {
      const fileArray = Array.from(files);
      if (fileArray.length === 0) return;

      // Probe metadata in parallel (fast, zero seek for MP4!)
      const newAssets: MediaAsset[] = await Promise.all(
        fileArray.map(async (file) => {
          const isAudio =
            file.type.startsWith('audio/') || /\.(mp3|wav|m4a|ogg|aac)$/i.test(file.name);
          const kind: 'video' | 'audio' = isAudio ? 'audio' : 'video';
          const objectUrl = URL.createObjectURL(file);
          const meta = await fastProbeMedia(objectUrl, kind);
          const category = defaultCategory ?? inferAssetCategory(file.name, kind);
          return {
            id: `asset-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            name: file.name,
            category,
            kind,
            objectUrl,
            file,
            duration: meta.duration,
            sizeBytes: file.size,
            width: meta.width,
            height: meta.height,
            createdAt: Date.now(),
          };
        })
      );

      setAssets((prev) => [...prev, ...newAssets]);
      // Persist uploaded media files locally in IndexedDB so refresh keeps everything intact
      saveMediaAssetsToIdb(newAssets).catch(() => {});

      // Queue background thumbnail extraction without blocking UI or upload!
      for (const asset of newAssets) {
        if (asset.kind === 'video') {
          pendingThumbs.current.push({
            id: asset.id,
            url: asset.objectUrl,
            duration: asset.duration,
          });
        }
      }
      setTimeout(() => {
        drainThumbnailQueue();
      }, 250);

      const firstAudio = newAssets.find((a) => a.kind === 'audio');
      if (firstAudio) {
        setProject((p) => (p.bgmAssetId ? p : { ...p, bgmAssetId: firstAudio.id }));
      }

      const newVideos = newAssets.filter((a) => a.kind === 'video');
      if (newVideos.length > 0) {
        setProject((prev) => {
          recordHistory(prev);
          const targetRatio = aspectRatioToNumber(prev.aspectRatio);
          const addedClips: TimelineClip[] = newVideos.map((v) => ({
            id: `tclip-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            assetId: v.id,
            title: v.name.replace(/\.[^/.]+$/, '').slice(0, 42),
            category: v.category,
            startTime: 0,
            endTime: Number(v.duration.toFixed(1)),
            fitMode: resolveSafeFitMode(v, v.category === 'bumper', targetRatio),
            focusX: 0.5,
            focusY: v.category === 'bumper' ? 0.5 : 0.4,
            zoom: 1,
            speed: 1,
            volume: 1,
          }));
          const merged = [...prev.clips, ...addedClips];
          merged.sort((a, b) => {
            if (a.category === 'bumper' && b.category !== 'bumper') return 1;
            if (a.category !== 'bumper' && b.category === 'bumper') return -1;
            return 0;
          });
          return {
            ...prev,
            title: prev.clips.length === 0 ? addedClips[0].title : prev.title,
            clips: merged,
          };
        });
      }
    },
    [drainThumbnailQueue, recordHistory]
  );

  const handleUpdateAssetCategory = useCallback((assetId: string, category: AssetCategory) => {
    setAssets((prev) => prev.map((a) => (a.id === assetId ? { ...a, category } : a)));
    setProject((prev) => ({
      ...prev,
      clips: prev.clips.map((c) => (c.assetId === assetId ? { ...c, category } : c)),
    }));
  }, []);

  const handleRemoveAsset = useCallback(
    (assetId: string) => {
      setAssets((prev) => {
        const target = prev.find((a) => a.id === assetId);
        if (target) URL.revokeObjectURL(target.objectUrl);
        return prev.filter((a) => a.id !== assetId);
      });
      deleteMediaAssetFromIdb(assetId).catch(() => {});
      setProject((prev) => {
        recordHistory(prev);
        return {
          ...prev,
          clips: prev.clips.filter((c) => c.assetId !== assetId),
          bgmAssetId: prev.bgmAssetId === assetId ? null : prev.bgmAssetId,
        };
      });
    },
    [recordHistory]
  );

  const handleAddAssetToTimeline = useCallback(
    (asset: MediaAsset) => {
      let createdId = '';
      setProject((prev) => {
        recordHistory(prev);
        const targetRatio = aspectRatioToNumber(prev.aspectRatio);
        const clip: TimelineClip = {
          id: `tclip-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          assetId: asset.id,
          title: asset.name.replace(/\.[^/.]+$/, '').slice(0, 42),
          category: asset.category,
          startTime: 0,
          endTime: Number(asset.duration.toFixed(1)),
          fitMode: resolveSafeFitMode(asset, asset.category === 'bumper', targetRatio),
          focusX: 0.5,
          focusY: asset.category === 'bumper' ? 0.5 : 0.4,
          zoom: 1,
          speed: 1,
          volume: 1,
        };
        createdId = clip.id;
        const next = [...prev.clips, clip];
        if (clip.category !== 'bumper') {
          const lastIdx = next.findIndex((c) => c.category === 'bumper');
          if (lastIdx >= 0 && lastIdx < next.length - 1) {
            next.pop();
            next.splice(lastIdx, 0, clip);
          }
        }
        return { ...prev, clips: next };
      });
      if (createdId) setSelectedClipId(createdId);
    },
    [recordHistory]
  );

  const handleUpdateClip = useCallback((clipId: string, patch: Partial<TimelineClip>) => {
    setProject((prev) => ({
      ...prev,
      clips: prev.clips.map((c) => (c.id === clipId ? { ...c, ...patch } : c)),
    }));
  }, []);

  const handleSplitClipAtTime = useCallback(
    (seqTime: number) => {
      setProject((prev) => {
        const res = resolveClipAtSequenceTime(prev.clips, seqTime);
        if (!res || !isPlayheadInsideClip(seqTime, res.slot.seqStart, res.slot.seqEnd, 0.5)) {
          return prev;
        }
        recordHistory(prev);
        const orig = res.slot.clip;
        const splitPoint = Number(res.sourceTime.toFixed(2));
        const first: TimelineClip = { ...orig, endTime: splitPoint };
        const second: TimelineClip = {
          ...orig,
          id: `tclip-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          startTime: splitPoint,
          title: `${orig.title} (2)`.slice(0, 42),
        };
        const copy = [...prev.clips];
        copy.splice(res.index, 1, first, second);
        setSelectedClipId(second.id);
        return { ...prev, clips: copy };
      });
    },
    [recordHistory]
  );

  const handleMoveClip = useCallback(
    (clipId: string, dir: -1 | 1) => {
      setProject((prev) => {
        const idx = prev.clips.findIndex((c) => c.id === clipId);
        const targetIdx = idx + dir;
        if (idx < 0 || targetIdx < 0 || targetIdx >= prev.clips.length) return prev;
        recordHistory(prev);
        const copy = [...prev.clips];
        const [item] = copy.splice(idx, 1);
        copy.splice(targetIdx, 0, item);
        return { ...prev, clips: copy };
      });
    },
    [recordHistory]
  );

  const handleRemoveClip = useCallback(
    (clipId: string) => {
      setProject((prev) => {
        recordHistory(prev);
        return {
          ...prev,
          clips: prev.clips.filter((c) => c.id !== clipId),
        };
      });
      setSelectedClipId((cur) => (cur === clipId ? null : cur));
    },
    [recordHistory]
  );

  const handleDuplicateClip = useCallback(
    (clipId: string) => {
      setProject((prev) => {
        const idx = prev.clips.findIndex((c) => c.id === clipId);
        if (idx < 0) return prev;
        recordHistory(prev);
        const orig = prev.clips[idx];
        const clone: TimelineClip = {
          ...orig,
          id: `tclip-dup-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          title: `${orig.title} (salin)`.slice(0, 42),
        };
        const copy = [...prev.clips];
        copy.splice(idx + 1, 0, clone);
        setSelectedClipId(clone.id);
        return { ...prev, clips: copy };
      });
    },
    [recordHistory]
  );

  const handleInsertAssetAt = useCallback(
    (asset: MediaAsset, insertIndex?: number) => {
      let createdId = '';
      setProject((prev) => {
        recordHistory(prev);
        const targetRatio = aspectRatioToNumber(prev.aspectRatio);
        const clip: TimelineClip = {
          id: `tclip-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          assetId: asset.id,
          title: asset.name.replace(/\.[^/.]+$/, '').slice(0, 42),
          category: asset.category,
          startTime: 0,
          endTime: Number(asset.duration.toFixed(1)),
          fitMode: resolveSafeFitMode(asset, asset.category === 'bumper', targetRatio),
          focusX: 0.5,
          focusY: asset.category === 'bumper' ? 0.5 : 0.4,
          zoom: 1,
          speed: 1,
          volume: 1,
        };
        createdId = clip.id;
        const next = [...prev.clips];
        if (typeof insertIndex === 'number' && insertIndex >= 0 && insertIndex <= next.length) {
          next.splice(insertIndex, 0, clip);
        } else {
          next.push(clip);
          if (clip.category !== 'bumper') {
            const lastIdx = next.findIndex((c) => c.category === 'bumper');
            if (lastIdx >= 0 && lastIdx < next.length - 1) {
              next.pop();
              next.splice(lastIdx, 0, clip);
            }
          }
        }
        return { ...prev, clips: next };
      });
      if (createdId) setSelectedClipId(createdId);
    },
    [recordHistory]
  );

  const handleAddSubtitleAtPlayhead = useCallback(
    (seqTime: number) => {
      const id = `sub-man-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`;
      setProject((prev) => {
        const total = prev.clips.reduce(
          (acc, c) => acc + Math.max(0.1, (c.endTime - c.startTime) / (c.speed || 1)),
          0
        );
        if (total <= 0.4) return prev;
        recordHistory(prev);
        const start = Number(Math.max(0, Math.min(total - 0.5, seqTime)).toFixed(2));
        const end = Number(Math.min(total, start + 2.0).toFixed(2));
        const nextSubs = [...prev.subtitles, { id, start, end, text: 'Teks baru' }].sort(
          (a, b) => a.start - b.start
        );
        return { ...prev, subtitles: nextSubs };
      });
      setSelectedSubtitleId(id);
    },
    [recordHistory]
  );

  const handleDuplicateSubtitle = useCallback(
    (subId: string) => {
      setProject((prev) => {
        const idx = prev.subtitles.findIndex((s) => s.id === subId);
        if (idx < 0) return prev;
        recordHistory(prev);
        const orig = prev.subtitles[idx];
        const len = Math.max(0.5, orig.end - orig.start);
        const total = prev.clips.reduce(
          (acc, c) => acc + Math.max(0.1, (c.endTime - c.startTime) / (c.speed || 1)),
          0
        );
        const nextStart = Math.min(Math.max(0, total - 0.4), orig.end);
        const nextEnd = Math.min(Math.max(nextStart + 0.4, total), nextStart + len);
        const clone = {
          ...orig,
          id: `sub-dup-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
          start: Number(nextStart.toFixed(2)),
          end: Number(nextEnd.toFixed(2)),
        };
        const copy = [...prev.subtitles];
        copy.splice(idx + 1, 0, clone);
        setSelectedSubtitleId(clone.id);
        return { ...prev, subtitles: copy };
      });
    },
    [recordHistory]
  );

  const handleRemoveSubtitle = useCallback(
    (subId: string) => {
      setProject((prev) => {
        recordHistory(prev);
        return { ...prev, subtitles: prev.subtitles.filter((s) => s.id !== subId) };
      });
      setSelectedSubtitleId((cur) => (cur === subId ? null : cur));
    },
    [recordHistory]
  );

  const handleUpdateProject = useCallback((patch: Partial<SequenceProject>) => {
    setProject((prev) => ({ ...prev, ...patch }));
  }, []);

  const handleSelectBgm = useCallback(
    (id: string | null) => {
      setProject((p) => {
        recordHistory(p);
        return { ...p, bgmAssetId: id };
      });
    },
    [recordHistory]
  );

  const applyBriefToProject = useCallback(
    (brief: CampaignBrief) => {
      setActiveBrief(brief);
      const stylePreset = getRecommendedPresetForMode(brief.mode);
      setProject((prev) => {
        recordHistory(prev);
        const switchedBrief = prev.briefId !== brief.id;
        return {
          ...prev,
          briefId: brief.id,
          aspectRatio: brief.aspectRatio,
          ...presetToProjectPatch(stylePreset),
          persistentLabel: brief.optionalScreenLabel,
          showPersistentLabel: Boolean(brief.optionalScreenLabel),
          ctaBannerText: brief.requiredCta,
          caption: enforceBriefCaption(
            switchedBrief ? brief.requiredCta || '' : prev.caption || brief.requiredCta || '',
            brief
          ),
          hashtags: brief.requiredHashtags.length > 0 ? [...brief.requiredHashtags] : prev.hashtags,
          trendResearch: switchedBrief ? undefined : prev.trendResearch,
          hookOptions: switchedBrief ? undefined : prev.hookOptions,
          hookText: switchedBrief ? brief.recommendedHooks[0] ?? '' : prev.hookText,
          showHookBanner: switchedBrief ? Boolean(brief.recommendedHooks[0]) : prev.showHookBanner,
        };
      });
    },
    [recordHistory]
  );

  const handleApplyViralPreset = useCallback(
    (presetId: ViralStylePresetId) => {
      const preset = getViralStylePreset(presetId);
      setProject((prev) => {
        recordHistory(prev);
        return {
          ...prev,
          ...presetToProjectPatch(preset),
          clips:
            prev.clips.length > 0
              ? applyAutoPunchZoom(prev.clips, preset.recommendedZoom)
              : prev.clips,
          aiDirectorNote: undefined,
        };
      });
      setPacingNotice(`Gaya "${preset.label}" aktif — warna, transisi, SFX & zoom otomatis diselaraskan.`);
    },
    [recordHistory]
  );

  const handleSelectBriefTemplate = useCallback(
    (id: string) => {
      const found = briefs.find((b) => b.id === id);
      if (found) applyBriefToProject(found);
    },
    [briefs, applyBriefToProject]
  );

  const handleUpdateBrief = useCallback((patch: Partial<CampaignBrief>) => {
    setAutoEditNotice(null);
    setActiveBrief((prev) => ({ ...prev, ...patch }));
  }, []);

  const runAiAssetScan = useCallback(
    async (
      targetBrief: CampaignBrief,
      targetAssets: MediaAsset[],
      extraTrendContext?: string
    ): Promise<{
      updatedAssets: MediaAsset[];
      selectedConcept?: string;
      storyArc?: string;
      briefCompliance?: Array<{ rule: string; status: 'met' | 'warning'; note: string }>;
      overallSummary: string;
      suggestedHook: string;
      hookOptions: string[];
      scoredHooks: ScoredHookOption[];
      viralityScore?: number;
      scoreBreakdown?: ViralityScoreBreakdown;
      suggestedCaption: string;
      hasAnyBakedSubtitles: boolean;
      editDirection: AiEditDirection;
      cueSheet: CueSheetItem[];
      latencyMs?: number;
    }> => {
      const allVideos = targetAssets.filter((a) => a.kind === 'video');
      if (allVideos.length === 0) {
        throw new Error('Upload minimal 1 video untuk dianalisa AI.');
      }

      setAiScanError(null);

      // Keep each /api/scan-assets call well below Vercel's 4.5 MB body limit and 60s timeout.
      // When >8 videos are uploaded, batch in chunks of 8 and merge results cleanly.
      const MAX_STORYBOARD_BYTES = 2_800_000;
      const BATCH_SIZE = 8;
      const videoBatches: MediaAsset[][] = [];
      for (let i = 0; i < allVideos.length; i += BATCH_SIZE) {
        videoBatches.push(allVideos.slice(i, i + BATCH_SIZE));
      }

      const buildPayloadForBatch = async (videos: MediaAsset[]) => {
        const payloadAssets: Array<{
          id: string;
          name: string;
          duration: number;
          width?: number;
          height?: number;
          storyboard?: string;
          frameTimestamps?: number[];
          frames?: string[];
          audioPeaks?: Array<{ start: number; end: number; score: number }>;
        }> = [];

        const videoCount = videos.length;
        const adaptiveFrames = videoCount >= 6 ? 6 : videoCount >= 4 ? 9 : 12;
        const adaptiveQuality = videoCount >= 6 ? 0.58 : videoCount >= 4 ? 0.68 : 0.74;
        let totalB64Bytes = 0;

        for (const v of videos) {
          const audioPeaks =
            v.category !== 'bumper' &&
            !v.name.toLowerCase().includes('bumper') &&
            v.sizeBytes <= 95 * 1024 * 1024 &&
            v.duration >= 3
              ? await findPeakMomentsInAsset(v.file, 0, v.duration, 4, 5).catch(() => [])
              : [];
          const remainingBudget = MAX_STORYBOARD_BYTES - totalB64Bytes;
          if (remainingBudget < 90_000) {
            payloadAssets.push({
              id: v.id,
              name: v.name,
              duration: v.duration,
              width: v.width,
              height: v.height,
              audioPeaks: audioPeaks.length > 0 ? audioPeaks : undefined,
            });
            continue;
          }
          const compactFallback = remainingBudget < 450_000;
          const peakMidpoints = audioPeaks.map((p) => Number(((p.start + p.end) / 2).toFixed(1)));
          const isPortrait = (v.height ?? 0) > (v.width ?? 0);
          const board = await captureTimestampedStoryboard(
            v.objectUrl,
            v.duration,
            compactFallback ? 4 : adaptiveFrames,
            compactFallback ? 0.48 : adaptiveQuality,
            peakMidpoints,
            isPortrait
          );
          if (board && board.base64) {
            totalB64Bytes += board.base64.length;
            payloadAssets.push({
              id: v.id,
              name: v.name,
              duration: v.duration,
              width: v.width,
              height: v.height,
              storyboard: board.base64,
              frameTimestamps: board.frameTimestamps,
              audioPeaks: audioPeaks.length > 0 ? audioPeaks : undefined,
            });
          } else {
            const frames = await captureSampleFramesForAi(v.objectUrl, v.duration, 3);
            totalB64Bytes += frames.reduce((sum, f) => sum + f.length, 0);
            payloadAssets.push({
              id: v.id,
              name: v.name,
              duration: v.duration,
              width: v.width,
              height: v.height,
              frames,
              audioPeaks: audioPeaks.length > 0 ? audioPeaks : undefined,
            });
          }
        }
        return payloadAssets;
      };

      const briefPayload = {
        title: targetBrief.title,
        mode: targetBrief.mode,
        aspectRatio: targetBrief.aspectRatio,
        objective: targetBrief.objective,
        rawBrief: targetBrief.rawBrief,
        minDuration: targetBrief.minDuration,
        maxDuration: targetBrief.maxDuration,
        maxHookPercent: targetBrief.maxHookPercent,
        requireBumperEnding: Boolean(targetBrief.requireBumperEnding),
        requireReactionFootage: Boolean(targetBrief.requireReactionFootage),
        requireMixingAsset: Boolean(targetBrief.requireMixingAsset),
        castList: targetBrief.castList.map((c) =>
          c.role ? `${c.name} (${c.role})` : c.name
        ),
        requiredCta: targetBrief.requiredCta,
        requiredPromoMessage: targetBrief.requiredPromoMessage,
        requiredHookKeywords: targetBrief.requiredHookKeywords,
        editorialConcepts: targetBrief.editorialConcepts,
        prohibitedRules: targetBrief.prohibitedRules,
        editingStandards: targetBrief.editingStandards,
        endingOrder: targetBrief.endingOrder,
        requiredHashtags: targetBrief.requiredHashtags,
        bannedWords: targetBrief.bannedWords,
      };
      const transcriptHintPayload = [extraTrendContext?.trim() || '', transcript.trim()]
        .filter(Boolean)
        .join('\n\n')
        .slice(0, 4200) || undefined;

      type ScanRespPayload = {
        selectedConcept?: string;
        storyArc?: string;
        briefCompliance?: Array<{ rule?: string; status?: string; note?: string }>;
        overallSummary?: string;
        suggestedHook?: string;
        hookOptions?: unknown[];
        scoredHooks?: Array<{ text?: string; angle?: string; score?: number }>;
        viralityScore?: number;
        scoreBreakdown?: ViralityScoreBreakdown;
        suggestedCaption?: string;
        cueSheet?: unknown[];
        editDirection?: Record<string, unknown>;
        latencyMs?: number;
        assets?: Array<{
          id: string;
          category: AssetCategory;
          hasBakedSubtitles: boolean;
          visualSummary: string;
          orderRank: number;
          matchesBrief: boolean;
          briefNote?: string;
        }>;
      };

      const callScanBatch = async (batchVideos: MediaAsset[]) => {
        const payloadAssets = await buildPayloadForBatch(batchVideos);
        const response = await fetch('/api/scan-assets', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            brief: briefPayload,
            assets: payloadAssets,
            transcriptHint: transcriptHintPayload,
          }),
        });
        const res = await readJsonSafe<ScanRespPayload>(response);
        if (!res.ok || !res.data) {
          throw new Error(res.error || 'Gagal menganalisa isi video.');
        }
        return res.data;
      };

      const mergedAssetResults: NonNullable<ScanRespPayload['assets']> = [];
      let primaryCueSheet: unknown[] = [];
      let primaryData: ScanRespPayload | null = null;
      let totalLatency = 0;

      for (let b = 0; b < videoBatches.length; b++) {
        const batchData = await callScanBatch(videoBatches[b]);
        totalLatency += Number(batchData.latencyMs) || 0;
        if (Array.isArray(batchData.assets)) {
          mergedAssetResults.push(...batchData.assets);
        }
        if (b === 0) {
          primaryData = batchData;
          primaryCueSheet = Array.isArray(batchData.cueSheet) ? [...batchData.cueSheet] : [];
        } else if (primaryData && Array.isArray(batchData.cueSheet)) {
          // Retain bumper additions from later batches without replacing the primary narrative
          const existingIds = new Set(
            primaryCueSheet.map((item) => String((item as { assetId?: unknown })?.assetId ?? ''))
          );
          const extraCuts = batchData.cueSheet.filter((item) => {
            const o = item as { assetId?: unknown; role?: unknown };
            return o?.role === 'bumper' && !existingIds.has(String(o?.assetId ?? ''));
          });
          if (extraCuts.length > 0) {
            primaryCueSheet.push(...extraCuts);
          }
        }
      }

      if (!primaryData) {
        throw new Error('Gagal menganalisa isi video.');
      }
      const parsed = {
        ok: true,
        data: {
          ...primaryData,
          cueSheet: primaryCueSheet,
          assets: mergedAssetResults,
          latencyMs: totalLatency,
        },
      };

      const resultMap = new Map((parsed.data.assets ?? []).map((item) => [item.id, item]));
      const updatedAssets = targetAssets.map((asset) => {
        const hit = resultMap.get(asset.id);
        if (!hit) return asset;
        const safeCategory: AssetCategory = [
          'hook',
          'reaksi',
          'trailer',
          'bloopers',
          'bumper',
          'other',
        ].includes(hit.category)
          ? hit.category
          : asset.category;
        return {
          ...asset,
          category: safeCategory,
          aiScanned: true,
          visualSummary: String(hit.visualSummary || '').trim(),
          hasBakedSubtitles: Boolean(hit.hasBakedSubtitles),
          aiOrderRank: Number.isFinite(hit.orderRank) ? hit.orderRank : undefined,
          matchesBrief: hit.matchesBrief !== false,
          briefNote: hit.briefNote ? String(hit.briefNote).trim() : undefined,
        };
      });

      const bodyVideoAssets = updatedAssets.filter(
        (a) => a.kind === 'video' && a.category !== 'bumper'
      );
      const hasAnyBakedSubtitles =
        bodyVideoAssets.length > 0 && bodyVideoAssets.every((a) => Boolean(a.hasBakedSubtitles));
      const cleanHookOptions = Array.isArray(parsed.data.hookOptions)
        ? parsed.data.hookOptions
            .map((h) => scrubBannedWords(String(h || ''), targetBrief.bannedWords).clean.trim())
            .filter((h) => h.length >= 4)
            .slice(0, 3)
        : [];
      const cleanScoredHooks: ScoredHookOption[] = Array.isArray(parsed.data.scoredHooks)
        ? parsed.data.scoredHooks
            .map((sh) => ({
              text: scrubBannedWords(String(sh?.text || ''), targetBrief.bannedWords).clean.trim(),
              angle: String(sh?.angle || 'Curiosity').trim(),
              score: Math.max(10, Math.min(99, Math.round(Number(sh?.score) || 75))),
            }))
            .filter((sh) => sh.text.length >= 4)
            .slice(0, 5)
        : [];
      const cleanHook = scrubBannedWords(
        String(parsed.data.suggestedHook || cleanScoredHooks[0]?.text || cleanHookOptions[0] || ''),
        targetBrief.bannedWords
      ).clean;
      const mergedHookOptions =
        cleanHookOptions.length > 0
          ? Array.from(new Set([cleanHook, ...cleanHookOptions].filter(Boolean))).slice(0, 3)
          : cleanHook
            ? [cleanHook]
            : [];
      const enforcedCaption = parsed.data.suggestedCaption
        ? enforceBriefCaption(String(parsed.data.suggestedCaption), targetBrief)
        : '';

      const editDirection = sanitizeAiEditDirection(parsed.data.editDirection, targetBrief.mode);
      const cueSheet = sanitizeAiCueSheet(parsed.data.cueSheet, updatedAssets, targetBrief);

      const viralityScore = Number.isFinite(Number(parsed.data.viralityScore))
        ? Math.max(10, Math.min(99, Math.round(Number(parsed.data.viralityScore))))
        : undefined;
      const scoreBreakdown =
        parsed.data.scoreBreakdown && typeof parsed.data.scoreBreakdown === 'object'
          ? {
              hook: Math.max(0, Math.min(100, Math.round(Number(parsed.data.scoreBreakdown.hook) || 0))),
              pacing: Math.max(0, Math.min(100, Math.round(Number(parsed.data.scoreBreakdown.pacing) || 0))),
              emotion: Math.max(0, Math.min(100, Math.round(Number(parsed.data.scoreBreakdown.emotion) || 0))),
              clarity: Math.max(0, Math.min(100, Math.round(Number(parsed.data.scoreBreakdown.clarity) || 0))),
            }
          : undefined;

      const cleanCompliance = Array.isArray(parsed.data.briefCompliance)
        ? parsed.data.briefCompliance
            .map((item) => {
              const rule = String(item?.rule || '').trim();
              if (!rule) return null;
              const status: 'met' | 'warning' =
                String(item?.status || '').toLowerCase() === 'warning' ? 'warning' : 'met';
              return { rule, status, note: String(item?.note || '').trim() };
            })
            .filter((x): x is { rule: string; status: 'met' | 'warning'; note: string } => Boolean(x))
            .slice(0, 10)
        : undefined;

      return {
        updatedAssets,
        selectedConcept: parsed.data.selectedConcept
          ? String(parsed.data.selectedConcept).trim()
          : undefined,
        storyArc: parsed.data.storyArc ? String(parsed.data.storyArc).trim() : undefined,
        briefCompliance: cleanCompliance && cleanCompliance.length > 0 ? cleanCompliance : undefined,
        overallSummary: String(parsed.data.overallSummary || '').trim(),
        suggestedHook: cleanHook,
        hookOptions: mergedHookOptions,
        scoredHooks: cleanScoredHooks,
        viralityScore,
        scoreBreakdown,
        suggestedCaption: enforcedCaption,
        hasAnyBakedSubtitles,
        editDirection,
        cueSheet,
        latencyMs: parsed.data.latencyMs,
      };
    },
    [transcript]
  );

  const handleScanAssetsWithAi = useCallback(async () => {
    setAiScanError(null);
    setAiScanSummary(null);
    if (!assets.some((a) => a.kind === 'video')) {
      setAiScanError('Upload minimal 1 video dulu untuk dianalisa AI.');
      return;
    }
    setIsScanningAssets(true);
    setFullAutoStageText('AI sedang membaca frame & menganalisa isi video...');
    try {
      const scan = await runAiAssetScan(activeBrief, assets);
      setAssets(scan.updatedAssets);

      // Sync categories, per-clip baked-subtitle flags & AI Creative Director style/FX/SFX
      const assetById = new Map(scan.updatedAssets.map((a) => [a.id, a]));
      setProject((prev) => ({
        ...prev,
        clips: prev.clips.map((c) => {
          const hitAsset = assetById.get(c.assetId);
          if (!hitAsset) return c;
          return {
            ...c,
            category: hitAsset.category,
            hasBakedSubtitles: hitAsset.category !== 'bumper' && Boolean(hitAsset.hasBakedSubtitles),
          };
        }),
        ...directionToProjectPatch(scan.editDirection),
        cueSheet: scan.cueSheet,
        hookOptions: scan.hookOptions.length > 0 ? scan.hookOptions : prev.hookOptions,
        scoredHooks: scan.scoredHooks.length > 0 ? scan.scoredHooks : prev.scoredHooks,
        viralityScore: scan.viralityScore ?? prev.viralityScore,
        scoreBreakdown: scan.scoreBreakdown ?? prev.scoreBreakdown,
        hookText: scan.suggestedHook || prev.hookText,
        showHookBanner: Boolean(scan.suggestedHook || prev.hookText),
        caption: prev.caption.trim() || scan.suggestedCaption,
        suppressSubtitlesForBaked: scan.hasAnyBakedSubtitles ? true : false,
      }));

      const lat =
        typeof scan.latencyMs === 'number' ? ` (${(scan.latencyMs / 1000).toFixed(1)} dtk)` : '';
      const bakedCount = scan.updatedAssets.filter(
        (a) => a.kind === 'video' && a.category !== 'bumper' && Boolean(a.hasBakedSubtitles)
      ).length;
      const bakedNote = bakedCount > 0
        ? ` Subtitle bawaan terdeteksi pada ${bakedCount} klip (teks ganda disembunyikan khusus klip tersebut).`
        : '';
      setAiScanSummary(`${scan.overallSummary || 'Analisa video selesai.'}${lat}${bakedNote}`);
    } catch (err) {
      setAiScanError(err instanceof Error ? err.message : 'Gagal menganalisa video dengan AI.');
    } finally {
      setIsScanningAssets(false);
      setFullAutoStageText(null);
    }
  }, [assets, activeBrief, runAiAssetScan]);

  const handleJumpToMissing = useCallback(() => {
    uploadSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, []);

  const handlePlaybackActivityChange = useCallback(
    (busy: boolean) => {
      playbackBusyRef.current = busy;
      if (!busy && pendingThumbs.current.length > 0) {
        drainThumbnailQueue();
      }
    },
    [drainThumbnailQueue]
  );

  const callAiParseBrief = useCallback(async (rawBrief: string) => {
    const response = await fetch('/api/parse-brief', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rawBrief }),
    });
    const parsed = await readJsonSafe<Partial<CampaignBrief> & { latencyMs?: number }>(response);
    if (!parsed.ok || !parsed.data) throw new Error(parsed.error || 'Gagal mengurai brief.');
    return parsed.data;
  }, []);

  const handleAiParseIntoActiveBrief = useCallback(
    async (rawBrief: string) => {
      const parsed = await callAiParseBrief(rawBrief);
      handleUpdateBrief({
        ...parsed,
        rawBriefParsedSignature: computeRawBriefSig(rawBrief),
      });
      return { latencyMs: parsed.latencyMs };
    },
    [callAiParseBrief, handleUpdateBrief]
  );

  const handleRunAiAnalysis = useCallback(async () => {
    setAnalyzeError(null);
    setAnalyzeStatus(null);
    setIsAnalyzing(true);
    try {
      const hasRealTranscript = transcript.trim().length >= 12;
      const clipSummary = project.clips
        .map((c, idx) => `${idx + 1}. [${c.category}] ${c.title} (${(c.endTime - c.startTime).toFixed(1)}s)`)
        .join('\n');
      const composedTranscript = hasRealTranscript
        ? transcript.trim()
        : clipSummary
          ? `Catatan susunan klip (TANPA transkrip dialog — jangan buat subtitle):\n${clipSummary}`
          : '';

      if (composedTranscript.length < 10) {
        throw new Error('Tambahkan klip ke timeline atau tempel transkrip terlebih dahulu.');
      }

      const response = await fetch('/api/analyze-brief', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          brief: activeBrief,
          transcript: composedTranscript,
          durationSeconds: Math.max(
            activeBrief.minDuration,
            project.clips.reduce((a, c) => a + (c.endTime - c.startTime), 0) || 30
          ),
          niche: activeBrief.mode,
          sourceTitle: project.title,
        }),
      });
      const res = await readJsonSafe<{
        clips?: Array<Record<string, unknown>>;
        latencyMs?: number;
      }>(response);
      if (!res.ok || !res.data) {
        throw new Error(res.error || 'Analisis gagal diproses.');
      }

      const firstClip = Array.isArray(res.data.clips) ? res.data.clips[0] : null;
      if (firstClip) {
        const cleanHook = scrubBannedWords(
          String(firstClip.hookText || ''),
          activeBrief.bannedWords
        ).clean;
        const rawSubs =
          hasRealTranscript && Array.isArray(firstClip.subtitles)
            ? sanitizeAiSubtitleRows(firstClip.subtitles).map((s, i) => ({
                id: `sub-ai-${Date.now()}-${i}`,
                start: s.start,
                end: s.end,
                text: s.text,
                highlightWord: s.highlightWord,
              }))
            : [];
        const viralSubs = rawSubs.length > 0 ? chunkSubtitlesForViral(rawSubs, 3) : [];
        const enforcedCap = enforceBriefCaption(
          String(firstClip.caption || project.caption),
          activeBrief
        );
        const mergedTags = Array.from(
          new Set([
            ...activeBrief.requiredHashtags,
            ...(Array.isArray(firstClip.hashtags)
              ? firstClip.hashtags.map((h: unknown) => String(h))
              : []),
          ])
        );

        setProject((prev) => ({
          ...prev,
          hookText: cleanHook || prev.hookText,
          showHookBanner: true,
          caption: enforcedCap,
          hashtags: mergedTags.length > 0 ? mergedTags : prev.hashtags,
          subtitles: viralSubs.length > 0 ? viralSubs : prev.subtitles,
        }));
        const lat =
          typeof res.data.latencyMs === 'number'
            ? ` (${(res.data.latencyMs / 1000).toFixed(1)} dtk)`
            : '';
        setAnalyzeStatus(
          viralSubs.length > 0
            ? `Selesai${lat}: hook, caption brief & ${viralSubs.length} subtitle pendek siap.`
            : `Selesai${lat}: hook & caption sinkron brief siap (tanpa subtitle palsu).`
        );
      }
    } catch (err) {
      setAnalyzeError(err instanceof Error ? err.message : 'Gagal menganalisis.');
      setAnalyzeStatus(null);
    } finally {
      setIsAnalyzing(false);
    }
  }, [transcript, project.clips, project.title, project.caption, activeBrief]);

  const handleRewriteHookAi = useCallback(async () => {
    const visualContext = assets
      .filter((a) => a.kind === 'video' && a.aiScanned && a.visualSummary)
      .map((a) => `[${a.category}] ${a.name}: ${a.visualSummary}`)
      .join(' | ');
    const trendContext = project.trendResearch
      ? [
          project.trendResearch.detectedFigures?.length
            ? `Tokoh: ${project.trendResearch.detectedFigures.map((f) => `${f.name} (${f.role})`).join(', ')}`
            : '',
          project.trendResearch.trendingTopics?.length
            ? `Tren: ${project.trendResearch.trendingTopics.join(' | ')}`
            : '',
          project.trendResearch.researchSummary
            ? `Ringkasan: ${project.trendResearch.researchSummary.slice(0, 400)}`
            : '',
        ]
          .filter(Boolean)
          .join('\n')
      : '';

    const response = await fetch('/api/rewrite-hook', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        currentHook: project.hookText,
        clipTitle: project.title,
        briefTitle: activeBrief.title,
        briefObjective: activeBrief.objective || activeBrief.rawBrief,
        visualContext,
        trendContext,
        mode: activeBrief.mode,
        platform: activeBrief.allowedPlatforms.join(', '),
        requiredHashtags: activeBrief.requiredHashtags,
        requiredCta: activeBrief.requiredCta,
        requiredPromoMessage: activeBrief.requiredPromoMessage,
        requiredHookKeywords: activeBrief.requiredHookKeywords,
        editorialConcepts: activeBrief.editorialConcepts,
        prohibitedRules: activeBrief.prohibitedRules,
        editingStandards: activeBrief.editingStandards,
        endingOrder: activeBrief.endingOrder,
        bannedWords: activeBrief.bannedWords,
        narratives: activeBrief.narratives,
        recommendedHooks: activeBrief.recommendedHooks,
        castList: activeBrief.castList.map((c) =>
          c.role ? `${c.name} (${c.role})` : c.name
        ),
        optionalScreenLabel: activeBrief.optionalScreenLabel,
        maxHookPercent: activeBrief.maxHookPercent,
        minDuration: activeBrief.minDuration,
        maxDuration: activeBrief.maxDuration,
      }),
    });
    const res = await readJsonSafe<{
      hooks: string[];
      caption: string;
      suggestedHashtags?: string[];
      latencyMs?: number;
    }>(response);
    if (!res.ok || !res.data) throw new Error(res.error || 'Gagal membuat variasi hook.');

    const cleanHooks = (res.data.hooks || [])
      .map((h) => scrubBannedWords(String(h), activeBrief.bannedWords).clean)
      .filter(Boolean);
    const enforcedCaption = enforceBriefCaption(res.data.caption || '', activeBrief);
    return {
      ...res.data,
      hooks: cleanHooks,
      caption: enforcedCaption,
    };
  }, [assets, project.hookText, project.title, activeBrief]);

  const showDraftToast = useCallback((msg: string) => {
    setDraftToast(msg);
    window.setTimeout(() => {
      setDraftToast((prev) => (prev === msg ? null : prev));
    }, 2400);
  }, []);

  const handleSaveToQueue = useCallback(() => {
    setQueue((prev) => {
      const exists = prev.some((q) => q.id === project.id);
      return exists ? prev.map((q) => (q.id === project.id ? project : q)) : [project, ...prev];
    });
    setDraftSavedPulse(true);
    window.setTimeout(() => setDraftSavedPulse(false), 1800);
    showDraftToast(`Draft "${project.title}" tersimpan.`);
  }, [project, showDraftToast]);

  const handleSaveAsNewDraft = useCallback(() => {
    const now = Date.now();
    const baseName = project.title.replace(/\s*\(Salinan(?:\s+\d+)?\)$/i, '').trim() || 'Klip Baru';
    const copy: SequenceProject = {
      ...project,
      id: `proj-${now}`,
      title: `${baseName} (Salinan)`,
      createdAt: now,
    };
    setQueue((prev) => [copy, ...prev]);
    setProject(copy);
    setDraftSavedPulse(true);
    window.setTimeout(() => setDraftSavedPulse(false), 1800);
    showDraftToast(`Salinan "${copy.title}" dibuat & dibuka.`);
  }, [project, showDraftToast]);

  const handleNewProject = useCallback(
    (saveCurrentFirst: boolean) => {
      if (saveCurrentFirst && project.clips.length > 0) {
        setQueue((prev) => {
          const exists = prev.some((q) => q.id === project.id);
          return exists ? prev.map((q) => (q.id === project.id ? project : q)) : [project, ...prev];
        });
      }
      const fresh = createInitialProject(activeBrief);
      pastRef.current = [];
      futureRef.current = [];
      setHistoryMeta({ canUndo: false, canRedo: false });
      setProject(fresh);
      setSelectedClipId(null);
      setSelectedSubtitleId(null);
      setPacingNotice(null);
      setAutoEditNotice(null);
      setAnalyzeStatus(null);
      setAnalyzeError(null);
      setSeekCommand({ seqTime: 0, nonce: Date.now() });
      setActiveView('studio');
      showDraftToast(
        saveCurrentFirst && project.clips.length > 0
          ? 'Draft disimpan · proyek baru siap (bahan video tetap ada).'
          : 'Proyek baru siap (bahan video tetap ada).'
      );
    },
    [project, activeBrief, showDraftToast]
  );

  const handleDuplicateDraft = useCallback(
    (source: SequenceProject) => {
      const now = Date.now();
      const baseName = source.title.replace(/\s*\(Salinan(?:\s+\d+)?\)$/i, '').trim() || 'Klip Baru';
      const copy: SequenceProject = {
        ...source,
        id: `proj-${now}`,
        title: `${baseName} (Salinan)`,
        createdAt: now,
      };
      setQueue((prev) => [copy, ...prev]);
      showDraftToast(`Draft "${copy.title}" diduplikasi.`);
    },
    [showDraftToast]
  );

  const handleRenameDraft = useCallback(
    (projectId: string, newTitle: string) => {
      const clean = newTitle.trim();
      if (!clean) return;
      setQueue((prev) => prev.map((q) => (q.id === projectId ? { ...q, title: clean } : q)));
      setProject((prev) => (prev.id === projectId ? { ...prev, title: clean } : prev));
    },
    []
  );

  const handleFocusSubtitleFromTimeline = useCallback((subId: string) => {
    setSelectedSubtitleId(subId);
    setSubtitleFocusNonce(Date.now());
  }, []);

  const handleSaveHookVariantsToQueue = useCallback(
    (hooks: string[]) => {
      const picked = hooks.map((h) => h.trim()).filter(Boolean).slice(0, 3);
      if (picked.length === 0) return 0;
      const labels = ['A', 'B', 'C'];
      const now = Date.now();
      const variants: SequenceProject[] = picked.map((hook, idx) => ({
        ...project,
        id: `proj-ab-${now}-${idx}`,
        title: `${project.title.slice(0, 30)} · Hook ${labels[idx] || idx + 1}`,
        hookText: hook,
        showHookBanner: true,
        createdAt: now + idx,
      }));
      setQueue((prev) => [...variants, ...prev]);
      return variants.length;
    },
    [project]
  );

  const handleAutoSubtitleFromAudio = useCallback(async () => {
    setAnalyzeError(null);
    setAnalyzeStatus(null);
    if (project.clips.length === 0) {
      setAnalyzeError('Tambahkan minimal 1 video ke timeline untuk ekstrak subtitle otomatis.');
      return;
    }

    setIsExtractingAudio(true);
    setAnalyzeStatus('Mengekstrak audio sesuai urutan & potongan timeline...');
    try {
      const uniqueAssetIds = Array.from(
        new Set(project.clips.filter((c) => c.category !== 'bumper').map((c) => c.assetId))
      );
      const totalUniqueBytes = uniqueAssetIds.reduce(
        (sum, id) => sum + (assets.find((a) => a.id === id)?.sizeBytes ?? 0),
        0
      );
      const bodyDurSec = project.clips
        .filter((c) => c.category !== 'bumper')
        .reduce((sum, c) => sum + Math.max(0.1, (c.endTime - c.startTime) / (c.speed || 1)), 0);

      let collectedSubs: RawTimedSubtitle[] = [];
      let totalLatencyMs: number | undefined;
      let usedChunked = false;
      let lastSubErr: string | null = null;

      const slots = buildSequenceSlots(project.clips);
      const bodySlots = slots.filter((s) => s.clip.category !== 'bumper');
      // Prefer per-clip extraction for multi-clip timelines so timestamps never drift across cuts
      const preferSingleShot =
        bodySlots.length === 1 && totalUniqueBytes <= 85 * 1024 * 1024 && bodyDurSec <= 48;
      if (preferSingleShot) {
        try {
          const extracted = await extractClipSequenceAudioWavBase64(project.clips, assets, 95);
          setAnalyzeStatus(
            `Audio timeline siap (${Math.round(extracted.sizeBytes / 1024)} KB, ${Math.round(extracted.sampleRate / 1000)} kHz) — menyusun subtitle AI...`
          );
          const response = await fetch('/api/analyze-brief', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              brief: activeBrief,
              audioBase64: extracted.base64,
              audioMimeType: extracted.mimeType,
              durationSeconds: extracted.durationSec,
              niche: activeBrief.mode,
              sourceTitle: project.title,
              subtitleOnly: true,
            }),
          });
          const res = await readJsonSafe<{
            subtitles?: Array<Record<string, unknown>>;
            clips?: Array<Record<string, unknown>>;
            latencyMs?: number;
          }>(response);
          if (res.ok && res.data) {
            totalLatencyMs = res.data.latencyMs;
            const firstClip = Array.isArray(res.data.clips) ? res.data.clips[0] : null;
            const aiSubs = Array.isArray(res.data.subtitles)
              ? res.data.subtitles
              : Array.isArray(firstClip?.subtitles)
                ? firstClip.subtitles
                : [];
            collectedSubs = sanitizeAiSubtitleRows(aiSubs);
          } else if (!res.ok) {
            lastSubErr = res.error || 'Subtitle server gagal diproses.';
          }
        } catch (err) {
          lastSubErr = err instanceof Error ? err.message : 'Ekstraksi audio gabungan gagal.';
        }
      }

      // Check per-slot coverage so partial single-shot transcripts never leave later clips blank
      const missingIndices =
        collectedSubs.length === 0
          ? bodySlots.map((_, idx) => idx)
          : findMissingSubtitleSlotIndices(bodySlots, collectedSubs, 1.8);

      if (missingIndices.length > 0) {
        usedChunked = true;
        let failedClips = 0;
        for (let pos = 0; pos < missingIndices.length; pos++) {
          const slot = bodySlots[missingIndices[pos]];
          const asset = assets.find((a) => a.id === slot.clip.assetId);
          if (!asset) continue;
          setAnalyzeStatus(
            `Mengekstrak subtitle per klip (${pos + 1}/${missingIndices.length}): ${slot.clip.title}...`
          );
          try {
            const clipSrcDur = Math.max(0.5, slot.clip.endTime - slot.clip.startTime);
            const chunks = planAudioTranscriptionChunks(clipSrcDur, 45, 0.5, 8);
            const speed = slot.clip.speed || 1;
            const slotCollected: RawTimedSubtitle[] = [];
            for (let ci = 0; ci < chunks.length; ci++) {
              const ch = chunks[ci];
              if (chunks.length > 1) {
                setAnalyzeStatus(
                  `Mengekstrak subtitle klip ${pos + 1}/${missingIndices.length} (segmen ${ci + 1}/${chunks.length}): ${slot.clip.title}...`
                );
              }
              const clipWav = await extractSingleClipAudioWavBase64(
                asset.file,
                slot.clip.startTime + ch.start,
                slot.clip.startTime + ch.end,
                45
              );
              const response = await fetch('/api/analyze-brief', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  brief: activeBrief,
                  audioBase64: clipWav.base64,
                  audioMimeType: clipWav.mimeType,
                  durationSeconds: clipWav.durationSec,
                  niche: activeBrief.mode,
                  sourceTitle: slot.clip.title,
                  subtitleOnly: true,
                }),
              });
              const res = await readJsonSafe<{
                subtitles?: Array<Record<string, unknown>>;
                clips?: Array<Record<string, unknown>>;
              }>(response);
              if (!res.ok || !res.data) {
                failedClips++;
                lastSubErr = res.error || lastSubErr;
                continue;
              }
              const firstClip = Array.isArray(res.data.clips) ? res.data.clips[0] : null;
              const aiSubs = Array.isArray(res.data.subtitles)
                ? res.data.subtitles
                : Array.isArray(firstClip?.subtitles)
                  ? firstClip.subtitles
                  : [];
              const rawRows: RawTimedSubtitle[] = sanitizeAiSubtitleRows(aiSubs);
              for (const r of rawRows) {
                slotCollected.push({
                  ...r,
                  start: Number((ch.start + r.start).toFixed(2)),
                  end: Number((ch.start + r.end).toFixed(2)),
                });
              }
            }
            if (slotCollected.length > 0) {
              collectedSubs.push(
                ...offsetSubtitleSegments(slotCollected, slot.seqStart, slot.seqEnd, speed)
              );
            }
          } catch (err) {
            failedClips++;
            lastSubErr = err instanceof Error ? err.message : lastSubErr;
          }
        }
        if (collectedSubs.length === 0 && failedClips > 0) {
          throw new Error(
            lastSubErr ||
              'Gagal memproses audio di semua klip. Pastikan AI server aktif dan file memiliki trek suara.'
          );
        }
      }

      if (collectedSubs.length === 0) {
        setAnalyzeStatus(
          lastSubErr
            ? `Subtitle belum berhasil: ${lastSubErr}`
            : 'Tidak terdeteksi dialog ucapan yang jelas pada audio timeline ini.'
        );
        return;
      }

      const cleanedSubs = cleanSequentialDuplicateSubtitles(
        collectedSubs
          .sort((a, b) => a.start - b.start)
          .map((s, i) => ({
            id: `sub-wav-${Date.now()}-${i}`,
            start: s.start,
            end: s.end,
            text: s.text,
            highlightWord: s.highlightWord,
          }))
      );
      const viralSubs = chunkSubtitlesForViral(cleanedSubs, 3);

      // User explicitly clicked "Buat Subtitle dari Audio": ALWAYS unhide subtitles immediately!
      setProject((prev) => {
        recordHistory(prev);
        return {
          ...prev,
          suppressSubtitlesForBaked: false,
          clips: prev.clips.map((c) =>
            c.category === 'bumper' ? c : { ...c, hasBakedSubtitles: false }
          ),
          // Preserve user's chosen captionStyle & subtitleFont!
          subtitles: viralSubs,
        };
      });
      const lat =
        typeof totalLatencyMs === 'number'
          ? ` (${(totalLatencyMs / 1000).toFixed(1)} dtk)`
          : usedChunked
            ? ' (mode per-klip)'
            : '';
      setAnalyzeStatus(
        `${viralSubs.length} baris subtitle pendek dibuat & langsung ditampilkan${lat}.`
      );
    } catch (err) {
      setAnalyzeError(
        err instanceof Error ? err.message : 'Gagal mengekstrak audio dari timeline.'
      );
      setAnalyzeStatus(null);
    } finally {
      setIsExtractingAudio(false);
    }
  }, [project.clips, project.title, assets, activeBrief, recordHistory]);

  const handleAutoJumpCutSilence = useCallback(async () => {
    setPacingNotice(null);
    if (project.clips.length === 0) {
      setPacingNotice('Masukkan minimal 1 video ke timeline dulu.');
      return;
    }
    setIsCuttingSilence(true);
    try {
      const oldSlots = buildSequenceSlots(project.clips);
      const nextClips: TimelineClip[] = [];
      const replacements: SourceSpanReplacement[] = [];
      let totalSaved = 0;

      for (const slot of oldSlots) {
        const clip = slot.clip;
        if (clip.category === 'bumper') {
          nextClips.push(clip);
          replacements.push({
            assetId: clip.assetId,
            oldStart: clip.startTime,
            oldEnd: clip.endTime,
            speed: clip.speed || 1,
            seqStart: slot.seqStart,
            seqEnd: slot.seqEnd,
            keptIntervals: [{ start: clip.startTime, end: clip.endTime }],
          });
          continue;
        }
        const asset = assets.find((a) => a.id === clip.assetId);
        if (!asset) {
          nextClips.push(clip);
          replacements.push({
            assetId: clip.assetId,
            oldStart: clip.startTime,
            oldEnd: clip.endTime,
            speed: clip.speed || 1,
            seqStart: slot.seqStart,
            seqEnd: slot.seqEnd,
            keptIntervals: [{ start: clip.startTime, end: clip.endTime }],
          });
          continue;
        }
        try {
          const detected = await detectClipSilenceIntervals(
            asset.file,
            clip.startTime,
            clip.endTime
          );
          if (detected.intervals.length > 0 && detected.savedSec >= 0.4) {
            totalSaved += detected.savedSec;
            const split = splitClipBySpeechIntervals(clip, detected.intervals);
            nextClips.push(...split);
            replacements.push({
              assetId: clip.assetId,
              oldStart: clip.startTime,
              oldEnd: clip.endTime,
              speed: clip.speed || 1,
              seqStart: slot.seqStart,
              seqEnd: slot.seqEnd,
              // Use exact absolute source intervals produced by splitClipBySpeechIntervals
              // (already offset by clip.startTime and filtered by minClipSec).
              keptIntervals: split.map((s) => ({ start: s.startTime, end: s.endTime })),
            });
          } else {
            nextClips.push(clip);
            replacements.push({
              assetId: clip.assetId,
              oldStart: clip.startTime,
              oldEnd: clip.endTime,
              speed: clip.speed || 1,
              seqStart: slot.seqStart,
              seqEnd: slot.seqEnd,
              keptIntervals: [{ start: clip.startTime, end: clip.endTime }],
            });
          }
        } catch {
          nextClips.push(clip);
          replacements.push({
            assetId: clip.assetId,
            oldStart: clip.startTime,
            oldEnd: clip.endTime,
            speed: clip.speed || 1,
            seqStart: slot.seqStart,
            seqEnd: slot.seqEnd,
            keptIntervals: [{ start: clip.startTime, end: clip.endTime }],
          });
        }
      }

      if (totalSaved >= 0.4) {
        setProject((prev) => {
          recordHistory(prev);
          return {
            ...prev,
            clips: nextClips,
            subtitles:
              prev.subtitles.length > 0
                ? remapSubtitlesForSilenceCut(prev.subtitles, replacements)
                : prev.subtitles,
          };
        });
        if (nextClips[0]) setSelectedClipId(nextClips[0].id);
        setPacingNotice(
          `Jeda hening dipangkas: hemat ${totalSaved.toFixed(1)} dtk (${nextClips.length} klip, subtitle ikut disinkronkan).`
        );
      } else {
        setPacingNotice('Tidak ada jeda hening panjang (≥0.45 dtk) atau musik latar terdeteksi.');
      }
    } finally {
      setIsCuttingSilence(false);
    }
  }, [project.clips, assets, recordHistory]);

  const handleApplyAutoPunchZoom = useCallback(() => {
    if (project.clips.length === 0) {
      setPacingNotice('Masukkan minimal 1 video ke timeline dulu.');
      return;
    }
    const hasAnyZoom = project.clips.some((c) => c.category !== 'bumper' && c.zoom > 1.01);
    setProject((prev) => {
      recordHistory(prev);
      return {
        ...prev,
        clips: hasAnyZoom
          ? prev.clips.map((c) => ({ ...c, zoom: 1 }))
          : applyAutoPunchZoom(prev.clips, 1.1),
      };
    });
    setPacingNotice(
      hasAnyZoom
        ? 'Zoom dinamis direset ke 1.0× normal.'
        : 'Zoom dinamis 1.0× ↔ 1.1× aktif pada klip isi (bumper tetap 1.0×).'
    );
  }, [project.clips, recordHistory]);

  const handleImportSrt = useCallback(
    (rawText: string) => {
      const parsed = parseSrtContent(rawText);
      if (parsed.length === 0) return { count: 0 };
      const chunked = chunkSubtitlesForViral(parsed, 3);
      setProject((prev) => {
        recordHistory(prev);
        return {
          ...prev,
          subtitles: chunked,
        };
      });
      return { count: chunked.length };
    },
    [recordHistory]
  );

  const handleChunkSubtitles = useCallback(() => {
    const chunked = chunkSubtitlesForViral(project.subtitles, 3);
    setProject((prev) => ({ ...prev, subtitles: chunked }));
    return chunked.length;
  }, [project.subtitles]);

  const handleResearchTrends = useCallback(
    async (
      topicHint?: string,
      briefOverride?: CampaignBrief
    ): Promise<TrendResearchResult | null> => {
      const targetBrief = briefOverride ?? activeBrief;
      setTrendError(null);
      setIsResearchingTrends(true);
      try {
        const res = await fetch('/api/research-trends', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            briefId: targetBrief.id,
            briefTitle: targetBrief.title,
            rawBrief: targetBrief.rawBrief,
            mode: targetBrief.mode,
            castList: targetBrief.castList,
            topicHint: topicHint?.trim() || undefined,
            bannedWords: targetBrief.bannedWords,
            requiredCta: targetBrief.requiredCta,
            requiredHashtags: targetBrief.requiredHashtags,
          }),
        });
        const parsed = await readJsonSafe<TrendResearchResult>(res);
        if (!parsed.ok || !parsed.data) {
          throw new Error(parsed.error || 'Gagal meriset tokoh & tren live.');
        }
        const data = parsed.data;
        const rankedHooks = (data.viralHooks ?? []).map((h) => h.text).filter(Boolean);
        setProject((prev) => {
          recordHistory(prev);
          const mergedTags = Array.from(
            new Set([
              ...(targetBrief.requiredHashtags || []),
              ...(data.suggestedHashtags || []),
              ...(prev.hashtags || []),
            ].filter(Boolean))
          );
          const nextHook = data.bestHook || rankedHooks[0] || prev.hookText;
          const nextCaption = data.captionIdea
            ? enforceBriefCaption(data.captionIdea, targetBrief)
            : prev.caption;
          return {
            ...prev,
            trendResearch: {
              ...data,
              briefId: targetBrief.id,
              briefSignature: computeBriefSignature(targetBrief),
            },
            hookOptions: rankedHooks.length > 0 ? rankedHooks : prev.hookOptions,
            hookText: prev.clips.length === 0 || !prev.hookText ? nextHook : prev.hookText,
            showHookBanner: Boolean(prev.clips.length === 0 || !prev.hookText ? nextHook : prev.showHookBanner),
            caption: prev.caption ? prev.caption : nextCaption,
            hashtags: mergedTags,
          };
        });
        return data;
      } catch (err) {
        setTrendError(
          err instanceof Error ? err.message : 'Gagal menghubungi layanan riset tren.'
        );
        return null;
      } finally {
        setIsResearchingTrends(false);
      }
    },
    [activeBrief, recordHistory]
  );

  const handleOneClickFullAutoCut = useCallback(async () => {
    setPacingNotice(null);
    setAutoEditNotice(null);
    setAiScanError(null);
    const videoAssets = assets.filter((a) => a.kind === 'video');
    if (videoAssets.length === 0) {
      setPacingNotice('Upload minimal 1 video dulu untuk edit otomatis.');
      return;
    }

    setIsFullAutoRunning(true);
    setIsCuttingSilence(true);
    try {
      // 1) Auto-parse raw brief using Gemini AI whenever rawBrief is new/edited (even if materialSlots existed!)
      let effectiveBrief = activeBrief;
      const currentRawSig = computeRawBriefSig(effectiveBrief.rawBrief);
      const needsBriefParse =
        effectiveBrief.rawBrief.trim().length >= 20 &&
        (effectiveBrief.materialSlots.length === 0 ||
          effectiveBrief.rawBriefParsedSignature !== currentRawSig ||
          (!effectiveBrief.requiredPromoMessage && !effectiveBrief.recommendedHooks.length));
      if (needsBriefParse) {
        let parsed: Partial<CampaignBrief> = {};
        if (aiConfigured === true) {
          setFullAutoStageText('1/4 Gemini AI membaca Master Brief, konsep & larangan...');
          try {
            parsed = await callAiParseBrief(effectiveBrief.rawBrief);
          } catch (err) {
            setAnalyzeError(
              err instanceof Error
                ? `Parse brief AI gagal (${err.message}) — memakai pembacaan cadangan.`
                : 'Parse brief AI gagal — memakai pembacaan cadangan.'
            );
            parsed = parseRawBriefText(effectiveBrief.rawBrief);
          }
        } else {
          setFullAutoStageText('1/4 Membaca aturan brief...');
          parsed = parseRawBriefText(effectiveBrief.rawBrief);
        }
        if (Object.keys(parsed).length > 0) {
          effectiveBrief = {
            ...effectiveBrief,
            ...parsed,
            rawBriefParsedSignature: currentRawSig,
            requireReactionFootage: Boolean(
              parsed.requireReactionFootage ?? effectiveBrief.requireReactionFootage
            ),
            requireBumperEnding: Boolean(
              parsed.requireBumperEnding ?? effectiveBrief.requireBumperEnding
            ),
            requireMixingAsset: Boolean(
              parsed.requireMixingAsset ?? effectiveBrief.requireMixingAsset
            ),
          };
          setActiveBrief(effectiveBrief);
        }
      }

      // 1b) Source Policy: NEVER auto-fetch external Google Search trends during autonomous cut.
      // Only reuse trend research if the user explicitly ran Riset Tren manually earlier for this brief.
      const currentBriefSig = computeBriefSignature(effectiveBrief);
      const cachedTrendMatches = project.trendResearch?.briefSignature === currentBriefSig;
      const liveTrend: TrendResearchResult | null = cachedTrendMatches
        ? project.trendResearch ?? null
        : null;
      const trendRefreshed = false;
      const trendContextForScan = liveTrend
        ? [
            liveTrend.detectedFigures.length > 0
              ? `Tokoh/Artis terdeteksi: ${liveTrend.detectedFigures.map((f) => `${f.name} (${f.role} — ${f.trendAngle})`).join(', ')}`
              : '',
            liveTrend.trendingTopics.length > 0
              ? `Tren live saat ini: ${liveTrend.trendingTopics.join(' | ')}`
              : '',
            liveTrend.bestHook ? `Rekomendasi Hook Tren: ${liveTrend.bestHook}` : '',
            liveTrend.researchSummary ? `Ringkasan Riset: ${liveTrend.researchSummary.slice(0, 600)}` : '',
          ]
            .filter(Boolean)
            .join('\n')
        : '';

      // 2) Scan storyboard contact sheets via Gemini Vision whenever unscanned, missing cueSheet, or brief/trend updated
      let workingAssets = assets;
      let scanHook = '';
      let scanHookOptions: string[] =
        liveTrend?.viralHooks.map((h) => h.text).filter(Boolean) ?? project.hookOptions ?? [];
      let scanCaption = '';
      let scanBaked = false;
      let scanCueSheet: CueSheetItem[] = [];
      let scanScoredHooks: ScoredHookOption[] = [];
      let scanViralityScore: number | undefined;
      let scanScoreBreakdown: ViralityScoreBreakdown | undefined;
      let selectedConcept = '';
      let scanStoryArc = '';
      let scanBriefCompliance: Array<{ rule: string; status: 'met' | 'warning'; note: string }> | undefined;
      let aiDirection: AiEditDirection | null = null;
      let scanErrorMessage = '';
      const trendStale = Boolean(project.trendResearch) && !cachedTrendMatches;
      const needsScan =
        videoAssets.some((v) => !v.aiScanned) ||
        !project.cueSheet?.length ||
        needsBriefParse ||
        trendRefreshed ||
        trendStale;

      // 2a) Audio-First pass: pre-transcribe up to 6 non-bumper video assets with chunking past 50s
      let audioTranscriptHint = '';
      if (needsScan && aiConfigured === true && !transcript.trim()) {
        const categoryPriority = (cat: AssetCategory) =>
          cat === 'hook' ? 0 : cat === 'reaksi' ? 1 : cat === 'trailer' ? 2 : 3;
        const preCandidates = videoAssets
          .filter(
            (v) =>
              v.category !== 'bumper' &&
              !v.name.toLowerCase().includes('bumper') &&
              v.sizeBytes <= 95 * 1024 * 1024 &&
              v.duration >= 3
          )
          .sort((a, b) => {
            const pDiff = categoryPriority(a.category) - categoryPriority(b.category);
            return pDiff !== 0 ? pDiff : b.duration - a.duration;
          })
          .slice(0, 6);
        const hintEntries: Array<{ assetName: string; rows: RawTimedSubtitle[] }> = [];
        for (let i = 0; i < preCandidates.length; i++) {
          const cand = preCandidates[i];
          const cachedRows = perClipTranscriptRef.current.get(cand.id);
          if (cachedRows && cachedRows.length > 0) {
            hintEntries.push({ assetName: cand.name, rows: cachedRows });
            continue;
          }
          setFullAutoStageText(
            `2/5 Audio-First: mendengar dialog klip ${i + 1}/${preCandidates.length} (${cand.name.slice(0, 24)})...`
          );
          const chunks = planAudioTranscriptionChunks(cand.duration, 45, 2, 2);
          const collectedForAsset: RawTimedSubtitle[] = [];
          let fatalPrePassError = false;
          for (let cIdx = 0; cIdx < chunks.length; cIdx++) {
            const chunk = chunks[cIdx];
            try {
              const clipWav = await extractSingleClipAudioWavBase64(
                cand.file,
                chunk.start,
                chunk.end,
                46
              );
              const preRes = await fetch('/api/analyze-brief', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  brief: effectiveBrief,
                  audioBase64: clipWav.base64,
                  audioMimeType: clipWav.mimeType,
                  durationSeconds: clipWav.durationSec,
                  niche: effectiveBrief.mode,
                  sourceTitle: cand.name,
                  subtitleOnly: true,
                }),
              });
              const preParsed = await readJsonSafe<{
                subtitles?: Array<Record<string, unknown>>;
                clips?: Array<Record<string, unknown>>;
              }>(preRes);
              if (!preParsed.ok) {
                if ([401, 403, 503].includes(preParsed.status)) {
                  fatalPrePassError = true;
                  break;
                }
                continue;
              }
              const firstPre = Array.isArray(preParsed.data?.clips) ? preParsed.data.clips[0] : null;
              const rawSubs = Array.isArray(preParsed.data?.subtitles)
                ? preParsed.data.subtitles
                : Array.isArray(firstPre?.subtitles)
                  ? firstPre.subtitles
                  : [];
              const cleanedRows = offsetSubtitleSegments(
                sanitizeAiSubtitleRows(rawSubs),
                chunk.start,
                chunk.end
              );
              if (cleanedRows.length > 0) {
                collectedForAsset.push(...cleanedRows);
              }
            } catch {
              // Best-effort Audio-First pre-pass: continue cleanly to next chunk / Vision scan
            }
          }
          if (collectedForAsset.length > 0) {
            const dedupedForAsset = cleanSequentialDuplicateSubtitles(
              collectedForAsset
                .sort((a, b) => a.start - b.start)
                .map((r, idx) => ({
                  id: `pre-${cand.id}-${idx}`,
                  start: r.start,
                  end: r.end,
                  text: r.text,
                  highlightWord: r.highlightWord,
                }))
            ).map(({ start, end, text, highlightWord }) => ({ start, end, text, highlightWord }));
            perClipTranscriptRef.current.set(cand.id, dedupedForAsset);
            hintEntries.push({ assetName: cand.name, rows: dedupedForAsset });
          }
          if (fatalPrePassError) break;
        }
        audioTranscriptHint = formatTranscriptHintFromSubtitles(hintEntries, 1900);
      }

      if (needsScan && aiConfigured !== false) {
        setFullAutoStageText('3/5 Gemini Vision Director (Pro) menyusun potongan sesuai dialog & brief...');
        try {
          const combinedScanContext = [trendContextForScan, audioTranscriptHint]
            .filter(Boolean)
            .join('\n\n');
          const scan = await runAiAssetScan(effectiveBrief, assets, combinedScanContext);
          workingAssets = scan.updatedAssets;
          selectedConcept = scan.selectedConcept || '';
          scanStoryArc = scan.storyArc || '';
          scanBriefCompliance = scan.briefCompliance;
          scanHook = scan.suggestedHook;
          scanHookOptions = scan.hookOptions.length > 0 ? scan.hookOptions : scanHookOptions;
          scanScoredHooks = scan.scoredHooks;
          scanViralityScore = scan.viralityScore;
          scanScoreBreakdown = scan.scoreBreakdown;
          scanCaption = scan.suggestedCaption;
          scanBaked = scan.hasAnyBakedSubtitles;
          scanCueSheet = scan.cueSheet;
          aiDirection = scan.editDirection;
          setAssets(workingAssets);
          if (scan.overallSummary || scan.storyArc) {
            const bakedCount = workingAssets.filter(
              (a) => a.kind === 'video' && a.category !== 'bumper' && Boolean(a.hasBakedSubtitles)
            ).length;
            const summaryBase = scan.storyArc
              ? `${scan.overallSummary ? `${scan.overallSummary} · ` : ''}Alur: ${scan.storyArc}`
              : scan.overallSummary;
            setAiScanSummary(
              bakedCount > 0
                ? `${summaryBase} (Subtitle bawaan terdeteksi di ${bakedCount} klip — teks ganda disembunyikan khusus klip itu).`
                : summaryBase
            );
          }
        } catch (err) {
          scanErrorMessage =
            err instanceof Error
              ? err.message
              : 'Analisa visual AI gagal.';
          setAiScanError(
            `${scanErrorMessage} (Lanjut merangkai highlight otomatis dari bahan).`
          );
        }
      } else {
        const bodyVids = workingAssets.filter(
          (a) => a.kind === 'video' && a.category !== 'bumper'
        );
        scanBaked = bodyVids.length > 0 && bodyVids.every((a) => Boolean(a.hasBakedSubtitles));
        scanCueSheet = project.cueSheet ?? [];
      }

      // 3) Re-check brief material readiness AFTER AI reads the real footage
      const updatedReadiness = analyzeMaterialReadiness(effectiveBrief, workingAssets);

      // Resolve Creative Director plan (AI Vision decision when available, clean gentle fallback otherwise)
      const fallbackPreset = liveTrend?.recommendedPreset
        ? getViralStylePreset(liveTrend.recommendedPreset)
        : getRecommendedPresetForMode(effectiveBrief.mode);
      const finalDirection = aiDirection ?? sanitizeAiEditDirection(null, effectiveBrief.mode);
      const finalStylePatch = aiDirection
        ? directionToProjectPatch(finalDirection)
        : {
            ...presetToProjectPatch(fallbackPreset),
            // Keep offline/fallback cuts gentle & bright: no harsh white flashes or dark cropping bars
            transitionStyle: 'crossfade' as const,
            letterboxBars: false,
            vignetteIntensity: 0.12,
            cutShake: false,
            aiDirectorNote:
              liveTrend?.directorNote ||
              (aiConfigured === false
                ? aiHealthError || 'Mode cadangan: GEMINI_API_KEY belum aktif di server ini.'
                : scanErrorMessage
                  ? `Mode cadangan (AI gagal: ${scanErrorMessage})`
                  : 'Mode cadangan lokal: potongan berurutan & bersih tanpa flash keras.'),
          };

      // 4) Build tight highlight EDL Cue Sheet (NEVER dump raw 2-minute footage end-to-end!)
      setFullAutoStageText('3/4 Menyusun potongan detik terbaik (Cue Sheet) & ritme zoom...');
      const builtMeta = autoBuildSequenceFromBrief(effectiveBrief, workingAssets, {
        hookText: scanHook || project.hookText,
        caption: scanCaption || project.caption,
        hashtags: project.hashtags,
      });
      const usedFallbackHeuristic = !aiDirection && needsScan;
      const sanitizedCueSheet = sanitizeAiCueSheet(scanCueSheet, workingAssets, effectiveBrief);
      const finalCueSheet = snapCueSheetToTranscriptBoundaries(
        sanitizedCueSheet,
        perClipTranscriptRef.current,
        workingAssets,
        effectiveBrief
      );
      const cueClips = cueSheetToTimelineClips(
        finalCueSheet,
        workingAssets,
        usedFallbackHeuristic ? 1 : finalDirection.punchZoom,
        aspectRatioToNumber(effectiveBrief.aspectRatio || project.aspectRatio)
      );

      // Skip silence jump-cutting on fallback mode and film/comedy clips so comedic pauses stay natural!
      const skipSilenceCut =
        usedFallbackHeuristic || effectiveBrief.mode === 'film' || effectiveBrief.mode === 'reaksi';
      const cueSlots = buildSequenceSlots(cueClips);
      const cutClips: TimelineClip[] = [];
      const silenceReplacements: SourceSpanReplacement[] = [];
      let totalSaved = 0;
      for (const slot of cueSlots) {
        const clip = slot.clip;
        const clipLen = clip.endTime - clip.startTime;
        if (skipSilenceCut || clip.category === 'bumper' || clip.cueRole === 'hook' || clipLen < 4.5) {
          cutClips.push(clip);
          silenceReplacements.push({
            assetId: clip.assetId,
            oldStart: clip.startTime,
            oldEnd: clip.endTime,
            speed: clip.speed || 1,
            seqStart: slot.seqStart,
            seqEnd: slot.seqEnd,
            keptIntervals: [{ start: clip.startTime, end: clip.endTime }],
          });
          continue;
        }
        const asset = workingAssets.find((a) => a.id === clip.assetId);
        if (!asset) {
          cutClips.push(clip);
          silenceReplacements.push({
            assetId: clip.assetId,
            oldStart: clip.startTime,
            oldEnd: clip.endTime,
            speed: clip.speed || 1,
            seqStart: slot.seqStart,
            seqEnd: slot.seqEnd,
            keptIntervals: [{ start: clip.startTime, end: clip.endTime }],
          });
          continue;
        }
        try {
          const detected = await detectClipSilenceIntervals(
            asset.file,
            clip.startTime,
            clip.endTime
          );
          if (detected.intervals.length > 0 && detected.savedSec >= 0.45) {
            totalSaved += detected.savedSec;
            const split = splitClipBySpeechIntervals(clip, detected.intervals).map((s) => ({
              ...s,
              cueRole: clip.cueRole,
              cueReason: clip.cueReason,
            }));
            cutClips.push(...split);
            silenceReplacements.push({
              assetId: clip.assetId,
              oldStart: clip.startTime,
              oldEnd: clip.endTime,
              speed: clip.speed || 1,
              seqStart: slot.seqStart,
              seqEnd: slot.seqEnd,
              // Use exact absolute source intervals produced by splitClipBySpeechIntervals
              keptIntervals: split.map((s) => ({ start: s.startTime, end: s.endTime })),
            });
          } else {
            cutClips.push(clip);
            silenceReplacements.push({
              assetId: clip.assetId,
              oldStart: clip.startTime,
              oldEnd: clip.endTime,
              speed: clip.speed || 1,
              seqStart: slot.seqStart,
              seqEnd: slot.seqEnd,
              keptIntervals: [{ start: clip.startTime, end: clip.endTime }],
            });
          }
        } catch {
          cutClips.push(clip);
          silenceReplacements.push({
            assetId: clip.assetId,
            oldStart: clip.startTime,
            oldEnd: clip.endTime,
            speed: clip.speed || 1,
            seqStart: slot.seqStart,
            seqEnd: slot.seqEnd,
            keptIntervals: [{ start: clip.startTime, end: clip.endTime }],
          });
        }
      }

      // Guarantee bumper stays strictly last AND 100% uncut, preserving AI per-cut zoom
      const ordered = [...cutClips].sort((a, b) => {
        if (a.category === 'bumper' && b.category !== 'bumper') return 1;
        if (a.category !== 'bumper' && b.category === 'bumper') return -1;
        return 0;
      });
      const zoomed = ordered.map((c, idx) => {
        if (c.category === 'bumper') {
          const bumperAsset = workingAssets.find((a) => a.id === c.assetId);
          return {
            ...c,
            startTime: 0,
            endTime: bumperAsset ? Math.max(c.endTime, bumperAsset.duration) : c.endTime,
            zoom: 1,
            kenBurnsZoom: 0,
          };
        }
        return {
          ...c,
          zoom: usedFallbackHeuristic
            ? 1
            : c.zoom > 1.01
              ? c.zoom
              : idx % 2 === 1
                ? finalDirection.punchZoom
                : 1,
          kenBurnsZoom: usedFallbackHeuristic ? 0 : idx % 3 === 0 ? 0.06 : c.kenBurnsZoom ?? 0,
        };
      });

      // Auto face/subject reframing on cropped non-bumper body clips (best-effort, max 5 clips)
      setFullAutoStageText('4/5 Melacak posisi wajah/subjek & memasang subtitle...');
      const framedClips: TimelineClip[] = [];
      let trackedCount = 0;
      for (const c of zoomed) {
        if (
          c.category === 'bumper' ||
          (c.fitMode !== 'fill' && (c.zoom || 1) <= 1.02) ||
          trackedCount >= 8 ||
          c.endTime - c.startTime < 1.2
        ) {
          framedClips.push(c);
          continue;
        }
        const asset = workingAssets.find((a) => a.id === c.assetId);
        if (!asset || asset.kind !== 'video') {
          framedClips.push(c);
          continue;
        }
        try {
          const tracked = await trackSubjectKeyframesInClip(
            asset.objectUrl,
            c.startTime,
            c.endTime,
            6
          );
          trackedCount++;
          if (tracked.confidence >= 0.25) {
            framedClips.push({
              ...c,
              focusX: tracked.focusX,
              focusY: tracked.focusY,
              focusEndX: tracked.focusEndX,
              focusEndY: tracked.focusEndY,
            });
          } else {
            framedClips.push(c);
          }
        } catch {
          framedClips.push(c);
        }
      }

      // 5) Final hook, caption, subtitle sync & per-clip anti double-subtitle guard
      setFullAutoStageText('5/5 Memasang warna, transisi, SFX, subtitle & hook viral...');
      const bodyDuration = Math.max(
        1,
        framedClips
          .filter((c) => c.category !== 'bumper')
          .reduce((acc, c) => acc + Math.max(0.1, (c.endTime - c.startTime) / (c.speed || 1)), 0)
      );
      const totalCutDuration = framedClips.reduce(
        (acc, c) => acc + Math.max(0.1, (c.endTime - c.startTime) / (c.speed || 1)),
        0
      );
      const totalRawDuration = workingAssets
        .filter((a) => a.kind === 'video')
        .reduce((acc, a) => acc + Math.max(0, a.duration), 0);

      // Only remap existing subtitles if the new cueClips preserve the same source clip order & ranges.
      const preservedSourceWindows = clipsMatchSourceRanges(project.clips, cueClips);
      let nextSubs =
        project.subtitles.length > 0 && preservedSourceWindows
          ? remapSubtitlesForSilenceCut(chunkSubtitlesForViral(project.subtitles, 3), silenceReplacements)
          : [];

      // Per-clip baked-subtitle guard: only suppress globally if ALL body clips have burned-in dialogue subtitles
      const suppressBaked = scanBaked && builtMeta.suppressSubtitlesForBaked;
      let subtitleAiErrorMsg: string | null = null;
      if (nextSubs.length === 0 && !suppressBaked && aiConfigured === true) {
        const finalSlots = buildSequenceSlots(framedClips);
        const bodySlots = finalSlots.filter(
          (s) => s.clip.category !== 'bumper' && !s.clip.hasBakedSubtitles
        );
        const uniqueBodyBytes = Array.from(new Set(bodySlots.map((s) => s.clip.assetId))).reduce(
          (sum, id) => sum + (workingAssets.find((a) => a.id === id)?.sizeBytes ?? 0),
          0
        );
        let rawCollected: RawTimedSubtitle[] = [];

        // Reuse Audio-First cache whenever it covers the clip start (no artificial 50s cutoff!)
        for (const slot of bodySlots) {
          const cached = perClipTranscriptRef.current.get(slot.clip.assetId);
          if (!cached || cached.length === 0) continue;
          const cachedMaxEnd = cached[cached.length - 1].end;
          if (slot.clip.startTime >= cachedMaxEnd + 1.5) continue;
          const sliced = sliceAndOffsetSubtitles(
            cached,
            slot.clip.startTime,
            slot.clip.endTime,
            slot.seqStart,
            slot.seqEnd,
            slot.clip.speed || 1
          );
          if (sliced.length > 0) {
            rawCollected.push(...sliced);
          }
        }

        const missingAfterCache = findMissingSubtitleSlotIndices(bodySlots, rawCollected, 1.8);

        // Fast single-shot extraction only for single-clip timelines so multi-clip cuts never drift
        if (
          missingAfterCache.length > 0 &&
          bodySlots.length === 1 &&
          rawCollected.length === 0 &&
          uniqueBodyBytes <= 85 * 1024 * 1024 &&
          bodyDuration <= 48
        ) {
          try {
            setFullAutoStageText('5/5 Gemini Audio AI mengekstrak subtitle presisi...');
            const extracted = await extractClipSequenceAudioWavBase64(framedClips, workingAssets, 95);
            const subRes = await fetch('/api/analyze-brief', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                brief: effectiveBrief,
                audioBase64: extracted.base64,
                audioMimeType: extracted.mimeType,
                durationSeconds: extracted.durationSec,
                niche: effectiveBrief.mode,
                sourceTitle: framedClips[0]?.title || project.title,
                subtitleOnly: true,
              }),
            });
            const subParsed = await readJsonSafe<{
              subtitles?: Array<Record<string, unknown>>;
              clips?: Array<Record<string, unknown>>;
            }>(subRes);
            if (!subParsed.ok) {
              subtitleAiErrorMsg = subParsed.error || 'Subtitle audio AI gagal diproses.';
            } else {
              const firstClip = Array.isArray(subParsed.data?.clips)
                ? subParsed.data.clips[0]
                : null;
              const aiSubs = Array.isArray(subParsed.data?.subtitles)
                ? subParsed.data.subtitles
                : Array.isArray(firstClip?.subtitles)
                  ? firstClip.subtitles
                  : [];
              rawCollected = sanitizeAiSubtitleRows(aiSubs);
            }
          } catch (err) {
            subtitleAiErrorMsg =
              err instanceof Error ? err.message : 'Ekstraksi subtitle audio gabungan gagal.';
          }
        }

        // Fill EVERY remaining uncovered body slot directly (never leave partial clips blank!)
        const missingIndices = findMissingSubtitleSlotIndices(bodySlots, rawCollected, 1.8);
        if (missingIndices.length > 0) {
          let failedSubClips = 0;
          for (let pos = 0; pos < missingIndices.length; pos++) {
            const slot = bodySlots[missingIndices[pos]];
            const asset = workingAssets.find((a) => a.id === slot.clip.assetId);
            if (!asset) continue;
            setFullAutoStageText(
              `5/5 Subtitle per klip (${pos + 1}/${missingIndices.length}): ${slot.clip.title}...`
            );
            let clipRows: RawTimedSubtitle[] = [];
            const padStart = Math.max(0, slot.clip.startTime - 2.0);
            const padEnd = Math.min(asset.duration, slot.clip.endTime + 2.0);
            try {
              const clipWav = await extractSingleClipAudioWavBase64(
                asset.file,
                padStart,
                padEnd,
                45
              );
              for (let attempt = 0; attempt < 2 && clipRows.length === 0; attempt++) {
                const subRes = await fetch('/api/analyze-brief', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                    brief: effectiveBrief,
                    audioBase64: clipWav.base64,
                    audioMimeType: clipWav.mimeType,
                    durationSeconds: clipWav.durationSec,
                    niche: effectiveBrief.mode,
                    sourceTitle: slot.clip.title,
                    subtitleOnly: true,
                  }),
                });
                const subParsed = await readJsonSafe<{
                  subtitles?: Array<Record<string, unknown>>;
                  clips?: Array<Record<string, unknown>>;
                }>(subRes);
                if (subParsed.ok && subParsed.data) {
                  const firstClip = Array.isArray(subParsed.data.clips)
                    ? subParsed.data.clips[0]
                    : null;
                  const aiSubs = Array.isArray(subParsed.data.subtitles)
                    ? subParsed.data.subtitles
                    : Array.isArray(firstClip?.subtitles)
                      ? firstClip.subtitles
                      : [];
                  clipRows = sanitizeAiSubtitleRows(aiSubs);
                  // Server succeeded with explicit [] (no speech / music only) — do not waste another call
                  if (clipRows.length === 0) break;
                } else if (!subParsed.ok) {
                  subtitleAiErrorMsg = subParsed.error || 'Sebagian subtitle klip gagal diproses.';
                  // Stop retrying on fatal auth/payload/timeout/config errors
                  if ([400, 401, 403, 413, 503, 504].includes(subParsed.status)) break;
                }
              }
            } catch (err) {
              subtitleAiErrorMsg =
                err instanceof Error ? err.message : 'Sebagian audio klip gagal dibaca.';
            }
            if (clipRows.length > 0) {
              const slicedRows = sliceAndOffsetSubtitles(
                clipRows,
                slot.clip.startTime - padStart,
                slot.clip.endTime - padStart,
                slot.seqStart,
                slot.seqEnd,
                slot.clip.speed || 1
              );
              if (slicedRows.length > 0) {
                rawCollected.push(...slicedRows);
              }
            } else {
              failedSubClips++;
            }
          }
          if (failedSubClips > 0 && !subtitleAiErrorMsg) {
            subtitleAiErrorMsg = `${failedSubClips} klip tidak menghasilkan subtitle audio.`;
          }
        }

        if (rawCollected.length > 0) {
          const cleaned = cleanSequentialDuplicateSubtitles(
            rawCollected
              .sort((a, b) => a.start - b.start)
              .map((s, i) => ({
                id: `sub-auto-${Date.now()}-${i}`,
                start: s.start,
                end: s.end,
                text: s.text,
                highlightWord: s.highlightWord,
              }))
          );
          nextSubs = chunkSubtitlesForViral(cleaned, 3);
        } else if (subtitleAiErrorMsg) {
          setAnalyzeError(subtitleAiErrorMsg);
        }
      }

      nextSubs = nextSubs
        .filter((s) => s.start < bodyDuration - 0.15)
        .map((s) => ({
          ...s,
          end: Number(Math.min(bodyDuration, s.end).toFixed(2)),
        }))
        .filter((s) => s.end > s.start + 0.15);

      const rawChosenHook = scrubBannedWords(
        scanHook ||
          builtMeta.hookText ||
          project.hookText ||
          effectiveBrief.recommendedHooks[0] ||
          '',
        effectiveBrief.bannedWords
      ).clean;
      const finalHook = scrubBannedWords(
        ensureHookContainsBriefKeyword(
          rawChosenHook,
          [...scanHookOptions, ...(liveTrend?.viralHooks.map((h) => h.text) || [])],
          effectiveBrief
        ),
        effectiveBrief.bannedWords
      ).clean;
      const finalCaption = enforceBriefCaption(
        scanCaption || liveTrend?.captionIdea || builtMeta.caption || project.caption || effectiveBrief.requiredCta || '',
        effectiveBrief
      );
      const rawFallbackParsed =
        !builtMeta.promoBannerText || !effectiveBrief.requiredCta
          ? parseRawBriefText(effectiveBrief.rawBrief)
          : {};
      const finalPromoBannerText = (
        builtMeta.promoBannerText ||
        effectiveBrief.requiredPromoMessage ||
        rawFallbackParsed.requiredPromoMessage ||
        ''
      ).trim();
      const finalCtaBannerText = (
        effectiveBrief.requiredCta ||
        rawFallbackParsed.requiredCta ||
        ''
      ).trim();

      setProject((prev) => {
        recordHistory(prev);
        return {
          ...prev,
          title: framedClips[0]?.title || prev.title,
          clips: framedClips,
          cueSheet: finalCueSheet,
          hookOptions:
            scanHookOptions.length > 0 ? scanHookOptions : finalHook ? [finalHook] : prev.hookOptions,
          scoredHooks: scanScoredHooks.length > 0 ? scanScoredHooks : prev.scoredHooks,
          storyArc: scanStoryArc || prev.storyArc,
          briefCompliance: scanBriefCompliance ?? prev.briefCompliance,
          viralityScore: scanViralityScore ?? prev.viralityScore,
          scoreBreakdown: scanScoreBreakdown ?? prev.scoreBreakdown,
          bgmAssetId: builtMeta.bgmAssetId ?? prev.bgmAssetId,
          aspectRatio: effectiveBrief.aspectRatio,
          ...finalStylePatch,
          subtitles: nextSubs,
          hookText: finalHook,
          showHookBanner: Boolean(finalHook),
          caption: finalCaption,
          hashtags: Array.from(
            new Set([
              ...(effectiveBrief.requiredHashtags || []),
              ...(liveTrend?.suggestedHashtags || []),
              ...(prev.hashtags || []),
            ].filter(Boolean))
          ),
          trendResearch: liveTrend
            ? {
                ...liveTrend,
                briefId: effectiveBrief.id,
                briefSignature: currentBriefSig,
              }
            : prev.trendResearch,
          persistentLabel: effectiveBrief.optionalScreenLabel,
          showPersistentLabel: Boolean(effectiveBrief.optionalScreenLabel),
          promoBannerText: finalPromoBannerText,
          ctaBannerText: finalCtaBannerText,
          showCtaEndCard: Boolean(finalPromoBannerText || finalCtaBannerText),
          ctaEndDurationSec: finalPromoBannerText ? 5 : builtMeta.ctaEndDurationSec || 3.5,
          suppressOverlaysOnBumper: true,
          suppressSubtitlesForBaked: suppressBaked,
        };
      });
      if (framedClips[0]) setSelectedClipId(framedClips[0].id);
      setSeekCommand({ seqTime: 0, nonce: Date.now() });

      const presetLabel = getViralStylePreset(finalDirection.viralStylePreset).label;
      const savedMsg = totalSaved >= 0.45 ? ` (hemat ${totalSaved.toFixed(1)}s hening)` : '';
      const trendMsg = liveTrend
        ? ` · Tren "${liveTrend.detectedFigures[0]?.name || liveTrend.trendingTopics[0] || 'live'}"`
        : '';
      const bakedMsg = suppressBaked ? ' · anti subtitle ganda' : '';
      const trackMsg = trackedCount > 0 ? ` · ${trackedCount} klip auto-fokus wajah` : '';
      const conceptMsg = selectedConcept ? ` · Konsep: "${selectedConcept}"` : '';
      const subMsg = nextSubs.length > 0
        ? ` · ${nextSubs.length} subtitle AI`
        : subtitleAiErrorMsg
          ? ` · subtitle AI gagal (${subtitleAiErrorMsg})`
          : aiConfigured === false
            ? ' · subtitle otomatis dilewati (AI server belum aktif)'
            : '';
      const fallbackMsg = usedFallbackHeuristic
        ? ' · Catatan: analisa visual AI dilewati/gagal, potongan memakai cadangan.'
        : '';
      const warnSuffix = !updatedReadiness.canAutoEdit
        ? ` · Peringatan: ${updatedReadiness.warningMessage}`
        : '';
      const finalMsg = `Selesai! ${finalCueSheet.length} cut (${totalCutDuration.toFixed(1)}s dari ${totalRawDuration.toFixed(0)}s bahan)${savedMsg}, gaya ${presetLabel}${trackMsg}${conceptMsg}${trendMsg}${bakedMsg}${subMsg}${fallbackMsg}.${warnSuffix}`;
      setPacingNotice(finalMsg);
      setAutoEditNotice(finalMsg);
    } finally {
      setIsCuttingSilence(false);
      setIsFullAutoRunning(false);
      setFullAutoStageText(null);
    }
  }, [assets, activeBrief, project, transcript, callAiParseBrief, runAiAssetScan, handleResearchTrends, aiConfigured, aiHealthError, recordHistory]);

  const handleBeatSyncCuts = useCallback(async () => {
    setPacingNotice(null);
    if (!project.bgmAssetId || project.clips.length < 2) {
      setPacingNotice('Pilih musik latar (BGM) dan minimal 2 klip di timeline untuk Beat-Sync.');
      return;
    }
    const bgmAsset = assets.find((a) => a.id === project.bgmAssetId);
    if (!bgmAsset) return;
    setIsRunningLocalSmart(true);
    try {
      let beats = bgmBeats;
      let bpm = bgmBpm;
      if (beats.length < 2) {
        const detected = await detectBgmBeats(bgmAsset.file, 90);
        beats = detected.beats;
        bpm = detected.bpm;
        setBgmBeats(beats);
        setBgmBpm(bpm);
      }
      if (beats.length < 2) {
        setPacingNotice('Ketukan ritmis belum cukup jelas di musik latar ini.');
        return;
      }
      const snapped = snapClipsToBeats(project.clips, beats, project.bgmStartOffset || 0, 1.2, 0.9);
      if (snapped.snappedCount > 0) {
        setProject((prev) => {
          recordHistory(prev);
          return { ...prev, clips: snapped.clips };
        });
        setPacingNotice(
          `Beat-Sync selesai${bpm > 0 ? ` (${bpm} BPM)` : ''}: ${snapped.snappedCount} titik potong dirapatkan ke ketukan musik.`
        );
      } else {
        setPacingNotice(
          `Beat terdeteksi${bpm > 0 ? ` (${bpm} BPM)` : ''}, namun potongan klip sudah dekat ketukan.`
        );
      }
    } finally {
      setIsRunningLocalSmart(false);
    }
  }, [assets, bgmBeats, bgmBpm, project.bgmAssetId, project.bgmStartOffset, project.clips, recordHistory]);

  const handleAutoTrackSubjects = useCallback(async () => {
    setPacingNotice(null);
    if (project.clips.length === 0) {
      setPacingNotice('Masukkan minimal 1 klip ke timeline untuk Auto Track Wajah.');
      return;
    }
    setIsRunningLocalSmart(true);
    try {
      let updatedCount = 0;
      let usedFaceApi = false;
      const nextClips: TimelineClip[] = [];
      for (const clip of project.clips) {
        if (clip.category === 'bumper' || clip.fitMode !== 'fill') {
          nextClips.push(clip);
          continue;
        }
        const asset = assets.find((a) => a.id === clip.assetId);
        if (!asset || asset.kind !== 'video') {
          nextClips.push(clip);
          continue;
        }
        const tracked = await trackSubjectKeyframesInClip(
          asset.objectUrl,
          clip.startTime,
          clip.endTime,
          4
        );
        if (tracked.method === 'face-api') usedFaceApi = true;
        if (tracked.confidence > 0.15) {
          updatedCount++;
          nextClips.push({
            ...clip,
            focusX: tracked.focusX,
            focusY: tracked.focusY,
            focusEndX: tracked.focusEndX,
            focusEndY: tracked.focusEndY,
          });
        } else {
          nextClips.push(clip);
        }
      }
      if (updatedCount > 0) {
        setProject((prev) => {
          recordHistory(prev);
          return { ...prev, clips: nextClips };
        });
        setPacingNotice(
          `Auto Track selesai: ${updatedCount} klip difokuskan (${usedFaceApi ? 'FaceDetector API' : 'analisis subjek lokal'}).`
        );
      } else {
        setPacingNotice('Subjek wajah/utama belum terdeteksi jelas; pastikan bingkai klip mode Full.');
      }
    } finally {
      setIsRunningLocalSmart(false);
    }
  }, [assets, project.clips, recordHistory]);

  const handleFindLocalHighlights = useCallback(async () => {
    setPacingNotice(null);
    const bodyVideos = assets.filter((a) => a.kind === 'video' && a.category !== 'bumper');
    if (bodyVideos.length === 0) {
      setPacingNotice('Upload minimal 1 video utama untuk mencari momen puncak.');
      return;
    }
    const targetAsset = [...bodyVideos].sort((a, b) => b.duration - a.duration)[0];
    setIsRunningLocalSmart(true);
    try {
      const targetDur = Math.max(4, Math.min(8, targetAsset.duration / 3.5));
      const peaks = await findPeakMomentsInAsset(targetAsset.file, 0, targetAsset.duration, 4, targetDur);
      if (peaks.length === 0) {
        setPacingNotice('Tidak bisa membaca trek audio untuk mencari puncak energi di video ini.');
        return;
      }
      const bumperAsset = assets.find((a) => a.kind === 'video' && a.category === 'bumper');
      const now = Date.now();
      const builtClips: TimelineClip[] = peaks.map((w, idx) => ({
        id: `peak-${now}-${idx}-${Math.random().toString(36).slice(2, 5)}`,
        assetId: targetAsset.id,
        title: `${targetAsset.name.replace(/\.[^/.]+$/, '').slice(0, 30)} · Puncak ${idx + 1}`,
        category: idx === 0 ? 'hook' : targetAsset.category,
        startTime: w.start,
        endTime: w.end,
        fitMode: targetAsset.width && targetAsset.height && targetAsset.width > targetAsset.height ? 'fit-blur' : 'fill',
        focusX: 0.5,
        focusY: 0.38,
        zoom: idx % 2 === 1 ? 1.1 : 1,
        kenBurnsZoom: idx === 0 ? 0.08 : 0.04,
        speed: 1,
        volume: 1,
        cueRole: idx === 0 ? 'hook' : idx === peaks.length - 1 ? 'climax' : 'reaction',
      }));
      if (bumperAsset) {
        builtClips.push({
          id: `peak-bumper-${now}`,
          assetId: bumperAsset.id,
          title: bumperAsset.name.replace(/\.[^/.]+$/, '').slice(0, 36),
          category: 'bumper',
          startTime: 0,
          endTime: Number(bumperAsset.duration.toFixed(1)),
          fitMode: 'fill',
          focusX: 0.5,
          focusY: 0.5,
          zoom: 1,
          speed: 1,
          volume: 1,
          cueRole: 'bumper',
        });
      }
      setProject((prev) => {
        recordHistory(prev);
        return {
          ...prev,
          clips: builtClips,
          // New cut windows -> clear stale subtitles so text never desyncs
          subtitles: [],
        };
      });
      setSelectedClipId(builtClips[0].id);
      setSeekCommand({ seqTime: 0, nonce: Date.now() });
      const totalSec = builtClips.reduce((acc, c) => acc + (c.endTime - c.startTime), 0);
      setPacingNotice(
        `Selesai (lokal gratis)! ${peaks.length} momen energi puncak dipilih (${totalSec.toFixed(1)} dtk total).`
      );
    } finally {
      setIsRunningLocalSmart(false);
    }
  }, [assets, recordHistory]);

  const handleSeekToSeq = useCallback((seqTime: number) => {
    setSeekCommand({ seqTime, nonce: Date.now() });
  }, []);

  const getCurrentPlayhead = useCallback(() => playheadRefValue.current, []);

  const stageLoadingText =
    fullAutoStageText ||
    (isCuttingSilence
      ? 'Memotong jeda hening & merapikan klip...'
      : isExtractingAudio
        ? 'Mengekstrak suara & menyusun subtitle AI...'
        : isAnalyzing
          ? 'AI sedang menyinkronkan hook & brief...'
          : null);

  return (
    <div className="flex min-h-screen flex-col bg-[#0B0C0E] text-[#F4F5F7] lg:h-screen lg:overflow-hidden">
      <input
        ref={quickUploadRef}
        type="file"
        multiple
        accept="video/*,audio/*,.mp4,.webm,.mov,.mkv,.mp3,.wav,.m4a"
        className="hidden"
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) {
            handleUploadFiles(e.target.files);
          }
          e.target.value = '';
        }}
      />

      <TopBar
        activeView={activeView}
        onSelectView={setActiveView}
        onOpenExport={() => setExportOpen(true)}
        onOpenAutonomous={() => setAutonomousOpen(true)}
        onSaveDraft={handleSaveToQueue}
        onSaveAsNewDraft={handleSaveAsNewDraft}
        onNewProject={handleNewProject}
        draftSavedPulse={draftSavedPulse}
        queueCount={queue.length}
        hasActiveClip={project.clips.length > 0}
      />

      {draftToast && (
        <div
          role="status"
          aria-live="polite"
          className="pointer-events-none fixed right-4 bottom-4 z-50 rounded-lg border border-[#4ADE80]/50 bg-[#111317]/95 px-3 py-2 text-xs font-medium text-[#86EFAC] shadow-xl"
        >
          {draftToast}
        </div>
      )}

      {activeView === 'studio' && (
        <div className="grid flex-1 grid-cols-1 lg:min-h-0 lg:grid-cols-[276px_minmax(0,1fr)_288px] xl:grid-cols-[288px_minmax(0,1fr)_300px]">
          <div className="order-2 lg:order-1 lg:min-h-0 lg:overflow-hidden">
            <MediaBinPanel
              assets={assets}
              bgmAssetId={project.bgmAssetId}
              brief={activeBrief}
              allBriefs={briefs}
              readiness={readiness}
              autoEditNotice={autoEditNotice}
              isScanningAssets={isScanningAssets}
              isFullAutoRunning={isFullAutoRunning}
              aiScanSummary={aiScanSummary}
              aiScanError={aiScanError}
              uploadSectionRef={uploadSectionRef}
              onUploadFiles={handleUploadFiles}
              onUpdateAssetCategory={handleUpdateAssetCategory}
              onRemoveAsset={handleRemoveAsset}
              onAddAssetToTimeline={handleAddAssetToTimeline}
              onSelectBgm={handleSelectBgm}
              onSelectBriefTemplate={handleSelectBriefTemplate}
              onUpdateBrief={handleUpdateBrief}
              onAiParseBrief={handleAiParseIntoActiveBrief}
              onScanAssetsWithAi={handleScanAssetsWithAi}
              onRunAutoEdit={handleOneClickFullAutoCut}
              onOpenAutonomous={() => setAutonomousOpen(true)}
            />
          </div>

          <div className="order-1 flex min-w-0 flex-col lg:order-2 lg:min-h-0 lg:overflow-y-auto">
            <PreviewStage
              project={project}
              assets={assets}
              activeModeLabel={CLIPPING_MODE_META[activeBrief.mode].shortLabel}
              readiness={readiness}
              selectedClipId={selectedClipId}
              maxHookPercent={activeBrief.maxHookPercent}
              stageLoadingText={stageLoadingText}
              onSelectClip={setSelectedClipId}
              onUpdateClip={handleUpdateClip}
              onSplitClipAtTime={handleSplitClipAtTime}
              onDuplicateClip={handleDuplicateClip}
              onInsertAssetAt={handleInsertAssetAt}
              onAddSubtitleAtPlayhead={handleAddSubtitleAtPlayhead}
              onDuplicateSubtitle={handleDuplicateSubtitle}
              onRemoveSubtitle={handleRemoveSubtitle}
              onMoveClip={handleMoveClip}
              onRemoveClip={handleRemoveClip}
              onUpdateProject={handleUpdateProject}
              onApplyViralPreset={handleApplyViralPreset}
              onTriggerUpload={() => quickUploadRef.current?.click()}
              onJumpToMissing={handleJumpToMissing}
              onPlayheadChange={(t) => {
                playheadRefValue.current = t;
              }}
              onPlaybackActivityChange={handlePlaybackActivityChange}
              seekCommand={seekCommand}
              bgmPeaks={bgmPeaks}
              bgmBeats={bgmBeats}
              bgmBpm={bgmBpm}
              canUndo={historyMeta.canUndo}
              canRedo={historyMeta.canRedo}
              onUndo={handleUndo}
              onRedo={handleRedo}
              onCommitHistory={handleCommitHistory}
              selectedSubtitleId={selectedSubtitleId}
              onSelectSubtitle={handleFocusSubtitleFromTimeline}
            />
          </div>

          <div className="order-3 lg:min-h-0 lg:overflow-hidden">
            <InspectorPanel
              project={project}
              brief={activeBrief}
              activeModeLabel={CLIPPING_MODE_META[activeBrief.mode].shortLabel}
              transcript={transcript}
              isAnalyzing={isAnalyzing}
              isExtractingAudio={isExtractingAudio}
              isCuttingSilence={isCuttingSilence}
              isScanningAssets={isScanningAssets}
              isFullAutoRunning={isFullAutoRunning}
              aiHealthError={aiHealthError}
              aiScanSummary={aiScanSummary}
              aiScanError={aiScanError}
              hasAnyVideoAsset={assets.some((a) => a.kind === 'video')}
              pacingNotice={pacingNotice}
              analyzeStatus={analyzeStatus}
              analyzeError={analyzeError}
              getCurrentPlayhead={getCurrentPlayhead}
              onChangeTranscript={setTranscript}
              onRunAiAnalysis={handleRunAiAnalysis}
              onAutoSubtitleFromAudio={handleAutoSubtitleFromAudio}
              onAutoJumpCutSilence={handleAutoJumpCutSilence}
              onApplyAutoPunchZoom={handleApplyAutoPunchZoom}
              onScanAssetsWithAi={handleScanAssetsWithAi}
              onOneClickFullAutoCut={handleOneClickFullAutoCut}
              onImportSrt={handleImportSrt}
              onChunkSubtitles={handleChunkSubtitles}
              onSaveHookVariantsToQueue={handleSaveHookVariantsToQueue}
              onUpdateProject={handleUpdateProject}
              onApplyViralPreset={handleApplyViralPreset}
              onSaveToQueue={handleSaveToQueue}
              onSaveAsNewDraft={handleSaveAsNewDraft}
              selectedSubtitleId={selectedSubtitleId}
              subtitleFocusNonce={subtitleFocusNonce}
              onSelectSubtitle={setSelectedSubtitleId}
              onSeekToTime={handleSeekToSeq}
              selectedClip={selectedClip}
              onUpdateClip={handleUpdateClip}
              isResearchingTrends={isResearchingTrends}
              trendError={trendError}
              onResearchTrends={(hint) => handleResearchTrends(hint)}
              isRunningLocalSmart={isRunningLocalSmart}
              bgmBpm={bgmBpm}
              hasBgmAsset={Boolean(project.bgmAssetId)}
              onBeatSyncCuts={handleBeatSyncCuts}
              onAutoTrackSubjects={handleAutoTrackSubjects}
              onFindLocalHighlights={handleFindLocalHighlights}
              onRewriteHookAi={handleRewriteHookAi}
            />
          </div>
        </div>
      )}

      {activeView === 'briefs' && (
        <div className="flex-1 overflow-y-auto">
          <BriefLibraryView
            briefs={briefs}
            activeBriefId={activeBrief.id}
            onUseBrief={(b) => {
              applyBriefToProject(b);
              setActiveView('studio');
            }}
            onCreateBrief={(b) => {
              setBriefs((prev) => [b, ...prev]);
              applyBriefToProject(b);
            }}
            onDeleteBrief={(id) => {
              setBriefs((prev) => prev.filter((b) => b.id !== id));
              if (activeBrief.id === id) applyBriefToProject(INITIAL_BRIEFS[0]);
            }}
            onAiParseRawBrief={callAiParseBrief}
          />
        </div>
      )}

      {activeView === 'queue' && (
        <div className="flex-1 overflow-y-auto">
          <QueueView
            queue={queue}
            brief={activeBrief}
            allBriefs={briefs}
            assets={assets}
            activeProjectId={project.id}
            hasActiveClips={project.clips.length > 0}
            onNewProject={() => handleNewProject(true)}
            onDuplicateDraft={handleDuplicateDraft}
            onRenameDraft={handleRenameDraft}
            onGenerateBatch={(count) => {
              if (project.clips.length === 0) return;
              const variants = generateBatchVariations(project, assets, activeBrief, count);
              setQueue((prev) => [...variants, ...prev]);
              showDraftToast(`${variants.length} variasi batch disimpan ke Draft.`);
            }}
            onOpenInStudio={(proj) => {
              const matchedBrief = briefs.find((b) => b.id === proj.briefId);
              if (matchedBrief) setActiveBrief(matchedBrief);
              setProject(normalizeLoadedProject(proj));
              setSelectedSubtitleId(null);
              setSeekCommand({ seqTime: 0, nonce: Date.now() });
              setActiveView('studio');
            }}
            onRemoveFromQueue={(id) => setQueue((prev) => prev.filter((q) => q.id !== id))}
            onGoToStudio={() => setActiveView('studio')}
          />
        </div>
      )}

      {activeView === 'guide' && (
        <div className="flex-1 overflow-y-auto">
          <GuideView />
        </div>
      )}

      <ExportModal
        open={exportOpen}
        project={project}
        assets={assets}
        brief={activeBrief}
        onClose={() => setExportOpen(false)}
      />

      <AutonomousProductionModal
        open={autonomousOpen}
        onClose={() => setAutonomousOpen(false)}
        hasVideoAssets={assets.some((a) => a.kind === 'video')}
        videoCount={assets.filter((a) => a.kind === 'video').length}
        aiConfigured={aiConfigured}
        isRunning={isAutonomousRunning}
        job={productionJob}
        result={productionResult}
        errorMessage={productionError}
        onCancel={() => {
          productionAbortRef.current?.abort();
        }}
        onStartProduction={async (opts: {
          shouldRender: boolean;
          resolution: RenderProfileResolution;
          qualityProfile?: RenderQualityProfile;
          preferredCandidateId?: string;
          startFromStage?: 'planning_story' | 'building_edl' | 'rendering';
        }) => {
          productionAbortRef.current?.abort();
          const ctrl = new AbortController();
          productionAbortRef.current = ctrl;
          setIsAutonomousRunning(true);
          setProductionError(null);
          try {
            const res = await runAutonomousProduction({
              brief: activeBrief,
              assets,
              baseProject: project,
              aiEnabled: aiConfigured === true,
              shouldRender: opts.shouldRender,
              qualityProfile: opts.qualityProfile,
              resolution: opts.resolution,
              fps: 30,
              maxRevisions: 3,
              preferredCandidateId: opts.preferredCandidateId,
              startFromStage: opts.startFromStage,
              previousResult: opts.startFromStage ? productionResult : null,
              transcriptCache: perClipTranscriptRef.current,
              signal: ctrl.signal,
              onJobUpdate: (nextJob) => setProductionJob(nextJob),
            });
            recordHistory(projectRef.current);
            setProductionResult(res);
            setProductionJob(res.job);
            setAssets(res.updatedAssets);
            saveMediaAssetsToIdb(res.updatedAssets).catch(() => {});
            setActiveBrief(res.briefSpec.normalizedBrief);
            setProject(res.project);
            setSelectedClipId(res.project.clips[0]?.id ?? null);
            setSeekCommand({ seqTime: 0, nonce: Date.now() });
            setAutoEditNotice(
              `Produksi otomatis selesai: ${res.project.clips.length} klip, status ${res.qcReport.scores.publicationStatus}.`
            );
          } catch (err) {
            if (err instanceof Error && err.name === 'AbortError') {
              setProductionError('Produksi dibatalkan oleh pengguna.');
            } else {
              setProductionError(
                err instanceof Error ? err.message : 'Gagal menjalankan produksi otomatis.'
              );
            }
          } finally {
            setIsAutonomousRunning(false);
          }
        }}
        onRerenderManualEdit={async (resolution: RenderProfileResolution) => {
          if (!productionResult) return;
          productionAbortRef.current?.abort();
          const ctrl = new AbortController();
          productionAbortRef.current = ctrl;
          setIsAutonomousRunning(true);
          setProductionError(null);
          try {
            const updated = await rerenderAndInspectManualEdit({
              project: projectRef.current,
              assets,
              previousResult: productionResult,
              resolution,
              fps: 30,
              aiEnabled: aiConfigured === true,
              signal: ctrl.signal,
            });
            setProductionResult(updated);
          } catch (err) {
            if (err instanceof Error && err.name === 'AbortError') {
              setProductionError('Render ulang dibatalkan.');
            } else {
              setProductionError(
                err instanceof Error ? err.message : 'Gagal merender ulang hasil suntingan.'
              );
            }
          } finally {
            setIsAutonomousRunning(false);
          }
        }}
      />
    </div>
  );
}
