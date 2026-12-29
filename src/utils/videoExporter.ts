import type { MediaAsset, SequenceProject, TimelineClip } from '../types/clip';
import {
  buildSequenceSlots,
  getActiveSubtitleAtTime,
  getActiveWordIndex,
  getCanvasDimensions,
  getSequenceDuration,
} from './briefEngine';
import { getOverlayFontCanvas, SUBTITLE_SIZE_SCALE } from './overlayStyles';
import {
  computeBgmDuckMultiplier,
  computeHookEntrance,
  computeTransitionFrameFx,
  getColorGradeMeta,
} from './viralStyles';
import { resolveCutSfx, triggerSfxOnContext } from './sfxEngine';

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

export type ExportFormatPreference = 'auto' | 'webm' | 'mp4';

export interface ExportResult {
  blob: Blob;
  extension: 'mp4' | 'webm';
  mimeType: string;
  durationSec: number;
  sizeBytes: number;
  renderedFrames: number;
  width: number;
  height: number;
  fallbackNotice?: string;
}

export function isMp4RecordingSupported(): boolean {
  if (typeof MediaRecorder === 'undefined') return false;
  return (
    MediaRecorder.isTypeSupported('video/mp4;codecs=avc1.42E01E,mp4a.40.2') ||
    MediaRecorder.isTypeSupported('video/mp4')
  );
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

  // Exact PreviewStage parity: no unrequested dark scrims, exact obsidian/orange palette

  // NEVER stack black cinema letterbox bars over landscape fit-blur framing (1:1 with PreviewStage)
  const letterboxActive =
    Boolean(project.letterboxBars) && clip.category !== 'bumper' && clip.fitMode === 'fill';

  // Persistent label pill (wraps cleanly onto up to 2 lines — never truncates mid-date!)
  const showPersistent = project.showPersistentLabel && project.persistentLabel.trim().length > 0;
  if (showPersistent) {
    const lblSize = Math.round(Math.max(12, width * 0.024));
    ctx.font = `500 ${lblSize}px "Plus Jakarta Sans", sans-serif`;
    const txt = project.persistentLabel.trim();
    const lines = wrapLines(ctx, txt, width * 0.84).slice(0, 2);
    const maxLineW = Math.max(...lines.map((l) => ctx.measureText(l).width), 40);
    const lineH = lblSize * 1.28;
    const padV = Math.round(lblSize * 0.35);
    const lw = Math.min(width * 0.92, maxLineW + lblSize * 1.4);
    const lh = lines.length * lineH + padV * 2;
    const lx = (width - lw) / 2;
    const ly = height * (letterboxActive ? 0.09 : 0.024);
    ctx.fillStyle = 'rgba(0,0,0,0.74)';
    roundRectPath(ctx, lx, ly, lw, lh, 6);
    ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.95)';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    lines.forEach((line, idx) => {
      ctx.fillText(line, width / 2, ly + padV + lineH * (idx + 0.5));
    });
  }

  // Opening Hook Banner (1:1 parity with all 6 PreviewStage viral styles + selected Google Font)
  const showHook =
    project.showHookBanner &&
    project.hookText.trim().length > 0 &&
    (project.hookDurationSec <= 0 || seqTime <= project.hookDurationSec);

  if (showHook) {
    const hookMeta = getOverlayFontCanvas(project.hookFont ?? 'montserrat');
    const hookUpper =
      project.hookFont === 'anton' ||
      project.hookFont === 'bebas' ||
      project.hookStyle === 'impact-bar';
    const displayHook = hookUpper ? project.hookText.trim().toUpperCase() : project.hookText.trim();
    const padX = Math.round(width * 0.042);
    const padY = Math.round(width * 0.022);
    const maxW = width * 0.88;
    const baseRatio =
      project.hookStyle === 'impact-bar'
        ? project.aspectRatio === '16:9'
          ? 0.036
          : 0.052
        : project.hookFont === 'bebas'
          ? project.aspectRatio === '16:9'
            ? 0.038
            : 0.056
          : project.aspectRatio === '16:9'
            ? 0.029
            : 0.042;
    const fontSize = Math.round(Math.max(16, width * baseRatio));
    ctx.font = `${hookMeta.weight} ${fontSize}px ${hookMeta.canvasFamily}`;
    const lines = wrapLines(ctx, displayHook, maxW - padX * 1.2).slice(0, 3);
    const lineH = fontSize * (project.hookStyle === 'impact-bar' ? 1.12 : 1.26);
    const maxLineW = Math.max(...lines.map((l) => ctx.measureText(l).width), 80);
    const boxY = height * (letterboxActive ? (showPersistent ? 0.15 : 0.1) : showPersistent ? 0.088 : 0.048);
    const hookAnim = computeHookEntrance(seqTime);

    ctx.save();
    ctx.globalAlpha = hookAnim.opacity;
    const pivotY = boxY + (lines.length * lineH) / 2;
    ctx.translate(width / 2, pivotY + hookAnim.offsetY * (width / 720));
    ctx.scale(hookAnim.scale, hookAnim.scale);
    ctx.translate(-width / 2, -pivotY);
    if (project.hookStyle === 'impact-bar') {
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.lineJoin = 'round';
      ctx.miterLimit = 2;
      ctx.lineWidth = Math.max(4, Math.round(fontSize * 0.22));
      ctx.strokeStyle = 'rgba(0,0,0,0.94)';
      ctx.shadowColor = 'rgba(0,0,0,0.95)';
      ctx.shadowBlur = Math.max(6, Math.round(width * 0.01));
      ctx.shadowOffsetY = 3;
      lines.forEach((line, idx) => {
        const ly = boxY + lineH * (idx + 0.5);
        ctx.strokeText(line, width / 2, ly);
        ctx.fillStyle = '#FFFFFF';
        ctx.fillText(line, width / 2, ly);
      });
      // Crisp electric yellow bar accent
      ctx.shadowBlur = 0;
      const barW = Math.min(width * 0.22, 130);
      const barH = Math.max(4, Math.round(width * 0.008));
      ctx.fillStyle = '#FFD93D';
      roundRectPath(
        ctx,
        (width - barW) / 2,
        boxY + lines.length * lineH + barH * 0.8,
        barW,
        barH,
        barH / 2
      );
      ctx.fill();
    } else if (project.hookStyle === 'pill-marker') {
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const pillPadX = Math.round(fontSize * 0.42);
      const pillH = Math.round(fontSize * 1.28);
      lines.forEach((line, idx) => {
        const lw = Math.min(maxW, ctx.measureText(line).width + pillPadX * 2);
        const ly = boxY + idx * (pillH + 4);
        ctx.fillStyle = '#FFD93D';
        roundRectPath(ctx, (width - lw) / 2, ly, lw, pillH, 6);
        ctx.fill();
        ctx.fillStyle = '#0B0C0E';
        ctx.fillText(line, width / 2, ly + pillH / 2);
      });
    } else if (project.hookStyle === 'cinema-stack') {
      const boxH = lines.length * lineH + padY * 1.2;
      const boxW = Math.min(maxW, maxLineW + padX * 1.4);
      const boxX = (width - boxW) / 2;
      const stripeW = Math.max(4, Math.round(width * 0.009));
      ctx.fillStyle = 'rgba(0,0,0,0.80)';
      ctx.fillRect(boxX, boxY, boxW, boxH);
      ctx.fillStyle = '#FF5A1F';
      ctx.fillRect(boxX, boxY, stripeW, boxH);
      ctx.fillStyle = '#FFFFFF';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      lines.forEach((line, idx) => {
        ctx.fillText(
          line,
          boxX + stripeW + padX * 0.55,
          boxY + padY * 0.6 + lineH * (idx + 0.5)
        );
      });
    } else {
      const boxH = lines.length * lineH + padY * 1.5;
      const boxW = Math.min(maxW, maxLineW + padX * 1.4);
      const boxX = (width - boxW) / 2;
      if (project.hookStyle === 'accent') {
        ctx.fillStyle = '#FF5A1F';
        roundRectPath(ctx, boxX, boxY, boxW, boxH, 12);
        ctx.fill();
        ctx.fillStyle = '#0B0C0E';
      } else if (project.hookStyle === 'minimal') {
        ctx.lineJoin = 'round';
        ctx.lineWidth = Math.max(3, Math.round(fontSize * 0.16));
        ctx.strokeStyle = 'rgba(0,0,0,0.88)';
        ctx.shadowColor = 'rgba(0,0,0,0.95)';
        ctx.shadowBlur = 10;
        ctx.shadowOffsetY = 2;
        ctx.fillStyle = '#FFFFFF';
      } else {
        ctx.fillStyle = 'rgba(0,0,0,0.80)';
        roundRectPath(ctx, boxX, boxY, boxW, boxH, 12);
        ctx.fill();
        ctx.strokeStyle = 'rgba(255,255,255,0.16)';
        ctx.lineWidth = Math.max(1, Math.round(width / 540));
        ctx.stroke();
        ctx.fillStyle = '#FFFFFF';
      }

      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      lines.forEach((line, idx) => {
        const ly = boxY + padY * 0.75 + lineH * (idx + 0.5);
        if (project.hookStyle === 'minimal') {
          ctx.strokeText(line, width / 2, ly);
        }
        ctx.fillText(line, width / 2, ly);
      });
    }
    ctx.restore();
  }

  // Dynamic subtitle positioned at exact user-controlled Y (hidden when baked-in subtitles are guarded!)
  const activeSub = project.suppressSubtitlesForBaked
    ? null
    : getActiveSubtitleAtTime(project.subtitles, seqTime);
  if (activeSub && activeSub.text.trim()) {
    const subMeta = getOverlayFontCanvas(project.subtitleFont ?? 'poppins');
    const subScale = SUBTITLE_SIZE_SCALE[project.subtitleSize ?? 'md'];
    const subTextRaw = project.subtitleUppercase
      ? activeSub.text.trim().toUpperCase()
      : activeSub.text.trim();
    const words = subTextRaw.split(/\s+/).filter(Boolean);
    const activeWordIdx = getActiveWordIndex(activeSub, seqTime);
    const baseY = height * Math.max(0.18, Math.min(0.84, project.subtitlePositionY));
    const fontMult =
      (project.subtitleFont === 'bebas' ? 0.064 : project.aspectRatio === '16:9' ? 0.036 : 0.052) *
      subScale;
    const fontSize = Math.round(Math.max(18, width * fontMult));
    ctx.font = `${subMeta.weight} ${fontSize}px ${subMeta.canvasFamily}`;
    ctx.textBaseline = 'middle';
    const maxLineW = width * 0.92;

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

      const lineH = fontSize * 1.18;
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
          ctx.lineJoin = 'round';
          ctx.miterLimit = 2;
          ctx.lineWidth = Math.max(4, Math.round(fontSize * 0.22));
          ctx.strokeStyle = 'rgba(0,0,0,0.95)';
          ctx.shadowColor = 'rgba(0,0,0,0.95)';
          ctx.shadowBlur = Math.max(5, Math.round(width * 0.01));
          ctx.shadowOffsetY = 2;
          ctx.strokeText(item.word, cx, y);
          ctx.fillStyle =
            project.captionStyle === 'bold-pop'
              ? isActive
                ? '#FFD93D'
                : isKw
                  ? '#FF8A5C'
                  : '#FFFFFF'
              : isPassed
                ? '#FF5A1F'
                : 'rgba(255,255,255,0.75)';
          ctx.fillText(item.word, cx, y);
          ctx.restore();
          cx += ctx.measureText(item.word).width + spaceW;
        });
      });
    } else if (project.captionStyle === 'box-highlight') {
      const boxFont = Math.round(fontSize * 0.84);
      ctx.font = `${Math.min(800, subMeta.weight)} ${boxFont}px ${subMeta.canvasFamily}`;
      const lines = wrapLines(ctx, subTextRaw, maxLineW - 24);
      const lineH = boxFont * 1.38;
      const startY = baseY - ((lines.length - 1) * lineH) / 2;
      lines.forEach((line, idx) => {
        const w = ctx.measureText(line).width + boxFont * 0.9;
        const h = boxFont * 1.28;
        const y = startY + idx * lineH;
        ctx.fillStyle = 'rgba(0,0,0,0.86)';
        roundRectPath(ctx, (width - w) / 2, y - h / 2, w, h, 8);
        ctx.fill();
        ctx.fillStyle = '#FFFFFF';
        ctx.textAlign = 'center';
        ctx.fillText(line, width / 2, y);
      });
    } else {
      const cleanFont = Math.round(fontSize * 0.82);
      ctx.font = `${Math.min(700, subMeta.weight)} ${cleanFont}px ${subMeta.canvasFamily}`;
      const lines = wrapLines(ctx, subTextRaw, maxLineW);
      const lineH = cleanFont * 1.32;
      const startY = baseY - ((lines.length - 1) * lineH) / 2;
      ctx.save();
      ctx.textAlign = 'center';
      ctx.fillStyle = '#FFFFFF';
      ctx.shadowColor = 'rgba(0,0,0,0.95)';
      ctx.shadowBlur = Math.max(6, Math.round(width * 0.01));
      ctx.shadowOffsetY = 2;
      lines.forEach((line, idx) => ctx.fillText(line, width / 2, startY + idx * lineH));
      ctx.restore();
    }
  }

  // Refined end CTA card (matches PreviewStage bottom-4 bg-black/82)
  if (
    project.showCtaEndCard &&
    project.ctaBannerText.trim() &&
    seqTime >= Math.max(0, totalDuration - project.ctaEndDurationSec)
  ) {
    const ctaSize = Math.round(Math.max(13, width * 0.032));
    ctx.font = `600 ${ctaSize}px "Plus Jakarta Sans", sans-serif`;
    const lines = wrapLines(ctx, project.ctaBannerText.trim(), width * 0.84);
    const lh = ctaSize * 1.32;
    const padV = Math.round(ctaSize * 0.65);
    const bh = lines.length * lh + padV * 2;
    const bw = Math.min(width * 0.9, Math.max(...lines.map((l) => ctx.measureText(l).width)) + ctaSize * 2.1);
    const bx = (width - bw) / 2;
    const by = height - bh - height * (letterboxActive ? 0.1 : 0.04);
    ctx.fillStyle = 'rgba(0,0,0,0.82)';
    roundRectPath(ctx, bx, by, bw, bh, 12);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.15)';
    ctx.lineWidth = Math.max(1, Math.round(width / 540));
    ctx.stroke();
    ctx.fillStyle = '#FFFFFF';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    lines.forEach((l, idx) => ctx.fillText(l, width / 2, by + padV + lh * (idx + 0.5)));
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
  format = 'webm',
  previewCanvas,
  shouldCancel,
  onProgress,
}: {
  project: SequenceProject;
  assets: MediaAsset[];
  resolution: 720 | 1080;
  format?: ExportFormatPreference;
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

  const dims = getCanvasDimensions(project.aspectRatio, resolution);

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

  // Ensure custom Google Fonts (Anton, Bebas Neue, Montserrat, Poppins) are loaded before drawing frame 1
  if (typeof document !== 'undefined' && document.fonts?.ready) {
    await Promise.race([
      document.fonts.ready.catch(() => {}),
      new Promise<void>((r) => setTimeout(r, 1500)),
    ]);
  }

  // Non-occluded staging element so Chromium's compositor NEVER freezes video textures during export!
  const stagingEl = document.createElement('div');
  stagingEl.setAttribute('aria-hidden', 'true');
  stagingEl.style.cssText =
    'position:fixed;right:2px;bottom:2px;width:96px;height:96px;opacity:0.03;pointer-events:none;overflow:hidden;z-index:9999;';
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
  let bgmGain: GainNode | null = null;
  const baseBgmVolume = Math.max(0, Math.min(1, project.bgmVolume));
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
      bgmGain = audioCtx.createGain();
      bgmGain.gain.value = baseBgmVolume;
      bgmSource.connect(bgmGain);
      bgmGain.connect(audioDest);
      try {
        bgmEl.currentTime = Math.min(project.bgmStartOffset, Math.max(0, bgmAsset.duration - 0.5));
      } catch {
        // Ignore
      }
    }
  }

  const gradeMeta = getColorGradeMeta(project.colorGrade);
  const sfxVol = typeof project.sfxVolume === 'number' ? project.sfxVolume : 0.65;
  const vigIntensity = Math.max(0, Math.min(0.6, project.vignetteIntensity ?? 0));
  const barColor = project.progressBarColor || '#FF5A1F';

  // Pick codec respecting user preference with honest fallback
  const mp4Candidates = [
    'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
    'video/mp4',
  ];
  const webmCandidates = [
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm',
  ];
  const mimeCandidates =
    format === 'mp4'
      ? [...mp4Candidates, ...webmCandidates]
      : format === 'auto'
        ? [...webmCandidates, ...mp4Candidates]
        : [...webmCandidates, ...mp4Candidates];

  const chosenMime = mimeCandidates.find((m) => MediaRecorder.isTypeSupported(m)) || 'video/webm';
  const ext: 'mp4' | 'webm' = chosenMime.includes('mp4') ? 'mp4' : 'webm';
  const fallbackNotice =
    format === 'mp4' && ext !== 'mp4'
      ? 'Browser ini belum mendukung rekaman MP4 langsung, otomatis diekspor ke WebM.'
      : undefined;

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
    videoBitsPerSecond: resolution === 1080 ? 6_000_000 : 3_500_000,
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

  ctx.fillStyle = '#0B0C0E';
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

      const isBumperClip = clip.category === 'bumper';
      if (bgmGain) {
        const duckMult = computeBgmDuckMultiplier(project.bgmDucking, isBumperClip);
        try {
          bgmGain.gain.setTargetAtTime(baseBgmVolume * duckMult, audioCtx.currentTime, 0.12);
        } catch {
          bgmGain.gain.value = baseBgmVolume * duckMult;
        }
      }

      const cutSfx = resolveCutSfx(project.sfxPack, i, isBumperClip);
      if (cutSfx) {
        try {
          triggerSfxOnContext(audioCtx, audioDest, cutSfx, sfxVol);
        } catch {
          // Ignore transient audio scheduling issue
        }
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
          const fx = computeTransitionFrameFx(
            project.transitionStyle,
            localOffset,
            i,
            Boolean(project.cutShake),
            isBumperClip
          );

          ctx.fillStyle = '#0B0C0E';
          ctx.fillRect(0, 0, dims.width, dims.height);

          if (videoEl.readyState >= 2 && videoEl.videoWidth > 0) {
            const effZoom = Math.max(1, clip.zoom * fx.zoomBoost);
            const shakePxX = fx.shakeX * dims.width * 0.012;
            const shakePxY = fx.shakeY * dims.height * 0.012;

            ctx.save();
            if (gradeMeta.cssFilter !== 'none') {
              ctx.filter = gradeMeta.cssFilter;
            }
            if (shakePxX !== 0 || shakePxY !== 0) {
              ctx.translate(shakePxX, shakePxY);
            }
            if (clip.fitMode === 'fit-blur' && blurCtx) {
              blurCtx.drawImage(videoEl, 0, 0, blurCanvas.width, blurCanvas.height);
              ctx.imageSmoothingEnabled = true;
              ctx.imageSmoothingQuality = 'low';
              // Draw ambient background full-bleed with slight zoom so edges never show dark seams
              const overscanW = dims.width * 1.12;
              const overscanH = dims.height * 1.12;
              ctx.drawImage(
                blurCanvas,
                (dims.width - overscanW) / 2,
                (dims.height - overscanH) / 2,
                overscanW,
                overscanH
              );
              ctx.filter = 'none';
              ctx.fillStyle = 'rgba(0,0,0,0.30)';
              ctx.fillRect(0, 0, dims.width, dims.height);
              if (gradeMeta.cssFilter !== 'none') {
                ctx.filter = gradeMeta.cssFilter;
              }
              const scale =
                Math.min(dims.width / videoEl.videoWidth, (dims.height * 0.82) / videoEl.videoHeight) *
                Math.min(1.6, effZoom);
              const fw = videoEl.videoWidth * scale;
              const fh = videoEl.videoHeight * scale;
              ctx.drawImage(videoEl, (dims.width - fw) / 2, (dims.height - fh) / 2, fw, fh);
            } else {
              drawCover(ctx, videoEl, dims.width, dims.height, clip.focusX, clip.focusY, effZoom);
            }
            ctx.restore();
            ctx.filter = 'none';
          }

          // Cinematic radial vignette (skipped on mandatory bumper ending)
          if (!isBumperClip && vigIntensity > 0.01) {
            const cx = dims.width / 2;
            const cy = dims.height / 2;
            const outerR = Math.hypot(cx, cy);
            const grad = ctx.createRadialGradient(cx, cy, outerR * 0.36, cx, cy, outerR);
            grad.addColorStop(0, 'rgba(0,0,0,0)');
            grad.addColorStop(1, `rgba(0,0,0,${vigIntensity.toFixed(3)})`);
            ctx.fillStyle = grad;
            ctx.fillRect(0, 0, dims.width, dims.height);
          }

          // Subtle 2.35:1 cinema letterbox bars (ONLY on full-bleed fill clips, never double-barred on fit-blur!)
          if (!isBumperClip && project.letterboxBars && clip.fitMode === 'fill') {
            const barH = Math.round(dims.height * 0.075);
            ctx.fillStyle = '#000000';
            ctx.fillRect(0, 0, dims.width, barH);
            ctx.fillRect(0, dims.height - barH, dims.width, barH);
          }

          // Glitch RGB horizontal slice bars on cut
          if (fx.glitchStrength > 0.02) {
            ctx.save();
            ctx.globalAlpha = Math.min(0.45, fx.glitchStrength * 0.5);
            const sliceH = Math.round(dims.height * 0.05);
            const y1 = Math.round(dims.height * (0.22 + (fx.glitchStrength * 0.19) % 0.15));
            const y2 = Math.round(dims.height * (0.62 - (fx.glitchStrength * 0.17) % 0.14));
            ctx.fillStyle = '#22D3EE';
            ctx.fillRect(0, y1, dims.width, sliceH);
            ctx.fillStyle = '#EF4444';
            ctx.fillRect(0, y2, dims.width, Math.round(sliceH * 0.7));
            ctx.restore();
          }

          drawOverlays(ctx, dims.width, dims.height, project, clip, seqTime, totalDuration);

          // Animated retention progress bar
          if (!isBumperClip && project.showProgressBar) {
            const pRatio = Math.max(0, Math.min(1, seqTime / Math.max(0.1, totalDuration)));
            const barH = Math.max(4, Math.round(dims.height * 0.006));
            ctx.fillStyle = 'rgba(255,255,255,0.22)';
            ctx.fillRect(0, dims.height - barH, dims.width, barH);
            ctx.fillStyle = barColor;
            ctx.fillRect(0, dims.height - barH, dims.width * pRatio, barH);
          }

          // Flash white / black cut transition overlays
          if (fx.flashWhiteAlpha > 0.01) {
            ctx.fillStyle = `rgba(255,255,255,${fx.flashWhiteAlpha.toFixed(3)})`;
            ctx.fillRect(0, 0, dims.width, dims.height);
          }
          if (fx.flashBlackAlpha > 0.01) {
            ctx.fillStyle = `rgba(0,0,0,${fx.flashBlackAlpha.toFixed(3)})`;
            ctx.fillRect(0, 0, dims.width, dims.height);
          }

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

          if (now - lastProgressWall > 1100 && videoEl.paused && !videoEl.ended) {
            videoEl.play().catch(() => {});
          }
          const stalledTooLong = now - lastProgressWall > 4500;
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
    width: dims.width,
    height: dims.height,
    fallbackNotice,
  };
}
