import type {
  CampaignBrief,
  CueRole,
  CueSheetItem,
  MediaAsset,
  TimelineClip,
} from '../types/clip';

const VALID_ROLES = new Set<CueRole>(['hook', 'setup', 'reaction', 'climax', 'cta', 'bumper']);

export const CUE_ROLE_META: Record<CueRole, { label: string; colorClass: string }> = {
  hook: { label: 'HOOK', colorClass: 'bg-[#FF5A1F]/20 text-[#FFB094] border-[#FF5A1F]/50' },
  setup: { label: 'ISI', colorClass: 'bg-[#3B82F6]/20 text-[#93C5FD] border-[#3B82F6]/45' },
  reaction: { label: 'REAKSI', colorClass: 'bg-[#22C55E]/20 text-[#86EFAC] border-[#22C55E]/45' },
  climax: { label: 'PUNCAK', colorClass: 'bg-[#EF4444]/20 text-[#FCA5A5] border-[#EF4444]/45' },
  cta: { label: 'CTA', colorClass: 'bg-[#EAB308]/20 text-[#FDE047] border-[#EAB308]/45' },
  bumper: { label: 'ENDING', colorClass: 'bg-[#F59E0B]/20 text-[#FCD34D] border-[#F59E0B]/45' },
};

function round1(n: number): number {
  return Number(n.toFixed(1));
}

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

export function getIdealViralTargetDuration(brief: CampaignBrief): number {
  const minD = Math.max(6, brief.minDuration || 10);
  const maxD = Math.max(minD, brief.maxDuration || 60);
  // TikTok / Reels / Shorts sweet spot is 26–45s even when a brief allows up to 120s!
  const ideal = maxD <= 45 ? maxD : Math.min(48, Math.max(minD, 36));
  return clamp(ideal, minD, maxD);
}

export function formatCueStamp(sec: number): string {
  const safe = Math.max(0, Number.isFinite(sec) ? sec : 0);
  const m = Math.floor(safe / 60);
  const s = safe - m * 60;
  return `${String(m).padStart(2, '0')}:${s.toFixed(1).padStart(4, '0')}`;
}

function isLikelyBumperAsset(asset: MediaAsset): boolean {
  if (asset.category === 'bumper') return true;
  const lower = asset.name.toLowerCase();
  return (
    lower.includes('bumper') ||
    lower.includes('ending') ||
    lower.includes('outro') ||
    lower.includes('endcard') ||
    lower.includes('end_card')
  );
}

/**
 * Fallback highlight cue sheet when AI response has no cueSheet (offline / retry).
 * Produces clean, sequential, non-overlapping slices that preserve comedic/dialogue
 * context (never chops randomly into the middle of a sentence or puts bumper mid-video).
 */
export function buildFallbackHighlightCueSheet(
  assets: MediaAsset[],
  brief: CampaignBrief
): CueSheetItem[] {
  const videos = assets.filter((a) => a.kind === 'video');
  if (videos.length === 0) return [];

  const bumpers = videos.filter((v) => isLikelyBumperAsset(v));
  const nonBumpers = videos.filter((v) => !isLikelyBumperAsset(v));
  const reactions = nonBumpers.filter((v) => v.category === 'reaksi' && v.matchesBrief !== false);
  const bodies = nonBumpers.filter(
    (v) => v.category !== 'reaksi' && v.matchesBrief !== false
  );
  const pool = [...bodies, ...reactions];
  const activePool = pool.length > 0 ? pool : nonBumpers;

  const bumperDur = bumpers.reduce((acc, b) => acc + Math.max(0.5, b.duration), 0);
  const targetTotal = Math.min(brief.maxDuration || 60, getIdealViralTargetDuration(brief));
  const bodyBudget = Math.max(5, targetTotal - bumperDur);

  const items: CueSheetItem[] = [];
  let idx = 0;

  if (activePool.length > 0) {
    // 1) Opening 3.5s HOOK segment starting cleanly at 0 (no jarring mid-word cut!)
    const hookSrc = activePool[0];
    const hookLen = Math.min(hookSrc.duration, Math.min(3.5, Math.max(2.0, bodyBudget * 0.16)));

    items.push({
      id: `cue-fb-${idx++}`,
      assetId: hookSrc.id,
      assetName: hookSrc.name,
      startTime: 0,
      endTime: round1(hookLen),
      role: 'hook',
      label: 'Hook Pembuka',
      reason: 'Opening bersih dari awal adegan dengan headline brief agar alur tidak terpotong.',
      energy: 4,
      zoom: 1,
    });

    // 2) Continue sequentially without repeating or overlapping the same moment!
    let remainBudget = Math.max(0, bodyBudget - hookLen);
    const maxPerClip = activePool.length === 1 ? remainBudget : Math.max(5, remainBudget / activePool.length);

    for (let i = 0; i < activePool.length && remainBudget >= 1.5; i++) {
      const asset = activePool[i];
      const start = i === 0 ? hookLen : 0;
      const avail = Math.max(0, asset.duration - start);
      if (avail < 1.5) continue;

      const sliceLen = Math.min(avail, remainBudget, clamp(maxPerClip, 4.0, 14.0));
      if (sliceLen < 1.5) continue;

      const end = Math.min(asset.duration, start + sliceLen);
      remainBudget -= end - start;

      const role: CueRole =
        asset.category === 'reaksi'
          ? 'reaction'
          : i === activePool.length - 1
            ? 'climax'
            : 'setup';

      items.push({
        id: `cue-fb-${idx++}`,
        assetId: asset.id,
        assetName: asset.name,
        startTime: round1(start),
        endTime: round1(end),
        role,
        label:
          role === 'reaction'
            ? 'Momen Reaksi'
            : role === 'climax'
              ? 'Adegan Puncak'
              : `Adegan Utama #${i + 1}`,
        reason:
          role === 'reaction'
            ? 'Potongan reaksi berurutan menjaga konteks ekspresi pemain.'
            : 'Kelanjutan adegan utuh agar cerita mudah diikuti.',
        energy: role === 'climax' || role === 'reaction' ? 4 : 3,
        zoom: 1,
      });
    }
  }

  // Always place required bumper ending strictly last (clean, untouched full duration)
  for (const b of bumpers.slice(0, 1)) {
    items.push({
      id: `cue-fb-${idx++}`,
      assetId: b.id,
      assetName: b.name,
      startTime: 0,
      endTime: round1(Math.max(0.5, b.duration)),
      role: 'bumper',
      label: 'Official Bumper',
      reason: 'Penutup wajib campaign diputar utuh di paling akhir.',
      energy: 2,
      zoom: 1,
    });
  }

  return enforceCueSheetBudget(items, brief);
}

/**
 * Ensures total Cue Sheet duration strictly respects [min, maxDuration]
 * without trimming the mandatory ending bumper.
 */
export function enforceCueSheetBudget(
  items: CueSheetItem[],
  brief: CampaignBrief
): CueSheetItem[] {
  if (items.length === 0) return [];
  const ordered = [...items].sort((a, b) => {
    if (a.role === 'bumper' && b.role !== 'bumper') return 1;
    if (a.role !== 'bumper' && b.role === 'bumper') return -1;
    return 0;
  });

  const maxD = brief.maxDuration > 0 ? brief.maxDuration : 90;
  const total = ordered.reduce((acc, c) => acc + Math.max(0.2, c.endTime - c.startTime), 0);
  if (total <= maxD - 0.1) return ordered;

  const bumperDur = ordered
    .filter((c) => c.role === 'bumper')
    .reduce((acc, c) => acc + Math.max(0.2, c.endTime - c.startTime), 0);
  const bodyItems = ordered.filter((c) => c.role !== 'bumper');
  const bodyDur = Math.max(0.5, bodyItems.reduce((acc, c) => acc + Math.max(0.2, c.endTime - c.startTime), 0));
  const availBody = Math.max(2, maxD - bumperDur - 0.3);
  const scale = Math.min(1, availBody / bodyDur);

  return ordered.map((item) => {
    if (item.role === 'bumper') return item;
    const rawLen = Math.max(0.6, item.endTime - item.startTime);
    const nextLen = Math.max(1.2, rawLen * scale);
    return {
      ...item,
      endTime: round1(item.startTime + nextLen),
    };
  });
}

/**
 * Validates and clamps an AI-generated per-second Cue Sheet against real asset
 * durations and brief limits. Falls back to tight viral highlight slicing if empty.
 */
export function sanitizeAiCueSheet(
  raw: unknown,
  assets: MediaAsset[],
  brief: CampaignBrief
): CueSheetItem[] {
  const assetMap = new Map(assets.filter((a) => a.kind === 'video').map((a) => [a.id, a]));
  if (assetMap.size === 0) return [];

  if (!Array.isArray(raw) || raw.length === 0) {
    return buildFallbackHighlightCueSheet(assets, brief);
  }

  const parsed: CueSheetItem[] = [];
  for (let i = 0; i < raw.length && parsed.length < 12; i++) {
    const entry = raw[i] as Record<string, unknown> | null;
    if (!entry || typeof entry !== 'object') continue;
    const assetId = String(entry.assetId ?? '');
    const asset = assetMap.get(assetId);
    if (!asset) continue;

    const maxSrc = Math.max(0.5, asset.duration);
    const role: CueRole =
      asset.category === 'bumper'
        ? 'bumper'
        : VALID_ROLES.has(entry.role as CueRole)
          ? (entry.role as CueRole)
          : 'setup';

    let startTime = Number(entry.startTime);
    let endTime = Number(entry.endTime);
    if (!Number.isFinite(startTime)) startTime = 0;
    if (!Number.isFinite(endTime)) endTime = Math.min(maxSrc, startTime + 5);

    if (role === 'bumper') {
      startTime = 0;
      endTime = maxSrc;
    } else {
      startTime = clamp(startTime, 0, Math.max(0, maxSrc - 0.8));
      endTime = clamp(endTime, startTime + 0.8, maxSrc);
      // Cap single body cut at 14s so edits stay tight and engaging!
      if (endTime - startTime > 14) {
        endTime = startTime + 14;
      }
    }

    const rawZoom = Number(entry.zoom);
    const safeZoom =
      role === 'bumper' ? 1 : Number.isFinite(rawZoom) ? clamp(rawZoom, 1, 1.18) : role === 'hook' ? 1.12 : 1;

    parsed.push({
      id: `cue-ai-${i}-${asset.id.slice(-4)}`,
      assetId: asset.id,
      assetName: asset.name,
      startTime: round1(startTime),
      endTime: round1(endTime),
      role,
      label: String(entry.label || (role === 'bumper' ? 'Ending / Bumper' : `Scene ${i + 1}`)).trim().slice(0, 38),
      reason: String(entry.reason || '').trim().slice(0, 140),
      energy: clamp(Math.round(Number(entry.energy) || (role === 'hook' ? 5 : 3)), 1, 5),
      zoom: Number(safeZoom.toFixed(2)),
    });
  }

  if (parsed.length === 0) {
    return buildFallbackHighlightCueSheet(assets, brief);
  }

  // Always guarantee required bumper ending exists at the end if user uploaded one
  const hasBumperAsset = assets.find((a) => a.kind === 'video' && a.category === 'bumper');
  if (hasBumperAsset && !parsed.some((p) => p.role === 'bumper')) {
    parsed.push({
      id: `cue-ai-bumper-${hasBumperAsset.id.slice(-4)}`,
      assetId: hasBumperAsset.id,
      assetName: hasBumperAsset.name,
      startTime: 0,
      endTime: round1(Math.max(0.5, hasBumperAsset.duration)),
      role: 'bumper',
      label: 'Ending / Bumper',
      reason: 'Bumper wajib ditambahkan otomatis di paling akhir.',
      energy: 2,
      zoom: 1,
    });
  }

  // Strictly obey brief.maxDuration + keep bumper last
  return enforceCueSheetBudget(parsed, brief);
}

/**
 * Returns 'fit-blur' for landscape clips and for any bumper that is not already ~9:16
 * (so 4:5, 1:1, and 16:9 Official Bumpers NEVER crop logos or release-date text!).
 */
export function resolveSafeFitMode(
  asset: Pick<MediaAsset, 'width' | 'height' | 'category'> | undefined,
  isBumper: boolean,
  targetRatio = 9 / 16
): 'fill' | 'fit-blur' {
  const w = asset?.width ?? 0;
  const h = asset?.height ?? 0;
  if (isBumper) {
    if (!w || !h) return 'fit-blur';
    const aspect = w / h;
    return Math.abs(aspect - targetRatio) <= 0.06 ? 'fill' : 'fit-blur';
  }
  return w > 0 && h > 0 && w > h ? 'fit-blur' : 'fill';
}

/**
 * Converts a validated Cue Sheet EDL into actual timeline clips ready to play & export.
 */
export function cueSheetToTimelineClips(
  cueSheet: CueSheetItem[],
  assets: MediaAsset[],
  defaultPunchZoom = 1.06
): TimelineClip[] {
  const assetMap = new Map(assets.map((a) => [a.id, a]));
  return cueSheet.map((cue, idx) => {
    const asset = assetMap.get(cue.assetId);
    const isBumper = cue.role === 'bumper' || asset?.category === 'bumper';
    const zoom = isBumper
      ? 1
      : cue.zoom > 1.01
        ? cue.zoom
        : idx % 2 === 1 && defaultPunchZoom > 1.01
          ? defaultPunchZoom
          : 1;
    return {
      id: `tclip-cue-${Date.now()}-${idx}`,
      assetId: cue.assetId,
      title: cue.label || asset?.name.replace(/\.[^/.]+$/, '').slice(0, 32) || `Scene ${idx + 1}`,
      category: isBumper ? 'bumper' : cue.role === 'hook' ? 'hook' : asset?.category ?? 'trailer',
      startTime: cue.startTime,
      endTime: cue.endTime,
      fitMode: resolveSafeFitMode(asset, isBumper),
      focusX: 0.5,
      focusY: isBumper ? 0.5 : 0.4,
      zoom,
      speed: 1,
      volume: 1,
      cueRole: cue.role,
      cueReason: cue.reason,
      hasBakedSubtitles: !isBumper && Boolean(asset?.hasBakedSubtitles),
    };
  });
}
