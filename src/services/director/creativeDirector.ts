import type { AiEditDirection, ClippingMode } from '../../types/clip';
import {
  getRecommendedPresetForMode,
  getViralStylePreset,
  sanitizeAiEditDirection,
} from '../../utils/viralStyles';
import type { ContentGenre, CreativeDirectionSpec, ProcessingProvenance, ProductionBriefSpec } from '../types';

function resolveCuttingRhythm(
  mode: ClippingMode,
  genre: ContentGenre
): CreativeDirectionSpec['cuttingRhythm'] {
  if (genre === 'podcast' || genre === 'interview' || genre === 'webinar' || genre === 'education' || genre === 'news') {
    return 'conversational';
  }
  if (genre === 'film' || genre === 'storytelling') {
    return 'cinematic';
  }
  if (genre === 'gaming' || genre === 'reaction' || genre === 'event') {
    return 'tight';
  }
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
 * Engine 05 entry point: turns AI Vision direction (or genre-appropriate contextual
 * defaults) into a canonical CreativeDirectionSpec tied strictly to real renderer knobs.
 * Never imposes a single editing pattern across different video genres.
 */
export function buildCreativeDirection(
  spec: ProductionBriefSpec,
  aiDirection?: AiEditDirection | null
): CreativeDirectionSpec {
  const mode = spec.mode;
  const genre: ContentGenre = spec.detectedGenre ?? (mode === 'affiliate' ? 'promo' : mode === 'reaksi' ? 'reaction' : mode === 'custom' ? 'universal' : mode);
  const hasAi = Boolean(aiDirection);
  const provenance: ProcessingProvenance = hasAi ? 'ai' : 'deterministic';
  const basePreset = aiDirection
    ? getViralStylePreset(aiDirection.viralStylePreset)
    : genre === 'webinar' || genre === 'education' || genre === 'news' || genre === 'interview'
      ? getViralStylePreset('clean-editorial')
      : genre === 'promo'
        ? getViralStylePreset('ugc-affiliate')
        : genre === 'storytelling' || genre === 'film'
          ? getViralStylePreset('cinema-film')
          : genre === 'gaming'
            ? getViralStylePreset('gaming-hype')
            : getRecommendedPresetForMode(mode);
  const safeAi = aiDirection
    ? sanitizeAiEditDirection(aiDirection as unknown as Record<string, unknown>, mode)
    : null;
  const rationale: string[] = [];

  // Genre-aware tasteful defaults when AI direction is unavailable or restrained
  let transition = safeAi?.transitionStyle ?? basePreset.transitionStyle;
  let cutShake = safeAi?.cutShake ?? basePreset.cutShake;
  let letterboxBars = safeAi?.letterboxBars ?? basePreset.letterboxBars;
  let sfxPack = safeAi?.sfxPack ?? basePreset.sfxPack;
  let sfxVolume = safeAi?.sfxVolume ?? basePreset.sfxVolume;
  let punchZoom = safeAi?.punchZoom ?? 1.06;
  let filmGrain = genre === 'film' || genre === 'storytelling' ? 0.04 : 0;
  let bgmVolume = 0.22;
  let autoEmoji = genre === 'reaction' || genre === 'gaming';

  if (!hasAi) {
    if (genre === 'podcast' || genre === 'interview') {
      transition = 'crossfade';
      cutShake = false;
      letterboxBars = false;
      sfxPack = 'podcast';
      sfxVolume = 0.42;
      bgmVolume = 0.14;
      punchZoom = 1.04;
      rationale.push(`Genre ${genre === 'interview' ? 'Wawancara' : 'Podcast'}: memprioritaskan kejernihan suara pembicara, transisi lembut, dan SFX minimal.`);
    } else if (genre === 'webinar' || genre === 'education' || genre === 'news') {
      transition = 'crossfade';
      cutShake = false;
      letterboxBars = false;
      sfxPack = 'subtle';
      sfxVolume = 0.36;
      bgmVolume = 0.12;
      punchZoom = 1.02;
      rationale.push(`Genre ${genre === 'webinar' ? 'Webinar' : genre === 'news' ? 'Berita' : 'Edukasi'}: menjaga keterbacaan materi/slide dan ritme tenang agar mudah dipahami.`);
    } else if (genre === 'film' || genre === 'storytelling') {
      transition = 'crossfade';
      cutShake = false;
      letterboxBars = false;
      sfxPack = 'cinema';
      sfxVolume = 0.58;
      bgmVolume = 0.26;
      punchZoom = 1.06;
      rationale.push(`Genre ${genre === 'storytelling' ? 'Storytelling' : 'Film/Drama'}: menjaga atmosfer sinematik & emosional tanpa flash keras.`);
    } else if (genre === 'promo') {
      transition = 'slide-left';
      cutShake = false;
      letterboxBars = false;
      sfxPack = 'subtle';
      sfxVolume = 0.52;
      bgmVolume = 0.2;
      punchZoom = 1.06;
      rationale.push('Genre Promosi Produk: menjaga visibilitas produk, pesan nilai jual, dan kejelasan CTA.');
    } else if (genre === 'event' || genre === 'vlog') {
      transition = 'whip-zoom';
      cutShake = false;
      letterboxBars = false;
      sfxPack = 'hype';
      sfxVolume = 0.58;
      bgmVolume = 0.28;
      punchZoom = 1.08;
      rationale.push(`Genre ${genre === 'event' ? 'Dokumentasi Acara' : 'Vlog'}: ritme energik untuk merangkum suasana dan momen puncak.`);
    } else if (genre === 'gaming') {
      transition = 'glitch-rgb';
      cutShake = true;
      letterboxBars = false;
      sfxPack = 'gaming';
      sfxVolume = 0.72;
      bgmVolume = 0.24;
      punchZoom = 1.1;
      rationale.push('Genre Gaming: potongan cepat dengan aksen energi tinggi pada momen kunci.');
    } else if (genre === 'reaction') {
      transition = 'whip-zoom';
      cutShake = false;
      letterboxBars = false;
      sfxPack = 'comedy';
      sfxVolume = 0.64;
      bgmVolume = 0.2;
      punchZoom = 1.1;
      rationale.push('Genre Reaksi/Komedi: punch zoom terkendali untuk menonjolkan ekspresi.');
    } else {
      transition = 'crossfade';
      cutShake = false;
      letterboxBars = false;
      sfxPack = 'subtle';
      sfxVolume = 0.5;
      bgmVolume = 0.18;
      punchZoom = 1.05;
      rationale.push('Genre Universal: ritme bersih & proporsional tanpa efek berlebihan.');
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

  const noOverlayRequested = /tanpa\s*(?:teks|hook|banner|overlay)|no\s*(?:text|overlay|banner)/.test(standardsText);
  const faceCentricGenre =
    genre !== 'webinar' && genre !== 'education' && genre !== 'gaming' && genre !== 'event';

  const rhythm = resolveCuttingRhythm(mode, genre);
  return {
    styleId: safeAi?.viralStylePreset ?? basePreset.id,
    mode,
    storytellingApproach: spec.editorialConcepts[0]?.title || `Alur adaptif (${genre})`,
    hookTreatment: {
      style: safeAi?.hookStyle ?? basePreset.hookStyle,
      font: safeAi?.hookFont ?? basePreset.hookFont,
      durationSec: Math.min(4.5, Math.max(2.2, safeAi?.hookDurationSec ?? 3.5)),
      enableBanner: !noOverlayRequested,
    },
    cuttingRhythm: rhythm,
    transitionStrategy: transition,
    colorTreatment: {
      grade: safeAi?.colorGrade ?? basePreset.colorGrade,
      brightness: 1,
      contrast: 1,
      saturation: 1,
      vignetteIntensity: safeAi?.vignetteIntensity ?? Math.min(0.24, basePreset.vignetteIntensity ?? 0.12),
      letterboxBars,
      filmGrain,
    },
    subtitleTreatment: {
      style: safeAi?.captionStyle ?? basePreset.captionStyle,
      font: safeAi?.subtitleFont ?? basePreset.subtitleFont,
      uppercase:
        genre === 'webinar' || genre === 'education' || genre === 'news' || genre === 'interview'
          ? false
          : (safeAi?.subtitleUppercase ?? basePreset.subtitleUppercase),
      autoEmoji,
      positionY: basePreset.subtitlePositionY,
    },
    audioStrategy: {
      sfxPack,
      sfxVolume,
      bgmDucking: safeAi?.bgmDucking ?? true,
      bgmVolume,
      normalizeLoudness: true,
    },
    framingStrategy: {
      defaultPunchZoom: punchZoom,
      cutShake,
      enableFaceTracking: faceCentricGenre,
      enableBeatSync: genre === 'gaming' || genre === 'event' || genre === 'film',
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
      `Gaya ${basePreset.label} disesuaikan untuk genre ${genre}.`,
    rationale,
    provenance,
  };
}
