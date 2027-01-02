import type {
  CampaignBrief,
  CueRole,
  CueSheetItem,
  MediaAsset,
  TimelineClip,
} from '../types/clip';

export interface TranscriptBoundaryRow {
  start: number;
  end: number;
  text: string;
}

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

export function isLikelyBumperAsset(asset: MediaAsset): boolean {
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

function normalizeVariantStem(name: string): string {
  return name
    .toLowerCase()
    .replace(/\.[^/.]+$/, '')
    .replace(/[_-]+/g, ' ')
    .replace(
      /\b(vertical|vertikal|landscape|portrait|sosmed|social|square|horizontal|9x16|4x5|16x9|1x1|hd|4k|final|master|revisi|rev|copy|salinan)\b/g,
      ' '
    )
    .replace(/\s+/g, ' ')
    .trim();
}

function isPortraitOrSquare(asset: MediaAsset): number {
  const w = asset.width ?? 0;
  const h = asset.height ?? 0;
  if (w > 0 && h > 0) {
    if (h > w) return 2;
    if (h === w) return 1;
    return 0;
  }
  const lower = asset.name.toLowerCase();
  if (lower.includes('vertical') || lower.includes('vertikal') || lower.includes('9x16') || lower.includes('4x5')) {
    return 2;
  }
  return 0;
}

/**
 * Drops duplicate aspect-ratio variants (e.g. TEASER_VERTICAL 21s & TEASER_SOSMED 21s)
 * so fallback cuts never glue the exact same teaser footage twice.
 */
export function deduplicateVariantAssets(assets: MediaAsset[]): MediaAsset[] {
  const kept: MediaAsset[] = [];
  for (const candidate of assets) {
    const stem = normalizeVariantStem(candidate.name);
    if (!stem) {
      kept.push(candidate);
      continue;
    }
    const dupIdx = kept.findIndex((existing) => {
      if (existing.kind !== candidate.kind) return false;
      if (Math.abs(existing.duration - candidate.duration) > 1.8) return false;
      return normalizeVariantStem(existing.name) === stem;
    });
    if (dupIdx < 0) {
      kept.push(candidate);
      continue;
    }
    if (isPortraitOrSquare(candidate) > isPortraitOrSquare(kept[dupIdx])) {
      kept[dupIdx] = candidate;
    }
  }
  return kept;
}

function scoreStoryPriority(asset: MediaAsset): number {
  const lower = asset.name.toLowerCase();
  let score = 0;
  if (/\b(klip|clip|scene|adegan|dialog|komedi)\b/.test(lower)) score += 3;
  if (/^\s*\d+\s*[._-]/.test(lower)) score += 2;
  if (/\bteaser|trailer\b/.test(lower)) score -= 1;
  if (isPortraitOrSquare(asset) === 2) score += 1;
  return score;
}

/**
 * Fallback highlight cue sheet when AI response has no cueSheet (offline / retry).
 * Deduplicates variant teasers, favors story/dialogue clips over teasers, preserves
 * sequential context from 0, and always keeps mandatory ending bumper strictly last.
 */
export function buildFallbackHighlightCueSheet(
  assets: MediaAsset[],
  brief: CampaignBrief
): CueSheetItem[] {
  const videos = assets.filter((a) => a.kind === 'video');
  if (videos.length === 0) return [];

  const bumpers = videos.filter((v) => isLikelyBumperAsset(v));
  const nonBumpers = deduplicateVariantAssets(videos.filter((v) => !isLikelyBumperAsset(v)));
  const reactions = nonBumpers.filter((v) => v.category === 'reaksi' && v.matchesBrief !== false);
  const bodies = nonBumpers
    .filter((v) => v.category !== 'reaksi' && v.matchesBrief !== false)
    .sort((a, b) => scoreStoryPriority(b) - scoreStoryPriority(a));
  const pool = [...bodies, ...reactions];
  const activePool = pool.length > 0 ? pool : nonBumpers;

  const bumperDur = bumpers.reduce((acc, b) => acc + Math.max(0.5, b.duration), 0);
  const targetTotal = Math.min(brief.maxDuration || 60, getIdealViralTargetDuration(brief));
  const bodyBudget = Math.max(5, targetTotal - bumperDur);

  const items: CueSheetItem[] = [];
  let idx = 0;

  if (activePool.length > 0) {
    // 1) Opening 3.5s HOOK segment — prefer highest-energy audio peak window when available, otherwise clean start at 0
    const hookSrc = activePool[0];
    const hookLen = Math.min(hookSrc.duration, Math.min(3.5, Math.max(2.0, bodyBudget * 0.16)));
    const maybePeaks = (hookSrc as MediaAsset & { audioPeaks?: Array<{ start: number; end: number; score: number }> }).audioPeaks;
    const bestPeak = Array.isArray(maybePeaks) && maybePeaks.length > 0
      ? [...maybePeaks].sort((a, b) => (b.score || 0) - (a.score || 0))[0]
      : null;
    const hookStart = bestPeak && bestPeak.score >= 0.72 && hookSrc.duration > hookLen + 4
      ? round1(Math.max(0, Math.min(hookSrc.duration - hookLen, bestPeak.start)))
      : 0;
    const hookEnd = round1(Math.min(hookSrc.duration, hookStart + hookLen));

    items.push({
      id: `cue-fb-${idx++}`,
      assetId: hookSrc.id,
      assetName: hookSrc.name,
      startTime: hookStart,
      endTime: hookEnd,
      role: 'hook',
      label: 'Hook Pembuka',
      reason: hookStart > 0
        ? 'Dipilih otomatis dari puncak energi audio tertinggi sebagai cold-open hook.'
        : 'Opening bersih dari awal adegan dengan headline brief agar alur tidak terpotong.',
      energy: hookStart > 0 ? 5 : 4,
      zoom: hookStart > 0 ? 1.08 : 1,
    });

    // 2) Continue sequentially without repeating or overlapping the hook footage!
    let remainBudget = Math.max(0, bodyBudget - (hookEnd - hookStart));
    const maxPerClip = activePool.length === 1 ? remainBudget : Math.max(5, remainBudget / activePool.length);

    for (let i = 0; i < activePool.length && remainBudget >= 1.5; i++) {
      const asset = activePool[i];
      // For the hook source asset, exclude the exact [hookStart, hookEnd] window so footage never duplicates
      const spans: Array<{ start: number; end: number }> =
        i === 0
          ? hookStart > 0.2
            ? [
                { start: 0, end: Math.max(0, hookStart - 0.1) },
                { start: Math.min(asset.duration, hookEnd + 0.1), end: asset.duration },
              ].filter((sp) => sp.end - sp.start >= 1.5)
            : [{ start: Math.min(asset.duration, hookEnd), end: asset.duration }].filter(
                (sp) => sp.end - sp.start >= 1.5
              )
          : [{ start: 0, end: asset.duration }];

      for (const sp of spans) {
        if (remainBudget < 1.5) break;
        const avail = Math.max(0, sp.end - sp.start);
        if (avail < 1.5) continue;
        const sliceLen = Math.min(avail, remainBudget, clamp(maxPerClip, 4.0, 18.0));
        if (sliceLen < 1.5) continue;

        const end = Math.min(sp.end, sp.start + sliceLen);
        remainBudget -= end - sp.start;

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
          startTime: round1(sp.start),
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
              : 'Kelanjutan adegan utuh agar cerita mudah diikuti tanpa mengulang hook.',
          energy: role === 'climax' || role === 'reaction' ? 4 : 3,
          zoom: 1,
        });
      }
    }
  }

  // Only append bumper automatically when the brief requires a bumper ending
  if (brief.requireBumperEnding) {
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
  const availBody = Math.max(2, maxD - bumperDur - 0.3);

  // Compute mutable durations and trim lower-priority setup/other/low-energy cuts FIRST
  // so hook and climax punchlines stay intact whenever budget allows.
  const durs = ordered.map((item) => Math.max(0.6, item.endTime - item.startTime));
  const totalBodyDur = () =>
    ordered.reduce((acc, item, idx) => (item.role === 'bumper' ? acc : acc + durs[idx]), 0);

  let excess = totalBodyDur() - availBody;
  if (excess > 0.05) {
    const rolePriority = (item: CueSheetItem) => {
      if (item.role === 'setup') return 0;
      if (item.role === 'reaction') return 1;
      if (item.role === 'cta') return 2;
      if (item.role === 'climax') return 3;
      if (item.role === 'hook') return 4;
      return 0;
    };
    const minLenFor = (item: CueSheetItem) => {
      if (item.role === 'hook' || item.role === 'climax') return Math.min(durs[ordered.indexOf(item)], 2.8);
      if (item.role === 'reaction' || item.role === 'cta') return Math.min(durs[ordered.indexOf(item)], 2.4);
      return Math.min(durs[ordered.indexOf(item)], 2.0);
    };

    const candidates = bodyItems
      .map((item) => ({ item, idx: ordered.indexOf(item) }))
      .sort((a, b) => rolePriority(a.item) - rolePriority(b.item) || a.item.energy - b.item.energy);

    for (const { item, idx } of candidates) {
      if (excess <= 0.05) break;
      const floor = minLenFor(item);
      const room = Math.max(0, durs[idx] - floor);
      if (room > 0) {
        const take = Math.min(room, excess);
        durs[idx] -= take;
        excess -= take;
      }
    }
  }

  // Fallback proportional scale only if still over budget after trimming down to minimums
  const remainingBody = totalBodyDur();
  const scale = remainingBody > availBody + 0.05 ? Math.min(1, availBody / Math.max(0.5, remainingBody)) : 1;

  return ordered.map((item, idx) => {
    if (item.role === 'bumper') return item;
    const nextLen = Math.max(1.2, durs[idx] * scale);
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
      // Allow longer coherent scenes up to 24s (capped relative to brief maxDuration)
      const maxSingleCut = Math.min(24, Math.max(14, (brief.maxDuration || 60) * 0.45));
      if (endTime - startTime > maxSingleCut) {
        endTime = startTime + maxSingleCut;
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

  // Deduplicate heavily overlapping repeated ranges from the exact same video asset
  const deduped: CueSheetItem[] = [];
  for (const item of parsed) {
    if (item.role === 'bumper') {
      if (!deduped.some((d) => d.role === 'bumper' && d.assetId === item.assetId)) {
        deduped.push(item);
      }
      continue;
    }
    const itemLen = Math.max(0.4, item.endTime - item.startTime);
    const overlapsExisting = deduped.some((d) => {
      if (d.role === 'bumper' || d.assetId !== item.assetId) return false;
      const overlap = Math.min(d.endTime, item.endTime) - Math.max(d.startTime, item.startTime);
      const minLen = Math.min(Math.max(0.4, d.endTime - d.startTime), itemLen);
      return overlap > 1.2 || overlap / minLen > 0.6;
    });
    if (!overlapsExisting) {
      deduped.push(item);
    }
  }

  // Append ending bumper automatically ONLY when the brief requires it
  const hasBumperAsset = brief.requireBumperEnding
    ? assets.find((a) => a.kind === 'video' && a.category === 'bumper')
    : undefined;
  if (hasBumperAsset && !deduped.some((p) => p.role === 'bumper')) {
    deduped.push({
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

  // Group non-bumper cuts from the same source video together chronologically (anti-zigzag continuity!)
  // while protecting an intentional flash-forward cold-open hook at slot 0 (jumps forward from later peak).
  const firstNonBumper = deduped.find((c) => c.role !== 'bumper');
  const isFlashForwardHook =
    firstNonBumper?.role === 'hook' &&
    deduped.some(
      (c) =>
        c.id !== firstNonBumper.id &&
        c.role !== 'bumper' &&
        c.assetId === firstNonBumper.assetId &&
        c.endTime < firstNonBumper.startTime
    );
  const continuous = isFlashForwardHook && firstNonBumper
    ? [firstNonBumper, ...enforceSceneContinuity(deduped.filter((c) => c.id !== firstNonBumper.id))]
    : enforceSceneContinuity(deduped);

  // Drop tiny orphan body slivers (< 1.8s) when we already have a rich multi-cut story (>= 12s body)
  const bodyAll = continuous.filter((c) => c.role !== 'bumper');
  const bumpersAll = continuous.filter((c) => c.role === 'bumper');
  const totalBodyDur = bodyAll.reduce((acc, c) => acc + Math.max(0, c.endTime - c.startTime), 0);
  const pruned =
    bodyAll.length >= 3 && totalBodyDur >= 12
      ? [
          ...bodyAll.filter((c) => c.endTime - c.startTime >= 1.8),
          ...bumpersAll,
        ]
      : continuous;
  const finalContinuous = pruned.some((c) => c.role !== 'bumper') ? pruned : continuous;

  // Strictly obey brief.maxDuration + keep bumper last
  return enforceCueSheetBudget(finalContinuous, brief);
}

/**
 * Prevents jarring zigzag edits (e.g. Scene A -> Scene B -> back to Scene A) by grouping
 * non-bumper cuts from the same assetId into contiguous chronological blocks while
 * preserving the opening asset's priority and keeping any bumper strictly last.
 */
export function enforceSceneContinuity(items: CueSheetItem[]): CueSheetItem[] {
  if (items.length <= 2) return items;
  const bumpers = items.filter((i) => i.role === 'bumper');
  const body = items.filter((i) => i.role !== 'bumper');
  if (body.length <= 2) return [...body, ...bumpers];

  // Preserve order of first appearance for each assetId
  const assetOrder: string[] = [];
  const grouped = new Map<string, CueSheetItem[]>();
  for (const item of body) {
    if (!grouped.has(item.assetId)) {
      assetOrder.push(item.assetId);
      grouped.set(item.assetId, []);
    }
    grouped.get(item.assetId)!.push(item);
  }

  // If no asset repeats non-contiguously, preserve original order as-is
  let seenChanges = 0;
  for (let i = 1; i < body.length; i++) {
    if (body[i].assetId !== body[i - 1].assetId) seenChanges++;
  }
  const hasZigzag = seenChanges > assetOrder.length - 1;
  if (!hasZigzag) return [...body, ...bumpers];

  const out: CueSheetItem[] = [];
  for (const assetId of assetOrder) {
    const segs = grouped.get(assetId)!.sort((a, b) => a.startTime - b.startTime);
    out.push(...segs);
  }

  // Keep the first item tagged as 'hook' so the cold-open structure stays consistent
  if (out.length > 0 && body[0].role === 'hook' && out[0].role !== 'hook') {
    out[0] = { ...out[0], role: 'hook' };
  }

  return [...out, ...bumpers];
}

/**
 * Snaps body cue-sheet cut boundaries to the nearest real spoken sentence start/end
 * from Audio-First transcripts (within ±2.2s) with natural lead-in/lead-out padding
 * so edits never slice opening syllables or final punchlines mid-word.
 */
export function snapCueSheetToTranscriptBoundaries(
  items: CueSheetItem[],
  transcriptByAsset: Map<string, TranscriptBoundaryRow[]>,
  assets: MediaAsset[],
  brief: CampaignBrief,
  maxSnapSec = 2.2
): CueSheetItem[] {
  if (items.length === 0 || transcriptByAsset.size === 0) return items;
  const assetMap = new Map(assets.map((a) => [a.id, a]));

  const snapped = items.map((item, idx) => {
    if (item.role === 'bumper') return item;
    const rows = transcriptByAsset.get(item.assetId);
    const asset = assetMap.get(item.assetId);
    if (!rows || rows.length === 0 || !asset) return item;

    let nextStart = item.startTime;
    let nextEnd = item.endTime;

    // Snap startTime to nearest sentence start (avoid cutting into middle of an active line)
    if (item.startTime > 0.15) {
      let bestStart = item.startTime;
      let bestDist = maxSnapSec + 0.001;
      for (const r of rows) {
        const d = Math.abs(r.start - item.startTime);
        if (d < bestDist && r.start < item.endTime - 1.0) {
          bestDist = d;
          bestStart = r.start;
        }
      }
      nextStart = Math.max(0, bestStart - 0.2);
    }

    // Snap endTime to complete the spoken sentence instead of chopping mid-word/mid-line!
    const containingEndRow = rows.find((r) => r.start < item.endTime && r.end > item.endTime);
    if (
      containingEndRow &&
      containingEndRow.end - item.endTime <= maxSnapSec &&
      containingEndRow.end - nextStart <= 14.2
    ) {
      nextEnd = Math.min(asset.duration, containingEndRow.end + 0.28);
    } else {
      let bestEnd = item.endTime;
      let bestEndDist = maxSnapSec + 0.001;
      for (const r of rows) {
        const d = Math.abs(r.end - item.endTime);
        if (d < bestEndDist && r.end > nextStart + 1.2) {
          bestEndDist = d;
          bestEnd = r.end;
        }
      }
      if (bestEnd !== item.endTime) {
        nextEnd = Math.min(asset.duration, bestEnd + 0.28);
      }
    }

    // Also keep contiguous cuts from the same asset gap-free so hook->body flows naturally
    if (idx > 0 && items[idx - 1].assetId === item.assetId && Math.abs(item.startTime - items[idx - 1].endTime) < 0.15) {
      const prevRow = rows.find((r) => r.start < item.startTime && r.end > item.startTime);
      if (prevRow && prevRow.end - nextStart <= 3.5) {
        nextStart = Math.max(0, Math.min(nextStart, prevRow.end + 0.12));
      }
    }

    if (nextEnd - nextStart < 1.2 || nextEnd - nextStart > 14.5) return item;
    return {
      ...item,
      startTime: round1(nextStart),
      endTime: round1(nextEnd),
    };
  });

  // Prevent duplicate/echoing audio frames if transcript snapping pushed two adjacent cuts from same asset to overlap
  for (let i = 1; i < snapped.length; i++) {
    const prev = snapped[i - 1];
    const cur = snapped[i];
    if (prev.role !== 'bumper' && cur.role !== 'bumper' && prev.assetId === cur.assetId) {
      if (cur.startTime < prev.endTime && cur.endTime > prev.endTime + 0.8) {
        snapped[i] = { ...cur, startTime: round1(Math.min(cur.endTime - 0.8, prev.endTime)) };
      }
    }
  }

  return enforceCueSheetBudget(snapped, brief);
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
  if (!w || !h) return 'fill';
  const aspect = w / h;
  // Same orientation (e.g., 16:9 inside 16:9, or 9:16 inside 9:16) fills cleanly without blur bars
  if (Math.abs(aspect - targetRatio) <= 0.25) return 'fill';
  if (targetRatio >= 1.1 && aspect >= 1.1) return 'fill';
  return aspect > targetRatio + 0.25 ? 'fit-blur' : 'fill';
}

/**
 * Converts a validated Cue Sheet EDL into actual timeline clips ready to play & export.
 */
export function cueSheetToTimelineClips(
  cueSheet: CueSheetItem[],
  assets: MediaAsset[],
  defaultPunchZoom = 1.06,
  targetRatio = 9 / 16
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
      fitMode: resolveSafeFitMode(asset, isBumper, targetRatio),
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
