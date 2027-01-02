import { memo, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Copy,
  Music,
  Pause,
  Play,
  Plus,
  Redo2,
  Scissors,
  SkipBack,
  SkipForward,
  Trash2,
  Type,
  Undo2,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { MediaAsset, SequenceProject, TimelineClip } from '../types/clip';
import {
  ASSET_CATEGORY_LABELS,
  buildSequenceSlots,
  formatTime,
  formatTimeShort,
  getSequenceDuration,
  resolveSlotFast,
} from '../utils/briefEngine';
import { isPlayheadInsideClip } from '../utils/mediaUtils';
import { CUE_ROLE_META } from '../utils/cueSheetEngine';

interface TimelineDockProps {
  project: SequenceProject;
  assets: MediaAsset[];
  selectedClipId: string | null;
  seqTime: number;
  isPlaying: boolean;
  isMuted: boolean;
  maxHookPercent: number;
  playheadRef: React.RefObject<HTMLDivElement | null>;
  timeTextRef: React.RefObject<HTMLSpanElement | null>;
  onTogglePlay: () => void;
  onToggleMute: () => void;
  onSeek: (nextTime: number) => void;
  onScrubStart: () => void;
  onScrubPreview: (nextTime: number) => void;
  onScrubEnd: (nextTime: number) => void;
  onSelectClip: (clipId: string) => void;
  onUpdateClip: (clipId: string, patch: Partial<TimelineClip>) => void;
  onSplitAtPlayhead: () => void;
  onDuplicateClip?: (clipId: string) => void;
  onInsertAssetAt?: (asset: MediaAsset, insertIndex?: number) => void;
  onAddSubtitleAtPlayhead?: (seqTime: number) => void;
  onDuplicateSubtitle?: (subId: string) => void;
  onRemoveSubtitle?: (subId: string) => void;
  onMoveClip: (clipId: string, dir: -1 | 1) => void;
  onRemoveClip: (clipId: string) => void;
  onUpdateProject: (patch: Partial<SequenceProject>) => void;
  bgmPeaks?: number[];
  bgmBeats?: number[];
  bgmBpm?: number;
  canUndo?: boolean;
  canRedo?: boolean;
  onUndo?: () => void;
  onRedo?: () => void;
  onCommitHistory?: () => void;
  selectedSubtitleId?: string | null;
  onSelectSubtitle?: (subId: string) => void;
}

const CLIP_ACCENTS: Record<string, { bar: string; bg: string; label: string }> = {
  trailer: { bar: 'bg-[#64748B]', bg: 'bg-[#191D26]', label: 'text-[#E2E8F0]' },
  hook: { bar: 'bg-[#FF5A1F]', bg: 'bg-[#261611]', label: 'text-[#FFB094]' },
  reaksi: { bar: 'bg-[#22C55E]', bg: 'bg-[#132219]', label: 'text-[#86EFAC]' },
  bloopers: { bar: 'bg-[#3B82F6]', bg: 'bg-[#151F2E]', label: 'text-[#93C5FD]' },
  bumper: { bar: 'bg-[#F59E0B]', bg: 'bg-[#261D0D]', label: 'text-[#FCD34D]' },
  music: { bar: 'bg-[#A855F7]', bg: 'bg-[#201628]', label: 'text-[#D8B4FE]' },
  other: { bar: 'bg-[#71717A]', bg: 'bg-[#181B21]', label: 'text-[#D4D8E0]' },
};

export const TimelineDock = memo(function TimelineDock({
  project,
  assets,
  selectedClipId,
  seqTime,
  isPlaying,
  isMuted,
  maxHookPercent,
  playheadRef,
  timeTextRef,
  onTogglePlay,
  onToggleMute,
  onSeek,
  onScrubStart,
  onScrubPreview,
  onScrubEnd,
  onSelectClip,
  onUpdateClip,
  onSplitAtPlayhead,
  onDuplicateClip,
  onInsertAssetAt,
  onAddSubtitleAtPlayhead,
  onDuplicateSubtitle,
  onRemoveSubtitle,
  onMoveClip,
  onRemoveClip,
  onUpdateProject,
  bgmPeaks,
  bgmBeats,
  bgmBpm,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  onCommitHistory,
  selectedSubtitleId,
  onSelectSubtitle,
}: TimelineDockProps) {
  const lanesRef = useRef<HTMLDivElement | null>(null);
  const scrubbingRef = useRef(false);
  const trimDragRef = useRef<{
    clipId: string;
    edge: 'left' | 'right';
    startX: number;
    origStart: number;
    origEnd: number;
    maxDur: number;
    speed: number;
    pxPerSec: number;
  } | null>(null);
  const subDragRef = useRef<{
    subId: string;
    mode: 'move' | 'left' | 'right';
    startX: number;
    origStart: number;
    origEnd: number;
    pxPerSec: number;
    moved: boolean;
  } | null>(null);
  const [, setIsScrubbing] = useState(false);
  const [showAddPicker, setShowAddPicker] = useState(false);
  const [insertTargetMode, setInsertTargetMode] = useState<'after' | 'end'>('after');

  const assetMap = useMemo(() => new Map(assets.map((a) => [a.id, a])), [assets]);
  const videoAssets = useMemo(() => assets.filter((a) => a.kind === 'video'), [assets]);
  const slots = useMemo(() => buildSequenceSlots(project.clips), [project.clips]);
  const totalDuration = useMemo(() => getSequenceDuration(project.clips), [project.clips]);
  const resolved = useMemo(() => resolveSlotFast(slots, seqTime), [slots, seqTime]);

  const selectedClip =
    project.clips.find((c) => c.id === selectedClipId) ?? resolved?.slot.clip ?? null;
  const selectedClipIndex = selectedClip
    ? project.clips.findIndex((c) => c.id === selectedClip.id)
    : -1;
  const selectedSubtitle = selectedSubtitleId
    ? project.subtitles.find((s) => s.id === selectedSubtitleId) ?? null
    : null;
  const selectedAsset = selectedClip ? assetMap.get(selectedClip.assetId) ?? null : null;
  const bgmAsset = project.bgmAssetId ? assetMap.get(project.bgmAssetId) ?? null : null;

  const handlePickInsertAsset = (asset: MediaAsset) => {
    if (!onInsertAssetAt) return;
    if (insertTargetMode === 'after' && selectedClipIndex >= 0) {
      onInsertAssetAt(asset, selectedClipIndex + 1);
    } else {
      onInsertAssetAt(asset);
    }
    setShowAddPicker(false);
  };

  const canSplit = Boolean(
    resolved && isPlayheadInsideClip(seqTime, resolved.slot.seqStart, resolved.slot.seqEnd, 0.5)
  );

  const tickStep = totalDuration > 90 ? 15 : totalDuration > 45 ? 10 : totalDuration > 18 ? 5 : 2;
  const ticks = useMemo(() => {
    if (totalDuration <= 0) return [0, 5, 10, 15, 20, 25, 30];
    const list: number[] = [];
    for (let t = 0; t <= totalDuration; t += tickStep) list.push(t);
    const endRounded = Math.round(totalDuration);
    if (list[list.length - 1] < totalDuration - 0.5) {
      // Prevent label overlap like "00:14" + "00:15" touching on the right edge
      if (list.length > 1 && endRounded - list[list.length - 1] < tickStep * 0.75) {
        list.pop();
      }
      list.push(endRounded);
    }
    return list;
  }, [totalDuration, tickStep]);

  const hookPct = useMemo(() => {
    if (totalDuration <= 0) return 0;
    const dur = project.clips
      .filter((c) => c.category === 'hook')
      .reduce((acc, c) => acc + (c.endTime - c.startTime) / (c.speed || 1), 0);
    return (dur / totalDuration) * 100;
  }, [project.clips, totalDuration]);

  const timeFromClientX = (clientX: number): number => {
    if (!lanesRef.current || totalDuration <= 0) return 0;
    const rect = lanesRef.current.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    return ratio * totalDuration;
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (totalDuration <= 0) return;
    // Allow clicking clip buttons while still seeking directly to the clicked timestamp!
    const targetClipId = (e.target as HTMLElement | null)?.closest('[data-clip-id]')?.getAttribute('data-clip-id');
    if (targetClipId) onSelectClip(targetClipId);

    e.currentTarget.setPointerCapture(e.pointerId);
    scrubbingRef.current = true;
    setIsScrubbing(true);
    onScrubStart();
    onScrubPreview(timeFromClientX(e.clientX));
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!scrubbingRef.current) return;
    onScrubPreview(timeFromClientX(e.clientX));
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!scrubbingRef.current) return;
    scrubbingRef.current = false;
    setIsScrubbing(false);
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore
    }
    onScrubEnd(timeFromClientX(e.clientX));
  };

  const handleTrimPointerDown = (
    e: React.PointerEvent<HTMLDivElement>,
    clip: TimelineClip,
    edge: 'left' | 'right'
  ) => {
    e.stopPropagation();
    const asset = assetMap.get(clip.assetId);
    if (!asset || !lanesRef.current || totalDuration <= 0) return;
    onSelectClip(clip.id);
    onCommitHistory?.();
    const rect = lanesRef.current.getBoundingClientRect();
    e.currentTarget.setPointerCapture(e.pointerId);
    trimDragRef.current = {
      clipId: clip.id,
      edge,
      startX: e.clientX,
      origStart: clip.startTime,
      origEnd: clip.endTime,
      maxDur: asset.duration,
      speed: clip.speed || 1,
      pxPerSec: Math.max(1, rect.width / totalDuration),
    };
  };

  const handleTrimPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = trimDragRef.current;
    if (!drag) return;
    e.stopPropagation();
    const deltaSeqSec = (e.clientX - drag.startX) / drag.pxPerSec;
    const deltaSourceSec = deltaSeqSec * drag.speed;
    if (drag.edge === 'left') {
      const nextStart = Math.max(0, Math.min(drag.origEnd - 0.5, drag.origStart + deltaSourceSec));
      onUpdateClip(drag.clipId, { startTime: Number(nextStart.toFixed(1)) });
    } else {
      const nextEnd = Math.max(
        drag.origStart + 0.5,
        Math.min(drag.maxDur, drag.origEnd + deltaSourceSec)
      );
      onUpdateClip(drag.clipId, { endTime: Number(nextEnd.toFixed(1)) });
    }
  };

  const handleTrimPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!trimDragRef.current) return;
    e.stopPropagation();
    trimDragRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore
    }
  };

  const handleSubPointerDown = (
    e: React.PointerEvent<HTMLDivElement>,
    subId: string,
    origStart: number,
    origEnd: number,
    mode: 'move' | 'left' | 'right'
  ) => {
    e.stopPropagation();
    if (!lanesRef.current || totalDuration <= 0) return;
    onCommitHistory?.();
    const rect = lanesRef.current.getBoundingClientRect();
    e.currentTarget.setPointerCapture(e.pointerId);
    subDragRef.current = {
      subId,
      mode,
      startX: e.clientX,
      origStart,
      origEnd,
      pxPerSec: Math.max(1, rect.width / totalDuration),
      moved: false,
    };
  };

  const handleSubPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = subDragRef.current;
    if (!drag) return;
    e.stopPropagation();
    if (Math.abs(e.clientX - drag.startX) >= 4) {
      drag.moved = true;
    }
    if (!drag.moved) return;
    const deltaSec = (e.clientX - drag.startX) / drag.pxPerSec;
    const minLen = 0.4;
    let nextStart = drag.origStart;
    let nextEnd = drag.origEnd;

    if (drag.mode === 'move') {
      const len = Math.max(minLen, drag.origEnd - drag.origStart);
      nextStart = Math.max(0, Math.min(Math.max(0, totalDuration - len), drag.origStart + deltaSec));
      nextEnd = nextStart + len;
    } else if (drag.mode === 'left') {
      nextStart = Math.max(0, Math.min(drag.origEnd - minLen, drag.origStart + deltaSec));
    } else {
      nextEnd = Math.max(drag.origStart + minLen, Math.min(totalDuration, drag.origEnd + deltaSec));
    }

    const rStart = Number(nextStart.toFixed(2));
    const rEnd = Number(nextEnd.toFixed(2));
    onUpdateProject({
      subtitles: project.subtitles.map((s) =>
        s.id === drag.subId ? { ...s, start: rStart, end: rEnd } : s
      ),
    });
  };

  const handleSubPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = subDragRef.current;
    if (!drag) return;
    e.stopPropagation();
    subDragRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore
    }
    if (!drag.moved) {
      onSeek(drag.origStart);
      onSelectSubtitle?.(drag.subId);
    }
  };

  const pct = totalDuration > 0 ? Math.min(100, (seqTime / totalDuration) * 100) : 0;
  const hookBannerWidthPct =
    totalDuration > 0 && project.showHookBanner && project.hookText.trim()
      ? Math.min(
          100,
          ((project.hookDurationSec > 0 ? project.hookDurationSec : totalDuration) / totalDuration) * 100
        )
      : 0;
  const hookOverLimit = maxHookPercent > 0 && hookPct > maxHookPercent + 0.5;

  return (
    <section
      aria-label="Timeline multi-track"
      className="flex shrink-0 flex-col border-t border-[#232730] bg-[#111317]"
    >
      {/* Compact Responsive Transport Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#232730] px-3 py-1.5 sm:px-4">
        <div className="flex items-center gap-1">
          <button
            type="button"
            disabled={project.clips.length === 0}
            onClick={() => onSeek(0)}
            aria-label="Ke awal"
            className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[#9CA3B0] transition-colors hover:bg-[#1F232B] hover:text-[#F4F5F7] disabled:opacity-35"
          >
            <SkipBack className="h-3.5 w-3.5" aria-hidden="true" />
          </button>

          <button
            type="button"
            disabled={project.clips.length === 0}
            onClick={onTogglePlay}
            aria-label={isPlaying ? 'Jeda (Spasi)' : 'Putar (Spasi)'}
            className="inline-flex h-7 w-8 items-center justify-center rounded-md bg-[#F4F5F7] text-[#0B0C0E] transition-colors hover:bg-white disabled:bg-[#232730] disabled:text-[#6E7685]"
          >
            {isPlaying ? (
              <Pause className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
            ) : (
              <Play className="h-3.5 w-3.5 translate-x-[1px] fill-current" aria-hidden="true" />
            )}
          </button>

          <button
            type="button"
            disabled={project.clips.length === 0}
            onClick={() => onSeek(Math.max(0, totalDuration - 0.1))}
            aria-label="Ke akhir"
            className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[#9CA3B0] transition-colors hover:bg-[#1F232B] hover:text-[#F4F5F7] disabled:opacity-35"
          >
            <SkipForward className="h-3.5 w-3.5" aria-hidden="true" />
          </button>

          <button
            type="button"
            onClick={onToggleMute}
            aria-label={isMuted ? 'Nyalakan suara (M)' : 'Bisukan suara (M)'}
            className="ml-0.5 inline-flex h-7 w-7 items-center justify-center rounded-md text-[#9CA3B0] transition-colors hover:bg-[#1F232B] hover:text-[#F4F5F7]"
          >
            {isMuted ? (
              <VolumeX className="h-3.5 w-3.5 text-[#EF4444]" aria-hidden="true" />
            ) : (
              <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
            )}
          </button>

          <span
            ref={timeTextRef}
            className="ml-1.5 min-w-[104px] font-mono text-[11px] font-medium text-[#F4F5F7] tabular-nums"
          >
            {formatTime(seqTime)} / {formatTime(totalDuration)}
          </span>

          {(onUndo || onRedo) && (
            <div className="ml-1 hidden items-center gap-0.5 border-l border-[#232730] pl-1.5 sm:flex">
              <button
                type="button"
                disabled={!canUndo}
                onClick={onUndo}
                aria-label="Urungkan (Ctrl+Z)"
                title="Urungkan (Ctrl+Z)"
                className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[#9CA3B0] transition-colors hover:bg-[#1F232B] hover:text-[#F4F5F7] disabled:opacity-30"
              >
                <Undo2 className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
              <button
                type="button"
                disabled={!canRedo}
                onClick={onRedo}
                aria-label="Ulangi (Ctrl+Shift+Z)"
                title="Ulangi (Ctrl+Shift+Z)"
                className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[#9CA3B0] transition-colors hover:bg-[#1F232B] hover:text-[#F4F5F7] disabled:opacity-30"
              >
                <Redo2 className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          )}
        </div>

        {/* Selected Clip Quick Edit Controls + Add/Duplicate Layer Actions */}
        <div className="relative flex flex-wrap items-center gap-1.5">
          {onInsertAssetAt && (
            <div className="relative">
              <button
                type="button"
                disabled={videoAssets.length === 0}
                onClick={() => {
                  setInsertTargetMode(selectedClipIndex >= 0 ? 'after' : 'end');
                  setShowAddPicker((prev) => !prev);
                }}
                title="Tambah atau sisipkan klip video ke timeline"
                className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-[#FF5A1F]/60 bg-[#FF5A1F]/15 px-2 text-[11px] font-semibold text-[#FFB094] transition-colors hover:bg-[#FF5A1F]/25 disabled:opacity-35"
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                Klip
              </button>

              {showAddPicker && videoAssets.length > 0 && (
                <div
                  role="dialog"
                  aria-label="Pilih klip untuk ditambahkan"
                  className="absolute right-0 bottom-9 z-50 w-72 rounded-xl border border-[#2D323D] bg-[#14171D] p-2 shadow-2xl"
                >
                  <div className="mb-1.5 flex items-center justify-between gap-2 border-b border-[#232730] pb-1.5">
                    <span className="text-[11px] font-semibold text-[#F4F5F7]">
                      Tambah Klip ke Timeline
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowAddPicker(false)}
                      className="rounded px-1.5 py-0.5 text-[10px] text-[#9CA3B0] hover:bg-[#232730] hover:text-white"
                    >
                      Tutup
                    </button>
                  </div>
                  {selectedClipIndex >= 0 && (
                    <div className="mb-2 grid grid-cols-2 gap-1 rounded-lg bg-[#0B0C0E] p-0.5 text-[10px]">
                      <button
                        type="button"
                        onClick={() => setInsertTargetMode('after')}
                        className={`rounded-md py-1 font-medium transition-colors ${
                          insertTargetMode === 'after'
                            ? 'bg-[#FF5A1F] text-white'
                            : 'text-[#9CA3B0] hover:text-white'
                        }`}
                      >
                        Setelah Klip #{selectedClipIndex + 1}
                      </button>
                      <button
                        type="button"
                        onClick={() => setInsertTargetMode('end')}
                        className={`rounded-md py-1 font-medium transition-colors ${
                          insertTargetMode === 'end'
                            ? 'bg-[#FF5A1F] text-white'
                            : 'text-[#9CA3B0] hover:text-white'
                        }`}
                      >
                        Paling Akhir
                      </button>
                    </div>
                  )}
                  <div className="max-h-56 space-y-1 overflow-y-auto pr-0.5">
                    {videoAssets.map((v) => (
                      <button
                        key={v.id}
                        type="button"
                        onClick={() => handlePickInsertAsset(v)}
                        className="flex w-full items-center gap-2 rounded-lg border border-transparent bg-[#1B1F27] p-1.5 text-left transition-colors hover:border-[#FF5A1F]/70 hover:bg-[#222731]"
                      >
                        {v.thumbnailUrl ? (
                          <img
                            src={v.thumbnailUrl}
                            alt=""
                            className="h-9 w-12 shrink-0 rounded object-cover"
                          />
                        ) : (
                          <div className="flex h-9 w-12 shrink-0 items-center justify-center rounded bg-[#0B0C0E] text-[9px] text-[#6E7685]">
                            VID
                          </div>
                        )}
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-[11px] font-medium text-[#F4F5F7]">
                            {v.name}
                          </div>
                          <div className="flex items-center gap-1.5 text-[10px] text-[#9CA3B0]">
                            <span>{ASSET_CATEGORY_LABELS[v.category]}</span>
                            <span className="font-mono tabular-nums">
                              {v.duration.toFixed(1)}s
                            </span>
                          </div>
                        </div>
                        <Plus className="h-3.5 w-3.5 shrink-0 text-[#FF5A1F]" aria-hidden="true" />
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {onAddSubtitleAtPlayhead && (
            <button
              type="button"
              disabled={totalDuration <= 0}
              onClick={() => onAddSubtitleAtPlayhead(seqTime)}
              title="Tambah baris teks/subtitle baru tepat di posisi playhead"
              className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-[#232730] bg-[#181B21] px-2 text-[11px] font-medium text-[#E2E8F0] transition-colors hover:border-[#FF5A1F] disabled:opacity-35"
            >
              <Type className="h-3 w-3" aria-hidden="true" />
              Teks
            </button>
          )}

          {selectedSubtitle && (onDuplicateSubtitle || onRemoveSubtitle) && (
            <div className="flex items-center gap-1 rounded-md border border-[#FF5A1F]/40 bg-[#261611] px-1.5 py-0.5 text-[10px] text-[#FFD7C7]">
              <span className="max-w-[78px] truncate font-medium">“{selectedSubtitle.text}”</span>
              {onDuplicateSubtitle && (
                <button
                  type="button"
                  onClick={() => onDuplicateSubtitle(selectedSubtitle.id)}
                  title="Duplikat teks/subtitle terpilih (Ctrl+D)"
                  aria-label="Duplikat subtitle terpilih"
                  className="inline-flex h-5 items-center gap-0.5 rounded px-1 hover:bg-[#FF5A1F]/30"
                >
                  <Copy className="h-2.5 w-2.5" aria-hidden="true" />
                </button>
              )}
              {onRemoveSubtitle && (
                <button
                  type="button"
                  onClick={() => onRemoveSubtitle(selectedSubtitle.id)}
                  title="Hapus teks/subtitle terpilih"
                  aria-label="Hapus subtitle terpilih"
                  className="inline-flex h-5 items-center rounded px-1 hover:bg-[#EF4444]/30 hover:text-[#FCA5A5]"
                >
                  <Trash2 className="h-2.5 w-2.5" aria-hidden="true" />
                </button>
              )}
            </div>
          )}

          {selectedClip && selectedAsset ? (
            <>
              <button
                type="button"
                disabled={!canSplit}
                onClick={onSplitAtPlayhead}
                title={
                  canSplit
                    ? 'Potong klip tepat di garis playhead (S)'
                    : 'Geser garis oranye ke tengah klip untuk memotong (S)'
                }
                className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-[#232730] bg-[#181B21] px-2 text-[11px] font-medium text-[#F4F5F7] transition-colors hover:border-[#FF5A1F] disabled:opacity-35"
              >
                <Scissors className="h-3 w-3" aria-hidden="true" />
                Potong
              </button>

              {onDuplicateClip && (
                <button
                  type="button"
                  onClick={() => onDuplicateClip(selectedClip.id)}
                  title="Duplikat klip terpilih tepat di sebelahnya (Ctrl+D)"
                  aria-label="Duplikat klip terpilih"
                  className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-[#232730] bg-[#181B21] px-2 text-[11px] font-medium text-[#F4F5F7] transition-colors hover:border-[#FF5A1F]"
                >
                  <Copy className="h-3 w-3" aria-hidden="true" />
                  Duplikat
                </button>
              )}

              <div className="hidden items-center gap-1.5 rounded-md border border-[#232730] bg-[#181B21] px-1.5 py-0.5 text-[11px] text-[#9CA3B0] md:flex">
                <label className="inline-flex items-center gap-1">
                  <span>In</span>
                  <input
                    type="number"
                    min={0}
                    max={Math.max(0, selectedClip.endTime - 0.5)}
                    step={0.5}
                    value={Number(selectedClip.startTime.toFixed(1))}
                    onChange={(e) =>
                      onUpdateClip(selectedClip.id, {
                        startTime: Math.max(
                          0,
                          Math.min(selectedClip.endTime - 0.5, Number(e.target.value) || 0)
                        ),
                      })
                    }
                    className="w-12 rounded bg-[#0B0C0E] px-1 py-0.5 font-mono text-[11px] text-[#F4F5F7] tabular-nums focus:outline-none focus:ring-1 focus:ring-[#FF5A1F]"
                  />
                </label>
                <label className="inline-flex items-center gap-1">
                  <span>Out</span>
                  <input
                    type="number"
                    min={selectedClip.startTime + 0.5}
                    max={selectedAsset.duration}
                    step={0.5}
                    value={Number(selectedClip.endTime.toFixed(1))}
                    onChange={(e) =>
                      onUpdateClip(selectedClip.id, {
                        endTime: Math.max(
                          selectedClip.startTime + 0.5,
                          Math.min(
                            selectedAsset.duration,
                            Number(e.target.value) || selectedClip.startTime + 1
                          )
                        ),
                      })
                    }
                    className="w-12 rounded bg-[#0B0C0E] px-1 py-0.5 font-mono text-[11px] text-[#F4F5F7] tabular-nums focus:outline-none focus:ring-1 focus:ring-[#FF5A1F]"
                  />
                </label>
                <label className="inline-flex items-center gap-1">
                  <span>Vol</span>
                  <input
                    type="range"
                    min={0}
                    max={1.5}
                    step={0.05}
                    value={selectedClip.volume}
                    onChange={(e) =>
                      onUpdateClip(selectedClip.id, { volume: Number(e.target.value) })
                    }
                    className="studio-slider w-10"
                  />
                </label>
                <select
                  aria-label="Kecepatan klip"
                  value={selectedClip.speed}
                  onChange={(e) =>
                    onUpdateClip(selectedClip.id, { speed: Number(e.target.value) })
                  }
                  className="rounded bg-[#0B0C0E] px-1 py-0.5 font-mono text-[11px] text-[#F4F5F7] focus:outline-none"
                >
                  <option value={0.75}>0.75x</option>
                  <option value={1}>1x</option>
                  <option value={1.25}>1.25x</option>
                  <option value={1.5}>1.5x</option>
                  <option value={2}>2x</option>
                </select>
              </div>

              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => onMoveClip(selectedClip.id, -1)}
                  aria-label="Geser klip ke kiri"
                  className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-[#232730] bg-[#181B21] text-[#9CA3B0] hover:text-[#F4F5F7]"
                >
                  <ArrowLeft className="h-3 w-3" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={() => onMoveClip(selectedClip.id, 1)}
                  aria-label="Geser klip ke kanan"
                  className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-[#232730] bg-[#181B21] text-[#9CA3B0] hover:text-[#F4F5F7]"
                >
                  <ArrowRight className="h-3 w-3" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={() => onRemoveClip(selectedClip.id)}
                  aria-label="Hapus klip dari timeline"
                  className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-[#232730] bg-[#181B21] text-[#9CA3B0] hover:border-[#EF4444]/60 hover:text-[#EF4444]"
                >
                  <Trash2 className="h-3 w-3" aria-hidden="true" />
                </button>
              </div>
            </>
          ) : (
            <span className="text-[11px] text-[#6E7685]">
              Spasi putar · S potong · Ctrl+D duplikat · Panah geser
            </span>
          )}

          {bgmAsset && (
            <div className="hidden items-center gap-1.5 border-l border-[#232730] pl-2.5 text-[11px] text-[#9CA3B0] xl:flex">
              <Music className="h-3 w-3 text-[#FF5A1F]" aria-hidden="true" />
              <span className="max-w-[80px] truncate">{bgmAsset.name}</span>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={project.bgmVolume}
                onChange={(e) => onUpdateProject({ bgmVolume: Number(e.target.value) })}
                aria-label="Volume BGM"
                className="studio-slider w-12"
              />
            </div>
          )}
        </div>
      </div>

      {/* Multi-Track Horizontal Lanes */}
      <div className="flex select-none px-3 py-2 sm:px-4">
        <div className="hidden w-14 shrink-0 flex-col pr-2 text-[10px] font-medium text-[#6E7685] sm:flex">
          <div className="h-4" aria-hidden="true" />
          <div className="mt-0.5 flex h-5 items-center">Teks</div>
          <div className="mt-1 flex h-12 items-center text-[#9CA3B0]">Video</div>
          <div className="mt-1 flex h-5 items-center">Audio</div>
        </div>

        <div
          ref={lanesRef}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          className="relative min-w-0 flex-1 cursor-ew-resize overflow-hidden"
        >
          {/* Ruler */}
          <div className="relative h-4 border-b border-[#232730]">
            {ticks.map((t, idx) => {
              const leftPct = totalDuration > 0 ? (t / totalDuration) * 100 : (t / 30) * 100;
              const isFirst = idx === 0;
              const isLast = idx === ticks.length - 1;
              return (
                <div
                  key={t}
                  style={{ left: `${Math.min(100, leftPct)}%` }}
                  className={`pointer-events-none absolute top-0 flex h-full flex-col justify-between ${
                    isFirst
                      ? 'pl-1.5'
                      : isLast
                        ? '-translate-x-full items-end pr-0.5'
                        : '-translate-x-1/2 items-center'
                  }`}
                >
                  <span className="font-mono text-[9px] leading-none text-[#6E7685] tabular-nums">
                    {formatTimeShort(t)}
                  </span>
                  <span className="h-1 w-px bg-[#2D323D]" />
                </div>
              );
            })}
          </div>

          {/* Teks Lane */}
          <div className="relative mt-0.5 h-5 overflow-hidden rounded bg-[#0B0C0E]">
            {hookBannerWidthPct > 0 && (
              <div
                style={{ width: `${hookBannerWidthPct}%` }}
                className={`absolute inset-y-0.5 left-0 flex items-center overflow-hidden rounded-sm px-1.5 text-[9.5px] font-medium ${
                  hookOverLimit
                    ? 'bg-[#EF4444]/25 text-[#FCA5A5]'
                    : 'bg-[#FF5A1F]/22 text-[#FFB094]'
                }`}
              >
                <span className="truncate">Hook: {project.hookText}</span>
              </div>
            )}
            {totalDuration > 0 &&
              project.subtitles.map((seg) => {
                const l = (seg.start / totalDuration) * 100;
                const rawW = ((seg.end - seg.start) / totalDuration) * 100;
                const w = Math.max(1.2, rawW);
                const isNarrow = w < 4.5;
                const isSubSelected = selectedSubtitleId === seg.id;
                return (
                  <div
                    key={seg.id}
                    title={`${seg.text} (${seg.start.toFixed(1)}s–${seg.end.toFixed(1)}s) · Klik untuk edit, geser untuk sinkron`}
                    style={{ left: `${l}%`, width: `${Math.min(100 - l, w)}%` }}
                    onPointerDown={(e) => handleSubPointerDown(e, seg.id, seg.start, seg.end, 'move')}
                    onPointerMove={handleSubPointerMove}
                    onPointerUp={handleSubPointerUp}
                    onPointerCancel={handleSubPointerUp}
                    className={`group absolute inset-y-0.5 z-10 flex cursor-pointer items-center overflow-hidden rounded-sm border text-[9px] active:cursor-grabbing ${
                      isNarrow ? 'px-0.5' : 'px-1.5'
                    } ${
                      isSubSelected
                        ? 'border-[#FF5A1F] bg-[#3A241A] text-[#FFD7C7] z-20'
                        : isNarrow
                          ? 'border-[#3A4150] bg-[#313847] text-[#E2E8F0] hover:border-[#FF5A1F]/80 hover:bg-[#3A4254]'
                          : 'border-transparent bg-[#2A2F3A] text-[#E2E8F0] hover:border-[#FF5A1F]/70 hover:bg-[#323947]'
                    }`}
                  >
                    <div
                      onPointerDown={(e) => handleSubPointerDown(e, seg.id, seg.start, seg.end, 'left')}
                      onPointerMove={handleSubPointerMove}
                      onPointerUp={handleSubPointerUp}
                      onPointerCancel={handleSubPointerUp}
                      className="absolute inset-y-0 left-0 w-1.5 cursor-col-resize opacity-0 hover:bg-[#FF5A1F] group-hover:opacity-90"
                    />
                    {!isNarrow && <span className="truncate select-none">{seg.text}</span>}
                    <div
                      onPointerDown={(e) => handleSubPointerDown(e, seg.id, seg.start, seg.end, 'right')}
                      onPointerMove={handleSubPointerMove}
                      onPointerUp={handleSubPointerUp}
                      onPointerCancel={handleSubPointerUp}
                      className="absolute inset-y-0 right-0 w-1.5 cursor-col-resize opacity-0 hover:bg-[#FF5A1F] group-hover:opacity-90"
                    />
                  </div>
                );
              })}
            {totalDuration === 0 && (
              <span className="flex h-full items-center px-2 text-[10px] text-[#525866]">
                Track hook & subtitle
              </span>
            )}
          </div>

          {/* Video Lane — clean lightweight cards with source range & + insert end button */}
          <div className="relative mt-1 flex h-12 w-full overflow-hidden rounded-md bg-[#0B0C0E]">
            {slots.length === 0 ? (
              <button
                type="button"
                disabled={videoAssets.length === 0}
                onClick={() => {
                  setInsertTargetMode('end');
                  setShowAddPicker(true);
                }}
                className="flex h-full w-full items-center justify-center gap-1.5 border border-dashed border-[#2D323D] text-[11px] text-[#9CA3B0] transition-colors hover:border-[#FF5A1F]/70 hover:text-[#F4F5F7] disabled:cursor-default disabled:text-[#6E7685]"
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                {videoAssets.length > 0
                  ? 'Klik untuk menambahkan klip video ke timeline'
                  : 'Tambahkan video dari panel Media untuk mulai menyusun timeline'}
              </button>
            ) : (
              slots.map((slot) => {
                const widthPct = totalDuration > 0 ? (slot.effectiveDuration / totalDuration) * 100 : 0;
                const isSelected = selectedClip?.id === slot.clip.id;
                const st = CLIP_ACCENTS[slot.clip.category] ?? CLIP_ACCENTS.other;
                const asset = assetMap.get(slot.clip.assetId);
                const showThumb = widthPct >= 20 && Boolean(asset?.thumbnailUrl);
                const showFullText = widthPct >= 14;
                const showCompactText = widthPct >= 7.5 && widthPct < 14;
                return (
                  <div
                    key={slot.clip.id}
                    data-clip-id={slot.clip.id}
                    data-width-pct={widthPct.toFixed(1)}
                    title={`${
                      slot.clip.cueRole
                        ? CUE_ROLE_META[slot.clip.cueRole].label
                        : ASSET_CATEGORY_LABELS[slot.clip.category]
                    } · ${slot.clip.title} (${slot.effectiveDuration.toFixed(1)}s)`}
                    style={{ width: `${Math.max(1.2, widthPct)}%` }}
                    className={`group relative flex h-full min-w-0 items-center gap-1.5 overflow-hidden border-r border-[#0B0C0E] text-left transition-colors ${st.bg} ${
                      isSelected
                        ? 'z-10 ring-2 ring-inset ring-[#F4F5F7] ' + (widthPct >= 10 ? 'px-3' : 'px-0.5')
                        : (widthPct >= 8 ? 'px-1.5' : 'px-0') + ' hover:brightness-110'
                    }`}
                  >
                    {!isSelected && widthPct >= 4 && (
                      <span
                        className={`${widthPct >= 8 ? '-ml-1.5' : ''} h-full w-[3px] shrink-0 ${st.bar}`}
                        aria-hidden="true"
                      />
                    )}
                    {!isSelected && widthPct < 4 && (
                      <span className={`h-full w-full opacity-75 ${st.bar}`} aria-hidden="true" />
                    )}
                    {showThumb && (
                      <img
                        src={asset?.thumbnailUrl}
                        alt=""
                        aria-hidden="true"
                        decoding="async"
                        loading="lazy"
                        className="h-8 w-8 shrink-0 rounded-sm object-cover opacity-85"
                      />
                    )}
                    {showFullText && (
                      <div className="min-w-0 flex-1 overflow-hidden">
                        <div className="flex min-w-0 items-center gap-1">
                          <span className={`truncate text-[10px] font-semibold leading-tight ${st.label}`}>
                            {slot.clip.cueRole
                              ? CUE_ROLE_META[slot.clip.cueRole].label
                              : ASSET_CATEGORY_LABELS[slot.clip.category]}
                          </span>
                          {slot.clip.zoom > 1.01 && widthPct >= 18 && (
                            <span className="shrink-0 rounded bg-[#FF5A1F]/25 px-1 font-mono text-[8.5px] font-semibold text-[#FFB094] tabular-nums">
                              {slot.clip.zoom.toFixed(1)}×
                            </span>
                          )}
                        </div>
                        <div className="flex min-w-0 items-center justify-between gap-1 text-[10px] leading-tight text-[#9CA3B0]">
                          <span className="truncate">{slot.clip.title}</span>
                          {widthPct >= 17 && (
                            <span className="shrink-0 font-mono text-[9px] tabular-nums">
                              {slot.effectiveDuration.toFixed(1)}s
                            </span>
                          )}
                        </div>
                        {widthPct >= 22 && (
                          <div className="font-mono text-[8.5px] leading-tight text-[#6E7685] tabular-nums">
                            Sumber {slot.clip.startTime.toFixed(1)}–{slot.clip.endTime.toFixed(1)}s
                          </div>
                        )}
                      </div>
                    )}
                    {showCompactText && (
                      <div className="min-w-0 flex-1 overflow-hidden text-center">
                        <span className={`block truncate font-mono text-[9px] font-semibold leading-none tabular-nums ${st.label}`}>
                          {slot.effectiveDuration.toFixed(0)}s
                        </span>
                      </div>
                    )}

                    {isSelected && (
                      <>
                        <div
                          role="slider"
                          aria-label="Geser batas awal klip"
                          aria-valuenow={Number(slot.clip.startTime.toFixed(1))}
                          title="Tarik untuk pangkas awal (In)"
                          onPointerDown={(e) => handleTrimPointerDown(e, slot.clip, 'left')}
                          onPointerMove={handleTrimPointerMove}
                          onPointerUp={handleTrimPointerUp}
                          onPointerCancel={handleTrimPointerUp}
                          className="absolute inset-y-0 left-0 z-20 flex w-2.5 cursor-col-resize items-center justify-center bg-[#F4F5F7]/90 hover:bg-[#FF5A1F]"
                        >
                          <span className="h-4 w-[1.5px] rounded-full bg-[#0B0C0E]" />
                        </div>
                        <div
                          role="slider"
                          aria-label="Geser batas akhir klip"
                          aria-valuenow={Number(slot.clip.endTime.toFixed(1))}
                          title="Tarik untuk pangkas akhir (Out)"
                          onPointerDown={(e) => handleTrimPointerDown(e, slot.clip, 'right')}
                          onPointerMove={handleTrimPointerMove}
                          onPointerUp={handleTrimPointerUp}
                          onPointerCancel={handleTrimPointerUp}
                          className="absolute inset-y-0 right-0 z-20 flex w-2.5 cursor-col-resize items-center justify-center bg-[#F4F5F7]/90 hover:bg-[#FF5A1F]"
                        >
                          <span className="h-4 w-[1.5px] rounded-full bg-[#0B0C0E]" />
                        </div>
                      </>
                    )}
                  </div>
                );
              })
            )}
          </div>

          {/* Audio Lane */}
          <div className="relative mt-1 h-5 overflow-hidden rounded bg-[#0B0C0E]">
            {bgmAsset ? (
              <div className="relative flex h-full w-full items-center overflow-hidden bg-[#1A1310]">
                {Array.isArray(bgmPeaks) && bgmPeaks.length > 0 ? (
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-0 flex items-center gap-[1px] px-0.5 opacity-65"
                  >
                    {bgmPeaks.map((amp, idx) => (
                      <span
                        key={idx}
                        className="flex-1 rounded-full bg-[#FF5A1F]/70"
                        style={{ height: `${Math.max(12, Math.round(amp * 88))}%` }}
                      />
                    ))}
                  </div>
                ) : (
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-x-0 top-1/2 h-px bg-[#FF5A1F]/35"
                  />
                )}
                {totalDuration > 0 && Array.isArray(bgmBeats) && bgmBeats.length > 0 && (
                  <div aria-hidden="true" className="pointer-events-none absolute inset-0">
                    {bgmBeats
                      .map((b) => b - (project.bgmStartOffset || 0))
                      .filter((t) => t > 0 && t < totalDuration)
                      .slice(0, 120)
                      .map((t, idx) => (
                        <span
                          key={idx}
                          style={{ left: `${(t / totalDuration) * 100}%` }}
                          className="absolute inset-y-0 w-px bg-[#FFD93D]/45"
                        />
                      ))}
                  </div>
                )}
                <span className="relative z-10 truncate rounded bg-[#1A1310]/70 px-1.5 text-[9.5px] font-medium text-[#FFB094]">
                  BGM: {bgmAsset.name} ({Math.round(project.bgmVolume * 100)}%)
                  {bgmBpm && bgmBpm > 0 ? ` · ${bgmBpm} BPM` : ''}
                </span>
              </div>
            ) : (
              <span className="flex h-full items-center px-2 text-[10px] text-[#525866]">
                Belum ada musik latar (opsional)
              </span>
            )}
          </div>

          {/* 100% GPU-Composited Playhead: line starts BELOW ruler (top-4) so timestamps like 00:30 are NEVER covered! */}
          {totalDuration > 0 && (
            <div
              ref={playheadRef}
              data-testid="timeline-playhead"
              style={{ transform: `translate3d(${pct}%, 0, 0)` }}
              className="pointer-events-none absolute top-0 right-0 bottom-0 left-0 z-20 will-change-transform"
            >
              {/* Small bottom-aligned pointer triangle on the ruler border line */}
              <div
                aria-hidden="true"
                className="absolute top-[11px] left-0 h-0 w-0 -translate-x-1/2 border-x-[4px] border-t-[5px] border-x-transparent border-t-[#FF5A1F]"
              />
              {/* Clean vertical playhead bar across Teks, Video, and Audio lanes only */}
              <div className="absolute top-4 bottom-0 left-0 w-[2px] -translate-x-1/2 bg-[#FF5A1F]" />
            </div>
          )}
        </div>
      </div>
    </section>
  );
});
