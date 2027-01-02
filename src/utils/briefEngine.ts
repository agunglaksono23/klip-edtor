import type {
  AspectRatio,
  AssetCategory,
  CampaignBrief,
  ComplianceCheck,
  CueSheetItem,
  HookStyle,
  MediaAsset,
  OverlayFontId,
  RequiredAssetSlot,
  SequenceProject,
  SubtitleSegment,
  SubtitleSize,
  TimelineClip,
} from '../types/clip';
import {
  enforceBriefCaption,
  getDefaultFontsForMode,
  scrubBannedWords,
} from './overlayStyles';

export const ASSET_CATEGORY_LABELS: Record<AssetCategory, string> = {
  trailer: 'Utama / Klip',
  hook: 'Hook / Intro',
  reaksi: 'Reaksi / UGC',
  bloopers: 'B-Roll / BTS',
  bumper: 'Ending / Bumper',
  music: 'Musik / BGM',
  other: 'Lainnya',
};

export function inferAssetCategory(fileName: string, kind: 'video' | 'audio'): AssetCategory {
  if (kind === 'audio') return 'music';
  const lower = fileName.toLowerCase();
  if (lower.includes('bumper') || lower.includes('ending') || lower.includes('outro') || lower.includes('endcard')) {
    return 'bumper';
  }
  if (lower.includes('reaksi') || lower.includes('reaction') || lower.includes('testi') || lower.includes('review') || lower.includes('ugc')) {
    return 'reaksi';
  }
  if (lower.includes('blooper') || lower.includes('bts') || lower.includes('behind') || lower.includes('broll') || lower.includes('b-roll')) {
    return 'bloopers';
  }
  if (lower.includes('hook') || lower.includes('podcast') || lower.includes('intro')) {
    return 'hook';
  }
  if (lower.includes('trailer') || lower.includes('teaser') || lower.includes('scene') || lower.includes('film') || lower.includes('demo') || lower.includes('game')) {
    return 'trailer';
  }
  if (lower.includes('lagu') || lower.includes('song') || lower.includes('ost') || lower.includes('bgm') || lower.includes('music')) {
    return 'music';
  }
  return 'trailer';
}

export function formatTime(seconds: number): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const totalTenths = Math.round(safe * 10);
  const mins = Math.floor(totalTenths / 600);
  const secs = Math.floor((totalTenths % 600) / 10);
  const tenths = totalTenths % 10;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${tenths}`;
}

export function formatTimeShort(seconds: number): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const mins = Math.floor(safe / 60);
  const secs = Math.floor(safe % 60);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function formatSrtTime(seconds: number): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = Math.floor(safe % 60);
  const ms = Math.round((safe - Math.floor(safe)) * 1000);
  return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')},${String(Math.min(999, ms)).padStart(3, '0')}`;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function getClipEffectiveDuration(clip: Pick<TimelineClip, 'startTime' | 'endTime' | 'speed'>): number {
  const raw = Math.max(0, clip.endTime - clip.startTime);
  const speed = clip.speed > 0 ? clip.speed : 1;
  return raw / speed;
}

export function getSequenceDuration(clips: TimelineClip[]): number {
  let total = 0;
  for (let i = 0; i < clips.length; i++) {
    total += getClipEffectiveDuration(clips[i]);
  }
  return total;
}

export interface ClipTimelineSlot {
  clip: TimelineClip;
  seqStart: number;
  seqEnd: number;
  effectiveDuration: number;
}

export function buildSequenceSlots(clips: TimelineClip[]): ClipTimelineSlot[] {
  let cursor = 0;
  const result: ClipTimelineSlot[] = new Array(clips.length);
  for (let i = 0; i < clips.length; i++) {
    const clip = clips[i];
    const dur = getClipEffectiveDuration(clip);
    result[i] = {
      clip,
      seqStart: cursor,
      seqEnd: cursor + dur,
      effectiveDuration: dur,
    };
    cursor += dur;
  }
  return result;
}

export function resolveSlotFast(
  slots: ClipTimelineSlot[],
  seqTime: number
): { slot: ClipTimelineSlot; sourceTime: number; index: number } | null {
  if (slots.length === 0) return null;
  const clamped = seqTime < 0 ? 0 : seqTime;
  for (let i = 0; i < slots.length; i++) {
    const s = slots[i];
    if (clamped < s.seqEnd || i === slots.length - 1) {
      const localOffset = Math.max(0, Math.min(s.effectiveDuration, clamped - s.seqStart));
      const sourceTime = Math.min(
        s.clip.endTime,
        s.clip.startTime + localOffset * (s.clip.speed || 1)
      );
      return { slot: s, sourceTime, index: i };
    }
  }
  return null;
}

export function resolveClipAtSequenceTime(
  clips: TimelineClip[],
  seqTime: number
): { slot: ClipTimelineSlot; sourceTime: number; index: number } | null {
  return resolveSlotFast(buildSequenceSlots(clips), seqTime);
}

export function getHookDurationRatio(clips: TimelineClip[]): number {
  const total = getSequenceDuration(clips);
  if (total <= 0) return 0;
  let hookDur = 0;
  for (let i = 0; i < clips.length; i++) {
    if (clips[i].category === 'hook') {
      hookDur += getClipEffectiveDuration(clips[i]);
    }
  }
  return (hookDur / total) * 100;
}

/**
 * Resolves the exact [start, end] sequence window for the Promo Message + CTA end card.
 * Anchors strictly BEFORE the first trailing bumper clip so overlays NEVER disappear
 * inside the clean Official Bumper ending.
 */
export function resolvePreBumperCtaWindow(
  clips: TimelineClip[],
  totalDuration: number,
  ctaDurationSec: number
): { start: number; end: number; hasTrailingBumper: boolean } {
  if (clips.length === 0 || totalDuration <= 0) {
    return { start: 0, end: 0, hasTrailingBumper: false };
  }
  const slots = buildSequenceSlots(clips);
  let firstTrailingBumperIdx = clips.length;
  for (let i = clips.length - 1; i >= 0; i--) {
    if (clips[i].category === 'bumper') {
      firstTrailingBumperIdx = i;
    } else {
      break;
    }
  }
  const hasTrailingBumper = firstTrailingBumperIdx > 0 && firstTrailingBumperIdx < clips.length;
  const lastBodyIdx = firstTrailingBumperIdx - 1;
  const lastBodySlot = lastBodyIdx >= 0 ? slots[lastBodyIdx] : null;
  const end = hasTrailingBumper ? slots[firstTrailingBumperIdx].seqStart : totalDuration;
  const dur = Math.max(2.5, Number.isFinite(ctaDurationSec) && ctaDurationSec > 0 ? ctaDurationSec : 4);
  let start = Math.max(0, end - dur);
  // Keep card cleanly anchored within the final body clip when it is long enough to read (>= 2.0s)
  if (lastBodySlot && end - lastBodySlot.seqStart >= 2.0 && start < lastBodySlot.seqStart) {
    start = lastBodySlot.seqStart;
  }
  return { start, end, hasTrailingBumper };
}

export function getActiveSubtitleAtTime(
  segments: SubtitleSegment[],
  currentTime: number
): SubtitleSegment | null {
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (currentTime >= seg.start && currentTime <= seg.end) {
      return seg;
    }
  }
  return null;
}

export function getActiveWordIndex(segment: SubtitleSegment, currentTime: number): number {
  const words = segment.text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return -1;
  if (words.length === 1) return 0;
  const dur = Math.max(0.05, segment.end - segment.start);
  const progress = Math.max(0, Math.min(0.9999, (currentTime - segment.start) / dur));
  // Weight word duration by spoken length (min weight 2) + slight pause bonus on punctuation
  const weights = words.map((w) => {
    const cleanLen = w.replace(/[^a-zA-Z0-9]/g, '').length;
    const pauseBonus = /[,.;!?]$/.test(w) ? 1.5 : 0;
    return Math.max(2, cleanLen) + pauseBonus;
  });
  const totalWeight = weights.reduce((a, b) => a + b, 0) || words.length;
  let acc = 0;
  for (let i = 0; i < words.length; i++) {
    acc += weights[i] / totalWeight;
    if (progress < acc) return i;
  }
  return words.length - 1;
}

export interface SourceSpanReplacement {
  assetId: string;
  oldStart: number;
  oldEnd: number;
  speed: number;
  seqStart: number;
  seqEnd: number;
  keptIntervals: Array<{ start: number; end: number }>;
}

/**
 * Remaps sequence-timeline subtitles after silence jump-cut trims clips so dialogue stays
 * locked to the remaining speech segments and shifts left when dead air is removed.
 */
export function remapSubtitlesForSilenceCut(
  subtitles: SubtitleSegment[],
  replacements: SourceSpanReplacement[]
): SubtitleSegment[] {
  if (subtitles.length === 0 || replacements.length === 0) return subtitles;

  // Build piecewise linear mapping from old sequence time -> new sequence time
  interface TimePiece {
    oldSeqStart: number;
    oldSeqEnd: number;
    newSeqStart: number;
    newSeqEnd: number;
    kept: boolean;
  }

  const pieces: TimePiece[] = [];
  let newCursor = 0;

  const sortedReps = [...replacements].sort((a, b) => a.seqStart - b.seqStart);
  for (const rep of sortedReps) {
    const speed = rep.speed > 0 ? rep.speed : 1;
    const sortedKept = [...rep.keptIntervals]
      .filter((iv) => iv.end > iv.start)
      .sort((a, b) => a.start - b.start);

    if (sortedKept.length === 0) {
      const oldDur = Math.max(0, rep.seqEnd - rep.seqStart);
      pieces.push({
        oldSeqStart: rep.seqStart,
        oldSeqEnd: rep.seqEnd,
        newSeqStart: newCursor,
        newSeqEnd: newCursor + oldDur,
        kept: true,
      });
      newCursor += oldDur;
      continue;
    }

    let srcCursor = rep.oldStart;
    for (const iv of sortedKept) {
      const clampedStart = Math.max(rep.oldStart, Math.min(rep.oldEnd, iv.start));
      const clampedEnd = Math.max(clampedStart, Math.min(rep.oldEnd, iv.end));
      if (clampedStart > srcCursor) {
        const gapOldStart = rep.seqStart + (srcCursor - rep.oldStart) / speed;
        const gapOldEnd = rep.seqStart + (clampedStart - rep.oldStart) / speed;
        pieces.push({
          oldSeqStart: gapOldStart,
          oldSeqEnd: gapOldEnd,
          newSeqStart: newCursor,
          newSeqEnd: newCursor,
          kept: false,
        });
      }
      if (clampedEnd > clampedStart) {
        const segOldStart = rep.seqStart + (clampedStart - rep.oldStart) / speed;
        const segOldEnd = rep.seqStart + (clampedEnd - rep.oldStart) / speed;
        const segDur = segOldEnd - segOldStart;
        pieces.push({
          oldSeqStart: segOldStart,
          oldSeqEnd: segOldEnd,
          newSeqStart: newCursor,
          newSeqEnd: newCursor + segDur,
          kept: true,
        });
        newCursor += segDur;
      }
      srcCursor = clampedEnd;
    }

    if (rep.oldEnd > srcCursor) {
      const tailOldStart = rep.seqStart + (srcCursor - rep.oldStart) / speed;
      pieces.push({
        oldSeqStart: tailOldStart,
        oldSeqEnd: rep.seqEnd,
        newSeqStart: newCursor,
        newSeqEnd: newCursor,
        kept: false,
      });
    }
  }

  const mapTime = (oldT: number, preferSide: 'start' | 'end'): number => {
    if (pieces.length === 0) return oldT;
    if (oldT <= pieces[0].oldSeqStart) return pieces[0].newSeqStart;
    for (const p of pieces) {
      if (oldT >= p.oldSeqStart && oldT <= p.oldSeqEnd) {
        if (!p.kept) {
          return p.newSeqStart;
        }
        const span = Math.max(0.0001, p.oldSeqEnd - p.oldSeqStart);
        const ratio = (oldT - p.oldSeqStart) / span;
        return p.newSeqStart + ratio * (p.newSeqEnd - p.newSeqStart);
      }
    }
    const last = pieces[pieces.length - 1];
    return preferSide === 'start' ? last.newSeqEnd + (oldT - last.oldSeqEnd) : last.newSeqEnd + (oldT - last.oldSeqEnd);
  };

  const remapped: SubtitleSegment[] = [];
  for (const seg of subtitles) {
    // Check whether this subtitle overlaps at least 15% with kept speech (avoid dropping edge lines)
    let keptOverlap = 0;
    for (const p of pieces) {
      if (!p.kept) continue;
      const oStart = Math.max(seg.start, p.oldSeqStart);
      const oEnd = Math.min(seg.end, p.oldSeqEnd);
      if (oEnd > oStart) keptOverlap += oEnd - oStart;
    }
    const segDur = Math.max(0.05, seg.end - seg.start);
    const insideReplaced = sortedReps.some(
      (r) => seg.end > r.seqStart && seg.start < r.seqEnd
    );
    if (insideReplaced && keptOverlap < Math.min(0.12, segDur * 0.15)) {
      continue;
    }
    const ns = Math.max(0, Number(mapTime(seg.start, 'start').toFixed(2)));
    const ne = Math.max(ns + 0.25, Number(mapTime(seg.end, 'end').toFixed(2)));
    remapped.push({ ...seg, start: ns, end: ne });
  }

  return remapped.sort((a, b) => a.start - b.start);
}

/**
 * Resolves the real seek timestamp on the active timeline for each Cue Sheet item,
 * even after silence jump-cut splits or manual reordering changed clip boundaries.
 */
export function resolveCueSheetSeekTimes(
  cueSheet: CueSheetItem[],
  clips: TimelineClip[]
): number[] {
  const slots = buildSequenceSlots(clips);
  let fallbackCursor = 0;

  return cueSheet.map((cue) => {
    const dur = Math.max(0.1, cue.endTime - cue.startTime);
    const midpoint = cue.startTime + dur * 0.5;
    // Prefer a slot of the same asset whose source span overlaps the cue
    const exactMatch = slots.find(
      (s) =>
        s.clip.assetId === cue.assetId &&
        s.clip.startTime <= cue.endTime &&
        s.clip.endTime >= cue.startTime &&
        s.clip.startTime <= midpoint &&
        s.clip.endTime >= midpoint
    );
    if (exactMatch) {
      fallbackCursor = exactMatch.seqEnd;
      const offsetSrc = Math.max(0, cue.startTime - exactMatch.clip.startTime);
      return Number(
        Math.min(
          exactMatch.seqEnd,
          exactMatch.seqStart + offsetSrc / (exactMatch.clip.speed || 1)
        ).toFixed(2)
      );
    }
    const anyAssetOverlap = slots.find(
      (s) =>
        s.clip.assetId === cue.assetId &&
        s.clip.endTime > cue.startTime &&
        s.clip.startTime < cue.endTime
    );
    if (anyAssetOverlap) {
      fallbackCursor = anyAssetOverlap.seqEnd;
      return Number(anyAssetOverlap.seqStart.toFixed(2));
    }
    const result = Number(fallbackCursor.toFixed(2));
    fallbackCursor += dur;
    return result;
  });
}

export function generateSrtContent(segments: SubtitleSegment[], totalDuration: number): string {
  const filtered = segments
    .filter((s) => s.text.trim().length > 0 && s.end > 0)
    .sort((a, b) => a.start - b.start);

  return filtered
    .map((seg, idx) => {
      const startRel = Math.max(0, seg.start);
      const endRel = Math.max(startRel + 0.3, Math.min(Math.max(totalDuration, seg.end), seg.end));
      return `${idx + 1}\n${formatSrtTime(startRel)} --> ${formatSrtTime(endRel)}\n${seg.text.trim()}`;
    })
    .join('\n\n');
}

export function normalizeHashtag(tag: string): string {
  const clean = tag.trim().replace(/^#+/, '').replace(/\s+/g, '');
  return clean ? `#${clean}` : '';
}

export function composeFullCaption(caption: string, hashtags: string[]): string {
  const cleanBody = caption.trim();
  const normalized = Array.from(
    new Set(hashtags.map((t) => normalizeHashtag(t)).filter(Boolean))
  );
  const missingTags = normalized.filter(
    (tag) => !cleanBody.toLowerCase().includes(tag.toLowerCase())
  );
  if (missingTags.length === 0) return cleanBody;
  return `${cleanBody}${cleanBody ? '\n\n' : ''}${missingTags.join(' ')}`;
}

export function validateProjectAgainstBrief(
  project: SequenceProject,
  brief: CampaignBrief
): { checks: ComplianceCheck[]; passedCount: number; totalCount: number; ready: boolean } {
  const totalDur = getSequenceDuration(project.clips);
  const hookPct = getHookDurationRatio(project.clips);
  const hasReaksi = project.clips.some((c) => c.category === 'reaksi');
  const hasMixing =
    project.clips.some((c) => c.category === 'bloopers' || c.category === 'trailer') ||
    Boolean(project.bgmAssetId);
  const lastClip = project.clips[project.clips.length - 1];
  const hasBumperLast = Boolean(lastClip && lastClip.category === 'bumper');
  const hasAnyBumper = project.clips.some((c) => c.category === 'bumper');

  const fullCaption = composeFullCaption(project.caption, project.hashtags).toLowerCase();
  const combinedText = [
    fullCaption,
    project.hookText.toLowerCase(),
    project.persistentLabel.toLowerCase(),
    project.ctaBannerText.toLowerCase(),
    ...project.subtitles.map((s) => s.text.toLowerCase()),
  ].join(' ');

  const missingHashtags = brief.requiredHashtags
    .map((h) => normalizeHashtag(h))
    .filter((h) => h && !fullCaption.includes(h.toLowerCase()));

  const bannedFound = brief.bannedWords
    .map((w) => w.trim())
    .filter((w) => w.length >= 2 && combinedText.includes(w.toLowerCase()));

  const ctaTarget = brief.requiredCta.trim().toLowerCase();
  const ctaTokens = ctaTarget
    .split(/\s+/)
    .filter((t) => t.length > 3);
  const ctaPassed =
    !ctaTarget ||
    fullCaption.includes(ctaTarget) ||
    (ctaTokens.length > 0 &&
      ctaTokens.filter((t) => fullCaption.includes(t)).length >=
        Math.max(2, Math.ceil(ctaTokens.length * 0.6)));

  const durationPassed =
    totalDur >= brief.minDuration - 0.5 && totalDur <= brief.maxDuration + 0.5;

  const hookRatioPassed = brief.maxHookPercent <= 0 || hookPct <= brief.maxHookPercent + 0.5;

  const checks: ComplianceCheck[] = [
    {
      id: 'ratio',
      label: `Rasio ${brief.aspectRatio}`,
      passed: project.aspectRatio === brief.aspectRatio,
      detail:
        project.aspectRatio === brief.aspectRatio
          ? `Sesuai format ${brief.aspectRatio}`
          : `Saat ini ${project.aspectRatio}, target ${brief.aspectRatio}`,
      severity: 'wajib',
    },
    {
      id: 'duration',
      label: `Durasi ${brief.minDuration}–${brief.maxDuration} dtk`,
      passed: durationPassed,
      detail:
        project.clips.length === 0
          ? 'Belum ada klip di timeline'
          : durationPassed
            ? `Total durasi ${totalDur.toFixed(1)} dtk`
            : `Total ${totalDur.toFixed(1)} dtk (target ${brief.minDuration}–${brief.maxDuration} dtk)`,
      severity: 'wajib',
    },
  ];

  if (brief.requireReactionFootage) {
    checks.push({
      id: 'reaksi',
      label: 'Footage Reaksi / Testimoni',
      passed: hasReaksi,
      detail: hasReaksi
        ? 'Klip reaksi sudah masuk timeline'
        : 'Upload & masukkan minimal 1 klip berkategori Reaksi / UGC',
      severity: 'wajib',
    });
  }

  if (brief.requireMixingAsset) {
    checks.push({
      id: 'mixing',
      label: 'Mix Klip Utama / B-Roll / Lagu',
      passed: hasMixing,
      detail: hasMixing
        ? 'Sudah digabung dengan materi pendukung'
        : 'Tambahkan klip utama, B-Roll, atau track Musik/BGM',
      severity: 'wajib',
    });
  }

  if (brief.maxHookPercent > 0) {
    checks.push({
      id: 'hook-ratio',
      label: `Hook luar maks ${brief.maxHookPercent}%`,
      passed: hookRatioPassed,
      detail:
        totalDur <= 0
          ? 'Tambahkan klip untuk menghitung porsi hook'
          : hookRatioPassed
            ? `Porsi hook ${hookPct.toFixed(0)}% dari total durasi`
            : `Hook terlalu panjang: ${hookPct.toFixed(0)}% (maks ${brief.maxHookPercent}%)`,
      severity: 'wajib',
    });
  }

  if (brief.requireBumperEnding) {
    checks.push({
      id: 'bumper',
      label: 'Ending / Bumper di akhir',
      passed: hasBumperLast,
      detail: hasBumperLast
        ? `Terpasang paling akhir (${lastClip.title})`
        : hasAnyBumper
          ? 'Ending sudah ada, pindahkan ke urutan paling akhir'
          : `Wajib tambahkan ${brief.bumperLabel || 'Ending / Bumper'} di akhir video`,
      severity: 'wajib',
    });
  }

  // Show hashtag check whenever brief defines required hashtags
  if (brief.requiredHashtags.length > 0) {
    checks.push({
      id: 'hashtags',
      label: 'Hashtag wajib di caption',
      passed: missingHashtags.length === 0,
      detail:
        missingHashtags.length === 0
          ? 'Semua hashtag wajib tercantum'
          : `Kurang: ${missingHashtags.join(' ')}`,
      severity: 'wajib',
    });
  }

  // Show CTA check whenever brief defines required CTA
  if (ctaTarget) {
    checks.push({
      id: 'cta',
      label: 'CTA campaign',
      passed: ctaPassed,
      detail: ctaPassed
        ? 'Ajakan utama sudah ada di caption'
        : `Cantumkan: "${brief.requiredCta}"`,
      severity: 'wajib',
    });
  }

  // Show hook keyword check whenever brief mandates headline keywords (e.g. "Bossman" / "My Stupid Boss 3")
  const reqHookKeywords = (brief.requiredHookKeywords ?? [])
    .map((k) => k.trim())
    .filter(Boolean);
  if (reqHookKeywords.length > 0) {
    const normHook = project.hookText.toLowerCase().replace(/\s+/g, '');
    const matchedKw = reqHookKeywords.find((k) =>
      normHook.includes(k.toLowerCase().replace(/\s+/g, ''))
    );
    checks.push({
      id: 'hook-keyword',
      label: 'Kata kunci wajib di Hook awal',
      passed: Boolean(matchedKw),
      detail: matchedKw
        ? `Hook menyebut "${matchedKw}"`
        : `Wajib sebut salah satu: ${reqHookKeywords.join(' / ')}`,
      severity: 'wajib',
    });
  }

  // Show promo message check whenever brief defines a mandatory promotional message separate from CTA
  const promoTarget = (brief.requiredPromoMessage ?? '').trim().toLowerCase();
  if (promoTarget) {
    const promoHaystack = `${fullCaption} ${project.ctaBannerText.toLowerCase()} ${project.persistentLabel.toLowerCase()}`;
    const promoTokens = promoTarget.split(/\s+/).filter((t) => t.length > 3);
    const promoPassed =
      promoHaystack.includes(promoTarget) ||
      (promoTokens.length > 0 &&
        promoTokens.filter((t) => promoHaystack.includes(t)).length >=
          Math.max(2, Math.ceil(promoTokens.length * 0.6)));
    checks.push({
      id: 'promo-message',
      label: 'Pesan promosi wajib',
      passed: promoPassed,
      detail: promoPassed
        ? 'Pesan promosi brief sudah tercantum'
        : `Cantumkan: "${brief.requiredPromoMessage}"`,
      severity: 'wajib',
    });
  }

  // Show banned-word check whenever brief defines banned words
  if (brief.bannedWords.length > 0) {
    checks.push({
      id: 'banned',
      label: 'Bebas kata/tag terlarang',
      passed: bannedFound.length === 0,
      detail:
        bannedFound.length === 0
          ? 'Aman dari kata terlarang'
          : `Ditemukan: ${bannedFound.join(', ')}`,
      severity: 'wajib',
    });
  }

  // Universal quality check when in free mode with no brand restrictions
  if (brief.mode === 'universal' && brief.requiredHashtags.length === 0 && !ctaTarget) {
    checks.push({
      id: 'hook-ready',
      label: 'Hook pembuka 3 detik',
      passed: project.hookText.trim().length >= 5,
      detail:
        project.hookText.trim().length >= 5
          ? 'Hook awal sudah siap'
          : 'Opsional: isi teks hook singkat di tab Edit atau AI Cepat',
      severity: 'opsional',
    });
  }

  const passedCount = checks.filter((c) => c.passed).length;
  return {
    checks,
    passedCount,
    totalCount: checks.length,
    ready: passedCount === checks.length,
  };
}

export function parseRawBriefText(rawText: string): Partial<CampaignBrief> {
  const result: Partial<CampaignBrief> = {};
  const text = rawText.trim();
  if (!text) return result;

  // Hashtags
  const tags = Array.from(new Set(text.match(/#[a-zA-Z0-9_]+/g) ?? []));
  if (tags.length > 0) result.requiredHashtags = tags;

  // Aspect ratio
  const ratioMatch = text.match(/\b(9:16|4:5|1:1|16:9)\b/);
  if (ratioMatch) {
    result.aspectRatio = ratioMatch[1] as AspectRatio;
  }

  // Duration range (supports "10 – 120 detik", "20-55 dtk", "15 s/d 45 sec")
  const rangeMatch = text.match(
    /(\d{1,3})\s*(?:-|–|—|s\/d|sampai|to)\s*(\d{1,3})\s*(?:detik|dtk|sec|s)\b/i
  );
  if (rangeMatch) {
    const a = Number(rangeMatch[1]);
    const b = Number(rangeMatch[2]);
    if (a > 0 && b > a) {
      result.minDuration = a;
      result.maxDuration = b;
    }
  }

  // Max hook percentage ("maximal 40%")
  const hookPctMatch = text.match(/hook[^\n%]{0,45}?\b(\d{1,2})\s*%/i);
  if (hookPctMatch) {
    const pct = Number(hookPctMatch[1]);
    if (pct >= 5 && pct <= 90) result.maxHookPercent = pct;
  }

  // Required bumper & reaction detection (generic across campaigns, including "Official Bumper")
  if (/official\s*bumper|bumper\s*ending|ending\s*wajib|outro\s*wajib/i.test(text)) {
    result.requireBumperEnding = true;
    const bumperLine = text.match(/(?:official\s*bumper|bumper\s*ending)[^\n.]*/i);
    if (bumperLine) {
      result.bumperLabel = bumperLine[0].trim().slice(0, 80);
    }
  }
  if (/reaksi\s*(?:dan|&)\s*testimoni|wajib[^\n]*reaksi|footage\s+reaksi|testimoni\s+penonton|review\s+wajib/i.test(text)) {
    result.requireReactionFootage = true;
  }
  if (/bloopers|trailer|lagu|bts|b-roll|broll/i.test(text)) {
    result.requireMixingAsset = true;
  }

  // Synthesize explicit materialSlots checklist from ANY pasted brief
  const slots: RequiredAssetSlot[] = [];
  if (result.requireReactionFootage) {
    slots.push({ category: 'reaksi', label: 'Reaksi / Testimoni', required: true });
  }
  if (result.requireBumperEnding) {
    slots.push({
      category: 'bumper',
      label: 'Official Bumper Wajib',
      required: true,
    });
  }
  if (/trailer|teaser|materi\s*lengkap|cuplikan\s*utama|demo\s*produk|gameplay/i.test(text)) {
    slots.push({
      category: 'trailer',
      label: 'Materi Utama / Teaser',
      required: !result.requireReactionFootage,
    });
  } else if (result.requireMixingAsset && !slots.some((s) => s.category === 'trailer')) {
    slots.push({
      category: 'trailer',
      label: 'Klip Utama / Pendukung',
      required: false,
    });
  }
  if (/bloopers|bts|behind\s*the\s*scenes|b-?roll/i.test(text)) {
    slots.push({ category: 'bloopers', label: 'Bloopers / B-Roll', required: false });
  }
  if (/lagu|musik|ost|bgm|sound/i.test(text)) {
    slots.push({ category: 'music', label: 'Musik / Lagu Resmi', required: false });
  }
  if (/hook\s*podcast|hook\s*di\s*luar|intro/i.test(text)) {
    slots.push({ category: 'hook', label: 'Hook / Intro Luar', required: false });
  }
  if (slots.length > 0) {
    result.materialSlots = slots;
  }

  // Infer campaign mode when clearly detectable
  if (/gameplay|gaming|clutch|live\s*stream/i.test(text)) {
    result.mode = 'gaming';
  } else if (/affiliate|keranjang|checkout|shopee|tiktok\s*shop/i.test(text)) {
    result.mode = 'affiliate';
  } else if (/bioskop|trailer|teaser|pemeran|film|official\s*bumper|bumper\s*ending/i.test(text)) {
    result.mode = 'film';
  } else if (/podcast|narasumber|wawancara/i.test(text)) {
    result.mode = 'podcast';
  } else if (result.requireReactionFootage) {
    result.mode = 'reaksi';
  }

  // Allowed platforms
  const platforms: string[] = [];
  if (/tiktok/i.test(text)) platforms.push('TikTok');
  if (/instagram|reels/i.test(text)) platforms.push('Instagram');
  if (/youtube|shorts/i.test(text)) platforms.push('YouTube Shorts');
  if (platforms.length > 0) result.allowedPlatforms = platforms;

  // Promo message extraction (quoted message under "Pesan wajib" / "Promotional Message")
  const promoQuoted = text.match(/Pesan\s+wajib[^\n:]*:\s*[“"]([^”"]+)[”"]/i);
  if (promoQuoted) {
    result.requiredPromoMessage = promoQuoted[1].trim();
  }

  // Mandatory hook keywords extraction ("Headline [wajib] menyebut Bossman atau My Stupid Boss 3 [sejak/di/pada] awal video.")
  const hookKwMatch = text.match(
    /Headline\s+(?:wajib\s+)?menyebut\s+([^\n.]+?)(?:\s+(?:sejak|di|pada)\s+awal|\s*[.\n]|$)/i
  );
  if (hookKwMatch) {
    const kws = hookKwMatch[1]
      .split(/\s+(?:atau|or|\/)\s+|,/i)
      .map((s) => s.trim().replace(/^[“"]+|[”"]+$/g, ''))
      .filter((s) => s.length >= 2);
    if (kws.length > 0) {
      result.requiredHookKeywords = Array.from(new Set(kws));
    }
  }

  // Ending order extraction
  const endingOrderMatch = text.match(/Urutan\s+akhir[^\n:]*:\s*([^\n]+)/i);
  if (endingOrderMatch) {
    result.endingOrder = endingOrderMatch[1].trim();
  }

  // CTA extraction (quoted phrase preferred)
  const ctaQuoted = text.match(/CTA[^\n:]*:\s*[“"]([^”"]+)[”"]/i);
  if (ctaQuoted) {
    result.requiredCta = ctaQuoted[1].trim();
  } else {
    const ctaPlain = text.match(/(?:cta|ajakan)\s*[:\-]\s*([^\n.]+)/i);
    if (ctaPlain) result.requiredCta = ctaPlain[1].trim();
  }

  // Optional screen label extraction
  const labelMatch = text.match(/tampilkan\s+teks\s*[“"]([^”"]+)[”"]/i);
  if (labelMatch) {
    result.optionalScreenLabel = labelMatch[1].trim();
  }

  // Generic banned words extraction (handles BOTH single-line "Dilarang ..." and bullet lists below "DILARANG:")
  const bannedFound: string[] = [];
  const prohibitedRules: string[] = [];
  const scanBannedLine = (rawLine: string) => {
    const lower = rawLine.toLowerCase();
    for (const m of lower.matchAll(
      /(?:tag|mention|akun|hashtag)(?:,\s*(?:mention|ajakan\s+kolaborasi|atau|hashtag))*\s+(?:akun\s+)?@?([a-z0-9_]{3,})/gi
    )) {
      const token = m[1].toLowerCase();
      if (
        !['akun', 'atau', 'dan', 'baik', 'yang', 'dari', 'pemeran', 'official', 'brand', 'mention', 'kolaborasi', 'hashtag', 'tag', 'wajib'].includes(token)
      ) {
        bannedFound.push(token, `@${token}`, `#${token}`);
      }
    }
    if (lower.includes('remake')) bannedFound.push('remake');
    if (lower.includes('hoaks') || lower.includes('hoax')) bannedFound.push('hoaks');
    if (lower.includes('sara')) bannedFound.push('sara');
    if (lower.includes('politik')) bannedFound.push('politik');
    if (lower.includes('bot')) bannedFound.push('bot');
    if (lower.includes('judi') || lower.includes('slot')) bannedFound.push('judi', 'slot');
  };

  const dilarangLines = text.match(/dilarang[^\n]*[:!]?[^\n]*/gi) ?? [];
  for (const line of dilarangLines) scanBannedLine(line);

  const dilarangBlock = text.match(/(?:^|\n)\s*DILARANG\s*:?\s*\n((?:\s*[-•*]\s+[^\n]+\n?)+)/i);
  if (dilarangBlock) {
    for (const rawBullet of dilarangBlock[1].split('\n')) {
      const cleaned = rawBullet.replace(/^\s*[-•*]\s+/, '').trim();
      if (!cleaned) continue;
      prohibitedRules.push(cleaned);
      scanBannedLine(cleaned);
    }
  }
  if (bannedFound.length > 0) {
    result.bannedWords = Array.from(new Set(bannedFound));
  }
  if (prohibitedRules.length > 0) {
    result.prohibitedRules = prohibitedRules.slice(0, 15);
  }

  // Extract KONSEP 1/2/3 editorial concepts & headlines from Master Creative Briefs
  const conceptMatches = Array.from(
    text.matchAll(
      /KONSEP\s+\d+\s*[—\-:]\s*([^\n]+)\n[\s\S]*?(?:Tema\s*:\s*([^\n]+)\n)?[\s\S]*?Headline\s*:\s*\n?\s*[“"]([^”"]+)[”"]/gi
    )
  );
  const extractedHeadlines: string[] = [];
  if (conceptMatches.length > 0) {
    result.editorialConcepts = conceptMatches.slice(0, 5).map((m) => {
      const headline = m[3].trim();
      extractedHeadlines.push(headline);
      return {
        title: m[1].trim(),
        theme: (m[2] ?? '').trim(),
        headline,
        flow: '',
      };
    });
  }

  // Extract recommended hooks section if present, else fall back to KONSEP headlines
  const hooksBlock = text.match(/Rekomendasi Hook[^\n]*\n([\s\S]*?)(?:\n\n|\nPemeran|\nMateri|$)/i);
  if (hooksBlock) {
    const hooks = hooksBlock[1]
      .split('\n')
      .map((l) => l.replace(/^[-•*]\s*/, '').trim())
      .filter((l) => l.length >= 12);
    if (hooks.length > 0) result.recommendedHooks = hooks;
  }
  if ((!result.recommendedHooks || result.recommendedHooks.length === 0) && extractedHeadlines.length > 0) {
    result.recommendedHooks = extractedHeadlines;
  }

  // Infer short title from first meaningful heading line (skipping generic "MASTER CREATIVE BRIEF")
  const lines = text
    .split('\n')
    .map((l) => l.replace(/^#+\s*/, '').trim())
    .filter((l) => l.length >= 5 && l.length <= 75);
  const titleLine = lines.find(
    (l) => !/^(master\s+creative\s+brief|wajib|dilarang|durasi)/i.test(l)
  );
  if (titleLine) {
    result.title = titleLine.replace(/[:\-]+$/, '').trim();
  }

  return result;
}

export interface MaterialSlotStatus extends RequiredAssetSlot {
  count: number;
  ready: boolean;
  matchedAssets: MediaAsset[];
}

export interface MaterialReadinessResult {
  slots: MaterialSlotStatus[];
  missingRequired: MaterialSlotStatus[];
  missingOptional: MaterialSlotStatus[];
  missingMixing: boolean;
  hasAnyVideo: boolean;
  canAutoEdit: boolean;
  readyRequiredCount: number;
  totalRequiredCount: number;
  warningMessage: string | null;
}

export function analyzeMaterialReadiness(
  brief: CampaignBrief,
  assets: MediaAsset[]
): MaterialReadinessResult {
  const effectiveSlots: RequiredAssetSlot[] = [...brief.materialSlots];

  // Ensure boolean brief flags always appear in checklist even for older saved briefs
  if (brief.requireReactionFootage && !effectiveSlots.some((s) => s.category === 'reaksi')) {
    effectiveSlots.unshift({ category: 'reaksi', label: 'Reaksi & Testimoni', required: true });
  } else if (brief.requireReactionFootage) {
    const idx = effectiveSlots.findIndex((s) => s.category === 'reaksi');
    if (idx >= 0) effectiveSlots[idx] = { ...effectiveSlots[idx], required: true };
  }

  if (brief.requireBumperEnding && !effectiveSlots.some((s) => s.category === 'bumper')) {
    effectiveSlots.push({
      category: 'bumper',
      label: brief.bumperLabel || 'Bumper Ending Wajib',
      required: true,
    });
  } else if (brief.requireBumperEnding) {
    const idx = effectiveSlots.findIndex((s) => s.category === 'bumper');
    if (idx >= 0) effectiveSlots[idx] = { ...effectiveSlots[idx], required: true };
  }

  const videoAssets = assets.filter((a) => a.kind === 'video');
  const hasAnyVideo = videoAssets.length > 0;

  // If brief has NO slots at all (Mode Bebas), just require at least 1 video
  if (effectiveSlots.length === 0) {
    return {
      slots: [
        {
          category: 'trailer',
          label: 'Video utama (bebas)',
          required: true,
          count: videoAssets.length,
          ready: hasAnyVideo,
          matchedAssets: videoAssets,
        },
      ],
      missingRequired: hasAnyVideo
        ? []
        : [
            {
              category: 'trailer',
              label: 'Video utama (bebas)',
              required: true,
              count: 0,
              ready: false,
              matchedAssets: [],
            },
          ],
      missingOptional: [],
      missingMixing: false,
      hasAnyVideo,
      canAutoEdit: hasAnyVideo,
      readyRequiredCount: hasAnyVideo ? 1 : 0,
      totalRequiredCount: 1,
      warningMessage: hasAnyVideo ? null : 'Upload minimal 1 video untuk mulai edit otomatis.',
    };
  }

  const slots: MaterialSlotStatus[] = effectiveSlots.map((slot) => {
    const durMatch = slot.label.match(/(\d{1,3})\s*(?:detik|dtk|s)\b/i);
    const expectedDur = durMatch ? Number(durMatch[1]) : null;
    const isNumberedClipSlot = /\b(?:klip|clip|video|scene|bagian|part)\s*(\d+)\b/i.exec(slot.label);
    const clipNum = isNumberedClipSlot ? isNumberedClipSlot[1] : null;
    const isSpecificClipSlot =
      slot.category !== 'bumper' &&
      slot.category !== 'music' &&
      (expectedDur !== null || clipNum !== null);

    const matchedAssets = assets.filter((a) => {
      if (slot.category === 'music') return a.kind === 'audio' || a.category === 'music';
      if (a.kind !== 'video') return false;

      if (isSpecificClipSlot) {
        if (a.category === 'bumper') return false;
        const durOk =
          expectedDur !== null && Math.abs(a.duration - expectedDur) <= 3.5;
        const numPattern =
          clipNum !== null
            ? new RegExp(`(?:^|[^0-9])0*${clipNum}(?:[^0-9]|$)`)
            : null;
        const prefixPattern =
          clipNum !== null
            ? new RegExp(`^\\s*0*${clipNum}\\s*[._\\-\\s]`)
            : null;
        const nameMatch =
          numPattern !== null &&
          prefixPattern !== null &&
          (prefixPattern.test(a.name) ||
            (numPattern.test(a.name) && /klip|clip|vid|video|scene|part|bagian/i.test(a.name)));
        return durOk || nameMatch;
      }

      return a.category === slot.category;
    });
    return {
      ...slot,
      count: matchedAssets.length,
      ready: matchedAssets.length > 0,
      matchedAssets,
    };
  });

  const missingRequired = slots.filter((s) => s.required && !s.ready);
  const missingOptional = slots.filter((s) => !s.required && !s.ready);
  const hasMixing = assets.some(
    (a) =>
      a.category === 'trailer' ||
      a.category === 'bloopers' ||
      a.category === 'music' ||
      a.kind === 'audio'
  );
  const missingMixing = brief.requireMixingAsset && !hasMixing;

  const readyRequiredCount = slots.filter((s) => s.required && s.ready).length;
  const totalRequiredCount = slots.filter((s) => s.required).length;
  const canAutoEdit = hasAnyVideo && missingRequired.length === 0 && !missingMixing;

  let warningMessage: string | null = null;
  if (!canAutoEdit) {
    const labels = missingRequired.map((m) => m.label);
    if (missingMixing) labels.push('Materi mix (Trailer / B-Roll / Lagu)');
    if (!hasAnyVideo && labels.length === 0) labels.push('Video utama');
    warningMessage = `Bahan belum lengkap: ${labels.join(', ')}. Lengkapi dulu sebelum Edit Otomatis.`;
  }

  return {
    slots,
    missingRequired,
    missingOptional,
    missingMixing,
    hasAnyVideo,
    canAutoEdit,
    readyRequiredCount,
    totalRequiredCount,
    warningMessage,
  };
}

export interface AutoBuildOutput {
  clips: TimelineClip[];
  bgmAssetId: string | null;
  aspectRatio: AspectRatio;
  captionStyle: CampaignBrief['defaultCaptionStyle'];
  hookFont: OverlayFontId;
  hookStyle: HookStyle;
  subtitleFont: OverlayFontId;
  subtitleSize: SubtitleSize;
  subtitleUppercase: boolean;
  subtitlePositionY: number;
  persistentLabel: string;
  showPersistentLabel: boolean;
  promoBannerText: string;
  ctaBannerText: string;
  showCtaEndCard: boolean;
  ctaEndDurationSec: number;
  hashtags: string[];
  caption: string;
  hookText: string;
  showHookBanner: boolean;
  suppressOverlaysOnBumper: boolean;
  suppressSubtitlesForBaked: boolean;
  trimmedForMaxDuration: boolean;
}

export function autoBuildSequenceFromBrief(
  brief: CampaignBrief,
  assets: MediaAsset[],
  existingProject?: Pick<SequenceProject, 'hookText' | 'caption' | 'hashtags'>
): AutoBuildOutput {
  const allVideos = assets.filter((a) => a.kind === 'video');
  // Filter out clips flagged off-brief by AI Vision ONLY when matching non-bumper footage exists
  const hasMatchingBody = allVideos.some(
    (v) => v.category !== 'bumper' && v.matchesBrief !== false
  );
  const videos = hasMatchingBody
    ? allVideos.filter((v) => v.category === 'bumper' || v.matchesBrief !== false)
    : allVideos;

  const musicAsset =
    assets.find((a) => a.kind === 'audio') ??
    assets.find((a) => a.category === 'music') ??
    null;

  // Deterministic brief-compliant ordering:
  // 1) Bumper strictly LAST, 2) AI Vision orderRank when scanned, 3) Category order
  const orderWeight: Record<AssetCategory, number> = {
    hook: 1,
    reaksi: 2,
    trailer: 3,
    bloopers: 4,
    other: 5,
    music: 6,
    bumper: 99,
  };

  const sorted = [...videos].sort((a, b) => {
    const aBumper = a.category === 'bumper';
    const bBumper = b.category === 'bumper';
    if (aBumper && !bBumper) return 1;
    if (!aBumper && bBumper) return -1;
    const rankA = typeof a.aiOrderRank === 'number' ? a.aiOrderRank : orderWeight[a.category] * 10;
    const rankB = typeof b.aiOrderRank === 'number' ? b.aiOrderRank : orderWeight[b.category] * 10;
    if (rankA !== rankB) return rankA - rankB;
    return orderWeight[a.category] - orderWeight[b.category];
  });

  const toClip = (a: MediaAsset, maxLen?: number): TimelineClip => {
    const safeDur = Math.max(0.5, a.duration);
    const endTime = maxLen ? Number(Math.min(safeDur, Math.max(1, maxLen)).toFixed(1)) : Number(safeDur.toFixed(1));
    const isBumper = a.category === 'bumper';
    const ratio = a.width && a.height ? a.width / a.height : 0;
    const targetRatio =
      brief.aspectRatio === '9:16' ? 9 / 16 : brief.aspectRatio === '4:5' ? 4 / 5 : brief.aspectRatio === '1:1' ? 1 : 16 / 9;
    const fitMode = isBumper
      ? ratio > 0 && Math.abs(ratio - targetRatio) <= 0.06
        ? 'fill'
        : 'fit-blur'
      : a.width && a.height && a.width > a.height
        ? 'fit-blur'
        : 'fill';
    return {
      id: `tclip-auto-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      assetId: a.id,
      title: a.name.replace(/\.[^/.]+$/, '').slice(0, 42),
      category: a.category,
      startTime: 0,
      endTime,
      fitMode,
      focusX: 0.5,
      focusY: isBumper ? 0.5 : 0.4,
      zoom: 1,
      speed: 1,
      volume: 1,
      hasBakedSubtitles: !isBumper && Boolean(a.hasBakedSubtitles),
    };
  };

  let clips = sorted.map((a) => toClip(a));

  // Cap hook duration ratio strictly if brief defines maxHookPercent (e.g. <= 40%)
  if (brief.maxHookPercent > 0) {
    const nonHookDur = clips
      .filter((c) => c.category !== 'hook')
      .reduce((acc, c) => acc + Math.max(0.1, c.endTime - c.startTime), 0);
    if (nonHookDur > 0) {
      const targetRatio = Math.min(0.85, Math.max(0.05, brief.maxHookPercent / 100 - 0.03));
      const maxTotalHook = (targetRatio * nonHookDur) / (1 - targetRatio);
      const hookClips = clips.filter((c) => c.category === 'hook');
      const totalHookDur = hookClips.reduce((acc, c) => acc + Math.max(0.1, c.endTime - c.startTime), 0);
      if (totalHookDur > maxTotalHook && hookClips.length > 0) {
        const scale = maxTotalHook / totalHookDur;
        clips = clips.map((c) =>
          c.category === 'hook'
            ? {
                ...c,
                endTime: Number(
                  Math.max(0.5, Math.min(c.endTime - c.startTime, (c.endTime - c.startTime) * scale)).toFixed(2)
                ),
              }
            : c
        );
      }
    }
  }

  // Trim excess non-bumper duration cleanly so total stays within brief.maxDuration
  let trimmedForMaxDuration = false;
  const totalDur = getSequenceDuration(clips);
  if (brief.maxDuration > 0 && totalDur > brief.maxDuration) {
    trimmedForMaxDuration = true;
    const bumperDur = clips
      .filter((c) => c.category === 'bumper')
      .reduce((acc, c) => acc + Math.max(0.1, c.endTime - c.startTime), 0);
    const availableForBody = Math.max(0.5, brief.maxDuration - bumperDur - 0.3);
    const bodyClips = clips.filter((c) => c.category !== 'bumper');
    const bodyDur = Math.max(0.1, bodyClips.reduce((acc, c) => acc + (c.endTime - c.startTime), 0));
    if (bodyClips.length > 0) {
      const bodyScale = Math.min(1, availableForBody / bodyDur);
      clips = clips.map((c) => {
        if (c.category === 'bumper') return c;
        const newLen = Math.max(0.5, (c.endTime - c.startTime) * bodyScale);
        return { ...c, endTime: Number(Math.min(c.endTime, c.startTime + newLen).toFixed(2)) };
      });
    }
  }

  // Ensure bumper stays strictly at the end even after any trimming
  clips.sort((a, b) => {
    if (a.category === 'bumper' && b.category !== 'bumper') return 1;
    if (a.category !== 'bumper' && b.category === 'bumper') return -1;
    return 0;
  });

  const rawHook =
    existingProject?.hookText?.trim() ||
    brief.recommendedHooks[0] ||
    brief.editorialConcepts?.[0]?.headline ||
    '';
  const chosenHook = scrubBannedWords(rawHook, brief.bannedWords || []).clean;
  const mergedTags = Array.from(
    new Set([...(existingProject?.hashtags ?? []), ...brief.requiredHashtags])
  );
  const enforcedCaption = enforceBriefCaption(
    existingProject?.caption?.trim() || brief.requiredCta || '',
    brief
  );
  const stylePreset = getDefaultFontsForMode(brief.mode);
  const promoText = (brief.requiredPromoMessage ?? '').trim();

  return {
    clips,
    bgmAssetId: musicAsset ? musicAsset.id : null,
    aspectRatio: brief.aspectRatio,
    captionStyle: stylePreset.captionStyle,
    hookFont: stylePreset.hookFont,
    hookStyle: stylePreset.hookStyle,
    subtitleFont: stylePreset.subtitleFont,
    subtitleSize: stylePreset.subtitleSize,
    subtitleUppercase: stylePreset.subtitleUppercase,
    subtitlePositionY: stylePreset.subtitlePositionY,
    persistentLabel: brief.optionalScreenLabel,
    showPersistentLabel: Boolean(brief.optionalScreenLabel),
    promoBannerText: promoText,
    ctaBannerText: brief.requiredCta,
    showCtaEndCard: Boolean(brief.requiredCta.trim()) || Boolean(promoText),
    ctaEndDurationSec: promoText ? 5 : 3.5,
    hashtags: mergedTags,
    caption: enforcedCaption,
    hookText: chosenHook,
    showHookBanner: Boolean(chosenHook),
    suppressOverlaysOnBumper: true,
    suppressSubtitlesForBaked: (() => {
      const bodyVideos = videos.filter((v) => v.category !== 'bumper');
      return bodyVideos.length > 0 && bodyVideos.every((v) => Boolean(v.hasBakedSubtitles));
    })(),
    trimmedForMaxDuration,
  };
}

/**
 * Guarantees the selected opening hook includes at least one mandatory keyword
 * from brief.requiredHookKeywords (e.g. "Bossman" / "My Stupid Boss 3").
 */
export function ensureHookContainsBriefKeyword(
  chosenHook: string,
  candidates: string[],
  brief: CampaignBrief
): string {
  const keywords = (brief.requiredHookKeywords || [])
    .map((k) => k.trim())
    .filter((k) => k.length >= 2);
  const trimmed = (chosenHook || '').trim();
  if (keywords.length === 0) return trimmed;

  const hasKeyword = (txt: string) => {
    const lower = txt.toLowerCase();
    return keywords.some((kw) => lower.includes(kw.toLowerCase()));
  };

  if (trimmed && hasKeyword(trimmed)) return trimmed;

  // Prefer any candidate option or brief recommended hook that already obeys the rule
  const pool = [...candidates, ...(brief.recommendedHooks || [])];
  for (const opt of pool) {
    const clean = (opt || '').trim();
    if (clean.length >= 4 && hasKeyword(clean)) return clean;
  }

  // Otherwise enrich cleanly using the first mandatory keyword
  const kw = keywords[0];
  if (!trimmed) return `POV: Hadapi ${kw}!`;
  const isAllCaps = trimmed === trimmed.toUpperCase() && /[A-Z]/.test(trimmed);
  const replaced = trimmed.replace(
    /\b((?:atasan|bos)\s+seperti)\s+ini\b/i,
    (_, prefix: string) => `${prefix} ${isAllCaps ? kw.toUpperCase() : kw}`
  );
  if (hasKeyword(replaced)) return replaced;
  return `${isAllCaps ? kw.toUpperCase() : kw}: ${trimmed}`;
}

export interface CpmCalcResult {
  eligibleViews: number;
  rawEarnings: number;
  cappedEarnings: number;
  reachedFloor: boolean;
  hitCap: boolean;
}

export function calculateCpmEarnings(
  views: number,
  cpmRate: number,
  minViewsFloor: number,
  maxCapPerClip: number
): CpmCalcResult {
  const safeViews = Math.max(0, views);
  const safeRate = Math.max(0, cpmRate);
  const safeFloor = Math.max(0, minViewsFloor);
  const safeCap = Math.max(0, maxCapPerClip);

  if (safeViews < safeFloor) {
    return {
      eligibleViews: 0,
      rawEarnings: 0,
      cappedEarnings: 0,
      reachedFloor: false,
      hitCap: false,
    };
  }

  const rawEarnings = (safeViews / 1000) * safeRate;
  const hitCap = safeCap > 0 && rawEarnings > safeCap;
  const cappedEarnings = hitCap ? safeCap : rawEarnings;

  return {
    eligibleViews: safeViews,
    rawEarnings,
    cappedEarnings,
    reachedFloor: true,
    hitCap,
  };
}

export function applyAutoPunchZoom(
  clips: TimelineClip[],
  zoomFactor = 1.1
): TimelineClip[] {
  const safeZoom = Math.max(1, Math.min(1.5, Number(zoomFactor.toFixed(2))));
  let bodyIdx = 0;
  return clips.map((clip) => {
    if (clip.category === 'bumper') {
      return { ...clip, zoom: 1 };
    }
    const nextZoom = bodyIdx % 2 === 1 ? safeZoom : 1;
    bodyIdx++;
    return { ...clip, zoom: nextZoom };
  });
}

export function shouldWarnHeavyFile(meta: {
  sizeBytes: number;
  width?: number;
  height?: number;
}): string | null {
  const is4k = (meta.width ?? 0) > 1920 || (meta.height ?? 0) > 1920;
  const sizeMb = meta.sizeBytes / (1024 * 1024);
  if (is4k && sizeMb > 120) {
    return `File berat (${meta.width}×${meta.height}, ${Math.round(sizeMb)} MB) — gunakan 1080p agar edit & ekspor lebih lancar.`;
  }
  if (is4k) {
    return `Resolusi di atas 1080p (${meta.width}×${meta.height}) — preview bisa lebih berat di perangkat spek ringan.`;
  }
  if (sizeMb > 120) {
    return `Ukuran file besar (${Math.round(sizeMb)} MB) — disarankan potong durasi atau kompres ke <100 MB untuk ekspor cepat.`;
  }
  return null;
}

export function getCanvasDimensions(
  ratio: AspectRatio,
  resolution = 720
): { width: number; height: number } {
  const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);
  // Short-side HD preset: 720 -> 720x1280 (9:16), 1080 -> 1080x1920 (9:16)
  const shortSide = resolution === 1080 ? 1080 : resolution === 720 ? 720 : Math.max(360, resolution);
  switch (ratio) {
    case '9:16':
      return { width: even(shortSide), height: even((shortSide * 16) / 9) };
    case '4:5':
      return { width: even(shortSide), height: even((shortSide * 5) / 4) };
    case '1:1':
      return { width: even(shortSide), height: even(shortSide) };
    case '16:9':
      return { width: even((shortSide * 16) / 9), height: even(shortSide) };
  }
}

export function formatCurrencyIdr(amount: number): string {
  return `Rp${Math.round(amount).toLocaleString('id-ID')}`;
}

export function formatCurrencyUsd(amount: number): string {
  return `$${amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/**
 * Interpolates a clip's focusX, focusY, and zoom smoothly across [0..1] progress
 * inside the clip using smoothstep easing (1:1 shared by PreviewStage & VideoExporter).
 */
export function resolveClipFocusAndZoomAtProgress(
  clip: TimelineClip,
  progress: number
): { focusX: number; focusY: number; zoom: number } {
  const t = Math.max(0, Math.min(1, Number.isFinite(progress) ? progress : 0));
  const eased = t * t * (3 - 2 * t);
  const startX = Math.max(0, Math.min(1, clip.focusX));
  const startY = Math.max(0, Math.min(1, clip.focusY));
  const endX =
    typeof clip.focusEndX === 'number' ? Math.max(0, Math.min(1, clip.focusEndX)) : startX;
  const endY =
    typeof clip.focusEndY === 'number' ? Math.max(0, Math.min(1, clip.focusEndY)) : startY;
  const deltaZoom =
    typeof clip.kenBurnsZoom === 'number' ? Math.max(-0.15, Math.min(0.4, clip.kenBurnsZoom)) : 0;

  return {
    focusX: startX + (endX - startX) * eased,
    focusY: startY + (endY - startY) * eased,
    zoom: Math.max(1, clip.zoom + deltaZoom * eased),
  };
}

export interface PreExportQcItem {
  id: string;
  status: 'ok' | 'warn' | 'error';
  label: string;
  detail: string;
}

/**
 * Automated pre-export Quality Control checks verifying bumper safety,
 * hook brief compliance, subtitle coverage, TikTok/Reels safe zone,
 * and pre-bumper promo/CTA placement.
 */
export function runPreExportQualityChecks(
  project: SequenceProject,
  brief: CampaignBrief
): PreExportQcItem[] {
  const items: PreExportQcItem[] = [];
  const totalDur = getSequenceDuration(project.clips);
  const bumperIdx = project.clips.findIndex((c) => c.category === 'bumper');
  const hasTrailingBumper = bumperIdx === project.clips.length - 1 && bumperIdx >= 0;

  if (brief.requireBumperEnding) {
    if (!hasTrailingBumper) {
      items.push({
        id: 'qc-bumper-order',
        status: 'error',
        label: 'Official Bumper belum di akhir',
        detail: 'Brief mewajibkan Official Bumper utuh di bagian paling akhir video.',
      });
    } else {
      const bClip = project.clips[bumperIdx];
      items.push({
        id: 'qc-bumper-fit',
        status: 'ok',
        label: 'Official Bumper utuh di akhir',
        detail:
          bClip.fitMode === 'fit-blur'
            ? 'Mode Fit-Blur aktif agar logo & tanggal tayang tidak terpotong.'
            : 'Rasio 9:16 pas dan diputar penuh tanpa zoom/filter.',
      });
    }
  }

  if (totalDur < brief.minDuration || totalDur > brief.maxDuration + 0.5) {
    items.push({
      id: 'qc-duration',
      status: 'warn',
      label: `Durasi ${totalDur.toFixed(1)} dtk di luar brief`,
      detail: `Rentang wajib brief adalah ${brief.minDuration}–${brief.maxDuration} detik.`,
    });
  } else {
    items.push({
      id: 'qc-duration',
      status: 'ok',
      label: `Durasi pas (${totalDur.toFixed(1)} dtk)`,
      detail: `Sesuai target ${brief.minDuration}–${brief.maxDuration} detik.`,
    });
  }

  const bodyClips = project.clips.filter((c) => c.category !== 'bumper');
  const unbakedBody = bodyClips.filter((c) => !c.hasBakedSubtitles);
  if (unbakedBody.length > 0 && project.subtitles.length === 0) {
    items.push({
      id: 'qc-subtitles',
      status: 'warn',
      label: 'Subtitle otomatis belum terisi',
      detail: `${unbakedBody.length} klip dialog belum memiliki subtitle.`,
    });
  } else if (project.suppressSubtitlesForBaked && project.subtitles.length > 0) {
    items.push({
      id: 'qc-subtitles',
      status: 'warn',
      label: 'Subtitle disembunyikan global',
      detail: 'Matikan "Sembunyikan subtitle bawaan" bila hanya sebagian klip yang bersubtitle.',
    });
  } else {
    items.push({
      id: 'qc-subtitles',
      status: 'ok',
      label: `${project.subtitles.length} baris subtitle aktif`,
      detail: 'Subtitle otomatis hanya disembunyikan pada bumper & klip yang sudah bersubtitle bawaan.',
    });
  }

  if (project.aspectRatio === '9:16' && project.subtitlePositionY > 0.8) {
    items.push({
      id: 'qc-safe-zone',
      status: 'warn',
      label: 'Subtitle terlalu dekat bawah',
      detail: 'Posisi Y > 80% berisiko tertutup tombol TikTok/Reels (disarankan 68%–76%).',
    });
  }

  if (project.showHookBanner && project.hookText.trim()) {
    const kws = brief.requiredHookKeywords ?? [];
    if (kws.length > 0) {
      const lower = project.hookText.toLowerCase();
      const matched = kws.some((k) => lower.includes(k.toLowerCase()));
      items.push({
        id: 'qc-hook',
        status: matched ? 'ok' : 'warn',
        label: matched ? 'Headline hook sesuai brief' : 'Headline hook kurang kata kunci wajib',
        detail: matched
          ? `Hook aktif: "${project.hookText.slice(0, 48)}".`
          : `Wajib memuat salah satu kata kunci: ${kws.join(', ')}.`,
      });
    } else {
      items.push({
        id: 'qc-hook',
        status: 'ok',
        label: 'Headline hook aktif',
        detail: `Tampil ${project.hookDurationSec || 4} dtk pertama.`,
      });
    }
  } else {
    items.push({
      id: 'qc-hook',
      status: 'warn',
      label: 'Hook pembuka kosong',
      detail: 'Tambahkan headline 3 detik pertama agar penonton berhenti scrolling.',
    });
  }

  if ((brief.requiredPromoMessage?.trim() || brief.requiredCta?.trim()) && !project.showCtaEndCard) {
    items.push({
      id: 'qc-cta',
      status: 'warn',
      label: 'Kartu Promo / CTA belum aktif',
      detail: 'Aktifkan agar pesan promosi & CTA muncul tepat sebelum Official Bumper.',
    });
  } else if (brief.requiredPromoMessage?.trim() || brief.requiredCta?.trim()) {
    const win = resolvePreBumperCtaWindow(
      project.clips,
      totalDur,
      project.ctaEndDurationSec || (project.promoBannerText?.trim() ? 5 : 3.5)
    );
    items.push({
      id: 'qc-cta',
      status: 'ok',
      label: 'Promo & CTA siap sebelum ending',
      detail: `Ditampilkan pada ${win.start.toFixed(1)}–${win.end.toFixed(1)} dtk${win.hasTrailingBumper ? ' sebelum Official Bumper' : ''}.`,
    });
  }

  return items;
}


