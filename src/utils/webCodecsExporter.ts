import { ArrayBufferTarget, Muxer } from 'mp4-muxer';
import type { MediaAsset, SequenceProject } from '../types/clip';
import {
  buildSequenceSlots,
  getCanvasDimensions,
  getSequenceDuration,
  resolveClipFocusAndZoomAtProgress,
  resolvePreBumperCtaWindow,
} from './briefEngine';
import {
  computeBgmDuckMultiplier,
  computeColorFilterString,
  computeTransitionFrameFx,
} from './viralStyles';
import {
  resolveClimaxSfx,
  resolveCtaSfx,
  resolveCutSfx,
  triggerSfxOnContext,
} from './sfxEngine';
import { computeLoudnessMakeupGain } from './audioTools';
import {
  drawCover,
  drawOverlays,
  sampleUniformEdgeColor,
  type ExportProgress,
  type ExportResult,
} from './videoExporter';

const SAMPLE_RATE = 48000;
const CHANNELS = 2;

export async function isWebCodecsMp4Supported(width = 720, height = 1280): Promise<boolean> {
  if (
    typeof VideoEncoder === 'undefined' ||
    typeof AudioEncoder === 'undefined' ||
    typeof VideoFrame === 'undefined' ||
    typeof AudioData === 'undefined' ||
    typeof OfflineAudioContext === 'undefined'
  ) {
    return false;
  }
  try {
    const vSupport = await pickVideoEncoderConfig(width, height, 30, 4_000_000);
    if (!vSupport) return false;
    const aSupport = await AudioEncoder.isConfigSupported({
      codec: 'mp4a.40.2',
      sampleRate: SAMPLE_RATE,
      numberOfChannels: CHANNELS,
      bitrate: 128_000,
    });
    return Boolean(aSupport.supported);
  } catch {
    return false;
  }
}

async function pickVideoEncoderConfig(
  width: number,
  height: number,
  framerate: number,
  bitrate: number
): Promise<VideoEncoderConfig | null> {
  const candidates = ['avc1.64002a', 'avc1.640028', 'avc1.4d002a', 'avc1.4d0028', 'avc1.42001f'];
  for (const codec of candidates) {
    try {
      const cfg: VideoEncoderConfig = {
        codec,
        width,
        height,
        framerate,
        bitrate,
        avc: { format: 'avc' },
      };
      const res = await VideoEncoder.isConfigSupported(cfg);
      if (res.supported) return res.config ?? cfg;
    } catch {
      // Try next profile
    }
  }
  return null;
}

function waitVideoEvent(el: HTMLVideoElement, event: string, timeoutMs = 4500): Promise<void> {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      window.clearTimeout(timer);
      el.removeEventListener(event, finish);
      resolve();
    };
    const timer = window.setTimeout(finish, timeoutMs);
    el.addEventListener(event, finish, { once: true });
  });
}

async function renderMixedOfflineAudio(
  project: SequenceProject,
  assets: MediaAsset[],
  totalDuration: number,
  normalizeLoudness: boolean
): Promise<AudioBuffer> {
  const assetMap = new Map(assets.map((a) => [a.id, a]));
  const slots = buildSequenceSlots(project.clips);
  const frameCount = Math.max(1, Math.ceil(totalDuration * SAMPLE_RATE));
  const offline = new OfflineAudioContext(CHANNELS, frameCount, SAMPLE_RATE);

  const masterLimiter = offline.createDynamicsCompressor();
  masterLimiter.threshold.value = -6;
  masterLimiter.knee.value = 12;
  masterLimiter.ratio.value = 6;
  masterLimiter.attack.value = 0.005;
  masterLimiter.release.value = 0.12;
  masterLimiter.connect(offline.destination);
  const sfxBus = offline.createGain();
  sfxBus.gain.value = 1.25;
  sfxBus.connect(masterLimiter);

  const decodedCache = new Map<string, AudioBuffer | null>();
  const getDecoded = async (asset: MediaAsset): Promise<AudioBuffer | null> => {
    if (decodedCache.has(asset.id)) return decodedCache.get(asset.id) ?? null;
    try {
      const ab = await asset.file.arrayBuffer();
      const buf = await offline.decodeAudioData(ab);
      decodedCache.set(asset.id, buf);
      return buf;
    } catch {
      decodedCache.set(asset.id, null);
      return null;
    }
  };

  // Clip audio slices
  for (let i = 0; i < slots.length; i++) {
    const slot = slots[i];
    const clip = slot.clip;
    const asset = assetMap.get(clip.assetId);
    if (!asset || clip.volume <= 0.001) continue;
    const buf = await getDecoded(asset);
    if (!buf) continue;

    const srcStart = Math.max(0, Math.min(buf.duration, clip.startTime));
    const srcDur = Math.max(0, Math.min(buf.duration - srcStart, clip.endTime - clip.startTime));
    if (srcDur < 0.05) continue;

    let loudGain = 1;
    if (normalizeLoudness) {
      const chCount = Math.max(1, buf.numberOfChannels);
      const channels: Float32Array[] = [];
      for (let c = 0; c < chCount; c++) {
        channels.push(buf.getChannelData(c));
      }
      const sIdx = Math.floor(srcStart * buf.sampleRate);
      const eIdx = Math.min(channels[0].length, Math.floor((srcStart + srcDur) * buf.sampleRate));
      const win = Math.max(1, Math.floor(buf.sampleRate * 0.1));
      const rmsList: number[] = [];
      for (let p = sIdx; p < eIdx; p += win) {
        let sum = 0;
        let cnt = 0;
        const lim = Math.min(eIdx, p + win);
        for (let k = p; k < lim; k += 4) {
          let sample = 0;
          for (let c = 0; c < chCount; c++) {
            sample += channels[c][k];
          }
          sample /= chCount;
          sum += sample * sample;
          cnt++;
        }
        if (cnt > 0) rmsList.push(Math.sqrt(sum / cnt));
      }
      loudGain = computeLoudnessMakeupGain(rmsList, -14);
    }

    const srcNode = offline.createBufferSource();
    srcNode.buffer = buf;
    srcNode.playbackRate.value = clip.speed || 1;
    const gain = offline.createGain();
    const targetGain = Math.max(0, Math.min(2.4, clip.volume * loudGain));
    const fadeIn = Math.min(0.025, slot.effectiveDuration * 0.15);
    const fadeOut = Math.min(0.032, slot.effectiveDuration * 0.18);
    const segStart = Math.max(0, slot.seqStart);
    const segEnd = segStart + slot.effectiveDuration;
    if (slot.effectiveDuration > 0.12) {
      gain.gain.setValueAtTime(0.0001, segStart);
      gain.gain.linearRampToValueAtTime(targetGain, segStart + fadeIn);
      gain.gain.setValueAtTime(targetGain, Math.max(segStart + fadeIn, segEnd - fadeOut));
      gain.gain.linearRampToValueAtTime(0.0001, segEnd);
    } else {
      gain.gain.setValueAtTime(targetGain, segStart);
    }
    srcNode.connect(gain);
    gain.connect(masterLimiter);
    srcNode.start(segStart, srcStart, srcDur);

    // Cut SFX scheduled at exact cut boundary
    const isClimax = clip.category !== 'bumper' && clip.cueRole === 'climax' && i > 0;
    const cutSfx = isClimax
      ? resolveClimaxSfx(project.sfxPack)
      : resolveCutSfx(project.sfxPack, i, clip.category === 'bumper');
    if (cutSfx && (project.sfxVolume ?? 0.72) > 0.01) {
      try {
        triggerSfxOnContext(offline, sfxBus, cutSfx, project.sfxVolume ?? 0.72, slot.seqStart);
      } catch {
        // Ignore SFX scheduling error on edge timestamps
      }
    }
  }

  // Promo + CTA reveal accent SFX scheduled strictly before trailing bumper
  if ((project.ctaBannerText || project.promoBannerText) && (project.sfxVolume ?? 0.72) > 0.01) {
    const ctaSfx = resolveCtaSfx(project.sfxPack);
    if (ctaSfx) {
      const ctaWin = resolvePreBumperCtaWindow(
        project.clips,
        totalDuration,
        project.ctaEndDurationSec ?? (project.promoBannerText ? 4.5 : 3.5)
      );
      if (ctaWin.start > 0.2 && ctaWin.start < totalDuration) {
        try {
          triggerSfxOnContext(offline, sfxBus, ctaSfx, project.sfxVolume ?? 0.72, ctaWin.start);
        } catch {
          // Ignore edge timestamp issue
        }
      }
    }
  }

  // BGM bed with ducking envelope + smooth ending fade-out
  if (project.bgmAssetId && project.bgmVolume > 0.001) {
    const bgmAsset = assetMap.get(project.bgmAssetId);
    if (bgmAsset) {
      const bgmBuf = await getDecoded(bgmAsset);
      if (bgmBuf) {
        const bgmSrc = offline.createBufferSource();
        bgmSrc.buffer = bgmBuf;
        bgmSrc.loop = true;
        const bgmGain = offline.createGain();
        const baseVol = Math.max(0, Math.min(1, project.bgmVolume));
        bgmGain.gain.setValueAtTime(0.0001, 0);
        bgmGain.gain.linearRampToValueAtTime(baseVol, Math.min(0.35, totalDuration * 0.2));
        slots.forEach((slot) => {
          const mult = computeBgmDuckMultiplier(project.bgmDucking, slot.clip.category === 'bumper');
          bgmGain.gain.setTargetAtTime(baseVol * mult, Math.max(0, slot.seqStart), 0.12);
        });
        if (totalDuration > 1.2) {
          bgmGain.gain.setValueAtTime(baseVol * 0.6, Math.max(0.4, totalDuration - 0.8));
          bgmGain.gain.linearRampToValueAtTime(0.0001, totalDuration);
        }
        bgmSrc.connect(bgmGain);
        bgmGain.connect(masterLimiter);
        const startOffset = Math.min(
          Math.max(0, project.bgmStartOffset || 0),
          Math.max(0, bgmBuf.duration - 0.1)
        );
        bgmSrc.start(0, startOffset);
      }
    }
  }

  return offline.startRendering();
}

/**
 * Deterministic frame-by-frame WebCodecs H.264 + AAC MP4 exporter via mp4-muxer.
 * Yields crisp constant-framerate MP4 with faststart metadata and sample-accurate
 * normalized audio, independent of browser MediaRecorder quirks.
 */
export async function exportSequenceWebCodecsMp4({
  project,
  assets,
  resolution,
  normalizeLoudness = true,
  previewCanvas,
  shouldCancel,
  onProgress,
}: {
  project: SequenceProject;
  assets: MediaAsset[];
  resolution: 720 | 1080;
  normalizeLoudness?: boolean;
  previewCanvas?: HTMLCanvasElement | null;
  shouldCancel: () => boolean;
  onProgress: (info: ExportProgress) => void;
}): Promise<ExportResult> {
  if (project.clips.length === 0) {
    throw new Error('Timeline masih kosong.');
  }

  const dims = getCanvasDimensions(project.aspectRatio, resolution);
  const fps = 30;
  const totalDuration = getSequenceDuration(project.clips);
  const bitrate = resolution === 1080 ? 6_500_000 : 3_800_000;

  const videoConfig = await pickVideoEncoderConfig(dims.width, dims.height, fps, bitrate);
  if (!videoConfig) {
    throw new Error('WEBCODECS_UNSUPPORTED');
  }
  const aCheck = await AudioEncoder.isConfigSupported({
    codec: 'mp4a.40.2',
    sampleRate: SAMPLE_RATE,
    numberOfChannels: CHANNELS,
    bitrate: 128_000,
  });
  if (!aCheck.supported) {
    throw new Error('WEBCODECS_UNSUPPORTED');
  }

  const target = new ArrayBufferTarget();
  const muxer = new Muxer({
    target,
    video: { codec: 'avc', width: dims.width, height: dims.height },
    audio: { codec: 'aac', sampleRate: SAMPLE_RATE, numberOfChannels: CHANNELS },
    fastStart: 'in-memory',
  });

  let videoEncoderError: string | null = null;
  let audioEncoderError: string | null = null;

  const videoEncoder = new VideoEncoder({
    output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
    error: (err) => {
      videoEncoderError = err instanceof Error ? err.message : String(err);
    },
  });
  videoEncoder.configure(videoConfig);

  const audioEncoder = new AudioEncoder({
    output: (chunk, meta) => muxer.addAudioChunk(chunk, meta),
    error: (err) => {
      audioEncoderError = err instanceof Error ? err.message : String(err);
    },
  });
  audioEncoder.configure({
    codec: 'mp4a.40.2',
    sampleRate: SAMPLE_RATE,
    numberOfChannels: CHANNELS,
    bitrate: 128_000,
  });

  const safeCloseEncoders = () => {
    try {
      if (videoEncoder.state !== 'closed') videoEncoder.close();
    } catch {
      // Ignore close error
    }
    try {
      if (audioEncoder.state !== 'closed') audioEncoder.close();
    } catch {
      // Ignore close error
    }
  };

  // 1. Offline mix & normalize audio first (super fast, sample-accurate!)
  const mixedAudio = await renderMixedOfflineAudio(project, assets, totalDuration, normalizeLoudness);
  const chunkFrames = 1024;
  for (let offset = 0; offset < mixedAudio.length; offset += chunkFrames) {
    if (shouldCancel()) {
      safeCloseEncoders();
      throw new Error('EXPORT_CANCELLED');
    }
    if (audioEncoderError || audioEncoder.state !== 'configured') {
      safeCloseEncoders();
      throw new Error(audioEncoderError || 'AudioEncoder gagal dikonfigurasi.');
    }
    const len = Math.min(chunkFrames, mixedAudio.length - offset);
    const planar = new Float32Array(len * CHANNELS);
    for (let ch = 0; ch < CHANNELS; ch++) {
      const src = mixedAudio.getChannelData(Math.min(ch, mixedAudio.numberOfChannels - 1));
      planar.set(src.subarray(offset, offset + len), ch * len);
    }
    const audioData = new AudioData({
      format: 'f32-planar',
      sampleRate: SAMPLE_RATE,
      numberOfFrames: len,
      numberOfChannels: CHANNELS,
      timestamp: Math.round((offset / SAMPLE_RATE) * 1_000_000),
      data: planar,
    });
    audioEncoder.encode(audioData);
    audioData.close();
  }

  // 2. Deterministic frame-by-frame canvas render
  const canvas = previewCanvas ?? document.createElement('canvas');
  canvas.width = dims.width;
  canvas.height = dims.height;
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) throw new Error('Gagal membuat canvas export.');

  const blurCanvas = document.createElement('canvas');
  blurCanvas.width = 160;
  blurCanvas.height = Math.max(90, Math.round((160 * dims.height) / dims.width));
  const blurCtx = blurCanvas.getContext('2d');

  const prevFrameCanvas = document.createElement('canvas');
  prevFrameCanvas.width = dims.width;
  prevFrameCanvas.height = dims.height;
  const prevFrameCtx = prevFrameCanvas.getContext('2d');
  let hasPrevFrame = false;

  const vigIntensity = Math.max(0, Math.min(0.6, project.vignetteIntensity ?? 0));
  let cachedVignette: CanvasGradient | null = null;
  if (vigIntensity > 0.01) {
    const cx = dims.width / 2;
    const cy = dims.height / 2;
    const outerR = Math.hypot(cx, cy);
    cachedVignette = ctx.createRadialGradient(cx, cy, outerR * 0.36, cx, cy, outerR);
    cachedVignette.addColorStop(0, 'rgba(0,0,0,0)');
    cachedVignette.addColorStop(1, `rgba(0,0,0,${vigIntensity.toFixed(3)})`);
  }

  if (typeof document !== 'undefined' && document.fonts?.ready) {
    await Promise.race([
      document.fonts.ready.catch(() => {}),
      new Promise<void>((r) => setTimeout(r, 1200)),
    ]);
  }

  const slots = buildSequenceSlots(project.clips);
  const edgeCanvas = document.createElement('canvas');
  edgeCanvas.width = 16;
  edgeCanvas.height = 16;
  const assetMap = new Map(assets.map((a) => [a.id, a]));
  const activeFilterString = computeColorFilterString(
    project.colorGrade,
    project.brightness ?? 1,
    project.contrast ?? 1,
    project.saturation ?? 1
  );
  const filmGrainAlpha = Math.max(0, Math.min(0.35, project.filmGrain ?? 0));
  const barColor = project.progressBarColor || '#FF5A1F';
  const totalFrames = Math.max(1, Math.round(totalDuration * fps));

  const videoEl = document.createElement('video');
  videoEl.muted = true;
  videoEl.playsInline = true;
  videoEl.preload = 'auto';
  let loadedAssetId: string | null = null;

  let renderedFrames = 0;
  const exportStartMs = performance.now();
  let lastProgressMs = 0;

  try {
    for (let f = 0; f < totalFrames; f++) {
      if (shouldCancel()) break;
      const seqTime = f / fps;

      let slotIdx = slots.findIndex((s) => seqTime >= s.seqStart && seqTime < s.seqEnd);
      if (slotIdx < 0) slotIdx = slots.length - 1;
      const slot = slots[slotIdx];
      const clip = slot.clip;
      const asset = assetMap.get(clip.assetId);
      const localOffset = Math.max(0, seqTime - slot.seqStart);
      const clipProgress = slot.effectiveDuration > 0
        ? Math.max(0, Math.min(1, localOffset / slot.effectiveDuration))
        : 0;
      const isBumperClip = clip.category === 'bumper';

      if (asset) {
        if (loadedAssetId !== asset.id) {
          videoEl.src = asset.objectUrl;
          videoEl.load();
          await waitVideoEvent(videoEl, 'loadeddata', 6000);
          loadedAssetId = asset.id;
        }
        const targetSrcTime = Math.max(
          0,
          Math.min(Math.max(0, asset.duration - 0.04), clip.startTime + localOffset * (clip.speed || 1))
        );
        if (Math.abs(videoEl.currentTime - targetSrcTime) > 0.015) {
          try {
            videoEl.currentTime = targetSrcTime;
          } catch {
            // Ignore seek edge error
          }
          await waitVideoEvent(videoEl, 'seeked', 1500);
        }
      }

      const fx = computeTransitionFrameFx(
        project.transitionStyle,
        localOffset,
        slotIdx,
        Boolean(project.cutShake),
        isBumperClip
      );

      ctx.fillStyle = '#0B0C0E';
      ctx.fillRect(0, 0, dims.width, dims.height);

      if (asset && videoEl.readyState >= 2 && videoEl.videoWidth > 0) {
        const dynPose = resolveClipFocusAndZoomAtProgress(clip, clipProgress);
        const effZoom = Math.max(1, dynPose.zoom * fx.zoomBoost);
        const shakePxX = fx.shakeX * dims.width * 0.012;
        const shakePxY = fx.shakeY * dims.height * 0.012;

        ctx.save();
        if (!isBumperClip && activeFilterString !== 'none') ctx.filter = activeFilterString;
        const slidePxX = fx.slideX * dims.width;
        if (shakePxX !== 0 || shakePxY !== 0 || slidePxX !== 0) {
          ctx.translate(shakePxX + slidePxX, shakePxY);
        }
        if (!isBumperClip && clip.flipX) {
          ctx.translate(dims.width, 0);
          ctx.scale(-1, 1);
        }

        const srcAspect = videoEl.videoWidth / videoEl.videoHeight;
        const dstAspect = dims.width / dims.height;
        const useContain =
          clip.fitMode === 'fit-blur' ||
          (isBumperClip && Math.abs(srcAspect - dstAspect) > 0.06);
        if (useContain && blurCtx) {
          const uniformEdge = isBumperClip ? sampleUniformEdgeColor(videoEl, edgeCanvas) : null;
          if (uniformEdge) {
            ctx.filter = 'none';
            ctx.fillStyle = uniformEdge;
            ctx.fillRect(0, 0, dims.width, dims.height);
          } else {
            blurCtx.save();
            blurCtx.filter = 'blur(12px)';
            blurCtx.drawImage(videoEl, -12, -12, blurCanvas.width + 24, blurCanvas.height + 24);
            blurCtx.restore();
            ctx.imageSmoothingEnabled = true;
            ctx.imageSmoothingQuality = 'high';
            const overscanW = dims.width * 1.14;
            const overscanH = dims.height * 1.14;
            ctx.drawImage(
              blurCanvas,
              (dims.width - overscanW) / 2,
              (dims.height - overscanH) / 2,
              overscanW,
              overscanH
            );
            ctx.filter = 'none';
            if (!isBumperClip) {
              ctx.fillStyle = 'rgba(0,0,0,0.32)';
              ctx.fillRect(0, 0, dims.width, dims.height);
              const barGrad = ctx.createLinearGradient(0, 0, 0, dims.height);
              barGrad.addColorStop(0, 'rgba(0,0,0,0.34)');
              barGrad.addColorStop(0.22, 'rgba(0,0,0,0)');
              barGrad.addColorStop(0.78, 'rgba(0,0,0,0)');
              barGrad.addColorStop(1, 'rgba(0,0,0,0.38)');
              ctx.fillStyle = barGrad;
              ctx.fillRect(0, 0, dims.width, dims.height);
            } else {
              ctx.fillStyle = 'rgba(0,0,0,0.06)';
              ctx.fillRect(0, 0, dims.width, dims.height);
            }
          }
          if (!isBumperClip && activeFilterString !== 'none') ctx.filter = activeFilterString;
          const maxHFactor = isBumperClip ? 1 : 0.94;
          const zoomFactor = isBumperClip ? 1 : Math.min(1.6, effZoom);
          const scale =
            Math.min(dims.width / videoEl.videoWidth, (dims.height * maxHFactor) / videoEl.videoHeight) *
            zoomFactor;
          const fw = videoEl.videoWidth * scale;
          const fh = videoEl.videoHeight * scale;
          const fxPos = (dims.width - fw) / 2;
          const fyPos = (dims.height - fh) / 2;
          if (!isBumperClip && dims.height > dims.width && srcAspect > 1.15) {
            ctx.save();
            ctx.filter = 'none';
            ctx.shadowColor = 'rgba(0,0,0,0.55)';
            ctx.shadowBlur = Math.round(dims.width * 0.035);
            ctx.shadowOffsetY = Math.round(dims.height * 0.008);
            ctx.fillStyle = '#000000';
            ctx.fillRect(fxPos, fyPos, fw, fh);
            ctx.restore();
          }
          ctx.drawImage(videoEl, fxPos, fyPos, fw, fh);
          if (!isBumperClip && dims.height > dims.width && srcAspect > 1.15) {
            ctx.save();
            ctx.filter = 'none';
            ctx.strokeStyle = 'rgba(255,255,255,0.16)';
            ctx.lineWidth = Math.max(1.5, Math.round(dims.width * 0.002));
            ctx.strokeRect(fxPos, fyPos, fw, fh);
            ctx.restore();
          }
        } else {
          drawCover(
            ctx,
            videoEl,
            dims.width,
            dims.height,
            dynPose.focusX,
            dynPose.focusY,
            isBumperClip ? 1 : effZoom
          );
        }
        ctx.restore();
        ctx.filter = 'none';
      }

      if (hasPrevFrame && fx.crossfadeAlpha > 0.01) {
        ctx.save();
        ctx.globalAlpha = fx.crossfadeAlpha;
        ctx.drawImage(prevFrameCanvas, 0, 0, dims.width, dims.height);
        ctx.restore();
      }

      if (!isBumperClip && cachedVignette) {
        ctx.fillStyle = cachedVignette;
        ctx.fillRect(0, 0, dims.width, dims.height);
      }

      if (!isBumperClip && project.letterboxBars && clip.fitMode === 'fill') {
        const barH = Math.round(dims.height * 0.075);
        ctx.fillStyle = '#000000';
        ctx.fillRect(0, 0, dims.width, barH);
        ctx.fillRect(0, dims.height - barH, dims.width, barH);
      }

      // Subtle procedural film grain overlay (matches PreviewStage & videoExporter)
      if (!isBumperClip && filmGrainAlpha > 0.01) {
        ctx.save();
        ctx.globalAlpha = filmGrainAlpha * 0.45;
        ctx.fillStyle = '#FFFFFF';
        const step = Math.max(4, Math.round(dims.width / 120));
        const seed = Math.floor(seqTime * 24);
        for (let gy = 0; gy < dims.height; gy += step * 2) {
          for (let gx = (seed * 7 + gy) % step; gx < dims.width; gx += step * 3) {
            if (((gx * 13 + gy * 31 + seed * 17) & 7) === 0) {
              ctx.fillRect(gx, gy, 2, 2);
            }
          }
        }
        ctx.restore();
      }

      // Realistic RGB chromatic split + scanline glitch on cut (matches videoExporter.ts)
      if (fx.glitchStrength > 0.02) {
        ctx.save();
        ctx.globalCompositeOperation = 'screen';
        ctx.globalAlpha = Math.min(0.68, fx.glitchStrength * 0.72);
        const sliceShift = Math.round(fx.glitchStrength * dims.width * 0.022);
        const bands = [
          { y: 0.18, h: 0.026, color: '#22D3EE', dx: sliceShift },
          { y: 0.21, h: 0.008, color: '#FFFFFF', dx: -sliceShift },
          { y: 0.44, h: 0.018, color: '#FF3B6B', dx: sliceShift * 0.7 },
          { y: 0.63, h: 0.030, color: '#EF4444', dx: -sliceShift },
          { y: 0.79, h: 0.014, color: '#22D3EE', dx: sliceShift * 0.5 },
        ];
        for (const b of bands) {
          ctx.fillStyle = b.color;
          const by = Math.round(dims.height * (b.y + ((fx.glitchStrength * 0.07) % 0.05)));
          ctx.fillRect(b.dx, by, dims.width, Math.max(2, Math.round(dims.height * b.h)));
        }
        ctx.restore();
      }

      // Warm amber/orange Film Burn light-leak transition
      if (fx.filmBurnAlpha > 0.01) {
        ctx.save();
        ctx.globalCompositeOperation = 'screen';
        ctx.globalAlpha = fx.filmBurnAlpha;
        const burnGrad = ctx.createRadialGradient(
          dims.width * 0.22,
          dims.height * 0.35,
          dims.width * 0.02,
          dims.width * 0.22,
          dims.height * 0.35,
          Math.max(dims.width, dims.height) * 0.85
        );
        burnGrad.addColorStop(0, 'rgba(255,210,120,0.92)');
        burnGrad.addColorStop(0.42, 'rgba(255,105,30,0.72)');
        burnGrad.addColorStop(0.78, 'rgba(160,30,5,0.22)');
        burnGrad.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = burnGrad;
        ctx.fillRect(0, 0, dims.width, dims.height);
        ctx.restore();
      }

      const nextSeqTime = (f + 1) / fps;
      const isSlotBoundary =
        f === totalFrames - 1 ||
        slots.findIndex((s) => nextSeqTime >= s.seqStart && nextSeqTime < s.seqEnd) !== slotIdx;
      if (prevFrameCtx && (isSlotBoundary || localOffset >= Math.max(0, slot.effectiveDuration - 0.08))) {
        prevFrameCtx.drawImage(canvas, 0, 0);
        hasPrevFrame = true;
      }

      drawOverlays(ctx, dims.width, dims.height, project, clip, seqTime, totalDuration, {
        width: videoEl.videoWidth || asset?.width,
        height: videoEl.videoHeight || asset?.height,
      });

      if (!isBumperClip && project.showProgressBar) {
        const pRatio = Math.max(0, Math.min(1, seqTime / Math.max(0.1, totalDuration)));
        const barH = Math.max(4, Math.round(dims.height * 0.006));
        ctx.fillStyle = 'rgba(255,255,255,0.22)';
        ctx.fillRect(0, dims.height - barH, dims.width, barH);
        ctx.fillStyle = barColor;
        ctx.fillRect(0, dims.height - barH, dims.width * pRatio, barH);
      }

      if (fx.flashWhiteAlpha > 0.01) {
        ctx.fillStyle = `rgba(255,255,255,${fx.flashWhiteAlpha.toFixed(3)})`;
        ctx.fillRect(0, 0, dims.width, dims.height);
      }
      if (fx.flashBlackAlpha > 0.01) {
        ctx.fillStyle = `rgba(0,0,0,${fx.flashBlackAlpha.toFixed(3)})`;
        ctx.fillRect(0, 0, dims.width, dims.height);
      }

      if (videoEncoderError || videoEncoder.state !== 'configured') {
        throw new Error(videoEncoderError || 'VideoEncoder berhenti sebelum selesai.');
      }
      if (audioEncoderError) {
        throw new Error(audioEncoderError);
      }

      const timestampUs = Math.round((f / fps) * 1_000_000);
      const frame = new VideoFrame(canvas, { timestamp: timestampUs, duration: Math.round(1_000_000 / fps) });
      videoEncoder.encode(frame, { keyFrame: f % (fps * 2) === 0 });
      frame.close();
      renderedFrames++;

      // Backpressure guard so memory stays flat on long 1080p renders
      while (videoEncoder.encodeQueueSize > 8 && !shouldCancel()) {
        await new Promise((r) => setTimeout(r, 8));
      }

      const now = performance.now();
      if (now - lastProgressMs > 180 || f === totalFrames - 1) {
        lastProgressMs = now;
        const elapsedWall = Math.max(0.1, (now - exportStartMs) / 1000);
        onProgress({
          percent: Math.min(99, ((f + 1) / totalFrames) * 100),
          elapsedSec: Math.min(totalDuration, seqTime),
          totalSec: totalDuration,
          currentClipTitle: clip.title,
          clipIndex: slotIdx + 1,
          clipCount: slots.length,
          encodedBytes: target.buffer?.byteLength ?? 0,
          renderedFrames,
          fps: Math.round(renderedFrames / elapsedWall),
        });
      }
    }
  } catch (err) {
    safeCloseEncoders();
    throw err;
  } finally {
    videoEl.pause();
    videoEl.removeAttribute('src');
    videoEl.load();
  }

  if (shouldCancel()) {
    safeCloseEncoders();
    throw new Error('EXPORT_CANCELLED');
  }
  if (videoEncoderError) {
    safeCloseEncoders();
    throw new Error(videoEncoderError);
  }
  if (audioEncoderError) {
    safeCloseEncoders();
    throw new Error(audioEncoderError);
  }

  if (videoEncoder.state === 'configured') await videoEncoder.flush();
  if (audioEncoder.state === 'configured') await audioEncoder.flush();
  safeCloseEncoders();
  muxer.finalize();

  const blob = new Blob([target.buffer], { type: 'video/mp4' });
  if (blob.size < 1024) {
    throw new Error('WEBCODECS_UNSUPPORTED');
  }

  return {
    blob,
    extension: 'mp4',
    mimeType: 'video/mp4',
    durationSec: totalDuration,
    sizeBytes: blob.size,
    renderedFrames,
    width: dims.width,
    height: dims.height,
    engine: 'webcodecs',
  };
}
