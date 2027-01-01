import type {
  AiEditDirection,
  CaptionStyle,
  ClippingMode,
  ColorGradeId,
  HookStyle,
  OverlayFontId,
  SequenceProject,
  SfxKind,
  SfxPackId,
  SubtitleSize,
  TransitionId,
  ViralStylePresetId,
} from '../types/clip';

export interface ColorGradeMeta {
  id: ColorGradeId;
  label: string;
  cssFilter: string;
  hint: string;
}

export const COLOR_GRADE_LIST: ColorGradeMeta[] = [
  { id: 'none', label: 'Asli', cssFilter: 'none', hint: 'Tanpa filter warna' },
  {
    id: 'punch',
    label: 'Crisp Pop',
    cssFilter: 'contrast(1.12) saturate(1.16) brightness(1.03)',
    hint: 'Tajam & segar ala podcast/edukasi viral',
  },
  {
    id: 'cinema',
    label: 'Sinematik',
    cssFilter: 'contrast(1.08) saturate(1.04) brightness(1.03)',
    hint: 'Warna film layar lebar hangat & dalam',
  },
  {
    id: 'warm-ugc',
    label: 'Warm UGC',
    cssFilter: 'contrast(1.08) saturate(1.14) brightness(1.05) sepia(0.1)',
    hint: 'Cerahkan kulit & produk untuk affiliate/review',
  },
  {
    id: 'noir-drama',
    label: 'Noir Drama',
    cssFilter: 'contrast(1.26) saturate(0.68) brightness(0.93)',
    hint: 'Gelap tegang untuk misteri/horor/plot twist',
  },
  {
    id: 'cyber-gaming',
    label: 'Vibrant Game',
    cssFilter: 'contrast(1.18) saturate(1.32) brightness(1.02)',
    hint: 'Warna neon tinggi untuk clutch & highlight gaming',
  },
];

export function getColorGradeMeta(id?: ColorGradeId): ColorGradeMeta {
  return COLOR_GRADE_LIST.find((g) => g.id === id) ?? COLOR_GRADE_LIST[0];
}

/**
 * Combines a preset color grade with user fine adjustments (brightness, contrast, saturation)
 * into a single CSS/Canvas filter string so PreviewStage & exporters stay 1:1 WYSIWYG.
 */
export function computeColorFilterString(
  gradeId?: ColorGradeId,
  brightness = 1,
  contrast = 1,
  saturation = 1
): string {
  const base = getColorGradeMeta(gradeId).cssFilter;
  const parts: string[] = [];
  if (base && base !== 'none') parts.push(base);
  const b = Math.max(0.7, Math.min(1.3, Number.isFinite(brightness) ? brightness : 1));
  const c = Math.max(0.7, Math.min(1.4, Number.isFinite(contrast) ? contrast : 1));
  const s = Math.max(0, Math.min(1.8, Number.isFinite(saturation) ? saturation : 1));
  if (Math.abs(b - 1) > 0.01) parts.push(`brightness(${b.toFixed(2)})`);
  if (Math.abs(c - 1) > 0.01) parts.push(`contrast(${c.toFixed(2)})`);
  if (Math.abs(s - 1) > 0.01) parts.push(`saturate(${s.toFixed(2)})`);
  return parts.length > 0 ? parts.join(' ') : 'none';
}

export const TRANSITION_LIST: Array<{ id: TransitionId; label: string; durationSec: number }> = [
  { id: 'none', label: 'Hard Cut', durationSec: 0 },
  { id: 'flash-white', label: 'Flash Putih', durationSec: 0.22 },
  { id: 'flash-black', label: 'Blink Hitam', durationSec: 0.26 },
  { id: 'whip-zoom', label: 'Whip Zoom', durationSec: 0.24 },
  { id: 'crossfade', label: 'Fade Halus', durationSec: 0.28 },
  { id: 'glitch-rgb', label: 'Glitch RGB', durationSec: 0.24 },
  { id: 'slide-left', label: 'Whip Slide', durationSec: 0.24 },
  { id: 'film-burn', label: 'Film Burn', durationSec: 0.30 },
  { id: 'zoom-blur', label: 'Zoom Punch', durationSec: 0.26 },
];

export const SFX_PACK_LIST: Array<{
  id: SfxPackId;
  label: string;
  hookSfx: SfxKind | null;
  cutSfx: SfxKind | null;
}> = [
  { id: 'none', label: 'Tanpa SFX', hookSfx: null, cutSfx: null },
  { id: 'subtle', label: 'Halus (Pop)', hookSfx: 'pop', cutSfx: 'whoosh' },
  { id: 'hype', label: 'Hype (Viral)', hookSfx: 'riser', cutSfx: 'whoosh' },
  { id: 'cinema', label: 'Sinema (Boom)', hookSfx: 'boom', cutSfx: 'shutter' },
  { id: 'gaming', label: 'Game (Glitch)', hookSfx: 'bass-drop', cutSfx: 'glitch' },
  { id: 'comedy', label: 'Komedi (Vine)', hookSfx: 'record-scratch', cutSfx: 'vine-boom' },
  { id: 'podcast', label: 'Podcast (Ding)', hookSfx: 'ding', cutSfx: 'tick' },
];

export function getSfxPackMeta(id?: SfxPackId) {
  return SFX_PACK_LIST.find((p) => p.id === id) ?? SFX_PACK_LIST[0];
}

export interface ViralStylePreset {
  id: ViralStylePresetId;
  label: string;
  niche: string;
  accentColor: string;
  hookStyle: HookStyle;
  hookFont: OverlayFontId;
  captionStyle: CaptionStyle;
  subtitleFont: OverlayFontId;
  subtitleSize: SubtitleSize;
  subtitleUppercase: boolean;
  subtitlePositionY: number;
  colorGrade: ColorGradeId;
  transitionStyle: TransitionId;
  sfxPack: SfxPackId;
  sfxVolume: number;
  bgmDucking: boolean;
  showProgressBar: boolean;
  progressBarColor: string;
  vignetteIntensity: number;
  letterboxBars: boolean;
  cutShake: boolean;
  recommendedZoom: number;
}

export const VIRAL_STYLE_PRESETS: ViralStylePreset[] = [
  {
    id: 'hormozi',
    label: 'Hormozi Viral',
    niche: 'Podcast / Bisnis',
    accentColor: '#FFD93D',
    hookStyle: 'impact-bar',
    hookFont: 'anton',
    captionStyle: 'bold-pop',
    subtitleFont: 'anton',
    subtitleSize: 'lg',
    subtitleUppercase: true,
    subtitlePositionY: 0.64,
    colorGrade: 'punch',
    transitionStyle: 'whip-zoom',
    sfxPack: 'hype',
    sfxVolume: 0.65,
    bgmDucking: true,
    showProgressBar: true,
    progressBarColor: '#FFD93D',
    vignetteIntensity: 0.22,
    letterboxBars: false,
    cutShake: false,
    recommendedZoom: 1.12,
  },
  {
    id: 'cinema-film',
    label: 'Cinema Film',
    niche: 'Film / Reaksi',
    accentColor: '#FF5A1F',
    hookStyle: 'cinema-stack',
    hookFont: 'bebas',
    captionStyle: 'clean-editorial',
    subtitleFont: 'poppins',
    subtitleSize: 'md',
    subtitleUppercase: false,
    subtitlePositionY: 0.72,
    colorGrade: 'cinema',
    transitionStyle: 'flash-white',
    sfxPack: 'cinema',
    sfxVolume: 0.7,
    bgmDucking: true,
    showProgressBar: true,
    progressBarColor: '#FF5A1F',
    vignetteIntensity: 0.16,
    letterboxBars: false,
    cutShake: false,
    recommendedZoom: 1.06,
  },
  {
    id: 'gaming-hype',
    label: 'Gaming Hype',
    niche: 'Gaming / Clutch',
    accentColor: '#22D3EE',
    hookStyle: 'accent',
    hookFont: 'anton',
    captionStyle: 'bold-pop',
    subtitleFont: 'anton',
    subtitleSize: 'lg',
    subtitleUppercase: true,
    subtitlePositionY: 0.74,
    colorGrade: 'cyber-gaming',
    transitionStyle: 'glitch-rgb',
    sfxPack: 'gaming',
    sfxVolume: 0.72,
    bgmDucking: true,
    showProgressBar: true,
    progressBarColor: '#22D3EE',
    vignetteIntensity: 0.2,
    letterboxBars: false,
    cutShake: true,
    recommendedZoom: 1.14,
  },
  {
    id: 'ugc-affiliate',
    label: 'UGC Affiliate',
    niche: 'Review / Jualan',
    accentColor: '#FACC15',
    hookStyle: 'pill-marker',
    hookFont: 'montserrat',
    captionStyle: 'karaoke-amber',
    subtitleFont: 'montserrat',
    subtitleSize: 'md',
    subtitleUppercase: false,
    subtitlePositionY: 0.66,
    colorGrade: 'warm-ugc',
    transitionStyle: 'flash-white',
    sfxPack: 'subtle',
    sfxVolume: 0.55,
    bgmDucking: true,
    showProgressBar: true,
    progressBarColor: '#FF5A1F',
    vignetteIntensity: 0.12,
    letterboxBars: false,
    cutShake: false,
    recommendedZoom: 1.08,
  },
  {
    id: 'clean-editorial',
    label: 'Editorial Clean',
    niche: 'Edukasi / Bebas',
    accentColor: '#F4F5F7',
    hookStyle: 'glass',
    hookFont: 'jakarta',
    captionStyle: 'box-highlight',
    subtitleFont: 'jakarta',
    subtitleSize: 'md',
    subtitleUppercase: false,
    subtitlePositionY: 0.68,
    colorGrade: 'punch',
    transitionStyle: 'crossfade',
    sfxPack: 'subtle',
    sfxVolume: 0.45,
    bgmDucking: true,
    showProgressBar: true,
    progressBarColor: '#FF5A1F',
    vignetteIntensity: 0.14,
    letterboxBars: false,
    cutShake: false,
    recommendedZoom: 1.06,
  },
  {
    id: 'drama-noir',
    label: 'Drama Noir',
    niche: 'Horor / Plot Twist',
    accentColor: '#EF4444',
    hookStyle: 'cinema-stack',
    hookFont: 'bebas',
    captionStyle: 'bold-pop',
    subtitleFont: 'bebas',
    subtitleSize: 'lg',
    subtitleUppercase: true,
    subtitlePositionY: 0.72,
    colorGrade: 'noir-drama',
    transitionStyle: 'flash-black',
    sfxPack: 'cinema',
    sfxVolume: 0.78,
    bgmDucking: true,
    showProgressBar: true,
    progressBarColor: '#EF4444',
    vignetteIntensity: 0.48,
    letterboxBars: true,
    cutShake: true,
    recommendedZoom: 1.1,
  },
];

export function getViralStylePreset(id: ViralStylePresetId): ViralStylePreset {
  return VIRAL_STYLE_PRESETS.find((p) => p.id === id) ?? VIRAL_STYLE_PRESETS[0];
}

export function getRecommendedPresetForMode(mode: ClippingMode): ViralStylePreset {
  switch (mode) {
    case 'film':
      return getViralStylePreset('cinema-film');
    case 'podcast':
      return getViralStylePreset('hormozi');
    case 'reaksi':
      return getViralStylePreset('cinema-film');
    case 'gaming':
      return getViralStylePreset('gaming-hype');
    case 'affiliate':
      return getViralStylePreset('ugc-affiliate');
    case 'universal':
    case 'custom':
    default:
      return getViralStylePreset('clean-editorial');
  }
}

export function presetToProjectPatch(preset: ViralStylePreset): Partial<SequenceProject> {
  return {
    viralStylePreset: preset.id,
    hookStyle: preset.hookStyle,
    hookFont: preset.hookFont,
    captionStyle: preset.captionStyle,
    subtitleFont: preset.subtitleFont,
    subtitleSize: preset.subtitleSize,
    subtitleUppercase: preset.subtitleUppercase,
    subtitlePositionY: preset.subtitlePositionY,
    colorGrade: preset.colorGrade,
    transitionStyle: preset.transitionStyle,
    sfxPack: preset.sfxPack,
    sfxVolume: preset.sfxVolume,
    bgmDucking: preset.bgmDucking,
    showProgressBar: preset.showProgressBar,
    progressBarColor: preset.progressBarColor,
    vignetteIntensity: preset.vignetteIntensity,
    letterboxBars: preset.letterboxBars,
    cutShake: preset.cutShake,
  };
}

export interface TransitionFrameFx {
  flashWhiteAlpha: number;
  flashBlackAlpha: number;
  filmBurnAlpha: number;  // warm amber/orange cinema light leak flash
  crossfadeAlpha: number; // 0 = show new clip only, 1 = blend 100% outgoing previous frame
  zoomBoost: number;
  slideX: number;         // normalized horizontal offset fraction (e.g. 0.14 = 14% width)
  glitchStrength: number;
  shakeX: number; // normalized -1..1
  shakeY: number; // normalized -1..1
}

/**
 * Computes exact GPU-friendly / Canvas-parity transition & impact shake envelopes
 * for the first ~0.30s of each clip cut. Pure deterministic math so unit tests,
 * PreviewStage, and VideoExporter match 1:1.
 */
export function computeTransitionFrameFx(
  transition: TransitionId | undefined,
  localTimeSec: number,
  clipIndex: number,
  enableShake: boolean,
  isBumper = false
): TransitionFrameFx {
  const fx: TransitionFrameFx = {
    flashWhiteAlpha: 0,
    flashBlackAlpha: 0,
    filmBurnAlpha: 0,
    crossfadeAlpha: 0,
    zoomBoost: 1,
    slideX: 0,
    glitchStrength: 0,
    shakeX: 0,
    shakeY: 0,
  };

  if (localTimeSec < 0 || localTimeSec > 0.35 || isBumper) {
    return fx;
  }

  // Opening clip gets subtle punch only (no jarring flash on frame 0 unless glitch/shake)
  const t = Math.max(0, localTimeSec);

  if (clipIndex > 0) {
    if (transition === 'flash-white' && t < 0.22) {
      const p = 1 - t / 0.22;
      fx.flashWhiteAlpha = Number((p * p * 0.82).toFixed(3));
    } else if (transition === 'flash-black' && t < 0.26) {
      const p = 1 - t / 0.26;
      fx.flashBlackAlpha = Number((p * 0.9).toFixed(3));
    } else if (transition === 'crossfade' && t < 0.28) {
      const p = 1 - t / 0.28;
      // Smoothstep curve for genuine optical dissolve between clips
      const smooth = p * p * (3 - 2 * p);
      fx.crossfadeAlpha = Number(smooth.toFixed(3));
    } else if (transition === 'whip-zoom' && t < 0.24) {
      const p = 1 - t / 0.24;
      fx.zoomBoost = Number((1 + p * p * 0.18).toFixed(3));
      fx.flashWhiteAlpha = Number((p * 0.16).toFixed(3));
    } else if (transition === 'glitch-rgb' && t < 0.24) {
      const p = 1 - t / 0.24;
      fx.glitchStrength = Number(p.toFixed(3));
      fx.zoomBoost = Number((1 + p * 0.08).toFixed(3));
    } else if (transition === 'slide-left' && t < 0.24) {
      const p = 1 - t / 0.24;
      const ease = p * p * p;
      fx.slideX = Number((ease * 0.18).toFixed(3));
      fx.zoomBoost = Number((1 + ease * 0.08).toFixed(3));
    } else if (transition === 'film-burn' && t < 0.30) {
      const p = t / 0.30;
      // Bell-like warm orange light leak peaking near 0.08s
      const leak = Math.sin(Math.min(1, p) * Math.PI) * (1 - p * 0.35);
      fx.filmBurnAlpha = Number(Math.max(0, Math.min(0.88, leak * 0.9)).toFixed(3));
      fx.zoomBoost = Number((1 + (1 - p) * 0.04).toFixed(3));
    } else if (transition === 'zoom-blur' && t < 0.26) {
      const p = 1 - t / 0.26;
      fx.zoomBoost = Number((1 + p * p * 0.26).toFixed(3));
      fx.flashWhiteAlpha = Number((p * 0.12).toFixed(3));
    }
  }

  if (enableShake && t < 0.18) {
    const decay = 1 - t / 0.18;
    const wave = Math.sin(t * 140);
    const wave2 = Math.cos(t * 190);
    fx.shakeX = Number((wave * decay * (clipIndex > 0 ? 1 : 0.45)).toFixed(3));
    fx.shakeY = Number((wave2 * decay * (clipIndex > 0 ? 0.8 : 0.35)).toFixed(3));
  }

  return fx;
}

/**
 * Kinetic hook entrance factor (0..1) for snappy 0.26s pop-in scale & opacity.
 */
export function computeHookEntrance(seqTime: number): { scale: number; opacity: number; offsetY: number } {
  if (seqTime >= 0.28) return { scale: 1, opacity: 1, offsetY: 0 };
  const p = Math.max(0, Math.min(1, seqTime / 0.28));
  // Ease-out back curve for crisp viral pop!
  const c1 = 1.70158;
  const c3 = c1 + 1;
  const eased = 1 + c3 * Math.pow(p - 1, 3) + c1 * Math.pow(p - 1, 2);
  return {
    scale: Number((0.82 + 0.18 * eased).toFixed(3)),
    opacity: Number(Math.min(1, p * 2.2).toFixed(3)),
    offsetY: Number(((1 - Math.min(1, eased)) * -10).toFixed(1)),
  };
}

/**
 * Computes effective BGM gain multiplier with smooth auto-ducking while dialogue clips play.
 */
export function computeBgmDuckMultiplier(
  duckingEnabled: boolean | undefined,
  isBumperClip: boolean
): number {
  if (!duckingEnabled) return 1;
  // Softly duck under spoken/body clips so dialogue cuts through cleanly, swell on bumper outro!
  return isBumperClip ? 1 : 0.48;
}

const VALID_COLOR_GRADES = new Set<ColorGradeId>(['none', 'cinema', 'punch', 'warm-ugc', 'noir-drama', 'cyber-gaming']);
const VALID_TRANSITIONS = new Set<TransitionId>(['none', 'flash-white', 'flash-black', 'whip-zoom', 'crossfade', 'glitch-rgb', 'slide-left', 'film-burn', 'zoom-blur']);
const VALID_SFX_PACKS = new Set<SfxPackId>(['none', 'subtle', 'hype', 'cinema', 'gaming', 'comedy', 'podcast']);
const VALID_HOOK_STYLES = new Set<HookStyle>(['glass', 'accent', 'minimal', 'impact-bar', 'pill-marker', 'cinema-stack']);
const VALID_FONTS = new Set<OverlayFontId>(['jakarta', 'montserrat', 'poppins', 'anton', 'bebas']);
const VALID_CAPTION_STYLES = new Set<CaptionStyle>(['bold-pop', 'clean-editorial', 'box-highlight', 'karaoke-amber']);
const VALID_PRESETS = new Set<ViralStylePresetId>([
  'hormozi',
  'cinema-film',
  'gaming-hype',
  'ugc-affiliate',
  'clean-editorial',
  'drama-noir',
]);

function clampNum(v: unknown, min: number, max: number, fallback: number): number {
  const n = typeof v === 'number' && Number.isFinite(v) ? v : Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

/**
 * Validates and clamps an AI-generated Creative Director editDirection against
 * supported presets/effects so partial or quirky LLM values still produce a crisp edit.
 */
export function sanitizeAiEditDirection(
  raw: Record<string, unknown> | undefined | null,
  fallbackMode: ClippingMode
): AiEditDirection {
  const base =
    raw && VALID_PRESETS.has(raw.viralStylePreset as ViralStylePresetId)
      ? getViralStylePreset(raw.viralStylePreset as ViralStylePresetId)
      : getRecommendedPresetForMode(fallbackMode);

  const rawColor = typeof raw?.progressBarColor === 'string' ? raw.progressBarColor.trim() : '';
  const safeBarColor = /^#[0-9a-fA-F]{6}$/.test(rawColor) ? rawColor : base.progressBarColor;
  const note =
    typeof raw?.directorNote === 'string' && raw.directorNote.trim().length > 4
      ? raw.directorNote.trim().slice(0, 220)
      : `Gaya ${base.label}: warna ${getColorGradeMeta(base.colorGrade).label}, transisi ${
          TRANSITION_LIST.find((t) => t.id === base.transitionStyle)?.label ?? 'Hard Cut'
        }, SFX ${getSfxPackMeta(base.sfxPack).label}.`;

  return {
    viralStylePreset: base.id,
    colorGrade: VALID_COLOR_GRADES.has(raw?.colorGrade as ColorGradeId)
      ? (raw?.colorGrade as ColorGradeId)
      : base.colorGrade,
    transitionStyle: VALID_TRANSITIONS.has(raw?.transitionStyle as TransitionId)
      ? (raw?.transitionStyle as TransitionId)
      : base.transitionStyle,
    sfxPack: VALID_SFX_PACKS.has(raw?.sfxPack as SfxPackId)
      ? (raw?.sfxPack as SfxPackId)
      : base.sfxPack,
    sfxVolume: Number(clampNum(raw?.sfxVolume, 0.25, 0.95, base.sfxVolume).toFixed(2)),
    bgmDucking: typeof raw?.bgmDucking === 'boolean' ? raw.bgmDucking : base.bgmDucking,
    showProgressBar:
      typeof raw?.showProgressBar === 'boolean' ? raw.showProgressBar : base.showProgressBar,
    progressBarColor: safeBarColor,
    vignetteIntensity: Number(
      clampNum(raw?.vignetteIntensity, 0, 0.55, base.vignetteIntensity).toFixed(2)
    ),
    letterboxBars:
      typeof raw?.letterboxBars === 'boolean' ? raw.letterboxBars : base.letterboxBars,
    cutShake: typeof raw?.cutShake === 'boolean' ? raw.cutShake : base.cutShake,
    hookStyle: VALID_HOOK_STYLES.has(raw?.hookStyle as HookStyle)
      ? (raw?.hookStyle as HookStyle)
      : base.hookStyle,
    hookFont: VALID_FONTS.has(raw?.hookFont as OverlayFontId)
      ? (raw?.hookFont as OverlayFontId)
      : base.hookFont,
    captionStyle: VALID_CAPTION_STYLES.has(raw?.captionStyle as CaptionStyle)
      ? (raw?.captionStyle as CaptionStyle)
      : base.captionStyle,
    subtitleFont: VALID_FONTS.has(raw?.subtitleFont as OverlayFontId)
      ? (raw?.subtitleFont as OverlayFontId)
      : base.subtitleFont,
    subtitleUppercase:
      typeof raw?.subtitleUppercase === 'boolean' ? raw.subtitleUppercase : base.subtitleUppercase,
    punchZoom: Number(clampNum(raw?.punchZoom, 1.0, 1.18, base.recommendedZoom).toFixed(2)),
    hookDurationSec: Number(clampNum(raw?.hookDurationSec, 2.5, 5.5, 3.5).toFixed(1)),
    directorNote: note,
  };
}

export function directionToProjectPatch(dir: AiEditDirection): Partial<SequenceProject> {
  const preset = getViralStylePreset(dir.viralStylePreset);
  return {
    viralStylePreset: dir.viralStylePreset,
    colorGrade: dir.colorGrade,
    transitionStyle: dir.transitionStyle,
    sfxPack: dir.sfxPack,
    sfxVolume: dir.sfxVolume,
    bgmDucking: dir.bgmDucking,
    showProgressBar: dir.showProgressBar,
    progressBarColor: dir.progressBarColor,
    vignetteIntensity: dir.vignetteIntensity,
    letterboxBars: dir.letterboxBars,
    cutShake: dir.cutShake,
    hookStyle: dir.hookStyle,
    hookFont: dir.hookFont,
    captionStyle: dir.captionStyle,
    subtitleFont: dir.subtitleFont,
    subtitleSize: preset.subtitleSize,
    subtitleUppercase: dir.subtitleUppercase,
    subtitlePositionY: preset.subtitlePositionY,
    hookDurationSec: dir.hookDurationSec,
    aiDirectorNote: dir.directorNote,
  };
}

export function describeViralStyle(project: SequenceProject): string {
  const grade = getColorGradeMeta(project.colorGrade).label;
  const trans = TRANSITION_LIST.find((t) => t.id === project.transitionStyle)?.label ?? 'Hard Cut';
  const sfx = getSfxPackMeta(project.sfxPack).label;
  return `${grade} · ${trans} · ${sfx}`;
}

