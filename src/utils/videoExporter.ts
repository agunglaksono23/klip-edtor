import type { MediaAsset, SequenceProject, TimelineClip } from '../types/clip';
import {
  buildSequenceSlots,
  getActiveSubtitleAtTime,
  getActiveWordIndex,
  getCanvasDimensions,
  getSequenceDuration,
} from './briefEngine';

export interface ExportProgress {
  percent: number;
  elapsedSec: number;
  totalSec: number;
  currentClipTitle: string;
  clipIndex: number;
  clipCount: number;
  encodedBytes: number;
  renderedFrames: number;
  fps: number;
}

export interface ExportResult {
  blob: Blob;
  extension: 'mp4' | 'webm';
  mimeType: string;
  durationSec: number;
  sizeBytes: number;
  renderedFrames: number;
}

type VideoWithRVFC = HTMLVideoElement & {
  requestVideoFrameCallback?: (cb: (now: number) => void) => number;
  cancelVideoFrameCallback?: (id: number) => void;
};

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function wrapLines(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const lines: string[] = [];
  let current = words[0];
  for (let i = 1; i < words.length; i++) {
    const candidate = `${current} ${words[i]}`;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
    } else {
      lines.push(current);
      current = words[i];
    }
  }
  lines.push(current);
  return lines;
}

function drawCover(
  ctx: CanvasRenderingContext2D,
  source: HTMLVideoElement,
  dstW: number,
  dstH: number,
  focusX: number,
  focusY: number,
  zoom: number
) {
  const srcW = source.videoWidth;
  const srcH = source.videoHeight;
  if (!srcW || !srcH) return;
  const srcRatio = srcW / srcH;
  const dstRatio = dstW / dstH;
  let drawW = srcW;
  let drawH = srcH;
  if (srcRatio > dstRatio) {
    drawW = srcH * dstRatio;
  } else {
    drawH = srcW / dstRatio;
  }
  const z = Math.max(1, zoom);
  drawW /= z;
  drawH /= z;
  const sx = Math.max(0, srcW - drawW) * Math.max(0, Math.min(1, focusX));
  const sy = Math.max(0, srcH - drawH) * Math.max(0, Math.min(1, focusY));
  ctx.drawImage(source, sx, sy, drawW, drawH, 0, 0, dstW, dstH);
}

function drawOverlays(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  project: SequenceProject,
  clip: TimelineClip,
  seqTime: number,
  totalDuration: number
) {
  // Keep mandatory bumper ending 100% clean & unobstructed
  if (clip.category === 'bumper' && project.suppressOverlaysOnBumper) {
    return;
  }

  // Subtle readability scrims
  const topScrim = ctx.createLinearGradient(0, 0, 0, height * 0.2);
  topScrim.addColorStop(0, 'rgba(0,0,0,0.52)');
  topScrim.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = topScrim;
  ctx.fillRect(0, 0, width, height * 0.2);

  const botScrim = ctx.createLinearGradient(0, height * 0.65, 0, height);
  botScrim.addColorStop(0, 'rgba(0,0,0,0)');
  botScrim.addColorStop(1, 'rgba(0,0,0,0.62)');
  ctx.fillStyle = botScrim;
  ctx.fillRect(0, height * 0.65, width, height * 0.35);

  // Subtle persistent label
  const showPersistent = project.showPersistentLabel && project.persistentLabel.trim().length > 0;
  if (showPersistent) {
    const lblSize = Math.round(Math.max(11, width * 0.023));
    ctx.font = `500 ${lblSize}px "Plus Jakarta Sans", sans-serif`;
    const txt = project.persistentLabel.trim();
    const lw = Math.min(width * 0.88, ctx.measureText(txt).width + 20);
    const lh = lblSize * 1.85;
    const lx = (width - lw) / 2;
    const ly = height * 0.036;
    ctx.fillStyle = 'rgba(0,0,0,0.58)';
    roundRectPath(ctx, lx, ly, lw, lh, 6);
    ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.94)';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(txt, width / 2, ly + lh / 2, width * 0.84);
  }

  // Opening Hook Banner (clean editorial glass / accent / minimal)
  const showHook =
    project.showHookBanner &&
    project.hookText.trim().length > 0 &&
    (project.hookDurationSec <= 0 || seqTime <= project.hookDurationSec);

  if (showHook) {
    const padX = Math.round(width * 0.038);
    const maxW = width * 0.84;
    const fontSize = Math.round(
      Math.max(14, width * (project.aspectRatio === '16:9' ? 0.03 : 0.041))
    );
    ctx.font = `600 ${fontSize}px "Plus Jakarta Sans", sans-serif`;
    const lines = wrapLines(ctx, project.hookText.trim(), maxW - padX * 1.4).slice(0, 3);
    const lineH = fontSize * 1.28;
    const boxH = lines.length * lineH + padX * 0.8;
    const maxLineW = Math.max(...lines.map((l) => ctx.measureText(l).width), 80);
    const boxW = Math.min(maxW, maxLineW + padX * 1.4);
    const boxX = (width - boxW) / 2;
    const boxY = height * (showPersistent ? 0.105 : 0.07);

    ctx.save();
    if (project.hookDurationSec > 0 && seqTime > project.hookDurationSec - 0.35) {
      ctx.globalAlpha = Math.max(0, (project.hookDurationSec - seqTime) / 0.35);
    }

    if (project.hookStyle === 'accent') {
      ctx.fillStyle = '#FF6B2C';
      roundRectPath(ctx, boxX, boxY, boxW, boxH, 10);
      ctx.fill();
      ctx.fillStyle = '#0A0B0D';
    } else if (project.hookStyle === 'minimal') {
      ctx.shadowColor = 'rgba(0,0,0,0.9)';
      ctx.shadowBlur = 12;
      ctx.fillStyle = '#FFFFFF';
    } else {
      ctx.fillStyle = 'rgba(10,11,13,0.68)';
      roundRectPath(ctx, boxX, boxY, boxW, boxH, 10);
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.16)';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = '#FFFFFF';
    }

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    lines.forEach((line, idx) => {
      ctx.fillText(line, width / 2, boxY + padX * 0.4 + lineH * (idx + 0.5));
    });
    ctx.restore();
  }

  // Dynamic subtitle positioned at user-controlled Y (never collides with baked-in subs!)
  const activeSub = getActiveSubtitleAtTime(project.subtitles, seqTime);
  if (activeSub && activeSub.text.trim()) {
    const words = activeSub.text.trim().split(/\s+/).filter(Boolean);
    const activeWordIdx = getActiveWordIndex(activeSub, seqTime);
    const baseY = height * Math.max(0.22, Math.min(0.84, project.subtitlePositionY));
    const fontSize = Math.round(
      Math.max(15, width * (project.aspectRatio === '16:9' ? 0.033 : 0.048))
    );
    ctx.font = `700 ${fontSize}px "Plus Jakarta Sans", sans-serif`;
    ctx.textBaseline = 'middle';
    const maxLineW = width * 0.84;

    if (project.captionStyle === 'bold-pop' || project.captionStyle === 'karaoke-amber') {
      const lines: Array<Array<{ word: string; idx: number }>> = [];
      let currentLine: Array<{ word: string; idx: number }> = [];
      let lineStr = '';
      words.forEach((word, idx) => {
        const nextStr = lineStr ? `${lineStr} ${word}` : word;
        if (ctx.measureText(nextStr).width > maxLineW && currentLine.length > 0) {
          lines.push(currentLine);
          currentLine = [{ word, idx }];
          lineStr = word;
        } else {
          currentLine.push({ word, idx });
          lineStr = nextStr;
        }
      });
      if (currentLine.length > 0) lines.push(currentLine);

      const lineH = fontSize * 1.3;
      const startY = baseY - ((lines.length - 1) * lineH) / 2;
      const spaceW = ctx.measureText(' ').width;

      lines.forEach((line, lIdx) => {
        const fullW = ctx.measureText(line.map((it) => it.word).join(' ')).width;
        let cx = (width - fullW) / 2;
        const y = startY + lIdx * lineH;
        line.forEach((item) => {
          const isKw =
            activeSub.highlightWord &&
            item.word.toLowerCase().replace(/[^a-z0-9]/g, '') ===
              activeSub.highlightWord.toLowerCase().replace(/[^a-z0-9]/g, '');
          const isActive = item.idx === activeWordIdx;
          const isPassed = item.idx <= activeWordIdx;

          ctx.save();
          ctx.textAlign = 'left';
          ctx.shadowColor = 'rgba(0,0,0,0.95)';
          ctx.shadowBlur = 8;
          ctx.shadowOffsetY = 2;
          ctx.fillStyle =
            project.captionStyle === 'bold-pop'
              ? isActive
                ? '#FDE047'
                : isKw
                  ? '#FF824D'
                  : '#FFFFFF'
              : isPassed
                ? '#FF6B2C'
                : 'rgba(255,255,255,0.68)';
          ctx.fillText(item.word, cx, y);
          ctx.restore();
          cx += ctx.measureText(item.word).width + spaceW;
        });
      });
    } else if (project.captionStyle === 'box-highlight') {
      const lines = wrapLines(ctx, activeSub.text.trim(), maxLineW - 24);
      const lineH = fontSize * 1.35;
      const startY = baseY - ((lines.length - 1) * lineH) / 2;
      lines.forEach((line, idx) => {
        const w = ctx.measureText(line).width + fontSize * 0.85;
        const h = fontSize * 1.24;
        const y = startY + idx * lineH;
        ctx.fillStyle = 'rgba(10,11,13,0.82)';
        roundRectPath(ctx, (width - w) / 2, y - h / 2, w, h, 8);
        ctx.fill();
        ctx.fillStyle = '#FFFFFF';
        ctx.textAlign = 'center';
        ctx.fillText(line, width / 2, y);
      });
    } else {
      const cleanFont = Math.round(fontSize * 0.82);
      ctx.font = `600 ${cleanFont}px "Plus Jakarta Sans", sans-serif`;
      const lines = wrapLines(ctx, activeSub.text.trim(), maxLineW);
      const lineH = cleanFont * 1.34;
      const startY = baseY - ((lines.length - 1) * lineH) / 2;
      ctx.textAlign = 'center';
      ctx.fillStyle = '#FFFFFF';
      ctx.shadowColor = 'rgba(0,0,0,0.92)';
      ctx.shadowBlur = 10;
      lines.forEach((line, idx) => ctx.fillText(line, width / 2, startY + idx * lineH));
      ctx.shadowBlur = 0;
    }
  }

  // Refined end CTA card (dark glass, non-jarring)
  if (
    project.showCtaEndCard &&
    project.ctaBannerText.trim() &&
    seqTime >= Math.max(0, totalDuration - project.ctaEndDurationSec)
  ) {
    const ctaSize = Math.round(Math.max(12, width * 0.031));
    ctx.font = `600 ${ctaSize}px "Plus Jakarta Sans", sans-serif`;
    const lines = wrapLines(ctx, project.ctaBannerText.trim(), width * 0.8);
    const lh = ctaSize * 1.32;
    const bh = lines.length * lh + 16;
    const bw = Math.min(width * 0.88, Math.max(...lines.map((l) => ctx.measureText(l).width)) + 32);
    const bx = (width - bw) / 2;
    const by = height * 0.84;
    ctx.fillStyle = 'rgba(10,11,13,0.8)';
    roundRectPath(ctx, bx, by, bw, bh, 10);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.16)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = '#FFFFFF';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    lines.forEach((l, idx) => ctx.fillText(l, width / 2, by + 8 + lh * (idx + 0.5)));
  }
}

async function waitEvent(
  el: HTMLMediaElement,
  eventName: string,
  timeoutMs = 5000
): Promise<void> {
  await new Promise<void>((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      el.removeEventListener(eventName, finish);
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(finish, timeoutMs);
    el.addEventListener(eventName, finish, { once: true });
  });
}

export async function exportSequenceToVideo({
  project,
  assets,
  resolution,
  previewCanvas,
  shouldCancel,
  onProgress,
}: {
  project: SequenceProject;
  assets: MediaAsset[];
  resolution: 720 | 1080;
  previewCanvas?: HTMLCanvasElement | null;
  shouldCancel: () => boolean;
  onProgress: (info: ExportProgress) => void;
}): Promise<ExportResult> {
  if (typeof MediaRecorder === 'undefined') {
    throw new Error('Browser tidak mendukung perekaman video. Gunakan Chrome atau Edge terbaru.');
  }
  if (project.clips.length === 0) {
    throw new Error('Timeline masih kosong. Masukkan minimal 1 video sebelum merender.');
  }

  const assetMap = new Map(assets.map((a) => [a.id, a]));
  const slots = buildSequenceSlots(project.clips);
  const totalDuration = getSequenceDuration(project.clips);
  if (totalDuration <= 0.2) {
    throw new Error('Durasi total sequence terlalu pendek.');
  }

  const baseH = resolution === 1080 ? 1280 : 960;
  const dims = getCanvasDimensions(project.aspectRatio, baseH);

  // Use the visible live modal preview canvas when supplied so Chromium never throttles rendering!
  const canvas = previewCanvas ?? document.createElement('canvas');
  canvas.width = dims.width;
  canvas.height = dims.height;
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) throw new Error('Gagal membuat canvas export.');

  // Tiny 48px blur buffer (ultra-fast fit-blur background)
  const blurCanvas = document.createElement('canvas');
  blurCanvas.width = 48;
  blurCanvas.height = Math.max(27, Math.round((48 * dims.height) / dims.width));
  const blurCtx = blurCanvas.getContext('2d');

  // Web Audio mixing graph
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const audioCtx = new AudioCtx();
  await Promise.race([
    audioCtx.resume().catch(() => {}),
    new Promise<void>((r) => setTimeout(r, 400)),
  ]);
  const audioDest = audioCtx.createMediaStreamDestination();

  // DOM-attached hidden staging container so Chromium's hardware decoder NEVER freezes/throttles!
  const stagingEl = document.createElement('div');
  stagingEl.setAttribute('aria-hidden', 'true');
  stagingEl.style.cssText =
    'position:fixed;left:0;top:0;width:2px;height:2px;opacity:0.001;pointer-events:none;overflow:hidden;z-index:-1;';
  document.body.appendChild(stagingEl);

  const videoEl = document.createElement('video') as VideoWithRVFC;
  videoEl.playsInline = true;
  videoEl.preload = 'auto';
  videoEl.volume = 1;
  // Note: intentionally NO crossOrigin on local blob: URLs so decoders never fail/taint
  stagingEl.appendChild(videoEl);

  const videoSourceNode = audioCtx.createMediaElementSource(videoEl);
  const videoGain = audioCtx.createGain();
  videoGain.gain.value = 1;
  videoSourceNode.connect(videoGain);
  videoGain.connect(audioDest);

  let bgmEl: HTMLAudioElement | null = null;
  if (project.bgmAssetId) {
    const bgmAsset = assetMap.get(project.bgmAssetId);
    if (bgmAsset) {
      bgmEl = document.createElement('audio');
      bgmEl.src = bgmAsset.objectUrl;
      bgmEl.loop = true;
      bgmEl.preload = 'auto';
      bgmEl.volume = 1;
      stagingEl.appendChild(bgmEl);
      const bgmSource = audioCtx.createMediaElementSource(bgmEl);
      const bgmGain = audioCtx.createGain();
      bgmGain.gain.value = Math.max(0, Math.min(1, project.bgmVolume));
      bgmSource.connect(bgmGain);
      bgmGain.connect(audioDest);
      try {
        bgmEl.currentTime = Math.min(project.bgmStartOffset, Math.max(0, bgmAsset.duration - 0.5));
      } catch {
        // Ignore
      }
    }
  }

  // Pick rock-solid browser MediaRecorder codec (WebM VP8/VP9 muxers are far more reliable than Chrome's experimental MP4 MediaRecorder)
  const mimeCandidates = [
    'video/webm;codecs=vp8,opus',
    'video/webm;codecs=vp9,opus',
    'video/webm',
    'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
    'video/mp4',
  ];
  const chosenMime = mimeCandidates.find((m) => MediaRecorder.isTypeSupported(m)) || 'video/webm';
  const ext: 'mp4' | 'webm' = chosenMime.includes('mp4') ? 'mp4' : 'webm';

  const canvasStream = canvas.captureStream(30);
  const videoTrack = canvasStream.getVideoTracks()[0] as MediaStreamTrack & {
    requestFrame?: () => void;
  };
  const outStream = new MediaStream([
    videoTrack,
    ...audioDest.stream.getAudioTracks(),
  ]);

  const recorder = new MediaRecorder(outStream, {
    mimeType: chosenMime,
    videoBitsPerSecond: resolution === 1080 ? 4_500_000 : 2_600_000,
    audioBitsPerSecond: 128_000,
  });

  const chunks: BlobPart[] = [];
  let encodedBytes = 0;
  recorder.ondataavailable = (ev) => {
    if (ev.data && ev.data.size > 0) {
      chunks.push(ev.data);
      encodedBytes += ev.data.size;
    }
  };

  const stopPromise = new Promise<Blob>((resolve) => {
    recorder.onstop = () => resolve(new Blob(chunks, { type: chosenMime }));
  });

  ctx.fillStyle = '#0A0B0D';
  ctx.fillRect(0, 0, dims.width, dims.height);

  recorder.start(250);
  if (bgmEl) {
    await bgmEl.play().catch(() => {});
  }

  let currentLoadedAssetId: string | null = null;
  let seqTimeBase = 0;
  let renderedFrames = 0;
  const exportStartMs = performance.now();
  let lastProgressMs = 0;

  try {
    for (let i = 0; i < slots.length; i++) {
      if (shouldCancel()) break;
      const slot = slots[i];
      const clip: TimelineClip = slot.clip;
      const asset = assetMap.get(clip.assetId);
      if (!asset) {
        seqTimeBase = slot.seqEnd;
        continue;
      }

      videoEl.pause();
      if (currentLoadedAssetId !== asset.id) {
        videoEl.src = asset.objectUrl;
        videoEl.load();
        await waitEvent(videoEl, 'loadeddata', 6000);
        currentLoadedAssetId = asset.id;
      }

      videoEl.playbackRate = clip.speed || 1;
      videoGain.gain.value = Math.max(0, Math.min(1.5, clip.volume));
      const seekTarget = Math.max(0, Math.min(Math.max(0, asset.duration - 0.08), clip.startTime));
      if (Math.abs(videoEl.currentTime - seekTarget) > 0.08) {
        try {
          videoEl.currentTime = seekTarget;
        } catch {
          // Ignore
        }
        await waitEvent(videoEl, 'seeked', 2000);
      }

      // Ensure decoder has at least 1 real frame ready before recording clip
      if (videoEl.readyState < 2) {
        await waitEvent(videoEl, 'canplay', 2000);
      }
      await videoEl.play().catch(() => {});

      const clipDurSec = slot.effectiveDuration;
      let lastVideoTime = videoEl.currentTime;
      let lastProgressWall = performance.now();

      await new Promise<void>((resolve) => {
        let finished = false;
        let timerId = 0;

        const done = () => {
          if (finished) return;
          finished = true;
          if (timerId) window.clearTimeout(timerId);
          resolve();
        };

        const step = () => {
          if (finished || shouldCancel()) {
            done();
            return;
          }

          const now = performance.now();
          if (Math.abs(videoEl.currentTime - lastVideoTime) > 0.005) {
            lastVideoTime = videoEl.currentTime;
            lastProgressWall = now;
          }

          const localOffset = Math.max(0, (videoEl.currentTime - clip.startTime) / (clip.speed || 1));
          const seqTime = Math.min(totalDuration, seqTimeBase + localOffset);

          ctx.fillStyle = '#0A0B0D';
          ctx.fillRect(0, 0, dims.width, dims.height);

          if (videoEl.readyState >= 2 && videoEl.videoWidth > 0) {
            if (clip.fitMode === 'fit-blur' && blurCtx) {
              blurCtx.drawImage(videoEl, 0, 0, blurCanvas.width, blurCanvas.height);
              ctx.save();
              ctx.imageSmoothingEnabled = true;
              ctx.imageSmoothingQuality = 'low';
              ctx.drawImage(blurCanvas, 0, 0, dims.width, dims.height);
              ctx.fillStyle = 'rgba(0,0,0,0.46)';
              ctx.fillRect(0, 0, dims.width, dims.height);
              ctx.restore();

              const scale =
                Math.min(dims.width / videoEl.videoWidth, (dims.height * 0.68) / videoEl.videoHeight) *
                Math.min(1.6, clip.zoom);
              const fw = videoEl.videoWidth * scale;
              const fh = videoEl.videoHeight * scale;
              ctx.drawImage(videoEl, (dims.width - fw) / 2, (dims.height - fh) / 2, fw, fh);
            } else {
              drawCover(ctx, videoEl, dims.width, dims.height, clip.focusX, clip.focusY, clip.zoom);
            }
          }

          drawOverlays(ctx, dims.width, dims.height, project, clip, seqTime, totalDuration);
          renderedFrames++;
          videoTrack.requestFrame?.();

          // Throttle UI progress updates (~5Hz) so encoding stays effortless
          if (now - lastProgressMs > 200) {
            lastProgressMs = now;
            const elapsedWall = Math.max(0.1, (now - exportStartMs) / 1000);
            onProgress({
              percent: Math.min(99, (seqTime / totalDuration) * 100),
              elapsedSec: seqTime,
              totalSec: totalDuration,
              currentClipTitle: clip.title,
              clipIndex: i + 1,
              clipCount: slots.length,
              encodedBytes,
              renderedFrames,
              fps: Math.round(renderedFrames / elapsedWall),
            });
          }

          const stalledTooLong = now - lastProgressWall > 3000;
          if (
            localOffset >= clipDurSec - 0.03 ||
            videoEl.currentTime >= clip.endTime - 0.03 ||
            videoEl.ended ||
            stalledTooLong
          ) {
            done();
            return;
          }

          // Steady ~30fps cadence (gives main thread & MediaRecorder breathing room on every device)
          timerId = window.setTimeout(step, 33);
        };

        step();
      });

      seqTimeBase = slot.seqEnd;
    }
  } finally {
    videoEl.pause();
    videoEl.removeAttribute('src');
    videoEl.load();
    if (bgmEl) {
      bgmEl.pause();
      bgmEl.removeAttribute('src');
      bgmEl.load();
    }
    stagingEl.remove();
    if (recorder.state !== 'inactive') {
      recorder.stop();
    }
  }

  const blob = await stopPromise;
  await audioCtx.close().catch(() => {});

  if (!shouldCancel() && blob.size < 1024) {
    throw new Error(
      'Hasil render kosong. Pastikan file video bisa diputar di browser ini (disarankan MP4 H.264 / WebM).'
    );
  }

  return {
    blob,
    extension: ext,
    mimeType: chosenMime,
    durationSec: totalDuration,
    sizeBytes: blob.size,
    renderedFrames,
  };
}
