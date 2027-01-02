import type {
  MediaAsset,
  SequenceProject,
  SubtitleSegment,
  TimelineClip,
} from '../../types/clip';
import {
  buildSequenceSlots,
  getSequenceDuration,
  resolvePreBumperCtaWindow,
} from '../../utils/briefEngine';
import { resolveSafeFitMode } from '../../utils/cueSheetEngine';
import { enforceBriefCaption, scrubBannedWords } from '../../utils/overlayStyles';
import { resolveClimaxSfx, resolveCtaSfx, resolveSmartCueSfx } from '../../utils/sfxEngine';
import { snapEndToSafeBoundary } from './boundarySnap';
import type {
  AssetAnalysisResult,
  CreativeDirectionSpec,
  EDLItem,
  EDLOverlayCue,
  EDLSfxCue,
  MasterEDL,
  ProductionBriefSpec,
  StoryPlan,
} from '../types';

function round2(n: number): number {
  return Number(n.toFixed(2));
}

export function recalcEDLSequenceTimes(items: EDLItem[]): {
  items: EDLItem[];
  totalDurationSec: number;
  bodyDurationSec: number;
} {
  let cursor = 0;
  let bodyDuration = 0;
  const updated = items.map((item, idx) => {
    const speed = Math.max(0.5, Math.min(2.5, item.speed || 1));
    const srcDur = Math.max(0.3, item.sourceEnd - item.sourceStart);
    const effDur = srcDur / speed;
    const seqStart = round2(cursor);
    const seqEnd = round2(cursor + effDur);
    cursor = seqEnd;
    if (item.category !== 'bumper') bodyDuration += effDur;
    return {
      ...item,
      order: idx,
      seqStart,
      seqEnd,
    };
  });
  return {
    items: updated,
    totalDurationSec: round2(cursor),
    bodyDurationSec: round2(bodyDuration),
  };
}

function buildSfxAndOverlayCues(
  items: EDLItem[],
  direction: CreativeDirectionSpec,
  hookText: string,
  persistentLabel: string,
  promoBannerText: string,
  ctaBannerText: string,
  totalDurationSec: number
): { sfxCues: EDLSfxCue[]; overlayCues: EDLOverlayCue[] } {
  const sfxCues: EDLSfxCue[] = [];
  const overlayCues: EDLOverlayCue[] = [];

  items.forEach((item, idx) => {
    const isBumper = item.category === 'bumper';
    const isClimax = !isBumper && item.narrativeRole === 'climax' && idx > 0;
    const kind = isClimax
      ? resolveClimaxSfx(direction.audioStrategy.sfxPack)
      : resolveSmartCueSfx(direction.audioStrategy.sfxPack, item.narrativeRole, idx, isBumper);
    if (kind && direction.audioStrategy.sfxVolume > 0.01) {
      sfxCues.push({
        id: `sfx-${idx}-${item.edlItemId}`,
        seqTime: item.seqStart,
        kind,
        volume: direction.audioStrategy.sfxVolume,
        reason: isClimax ? 'Aksen klimaks/punchline' : `Transisi cut (${item.narrativeRole})`,
      });
    }
  });

  if (hookText.trim() && direction.hookTreatment.enableBanner) {
    overlayCues.push({
      id: 'ov-hook',
      type: 'hook',
      text: hookText.trim(),
      seqStart: 0,
      seqEnd: Math.min(totalDurationSec, direction.hookTreatment.durationSec),
    });
  }

  if (persistentLabel.trim()) {
    const lastBodyEnd = items
      .filter((i) => i.category !== 'bumper')
      .reduce((m, i) => Math.max(m, i.seqEnd), totalDurationSec);
    overlayCues.push({
      id: 'ov-persistent',
      type: 'persistent_label',
      text: persistentLabel.trim(),
      seqStart: 0,
      seqEnd: lastBodyEnd,
    });
  }

  const pseudoClips: TimelineClip[] = items.map((i) => ({
    id: i.edlItemId,
    assetId: i.assetId,
    title: i.assetName,
    category: i.category,
    startTime: i.sourceStart,
    endTime: i.sourceEnd,
    fitMode: i.fitMode,
    focusX: i.focusStart.x,
    focusY: i.focusStart.y,
    zoom: i.zoom,
    speed: i.speed,
    volume: i.audioGain,
  }));
  const ctaWin = resolvePreBumperCtaWindow(
    pseudoClips,
    totalDurationSec,
    direction.motionGraphics.ctaEndDurationSec
  );

  if (promoBannerText.trim() && ctaWin.end > ctaWin.start) {
    overlayCues.push({
      id: 'ov-promo',
      type: 'promo',
      text: promoBannerText.trim(),
      seqStart: round2(ctaWin.start),
      seqEnd: round2(ctaWin.end),
    });
  }

  if (ctaBannerText.trim() && ctaWin.end > ctaWin.start) {
    overlayCues.push({
      id: 'ov-cta',
      type: 'cta',
      text: ctaBannerText.trim(),
      seqStart: round2(ctaWin.start),
      seqEnd: round2(ctaWin.end),
    });
    const ctaSfx = resolveCtaSfx(direction.audioStrategy.sfxPack);
    if (ctaSfx && ctaWin.start > 0.2) {
      sfxCues.push({
        id: 'sfx-cta',
        seqTime: round2(ctaWin.start),
        kind: ctaSfx,
        volume: direction.audioStrategy.sfxVolume,
        reason: 'Munculnya kartu CTA/Promo sebelum bumper',
      });
    }
  }

  return { sfxCues, overlayCues };
}

/**
 * Engine 06 — builds the single canonical MasterEDL consumed by editing,
 * rendering, post-render QC, self-revision, and publication export.
 */
export function buildMasterEDL(input: {
  projectId: string;
  spec: ProductionBriefSpec;
  storyPlan: StoryPlan;
  direction: CreativeDirectionSpec;
  assets: MediaAsset[];
  subtitles?: SubtitleSegment[];
  bgmAssetId?: string | null;
  caption?: string;
  hashtags?: string[];
}): MasterEDL {
  const { spec, storyPlan, direction, assets } = input;
  const assetMap = new Map(assets.map((a) => [a.id, a]));
  const rawItems: EDLItem[] = [];

  const targetRatio =
    spec.constraints.aspectRatio === '9:16'
      ? 9 / 16
      : spec.constraints.aspectRatio === '4:5'
        ? 4 / 5
        : spec.constraints.aspectRatio === '1:1'
          ? 1
          : 16 / 9;
  const allowKenBurns =
    spec.detectedGenre !== 'webinar' &&
    spec.detectedGenre !== 'education' &&
    spec.detectedGenre !== 'gaming';

  storyPlan.selected.moments.forEach((moment, idx) => {
    const asset = assetMap.get(moment.assetId);
    if (!asset) return;
    const isBumper = moment.narrativeRole === 'bumper' || asset.category === 'bumper';
    const fitMode = resolveSafeFitMode(asset, isBumper, targetRatio);
    const baseZoom =
      isBumper
        ? 1
        : moment.narrativeRole === 'hook'
          ? Math.min(1.16, Math.max(1.06, direction.framingStrategy.defaultPunchZoom))
          : moment.narrativeRole === 'climax'
            ? Math.min(1.14, direction.framingStrategy.defaultPunchZoom)
            : 1;

    rawItems.push({
      edlItemId: `edl-${idx}-${asset.id.slice(-5)}`,
      order: idx,
      assetId: asset.id,
      assetName: asset.name,
      category: isBumper ? 'bumper' : asset.category === 'other' ? 'trailer' : asset.category,
      momentId: moment.momentId,
      sourceStart: isBumper ? 0 : Math.max(0, Math.min(asset.duration - 0.4, moment.sourceStart)),
      sourceEnd: isBumper
        ? Math.max(0.5, asset.duration)
        : Math.max(
            Math.min(asset.duration - 0.4, moment.sourceStart) + 0.4,
            Math.min(asset.duration, moment.sourceEnd)
          ),
      seqStart: 0,
      seqEnd: 0,
      narrativeRole: isBumper ? 'bumper' : moment.narrativeRole,
      speed: 1,
      fitMode,
      focusStart: { x: 0.5, y: 0.35 },
      zoom: Number(baseZoom.toFixed(2)),
      kenBurnsZoom:
        !isBumper &&
        allowKenBurns &&
        fitMode === 'fill' &&
        (moment.narrativeRole === 'setup' || moment.narrativeRole === 'climax')
          ? 0.04
          : 0,
      transitionIn: isBumper ? 'none' : direction.transitionStrategy,
      colorGrade: isBumper ? 'none' : direction.colorTreatment.grade,
      subtitleIds: [],
      audioGain: 1,
      hasBakedSubtitles: Boolean(asset.hasBakedSubtitles),
      rationale: moment.sceneDescription,
    });
  });

  // Enforce bumper strictly last ONLY when required by the brief
  const ordered = spec.constraints.requireBumperEnding
    ? [...rawItems].sort((a, b) => {
        if (a.category === 'bumper' && b.category !== 'bumper') return 1;
        if (a.category !== 'bumper' && b.category === 'bumper') return -1;
        return a.order - b.order;
      })
    : [...rawItems];

  const timed = recalcEDLSequenceTimes(ordered);
  const subs = (input.subtitles ?? [])
    .filter((s) => s.start < timed.bodyDurationSec - 0.1)
    .map((s) => ({
      ...s,
      end: round2(Math.min(timed.bodyDurationSec, s.end)),
    }));

  // Map subtitle references into each EDL item
  for (const item of timed.items) {
    item.subtitleIds = subs
      .filter((s) => s.end > item.seqStart + 0.05 && s.start < item.seqEnd - 0.05)
      .map((s) => s.id);
  }

  const hookClean = scrubBannedWords(
    storyPlan.selected.hookText || spec.normalizedBrief.recommendedHooks[0] || '',
    spec.constraints.bannedWords
  ).clean;
  const captionClean = enforceBriefCaption(
    input.caption || spec.constraints.requiredCta || '',
    spec.normalizedBrief
  );
  const hashtags = Array.from(
    new Set([...spec.constraints.requiredHashtags, ...(input.hashtags ?? [])].filter(Boolean))
  );
  const bgmAssetId =
    input.bgmAssetId ??
    assets.find((a) => a.kind === 'audio' || a.category === 'music')?.id ??
    null;

  const promoBannerText = spec.constraints.requiredPromoMessage;
  const ctaBannerText = spec.constraints.requiredCta;
  const persistentLabel = spec.normalizedBrief.optionalScreenLabel;
  const { sfxCues, overlayCues } = buildSfxAndOverlayCues(
    timed.items,
    direction,
    hookClean,
    persistentLabel,
    promoBannerText,
    ctaBannerText,
    timed.totalDurationSec
  );

  const edl: MasterEDL = {
    edlVersion: 1,
    edlId: `edl-${Date.now()}`,
    projectId: input.projectId,
    briefSpecSignature: spec.rawBriefSignature,
    aspectRatio: spec.constraints.aspectRatio,
    totalDurationSec: timed.totalDurationSec,
    bodyDurationSec: timed.bodyDurationSec,
    items: timed.items,
    subtitles: subs,
    bgmAssetId,
    bgmVolume: direction.audioStrategy.bgmVolume,
    bgmStartOffset: 0,
    bgmDucking: direction.audioStrategy.bgmDucking,
    sfxCues,
    overlayCues,
    direction,
    storyCandidateId: storyPlan.selectedCandidateId,
    hookText: hookClean,
    caption: captionClean,
    hashtags,
    promoBannerText,
    ctaBannerText,
    persistentLabel,
    validationErrors: [],
    validationWarnings: [],
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };

  const validated = validateEDL(edl, assets, spec);
  return {
    ...edl,
    validationErrors: validated.errors,
    validationWarnings: validated.warnings,
  };
}

export function validateEDL(
  edl: MasterEDL,
  assets: MediaAsset[],
  spec: ProductionBriefSpec
): { valid: boolean; errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  const assetMap = new Map(assets.map((a) => [a.id, a]));

  if (edl.items.length === 0) {
    errors.push('EDL kosong — tidak ada klip yang bisa dirender.');
    return { valid: false, errors, warnings };
  }

  // Check asset references & source timestamp bounds
  edl.items.forEach((item, idx) => {
    const asset = assetMap.get(item.assetId);
    if (!asset) {
      errors.push(`Item EDL #${idx + 1} merujuk asset tidak ditemukan (${item.assetName}).`);
      return;
    }
    if (item.sourceStart < -0.05 || item.sourceEnd > asset.duration + 0.15 || item.sourceEnd <= item.sourceStart) {
      errors.push(`Timestamp sumber tidak valid pada "${item.assetName}" (${item.sourceStart}–${item.sourceEnd}s dari ${asset.duration.toFixed(1)}s).`);
    }
    if (
      spec.constraints.requireBumperEnding &&
      item.category !== 'bumper' &&
      idx > 0 &&
      edl.items[idx - 1].category === 'bumper'
    ) {
      errors.push('Ada klip non-bumper setelah bumper penutup — urutan ending melanggar brief.');
    }
  });

  // Check duration constraints
  if (edl.totalDurationSec > spec.constraints.maxDurationSec + 0.4) {
    errors.push(
      `Total durasi EDL (${edl.totalDurationSec.toFixed(1)}s) melebihi batas brief (${spec.constraints.maxDurationSec}s).`
    );
  }
  if (edl.totalDurationSec < spec.constraints.minDurationSec - 0.5) {
    warnings.push(
      `Total durasi EDL (${edl.totalDurationSec.toFixed(1)}s) lebih pendek dari target minimum brief (${spec.constraints.minDurationSec}s).`
    );
  }

  // Check bumper requirement
  if (spec.constraints.requireBumperEnding && !edl.items.some((i) => i.category === 'bumper')) {
    warnings.push('Brief mewajibkan bumper ending tetapi belum ada bumper di EDL.');
  }

  // Check duplicate overlapping ranges
  for (let i = 0; i < edl.items.length; i++) {
    for (let j = i + 1; j < edl.items.length; j++) {
      const a = edl.items[i];
      const b = edl.items[j];
      if (a.category === 'bumper' || b.category === 'bumper' || a.assetId !== b.assetId) continue;
      const ov = Math.min(a.sourceEnd, b.sourceEnd) - Math.max(a.sourceStart, b.sourceStart);
      if (ov > 0.8) {
        warnings.push(`Potongan duplikat/tumpang tindih terdeteksi pada "${a.assetName}" (${ov.toFixed(1)}s).`);
      }
    }
  }

  // Check subtitle timeline bounds
  const outOfRangeSubs = edl.subtitles.filter((s) => s.end > edl.bodyDurationSec + 0.25);
  if (outOfRangeSubs.length > 0) {
    warnings.push(`${outOfRangeSubs.length} subtitle melewati batas akhir body/masuk area bumper.`);
  }

  return { valid: errors.length === 0, errors, warnings };
}

/**
 * Optimizes an EDL safely: guarantees bumper last, trims excess duration from
 * lower-priority setup cuts first, clamps subtitle bounds, and recomputes cues.
 */
export function optimizeEDL(
  edl: MasterEDL,
  assets: MediaAsset[],
  spec: ProductionBriefSpec,
  assetAnalyses?: AssetAnalysisResult[]
): MasterEDL {
  const analysisMap = new Map((assetAnalyses ?? []).map((a) => [a.assetId, a]));
  const ordered = spec.constraints.requireBumperEnding
    ? [...edl.items].sort((a, b) => {
        if (a.category === 'bumper' && b.category !== 'bumper') return 1;
        if (a.category !== 'bumper' && b.category === 'bumper') return -1;
        return a.order - b.order;
      })
    : [...edl.items];

  // Trim setup/reaction items gently before touching hook/climax, snapping to sentence/silence boundaries
  const maxD = spec.constraints.maxDurationSec;
  let timed = recalcEDLSequenceTimes(ordered);
  let excess = timed.totalDurationSec - maxD;

  if (excess > 0.1) {
    const priorityOrder = timed.items
      .map((item, idx) => ({ item, idx }))
      .filter((x) => x.item.category !== 'bumper')
      .sort((a, b) => {
        const rank = (r: string) => (r === 'setup' ? 0 : r === 'reaction' ? 1 : r === 'cta' ? 2 : r === 'climax' ? 3 : 4);
        return rank(a.item.narrativeRole) - rank(b.item.narrativeRole);
      });

    const mutable = timed.items.map((i) => ({ ...i }));
    for (const { idx } of priorityOrder) {
      if (excess <= 0.05) break;
      const it = mutable[idx];
      const floor = it.narrativeRole === 'hook' || it.narrativeRole === 'climax' ? 2.6 : 1.8;
      const curSrcDur = it.sourceEnd - it.sourceStart;
      const room = Math.max(0, curSrcDur - floor * it.speed);
      if (room > 0) {
        const takeSrc = Math.min(room, excess * it.speed);
        const rawTargetEnd = it.sourceEnd - takeSrc;
        const analysis = analysisMap.get(it.assetId);
        const snappedEnd = snapEndToSafeBoundary({
          sourceStart: it.sourceStart,
          targetEnd: rawTargetEnd,
          minEnd: it.sourceStart + floor * it.speed,
          maxEnd: it.sourceEnd,
          transcriptRows: analysis?.transcriptRows,
          silenceIntervals: analysis?.audio?.silenceIntervals,
          searchBackSec: 2.0,
          searchForwardSec: 0.75,
        });
        const actualTaken = Math.max(0, it.sourceEnd - snappedEnd);
        if (actualTaken > 0.05) {
          it.sourceEnd = round2(snappedEnd);
          excess -= actualTaken / it.speed;
        }
      }
    }
    timed = recalcEDLSequenceTimes(mutable);
  }

  const cleanSubs = edl.subtitles
    .filter((s) => s.start < timed.bodyDurationSec - 0.15)
    .map((s) => ({
      ...s,
      end: round2(Math.min(timed.bodyDurationSec, s.end)),
    }))
    .filter((s) => s.end > s.start + 0.12);

  const cues = buildSfxAndOverlayCues(
    timed.items,
    edl.direction,
    edl.hookText,
    edl.persistentLabel,
    edl.promoBannerText ?? '',
    edl.ctaBannerText,
    timed.totalDurationSec
  );

  const next: MasterEDL = {
    ...edl,
    items: timed.items,
    totalDurationSec: timed.totalDurationSec,
    bodyDurationSec: timed.bodyDurationSec,
    subtitles: cleanSubs,
    sfxCues: cues.sfxCues,
    overlayCues: cues.overlayCues,
    updatedAt: Date.now(),
  };

  const v = validateEDL(next, assets, spec);
  return { ...next, validationErrors: v.errors, validationWarnings: v.warnings };
}

export function applyCreativeDirectionToEDL(
  edl: MasterEDL,
  direction: CreativeDirectionSpec
): MasterEDL {
  const nextItems = edl.items.map((item) => {
    const isBumper = item.category === 'bumper';
    return {
      ...item,
      transitionIn: isBumper ? ('none' as const) : direction.transitionStrategy,
      colorGrade: isBumper ? ('none' as const) : direction.colorTreatment.grade,
      zoom:
        isBumper
          ? 1
          : item.narrativeRole === 'hook' || item.narrativeRole === 'climax'
            ? Number(Math.min(1.16, Math.max(1.04, direction.framingStrategy.defaultPunchZoom)).toFixed(2))
            : item.zoom,
    };
  });
  const cues = buildSfxAndOverlayCues(
    nextItems,
    direction,
    edl.hookText,
    edl.persistentLabel,
    edl.promoBannerText ?? '',
    edl.ctaBannerText,
    edl.totalDurationSec
  );
  return {
    ...edl,
    items: nextItems,
    direction,
    bgmDucking: direction.audioStrategy.bgmDucking,
    bgmVolume: direction.audioStrategy.bgmVolume,
    sfxCues: cues.sfxCues,
    overlayCues: cues.overlayCues,
    updatedAt: Date.now(),
  };
}

/**
 * Projects a canonical MasterEDL onto the existing SequenceProject schema so
 * manual timeline editing, previewing, drafts, and exporters stay 100% compatible.
 */
export function generateTimelineProject(
  edl: MasterEDL,
  baseProject: SequenceProject
): SequenceProject {
  const clips: TimelineClip[] = edl.items.map((item) => ({
    id: item.edlItemId,
    assetId: item.assetId,
    title: item.assetName,
    category: item.category,
    startTime: item.sourceStart,
    endTime: item.sourceEnd,
    fitMode: item.fitMode,
    focusX: item.focusStart.x,
    focusY: item.focusStart.y,
    focusEndX: item.focusEnd?.x,
    focusEndY: item.focusEnd?.y,
    zoom: item.zoom,
    kenBurnsZoom: item.kenBurnsZoom,
    flipX: item.flipX,
    speed: item.speed,
    volume: item.audioGain,
    cueRole: item.narrativeRole,
    cueReason: item.rationale,
    hasBakedSubtitles: item.hasBakedSubtitles,
  }));

  const bodyClips = clips.filter((c) => c.category !== 'bumper');
  const suppressBaked =
    bodyClips.length > 0 && bodyClips.every((c) => Boolean(c.hasBakedSubtitles));
  const totalDur = getSequenceDuration(clips);
  const slots = buildSequenceSlots(clips);
  void totalDur;

  return {
    ...baseProject,
    id: edl.projectId,
    title: clips[0]?.title || baseProject.title,
    aspectRatio: edl.aspectRatio,
    clips,
    bgmAssetId: edl.bgmAssetId,
    bgmVolume: edl.bgmVolume,
    bgmStartOffset: edl.bgmStartOffset,
    bgmDucking: edl.bgmDucking,
    subtitles: edl.subtitles,
    viralStylePreset: edl.direction.styleId,
    colorGrade: edl.direction.colorTreatment.grade,
    brightness: edl.direction.colorTreatment.brightness,
    contrast: edl.direction.colorTreatment.contrast,
    saturation: edl.direction.colorTreatment.saturation,
    vignetteIntensity: edl.direction.colorTreatment.vignetteIntensity,
    letterboxBars: edl.direction.colorTreatment.letterboxBars,
    filmGrain: edl.direction.colorTreatment.filmGrain,
    transitionStyle: edl.direction.transitionStrategy,
    sfxPack: edl.direction.audioStrategy.sfxPack,
    sfxVolume: edl.direction.audioStrategy.sfxVolume,
    cutShake: edl.direction.framingStrategy.cutShake,
    showProgressBar: edl.direction.motionGraphics.showProgressBar,
    progressBarColor: edl.direction.motionGraphics.progressBarColor,
    captionStyle: edl.direction.subtitleTreatment.style,
    subtitleFont: edl.direction.subtitleTreatment.font,
    subtitleUppercase: edl.direction.subtitleTreatment.uppercase,
    subtitleAutoEmoji: edl.direction.subtitleTreatment.autoEmoji,
    subtitlePositionY:
      typeof baseProject.subtitlePositionY === 'number' &&
      baseProject.subtitlePositionY >= 0.15 &&
      baseProject.subtitlePositionY <= 0.9
        ? baseProject.subtitlePositionY
        : edl.direction.subtitleTreatment.positionY,
    hookText: edl.hookText,
    hookStyle: edl.direction.hookTreatment.style,
    hookFont: edl.direction.hookTreatment.font,
    hookDurationSec: edl.direction.hookTreatment.durationSec,
    showHookBanner: Boolean(edl.hookText && edl.direction.hookTreatment.enableBanner),
    persistentLabel: edl.persistentLabel,
    showPersistentLabel: Boolean(edl.persistentLabel),
    promoBannerText: edl.promoBannerText,
    ctaBannerText: edl.ctaBannerText,
    showCtaEndCard: Boolean(
      (edl.promoBannerText || edl.ctaBannerText) && edl.direction.motionGraphics.showCtaEndCard
    ),
    ctaEndDurationSec: edl.direction.motionGraphics.ctaEndDurationSec,
    suppressOverlaysOnBumper: edl.direction.motionGraphics.suppressOverlaysOnBumper,
    suppressSubtitlesForBaked: suppressBaked,
    aiDirectorNote: edl.direction.directorNote,
    caption: edl.caption,
    hashtags: edl.hashtags,
    cueSheet: slots.map((s) => ({
      id: s.clip.id,
      assetId: s.clip.assetId,
      assetName: s.clip.title,
      startTime: s.clip.startTime,
      endTime: s.clip.endTime,
      role: s.clip.cueRole ?? 'setup',
      label: s.clip.title.slice(0, 34),
      reason: s.clip.cueReason ?? '',
      energy: s.clip.cueRole === 'hook' || s.clip.cueRole === 'climax' ? 5 : 3,
      zoom: s.clip.zoom,
    })),
  };
}
