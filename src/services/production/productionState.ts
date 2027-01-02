import type { CampaignBrief, MediaAsset } from '../../types/clip';
import type {
  AssetAnalysisResult,
  ProductionErrorInfo,
  ProductionJobState,
  ProductionStageKey,
  StageTimingRecord,
} from '../types';

const STORAGE_JOB_KEY = 'klipsiap_production_job_v2';
const STORAGE_ANALYSIS_CACHE_KEY = 'klipsiap_asset_analysis_cache_v2';
const ANALYSIS_VERSION = 2;

export const STAGE_LABELS: Record<ProductionStageKey, string> = {
  ingesting: 'Validasi bahan & konfigurasi',
  parsing_brief: 'Engine 01 · Master Brief Intelligence',
  analyzing_assets: 'Engine 02 · Media Intelligence',
  understanding_scenes: 'Engine 03 · Semantic Asset Intelligence',
  planning_story: 'Engine 04 · Story Intelligence',
  directing: 'Engine 05 · AI Creative Director',
  building_edl: 'Engine 06 · Master EDL',
  editing: 'Engine 07 · Edit Execution & Subtitle',
  rendering: 'Engine 08 · Autonomous Render Engine',
  inspecting: 'Engine 09 · AI Video Critic & QC',
  revising: 'Engine 10a · Self-Revision Loop',
  finalizing: 'Engine 10b · Publication Package',
};

export const ALL_PRODUCTION_STAGES: ProductionStageKey[] = [
  'ingesting',
  'parsing_brief',
  'analyzing_assets',
  'understanding_scenes',
  'planning_story',
  'directing',
  'building_edl',
  'editing',
  'rendering',
  'inspecting',
  'revising',
  'finalizing',
];

export function computeFastHash(input: string): string {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

export function computeAssetFingerprint(asset: MediaAsset): string {
  const lm = asset.file?.lastModified ?? asset.createdAt ?? 0;
  return `v${ANALYSIS_VERSION}-${asset.id}-${asset.name}-${asset.sizeBytes}-${Math.round(asset.duration * 10)}-${lm}`;
}

export function computeAssetsSignature(assets: MediaAsset[]): string {
  const sorted = [...assets]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((a) => `${computeAssetFingerprint(a)}:${a.category}`);
  return `${assets.length}:${computeFastHash(sorted.join('|'))}`;
}

export function computeBriefSignatureFull(brief: CampaignBrief): string {
  const payload = JSON.stringify({
    t: brief.title,
    m: brief.mode,
    a: brief.aspectRatio,
    r: brief.rawBrief,
    o: brief.objective,
    min: brief.minDuration,
    max: brief.maxDuration,
    hp: brief.maxHookPercent,
    cta: brief.requiredCta,
    promo: brief.requiredPromoMessage ?? '',
    ht: brief.requiredHashtags,
    bw: brief.bannedWords,
    hk: brief.requiredHookKeywords ?? [],
    pr: brief.prohibitedRules ?? [],
    es: brief.editingStandards ?? [],
    eo: brief.endingOrder ?? '',
    rb: brief.requireBumperEnding,
    rr: brief.requireReactionFootage,
    rm: brief.requireMixingAsset,
    cast: brief.castList,
  });
  return `${payload.length}:${computeFastHash(payload)}`;
}

export type InvalidationStage =
  | 'none'
  | 'brief'
  | 'assets'
  | 'subtitle_style'
  | 'direction'
  | 'edl'
  | 'render';

/**
 * Dependency-aware invalidation: determines the earliest pipeline stage
 * that must re-run given what changed.
 */
export function resolveInvalidatedStages(change: InvalidationStage): ProductionStageKey[] {
  switch (change) {
    case 'none':
      return [];
    case 'render':
      return ['rendering', 'inspecting', 'revising', 'finalizing'];
    case 'subtitle_style':
      return ['editing', 'rendering', 'inspecting', 'finalizing'];
    case 'direction':
      return ['directing', 'building_edl', 'editing', 'rendering', 'inspecting', 'revising', 'finalizing'];
    case 'edl':
      return ['editing', 'rendering', 'inspecting', 'revising', 'finalizing'];
    case 'brief':
      return [
        'parsing_brief',
        'understanding_scenes',
        'planning_story',
        'directing',
        'building_edl',
        'editing',
        'rendering',
        'inspecting',
        'revising',
        'finalizing',
      ];
    case 'assets':
      return [...ALL_PRODUCTION_STAGES];
  }
}

export function createInitialJobState(
  projectId: string,
  maxRevisions = 3
): ProductionJobState {
  const now = Date.now();
  const timings: Record<string, StageTimingRecord> = {};
  for (const stage of ALL_PRODUCTION_STAGES) {
    timings[stage] = {
      stage,
      label: STAGE_LABELS[stage],
      status: 'pending',
    };
  }
  return {
    jobId: `job-${now}-${Math.random().toString(36).slice(2, 7)}`,
    projectId,
    status: 'idle',
    currentStage: null,
    currentOperation: 'Siap memulai produksi otomatis.',
    stageProgress: 0,
    completedStages: [],
    failedStages: [],
    warnings: [],
    timings,
    startedAt: now,
    updatedAt: now,
    retryCount: 0,
    revisionCount: 0,
    maxRevisions,
    provenanceLog: {},
  };
}

export function markStageStart(
  job: ProductionJobState,
  stage: ProductionStageKey,
  operation: string,
  assetName?: string
): ProductionJobState {
  const now = Date.now();
  return {
    ...job,
    status: stage,
    currentStage: stage,
    currentOperation: operation,
    currentAssetName: assetName,
    stageProgress: 0,
    updatedAt: now,
    timings: {
      ...job.timings,
      [stage]: {
        ...(job.timings[stage] ?? { stage, label: STAGE_LABELS[stage] }),
        status: 'running',
        startedAt: job.timings[stage]?.startedAt ?? now,
        detail: operation,
      },
    },
  };
}

export function markStageComplete(
  job: ProductionJobState,
  stage: ProductionStageKey,
  status: 'done' | 'warning' | 'failed' | 'skipped',
  detail?: string,
  provenance?: StageTimingRecord['provenance']
): ProductionJobState {
  const now = Date.now();
  const prev = job.timings[stage];
  const startedAt = prev?.startedAt ?? now;
  const completedStages =
    status === 'done' || status === 'warning' || status === 'skipped'
      ? Array.from(new Set([...job.completedStages, stage]))
      : job.completedStages;
  const failedStages =
    status === 'failed'
      ? Array.from(new Set([...job.failedStages, stage]))
      : job.failedStages;
  return {
    ...job,
    completedStages,
    failedStages,
    stageProgress: status === 'failed' ? job.stageProgress : 1,
    updatedAt: now,
    provenanceLog: provenance
      ? { ...job.provenanceLog, [stage]: provenance }
      : job.provenanceLog,
    timings: {
      ...job.timings,
      [stage]: {
        stage,
        label: STAGE_LABELS[stage],
        status,
        startedAt,
        endedAt: now,
        durationMs: Math.max(0, now - startedAt),
        detail: detail ?? prev?.detail,
        provenance: provenance ?? prev?.provenance,
      },
    },
  };
}

export function finalizeJobState(
  job: ProductionJobState,
  finalStatus: 'completed' | 'completed_with_warnings' | 'failed' | 'cancelled',
  operation: string,
  errorDetails?: ProductionErrorInfo
): ProductionJobState {
  const now = Date.now();
  return {
    ...job,
    status: finalStatus,
    currentStage: null,
    currentOperation: operation,
    currentAssetName: undefined,
    stageProgress: finalStatus === 'completed' || finalStatus === 'completed_with_warnings' ? 1 : job.stageProgress,
    updatedAt: now,
    endedAt: now,
    totalDurationMs: Math.max(0, now - job.startedAt),
    errorDetails,
  };
}

export function persistJobState(job: ProductionJobState): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(STORAGE_JOB_KEY, JSON.stringify(job));
  } catch {
    // Ignore storage quota errors gracefully
  }
}

export function loadPersistedJobState(): ProductionJobState | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(STORAGE_JOB_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as ProductionJobState;
    if (!parsed || !parsed.jobId || !parsed.projectId) return null;
    // Recover interrupted running jobs cleanly after browser refresh
    const isRunning =
      parsed.status !== 'idle' &&
      parsed.status !== 'completed' &&
      parsed.status !== 'completed_with_warnings' &&
      parsed.status !== 'failed' &&
      parsed.status !== 'cancelled';
    if (isRunning) {
      return {
        ...parsed,
        status: 'failed',
        currentOperation: 'Sesi produksi terputus saat halaman dimuat ulang. Hasil analisa yang selesai tetap tersimpan.',
        errorDetails: {
          code: 'unknown',
          stage: parsed.currentStage ?? 'unknown',
          message: 'Proses sebelumnya terputus karena refresh/tutup tab.',
          recoverable: true,
        },
        updatedAt: Date.now(),
      };
    }
    return parsed;
  } catch {
    return null;
  }
}

// Lightweight persistent metadata cache (strips heavy base64 storyboards before localStorage!)
const memoryAnalysisCache = new Map<string, AssetAnalysisResult>();

export function getCachedAssetAnalysis(fingerprint: string): AssetAnalysisResult | null {
  const inMem = memoryAnalysisCache.get(fingerprint);
  if (inMem) return inMem;
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(STORAGE_ANALYSIS_CACHE_KEY);
    if (!raw) return null;
    const map = JSON.parse(raw) as Record<string, AssetAnalysisResult>;
    const hit = map[fingerprint];
    if (hit && hit.analysisVersion === ANALYSIS_VERSION) {
      memoryAnalysisCache.set(fingerprint, hit);
      return hit;
    }
  } catch {
    // Ignore parse error
  }
  return null;
}

export function setCachedAssetAnalysis(result: AssetAnalysisResult): void {
  memoryAnalysisCache.set(result.fingerprint, result);
  try {
    if (typeof localStorage === 'undefined') return;
    const raw = localStorage.getItem(STORAGE_ANALYSIS_CACHE_KEY);
    const map: Record<string, AssetAnalysisResult> = raw ? (JSON.parse(raw) as Record<string, AssetAnalysisResult>) : {};
    // Strip heavy base64 images before persisting to localStorage to stay well under 5 MB quota
    const { storyboardBase64: _strip, ...compact } = result;
    map[result.fingerprint] = compact;
    const keys = Object.keys(map);
    if (keys.length > 60) {
      keys
        .sort((a, b) => (map[a].analyzedAt ?? 0) - (map[b].analyzedAt ?? 0))
        .slice(0, keys.length - 60)
        .forEach((k) => delete map[k]);
    }
    localStorage.setItem(STORAGE_ANALYSIS_CACHE_KEY, JSON.stringify(map));
  } catch {
    // Ignore quota errors gracefully
  }
}

export function clearAnalysisCache(): void {
  memoryAnalysisCache.clear();
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(STORAGE_ANALYSIS_CACHE_KEY);
    }
  } catch {
    // Ignore
  }
}

export const CURRENT_ANALYSIS_VERSION = ANALYSIS_VERSION;
