import { memo, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  AudioLines,
  BookmarkPlus,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  FileUp,
  Flame,
  Focus,
  Layers,
  Loader2,
  Music,
  Plus,
  Scissors,
  Search,
  Sparkles,
  Trash2,
  Volume2,
  Wand2,
  ZoomIn,
} from 'lucide-react';
import type {
  CampaignBrief,
  CaptionStyle,
  ColorGradeId,
  OverlayFontId,
  SequenceProject,
  SfxKind,
  SfxPackId,
  SubtitleSegment,
  SubtitleSize,
  TimelineClip,
  TransitionId,
  ViralStylePresetId,
} from '../types/clip';
import {
  composeFullCaption,
  resolveCueSheetSeekTimes,
  validateProjectAgainstBrief,
} from '../utils/briefEngine';
import {
  HOOK_STYLE_META,
  OVERLAY_FONT_LIST,
} from '../utils/overlayStyles';
import {
  COLOR_GRADE_LIST,
  SFX_PACK_LIST,
  TRANSITION_LIST,
  VIRAL_STYLE_PRESETS,
} from '../utils/viralStyles';
import { playLiveSfx } from '../utils/sfxEngine';
import { CUE_ROLE_META, formatCueStamp } from '../utils/cueSheetEngine';
import { scoreHookText } from '../utils/localSmartAnalyzer';

type InspectorTab = 'edit' | 'ai' | 'check';

interface InspectorPanelProps {
  project: SequenceProject;
  brief: CampaignBrief;
  activeModeLabel: string;
  transcript: string;
  isAnalyzing: boolean;
  isExtractingAudio: boolean;
  isCuttingSilence: boolean;
  isScanningAssets: boolean;
  isFullAutoRunning: boolean;
  aiHealthError: string | null;
  aiScanSummary: string | null;
  aiScanError: string | null;
  hasAnyVideoAsset: boolean;
  pacingNotice: string | null;
  analyzeStatus: string | null;
  analyzeError: string | null;
  getCurrentPlayhead: () => number;
  onChangeTranscript: (text: string) => void;
  onRunAiAnalysis: () => void;
  onAutoSubtitleFromAudio: () => void;
  onAutoJumpCutSilence: () => void;
  onApplyAutoPunchZoom: () => void;
  onScanAssetsWithAi: () => void;
  onOneClickFullAutoCut: () => void;
  onImportSrt: (rawText: string) => { count: number };
  onChunkSubtitles: () => number;
  onSaveHookVariantsToQueue: (hooks: string[]) => number;
  onUpdateProject: (patch: Partial<SequenceProject>) => void;
  onApplyViralPreset: (presetId: ViralStylePresetId) => void;
  onSaveToQueue: () => void;
  onSeekToTime?: (seqTime: number) => void;
  selectedClip?: TimelineClip | null;
  onUpdateClip?: (clipId: string, patch: Partial<TimelineClip>) => void;
  isResearchingTrends?: boolean;
  trendError?: string | null;
  onResearchTrends?: (topicHint?: string) => Promise<unknown>;
  isRunningLocalSmart?: boolean;
  bgmBpm?: number;
  hasBgmAsset?: boolean;
  onBeatSyncCuts?: () => void;
  onAutoTrackSubjects?: () => void;
  onFindLocalHighlights?: () => void;
  onRewriteHookAi: () => Promise<{
    hooks: string[];
    caption: string;
    suggestedHashtags?: string[];
    latencyMs?: number;
  } | null>;
}

const SFX_PREVIEW_BUTTONS: Array<{ kind: SfxKind; label: string }> = [
  { kind: 'whoosh', label: 'Whoosh' },
  { kind: 'boom', label: 'Boom' },
  { kind: 'flash', label: 'Flash' },
  { kind: 'pop', label: 'Pop' },
  { kind: 'glitch', label: 'Glitch' },
  { kind: 'riser', label: 'Riser' },
];

const CAPTION_PRESETS: Array<{ id: CaptionStyle; label: string; sampleClass: string }> = [
  { id: 'bold-pop', label: 'Hormozi', sampleClass: 'font-black text-[#FFD93D]' },
  { id: 'karaoke-amber', label: 'Karaoke', sampleClass: 'font-bold text-[#FF5A1F]' },
  { id: 'box-highlight', label: 'Kotak', sampleClass: 'rounded bg-black px-1.5 py-0.5 text-white' },
  { id: 'clean-editorial', label: 'Bersih', sampleClass: 'font-semibold text-white' },
];

const SIZE_OPTIONS: Array<{ id: SubtitleSize; label: string }> = [
  { id: 'sm', label: 'S' },
  { id: 'md', label: 'M' },
  { id: 'lg', label: 'L' },
];

export const InspectorPanel = memo(function InspectorPanel({
  project,
  brief,
  activeModeLabel,
  transcript,
  isAnalyzing,
  isExtractingAudio,
  isCuttingSilence,
  isScanningAssets,
  isFullAutoRunning,
  aiHealthError,
  aiScanSummary,
  aiScanError,
  hasAnyVideoAsset,
  pacingNotice,
  analyzeStatus,
  analyzeError,
  getCurrentPlayhead,
  onChangeTranscript,
  onRunAiAnalysis,
  onAutoSubtitleFromAudio,
  onAutoJumpCutSilence,
  onApplyAutoPunchZoom,
  onScanAssetsWithAi,
  onOneClickFullAutoCut,
  onImportSrt,
  onChunkSubtitles,
  onSaveHookVariantsToQueue,
  onUpdateProject,
  onApplyViralPreset,
  onSaveToQueue,
  onSeekToTime,
  selectedClip,
  onUpdateClip,
  isResearchingTrends,
  trendError,
  onResearchTrends,
  isRunningLocalSmart,
  bgmBpm,
  hasBgmAsset,
  onBeatSyncCuts,
  onAutoTrackSubjects,
  onFindLocalHighlights,
  onRewriteHookAi,
}: InspectorPanelProps) {
  const [tab, setTab] = useState<InspectorTab>('edit');
  const [copied, setCopied] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [abSavedCount, setAbSavedCount] = useState<number | null>(null);
  const [hookLoading, setHookLoading] = useState(false);
  const [hookSuggestions, setHookSuggestions] = useState<string[]>([]);
  const [hookLatency, setHookLatency] = useState<number | null>(null);
  const [hookError, setHookError] = useState<string | null>(null);
  const [srtNotice, setSrtNotice] = useState<string | null>(null);
  const [trendHint, setTrendHint] = useState<string>('');
  const srtInputRef = useRef<HTMLInputElement>(null);

  const compliance = useMemo(
    () => validateProjectAgainstBrief(project, brief),
    [project, brief]
  );

  const hookScore = useMemo(() => scoreHookText(project.hookText), [project.hookText]);

  const progressPct =
    compliance.totalCount > 0 ? (compliance.passedCount / compliance.totalCount) * 100 : 0;

  const handleCopyCaption = async () => {
    try {
      await navigator.clipboard.writeText(composeFullCaption(project.caption, project.hashtags));
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Ignore
    }
  };

  const handleAddSubtitle = () => {
    const start = Number(Math.max(0, getCurrentPlayhead()).toFixed(1));
    const seg: SubtitleSegment = {
      id: `sub-${Date.now()}`,
      start,
      end: Number((start + 3).toFixed(1)),
      text: 'Teks subtitle baru',
    };
    onUpdateProject({
      subtitles: [...project.subtitles, seg].sort((a, b) => a.start - b.start),
    });
  };

  const handleUpdateSubtitle = (id: string, patch: Partial<SubtitleSegment>) => {
    onUpdateProject({
      subtitles: project.subtitles.map((s) => (s.id === id ? { ...s, ...patch } : s)),
    });
  };

  const handleDeleteSubtitle = (id: string) => {
    onUpdateProject({
      subtitles: project.subtitles.filter((s) => s.id !== id),
    });
  };

  const handleGenerateHooks = async () => {
    setHookError(null);
    setHookLoading(true);
    try {
      const res = await onRewriteHookAi();
      if (res?.hooks) setHookSuggestions(res.hooks);
      if (res?.latencyMs) setHookLatency(res.latencyMs);
      if (res?.caption) {
        onUpdateProject({
          caption: res.caption,
          hashtags:
            project.hashtags.length === 0 && Array.isArray(res.suggestedHashtags)
              ? res.suggestedHashtags
              : project.hashtags,
        });
      }
    } catch (err) {
      setHookError(err instanceof Error ? err.message : 'Gagal membuat hook AI.');
    } finally {
      setHookLoading(false);
    }
  };

  return (
    <aside className="flex flex-col border-t border-[#232730] bg-[#111317] lg:h-full lg:overflow-hidden lg:border-l lg:border-t-0">
      {/* Minimal Underline Tabs */}
      <div
        className="flex h-10 shrink-0 items-center border-b border-[#232730] px-2"
        role="tablist"
        aria-label="Inspektor edit dan AI"
      >
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'edit'}
          onClick={() => setTab('edit')}
          className={`relative flex h-full flex-1 items-center justify-center whitespace-nowrap text-xs font-semibold transition-colors ${
            tab === 'edit' ? 'text-[#F4F5F7]' : 'text-[#6E7685] hover:text-[#D4D8E0]'
          }`}
        >
          Edit
          {tab === 'edit' && (
            <span className="absolute inset-x-3 bottom-0 h-[2px] rounded-t bg-[#FF5A1F]" />
          )}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'ai'}
          onClick={() => setTab('ai')}
          className={`relative flex h-full flex-1 items-center justify-center whitespace-nowrap text-xs font-semibold transition-colors ${
            tab === 'ai' ? 'text-[#F4F5F7]' : 'text-[#6E7685] hover:text-[#D4D8E0]'
          }`}
        >
          AI Cepat
          {tab === 'ai' && (
            <span className="absolute inset-x-3 bottom-0 h-[2px] rounded-t bg-[#FF5A1F]" />
          )}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'check'}
          onClick={() => setTab('check')}
          className={`relative flex h-full flex-1 items-center justify-center whitespace-nowrap text-xs font-semibold transition-colors ${
            tab === 'check' ? 'text-[#F4F5F7]' : 'text-[#6E7685] hover:text-[#D4D8E0]'
          }`}
        >
          Cek {compliance.passedCount}/{compliance.totalCount}
          {tab === 'check' && (
            <span className="absolute inset-x-3 bottom-0 h-[2px] rounded-t bg-[#FF5A1F]" />
          )}
        </button>
      </div>

      <div className="flex-1 space-y-4 overflow-y-auto p-3.5">
        {tab === 'edit' && (
          <div className="space-y-4">
            {/* Gaya Viral Pro — 6 one-click researched presets */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <h2 className="text-xs font-semibold text-[#F4F5F7]">Gaya Viral Pro</h2>
                <span className="font-mono text-[9.5px] text-[#9CA3B0]">1-Klik</span>
              </div>
              <div className="grid grid-cols-2 gap-1.5" data-testid="viral-preset-gallery">
                {VIRAL_STYLE_PRESETS.map((preset) => {
                  const active = (project.viralStylePreset ?? 'clean-editorial') === preset.id;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      data-testid={`preset-card-${preset.id}`}
                      onClick={() => onApplyViralPreset(preset.id)}
                      className={`group rounded-md border px-2 py-1.5 text-left transition-colors ${
                        active
                          ? 'border-[#FF5A1F] bg-[#1E1512]'
                          : 'border-[#232730] bg-[#181B21] hover:border-[#3A4150]'
                      }`}
                    >
                      <div className="flex items-center gap-1.5">
                        <span
                          className="h-2.5 w-1 shrink-0 rounded-full"
                          style={{ backgroundColor: preset.accentColor }}
                          aria-hidden="true"
                        />
                        <span className="truncate text-[11px] font-semibold text-[#F4F5F7]">
                          {preset.label}
                        </span>
                      </div>
                      <span className="mt-0.5 block truncate pl-2.5 text-[9.5px] text-[#9CA3B0]">
                        {preset.niche}
                      </span>
                    </button>
                  );
                })}
              </div>

              {/* Media finishing helpers complementing Gemini AI */}
              {(onBeatSyncCuts || onAutoTrackSubjects || onFindLocalHighlights) && (
                <div className="space-y-1.5 border-t border-[#232730] pt-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[10.5px] font-semibold text-[#D4D8E0]">
                      Alat Finishing Media
                    </span>
                    {bgmBpm && bgmBpm > 0 ? (
                      <span className="font-mono text-[9.5px] text-[#FFD93D] tabular-nums">
                        {bgmBpm} BPM
                      </span>
                    ) : (
                      <span className="text-[9.5px] text-[#6E7685]">Pendamping AI</span>
                    )}
                  </div>
                  <div className="grid grid-cols-3 gap-1">
                    <button
                      type="button"
                      disabled={isRunningLocalSmart || project.clips.length === 0 || !onAutoTrackSubjects}
                      onClick={onAutoTrackSubjects}
                      title="Lacak posisi wajah/pembicara otomatis menjadi keyframe pan 9:16"
                      className="flex flex-col items-center gap-0.5 rounded-md border border-[#232730] bg-[#181B21] px-1 py-1.5 text-[9.5px] font-medium text-[#E2E8F0] transition-colors hover:border-[#FF5A1F] disabled:opacity-40"
                    >
                      <Focus className="h-3.5 w-3.5 text-[#FF5A1F]" aria-hidden="true" />
                      <span>Track Wajah</span>
                    </button>
                    <button
                      type="button"
                      disabled={isRunningLocalSmart || !hasAnyVideoAsset || !onFindLocalHighlights}
                      onClick={onFindLocalHighlights}
                      title="Cari cepat momen energi audio tertinggi sebagai bahan tambahan"
                      className="flex flex-col items-center gap-0.5 rounded-md border border-[#232730] bg-[#181B21] px-1 py-1.5 text-[9.5px] font-medium text-[#E2E8F0] transition-colors hover:border-[#FF5A1F] disabled:opacity-40"
                    >
                      <Flame className="h-3.5 w-3.5 text-[#FFD93D]" aria-hidden="true" />
                      <span>Puncak</span>
                    </button>
                    <button
                      type="button"
                      disabled={isRunningLocalSmart || !hasBgmAsset || project.clips.length < 2 || !onBeatSyncCuts}
                      onClick={onBeatSyncCuts}
                      title="Deteksi ketukan musik latar & selaraskan potongan klip ke beat"
                      className="flex flex-col items-center gap-0.5 rounded-md border border-[#232730] bg-[#181B21] px-1 py-1.5 text-[9.5px] font-medium text-[#E2E8F0] transition-colors hover:border-[#FF5A1F] disabled:opacity-40"
                    >
                      <Music className="h-3.5 w-3.5 text-[#22C55E]" aria-hidden="true" />
                      <span>Beat-Sync</span>
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Efek, Warna & Transisi */}
            <div className="space-y-2 border-t border-[#232730] pt-3">
              <h2 className="text-xs font-semibold text-[#F4F5F7]">Efek, Warna & Transisi</h2>
              <div className="grid grid-cols-2 gap-1.5">
                <div className="space-y-1">
                  <label htmlFor="color-grade-select" className="block text-[10px] text-[#6E7685]">
                    Filter Warna
                  </label>
                  <select
                    id="color-grade-select"
                    value={project.colorGrade ?? 'none'}
                    onChange={(e) =>
                      onUpdateProject({ colorGrade: e.target.value as ColorGradeId })
                    }
                    className="w-full rounded-md border border-[#232730] bg-[#181B21] px-2 py-1 text-[11px] text-[#F4F5F7] focus:border-[#FF5A1F] focus:outline-none"
                  >
                    {COLOR_GRADE_LIST.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="space-y-1">
                  <label htmlFor="transition-select" className="block text-[10px] text-[#6E7685]">
                    Transisi Cut
                  </label>
                  <select
                    id="transition-select"
                    value={project.transitionStyle ?? 'none'}
                    onChange={(e) =>
                      onUpdateProject({ transitionStyle: e.target.value as TransitionId })
                    }
                    className="w-full rounded-md border border-[#232730] bg-[#181B21] px-2 py-1 text-[11px] text-[#F4F5F7] focus:border-[#FF5A1F] focus:outline-none"
                  >
                    {TRANSITION_LIST.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="space-y-1">
                <div className="flex items-center justify-between text-[10.5px] text-[#6E7685]">
                  <span>Vignette Sinema</span>
                  <span className="font-mono text-[#F4F5F7] tabular-nums">
                    {Math.round((project.vignetteIntensity ?? 0) * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={0.55}
                  step={0.02}
                  value={project.vignetteIntensity ?? 0}
                  onChange={(e) =>
                    onUpdateProject({ vignetteIntensity: Number(e.target.value) })
                  }
                  aria-label="Intensitas Vignette"
                  className="studio-slider w-full"
                />
              </div>

              <div className="grid grid-cols-3 gap-1">
                <button
                  type="button"
                  onClick={() => onUpdateProject({ letterboxBars: !project.letterboxBars })}
                  className={`rounded border px-1.5 py-1 text-[10px] font-medium transition-colors ${
                    project.letterboxBars
                      ? 'border-[#FF5A1F]/70 bg-[#FF5A1F]/15 text-[#FFB094]'
                      : 'border-[#232730] bg-[#181B21] text-[#9CA3B0]'
                  }`}
                >
                  Letterbox
                </button>
                <button
                  type="button"
                  onClick={() => onUpdateProject({ showProgressBar: !project.showProgressBar })}
                  className={`rounded border px-1.5 py-1 text-[10px] font-medium transition-colors ${
                    project.showProgressBar
                      ? 'border-[#FF5A1F]/70 bg-[#FF5A1F]/15 text-[#FFB094]'
                      : 'border-[#232730] bg-[#181B21] text-[#9CA3B0]'
                  }`}
                >
                  Progress Bar
                </button>
                <button
                  type="button"
                  onClick={() => onUpdateProject({ cutShake: !project.cutShake })}
                  className={`rounded border px-1.5 py-1 text-[10px] font-medium transition-colors ${
                    project.cutShake
                      ? 'border-[#FF5A1F]/70 bg-[#FF5A1F]/15 text-[#FFB094]'
                      : 'border-[#232730] bg-[#181B21] text-[#9CA3B0]'
                  }`}
                >
                  Shake Cut
                </button>
              </div>
            </div>

            {/* Fokus Wajah / Reframe (controls focusX & focusY for fill-cropped clips) */}
            {selectedClip && onUpdateClip && (
              <div className="space-y-2 border-t border-[#232730] pt-3">
                <div className="flex items-center justify-between">
                  <h2 className="text-xs font-semibold text-[#F4F5F7]">Fokus Wajah / Reframe</h2>
                  <span className="truncate pl-2 font-mono text-[9.5px] text-[#9CA3B0]">
                    {selectedClip.fitMode === 'fill' ? 'Full' : 'Fit'}
                  </span>
                </div>
                {selectedClip.fitMode === 'fill' ? (
                  <>
                    <div className="space-y-1">
                      <div className="flex items-center justify-between text-[10.5px] text-[#6E7685]">
                        <span>Posisi Horizontal (X)</span>
                        <span className="font-mono text-[#F4F5F7] tabular-nums">
                          {Math.round(selectedClip.focusX * 100)}%
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={1}
                        step={0.02}
                        value={selectedClip.focusX}
                        onChange={(e) =>
                          onUpdateClip(selectedClip.id, { focusX: Number(e.target.value) })
                        }
                        aria-label="Fokus horizontal klip"
                        className="studio-slider w-full"
                      />
                    </div>
                    <div className="space-y-1">
                      <div className="flex items-center justify-between text-[10.5px] text-[#6E7685]">
                        <span>Posisi Vertikal (Y)</span>
                        <span className="font-mono text-[#F4F5F7] tabular-nums">
                          {Math.round(selectedClip.focusY * 100)}%
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={1}
                        step={0.02}
                        value={selectedClip.focusY}
                        onChange={(e) =>
                          onUpdateClip(selectedClip.id, { focusY: Number(e.target.value) })
                        }
                        aria-label="Fokus vertikal klip"
                        className="studio-slider w-full"
                      />
                    </div>
                    <div className="grid grid-cols-5 gap-1">
                      {(
                        [
                          { label: 'Kiri', patch: { focusX: 0.2 } },
                          { label: 'Tengah', patch: { focusX: 0.5 } },
                          { label: 'Kanan', patch: { focusX: 0.8 } },
                          { label: 'Atas', patch: { focusY: 0.2 } },
                          { label: 'Tgh Y', patch: { focusY: 0.5 } },
                        ] as const
                      ).map((p) => (
                        <button
                          key={p.label}
                          type="button"
                          onClick={() => onUpdateClip(selectedClip.id, p.patch)}
                          className="rounded border border-[#232730] bg-[#181B21] py-1 text-[9.5px] font-medium text-[#D4D8E0] hover:border-[#FF5A1F] hover:text-white"
                        >
                          {p.label}
                        </button>
                      ))}
                    </div>
                    <div className="space-y-1 pt-1">
                      <span className="block text-[10px] text-[#6E7685]">
                        Gerak Kamera (Keyframe)
                      </span>
                      <div className="grid grid-cols-4 gap-1">
                        {(
                          [
                            {
                              label: 'Diam',
                              active:
                                selectedClip.focusEndX === undefined &&
                                !selectedClip.kenBurnsZoom,
                              patch: {
                                focusEndX: undefined,
                                focusEndY: undefined,
                                kenBurnsZoom: 0,
                              },
                            },
                            {
                              label: 'Kiri→Knn',
                              active:
                                selectedClip.focusX < 0.35 &&
                                (selectedClip.focusEndX ?? 0) > 0.65,
                              patch: {
                                focusX: 0.2,
                                focusEndX: 0.8,
                                focusEndY: selectedClip.focusY,
                              },
                            },
                            {
                              label: 'Knn→Kiri',
                              active:
                                selectedClip.focusX > 0.65 &&
                                typeof selectedClip.focusEndX === 'number' &&
                                selectedClip.focusEndX < 0.35,
                              patch: {
                                focusX: 0.8,
                                focusEndX: 0.2,
                                focusEndY: selectedClip.focusY,
                              },
                            },
                            {
                              label: 'Zoom In',
                              active: (selectedClip.kenBurnsZoom ?? 0) > 0.02,
                              patch: {
                                kenBurnsZoom:
                                  (selectedClip.kenBurnsZoom ?? 0) > 0.02 ? 0 : 0.1,
                              },
                            },
                          ] as const
                        ).map((k) => (
                          <button
                            key={k.label}
                            type="button"
                            onClick={() => onUpdateClip(selectedClip.id, k.patch)}
                            className={`rounded border py-1 text-[9.5px] font-medium transition-colors ${
                              k.active
                                ? 'border-[#FF5A1F]/70 bg-[#FF5A1F]/15 text-[#FFB094]'
                                : 'border-[#232730] bg-[#181B21] text-[#9CA3B0] hover:text-[#F4F5F7]'
                            }`}
                          >
                            {k.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  </>
                ) : (
                  <p className="text-[10.5px] leading-snug text-[#6E7685]">
                    Ubah mode bingkai klip ke &ldquo;Full&rdquo; di preview untuk mengatur fokus wajah.
                  </p>
                )}
              </div>
            )}

            {/* Sound Design & SFX */}
            <div className="space-y-2 border-t border-[#232730] pt-3">
              <div className="flex items-center justify-between">
                <h2 className="flex items-center gap-1.5 text-xs font-semibold text-[#F4F5F7]">
                  <Volume2 className="h-3.5 w-3.5 text-[#FF5A1F]" aria-hidden="true" />
                  Sound Design & SFX
                </h2>
                <label className="inline-flex cursor-pointer items-center gap-1 text-[10px] text-[#9CA3B0]">
                  <input
                    type="checkbox"
                    checked={Boolean(project.bgmDucking)}
                    onChange={(e) => onUpdateProject({ bgmDucking: e.target.checked })}
                    className="accent-[#FF5A1F]"
                  />
                  Auto-Duck
                </label>
              </div>
              <div className="grid grid-cols-[1fr_auto] items-end gap-2">
                <select
                  aria-label="Paket SFX"
                  value={project.sfxPack ?? 'none'}
                  onChange={(e) => onUpdateProject({ sfxPack: e.target.value as SfxPackId })}
                  className="w-full rounded-md border border-[#232730] bg-[#181B21] px-2 py-1 text-[11px] text-[#F4F5F7] focus:border-[#FF5A1F] focus:outline-none"
                >
                  {SFX_PACK_LIST.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </select>
                <span className="pb-1 font-mono text-[10px] text-[#F4F5F7] tabular-nums">
                  {Math.round((project.sfxVolume ?? 0.65) * 100)}%
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={project.sfxVolume ?? 0.65}
                onChange={(e) => onUpdateProject({ sfxVolume: Number(e.target.value) })}
                aria-label="Volume SFX"
                className="studio-slider w-full"
              />
              <div className="grid grid-cols-3 gap-1">
                {SFX_PREVIEW_BUTTONS.map((btn) => (
                  <button
                    key={btn.kind}
                    type="button"
                    data-testid={`sfx-preview-${btn.kind}`}
                    onClick={() => playLiveSfx(btn.kind, project.sfxVolume ?? 0.65)}
                    className="rounded border border-[#232730] bg-[#0B0C0E] px-1.5 py-1 text-[10px] font-medium text-[#D4D8E0] transition-colors hover:border-[#FF5A1F] hover:text-white"
                  >
                    ▶ {btn.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Project title */}
            <div className="space-y-1 border-t border-[#232730] pt-3">
              <label htmlFor="proj-title-input" className="block text-[11px] text-[#9CA3B0]">
                Judul Klip
              </label>
              <input
                id="proj-title-input"
                type="text"
                value={project.title}
                onChange={(e) => onUpdateProject({ title: e.target.value })}
                className="w-full rounded-md border border-[#232730] bg-[#181B21] px-2.5 py-1.5 text-xs text-[#F4F5F7] focus:border-[#FF5A1F] focus:outline-none"
              />
            </div>

            {/* Hook Banner */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <h2 className="text-xs font-semibold text-[#F4F5F7]">Hook Pembuka</h2>
                <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-[#9CA3B0]">
                  <input
                    type="checkbox"
                    checked={project.showHookBanner}
                    onChange={(e) => onUpdateProject({ showHookBanner: e.target.checked })}
                    className="accent-[#FF5A1F]"
                  />
                  Tampil
                </label>
              </div>
              <input
                type="text"
                value={project.hookText}
                onChange={(e) => onUpdateProject({ hookText: e.target.value })}
                placeholder="Tulis hook 3 detik pertama..."
                className="w-full rounded-md border border-[#232730] bg-[#181B21] px-2.5 py-1.5 text-xs text-[#F4F5F7] placeholder:text-[#525866] focus:border-[#FF5A1F] focus:outline-none"
              />
              {project.hookText.trim().length > 0 && (
                <div className="flex items-start justify-between gap-2 rounded bg-[#0B0C0E] px-2 py-1 text-[10px]">
                  <span className="min-w-0 leading-snug text-[#9CA3B0]">{hookScore.tip}</span>
                  <span
                    className={`shrink-0 font-mono font-semibold tabular-nums ${
                      hookScore.label === 'Kuat'
                        ? 'text-[#4ADE80]'
                        : hookScore.label === 'Cukup'
                          ? 'text-[#FCD34D]'
                          : 'text-[#FCA5A5]'
                    }`}
                  >
                    {hookScore.score}/100
                  </span>
                </div>
              )}
              <div className="grid grid-cols-3 gap-1 rounded-md bg-[#0B0C0E] p-0.5">
                {HOOK_STYLE_META.map((hs) => (
                  <button
                    key={hs.id}
                    type="button"
                    title={hs.hint}
                    onClick={() => onUpdateProject({ hookStyle: hs.id })}
                    className={`rounded py-1 text-[10px] font-medium transition-colors ${
                      project.hookStyle === hs.id
                        ? 'bg-[#FF5A1F]/20 text-[#FFB094] ring-1 ring-[#FF5A1F]/60'
                        : 'text-[#6E7685] hover:text-[#D4D8E0]'
                    }`}
                  >
                    {hs.label}
                  </button>
                ))}
              </div>
              <div className="space-y-1">
                <label htmlFor="hook-font-select" className="block text-[10px] text-[#6E7685]">
                  Font Hook
                </label>
                <select
                  id="hook-font-select"
                  value={project.hookFont ?? 'montserrat'}
                  onChange={(e) =>
                    onUpdateProject({ hookFont: e.target.value as OverlayFontId })
                  }
                  className="w-full rounded-md border border-[#232730] bg-[#181B21] px-2 py-1 text-[11px] text-[#F4F5F7] focus:border-[#FF5A1F] focus:outline-none"
                >
                  {OVERLAY_FONT_LIST.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex items-center justify-between text-[11px] text-[#6E7685]">
                <span>Durasi tampil</span>
                <span className="font-mono text-[#F4F5F7] tabular-nums">
                  {project.hookDurationSec.toFixed(1)} dtk
                </span>
              </div>
              <input
                type="range"
                min={1}
                max={12}
                step={0.5}
                value={project.hookDurationSec}
                onChange={(e) => onUpdateProject({ hookDurationSec: Number(e.target.value) })}
                className="studio-slider w-full"
              />
            </div>

            {/* Subtitle Style, Font & Vertical Position */}
            <div className="space-y-2 border-t border-[#232730] pt-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-[#F4F5F7]">Subtitle & Gaya</span>
                <span className="font-mono text-[10px] text-[#9CA3B0] tabular-nums">
                  Y {Math.round(project.subtitlePositionY * 100)}%
                </span>
              </div>
              <input
                type="range"
                min={0.22}
                max={0.82}
                step={0.02}
                value={project.subtitlePositionY}
                onChange={(e) => onUpdateProject({ subtitlePositionY: Number(e.target.value) })}
                aria-label="Posisi vertikal subtitle"
                className="studio-slider w-full"
              />
              <div className="grid grid-cols-2 gap-1.5">
                {CAPTION_PRESETS.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => onUpdateProject({ captionStyle: p.id })}
                    className={`rounded-md border px-2 py-1.5 text-center transition-colors ${
                      project.captionStyle === p.id
                        ? 'border-[#FF5A1F] bg-[#1D1614]'
                        : 'border-[#232730] bg-[#181B21] hover:border-[#3A4150]'
                    }`}
                  >
                    <span className={`block text-[11px] ${p.sampleClass}`}>Aa</span>
                    <span className="mt-0.5 block text-[10px] text-[#9CA3B0]">{p.label}</span>
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-1.5">
                <select
                  aria-label="Font Subtitle"
                  value={project.subtitleFont ?? 'poppins'}
                  onChange={(e) =>
                    onUpdateProject({ subtitleFont: e.target.value as OverlayFontId })
                  }
                  className="min-w-0 flex-1 rounded-md border border-[#232730] bg-[#181B21] px-2 py-1 text-[11px] text-[#F4F5F7] focus:border-[#FF5A1F] focus:outline-none"
                >
                  {OVERLAY_FONT_LIST.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.label}
                    </option>
                  ))}
                </select>
                <div className="flex shrink-0 items-center rounded-md bg-[#0B0C0E] p-0.5">
                  {SIZE_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => onUpdateProject({ subtitleSize: opt.id })}
                      className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
                        (project.subtitleSize ?? 'md') === opt.id
                          ? 'bg-[#252A34] text-[#F4F5F7]'
                          : 'text-[#6E7685] hover:text-[#D4D8E0]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() =>
                    onUpdateProject({ subtitleUppercase: !project.subtitleUppercase })
                  }
                  className={`shrink-0 rounded-md border px-1.5 py-1 font-mono text-[10px] font-semibold ${
                    project.subtitleUppercase
                      ? 'border-[#FF5A1F]/70 bg-[#FF5A1F]/15 text-[#FFB094]'
                      : 'border-[#232730] bg-[#181B21] text-[#6E7685]'
                  }`}
                  title="Huruf besar semua (gaya Hormozi)"
                >
                  AA
                </button>
              </div>
            </div>

            {/* Label & CTA */}
            <div className="space-y-2 border-t border-[#232730] pt-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-[#F4F5F7]">Label Atas</span>
                <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-[#9CA3B0]">
                  <input
                    type="checkbox"
                    checked={project.showPersistentLabel}
                    onChange={(e) => onUpdateProject({ showPersistentLabel: e.target.checked })}
                    className="accent-[#FF5A1F]"
                  />
                  Tampil
                </label>
              </div>
              <input
                type="text"
                value={project.persistentLabel}
                onChange={(e) => onUpdateProject({ persistentLabel: e.target.value })}
                placeholder="Opsional (mis. nama podcast / tanggal)"
                className="w-full rounded-md border border-[#232730] bg-[#181B21] px-2.5 py-1.5 text-xs text-[#F4F5F7] placeholder:text-[#525866]"
              />

              <div className="flex items-center justify-between pt-1">
                <span className="text-xs font-semibold text-[#F4F5F7]">CTA Akhir</span>
                <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-[#9CA3B0]">
                  <input
                    type="checkbox"
                    checked={project.showCtaEndCard}
                    onChange={(e) => onUpdateProject({ showCtaEndCard: e.target.checked })}
                    className="accent-[#FF5A1F]"
                  />
                  Tampil
                </label>
              </div>
              <input
                type="text"
                value={project.ctaBannerText}
                onChange={(e) => onUpdateProject({ ctaBannerText: e.target.value })}
                placeholder="Opsional (mis. cek link bio)"
                className="w-full rounded-md border border-[#232730] bg-[#181B21] px-2.5 py-1.5 text-xs text-[#F4F5F7] placeholder:text-[#525866]"
              />
              <label className="flex cursor-pointer items-center gap-2 text-[11px] text-[#9CA3B0]">
                <input
                  type="checkbox"
                  checked={project.suppressOverlaysOnBumper}
                  onChange={(e) =>
                    onUpdateProject({ suppressOverlaysOnBumper: e.target.checked })
                  }
                  className="accent-[#FF5A1F]"
                />
                Sembunyikan teks di klip Ending / Bumper
              </label>
              <label className="flex cursor-pointer items-center gap-2 text-[11px] text-[#9CA3B0]">
                <input
                  type="checkbox"
                  checked={Boolean(project.suppressSubtitlesForBaked)}
                  onChange={(e) =>
                    onUpdateProject({ suppressSubtitlesForBaked: e.target.checked })
                  }
                  className="accent-[#FF5A1F]"
                />
                Anti tumpang tindih (sembunyikan subtitle tambahan)
              </label>
            </div>

            {/* Subtitle List + .SRT Import + 3-Word Viral Chunker */}
            <div className="space-y-2 border-t border-[#232730] pt-3">
              <input
                ref={srtInputRef}
                type="file"
                accept=".srt,.vtt,text/plain"
                className="hidden"
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (!file) return;
                  try {
                    const text = await file.text();
                    const res = onImportSrt(text);
                    setSrtNotice(
                      res.count > 0
                        ? `${res.count} baris subtitle .SRT diimpor & disesuaikan gayanya.`
                        : 'File .SRT kosong atau format waktunya belum sesuai.'
                    );
                  } catch {
                    setSrtNotice('Gagal membaca file .SRT.');
                  }
                }}
              />
              <div className="flex items-center justify-between gap-1">
                <h2 className="text-xs font-semibold text-[#F4F5F7]">
                  Subtitle ({project.subtitles.length})
                </h2>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => srtInputRef.current?.click()}
                    className="inline-flex items-center gap-1 rounded border border-[#2A2F3A] bg-[#181B21] px-1.5 py-0.5 text-[10px] font-medium text-[#D4D8E0] hover:border-[#FF5A1F]"
                    title="Impor subtitle .SRT yang sudah diedit"
                  >
                    <FileUp className="h-3 w-3 text-[#FF5A1F]" aria-hidden="true" />
                    .SRT
                  </button>
                  {project.subtitles.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        const next = onChunkSubtitles();
                        setSrtNotice(`Dipecah jadi ${next} potongan pendek (maks 3 kata).`);
                      }}
                      className="rounded border border-[#2A2F3A] bg-[#181B21] px-1.5 py-0.5 text-[10px] font-medium text-[#D4D8E0] hover:border-[#FF5A1F]"
                      title="Pecah jadi 2–3 kata gaya viral Hormozi"
                    >
                      3 Kata
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={handleAddSubtitle}
                    className="inline-flex items-center gap-0.5 rounded border border-[#2A2F3A] bg-[#181B21] px-1.5 py-0.5 text-[10px] font-medium text-[#F4F5F7] hover:border-[#FF5A1F]"
                  >
                    <Plus className="h-3 w-3" aria-hidden="true" />
                    Baru
                  </button>
                </div>
              </div>

              {(project.suppressSubtitlesForBaked ||
                project.clips.some((c) => c.category !== 'bumper' && Boolean(c.hasBakedSubtitles))) && (
                <div className="flex items-center justify-between gap-2 rounded-md border border-[#FF5A1F]/40 bg-[#FF5A1F]/10 px-2 py-1.5 text-[10.5px] leading-snug text-[#FFD7C7]">
                  <span>Sebagian subtitle disembunyikan (anti tumpang tindih).</span>
                  <button
                    type="button"
                    onClick={() =>
                      onUpdateProject({
                        suppressSubtitlesForBaked: false,
                        clips: project.clips.map((c) =>
                          c.category === 'bumper' ? c : { ...c, hasBakedSubtitles: false }
                        ),
                      })
                    }
                    className="shrink-0 whitespace-nowrap rounded bg-[#FF5A1F] px-2 py-0.5 font-semibold text-[#0B0C0E] hover:bg-[#FF7340]"
                  >
                    Tampilkan
                  </button>
                </div>
              )}

              {srtNotice && (
                <p className="text-[10.5px] leading-snug text-[#4ADE80]" role="status">
                  {srtNotice}
                </p>
              )}

              {project.subtitles.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    onUpdateProject({ subtitles: [] });
                    setSrtNotice(null);
                  }}
                  className="text-[10.5px] text-[#9CA3B0] hover:text-[#EF4444]"
                >
                  Hapus semua subtitle
                </button>
              )}

              {project.subtitles.length === 0 ? (
                <p className="text-[11px] leading-relaxed text-[#6E7685]">
                  Kosongkan bila video asli sudah ada subtitle agar tidak bertumpuk, atau impor file .SRT.
                </p>
              ) : (
                <div className="space-y-2">
                  {project.subtitles.map((seg) => (
                    <div key={seg.id} className="space-y-1.5 rounded-md bg-[#181B21] p-2">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1 font-mono text-[11px] tabular-nums">
                          <input
                            type="number"
                            step={0.5}
                            min={0}
                            value={seg.start}
                            onChange={(e) =>
                              handleUpdateSubtitle(seg.id, { start: Number(e.target.value) || 0 })
                            }
                            className="w-11 rounded bg-[#0B0C0E] px-1 py-0.5 text-[#F4F5F7]"
                          />
                          <span className="text-[#6E7685]">–</span>
                          <input
                            type="number"
                            step={0.5}
                            min={0}
                            value={seg.end}
                            onChange={(e) =>
                              handleUpdateSubtitle(seg.id, { end: Number(e.target.value) || 0 })
                            }
                            className="w-11 rounded bg-[#0B0C0E] px-1 py-0.5 text-[#F4F5F7]"
                          />
                        </div>
                        <button
                          type="button"
                          onClick={() => handleDeleteSubtitle(seg.id)}
                          aria-label={`Hapus subtitle ${seg.text}`}
                          className="text-[#6E7685] hover:text-[#EF4444]"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </div>
                      <textarea
                        rows={2}
                        value={seg.text}
                        onChange={(e) => handleUpdateSubtitle(seg.id, { text: e.target.value })}
                        className="w-full resize-none rounded bg-[#0B0C0E] px-2 py-1 text-xs text-[#F4F5F7] focus:outline-none focus:ring-1 focus:ring-[#FF5A1F]"
                      />
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {tab === 'ai' && (
          <div className="space-y-3">
            {aiHealthError && (
              <div
                role="alert"
                className="flex items-start gap-1.5 rounded-md border border-[#EF4444]/40 bg-[#EF4444]/10 p-2 text-[10.5px] leading-snug text-[#FCA5A5]"
              >
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>{aiHealthError}</span>
              </div>
            )}

            {/* Compact Brief Sync Header */}
            <div className="rounded-md border border-[#232730] bg-[#181B21] px-2.5 py-1.5 text-[10.5px]">
              <div className="flex items-center justify-between gap-2">
                <span className="truncate font-semibold text-[#F4F5F7]">
                  Brief: {brief.title}
                </span>
                <span className="shrink-0 font-mono text-[9.5px] text-[#FF8A5C]">
                  {activeModeLabel}
                </span>
              </div>
              <p className="mt-0.5 font-mono text-[9.5px] text-[#9CA3B0] tabular-nums">
                {brief.minDuration}–{brief.maxDuration}s · {brief.requiredHashtags.length} tag ·{' '}
                {brief.bannedWords.length} filter
              </p>
            </div>

            {/* Primary Unified 1-Click AI Auto-Editor */}
            <section className="space-y-1.5">
              <button
                type="button"
                data-testid="one-click-ai-edit-btn"
                disabled={isFullAutoRunning || isCuttingSilence || isScanningAssets || !hasAnyVideoAsset}
                onClick={onOneClickFullAutoCut}
                className="flex w-full items-center justify-center gap-2 rounded-lg bg-[#FF5A1F] px-3 py-2 text-xs font-semibold text-[#0B0C0E] transition-colors hover:bg-[#FF7340] disabled:opacity-50"
              >
                {isFullAutoRunning || isCuttingSilence || isScanningAssets ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    AI Sedang Mengedit...
                  </>
                ) : (
                  <>
                    <Wand2 className="h-3.5 w-3.5" aria-hidden="true" />
                    1-Klik Edit Viral (AI)
                  </>
                )}
              </button>
              <p className="text-[10px] leading-snug text-[#6E7685]">
                1 klik otomatis meriset tokoh & tren live (bila AI aktif), memotong momen terbaik per detik, memilih hook tajam, warna, transisi, SFX, motion kamera, dan subtitle.
              </p>

              {/* Live Trend & Public Figure Intelligence (Google Search Grounding) */}
              {onResearchTrends && (
                <div className="mt-2 space-y-2 rounded-lg border border-[#232730] bg-[#181B21] p-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-[#F4F5F7]">
                      <Search className="h-3 w-3 text-[#FF5A1F]" aria-hidden="true" />
                      Riset Tokoh & Tren Live
                    </span>
                    {project.trendResearch?.detectedFigures?.length ? (
                      <span className="font-mono text-[9.5px] text-[#4ADE80]">
                        {project.trendResearch.detectedFigures.length} tokoh
                      </span>
                    ) : null}
                  </div>
                  <div className="flex gap-1.5">
                    <input
                      type="text"
                      value={trendHint}
                      onChange={(e) => setTrendHint(e.target.value)}
                      placeholder="Opsional: nama artis / topik..."
                      className="min-w-0 flex-1 rounded-md border border-[#232730] bg-[#0B0C0E] px-2 py-1 text-[11px] text-[#F4F5F7] placeholder:text-[#525866] focus:border-[#FF5A1F] focus:outline-none"
                    />
                    <button
                      type="button"
                      disabled={Boolean(isResearchingTrends)}
                      onClick={() => onResearchTrends(trendHint)}
                      className="inline-flex shrink-0 items-center gap-1 rounded-md border border-[#FF5A1F]/60 bg-[#FF5A1F]/15 px-2.5 py-1 text-[10.5px] font-semibold text-[#FFB094] hover:bg-[#FF5A1F]/25 disabled:opacity-50"
                    >
                      {isResearchingTrends ? (
                        <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                      ) : (
                        <Search className="h-3 w-3" aria-hidden="true" />
                      )}
                      Cari
                    </button>
                  </div>

                  {trendError && (
                    <p className="rounded bg-[#EF4444]/10 px-2 py-1 text-[10px] leading-snug text-[#FCA5A5]">
                      {trendError}
                    </p>
                  )}

                  {project.trendResearch && (
                    <div className="space-y-2 border-t border-[#232730] pt-2 text-[10.5px]">
                      {project.trendResearch.detectedFigures.length > 0 && (
                        <div className="space-y-1">
                          <span className="block text-[9.5px] font-medium text-[#9CA3B0]">
                            Tokoh / Artis Terdeteksi
                          </span>
                          <div className="space-y-1">
                            {project.trendResearch.detectedFigures.slice(0, 4).map((fig, idx) => (
                              <div key={`${fig.name}-${idx}`} className="rounded bg-[#0B0C0E] px-2 py-1">
                                <p className="font-semibold text-[#F4F5F7]">
                                  {fig.name}{' '}
                                  <span className="font-normal text-[#6E7685]">· {fig.role}</span>
                                </p>
                                <p className="text-[10px] leading-snug text-[#9CA3B0]">
                                  {fig.trendAngle}
                                </p>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                      {project.trendResearch.trendingTopics.length > 0 && (
                        <div className="space-y-1">
                          <span className="block text-[9.5px] font-medium text-[#9CA3B0]">
                            Sedang Trending
                          </span>
                          <ul className="space-y-0.5 pl-3 text-[10px] leading-snug text-[#D4D8E0] list-disc">
                            {project.trendResearch.trendingTopics.slice(0, 4).map((t, i) => (
                              <li key={i}>{t}</li>
                            ))}
                          </ul>
                        </div>
                      )}

                      {project.trendResearch.viralHooks.length > 0 && (
                        <div className="space-y-1">
                          <span className="block text-[9.5px] font-medium text-[#9CA3B0]">
                            Hook Paling Tepat (klik untuk pasang)
                          </span>
                          <div className="space-y-1">
                            {project.trendResearch.viralHooks.map((h, i) => (
                              <button
                                key={i}
                                type="button"
                                onClick={() =>
                                  onUpdateProject({ hookText: h.text, showHookBanner: true })
                                }
                                className={`w-full rounded border px-2 py-1.5 text-left transition-colors ${
                                  project.hookText === h.text
                                    ? 'border-[#FF5A1F] bg-[#FF5A1F]/12 text-[#FFFFFF]'
                                    : 'border-[#232730] bg-[#0B0C0E] text-[#E2E8F0] hover:border-[#FF5A1F]/60'
                                }`}
                              >
                                <span className="block font-medium leading-snug">{h.text}</span>
                                <span className="mt-0.5 flex items-center justify-between font-mono text-[9.5px] text-[#9CA3B0]">
                                  <span className="truncate">{h.angle}</span>
                                  <span className="shrink-0 text-[#4ADE80]">{h.score}%</span>
                                </span>
                              </button>
                            ))}
                          </div>
                        </div>
                      )}

                      {project.trendResearch.sources.length > 0 && (
                        <div className="space-y-1">
                          <span className="block text-[9.5px] font-medium text-[#9CA3B0]">
                            Sumber Riset Web
                          </span>
                          <div className="flex flex-wrap gap-1.5">
                            {project.trendResearch.sources.slice(0, 5).map((src, i) => (
                              <a
                                key={`${src.url}-${i}`}
                                href={src.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex max-w-full items-center gap-1 rounded bg-[#0B0C0E] px-1.5 py-0.5 text-[9.5px] text-[#93C5FD] hover:underline"
                              >
                                <ExternalLink className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                                <span className="truncate">{src.title}</span>
                              </a>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
              {project.aiDirectorNote && (
                <div
                  data-testid="inspector-ai-director-note"
                  className="rounded-md border border-[#FF5A1F]/35 bg-[#1B130F] px-2.5 py-2 text-[10.5px] leading-snug text-[#FFD7C7]"
                >
                  <span className="mb-0.5 block font-semibold text-[#FF8A5C]">
                    Arahan AI Director
                  </span>
                  {project.aiDirectorNote}
                </div>
              )}

              {/* 3 Non-Generic AI Hook Options tied to the opening Cue Sheet scene */}
              {Array.isArray(project.hookOptions) && project.hookOptions.length > 0 && (
                <div
                  data-testid="hook-options-list"
                  className="space-y-1 rounded-md border border-[#232730] bg-[#14161B] p-2"
                >
                  <span className="block text-[10px] font-semibold text-[#9CA3B0]">
                    Hook Pilihan AI (klik untuk pakai)
                  </span>
                  {project.hookOptions.map((opt, idx) => {
                    const isActive = project.hookText.trim() === opt.trim();
                    return (
                      <button
                        key={idx}
                        type="button"
                        data-testid={`hook-option-chip-${idx}`}
                        onClick={() => onUpdateProject({ hookText: opt, showHookBanner: true })}
                        className={`block w-full rounded border px-2 py-1 text-left text-[10.5px] leading-snug transition-colors ${
                          isActive
                            ? 'border-[#FF5A1F] bg-[#FF5A1F]/16 font-semibold text-[#FFD7C7]'
                            : 'border-[#232730] bg-[#181B21] text-[#D4D8E0] hover:border-[#FF5A1F]/60'
                        }`}
                      >
                        {opt}
                      </button>
                    );
                  })}
                </div>
              )}

              {/* Interactive Per-Second Cue Sheet (EDL) */}
              {Array.isArray(project.cueSheet) && project.cueSheet.length > 0 && (() => {
                const seekTimes = resolveCueSheetSeekTimes(project.cueSheet, project.clips);
                const totalCueDur = project.cueSheet.reduce(
                  (acc, c) => acc + Math.max(0.2, c.endTime - c.startTime),
                  0
                );
                return (
                  <div
                    data-testid="cue-sheet-panel"
                    className="space-y-1.5 rounded-md border border-[#232730] bg-[#14161B] p-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[10.5px] font-semibold text-[#F4F5F7]">
                        Cue Sheet ({project.cueSheet.length} cut)
                      </span>
                      <span className="font-mono text-[9.5px] text-[#4ADE80] tabular-nums">
                        {totalCueDur.toFixed(1)}s / maks {brief.maxDuration}s
                      </span>
                    </div>
                    <div className="max-h-72 space-y-1 overflow-y-auto pr-0.5">
                      {project.cueSheet.map((cue, idx) => {
                        const dur = Math.max(0.2, cue.endTime - cue.startTime);
                        const seqStart = seekTimes[idx] ?? 0;
                        const roleMeta = CUE_ROLE_META[cue.role] ?? CUE_ROLE_META.setup;
                        return (
                          <button
                            key={cue.id}
                            type="button"
                            data-testid={`cue-sheet-row-${idx}`}
                            onClick={() => onSeekToTime?.(seqStart)}
                            className="group block w-full rounded border border-[#232730] bg-[#181B21] px-2 py-1.5 text-left transition-colors hover:border-[#FF5A1F]"
                          >
                            <div className="flex items-center justify-between gap-1.5">
                              <span
                                className={`rounded border px-1 py-0.2 font-mono text-[8.5px] font-bold tracking-wide ${roleMeta.colorClass}`}
                              >
                                {roleMeta.label}
                              </span>
                              <span className="font-mono text-[9px] text-[#9CA3B0] tabular-nums">
                                {formatCueStamp(seqStart)}–{formatCueStamp(seqStart + dur)}
                              </span>
                            </div>
                            <div className="mt-1 flex items-center justify-between gap-1">
                              <span className="truncate text-[10.5px] font-semibold text-[#F4F5F7] group-hover:text-white">
                                {cue.label}
                              </span>
                              <span
                                className="flex shrink-0 items-center gap-0.5"
                                title={`Energi ${cue.energy}/5`}
                                aria-label={`Energi ${cue.energy} dari 5`}
                              >
                                {[1, 2, 3, 4, 5].map((dot) => (
                                  <span
                                    key={dot}
                                    className={`h-1 w-1 rounded-full ${
                                      dot <= cue.energy ? 'bg-[#FF5A1F]' : 'bg-[#2E3440]'
                                    }`}
                                  />
                                ))}
                              </span>
                            </div>
                            <p className="mt-0.5 font-mono text-[8.5px] text-[#6E7685] tabular-nums">
                              src {formatCueStamp(cue.startTime)}–{formatCueStamp(cue.endTime)} · {cue.assetName.replace(/\.[^/.]+$/, '').slice(0, 22)}
                            </p>
                            {cue.reason && (
                              <p className="mt-0.5 line-clamp-2 text-[9.5px] leading-snug text-[#9CA3B0]">
                                {cue.reason}
                              </p>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })()}

              {aiScanSummary && (
                <p className="text-[10.5px] leading-snug text-[#D4D8E0]" role="status">
                  {aiScanSummary}
                </p>
              )}
              {aiScanError && (
                <p className="text-[10.5px] leading-snug text-[#FCA5A5]" role="alert">
                  {aiScanError}
                </p>
              )}
              {pacingNotice && (
                <p className="text-[10.5px] leading-snug text-[#86EFAC]" role="status">
                  {pacingNotice}
                </p>
              )}
            </section>

            {/* Focused Quick Controls (compact 2-col grid above the fold) */}
            <section className="grid grid-cols-2 gap-1.5 border-t border-[#232730] pt-2.5">
              <button
                type="button"
                disabled={isScanningAssets || isFullAutoRunning || !hasAnyVideoAsset}
                onClick={onScanAssetsWithAi}
                className="flex items-center justify-center gap-1.5 rounded-md border border-[#232730] bg-[#181B21] px-2 py-1.5 text-[10.5px] font-semibold text-[#F4F5F7] hover:border-[#FF5A1F] disabled:opacity-45"
              >
                {isScanningAssets ? (
                  <Loader2 className="h-3 w-3 animate-spin text-[#FF5A1F]" aria-hidden="true" />
                ) : (
                  <Sparkles className="h-3 w-3 text-[#FF5A1F]" aria-hidden="true" />
                )}
                Analisa Video
              </button>
              <button
                type="button"
                onClick={handleGenerateHooks}
                disabled={hookLoading}
                className="flex items-center justify-center gap-1.5 rounded-md border border-[#FF5A1F]/50 bg-[#FF5A1F]/12 px-2 py-1.5 text-[10.5px] font-semibold text-[#FFB094] hover:bg-[#FF5A1F]/22 disabled:opacity-55"
              >
                {hookLoading ? (
                  <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                ) : (
                  <Sparkles className="h-3 w-3" aria-hidden="true" />
                )}
                4 Hook AI
              </button>
              <button
                type="button"
                disabled={isCuttingSilence || project.clips.length === 0}
                onClick={onAutoJumpCutSilence}
                className="flex items-center justify-center gap-1.5 rounded-md border border-[#232730] bg-[#181B21] px-2 py-1.5 text-[10.5px] font-semibold text-[#F4F5F7] hover:border-[#FF5A1F] disabled:opacity-45"
              >
                <Scissors className="h-3 w-3 text-[#FF5A1F]" aria-hidden="true" />
                Potong Hening
              </button>
              <button
                type="button"
                disabled={project.clips.length === 0}
                onClick={onApplyAutoPunchZoom}
                className="flex items-center justify-center gap-1.5 rounded-md border border-[#232730] bg-[#181B21] px-2 py-1.5 text-[10.5px] font-semibold text-[#F4F5F7] hover:border-[#FF5A1F] disabled:opacity-45"
              >
                <ZoomIn className="h-3 w-3 text-[#FF5A1F]" aria-hidden="true" />
                Zoom 1.1×
              </button>
            </section>

            {hookLatency !== null && (
              <p className="text-right font-mono text-[9.5px] text-[#4ADE80] tabular-nums">
                Hook dibuat dalam {(hookLatency / 1000).toFixed(1)} dtk
              </p>
            )}
            {hookError && (
              <p className="text-[10.5px] text-[#FCA5A5]" role="alert">
                {hookError}
              </p>
            )}

            {hookSuggestions.length > 0 && (
              <section className="space-y-1.5 border-t border-[#232730] pt-2.5">
                <h2 className="text-[11px] font-semibold text-[#F4F5F7]">Pilih Hook Pembuka</h2>
                {hookSuggestions.map((h, i) => (
                  <button
                    key={i}
                    type="button"
                    onClick={() => onUpdateProject({ hookText: h, showHookBanner: true })}
                    className="block w-full rounded-md border border-[#232730] bg-[#181B21] px-2.5 py-1.5 text-left text-[11px] text-[#F4F5F7] transition-colors hover:border-[#FF5A1F]"
                  >
                    {h}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => {
                    const saved = onSaveHookVariantsToQueue(hookSuggestions);
                    if (saved > 0) {
                      setAbSavedCount(saved);
                      setTimeout(() => setAbSavedCount(null), 2600);
                    }
                  }}
                  className="flex w-full items-center justify-center gap-1.5 rounded-md border border-[#FF5A1F]/45 bg-[#FF5A1F]/12 px-2.5 py-1.5 text-[10.5px] font-semibold text-[#FFB094] hover:bg-[#FF5A1F]/20"
                >
                  <Layers className="h-3.5 w-3.5" aria-hidden="true" />
                  {abSavedCount
                    ? `${abSavedCount} Variasi A/B Disimpan ke Antrean`
                    : 'Simpan 3 Variasi A/B ke Antrean'}
                </button>
              </section>
            )}

            <hr className="border-[#232730]" />

            {/* Real Audio WAV 16 kHz Auto-Subtitle */}
            <section className="space-y-2">
              <h2 className="text-xs font-semibold text-[#F4F5F7]">Subtitle dari Suara Video</h2>
              <p className="text-[11px] leading-relaxed text-[#6E7685]">
                Ekstrak audio asli (WAV 16 kHz mono, maks 2 menit) langsung di browser lalu kirim ke AI untuk subtitle otomatis.
              </p>
              <button
                type="button"
                onClick={onAutoSubtitleFromAudio}
                disabled={isExtractingAudio || isAnalyzing || project.clips.length === 0}
                className="flex w-full items-center justify-center gap-2 rounded-lg border border-[#2E3440] bg-[#181B21] px-3 py-2 text-xs font-semibold text-[#F4F5F7] hover:border-[#FF5A1F] disabled:opacity-45"
              >
                {isExtractingAudio ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-[#FF5A1F]" aria-hidden="true" />
                    Mengekstrak Audio...
                  </>
                ) : (
                  <>
                    <AudioLines className="h-3.5 w-3.5 text-[#FF5A1F]" aria-hidden="true" />
                    Subtitle Otomatis dari Suara
                  </>
                )}
              </button>
            </section>

            <hr className="border-[#232730]" />

            <section className="space-y-2">
              <h2 className="text-xs font-semibold text-[#F4F5F7]">Analisis Transkrip (Opsional)</h2>
              <p className="text-[11px] leading-relaxed text-[#6E7685]">
                Atau tempel dialog asli di sini jika ingin hemat token audio.
              </p>
              <textarea
                rows={3}
                value={transcript}
                onChange={(e) => onChangeTranscript(e.target.value)}
                placeholder="Tempel transkrip atau ringkasan isi video..."
                className="w-full resize-none rounded-lg border border-[#232730] bg-[#181B21] px-2.5 py-2 text-xs leading-relaxed text-[#F4F5F7] placeholder:text-[#525866] focus:border-[#FF5A1F] focus:outline-none"
              />
              <button
                type="button"
                onClick={onRunAiAnalysis}
                disabled={isAnalyzing || isExtractingAudio}
                className="flex w-full items-center justify-center gap-2 rounded-lg border border-[#2E3440] bg-[#181B21] px-3 py-2 text-xs font-semibold text-[#F4F5F7] hover:border-[#FF5A1F] disabled:opacity-60"
              >
                {isAnalyzing ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    Memproses...
                  </>
                ) : (
                  'Susun dari Transkrip'
                )}
              </button>
              {analyzeStatus && (
                <p className="text-[11px] text-[#4ADE80]" role="status">
                  {analyzeStatus}
                </p>
              )}
              {analyzeError && (
                <div
                  role="alert"
                  className="flex items-start gap-1.5 rounded border border-[#EF4444]/35 bg-[#EF4444]/10 p-2 text-[11px] text-[#FCA5A5]"
                >
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>{analyzeError}</span>
                </div>
              )}
            </section>

            <hr className="border-[#232730]" />

            {/* Caption Composer */}
            <section className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-xs font-semibold text-[#F4F5F7]">Caption & Hashtag</h2>
                <button
                  type="button"
                  onClick={handleCopyCaption}
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-[#FF5A1F] hover:text-[#FF7340]"
                >
                  {copied ? (
                    <>
                      <Check className="h-3 w-3" aria-hidden="true" />
                      Disalin
                    </>
                  ) : (
                    <>
                      <Copy className="h-3 w-3" aria-hidden="true" />
                      Salin
                    </>
                  )}
                </button>
              </div>
              <textarea
                rows={3}
                value={project.caption}
                onChange={(e) => onUpdateProject({ caption: e.target.value })}
                aria-label="Caption postingan"
                className="w-full resize-none rounded-md border border-[#232730] bg-[#181B21] px-2.5 py-1.5 text-xs leading-relaxed text-[#F4F5F7] focus:border-[#FF5A1F] focus:outline-none"
              />
              <input
                type="text"
                aria-label="Hashtag"
                value={project.hashtags.join(', ')}
                onChange={(e) =>
                  onUpdateProject({
                    hashtags: e.target.value
                      .split(',')
                      .map((s) => s.trim())
                      .filter(Boolean),
                  })
                }
                placeholder="#tag1, #tag2"
                className="w-full rounded-md border border-[#232730] bg-[#181B21] px-2.5 py-1.5 text-xs text-[#F4F5F7] placeholder:text-[#525866]"
              />
            </section>
          </div>
        )}

        {tab === 'check' && (
          <div className="space-y-4">
            <section className="space-y-2">
              <div className="flex items-baseline justify-between gap-2">
                <h2 className="text-[11px] font-semibold text-[#9CA3B0]">
                  {brief.title}
                </h2>
                <span
                  className={`shrink-0 font-mono text-[11px] font-semibold tabular-nums ${
                    compliance.ready ? 'text-[#4ADE80]' : 'text-[#FBBF24]'
                  }`}
                >
                  {compliance.ready ? 'Siap' : `${compliance.passedCount}/${compliance.totalCount}`}
                </span>
              </div>

              <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#1F232B]">
                <div
                  className={`h-full rounded-full transition-all duration-300 ${
                    compliance.ready ? 'bg-[#22C55E]' : 'bg-[#FF5A1F]'
                  }`}
                  style={{ width: `${progressPct}%` }}
                />
              </div>

              <ul className="divide-y divide-[#232730] border-y border-[#232730]">
                {compliance.checks.map((item) => (
                  <li key={item.id} className="flex items-start gap-2 py-2">
                    {item.passed ? (
                      <CheckCircle2
                        className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#22C55E]"
                        aria-hidden="true"
                      />
                    ) : (
                      <AlertTriangle
                        className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#F59E0B]"
                        aria-hidden="true"
                      />
                    )}
                    <div className="min-w-0 flex-1">
                      <span className="block text-xs font-medium text-[#F4F5F7]">{item.label}</span>
                      {!item.passed && (
                        <span className="mt-0.5 block text-[11px] leading-snug text-[#9CA3B0]">
                          {item.detail}
                        </span>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            </section>

            {brief.recommendedHooks.length > 0 && (
              <section className="space-y-1.5">
                <h2 className="text-[11px] font-medium text-[#9CA3B0]">Contoh Hook</h2>
                {brief.recommendedHooks.slice(0, 4).map((h, i) => (
                  <button
                    key={i}
                    type="button"
                    onClick={() => onUpdateProject({ hookText: h, showHookBanner: true })}
                    className="block w-full rounded-md bg-[#181B21] px-2.5 py-2 text-left text-xs text-[#F4F5F7] hover:ring-1 hover:ring-[#FF5A1F]"
                  >
                    {h}
                  </button>
                ))}
              </section>
            )}

            <button
              type="button"
              onClick={() => {
                onSaveToQueue();
                setSavedNotice(true);
                setTimeout(() => setSavedNotice(false), 1800);
              }}
              className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-[#2A2F3A] bg-[#181B21] px-3 py-2 text-xs font-semibold text-[#F4F5F7] hover:border-[#FF5A1F]"
            >
              <BookmarkPlus className="h-3.5 w-3.5" aria-hidden="true" />
              {savedNotice ? 'Tersimpan ke Antrean' : 'Simpan ke Antrean'}
            </button>
          </div>
        )}
      </div>
    </aside>
  );
});
