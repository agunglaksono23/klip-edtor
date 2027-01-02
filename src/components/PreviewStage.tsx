import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Disc3,
  Eye,
  EyeOff,
  Film,
  Heart,
  Loader2,
  Maximize2,
  MessageCircle,
  Minimize2,
  Move,
  Play,
  Share2,
  Sparkles,
  Upload,
} from 'lucide-react';
import type {
  AspectRatio,
  FitMode,
  MediaAsset,
  SequenceProject,
  TimelineClip,
  ViralStylePresetId,
} from '../types/clip';
import {
  buildSequenceSlots,
  formatTime,
  getActiveSubtitleAtTime,
  getActiveWordIndex,
  getSequenceDuration,
  resolveClipFocusAndZoomAtProgress,
  resolvePreBumperCtaWindow,
  resolveSlotFast,
  shouldWarnHeavyFile,
  type MaterialReadinessResult,
} from '../utils/briefEngine';
import {
  computeHookFontPx,
  computeSubtitleFontPx,
  dedupePromoAndCta,
  getOverlayFontCanvas,
  pickViralEmojiForText,
  resolveSubtitleRenderY,
} from '../utils/overlayStyles';
import {
  computeBgmDuckMultiplier,
  computeColorFilterString,
  computeHookEntrance,
  computeTransitionFrameFx,
  describeViralStyle,
  VIRAL_STYLE_PRESETS,
} from '../utils/viralStyles';
import {
  playLiveSfx,
  resolveClimaxSfx,
  resolveCtaSfx,
  resolveSmartCueSfx,
  unlockSfxAudio,
} from '../utils/sfxEngine';
import { sampleUniformEdgeColor } from '../utils/videoExporter';
import { TimelineDock } from './TimelineDock';

interface PreviewStageProps {
  project: SequenceProject;
  assets: MediaAsset[];
  activeModeLabel: string;
  readiness: MaterialReadinessResult;
  selectedClipId: string | null;
  maxHookPercent: number;
  stageLoadingText?: string | null;
  onSelectClip: (clipId: string) => void;
  onUpdateClip: (clipId: string, patch: Partial<TimelineClip>) => void;
  onSplitClipAtTime: (seqTime: number) => void;
  onDuplicateClip?: (clipId: string) => void;
  onInsertAssetAt?: (asset: MediaAsset, insertIndex?: number) => void;
  onAddSubtitleAtPlayhead?: (seqTime: number) => void;
  onDuplicateSubtitle?: (subId: string) => void;
  onRemoveSubtitle?: (subId: string) => void;
  onMoveClip: (clipId: string, dir: -1 | 1) => void;
  onRemoveClip: (clipId: string) => void;
  onUpdateProject: (patch: Partial<SequenceProject>) => void;
  onApplyViralPreset: (presetId: ViralStylePresetId) => void;
  onTriggerUpload: () => void;
  onJumpToMissing?: () => void;
  onPlayheadChange?: (t: number) => void;
  onPlaybackActivityChange?: (busy: boolean) => void;
  seekCommand?: { seqTime: number; nonce: number } | null;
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

const ASPECT_OPTIONS: AspectRatio[] = ['9:16', '4:5', '1:1', '16:9'];
const FIT_OPTIONS: Array<{ id: FitMode; label: string }> = [
  { id: 'fill', label: 'Full' },
  { id: 'fit-blur', label: 'Fit' },
];

type VideoWithFastSeek = HTMLVideoElement & {
  fastSeek?: (time: number) => void;
};

interface SeekLock {
  active: boolean;
  targetSeq: number;
  targetSource: number;
  clipId: string;
  startedAt: number;
}

export function PreviewStage({
  project,
  assets,
  activeModeLabel,
  readiness,
  selectedClipId,
  maxHookPercent,
  stageLoadingText,
  onSelectClip,
  onUpdateClip,
  onSplitClipAtTime,
  onDuplicateClip,
  onInsertAssetAt,
  onAddSubtitleAtPlayhead,
  onDuplicateSubtitle,
  onRemoveSubtitle,
  onMoveClip,
  onRemoveClip,
  onUpdateProject,
  onApplyViralPreset,
  onTriggerUpload,
  onJumpToMissing,
  onPlayheadChange,
  onPlaybackActivityChange,
  seekCommand,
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
}: PreviewStageProps) {
  // Double-buffered dual video decks (zero reload flash & silky cuts!)
  const deckRefs = useRef<[VideoWithFastSeek | null, VideoWithFastSeek | null]>([null, null]);
  const [activeDeck, setActiveDeck] = useState<0 | 1>(0);
  const activeDeckRef = useRef<0 | 1>(0);
  activeDeckRef.current = activeDeck;
  const stageBoxRef = useRef<HTMLDivElement | null>(null);
  const [stageSize, setStageSize] = useState({ width: 270, height: 480 });
  const [isReframeMode, setIsReframeMode] = useState(false);
  const reframeDragRef = useRef<{
    startX: number;
    startY: number;
    origFocusX: number;
    origFocusY: number;
    rectW: number;
    rectH: number;
    clipId: string;
  } | null>(null);
  const deckClipRef = useRef<[TimelineClip | null, TimelineClip | null]>([null, null]);

  const ambientCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const edgeCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const bgmAudioRef = useRef<HTMLAudioElement | null>(null);
  const timeTextRef = useRef<HTMLSpanElement | null>(null);
  const playheadRef = useRef<HTMLDivElement | null>(null);
  const progressBarRef = useRef<HTMLDivElement | null>(null);
  const flashWhiteRef = useRef<HTMLDivElement | null>(null);
  const flashBlackRef = useRef<HTMLDivElement | null>(null);
  const filmBurnRef = useRef<HTMLDivElement | null>(null);
  const glitchLayerRef = useRef<HTMLDivElement | null>(null);
  const stageMotionRef = useRef<HTMLDivElement | null>(null);
  const lastCutClipIdRef = useRef<string>('');
  const lastCtaSfxRef = useRef<boolean>(false);

  const [seqTime, setSeqTime] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [showSafeZone, setShowSafeZone] = useState(false);
  const [mediaError, setMediaError] = useState<string | null>(null);
  const [isBuffering, setIsBuffering] = useState(false);
  const [bumperEdgeBg, setBumperEdgeBg] = useState<string | null>(null);
  const bufferingTimerRef = useRef<number | null>(null);

  const scheduleBuffering = useCallback((next: boolean, delayMs = 120) => {
    if (bufferingTimerRef.current !== null) {
      window.clearTimeout(bufferingTimerRef.current);
      bufferingTimerRef.current = null;
    }
    if (!next) {
      setIsBuffering(false);
      return;
    }
    bufferingTimerRef.current = window.setTimeout(() => {
      setIsBuffering(true);
      bufferingTimerRef.current = null;
    }, delayMs);
  }, []);

  useEffect(() => {
    return () => {
      if (bufferingTimerRef.current !== null) window.clearTimeout(bufferingTimerRef.current);
    };
  }, []);

  const isScrubbingRef = useRef(false);
  const lastScrubSeekRef = useRef(0);
  const seekLockRef = useRef<SeekLock>({
    active: false,
    targetSeq: 0,
    targetSource: 0,
    clipId: '',
    startedAt: 0,
  });

  const assetMap = useMemo(() => new Map(assets.map((a) => [a.id, a])), [assets]);
  const slots = useMemo(() => buildSequenceSlots(project.clips), [project.clips]);
  const totalDuration = useMemo(() => getSequenceDuration(project.clips), [project.clips]);

  // Clamp seqTime cleanly when timeline shrinks
  useEffect(() => {
    if (totalDuration === 0) {
      if (seqTime !== 0) setSeqTime(0);
      if (isPlaying) setIsPlaying(false);
      return;
    }
    if (seqTime > totalDuration) {
      setSeqTime(0);
      setIsPlaying(false);
    }
  }, [totalDuration, seqTime, isPlaying]);

  const resolved = useMemo(() => resolveSlotFast(slots, seqTime), [slots, seqTime]);
  const activeSlotIdx = resolved?.index ?? -1;
  const activeClip = resolved?.slot.clip ?? null;
  const activeAsset = activeClip ? assetMap.get(activeClip.assetId) ?? null : null;
  const nextSlot = activeSlotIdx >= 0 && activeSlotIdx + 1 < slots.length ? slots[activeSlotIdx + 1] : null;
  const nextAsset = nextSlot ? assetMap.get(nextSlot.clip.assetId) ?? null : null;

  const selectedClip =
    project.clips.find((c) => c.id === selectedClipId) ?? activeClip ?? null;
  const bgmAsset = project.bgmAssetId ? assetMap.get(project.bgmAssetId) ?? null : null;

  // Measure live stage dimensions so DOM overlays match Canvas export 1:1 WYSIWYG
  useEffect(() => {
    const el = stageBoxRef.current;
    if (!el) return;
    const updateSize = () => {
      const r = el.getBoundingClientRect();
      if (r.width >= 100 && r.height >= 100) {
        setStageSize((prev) =>
          Math.abs(prev.width - r.width) > 2 || Math.abs(prev.height - r.height) > 2
            ? { width: r.width, height: r.height }
            : prev
        );
      }
    };
    updateSize();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(updateSize);
    ro.observe(el);
    return () => ro.disconnect();
  }, [project.aspectRatio, project.clips.length]);

  // Turn off reframe mode automatically when switching to fit-blur or clearing selection
  useEffect(() => {
    if (!selectedClip || selectedClip.fitMode !== 'fill') {
      setIsReframeMode(false);
    }
  }, [selectedClip?.id, selectedClip?.fitMode]);

  const stateRef = useRef({
    project,
    slots,
    assetMap,
    totalDuration,
    isPlaying,
    isMuted,
    localSeqTime: seqTime,
    overlayKey: '',
    lastAmbientDraw: 0,
    lastDomTimePaint: 0,
    activeClipId: activeClip?.id ?? '',
  });
  stateRef.current.project = project;
  stateRef.current.slots = slots;
  stateRef.current.assetMap = assetMap;
  stateRef.current.totalDuration = totalDuration;
  stateRef.current.isPlaying = isPlaying;
  stateRef.current.isMuted = isMuted;
  stateRef.current.activeClipId = activeClip?.id ?? '';
  if (!isPlaying && !isScrubbingRef.current && !seekLockRef.current.active) {
    stateRef.current.localSeqTime = seqTime;
  }

  // Inform App when playback or scrubbing is active so background thumbnail decode pauses
  useEffect(() => {
    onPlaybackActivityChange?.(isPlaying || isScrubbingRef.current);
  }, [isPlaying, onPlaybackActivityChange]);

  // Direct GPU playhead + progress bar + text update (ZERO React reconciliation!)
  const paintPlayheadGpu = useCallback((t: number, total: number, forceText = false) => {
    if (total > 0) {
      const pct = Math.min(100, Math.max(0, (t / total) * 100));
      if (playheadRef.current) {
        playheadRef.current.style.transform = `translate3d(${pct}%, 0, 0)`;
      }
      if (progressBarRef.current) {
        progressBarRef.current.style.transform = `scaleX(${Math.max(0, Math.min(1, t / total))})`;
      }
    }
    const now = performance.now();
    if (timeTextRef.current && (forceText || now - stateRef.current.lastDomTimePaint > 85)) {
      stateRef.current.lastDomTimePaint = now;
      timeTextRef.current.textContent = `${formatTime(t)} / ${formatTime(total)}`;
    }
  }, []);

  // Direct GPU transition, shake, and glitch envelope (zero React re-renders!)
  const paintStageFxGpu = useCallback(
    (
      transition: SequenceProject['transitionStyle'],
      localTimeSec: number,
      clipIndex: number,
      enableShake: boolean,
      isBumper: boolean
    ) => {
      const fx = computeTransitionFrameFx(transition, localTimeSec, clipIndex, enableShake, isBumper);
      if (flashWhiteRef.current) {
        flashWhiteRef.current.style.opacity = String(fx.flashWhiteAlpha);
      }
      if (flashBlackRef.current) {
        flashBlackRef.current.style.opacity = String(fx.flashBlackAlpha);
      }
      if (filmBurnRef.current) {
        filmBurnRef.current.style.opacity = String(fx.filmBurnAlpha);
      }
      if (glitchLayerRef.current) {
        glitchLayerRef.current.style.opacity = String(fx.glitchStrength > 0.02 ? Math.min(0.85, fx.glitchStrength * 0.9) : 0);
        const shiftPx = (fx.glitchStrength * 14).toFixed(1);
        glitchLayerRef.current.style.transform = fx.glitchStrength > 0.02 ? `translate3d(${shiftPx}px, 0, 0)` : 'none';
      }
      if (stageMotionRef.current) {
        const slidePx = fx.slideX * (stageBoxRef.current?.clientWidth || 320);
        const tx = fx.shakeX * 5 + slidePx;
        const ty = fx.shakeY * 4;
        stageMotionRef.current.style.transform =
          fx.zoomBoost > 1.001 || Math.abs(tx) > 0.05 || Math.abs(ty) > 0.05
            ? `translate3d(${tx.toFixed(1)}px, ${ty.toFixed(1)}px, 0) scale(${fx.zoomBoost})`
            : 'translate3d(0, 0, 0) scale(1)';
      }
      // Genuine optical crossfade blend between incoming active deck & outgoing standby deck
      const curIdx = activeDeckRef.current;
      const otherIdx: 0 | 1 = curIdx === 0 ? 1 : 0;
      const activeEl = deckRefs.current[curIdx];
      const otherEl = deckRefs.current[otherIdx];
      if (fx.crossfadeAlpha > 0.01 && clipIndex > 0) {
        if (activeEl) activeEl.style.opacity = '1';
        if (otherEl) {
          otherEl.style.opacity = String(fx.crossfadeAlpha);
          otherEl.style.zIndex = '11';
        }
      } else {
        if (activeEl) activeEl.style.opacity = '1';
        if (otherEl) {
          otherEl.style.opacity = '0';
          otherEl.style.zIndex = '0';
        }
      }
    },
    []
  );

  // Draw one tiny ambient background frame only when Fit mode is active
  // (and detect flat-color official bumpers so edges blend with ZERO horizontal seam!)
  const drawAmbientOnce = useCallback(() => {
    const vid = deckRefs.current[activeDeckRef.current];
    const clip = deckClipRef.current[activeDeckRef.current];
    const isBumper = clip?.category === 'bumper';
    if (vid && isBumper && clip?.fitMode === 'fit-blur' && vid.readyState >= 2 && vid.videoWidth) {
      if (!edgeCanvasRef.current && typeof document !== 'undefined') {
        edgeCanvasRef.current = document.createElement('canvas');
      }
      const edge = sampleUniformEdgeColor(vid, edgeCanvasRef.current);
      setBumperEdgeBg(edge);
      if (edge) return;
    } else if (!isBumper) {
      setBumperEdgeBg((prev) => (prev === null ? prev : null));
    }
    const ac = ambientCanvasRef.current;
    if (!vid || !ac || vid.readyState < 2 || !vid.videoWidth) return;
    const ctx = ac.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(vid, 0, 0, ac.width, ac.height);
  }, []);

  // Helper: safely load & cue a specific deck to a URL + source timestamp
  const loadDeck = useCallback(
    (
      deckIdx: 0 | 1,
      srcUrl: string,
      targetTime: number,
      opts: { speed?: number; muted?: boolean; volume?: number; autoPlay?: boolean; useFast?: boolean } = {}
    ) => {
      const v = deckRefs.current[deckIdx];
      if (!v || !srcUrl) return;

      const sameSrc = v.getAttribute('data-src') === srcUrl;
      const applyTarget = () => {
        if (typeof opts.speed === 'number') { v.playbackRate = opts.speed || 1; (v as HTMLVideoElement & { preservesPitch?: boolean }).preservesPitch = true; }
        if (typeof opts.muted === 'boolean') v.muted = opts.muted;
        if (typeof opts.volume === 'number') v.volume = Math.max(0, Math.min(1, opts.volume));

        const diff = Math.abs(v.currentTime - targetTime);
        if (diff > 0.08 && !v.seeking) {
          try {
            if (opts.useFast && typeof v.fastSeek === 'function') {
              v.fastSeek(targetTime);
            } else {
              v.currentTime = targetTime;
            }
          } catch {
            // Ignore transient seek error before seekable ranges load
          }
        }
        if (opts.autoPlay && v.paused) {
          v.play().catch(() => {});
        }
      };

      if (!sameSrc) {
        v.setAttribute('data-src', srcUrl);
        v.src = srcUrl;
        v.load();
        const onMeta = () => {
          applyTarget();
        };
        v.addEventListener('loadedmetadata', onMeta, { once: true });
      } else if (v.readyState >= 1) {
        applyTarget();
      } else {
        const onMeta = () => applyTarget();
        v.addEventListener('loadedmetadata', onMeta, { once: true });
      }
    },
    []
  );

  // Keep active deck synced ONLY when active source URL or clip changes
  const activeSrcUrl = activeAsset?.objectUrl ?? '';
  useEffect(() => {
    if (!activeClip || !activeSrcUrl) return;
    setMediaError(null);

    const lockedTarget =
      seekLockRef.current.active && seekLockRef.current.clipId === activeClip.id
        ? seekLockRef.current.targetSource
        : null;
    const desired =
      lockedTarget !== null
        ? lockedTarget
        : (resolveSlotFast(stateRef.current.slots, stateRef.current.localSeqTime)?.sourceTime ??
          activeClip.startTime);

    const v = deckRefs.current[activeDeckRef.current];
    const sameSrc = v?.getAttribute('data-src') === activeSrcUrl;

    // Seamless split-clip handoff: if same source is already playing near target, DO NOT seek!
    const nearEnough = v && sameSrc && Math.abs(v.currentTime - desired) <= 0.3;

    deckClipRef.current[activeDeckRef.current] = activeClip;
    loadDeck(activeDeckRef.current, activeSrcUrl, nearEnough && v ? v.currentTime : desired, {
      speed: activeClip.speed || 1,
      muted: stateRef.current.isMuted,
      volume: activeClip.volume,
      autoPlay: stateRef.current.isPlaying,
    });

    if (activeClip.fitMode === 'fit-blur') {
      drawAmbientOnce();
    } else {
      setBumperEdgeBg(null);
    }
  }, [activeSrcUrl, activeClip?.id, activeClip?.fitMode, loadDeck, drawAmbientOnce]);

  // Preload NEXT clip silently on the standby deck (instant zero-lag cut!)
  const nextSrcUrl = nextAsset?.objectUrl ?? '';
  useEffect(() => {
    if (!nextSlot || !nextSrcUrl) return;
    const standbyIdx: 0 | 1 = activeDeckRef.current === 0 ? 1 : 0;
    const standbyVid = deckRefs.current[standbyIdx];
    if (!standbyVid) return;
    standbyVid.pause();
    deckClipRef.current[standbyIdx] = nextSlot.clip;
    loadDeck(standbyIdx, nextSrcUrl, nextSlot.clip.startTime, {
      speed: nextSlot.clip.speed || 1,
      muted: true,
      volume: 0,
      autoPlay: false,
    });
  }, [nextSlot?.clip.id, nextSrcUrl, nextSlot?.clip.startTime, activeDeck, loadDeck]);

  // Sync mute, volume & playback speed independently (never stalls video decoder!)
  useEffect(() => {
    const v = deckRefs.current[activeDeckRef.current];
    if (!v || !activeClip) return;
    v.muted = isMuted;
    v.volume = Math.max(0, Math.min(1, activeClip.volume));
    v.playbackRate = activeClip.speed || 1; (v as HTMLVideoElement & { preservesPitch?: boolean }).preservesPitch = true;
  }, [isMuted, activeClip?.volume, activeClip?.speed, activeDeck]);

  useEffect(() => {
    const bgm = bgmAudioRef.current;
    if (!bgm) return;
    bgm.muted = isMuted;
    bgm.volume = Math.max(0, Math.min(1, project.bgmVolume));
  }, [isMuted, project.bgmVolume, bgmAsset?.id]);

  // Core precision seek: NEVER gets overwritten by stale video.currentTime!
  const commitSeek = useCallback(
    (targetSeq: number, opts: { fast?: boolean; commitReact?: boolean } = {}) => {
      const s = stateRef.current;
      const total = s.totalDuration;
      if (total <= 0) return;

      const clamped = Math.max(0, Math.min(total, targetSeq));
      const res = resolveSlotFast(s.slots, clamped);
      if (!res) return;

      s.localSeqTime = clamped;
      paintPlayheadGpu(clamped, total, true);
      onPlayheadChange?.(clamped);

      const targetAsset = s.assetMap.get(res.slot.clip.assetId);
      if (!targetAsset) return;

      const isFastScrub = Boolean(opts.fast);
      const shouldCommitReact = opts.commitReact !== false;

      if (!isFastScrub) {
        seekLockRef.current = {
          active: true,
          targetSeq: clamped,
          targetSource: res.sourceTime,
          clipId: res.slot.clip.id,
          startedAt: performance.now(),
        };
      }

      const curIdx = activeDeckRef.current;
      const curVid = deckRefs.current[curIdx];
      const isSameActiveClip = res.slot.clip.id === s.activeClipId;

      if (curVid && curVid.getAttribute('data-src') === targetAsset.objectUrl) {
        // Same source file already loaded on active deck -> seek directly!
        curVid.playbackRate = res.slot.clip.speed || 1; (curVid as HTMLVideoElement & { preservesPitch?: boolean }).preservesPitch = true;
        curVid.muted = s.isMuted;
        curVid.volume = Math.max(0, Math.min(1, res.slot.clip.volume));

        // Always avoid piling seek commands while decoder is still busy during drag scrub
        if (!isFastScrub || !curVid.seeking) {
          try {
            if (isFastScrub && typeof curVid.fastSeek === 'function') {
              curVid.fastSeek(res.sourceTime);
            } else {
              curVid.currentTime = res.sourceTime;
            }
          } catch {
            // Ignore
          }
        }
        if (s.isPlaying && curVid.paused && !isFastScrub) {
          curVid.play().catch(() => {});
        }
      } else {
        // Different video file -> check if standby deck already has it warm!
        const standbyIdx: 0 | 1 = curIdx === 0 ? 1 : 0;
        const standbyVid = deckRefs.current[standbyIdx];
        if (!isFastScrub && standbyVid && standbyVid.getAttribute('data-src') === targetAsset.objectUrl) {
          curVid?.pause();
          standbyVid.muted = s.isMuted;
          standbyVid.volume = Math.max(0, Math.min(1, res.slot.clip.volume));
          standbyVid.playbackRate = res.slot.clip.speed || 1; (standbyVid as HTMLVideoElement & { preservesPitch?: boolean }).preservesPitch = true;
          try {
            standbyVid.currentTime = res.sourceTime;
          } catch {
            // Ignore
          }
          if (s.isPlaying) standbyVid.play().catch(() => {});
          setActiveDeck(standbyIdx);
          activeDeckRef.current = standbyIdx;
        } else if (!isFastScrub) {
          loadDeck(curIdx, targetAsset.objectUrl, res.sourceTime, {
            speed: res.slot.clip.speed || 1,
            muted: s.isMuted,
            volume: res.slot.clip.volume,
            autoPlay: s.isPlaying,
          });
        }
      }

      // Sync BGM immediately on exact seek
      if (!isFastScrub && bgmAudioRef.current && s.project.bgmAssetId) {
        const bgm = bgmAudioRef.current;
        const bgmAssetLocal = s.assetMap.get(s.project.bgmAssetId);
        if (bgmAssetLocal) {
          const targetBgm = (s.project.bgmStartOffset + clamped) % Math.max(1, bgmAssetLocal.duration);
          try {
            bgm.currentTime = targetBgm;
          } catch {
            // Ignore
          }
        }
      }

      if (shouldCommitReact || !isSameActiveClip) {
        setSeqTime(clamped);
      }
    },
    [paintPlayheadGpu, onPlayheadChange, loadDeck]
  );

  // Release seek lock accurately on native `seeked` event
  const handleDeckSeeked = useCallback(
    (deckIdx: 0 | 1) => {
      if (deckIdx !== activeDeckRef.current) return;
      const v = deckRefs.current[deckIdx];
      if (!v) return;
      if (seekLockRef.current.active) {
        const diff = Math.abs(v.currentTime - seekLockRef.current.targetSource);
        if (diff <= 0.6 || performance.now() - seekLockRef.current.startedAt > 500) {
          seekLockRef.current.active = false;
        }
      }
      if (stateRef.current.isPlaying && v.paused && !isScrubbingRef.current) {
        v.play().catch(() => {});
      }
      drawAmbientOnce();
    },
    [drawAmbientOnce]
  );

  // Zero-allocation 60fps playback loop with seek-lock guard + instant double-buffer cut swap!
  useEffect(() => {
    const activeVid = deckRefs.current[activeDeckRef.current];
    const standbyVid = deckRefs.current[activeDeckRef.current === 0 ? 1 : 0];
    const bgm = bgmAudioRef.current;

    if (!isPlaying || slots.length === 0) {
      activeVid?.pause();
      standbyVid?.pause();
      bgm?.pause();
      lastCutClipIdRef.current = '';
      lastCtaSfxRef.current = false;
      paintStageFxGpu(undefined, 9, 0, false, true);
      return;
    }

    if (bgm && bgmAsset) {
      bgm.muted = stateRef.current.isMuted;
      bgm.volume = Math.max(0, Math.min(1, stateRef.current.project.bgmVolume));
      const targetBgm =
        (stateRef.current.project.bgmStartOffset + stateRef.current.localSeqTime) %
        Math.max(1, bgmAsset.duration);
      if (Math.abs(bgm.currentTime - targetBgm) > 0.45) {
        try {
          bgm.currentTime = targetBgm;
        } catch {
          // Ignore
        }
      }
      bgm.play().catch(() => {});
    }

    if (activeVid && activeVid.paused) {
      // Ensure video plays from the exact clicked timestamp (never stale time!)
      const lock = seekLockRef.current;
      if (lock.active && Math.abs(activeVid.currentTime - lock.targetSource) > 0.25 && !activeVid.seeking) {
        try {
          activeVid.currentTime = lock.targetSource;
        } catch {
          // Ignore
        }
      }
      activeVid.play().catch(() => {});
    }

    let rafId = 0;

    const tick = (now: number) => {
      const s = stateRef.current;
      if (!s.isPlaying || s.slots.length === 0) return;

      // Never fight the user while dragging the playhead!
      if (isScrubbingRef.current) {
        rafId = requestAnimationFrame(tick);
        return;
      }

      const curIdx = activeDeckRef.current;
      const vid = deckRefs.current[curIdx];

      // Auto-expire stuck seek lock after 1.1s so playback can never freeze forever
      if (seekLockRef.current.active && now - seekLockRef.current.startedAt > 1100) {
        seekLockRef.current.active = false;
      }

      // CRITICAL: While decoder is actively seeking, keep playhead locked at targetSeq!
      if (!vid || vid.seeking || seekLockRef.current.active) {
        rafId = requestAnimationFrame(tick);
        return;
      }

      const cur = resolveSlotFast(s.slots, s.localSeqTime);
      if (cur && !vid.paused && vid.readyState >= 2) {
        const clip = cur.slot.clip;
        const localOffset = (vid.currentTime - clip.startTime) / (clip.speed || 1);
        const computed = Math.max(
          cur.slot.seqStart,
          Math.min(cur.slot.seqEnd, cur.slot.seqStart + localOffset)
        );
        s.localSeqTime = computed;

        // Live procedural SFX trigger when entering a clip cut (extra sting for climax cues!)
        if (lastCutClipIdRef.current !== clip.id) {
          lastCutClipIdRef.current = clip.id;
          if (!s.isMuted) {
            const isClimax = clip.category !== 'bumper' && clip.cueRole === 'climax' && cur.index > 0;
            const cutSfx = isClimax
              ? resolveClimaxSfx(s.project.sfxPack)
              : resolveSmartCueSfx(s.project.sfxPack, clip.cueRole, cur.index, clip.category === 'bumper');
            if (cutSfx) {
              playLiveSfx(cutSfx, s.project.sfxVolume ?? 0.72);
            }
          }
        }

        // Live accent SFX once when entering the pre-bumper Promo + CTA reveal card
        if (!lastCtaSfxRef.current && (s.project.ctaBannerText || s.project.promoBannerText)) {
          const ctaWinTick = resolvePreBumperCtaWindow(
            s.project.clips,
            s.totalDuration,
            s.project.ctaEndDurationSec ?? (s.project.promoBannerText ? 4.5 : 3.5)
          );
          if (computed >= ctaWinTick.start && computed < ctaWinTick.end) {
            lastCtaSfxRef.current = true;
            if (!s.isMuted) {
              const ctaSfx = resolveCtaSfx(s.project.sfxPack);
              if (ctaSfx) playLiveSfx(ctaSfx, s.project.sfxVolume ?? 0.72);
            }
          }
        }

        // Smooth live BGM auto-ducking under dialogue/body clips
        if (bgmAudioRef.current) {
          const targetVol =
            Math.max(0, Math.min(1, s.project.bgmVolume)) *
            computeBgmDuckMultiplier(s.project.bgmDucking, clip.category === 'bumper');
          if (Math.abs(bgmAudioRef.current.volume - targetVol) > 0.01) {
            bgmAudioRef.current.volume =
              bgmAudioRef.current.volume + (targetVol - bgmAudioRef.current.volume) * 0.14;
          }
        }

        // Live GPU transition, whip-zoom, glitch & impact shake
        paintStageFxGpu(
          s.project.transitionStyle,
          localOffset,
          cur.index,
          Boolean(s.project.cutShake),
          clip.category === 'bumper'
        );

        // Live smooth keyframe focus pan & Ken Burns zoom (matches export 1:1)
        const clipProgress =
          cur.slot.effectiveDuration > 0
            ? Math.max(0, Math.min(1, localOffset / cur.slot.effectiveDuration))
            : 0;
        const dynPose = resolveClipFocusAndZoomAtProgress(clip, clipProgress);
        const isFitBlurBody = clip.fitMode === 'fit-blur' && clip.category !== 'bumper';
        vid.style.objectPosition = `${(dynPose.focusX * 100).toFixed(1)}% ${(dynPose.focusY * 100).toFixed(1)}%`;
        vid.style.transformOrigin =
          isFitBlurBody && dynPose.zoom > 1.01
            ? `${(dynPose.focusX * 100).toFixed(1)}% ${(dynPose.focusY * 100).toFixed(1)}%`
            : '50% 50%';
        const sx = clip.flipX ? -dynPose.zoom : dynPose.zoom;
        vid.style.transform =
          dynPose.zoom > 1.002 || clip.flipX
            ? `translateZ(0) scale(${sx.toFixed(4)}, ${dynPose.zoom.toFixed(4)})`
            : 'translateZ(0)';

        if (clip.fitMode === 'fit-blur' && ambientCanvasRef.current && now - s.lastAmbientDraw > 1200) {
          s.lastAmbientDraw = now;
          const actx = ambientCanvasRef.current.getContext('2d');
          if (actx && vid.videoWidth > 0) {
            actx.drawImage(vid, 0, 0, ambientCanvasRef.current.width, ambientCanvasRef.current.height);
          }
        }

        // Advance to next clip cleanly using preloaded double-buffered deck!
        if (vid.currentTime >= clip.endTime - 0.05 || vid.ended) {
          const nextIdx = cur.index + 1;
          if (nextIdx < s.slots.length) {
            const nextS = s.slots[nextIdx];
            const nextA = s.assetMap.get(nextS.clip.assetId);
            const standbyIdx: 0 | 1 = curIdx === 0 ? 1 : 0;
            const standbyV = deckRefs.current[standbyIdx];

            s.localSeqTime = nextS.seqStart;
            seekLockRef.current = {
              active: true,
              targetSeq: nextS.seqStart,
              targetSource: nextS.clip.startTime,
              clipId: nextS.clip.id,
              startedAt: now,
            };

            if (nextA && standbyV && standbyV.getAttribute('data-src') === nextA.objectUrl) {
              // Instant 0ms deck flip!
              vid.pause();
              standbyV.muted = s.isMuted;
              standbyV.volume = Math.max(0, Math.min(1, nextS.clip.volume));
              standbyV.playbackRate = nextS.clip.speed || 1; (standbyV as HTMLVideoElement & { preservesPitch?: boolean }).preservesPitch = true;
              if (Math.abs(standbyV.currentTime - nextS.clip.startTime) > 0.2) {
                try {
                  standbyV.currentTime = nextS.clip.startTime;
                } catch {
                  // Ignore
                }
              }
              standbyV.play().catch(() => {});
              setActiveDeck(standbyIdx);
              activeDeckRef.current = standbyIdx;
              seekLockRef.current.active = false;
            }

            paintPlayheadGpu(s.localSeqTime, s.totalDuration, true);
            setSeqTime(s.localSeqTime);
          } else {
            // Reached end of sequence
            vid.pause();
            if (bgmAudioRef.current) {
              bgmAudioRef.current.pause();
              try {
                bgmAudioRef.current.currentTime = s.project.bgmStartOffset || 0;
              } catch {
                // Ignore
              }
            }
            s.localSeqTime = 0;
            seekLockRef.current = {
              active: false,
              targetSeq: 0,
              targetSource: s.slots[0].clip.startTime,
              clipId: s.slots[0].clip.id,
              startedAt: now,
            };
            setIsPlaying(false);
            setSeqTime(0);
            paintPlayheadGpu(0, s.totalDuration, true);
            return;
          }
        } else {
          paintPlayheadGpu(s.localSeqTime, s.totalDuration);

          const sub = getActiveSubtitleAtTime(s.project.subtitles, s.localSeqTime);
          const wIdx = sub ? getActiveWordIndex(sub, s.localSeqTime) : -1;
          const hookOn =
            s.project.showHookBanner &&
            s.project.hookText.trim().length > 0 &&
            (s.project.hookDurationSec <= 0 || s.localSeqTime <= s.project.hookDurationSec);
          const ctaWinTick = resolvePreBumperCtaWindow(
            s.project.clips,
            s.totalDuration,
            s.project.ctaEndDurationSec || (s.project.promoBannerText?.trim() ? 5 : 3.5)
          );
          const ctaOn =
            s.project.showCtaEndCard &&
            (Boolean(s.project.ctaBannerText.trim()) || Boolean(s.project.promoBannerText?.trim())) &&
            ctaWinTick.end > 0 &&
            s.localSeqTime >= ctaWinTick.start &&
            s.localSeqTime < ctaWinTick.end;
          const hookAnimStep = hookOn && s.localSeqTime < 0.34 ? Math.floor(s.localSeqTime * 25) : 99;

          const key = `${clip.id}|${sub?.id ?? ''}|${wIdx}|${hookOn ? 1 : 0}|${ctaOn ? 1 : 0}|${hookAnimStep}`;
          if (key !== s.overlayKey) {
            s.overlayKey = key;
            setSeqTime(s.localSeqTime);
          }
        }
      }

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [isPlaying, bgmAsset?.id, slots.length, paintPlayheadGpu, paintStageFxGpu]);

  // Scrubbing handlers — ZERO React re-renders while dragging!
  const handleScrubStart = useCallback(() => {
    isScrubbingRef.current = true;
    onPlaybackActivityChange?.(true);
    const v = deckRefs.current[activeDeckRef.current];
    if (v && !v.paused && stateRef.current.isPlaying) {
      v.pause();
    }
  }, [onPlaybackActivityChange]);

  const handleScrubPreview = useCallback(
    (targetSeq: number) => {
      const s = stateRef.current;
      const clamped = Math.max(0, Math.min(s.totalDuration, targetSeq));
      s.localSeqTime = clamped;
      paintPlayheadGpu(clamped, s.totalDuration, true);

      // Throttle hardware video scrub seeks to ~8/sec so decoder NEVER locks up!
      const now = performance.now();
      if (now - lastScrubSeekRef.current > 120) {
        lastScrubSeekRef.current = now;
        commitSeek(clamped, { fast: true, commitReact: false });
      }
    },
    [paintPlayheadGpu, commitSeek]
  );

  const handleScrubEnd = useCallback(
    (targetSeq: number) => {
      isScrubbingRef.current = false;
      onPlaybackActivityChange?.(stateRef.current.isPlaying);
      commitSeek(targetSeq, { fast: false, commitReact: true });
    },
    [commitSeek, onPlaybackActivityChange]
  );

  const handleSeek = useCallback(
    (next: number) => {
      commitSeek(next, { fast: false, commitReact: true });
    },
    [commitSeek]
  );

  // Jump playhead cleanly when user clicks a Cue Sheet row
  useEffect(() => {
    if (!seekCommand) return;
    commitSeek(seekCommand.seqTime, { fast: false, commitReact: true });
  }, [seekCommand?.nonce, seekCommand?.seqTime, commitSeek]);

  const handleTogglePlay = useCallback(() => {
    if (slots.length === 0) return;
    unlockSfxAudio();
    setIsPlaying((p) => !p);
  }, [slots.length]);

  const handleToggleMute = useCallback(() => setIsMuted((m) => !m), []);

  const handleSplitAtPlayhead = useCallback(() => {
    onSplitClipAtTime(stateRef.current.localSeqTime);
  }, [onSplitClipAtTime]);

  // Keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.code === 'Space' && slots.length > 0) {
        e.preventDefault();
        unlockSfxAudio();
        setIsPlaying((p) => !p);
      } else if (e.code === 'ArrowLeft' && slots.length > 0) {
        e.preventDefault();
        handleSeek(stateRef.current.localSeqTime - (e.shiftKey ? 0.1 : 1));
      } else if (e.code === 'ArrowRight' && slots.length > 0) {
        e.preventDefault();
        handleSeek(stateRef.current.localSeqTime + (e.shiftKey ? 0.1 : 1));
      } else if (e.key.toLowerCase() === 's' && slots.length > 0) {
        e.preventDefault();
        onSplitClipAtTime(stateRef.current.localSeqTime);
      } else if (e.key.toLowerCase() === 'm') {
        setIsMuted((m) => !m);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [slots.length, handleSeek, onSplitClipAtTime]);

  const isBumperClip = activeClip?.category === 'bumper' && project.suppressOverlaysOnBumper;
  // NEVER stack black cinema letterbox bars on top of landscape fit-blur framing!
  const effectiveLetterbox =
    !isBumperClip && Boolean(project.letterboxBars) && activeClip?.fitMode === 'fill';
  const activeSub =
    isBumperClip || project.suppressSubtitlesForBaked || activeClip?.hasBakedSubtitles
      ? null
      : getActiveSubtitleAtTime(project.subtitles, seqTime);
  const activeWordIdx = activeSub ? getActiveWordIndex(activeSub, seqTime) : -1;
  const showHookNow =
    !isBumperClip &&
    project.showHookBanner &&
    project.hookText.trim().length > 0 &&
    (project.hookDurationSec <= 0 || seqTime <= project.hookDurationSec);
  const showPersistentNow =
    !isBumperClip && project.showPersistentLabel && project.persistentLabel.trim().length > 0;
  const dedupedCard = dedupePromoAndCta(project.promoBannerText, project.ctaBannerText);
  const hasPromoText = Boolean(dedupedCard.promo);
  const hasCtaText = Boolean(dedupedCard.cta);
  const ctaWin = resolvePreBumperCtaWindow(
    project.clips,
    totalDuration,
    project.ctaEndDurationSec || (hasPromoText ? 4.5 : 3.5)
  );
  const showCtaNow =
    !isBumperClip &&
    project.showCtaEndCard &&
    (hasPromoText || hasCtaText) &&
    ctaWin.end > 0 &&
    seqTime >= ctaWin.start &&
    seqTime < ctaWin.end;

  const stageAspectStyle: React.CSSProperties =
    project.aspectRatio === '9:16'
      ? { aspectRatio: '9 / 16', height: '100%', maxHeight: '100%' }
      : project.aspectRatio === '4:5'
        ? { aspectRatio: '4 / 5', height: '100%', maxHeight: '100%' }
        : project.aspectRatio === '1:1'
          ? { aspectRatio: '1 / 1', height: '100%', maxHeight: '100%' }
          : { aspectRatio: '16 / 9', width: '100%', maxWidth: '720px' };

  const showMissingBanner =
    assets.length > 0 && !readiness.canAutoEdit && readiness.warningMessage;
  const heavyFileWarning = activeAsset
    ? shouldWarnHeavyFile({
        sizeBytes: activeAsset.sizeBytes,
        width: activeAsset.width,
        height: activeAsset.height,
      })
    : null;

  const hookFontMeta = getOverlayFontCanvas(project.hookFont ?? 'montserrat');
  const subFontMeta = getOverlayFontCanvas(project.subtitleFont ?? 'poppins');
  const subUpper = Boolean(project.subtitleUppercase);
  const hookUpper =
    project.hookFont === 'anton' ||
    project.hookFont === 'bebas' ||
    project.hookStyle === 'impact-bar';
  const activeFilterString = computeColorFilterString(
    project.colorGrade,
    project.brightness ?? 1,
    project.contrast ?? 1,
    project.saturation ?? 1
  );
  const filmGrainAlpha = Math.max(0, Math.min(0.35, project.filmGrain ?? 0));
  const vignetteAlpha = Math.max(0, Math.min(0.6, project.vignetteIntensity ?? 0));
  const hookAnim = computeHookEntrance(isPlaying ? seqTime : 1);
  const styleSummary = describeViralStyle(project);

  // Shared 1:1 WYSIWYG font sizes matching Canvas VideoExporter
  const wysiwygHookFontPx = computeHookFontPx(
    stageSize.width,
    stageSize.height,
    project.hookFont ?? 'montserrat',
    project.hookStyle
  );
  const wysiwygSubFontPx = computeSubtitleFontPx(
    stageSize.width,
    stageSize.height,
    project.subtitleFont ?? 'poppins',
    project.subtitleSize
  );

  return (
    <main
      data-testid="studio-middle-scroll"
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto bg-[#0B0C0E]"
    >
      {bgmAsset && (
        <audio ref={bgmAudioRef} src={bgmAsset.objectUrl} loop preload="auto" className="hidden" />
      )}

      {/* Viewport Toolbar */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[#232730] bg-[#111317] px-3 py-1.5">
        <div className="flex flex-wrap items-center gap-2">
          <div
            className="flex items-center gap-0.5 rounded-md bg-[#0B0C0E] p-0.5"
            role="group"
            aria-label="Rasio aspek"
          >
            {ASPECT_OPTIONS.map((r) => (
              <button
                key={r}
                type="button"
                onClick={() => onUpdateProject({ aspectRatio: r })}
                className={`whitespace-nowrap rounded px-2 py-1 font-mono text-[11px] font-medium transition-colors ${
                  project.aspectRatio === r
                    ? 'bg-[#252A34] text-[#F4F5F7]'
                    : 'text-[#6E7685] hover:text-[#D4D8E0]'
                }`}
              >
                {r}
              </button>
            ))}
          </div>

          {selectedClip && (
            <div
              className="flex items-center gap-0.5 rounded-md bg-[#0B0C0E] p-0.5"
              role="group"
              aria-label="Mode bingkai klip"
            >
              {FIT_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => onUpdateClip(selectedClip.id, { fitMode: opt.id })}
                  className={`inline-flex items-center gap-1 whitespace-nowrap rounded px-2 py-1 text-[11px] font-medium transition-colors ${
                    selectedClip.fitMode === opt.id
                      ? 'bg-[#252A34] text-[#F4F5F7]'
                      : 'text-[#6E7685] hover:text-[#D4D8E0]'
                  }`}
                >
                  {opt.id === 'fill' ? (
                    <Maximize2 className="h-3 w-3" aria-hidden="true" />
                  ) : (
                    <Minimize2 className="h-3 w-3" aria-hidden="true" />
                  )}
                  {opt.label}
                </button>
              ))}
            </div>
          )}

          <select
            aria-label="Gaya Viral Pro"
            data-testid="quick-viral-preset-select"
            value={project.viralStylePreset ?? 'clean-editorial'}
            onChange={(e) => onApplyViralPreset(e.target.value as ViralStylePresetId)}
            className="rounded-md border border-[#232730] bg-[#0B0C0E] px-2 py-1 text-[11px] font-medium text-[#F4F5F7] focus:border-[#FF5A1F] focus:outline-none"
          >
            {VIRAL_STYLE_PRESETS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>

          <span className="hidden text-[11px] text-[#6E7685] xl:inline">
            Mode: <span className="text-[#9CA3B0]">{activeModeLabel}</span>
          </span>
        </div>

        <div className="flex items-center gap-2">
          {activeClip?.category === 'bumper' && (
            <span className="hidden text-[11px] font-medium text-[#FBBF24] sm:inline">
              Ending bersih
            </span>
          )}
          {selectedClip && selectedClip.fitMode === 'fill' && (
            <button
              type="button"
              onClick={() => setIsReframeMode((v) => !v)}
              title="Aktifkan mode geser bingkai untuk atur fokus wajah"
              className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-md border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                isReframeMode
                  ? 'border-[#FF5A1F] bg-[#FF5A1F]/16 text-[#FFB094]'
                  : 'border-[#232730] bg-[#181B21] text-[#9CA3B0] hover:text-[#F4F5F7]'
              }`}
            >
              <Move className="h-3 w-3" aria-hidden="true" />
              Fokus
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowSafeZone((s) => !s)}
            className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-md border px-2.5 py-1 text-[11px] font-medium transition-colors ${
              showSafeZone
                ? 'border-[#FF5A1F]/70 bg-[#FF5A1F]/12 text-[#FFB094]'
                : 'border-[#232730] bg-[#181B21] text-[#9CA3B0] hover:text-[#F4F5F7]'
            }`}
          >
            {showSafeZone ? (
              <Eye className="h-3 w-3" aria-hidden="true" />
            ) : (
              <EyeOff className="h-3 w-3" aria-hidden="true" />
            )}
            Area Aman
          </button>
        </div>
      </div>

      {/* Honest 4K / Heavy File warning strip */}
      {heavyFileWarning && (
        <div
          role="status"
          className="flex shrink-0 items-center gap-2 border-b border-[#3A4150] bg-[#181B21] px-3 py-1 text-[11px] text-[#E2E8F0]"
        >
          <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[#F59E0B]" aria-hidden="true" />
          <span className="truncate">{heavyFileWarning}</span>
        </div>
      )}

      {/* Clear inline warning strip when uploaded materials don't satisfy the active brief */}
      {showMissingBanner && (
        <div
          role="alert"
          className="flex shrink-0 items-center justify-between gap-2 border-b border-[#F59E0B]/30 bg-[#1D160B] px-3 py-1.5 text-[11px] text-[#FCD34D]"
        >
          <div className="flex min-w-0 items-center gap-2">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[#F59E0B]" aria-hidden="true" />
            <span className="truncate">{readiness.warningMessage}</span>
          </div>
          {onJumpToMissing && (
            <button
              type="button"
              onClick={onJumpToMissing}
              className="shrink-0 whitespace-nowrap rounded bg-[#F59E0B]/20 px-2 py-0.5 font-semibold text-[#FDE68A] hover:bg-[#F59E0B]/30"
            >
              Lengkapi
            </button>
          )}
        </div>
      )}

      {/* AI Creative Director summary strip when 1-Click AI applied style/effects/SFX */}
      {project.aiDirectorNote && (
        <div
          data-testid="ai-director-strip"
          title={project.aiDirectorNote}
          className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-0.5 border-b border-[#FF5A1F]/25 bg-[#181310] px-3 py-1 text-[11px] text-[#FFD7C7]"
        >
          <Sparkles className="h-3.5 w-3.5 shrink-0 text-[#FF5A1F]" aria-hidden="true" />
          <span className="min-w-0 flex-1 break-words leading-snug">{project.aiDirectorNote}</span>
          <span className="hidden shrink-0 font-mono text-[10px] text-[#FFB094] sm:inline">
            {styleSummary}
          </span>
        </div>
      )}

      {/* Guard strip when AI Vision detected baked-in subtitles in source footage */}
      {(project.suppressSubtitlesForBaked || Boolean(activeClip?.hasBakedSubtitles)) &&
        project.subtitles.length > 0 && (
        <div
          data-testid="baked-subtitle-guard"
          role="status"
          className="flex shrink-0 items-center justify-between gap-2 border-b border-[#3A4150] bg-[#161922] px-3 py-1 text-[11px] text-[#E2E8F0]"
        >
          <span className="truncate">
            Subtitle bawaan terdeteksi di video — teks tambahan disembunyikan agar tidak tumpang tindih.
          </span>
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
            className="shrink-0 whitespace-nowrap rounded bg-[#2A303E] px-2 py-0.5 font-medium text-[#F4F5F7] hover:bg-[#384054]"
          >
            Tetap tampilkan
          </button>
        </div>
      )}

      {/* Pure Matte Obsidian Double-Buffered Video Stage (scrollable container!) */}
      <div className="relative flex h-[clamp(300px,58vh,540px)] shrink-0 items-center justify-center bg-[#0B0C0E] p-3 sm:p-5">
        {project.clips.length === 0 ? (
          <div
            style={stageAspectStyle}
            className="relative flex max-w-full flex-col items-center justify-center rounded-xl border border-[#232730] bg-[#111317] p-6 text-center"
          >
            <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-lg border border-[#2A2F3A] bg-[#181B21] text-[#F4F5F7]">
              <Film className="h-5 w-5" aria-hidden="true" />
            </div>
            <h1 className="text-[15px] font-semibold tracking-tight text-[#F4F5F7]">
              Siap Edit · {project.aspectRatio}
            </h1>
            <p className="mt-1.5 max-w-[230px] text-xs leading-relaxed text-[#9CA3B0]">
              1. Tempel brief · 2. Upload bahan · 3. Klik Susun Otomatis.
            </p>
            <button
              type="button"
              onClick={onTriggerUpload}
              className="mt-5 inline-flex items-center gap-2 rounded-lg bg-[#FF5A1F] px-4 py-2 text-xs font-semibold text-[#0B0C0E] transition-colors hover:bg-[#FF7340]"
            >
              <Upload className="h-3.5 w-3.5" aria-hidden="true" />
              Pilih Video & Audio
            </button>
          </div>
        ) : (
          <div
            ref={stageBoxRef}
            data-testid="native-preview-stage"
            onClick={() => {
              if (!isReframeMode) handleTogglePlay();
            }}
            style={stageAspectStyle}
            className={`relative max-w-full overflow-hidden rounded-xl border bg-black ${
              isReframeMode ? 'cursor-grab border-[#FF5A1F] active:cursor-grabbing' : 'cursor-pointer border-[#2A2F3A]'
            }`}
          >
            {activeClip?.fitMode === 'fit-blur' &&
              (isBumperClip && bumperEdgeBg ? (
                <div
                  aria-hidden="true"
                  data-testid="bumper-edge-fill"
                  className="pointer-events-none absolute inset-0"
                  style={{ backgroundColor: bumperEdgeBg }}
                />
              ) : (
                <>
                  <canvas
                    ref={ambientCanvasRef}
                    width={48}
                    height={84}
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-0 h-full w-full scale-115 opacity-90 blur-[16px]"
                    style={{ imageRendering: 'auto' }}
                  />
                  <div
                    aria-hidden="true"
                    className={`pointer-events-none absolute inset-0 ${
                      isBumperClip ? 'bg-black/6' : 'bg-black/32'
                    }`}
                  />
                  {!isBumperClip && (
                    <div
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-0"
                      style={{
                        background:
                          'linear-gradient(180deg, rgba(0,0,0,0.34) 0%, rgba(0,0,0,0) 22%, rgba(0,0,0,0) 78%, rgba(0,0,0,0.38) 100%)',
                      }}
                    />
                  )}
                </>
              ))}

            {/* GPU-accelerated cut shake / whip-zoom wrapper */}
            <div ref={stageMotionRef} className="absolute inset-0 h-full w-full will-change-transform">
              {/* Double-buffered video deck 0 & deck 1 — instant zero-flash clip switching! */}
              {([0, 1] as const).map((idx) => {
                const isActive = activeDeck === idx;
                const deckClip = isActive ? activeClip : deckClipRef.current[idx] ?? activeClip;
                const deckIsBumper = deckClip?.category === 'bumper';
                return (
                  <video
                    key={idx}
                    ref={(el) => {
                      deckRefs.current[idx] = el as VideoWithFastSeek | null;
                    }}
                    playsInline
                    preload="auto"
                    data-deck={idx}
                    data-active={isActive ? 'true' : 'false'}
                    onLoadStart={() => {
                      if (isActive) scheduleBuffering(true, 180);
                    }}
                    onWaiting={() => {
                      if (isActive) scheduleBuffering(true, 120);
                    }}
                    onStalled={() => {
                      if (isActive) scheduleBuffering(true, 180);
                    }}
                    onSeeking={() => {
                      if (isActive) scheduleBuffering(true, 180);
                    }}
                    onSeeked={() => {
                      if (isActive) scheduleBuffering(false);
                      handleDeckSeeked(idx);
                    }}
                    onCanPlay={() => {
                      if (isActive) scheduleBuffering(false);
                    }}
                    onPlaying={() => {
                      if (isActive) scheduleBuffering(false);
                    }}
                    onError={() => {
                      if (isActive) {
                        scheduleBuffering(false);
                        setMediaError(
                          'Codec video ini tidak didukung langsung browser. Gunakan MP4 (H.264) atau WebM.'
                        );
                      }
                    }}
                    onLoadedData={() => {
                      if (isActive) {
                        scheduleBuffering(false);
                        if (activeClip?.fitMode === 'fit-blur') drawAmbientOnce();
                      }
                    }}
                    className={`video-hw-layer absolute inset-0 h-full w-full ${
                      deckClip?.fitMode === 'fit-blur' ? 'object-contain' : 'object-cover'
                    } ${isActive ? 'z-10 opacity-100' : 'pointer-events-none z-0 opacity-0'}`}
                    style={{
                      objectPosition: deckClip
                        ? `${Math.round(deckClip.focusX * 100)}% ${Math.round(deckClip.focusY * 100)}%`
                        : '50% 50%',
                      filter: deckIsBumper ? 'none' : activeFilterString,
                      transformOrigin:
                        !deckIsBumper && deckClip?.fitMode === 'fit-blur' && (deckClip.zoom ?? 1) > 1.01
                          ? `${Math.round(deckClip.focusX * 100)}% ${Math.round(deckClip.focusY * 100)}%`
                          : '50% 50%',
                      transform:
                        !deckIsBumper && deckClip && (deckClip.zoom > 1 || deckClip.flipX)
                          ? `translateZ(0) scale(${deckClip.flipX ? -deckClip.zoom : deckClip.zoom}, ${deckClip.zoom})`
                          : 'translateZ(0)',
                    }}
                  />
                );
              })}
            </div>

            {/* Interactive draggable Fokus Wajah / Reframe overlay */}
            {isReframeMode && selectedClip && selectedClip.fitMode === 'fill' && (
              <div
                onClick={(e) => e.stopPropagation()}
                onPointerDown={(e) => {
                  const box = stageBoxRef.current?.getBoundingClientRect();
                  if (!box) return;
                  e.currentTarget.setPointerCapture(e.pointerId);
                  reframeDragRef.current = {
                    startX: e.clientX,
                    startY: e.clientY,
                    origFocusX: selectedClip.focusX,
                    origFocusY: selectedClip.focusY,
                    rectW: Math.max(100, box.width),
                    rectH: Math.max(100, box.height),
                    clipId: selectedClip.id,
                  };
                }}
                onPointerMove={(e) => {
                  const d = reframeDragRef.current;
                  if (!d) return;
                  const dx = (e.clientX - d.startX) / d.rectW;
                  const dy = (e.clientY - d.startY) / d.rectH;
                  onUpdateClip(d.clipId, {
                    focusX: Number(Math.max(0, Math.min(1, d.origFocusX - dx * 1.4)).toFixed(2)),
                    focusY: Number(Math.max(0, Math.min(1, d.origFocusY - dy * 1.4)).toFixed(2)),
                  });
                }}
                onPointerUp={(e) => {
                  reframeDragRef.current = null;
                  try {
                    e.currentTarget.releasePointerCapture(e.pointerId);
                  } catch {
                    // Ignore
                  }
                }}
                className="absolute inset-0 z-30 flex touch-none items-center justify-center bg-[#FF5A1F]/10"
              >
                <div className="pointer-events-none rounded-md border border-[#FF5A1F]/70 bg-black/75 px-2.5 py-1 text-[10.5px] font-medium text-[#FFD7C7]">
                  Geser untuk fokus wajah · {Math.round(selectedClip.focusX * 100)}%, {Math.round(selectedClip.focusY * 100)}%
                </div>
              </div>
            )}

            {/* Radial vignette (skipped on mandatory ending bumper) */}
            {!isBumperClip && vignetteAlpha > 0.01 && (
              <div
                aria-hidden="true"
                data-testid="preview-vignette"
                className="pointer-events-none absolute inset-0 z-[12]"
                style={{
                  background: `radial-gradient(circle at center, rgba(0,0,0,0) 38%, rgba(0,0,0,${vignetteAlpha}) 100%)`,
                }}
              />
            )}

            {/* 2.35:1 cinema letterbox bars (ONLY on full-bleed fill clips, never double-barred on fit-blur!) */}
            {effectiveLetterbox && (
              <>
                <div
                  aria-hidden="true"
                  data-testid="preview-letterbox-top"
                  className="pointer-events-none absolute inset-x-0 top-0 z-[14] h-[7.5%] bg-black"
                />
                <div
                  aria-hidden="true"
                  data-testid="preview-letterbox-bottom"
                  className="pointer-events-none absolute inset-x-0 bottom-0 z-[14] h-[7.5%] bg-black"
                />
              </>
            )}

            {/* Subtle organic film grain texture overlay */}
            {!isBumperClip && filmGrainAlpha > 0.01 && (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 z-[13] mix-blend-overlay"
                style={{
                  opacity: filmGrainAlpha,
                  backgroundImage:
                    'radial-gradient(rgba(255,255,255,0.55) 1px, transparent 0), radial-gradient(rgba(0,0,0,0.45) 1px, transparent 0)',
                  backgroundSize: '3px 3px',
                  backgroundPosition: '0 0, 1.5px 1.5px',
                }}
              />
            )}

            {/* Zero-re-render RGB chromatic split + scanline glitch overlay on cut */}
            <div
              ref={glitchLayerRef}
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 z-[26] opacity-0 mix-blend-screen"
            >
              <div className="absolute inset-x-0 top-[18%] h-[2.5%] bg-[#22D3EE]/55" />
              <div className="absolute inset-x-0 top-[21%] h-[0.7%] bg-white/65" />
              <div className="absolute inset-x-0 top-[44%] h-[1.8%] bg-[#FF3B6B]/45" />
              <div className="absolute inset-x-0 top-[63%] h-[3.0%] bg-[#EF4444]/52" />
              <div className="absolute inset-x-0 top-[79%] h-[1.2%] bg-[#22D3EE]/45" />
              <div
                className="absolute inset-0 opacity-30"
                style={{
                  backgroundImage:
                    'repeating-linear-gradient(0deg, rgba(255,255,255,0.18) 0px, rgba(255,255,255,0.18) 1px, transparent 1px, transparent 4px)',
                }}
              />
            </div>

            {/* Warm amber/orange cinematic Film Burn light-leak transition */}
            <div
              ref={filmBurnRef}
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 z-[27] opacity-0 mix-blend-screen"
              style={{
                background:
                  'radial-gradient(circle at 22% 35%, rgba(255,210,120,0.92) 0%, rgba(255,105,30,0.72) 42%, rgba(160,30,5,0.22) 78%, rgba(0,0,0,0) 100%)',
              }}
            />

            {/* Zero-re-render white & black cut flash overlays */}
            <div
              ref={flashWhiteRef}
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 z-[28] bg-white opacity-0"
            />
            <div
              ref={flashBlackRef}
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 z-[28] bg-black opacity-0"
            />

            {/* Animated retention progress bar (GPU scaleX from rAF!) */}
            {!isBumperClip && project.showProgressBar && (
              <div
                aria-hidden="true"
                data-testid="preview-progress-bar"
                className="pointer-events-none absolute inset-x-0 bottom-0 z-[25] h-[3.5px] bg-white/20"
              >
                <div
                  ref={progressBarRef}
                  className="h-full w-full origin-left"
                  style={{
                    backgroundColor: project.progressBarColor || '#FF5A1F',
                    transform: `scaleX(${totalDuration > 0 ? Math.max(0, Math.min(1, seqTime / totalDuration)) : 0})`,
                  }}
                />
              </div>
            )}

            {(isBuffering || stageLoadingText) && !mediaError && (
              <div
                data-testid="stage-buffering-indicator"
                role="status"
                aria-live="polite"
                className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center bg-black/35"
              >
                <div className="flex max-w-[85%] items-center gap-2 rounded-lg border border-white/15 bg-black/82 px-3 py-2 text-[11px] font-medium text-[#F4F5F7]">
                  <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[#FF5A1F]" aria-hidden="true" />
                  <span className="truncate">{stageLoadingText || 'Memuat frame video...'}</span>
                </div>
              </div>
            )}

            {!isPlaying && !mediaError && !isBuffering && !stageLoadingText && (
              <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center">
                <span className="flex h-12 w-12 items-center justify-center rounded-full bg-black/55 text-white/90">
                  <Play className="h-5 w-5 translate-x-[1px] fill-current" aria-hidden="true" />
                </span>
              </div>
            )}

            {mediaError && (
              <div className="absolute inset-0 z-30 flex flex-col items-center justify-center bg-black/90 p-5 text-center">
                <AlertCircle className="mb-2 h-6 w-6 text-[#EF4444]" aria-hidden="true" />
                <p className="text-xs leading-relaxed text-[#FCA5A5]">{mediaError}</p>
              </div>
            )}

            {showPersistentNow && (
              <div
                className={`pointer-events-none absolute inset-x-2 z-20 flex justify-center ${
                  effectiveLetterbox ? 'top-[9%]' : 'top-2.5'
                }`}
              >
                <span className="max-w-[92%] whitespace-normal rounded bg-black/74 px-2 py-0.5 text-center text-[10px] font-medium leading-tight tracking-tight text-white/95">
                  {project.persistentLabel}
                </span>
              </div>
            )}

            {showHookNow && (
              <div
                className={`pointer-events-none absolute inset-x-3 z-20 flex justify-center transition-transform duration-150 ${
                  effectiveLetterbox
                    ? showPersistentNow
                      ? 'top-[15.5%]'
                      : 'top-[10%]'
                    : showPersistentNow
                      ? 'top-10'
                      : 'top-4'
                }`}
                style={{
                  opacity: hookAnim.opacity,
                  transform: `translate3d(0, ${hookAnim.offsetY}px, 0) scale(${hookAnim.scale})`,
                }}
              >
                {project.hookStyle === 'impact-bar' ? (
                  <div className="max-w-[92%] text-center">
                    <p
                      className="leading-[1.08] tracking-tight text-white"
                      style={{
                        fontFamily: hookFontMeta.cssFamily,
                        fontWeight: hookFontMeta.weight,
                        letterSpacing: hookFontMeta.letterSpacing,
                        fontSize: `${wysiwygHookFontPx.toFixed(1)}px`,
                        textTransform: hookUpper ? 'uppercase' : 'none',
                        WebkitTextStroke: `${Math.max(2, wysiwygHookFontPx * 0.16).toFixed(1)}px rgba(0,0,0,0.92)`,
                        paintOrder: 'stroke fill',
                        textShadow: '0 3px 8px rgba(0,0,0,0.95)',
                        textWrap: 'balance',
                      }}
                    >
                      {project.hookText}
                    </p>
                    <span className="mx-auto mt-1 block h-[3px] w-14 rounded-full bg-[#FFD93D]" />
                  </div>
                ) : project.hookStyle === 'pill-marker' ? (
                  <div className="max-w-[90%] text-center">
                    <span
                      className="rounded bg-[#FFD93D] px-2 py-0.5 leading-[1.38] text-[#0B0C0E]"
                      style={{
                        fontFamily: hookFontMeta.cssFamily,
                        fontWeight: hookFontMeta.weight,
                        letterSpacing: hookFontMeta.letterSpacing,
                        fontSize: `${(wysiwygHookFontPx * 0.92).toFixed(1)}px`,
                        textTransform: hookUpper ? 'uppercase' : 'none',
                        boxDecorationBreak: 'clone',
                        WebkitBoxDecorationBreak: 'clone',
                      }}
                    >
                      {project.hookText}
                    </span>
                  </div>
                ) : project.hookStyle === 'cinema-stack' ? (
                  <div className="max-w-[90%] border-l-[3px] border-[#FF5A1F] bg-black/78 px-3 py-1.5 text-left">
                    <p
                      className="leading-[1.12] text-white"
                      style={{
                        fontFamily: hookFontMeta.cssFamily,
                        fontWeight: hookFontMeta.weight,
                        letterSpacing: hookFontMeta.letterSpacing,
                        fontSize: `${wysiwygHookFontPx.toFixed(1)}px`,
                        textTransform: hookUpper ? 'uppercase' : 'none',
                        textWrap: 'balance',
                      }}
                    >
                      {project.hookText}
                    </p>
                  </div>
                ) : (
                  <div
                    className={`max-w-[90%] rounded-lg px-3 py-1.5 text-center leading-snug ${
                      project.hookStyle === 'accent'
                        ? 'bg-[#FF5A1F] text-[#0B0C0E]'
                        : project.hookStyle === 'minimal'
                          ? 'text-white'
                          : 'border border-white/15 bg-black/80 text-white'
                    }`}
                    style={{
                      fontFamily: hookFontMeta.cssFamily,
                      fontWeight: hookFontMeta.weight,
                      letterSpacing: hookFontMeta.letterSpacing,
                      fontSize: `${wysiwygHookFontPx.toFixed(1)}px`,
                      textTransform: hookUpper ? 'uppercase' : 'none',
                      textWrap: 'balance',
                      ...(project.hookStyle === 'minimal'
                        ? {
                            WebkitTextStroke: `${Math.max(1.8, wysiwygHookFontPx * 0.14).toFixed(1)}px rgba(0,0,0,0.88)`,
                            paintOrder: 'stroke fill',
                            textShadow: '0 2px 8px rgba(0,0,0,0.95)',
                          }
                        : {}),
                    }}
                  >
                    {project.hookText}
                  </div>
                )}
              </div>
            )}

            {activeSub && activeSub.text.trim() && (
              <div
                className="pointer-events-none absolute inset-x-3 z-20 flex -translate-y-1/2 justify-center text-center"
                style={{
                  top: `${(
                    resolveSubtitleRenderY(project.subtitlePositionY, {
                      fitMode: activeClip?.fitMode,
                      isBumper: isBumperClip,
                      stageWidth: stageSize.width,
                      stageHeight: stageSize.height,
                      sourceWidth: activeAsset?.width,
                      sourceHeight: activeAsset?.height,
                    }) * 100
                  ).toFixed(2)}%`,
                }}
              >
                {project.captionStyle === 'box-highlight' ? (
                  <p
                    className="max-w-[92%] rounded bg-black/86 px-2.5 py-1 leading-snug text-white"
                    style={{
                      fontFamily: subFontMeta.cssFamily,
                      fontWeight: Math.min(800, subFontMeta.weight),
                      letterSpacing: subFontMeta.letterSpacing,
                      fontSize: `${(wysiwygSubFontPx * 0.84).toFixed(1)}px`,
                      textTransform: subUpper ? 'uppercase' : 'none',
                      textWrap: 'balance',
                    }}
                  >
                    {activeSub.text}
                    {project.subtitleAutoEmoji && (() => {
                      const emoji = pickViralEmojiForText(activeSub.text);
                      return emoji ? ` ${emoji}` : '';
                    })()}
                  </p>
                ) : project.captionStyle === 'clean-editorial' ? (
                  <p
                    className="max-w-[92%] leading-snug text-white"
                    style={{
                      fontFamily: subFontMeta.cssFamily,
                      fontWeight: Math.min(800, subFontMeta.weight),
                      letterSpacing: subFontMeta.letterSpacing,
                      fontSize: `${(wysiwygSubFontPx * 0.9).toFixed(1)}px`,
                      textTransform: subUpper ? 'uppercase' : 'none',
                      WebkitTextStroke: `${Math.max(1.4, wysiwygSubFontPx * 0.08).toFixed(1)}px rgba(0,0,0,0.88)`,
                      paintOrder: 'stroke fill',
                      textShadow: '0 2px 8px rgba(0,0,0,0.95)',
                      textWrap: 'balance',
                    }}
                  >
                    {activeSub.text}
                    {project.subtitleAutoEmoji && (() => {
                      const emoji = pickViralEmojiForText(activeSub.text);
                      return emoji ? ` ${emoji}` : '';
                    })()}
                  </p>
                ) : (
                  <p
                    className="max-w-[94%] leading-[1.12] text-white"
                    style={{
                      fontFamily: subFontMeta.cssFamily,
                      fontWeight: subFontMeta.weight,
                      letterSpacing: subFontMeta.letterSpacing,
                      fontSize: `${wysiwygSubFontPx.toFixed(1)}px`,
                      textTransform: subUpper ? 'uppercase' : 'none',
                      WebkitTextStroke: `${Math.max(2, wysiwygSubFontPx * 0.16).toFixed(1)}px rgba(0,0,0,0.94)`,
                      paintOrder: 'stroke fill',
                      textShadow: '0 2px 6px rgba(0,0,0,0.95)',
                      textWrap: 'balance',
                    }}
                  >
                    {activeSub.text
                      .trim()
                      .split(/\s+/)
                      .map((word, idx) => {
                        const isKw =
                          activeSub.highlightWord &&
                          word.toLowerCase().replace(/[^a-z0-9]/g, '') ===
                            activeSub.highlightWord.toLowerCase().replace(/[^a-z0-9]/g, '');
                        const colorClass =
                          project.captionStyle === 'bold-pop'
                            ? idx === activeWordIdx
                              ? 'text-[#FFD93D]'
                              : isKw
                                ? 'text-[#FF8A5C]'
                                : 'text-white'
                            : idx <= activeWordIdx
                              ? 'text-[#FF5A1F]'
                              : 'text-white/75';
                        const isActiveBold =
                          project.captionStyle === 'bold-pop' && idx === activeWordIdx;
                        return (
                          <span
                            key={idx}
                            className={`inline-block transition-transform duration-100 ${colorClass}`}
                            style={
                              isActiveBold
                                ? {
                                    transform: 'scale(1.12) translateY(-1px)',
                                    marginRight: '0.26em',
                                    textShadow: '0 2px 10px rgba(255,217,61,0.35)',
                                  }
                                : { marginRight: '0.22em' }
                            }
                          >
                            {word}
                          </span>
                        );
                      })}
                    {project.subtitleAutoEmoji && (() => {
                      const emoji = pickViralEmojiForText(activeSub.text);
                      return emoji ? (
                        <span className="ml-1 inline-block align-middle text-[0.92em]" aria-hidden="true">
                          {emoji}
                        </span>
                      ) : null;
                    })()}
                  </p>
                )}
              </div>
            )}

            {showCtaNow && (
              <div
                className={`pointer-events-none absolute inset-x-3 z-20 flex justify-center ${
                  project.aspectRatio === '9:16'
                    ? effectiveLetterbox
                      ? 'bottom-[20%]'
                      : 'bottom-[18%]'
                    : effectiveLetterbox
                      ? 'bottom-[11%]'
                      : 'bottom-[7%]'
                }`}
              >
                <div className="max-w-[92%] rounded-xl border border-[#FF5A1F]/65 bg-[#0B0C0E]/88 px-3 py-2 text-center leading-snug">
                  {hasPromoText && (
                    <p className="text-[9.5px] font-medium leading-tight text-white/92">
                      {dedupedCard.promo}
                    </p>
                  )}
                  {hasCtaText && (
                    <p
                      className={`text-[11px] font-bold leading-tight text-[#FFD93D] ${
                        hasPromoText ? 'mt-1' : ''
                      }`}
                    >
                      {dedupedCard.cta}
                    </p>
                  )}
                </div>
              </div>
            )}

            {showSafeZone && project.aspectRatio === '9:16' && (
              <div
                aria-hidden="true"
                data-testid="safe-zone-overlay"
                className="pointer-events-none absolute inset-0 z-20"
              >
                {/* Safe text boundary */}
                <div className="absolute top-[9%] right-[17%] bottom-[20%] left-[6%] rounded border border-dashed border-[#FF5A1F]/85">
                  <span className="absolute top-1 left-1 rounded bg-black/80 px-1.5 py-0.5 font-mono text-[8.5px] font-medium text-[#FFB094]">
                    Area aman teks
                  </span>
                </div>

                {/* TikTok / Reels / Shorts right action rail wireframe */}
                <div className="absolute right-2 bottom-[21%] flex flex-col items-center gap-2.5 text-white/75">
                  <div className="flex h-6 w-6 items-center justify-center rounded-full border border-white/50 bg-black/45">
                    <Heart className="h-3 w-3" />
                  </div>
                  <div className="flex h-6 w-6 items-center justify-center rounded-full border border-white/50 bg-black/45">
                    <MessageCircle className="h-3 w-3" />
                  </div>
                  <div className="flex h-6 w-6 items-center justify-center rounded-full border border-white/50 bg-black/45">
                    <Share2 className="h-3 w-3" />
                  </div>
                  <div className="flex h-6 w-6 items-center justify-center rounded-full border border-white/40 bg-black/60">
                    <Disc3 className="h-3.5 w-3.5" />
                  </div>
                </div>

                {/* Bottom caption & handle exclusion zone */}
                <div className="absolute inset-x-0 bottom-0 h-[19%] border-t border-white/25 bg-black/45 px-2.5 py-2">
                  <div className="h-1.5 w-20 rounded-full bg-white/45" />
                  <div className="mt-1.5 h-1.5 w-36 rounded-full bg-white/30" />
                  <span className="mt-1.5 block font-mono text-[8px] text-white/65">
                    Zona caption TikTok / Reels
                  </span>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Zero-Lag Scrub Timeline */}
      <TimelineDock
        project={project}
        assets={assets}
        selectedClipId={selectedClipId}
        seqTime={seqTime}
        isPlaying={isPlaying}
        isMuted={isMuted}
        maxHookPercent={maxHookPercent}
        playheadRef={playheadRef}
        timeTextRef={timeTextRef}
        onTogglePlay={handleTogglePlay}
        onToggleMute={handleToggleMute}
        onSeek={handleSeek}
        onScrubStart={handleScrubStart}
        onScrubPreview={handleScrubPreview}
        onScrubEnd={handleScrubEnd}
        onSelectClip={onSelectClip}
        onUpdateClip={onUpdateClip}
        onSplitAtPlayhead={handleSplitAtPlayhead}
        onDuplicateClip={onDuplicateClip}
        onInsertAssetAt={onInsertAssetAt}
        onAddSubtitleAtPlayhead={onAddSubtitleAtPlayhead}
        onDuplicateSubtitle={onDuplicateSubtitle}
        onRemoveSubtitle={onRemoveSubtitle}
        onMoveClip={onMoveClip}
        onRemoveClip={onRemoveClip}
        onUpdateProject={onUpdateProject}
        bgmPeaks={bgmPeaks}
        bgmBeats={bgmBeats}
        bgmBpm={bgmBpm}
        canUndo={canUndo}
        canRedo={canRedo}
        onUndo={onUndo}
        onRedo={onRedo}
        onCommitHistory={onCommitHistory}
        selectedSubtitleId={selectedSubtitleId}
        onSelectSubtitle={onSelectSubtitle}
      />
    </main>
  );
}
