export type AspectRatio = '9:16' | '4:5' | '1:1' | '16:9';
export type FitMode = 'fill' | 'fit-blur';
export type CaptionStyle = 'bold-pop' | 'clean-editorial' | 'box-highlight' | 'karaoke-amber';
export type OverlayFontId = 'jakarta' | 'montserrat' | 'poppins' | 'anton' | 'bebas';
export type SubtitleSize = 'sm' | 'md' | 'lg';
export type AppView = 'studio' | 'briefs' | 'queue' | 'guide';

export type ClippingMode =
  | 'universal'
  | 'podcast'
  | 'reaksi'
  | 'film'
  | 'gaming'
  | 'affiliate'
  | 'custom';

export type AssetCategory =
  | 'reaksi'      // Reaksi & Testimoni / UGC
  | 'trailer'     // Footage utama / Podcast / Gameplay / Demo
  | 'bloopers'    // B-Roll / Bloopers / BTS / Pendukung
  | 'hook'        // Hook pembuka / Intro luar
  | 'bumper'      // Outro / Ending / Bumper Wajib
  | 'music'       // Musik / BGM / Sound effect
  | 'other';

export interface MediaAsset {
  id: string;
  name: string;
  category: AssetCategory;
  kind: 'video' | 'audio';
  objectUrl: string;
  file: File;
  duration: number;
  sizeBytes: number;
  width?: number;
  height?: number;
  thumbnailUrl?: string;
  aiScanned?: boolean;
  visualSummary?: string;
  hasBakedSubtitles?: boolean;
  aiOrderRank?: number;
  matchesBrief?: boolean;
  briefNote?: string;
  createdAt: number;
}

export type CueRole = 'hook' | 'setup' | 'reaction' | 'climax' | 'cta' | 'bumper';

export interface TimelineClip {
  id: string;
  assetId: string;
  title: string;
  category: AssetCategory;
  startTime: number;   // in-point inside source asset (sec)
  endTime: number;     // out-point inside source asset (sec)
  fitMode: FitMode;
  focusX: number;      // 0..1 (start keyframe)
  focusY: number;      // 0..1 (start keyframe)
  focusEndX?: number;  // 0..1 (optional end keyframe for smooth pan/follow)
  focusEndY?: number;  // 0..1 (optional end keyframe for smooth pan/follow)
  zoom: number;        // 1..2
  kenBurnsZoom?: number; // optional subtle zoom delta over clip duration (e.g. 0.08 = +8%)
  flipX?: boolean;     // horizontal mirror (useful for reaction/UGC clips)
  speed: number;       // 0.75..2
  volume: number;      // 0..1.5
  cueRole?: CueRole;
  cueReason?: string;
  hasBakedSubtitles?: boolean;
}

export interface SubtitleSegment {
  id: string;
  start: number;       // relative to sequence timeline start (sec)
  end: number;         // relative to sequence timeline start (sec)
  text: string;
  highlightWord?: string;
}

export interface CastMember {
  name: string;
  role: string;
}

export interface RequiredAssetSlot {
  category: AssetCategory;
  label: string;
  required: boolean;
  note?: string;
}

export type HookStyle =
  | 'glass'
  | 'accent'
  | 'minimal'
  | 'impact-bar'
  | 'pill-marker'
  | 'cinema-stack';

export type ColorGradeId =
  | 'none'
  | 'cinema'
  | 'punch'
  | 'warm-ugc'
  | 'noir-drama'
  | 'cyber-gaming';

export type TransitionId =
  | 'none'
  | 'flash-white'
  | 'flash-black'
  | 'whip-zoom'
  | 'crossfade'
  | 'glitch-rgb'
  | 'slide-left'
  | 'film-burn'
  | 'zoom-blur';

export type SfxPackId = 'none' | 'subtle' | 'hype' | 'cinema' | 'gaming' | 'comedy' | 'podcast';

export type SfxKind =
  | 'whoosh'
  | 'boom'
  | 'flash'
  | 'riser'
  | 'pop'
  | 'glitch'
  | 'vine-boom'
  | 'ding'
  | 'swoosh-down'
  | 'shutter'
  | 'bass-drop'
  | 'tick'
  | 'record-scratch';

export type ViralStylePresetId =
  | 'hormozi'
  | 'cinema-film'
  | 'gaming-hype'
  | 'ugc-affiliate'
  | 'clean-editorial'
  | 'drama-noir';

export interface ViralityScoreBreakdown {
  hook: number;     // 0..100
  pacing: number;   // 0..100
  emotion: number;  // 0..100
  clarity: number;  // 0..100
}

export interface ScoredHookOption {
  text: string;
  angle: string;
  score: number;    // 0..100
}

export interface AiEditDirection {
  viralStylePreset: ViralStylePresetId;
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
  hookStyle: HookStyle;
  hookFont: OverlayFontId;
  captionStyle: CaptionStyle;
  subtitleFont: OverlayFontId;
  subtitleUppercase: boolean;
  punchZoom: number;
  hookDurationSec: number;
  directorNote: string;
}

export interface CueSheetItem {
  id: string;
  assetId: string;
  assetName: string;
  startTime: number; // source in-point (sec)
  endTime: number;   // source out-point (sec)
  role: CueRole;
  label: string;
  reason: string;
  energy: number;    // 1..5
  zoom: number;      // 1..1.2
}

export interface TrendResearchFigure {
  name: string;
  role: string;
  trendAngle: string;
}

export interface TrendResearchHook {
  text: string;
  angle: string;
  score: number; // 1..100
}

export interface TrendResearchSource {
  url: string;
  title: string;
}

export interface TrendResearchResult {
  briefId?: string;
  briefSignature?: string;
  detectedFigures: TrendResearchFigure[];
  trendingTopics: string[];
  viralHooks: TrendResearchHook[];
  bestHook: string;
  recommendedPreset: ViralStylePresetId;
  directorNote: string;
  captionIdea: string;
  suggestedHashtags: string[];
  researchSummary: string;
  sources: TrendResearchSource[];
  searchedAt: number;
}

export interface SequenceProject {
  id: string;
  title: string;
  briefId: string;
  aspectRatio: AspectRatio;
  clips: TimelineClip[];
  bgmAssetId: string | null;
  bgmVolume: number;       // 0..1
  bgmStartOffset: number;  // sec inside audio asset
  subtitles: SubtitleSegment[];
  captionStyle: CaptionStyle;
  subtitleFont?: OverlayFontId;
  subtitleSize?: SubtitleSize;
  subtitleUppercase?: boolean;
  subtitleAutoEmoji?: boolean;
  subtitlePositionY: number; // 0.18..0.84 vertical position from top
  hookText: string;
  hookStyle: HookStyle;
  hookFont?: OverlayFontId;
  showHookBanner: boolean;
  hookDurationSec: number;
  persistentLabel: string;
  showPersistentLabel: boolean;
  promoBannerText?: string;
  ctaBannerText: string;
  showCtaEndCard: boolean;
  ctaEndDurationSec: number;
  suppressOverlaysOnBumper: boolean;
  suppressSubtitlesForBaked?: boolean;
  viralStylePreset?: ViralStylePresetId;
  colorGrade?: ColorGradeId;
  brightness?: number;         // 0.7..1.3 (default 1)
  contrast?: number;           // 0.7..1.4 (default 1)
  saturation?: number;         // 0..1.8 (default 1)
  filmGrain?: number;          // 0..0.35 (default 0)
  transitionStyle?: TransitionId;
  sfxPack?: SfxPackId;
  sfxVolume?: number;          // 0..1
  bgmDucking?: boolean;
  showProgressBar?: boolean;
  progressBarColor?: string;
  vignetteIntensity?: number;  // 0..0.6
  letterboxBars?: boolean;
  cutShake?: boolean;
  aiDirectorNote?: string;
  storyArc?: string;
  briefCompliance?: Array<{ rule: string; status: 'met' | 'warning'; note: string }>;
  viralityScore?: number;      // 0..99
  scoreBreakdown?: ViralityScoreBreakdown;
  cueSheet?: CueSheetItem[];
  hookOptions?: string[];
  scoredHooks?: ScoredHookOption[];
  trendResearch?: TrendResearchResult;
  watermarkText: string;
  caption: string;
  hashtags: string[];
  selectedNarrative: string;
  createdAt: number;
}

export interface EditorialConcept {
  title: string;
  theme: string;
  headline: string;
  flow: string;
}

export interface CampaignBrief {
  id: string;
  title: string;
  version: string;
  mode: ClippingMode;
  createdDate: string;
  platform: string;
  allowedPlatforms: string[];
  objective: string;
  rawBrief: string;
  aspectRatio: AspectRatio;
  minDuration: number;
  maxDuration: number;
  maxHookPercent: number;       // e.g. 40 means external hook <= 40% of total video
  requireReactionFootage: boolean;
  requireMixingAsset: boolean;  // trailer / bloopers / music
  requireBumperEnding: boolean;
  bumperLabel: string;
  requiredHashtags: string[];
  requiredCta: string;
  requiredPromoMessage?: string;
  requiredHookKeywords?: string[];
  editorialConcepts?: EditorialConcept[];
  prohibitedRules?: string[];
  editingStandards?: string[];
  endingOrder?: string;
  rawBriefParsedSignature?: string;
  optionalScreenLabel: string;
  bannedWords: string[];
  narratives: string[];
  recommendedHooks: string[];
  castList: CastMember[];
  materialSlots: RequiredAssetSlot[];
  defaultCaptionStyle: CaptionStyle;
  cpmLabel?: string;
  isCustom?: boolean;
  isPreset?: boolean;
}

export interface ComplianceCheck {
  id: string;
  label: string;
  passed: boolean;
  detail: string;
  severity: 'wajib' | 'opsional';
}

export interface PlatformGuideItem {
  name: string;
  region: 'Global' | 'Indonesia';
  cpmRange: string;
  minThreshold: string;
  payoutWindow: string;
  keyRules: string[];
}
