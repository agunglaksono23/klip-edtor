import type { AiEditDirection, ClippingMode } from '../../types/clip';
import {
  getRecommendedPresetForMode,
  getViralStylePreset,
  sanitizeAiEditDirection,
} from '../../utils/viralStyles';
import type { CreativeDirectionSpec, ProcessingProvenance, ProductionBriefSpec } from '../types';

function resolveCuttingRhythm(mode: ClippingMode): CreativeDirectionSpec['cuttingRhythm'] {
  switch (mode) {
    case 'podcast':
      return 'conversational';
    case 'film':
      return 'cinematic';
    case 'gaming':
    case 'reaksi':
      return 'tight';
    default:
      return 'balanced';
  }
}

/**
 * Engine 05 entry point: turns AI Vision direction (or mode-appropriate contextual
 * defaults) into a canonical CreativeDirectionSpec tied strictly to real renderer knobs.
 * Never piles on gratuitous flash/shake effects for podcast or cinema campaigns.
 */
export function buildCreativeDirection(
  spec: ProductionBriefSpec,
  aiDirection?: AiEditDirection | null
): CreativeDirectionSpec {
  const mode = spec.mode;
  const hasAi = Boolean(aiDirection);
  const provenance: ProcessingProvenance = hasAi ? 'ai' : 'deterministic';
  const basePreset = aiDirection
    ? getViralStylePreset(aiDirection.viralStylePreset)
    : getRecommendedPresetForMode(mode);
  const safeAi = aiDirection
    ? sanitizeAiEditDirection(aiDirection as unknown as Record<string, unknown>, mode)
    : null;
  const rationale: string[] = [];

  // Mode-aware tasteful defaults when AI direction is unavailable or restrained
  let transition = safeAi?.transitionStyle ?? basePreset.transitionStyle;
  let cutShake = safeAi?.cutShake ?? basePreset.cutShake;
  let letterboxBars = safeAi?.letterboxBars ?? basePreset.letterboxBars;
  let sfxPack = safeAi?.sfxPack ?? basePreset.sfxPack;
  let sfxVolume = safeAi?.sfxVolume ?? basePreset.sfxVolume;
  let punchZoom = safeAi?.punchZoom ?? 1.08;
  let filmGrain = mode === 'film' ? 0.04 : 0;

  if (!hasAi) {
    if (mode === 'podcast') {
      transition = 'crossfade';
      cutShake = false;
      letterboxBars = false;
      sfxPack = 'podcast';
      sfxVolume = 0.45;
      punchZoom = 1.04;
      rationale.push('Mode Podcast: memprioritaskan kejelasan dialog, transisi lembut, dan SFX minimal.');
    } else if (mode === 'film') {
      transition = 'crossfade';
      cutShake = false;
      letterboxBars = false;
      sfxPack = 'cinema';
      sfxVolume = 0.6;
      punchZoom = 1.06;
      rationale.push('Mode Film: menjaga atmosfer sinematik tanpa flash keras yang mengganggu.');
    } else if (mode === 'affiliate') {
      transition = 'slide-left';
      cutShake = false;
      letterboxBars = false;
      sfxPack = 'subtle';
      sfxVolume = 0.55;
      punchZoom = 1.06;
      rationale.push('Mode Affiliate: menjaga visibilitas produk dan kejelasan CTA.');
    } else if (mode === 'reaksi') {
      transition = 'whip-zoom';
      cutShake = false;
      letterboxBars = false;
      sfxPack = 'comedy';
      sfxVolume = 0.68;
      punchZoom = 1.1;
      rationale.push('Mode Reaksi/Komedi: punch zoom terkendali untuk menonjolkan ekspresi.');
    } else {
      transition = 'crossfade';
      cutShake = false;
      letterboxBars = false;
      sfxPack = 'subtle';
      sfxVolume = 0.55;
      punchZoom = 1.06;
      rationale.push('Mode Universal: ritme bersih & proporsional tanpa efek berlebihan.');
    }
  } else {
    rationale.push(safeAi?.directorNote || 'Arah kreatif ditentukan oleh AI Vision Director sesuai isi footage.');
  }

  // Respect brief editing standards prohibiting harsh flashes or text overload
  const standardsText = spec.constraints.editingStandards.join(' ').toLowerCase();
  if (/tanpa\s*flash|no\s*flash|clean|bersih/.test(standardsText)) {
    transition = 'crossfade';
    cutShake = false;
    rationale.push('Standar brief meminta tampilan bersih: transisi diubah ke crossfade lembut.');
  }

  return {
    styleId: safeAi?.viralStylePreset ?? basePreset.id,
    mode,
    storytellingApproach: spec.editorialConcepts[0]?.title || `Alur adaptif (${mode})`,
    hookTreatment: {
      style: safeAi?.hookStyle ?? basePreset.hookStyle,
      font: safeAi?.hookFont ?? basePreset.hookFont,
      durationSec: Math.min(4.5, Math.max(2.2, safeAi?.hookDurationSec ?? 3.5)),
      enableBanner: true,
    },
    cuttingRhythm: resolveCuttingRhythm(mode),
    transitionStrategy: transition,
    colorTreatment: {
      grade: safeAi?.colorGrade ?? basePreset.colorGrade,
      brightness: 1,
      contrast: mode === 'film' ? 1.04 : 1,
      saturation: mode === 'podcast' ? 1 : 1.04,
      vignetteIntensity: safeAi?.vignetteIntensity ?? Math.min(0.24, basePreset.vignetteIntensity ?? 0.14),
      letterboxBars,
      filmGrain,
    },
    subtitleTreatment: {
      style: safeAi?.captionStyle ?? basePreset.captionStyle,
      font: safeAi?.subtitleFont ?? basePreset.subtitleFont,
      uppercase: safeAi?.subtitleUppercase ?? basePreset.subtitleUppercase,
      autoEmoji: mode === 'reaksi' || mode === 'gaming',
      positionY: basePreset.subtitlePositionY,
    },
    audioStrategy: {
      sfxPack,
      sfxVolume,
      bgmDucking: safeAi?.bgmDucking ?? true,
      bgmVolume: mode === 'podcast' ? 0.18 : 0.24,
      normalizeLoudness: true,
    },
    framingStrategy: {
      defaultPunchZoom: punchZoom,
      cutShake,
      enableFaceTracking: true,
      enableBeatSync: mode === 'gaming' || mode === 'film',
    },
    motionGraphics: {
      showProgressBar: safeAi?.showProgressBar ?? basePreset.showProgressBar,
      progressBarColor: safeAi?.progressBarColor ?? basePreset.progressBarColor,
      showCtaEndCard: Boolean(spec.constraints.requiredCta || spec.constraints.requiredPromoMessage),
      ctaEndDurationSec: spec.constraints.requiredPromoMessage ? 4.8 : 3.5,
      suppressOverlaysOnBumper: true,
    },
    directorNote:
      safeAi?.directorNote ||
      rationale[0] ||
      `Gaya ${basePreset.label} disesuaikan untuk ${mode}.`,
    rationale,
    provenance,
  };
}
