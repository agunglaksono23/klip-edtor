import type {
  AspectRatio,
  AssetCategory,
  CampaignBrief,
  CaptionStyle,
  ClippingMode,
  ColorGradeId,
  CueRole,
  EditorialConcept,
  FitMode,
  HookStyle,
  MediaAsset,
  OverlayFontId,
  SequenceProject,
  SfxKind,
  SfxPackId,
  SubtitleSegment,
  TransitionId,
  ViralStylePresetId,
} from '../types/clip';
import type { AIUsageRecord } from './ai/aiTaskRouter';
import type { DeviceCapabilityReport } from './capabilities/deviceCapabilities';

export type ProcessingProvenance = 'ai' | 'hybrid' | 'deterministic' | 'fallback';

export type RenderQualityProfile = 'fast' | 'balanced' | 'high';

export type ContentGenre =
  | 'podcast'
  | 'interview'
  | 'webinar'
  | 'education'
  | 'film'
  | 'news'
  | 'vlog'
  | 'promo'
  | 'event'
  | 'storytelling'
  | 'gaming'
  | 'reaction'
  | 'universal';

export interface ProductionLogEntry {
  id: string;
  timestamp: number;
  level: 'info' | 'warning' | 'error';
  stage: ProductionStageKey | 'system';
  message: string;
  provenance?: ProcessingProvenance;
  model?: string;
  latencyMs?: number;
}

export type ProductionJobStatus =
  | 'idle'
  | 'ingesting'
  | 'parsing_brief'
  | 'analyzing_assets'
  | 'understanding_scenes'
  | 'planning_story'
  | 'directing'
  | 'building_edl'
  | 'editing'
  | 'rendering'
  | 'inspecting'
  | 'revising'
  | 'finalizing'
  | 'completed'
  | 'completed_with_warnings'
  | 'failed'
  | 'cancelled';

export type ProductionStageKey =
  | 'ingesting'
  | 'parsing_brief'
  | 'analyzing_assets'
  | 'understanding_scenes'
  | 'planning_story'
  | 'directing'
  | 'building_edl'
  | 'editing'
  | 'rendering'
  | 'inspecting'
  | 'revising'
  | 'finalizing';

export interface ProductionErrorInfo {
  code: 'quota' | 'network' | 'auth' | 'timeout' | 'invalid_response' | 'cancelled' | 'media' | 'render' | 'unknown';
  message: string;
  stage: ProductionStageKey | 'unknown';
  recoverable: boolean;
  raw?: string;
}

export interface StageTimingRecord {
  stage: ProductionStageKey;
  label: string;
  status: 'pending' | 'running' | 'done' | 'warning' | 'failed' | 'skipped';
  startedAt?: number;
  endedAt?: number;
  durationMs?: number;
  detail?: string;
  provenance?: ProcessingProvenance;
}

export interface ProductionJobState {
  jobId: string;
  projectId: string;
  status: ProductionJobStatus;
  currentStage: ProductionStageKey | null;
  currentOperation: string;
  currentAssetName?: string;
  stageProgress: number; // 0..1 within current stage (real event-driven)
  completedStages: ProductionStageKey[];
  failedStages: ProductionStageKey[];
  warnings: string[];
  timings: Record<string, StageTimingRecord>;
  startedAt: number;
  updatedAt: number;
  endedAt?: number;
  totalDurationMs?: number;
  errorDetails?: ProductionErrorInfo;
  retryCount: number;
  revisionCount: number;
  maxRevisions: number;
  briefSignature?: string;
  assetsSignature?: string;
  edlSignature?: string;
  provenanceLog: Partial<Record<ProductionStageKey, ProcessingProvenance>>;
  logs?: ProductionLogEntry[];
}

export interface ProductionProgressEvent {
  jobId: string;
  status: ProductionJobStatus;
  stage: ProductionStageKey;
  operation: string;
  assetName?: string;
  completedUnits?: number;
  totalUnits?: number;
  stageProgress: number; // 0..1
  provenance?: ProcessingProvenance;
  warning?: string;
  timestamp: number;
}

// ============================================================================
// ENGINE 01 — MASTER BRIEF INTELLIGENCE
// ============================================================================

export type BriefRuleCategory =
  | 'duration'
  | 'aspect_ratio'
  | 'platform'
  | 'asset_requirement'
  | 'ending_sequence'
  | 'hook'
  | 'cta'
  | 'promo'
  | 'hashtag'
  | 'banned_word'
  | 'prohibition'
  | 'cast'
  | 'narrative'
  | 'editing_standard'
  | 'other';

export type BriefRuleValidationMethod =
  | 'duration_check'
  | 'aspect_ratio_check'
  | 'asset_presence_check'
  | 'bumper_ending_check'
  | 'hook_keyword_check'
  | 'caption_contains_check'
  | 'hashtag_presence_check'
  | 'banned_word_absent_check'
  | 'manual_review'
  | 'visual_inspection';

export interface BriefRule {
  ruleId: string;
  category: BriefRuleCategory;
  originalText: string;
  normalizedInstruction: string;
  priority: 'critical' | 'high' | 'medium' | 'low';
  mandatory: boolean;
  confidence: number; // 0..1
  sourceLocation: {
    chunkIndex: number;
    startChar: number;
    endChar: number;
    section?: string;
  };
  validationMethod: BriefRuleValidationMethod;
}

export interface BriefConflict {
  conflictId: string;
  category: BriefRuleCategory;
  description: string;
  ruleIds: string[];
  resolution: string;
  resolvedAutomatically: boolean;
}

export interface ProductionConstraints {
  aspectRatio: AspectRatio;
  minDurationSec: number;
  maxDurationSec: number;
  idealDurationSec: number;
  maxHookPercent: number;
  requiredAssetCategories: AssetCategory[];
  requireBumperEnding: boolean;
  requireReactionFootage: boolean;
  requireMixingAsset: boolean;
  requiredHashtags: string[];
  requiredHookKeywords: string[];
  requiredCta: string;
  requiredPromoMessage: string;
  bannedWords: string[];
  prohibitedRules: string[];
  editingStandards: string[];
  endingOrder: string;
  castNames: string[];
}

export interface ConstraintTaxonomy {
  /** Rules strictly required by the user's brief (blocking if violated). */
  mandatoryRules: string[];
  /** Creative preferences from user configuration (non-blocking guidance). */
  userPreferences: string[];
  /** Recommendations suggested by AI or genre analysis (optional). */
  aiRecommendations: string[];
  /** Technical limits derived from the active device/browser capabilities. */
  technicalConstraints: string[];
  /** Target platform norms (aspect ratio, safe zone, duration range). */
  platformRules: string[];
}

export interface ProductionBriefSpec {
  specVersion: 1;
  briefId: string;
  title: string;
  mode: ClippingMode;
  rawBriefText: string;
  rawBriefSignature: string;
  chunkCount: number;
  parsedWith: ProcessingProvenance;
  normalizedBrief: CampaignBrief;
  rules: BriefRule[];
  editorialConcepts: EditorialConcept[];
  conflicts: BriefConflict[];
  constraints: ProductionConstraints;
  constraintTaxonomy?: ConstraintTaxonomy;
  detectedGenre?: ContentGenre;
  missingRequiredMaterials: Array<{
    category: AssetCategory;
    label: string;
    reason: string;
  }>;
  coverageWarnings: string[];
  parsedAt: number;
}

// ============================================================================
// ENGINE 02 — MEDIA INTELLIGENCE
// ============================================================================

export interface SpeechSegment {
  start: number;
  end: number;
  text?: string;
  confidence: number;
  speakerLabel?: string;
  needsReview?: boolean;
}

export interface SilenceInterval {
  start: number;
  end: number;
}

export interface AudioProfile {
  hasAudio: boolean;
  speechPresence: number; // 0..1
  speechSegments: SpeechSegment[];
  silenceIntervals: SilenceInterval[];
  estimatedLoudnessDb: number | null;
  peakAmplitude: number | null;
  clippingRatio: number; // 0..1
  hasBackgroundMusic: boolean;
  noiseFloor: number | null;
  audioPeaks: Array<{ start: number; end: number; score: number }>;
  beats?: number[];
  bpm?: number;
  beatConfidence?: number;
  speakerChangesDetected?: boolean;
}

export interface VisualProfile {
  width: number;
  height: number;
  aspectRatio: number;
  estimatedFps?: number;
  codec?: string;
  shotBoundaries: number[];
  facePresence: number; // 0..1
  visualQuality: number; // 0..1
  motionIntensity: number; // 0..1
  blurScore: number; // 0..1 (higher = blurrier)
  lightingScore: number; // 0..1 (0.5..0.85 balanced)
  dominantColors: string[];
  hasEmbeddedSubtitles: boolean;
  importantObjects: string[];
}

export interface AssetAnalysisResult {
  analysisVersion: number;
  assetId: string;
  fingerprint: string;
  name: string;
  kind: 'video' | 'audio';
  duration: number;
  sizeBytes: number;
  inferredCategory: AssetCategory;
  categoryConfidence: number; // 0..1
  visualSummary: string;
  matchesBrief: boolean;
  briefNote?: string;
  aiOrderRank: number;
  visual?: VisualProfile;
  audio: AudioProfile;
  transcriptRows: Array<{
    start: number;
    end: number;
    text: string;
    highlightWord?: string;
    confidence?: number;
  }>;
  transcriptSource: ProcessingProvenance | 'none';
  storyboardBase64?: string;
  frameTimestamps?: number[];
  analyzedAt: number;
  provenance: ProcessingProvenance;
  status: 'analyzed' | 'partial' | 'skipped' | 'failed';
  errorMessage?: string;
  warnings?: string[];
  briefContextKey?: string;
}

// ============================================================================
// ENGINE 03 — SEMANTIC ASSET INTELLIGENCE
// ============================================================================

export interface SceneMoment {
  momentId: string;
  assetId: string;
  assetName: string;
  sourceStart: number;
  sourceEnd: number;
  sceneDescription: string;
  transcript: string;
  speakerNames: string[];
  visibleSubjects: string[];
  actions: string[];
  emotions: string[];
  visualContext: string;
  audioContext: string;
  narrativeRole: CueRole;
  relevanceScore: number; // 0..100
  hookPotential: number; // 0..100
  emotionalIntensity: number; // 0..100
  comedicPotential: number; // 0..100
  visualQuality: number; // 0..100
  energy: number; // 1..5
  confidence: number; // 0..1
  isVerifiedFact: boolean;
  topic?: string;
  aiRationale?: string;
  provenance: ProcessingProvenance;
}

export interface DuplicateGroup {
  groupId: string;
  canonicalAssetId: string;
  duplicateAssetIds: string[];
  reason: 'same_content_aspect_variant' | 'near_identical_name_duration' | 'identical_fingerprint';
  confidence: number;
}

export interface SemanticAssetIndex {
  moments: SceneMoment[];
  duplicates: DuplicateGroup[];
  assetCategories: Record<string, AssetCategory>;
  totalAssets: number;
  analyzedAssets: number;
  unanalyzedAssetIds: string[];
  builtWith: ProcessingProvenance;
}

// ============================================================================
// ENGINE 04 — STORY INTELLIGENCE
// ============================================================================

export type NarrativeTemplateId =
  | 'cold_open_arc'
  | 'question_answer'
  | 'interview_qa'
  | 'educational_breakdown'
  | 'problem_demo_cta'
  | 'problem_explanation_solution'
  | 'teaser_reveal_promo'
  | 'reaction_callback'
  | 'highlight_compilation'
  | 'emotional_storytelling'
  | 'narrative_recap'
  | 'event_recap'
  | 'brief_custom';

export interface StoryCandidateScore {
  briefCompliance: number; // 0..100
  storyCoherence: number; // 0..100
  contextPreservation: number; // 0..100
  dialogueCompleteness: number; // 0..100
  visualContinuity: number; // 0..100
  hookStrength: number; // 0..100
  emotionalProgression: number; // 0..100
  comedicPayoff: number; // 0..100
  durationCompliance: number; // 0..100
  assetQuality: number; // 0..100
  repetitionAvoidance: number; // 0..100
  weightedTotal: number; // 0..100
}

export interface StoryCandidate {
  candidateId: string;
  title: string;
  template: NarrativeTemplateId;
  summary: string;
  storyArc: string;
  hookText: string;
  momentIds: string[];
  moments: SceneMoment[];
  estimatedDurationSec: number;
  score: StoryCandidateScore;
  warnings: string[];
  aiRationale?: string;
  provenance: ProcessingProvenance;
}

export interface StoryPlan {
  selectedCandidateId: string;
  candidates: StoryCandidate[];
  selected: StoryCandidate;
  selectionReason: string;
  builtWith: ProcessingProvenance;
}

// ============================================================================
// ENGINE 05 — AI CREATIVE DIRECTOR
// ============================================================================

export interface CreativeDirectionSpec {
  styleId: ViralStylePresetId;
  mode: ClippingMode;
  storytellingApproach: string;
  hookTreatment: {
    style: HookStyle;
    font: OverlayFontId;
    durationSec: number;
    enableBanner: boolean;
  };
  cuttingRhythm: 'tight' | 'balanced' | 'cinematic' | 'conversational';
  transitionStrategy: TransitionId;
  colorTreatment: {
    grade: ColorGradeId;
    brightness: number;
    contrast: number;
    saturation: number;
    vignetteIntensity: number;
    letterboxBars: boolean;
    filmGrain: number;
  };
  subtitleTreatment: {
    style: CaptionStyle;
    font: OverlayFontId;
    uppercase: boolean;
    autoEmoji: boolean;
    positionY: number;
  };
  audioStrategy: {
    sfxPack: SfxPackId;
    sfxVolume: number;
    bgmDucking: boolean;
    bgmVolume: number;
    normalizeLoudness: boolean;
  };
  framingStrategy: {
    defaultPunchZoom: number;
    cutShake: boolean;
    enableFaceTracking: boolean;
    enableBeatSync: boolean;
  };
  motionGraphics: {
    showProgressBar: boolean;
    progressBarColor: string;
    showCtaEndCard: boolean;
    ctaEndDurationSec: number;
    suppressOverlaysOnBumper: boolean;
  };
  directorNote: string;
  rationale: string[];
  provenance: ProcessingProvenance;
}

// ============================================================================
// ENGINE 06 — MASTER EDL
// ============================================================================

export interface EDLSfxCue {
  id: string;
  seqTime: number;
  kind: SfxKind;
  volume: number;
  reason: string;
}

export interface EDLOverlayCue {
  id: string;
  type: 'hook' | 'persistent_label' | 'promo' | 'cta' | 'progress_bar';
  text: string;
  seqStart: number;
  seqEnd: number;
}

export interface EDLItem {
  edlItemId: string;
  order: number;
  assetId: string;
  assetName: string;
  category: AssetCategory;
  momentId?: string;
  sourceStart: number;
  sourceEnd: number;
  seqStart: number;
  seqEnd: number;
  narrativeRole: CueRole;
  speed: number;
  fitMode: FitMode;
  focusStart: { x: number; y: number };
  focusEnd?: { x: number; y: number };
  zoom: number;
  kenBurnsZoom?: number;
  flipX?: boolean;
  transitionIn: TransitionId;
  colorGrade: ColorGradeId;
  subtitleIds: string[];
  audioGain: number;
  hasBakedSubtitles?: boolean;
  rationale: string;
  lockedByUser?: boolean;
}

export interface MasterEDL {
  edlVersion: 1;
  edlId: string;
  projectId: string;
  briefSpecSignature: string;
  aspectRatio: AspectRatio;
  totalDurationSec: number;
  bodyDurationSec: number;
  items: EDLItem[];
  subtitles: SubtitleSegment[];
  bgmAssetId: string | null;
  bgmVolume: number;
  bgmStartOffset: number;
  bgmDucking: boolean;
  sfxCues: EDLSfxCue[];
  overlayCues: EDLOverlayCue[];
  direction: CreativeDirectionSpec;
  storyCandidateId: string;
  hookText: string;
  caption: string;
  hashtags: string[];
  promoBannerText?: string;
  ctaBannerText: string;
  persistentLabel: string;
  validationErrors: string[];
  validationWarnings: string[];
  createdAt: number;
  updatedAt: number;
}

// ============================================================================
// ENGINE 07 — RENDERING & VALIDATION
// ============================================================================

export type RenderProfileResolution = 720 | 1080;
export type RenderProfileFps = 30 | 60;

export interface RenderedMediaInspection {
  verified: boolean;
  containerFormat: 'mp4' | 'webm' | 'unknown';
  mimeType: string;
  extensionMatchesContainer: boolean;
  fileSizeBytes: number;
  measuredDurationSec: number | null;
  expectedDurationSec: number;
  durationDeltaSec: number | null;
  measuredWidth: number | null;
  measuredHeight: number | null;
  expectedWidth: number;
  expectedHeight: number;
  playableInBrowser: boolean;
  blackFrameRatio: number | null;
  avgSharpness: number | null;
  avgLuminance: number | null;
  freezeFrameDetected: boolean | null;
  sampledFrameCount: number;
  sampledFramesBase64: string[];
  audioVerified: boolean;
  audioPeak: number | null;
  audioRmsDb: number | null;
  audioClippingRatio: number | null;
  audioSilenceRatio: number | null;
  errors: string[];
  warnings: string[];
}

export interface RenderExecutionResult {
  blob: Blob;
  extension: 'mp4' | 'webm';
  mimeType: string;
  engine: 'webcodecs' | 'mediarecorder';
  durationSec: number;
  sizeBytes: number;
  renderedFrames: number;
  width: number;
  height: number;
  fps: RenderProfileFps;
  renderTimeMs: number;
  fallbackNotice?: string;
  inspection: RenderedMediaInspection;
}

// ============================================================================
// ENGINE 08 — AI VIDEO CRITIC & QC
// ============================================================================

export type QCStatus = 'PASS' | 'WARNING' | 'FAIL' | 'NOT_VERIFIABLE';
export type QCSeverity = 'critical' | 'major' | 'minor' | 'info';

export type QCCategory =
  | 'brief_compliance'
  | 'opening_hook'
  | 'story_coherence'
  | 'scene_continuity'
  | 'dialogue_clarity'
  | 'subtitle_sync'
  | 'subtitle_readability'
  | 'visual_framing'
  | 'color_consistency'
  | 'audio_balance'
  | 'sfx_appropriateness'
  | 'transition_quality'
  | 'ending_quality'
  | 'cta_presence'
  | 'technical_integrity';

export interface QCFinding {
  issueId: string;
  status: QCStatus;
  severity: QCSeverity;
  category: QCCategory;
  timestamp: number | null;
  evidence: string;
  explanation: string;
  suggestedCorrection: string;
  affectedEDLItems: string[];
  confidence: number; // 0..1
  mandatory: boolean;
  source: ProcessingProvenance;
}

export interface QualityScoreReport {
  mandatoryComplianceScore: number; // 0..100
  mandatoryPassed: boolean;
  technicalQualityScore: number; // 0..100
  creativeQualityScore: number; // 0..100 (explicitly an estimate!)
  creativeBreakdown: {
    hook: number;
    storytelling: number;
    pacing: number;
    emotionalEngagement: number;
    clarity: number;
    ending: number;
  };
  viralEstimateLabel: string; // explicitly labeled as estimate, never a promise
  publicationReady: boolean;
  publicationStatus: 'READY' | 'READY_WITH_WARNINGS' | 'BLOCKED';
  blockingReasons: string[];
}

export interface VideoQCReport {
  reportId: string;
  revisionIndex: number;
  inspectedRenderedOutput: boolean;
  criticProvenance: ProcessingProvenance;
  findings: QCFinding[];
  scores: QualityScoreReport;
  summary: string;
  createdAt: number;
}

// ============================================================================
// ENGINE 09 — SELF-REVISION
// ============================================================================

export interface RevisionAction {
  actionId: string;
  issueId: string;
  type:
    | 'trim_to_budget'
    | 'move_bumper_last'
    | 'fix_caption_and_hashtags'
    | 'scrub_banned_words'
    | 'ensure_hook_keyword'
    | 'adjust_audio_gain'
    | 'reduce_bgm_volume'
    | 'switch_fit_blur'
    | 'fix_subtitle_overflow'
    | 'adjust_subtitle_position'
    | 'soften_transitions'
    | 'enable_cta_endcard';
  description: string;
  affectedEDLItems: string[];
  applied: boolean;
}

export interface RevisionRecord {
  revisionIndex: number;
  signature: string;
  actions: RevisionAction[];
  beforeComplianceScore: number;
  beforeTechnicalScore: number;
  beforeCreativeScore: number;
  afterComplianceScore?: number;
  afterTechnicalScore?: number;
  afterCreativeScore?: number;
  improved: boolean;
  timestamp: number;
}

export interface SelfRevisionOutcome {
  finalEDL: MasterEDL;
  finalProject: SequenceProject;
  finalRender: RenderExecutionResult | null;
  finalQC: VideoQCReport;
  revisions: RevisionRecord[];
  stoppedReason: 'all_passed' | 'max_revisions' | 'no_actionable_fixes' | 'duplicate_revision_prevented' | 'cancelled' | 'render_unavailable';
}

// ============================================================================
// ENGINE 10 — PUBLICATION PACKAGE
// ============================================================================

export interface PublicationPackage {
  packageId: string;
  projectId: string;
  title: string;
  aspectRatio: AspectRatio;
  durationSec: number;
  resolution: string;
  fps: number;
  containerFormat: 'mp4' | 'webm' | 'none';
  audioInfo: {
    hasAudio: boolean;
    rmsDb: number | null;
    peak: number | null;
    normalized: boolean;
    bgmUsed: boolean;
    duckingEnabled: boolean;
  };
  caption: string;
  fullCaption: string;
  requiredHashtags: string[];
  suggestedHashtags: string[];
  cta: string;
  hookText: string;
  videoBlob?: Blob;
  videoSizeBytes?: number;
  thumbnailDataUrl?: string;
  thumbnailBlob?: Blob;
  srtContent: string;
  edlJson: string;
  qcReport: VideoQCReport;
  revisions: RevisionRecord[];
  briefSpec: ProductionBriefSpec;
  missingMaterials: ProductionBriefSpec['missingRequiredMaterials'];
  alternativeCandidate?: {
    candidateId: string;
    title: string;
    storyArc: string;
    estimatedDurationSec: number;
  };
  generatedAt: number;
}

// ============================================================================
// FULL AUTONOMOUS PRODUCTION RESULT
// ============================================================================

export interface ProductionRunResult {
  job: ProductionJobState;
  briefSpec: ProductionBriefSpec;
  assetAnalyses: AssetAnalysisResult[];
  semanticIndex: SemanticAssetIndex;
  storyPlan: StoryPlan;
  direction: CreativeDirectionSpec;
  masterEDL: MasterEDL;
  project: SequenceProject;
  renderResult: RenderExecutionResult | null;
  qcReport: VideoQCReport;
  revisions: RevisionRecord[];
  publicationPackage: PublicationPackage;
  updatedAssets: MediaAsset[];
  aiUsage?: AIUsageRecord[];
  deviceCapabilities?: DeviceCapabilityReport;
  logs?: ProductionLogEntry[];
  analysisMethodSummary?: string;
  qualityProfile?: RenderQualityProfile;
}
