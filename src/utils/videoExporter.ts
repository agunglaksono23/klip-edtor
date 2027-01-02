import type { MediaAsset, SequenceProject, TimelineClip } from '../types/clip';
import {
  buildSequenceSlots,
  getActiveSubtitleAtTime,
  getActiveWordIndex,
  getCanvasDimensions,
  getSequenceDuration,
  resolveClipFocusAndZoomAtProgress,
  resolvePreBumperCtaWindow,
} from './briefEngine';
import {
  computeHookFontPx,
  computeSubtitleFontPx,
  dedupePromoAndCta,
  getOverlayFontCanvas,
  pickViralEmojiForText,
  resolveSubtitleRenderY,
} from './overlayStyles';
import {
  computeBgmDuckMultiplier,
  computeColorFilterString,
  computeHookEntrance,
  computeTransitionFrameFx,
} from './viralStyles';
import {
  resolveClimaxSfx,
  resolveCtaSfx,
  resolveSmartCueSfx,
  triggerSfxOnContext,
} from './sfxEngine';
import { measureClipLoudnessGain } from './audioTools';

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
  engine?: 'webcodecs' | 'mediarecorder';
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

export function drawCover(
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
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, sx, sy, drawW, drawH, 0, 0, dstW, dstH);
}

let cachedGrainCanvas: HTMLCanvasElement | null = null;

/**
 * Generates a tileable soft monochrome film-grain texture (192x192) once per session
 * so exports get authentic organic grain matching PreviewStage without 2x2 white pixel confetti.
 */
export function getFilmGrainTile(): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  if (cachedGrainCanvas) return cachedGrainCanvas;
  const size = 192;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const g = c.getContext('2d');
  if (!g) return null;
  const img = g.createImageData(size, size);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    // Soft bell-like noise centered at mid-gray (128) for overlay blend
    const n = (Math.random() + Math.random() - 1) * 44;
    const v = Math.max(0, Math.min(255, Math.round(128 + n)));
    d[i] = v;
    d[i + 1] = v;
    d[i + 2] = v;
    d[i + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  cachedGrainCanvas = c;
  return c;
}

export function drawFilmGrainOverlay(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  alpha: number,
  seqTime: number
) {
  const tile = getFilmGrainTile();
  if (!tile || alpha <= 0.01) return;
  ctx.save();
  ctx.globalCompositeOperation = 'overlay';
  ctx.globalAlpha = Math.min(0.45, alpha * 0.65);
  const frameSeed = Math.floor(seqTime * 24);
  const ox = ((frameSeed * 53) % tile.width) - tile.width;
  const oy = ((frameSeed * 97) % tile.height) - tile.height;
  const pat = ctx.createPattern(tile, 'repeat');
  if (pat) {
    ctx.translate(ox, oy);
    ctx.fillStyle = pat;
    ctx.fillRect(-ox, -oy, width, height);
  }
  ctx.restore();
}

/**
 * Real horizontal slice-displacement glitch + subtle chromatic fringe sampled from
 * the current frame (replaces flat colored rectangles over the video).
 */
export function drawRealGlitchOverlay(
  ctx: CanvasRenderingContext2D,
  canvas: HTMLCanvasElement,
  scratchCanvas: HTMLCanvasElement | null,
  width: number,
  height: number,
  strength: number
) {
  if (strength <= 0.02 || !scratchCanvas) return;
  if (scratchCanvas.width !== width || scratchCanvas.height !== height) {
    scratchCanvas.width = width;
    scratchCanvas.height = height;
  }
  const sctx = scratchCanvas.getContext('2d');
  if (!sctx) return;
  sctx.clearRect(0, 0, width, height);
  sctx.drawImage(canvas, 0, 0, width, height);

  const shiftMax = Math.max(4, Math.round(strength * width * 0.028));
  const slices = [
    { y: 0.14, h: 0.05, dx: shiftMax },
    { y: 0.36, h: 0.04, dx: -Math.round(shiftMax * 0.85) },
    { y: 0.58, h: 0.06, dx: Math.round(shiftMax * 0.65) },
    { y: 0.77, h: 0.045, dx: -Math.round(shiftMax * 0.9) },
  ];
  ctx.save();
  for (const s of slices) {
    const sy = Math.round(height * s.y);
    const sh = Math.max(2, Math.round(height * s.h));
    ctx.drawImage(scratchCanvas, 0, sy, width, sh, s.dx, sy, width, sh);
  }
  ctx.globalCompositeOperation = 'screen';
  ctx.globalAlpha = Math.min(0.28, strength * 0.34);
  ctx.fillStyle = '#22D3EE';
  ctx.drawImage(scratchCanvas, -Math.round(shiftMax * 0.4), 0, width, height);
  ctx.fillStyle = 'rgba(255,45,85,0.22)';
  ctx.fillRect(Math.round(shiftMax * 0.35), Math.round(height * 0.44), width, Math.max(2, Math.round(height * 0.015)));
  ctx.restore();
}

/**
 * Samples the top & bottom edge rows of a video frame on a tiny 16x16 scratch canvas.
 * If the borders are nearly uniform (common on official solid-color film/brand bumpers),
 * returns that exact CSS rgb() color so vertical letterbox bars blend with ZERO visible seam.
 */
export function sampleUniformEdgeColor(
  source: HTMLVideoElement,
  scratchCanvas?: HTMLCanvasElement | null
): string | null {
  if (!source.videoWidth || !source.videoHeight || source.readyState < 2) return null;
  const cvs = scratchCanvas ?? (typeof document !== 'undefined' ? document.createElement('canvas') : null);
  if (!cvs) return null;
  cvs.width = 16;
  cvs.height = 16;
  const sctx = cvs.getContext('2d', { willReadFrequently: true });
  if (!sctx) return null;
  try {
    sctx.drawImage(source, 0, 0, 16, 16);
    const top = sctx.getImageData(0, 0, 16, 1).data;
    const bot = sctx.getImageData(0, 15, 16, 1).data;
    const pixels: Array<[number, number, number]> = [];
    for (let i = 0; i < top.length; i += 4) pixels.push([top[i], top[i + 1], top[i + 2]]);
    for (let i = 0; i < bot.length; i += 4) pixels.push([bot[i], bot[i + 1], bot[i + 2]]);
    if (pixels.length === 0) return null;
    const meanR = pixels.reduce((a, p) => a + p[0], 0) / pixels.length;
    const meanG = pixels.reduce((a, p) => a + p[1], 0) / pixels.length;
    const meanB = pixels.reduce((a, p) => a + p[2], 0) / pixels.length;
    const variance =
      pixels.reduce(
        (acc, p) => acc + (p[0] - meanR) ** 2 + (p[1] - meanG) ** 2 + (p[2] - meanB) ** 2,
        0
      ) / (pixels.length * 3);
    // Low border variance => solid/flat-edge bumper/endcard (green, white, black, navy, etc.)
    if (Math.sqrt(variance) <= 22) {
      return `rgb(${Math.round(meanR)}, ${Math.round(meanG)}, ${Math.round(meanB)})`;
    }
    return null;
  } catch {
    return null;
  }
}

export function drawOverlays(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  project: SequenceProject,
  clip: TimelineClip,
  seqTime: number,
  totalDuration: number,
  sourceDims?: { width?: number; height?: number }
) {
  // Keep mandatory bumper ending 100% clean & unobstructed
  if (clip.category === 'bumper' && project.suppressOverlaysOnBumper) {
    return;
  }

  // NEVER stack black cinema letterbox bars over landscape fit-blur framing (1:1 with PreviewStage)
  const letterboxActive =
    Boolean(project.letterboxBars) && clip.category !== 'bumper' && clip.fitMode === 'fill';

  // Persistent label pill (auto-shrink slightly if longer than 2 lines — never drops text!)
  const showPersistent = project.showPersistentLabel && project.persistentLabel.trim().length > 0;
  if (showPersistent) {
    let lblSize = Math.round(Math.max(12, width * 0.025));
    const txt = project.persistentLabel.trim();
    ctx.font = `500 ${lblSize}px "Plus Jakarta Sans", sans-serif`;
    let lines = wrapLines(ctx, txt, width * 0.84);
    while (lines.length > 2 && lblSize > 10) {
      lblSize -= 1;
      ctx.font = `500 ${lblSize}px "Plus Jakarta Sans", sans-serif`;
      lines = wrapLines(ctx, txt, width * 0.88);
    }
    const maxLineW = Math.max(...lines.map((l) => ctx.measureText(l).width), 40);
    const lineH = lblSize * 1.28;
    const padV = Math.round(lblSize * 0.35);
    const lw = Math.min(width * 0.92, maxLineW + lblSize * 1.4);
    const lh = lines.length * lineH + padV * 2;
    const lx = (width - lw) / 2;
    const ly = height * (letterboxActive ? 0.09 : 0.026);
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

  // Opening Hook Banner (1:1 WYSIWYG parity with PreviewStage via shared computeHookFontPx)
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
    let fontSize = Math.round(
      computeHookFontPx(width, height, project.hookFont ?? 'montserrat', project.hookStyle)
    );
    ctx.font = `${hookMeta.weight} ${fontSize}px ${hookMeta.canvasFamily}`;
    let lines = wrapLines(ctx, displayHook, maxW - padX * 1.1);
    // Shrink smoothly instead of slicing away words past line 3!
    while (lines.length > 3 && fontSize > Math.max(14, Math.round(width * 0.026))) {
      fontSize -= 2;
      ctx.font = `${hookMeta.weight} ${fontSize}px ${hookMeta.canvasFamily}`;
      lines = wrapLines(ctx, displayHook, maxW - padX * 0.8);
    }

    const lineH = fontSize * (project.hookStyle === 'impact-bar' ? 1.12 : 1.24);
    const maxLineW = Math.max(...lines.map((l) => ctx.measureText(l).width), 80);
    const boxY =
      height * (letterboxActive ? (showPersistent ? 0.155 : 0.1) : showPersistent ? 0.088 : 0.048);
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
      ctx.shadowBlur = 0;
      const barW = Math.min(width * 0.22, 140);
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
      const pillPadX = Math.round(fontSize * 0.4);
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

  // Dynamic subtitle positioned at exact user-controlled Y (1:1 WYSIWYG with PreviewStage!)
  const activeSub =
    project.suppressSubtitlesForBaked || clip.hasBakedSubtitles
      ? null
      : getActiveSubtitleAtTime(project.subtitles, seqTime);
  if (activeSub && activeSub.text.trim()) {
    const subMeta = getOverlayFontCanvas(project.subtitleFont ?? 'poppins');
    const autoEmoji = project.subtitleAutoEmoji ? pickViralEmojiForText(activeSub.text) : null;
    const subTextCore = project.subtitleUppercase
      ? activeSub.text.trim().toUpperCase()
      : activeSub.text.trim();
    const words = subTextCore.split(/\s+/).filter(Boolean);
    const emojiSuffix = autoEmoji ? ` ${autoEmoji}` : '';
    const subTextRaw = autoEmoji ? `${subTextCore}${emojiSuffix}` : subTextCore;
    const activeWordIdx = getActiveWordIndex(activeSub, seqTime);
    const baseY =
      height *
      resolveSubtitleRenderY(project.subtitlePositionY, {
        fitMode: clip.fitMode,
        isBumper: clip.category === 'bumper',
        stageWidth: width,
        stageHeight: height,
        sourceWidth: sourceDims?.width,
        sourceHeight: sourceDims?.height,
      });
    const fontSize = Math.round(
      computeSubtitleFontPx(width, height, project.subtitleFont ?? 'poppins', project.subtitleSize)
    );
    ctx.font = `${subMeta.weight} ${fontSize}px ${subMeta.canvasFamily}`;
    ctx.textBaseline = 'middle';
    const maxLineW = width * 0.92;

    if (project.captionStyle === 'bold-pop' || project.captionStyle === 'karaoke-amber') {
      // Generous inter-word gap so thick outer strokes + 1.12x active word scale NEVER collide!
      const spaceW = ctx.measureText(' ').width;
      const baseWordGap = Math.max(spaceW * 1.45, fontSize * 0.28);
      const activeExtraPad = project.captionStyle === 'bold-pop' ? fontSize * 0.08 : 0;
      const strokeWidth = Math.max(3.5, Math.round(fontSize * 0.16));

      const autoEmojiGap = autoEmoji ? baseWordGap * 0.75 : 0;
      const autoEmojiW = autoEmoji ? ctx.measureText(autoEmoji).width : 0;
      const safeRightPad = Math.max(12, Math.round(width * 0.04));

      const wordWidths = words.map((w) => ctx.measureText(w).width);
      const lines: Array<Array<{ word: string; idx: number; w: number }>> = [];
      let currentLine: Array<{ word: string; idx: number; w: number }> = [];
      let currentW = 0;
      const reservePad = activeExtraPad * 2;
      const wrapBudget = Math.max(width * 0.5, maxLineW - reservePad);

      words.forEach((word, idx) => {
        const w = wordWidths[idx];
        const isLastWord = idx === words.length - 1;
        const extraEmoji = isLastWord && autoEmoji ? autoEmojiGap + autoEmojiW : 0;
        const needed = currentLine.length === 0 ? w + extraEmoji : baseWordGap + w + extraEmoji;
        if (currentW + needed > wrapBudget && currentLine.length > 0) {
          lines.push(currentLine);
          currentLine = [{ word, idx, w }];
          currentW = w;
        } else {
          currentLine.push({ word, idx, w });
          currentW += currentLine.length === 1 ? w : baseWordGap + w;
        }
      });
      if (currentLine.length > 0) lines.push(currentLine);

      const lineH = fontSize * 1.24;
      const startY = baseY - ((lines.length - 1) * lineH) / 2;

      lines.forEach((line, lIdx) => {
        const isLastLine = lIdx === lines.length - 1;
        const lineContentW =
          line.reduce((sum, item, pos) => {
            const isActive = item.idx === activeWordIdx;
            const extra = isActive ? activeExtraPad * 2 : 0;
            return sum + item.w + extra + (pos > 0 ? baseWordGap : 0);
          }, 0) + (autoEmoji && isLastLine ? autoEmojiGap + autoEmojiW : 0);
        let cx = Math.max(safeRightPad, (width - lineContentW) / 2);
        const y = startY + lIdx * lineH;
        line.forEach((item, pos) => {
          if (pos > 0) cx += baseWordGap;
          const isKw =
            activeSub.highlightWord &&
            item.word.toLowerCase().replace(/[^a-z0-9]/g, '') ===
              activeSub.highlightWord.toLowerCase().replace(/[^a-z0-9]/g, '');
          const isActive = item.idx === activeWordIdx;
          const isPassed = item.idx <= activeWordIdx;
          const sidePad = isActive ? activeExtraPad : 0;
          const drawX = cx + sidePad;

          ctx.save();
          ctx.textAlign = 'left';
          if (isActive && project.captionStyle === 'bold-pop') {
            const pivotX = drawX + item.w / 2;
            const popScale = 1.1;
            ctx.translate(pivotX, y - fontSize * 0.035);
            ctx.scale(popScale, popScale);
            ctx.translate(-pivotX, -y);
          }
          ctx.lineJoin = 'round';
          ctx.miterLimit = 2;
          ctx.lineWidth = strokeWidth;
          ctx.strokeStyle = 'rgba(0,0,0,0.95)';
          // Draw soft drop shadow ONLY on the outer stroke pass (matches CSS paint-order: stroke fill)
          ctx.shadowColor = isActive && project.captionStyle === 'bold-pop'
            ? 'rgba(255,217,61,0.34)'
            : 'rgba(0,0,0,0.88)';
          ctx.shadowBlur = Math.max(4, Math.round(width * (isActive ? 0.012 : 0.008)));
          ctx.shadowOffsetY = Math.max(2, Math.round(width * 0.003));
          ctx.strokeText(item.word, drawX, y);
          ctx.shadowColor = 'transparent';
          ctx.shadowBlur = 0;
          ctx.shadowOffsetY = 0;
          ctx.fillStyle =
            project.captionStyle === 'bold-pop'
              ? isActive
                ? '#FFD93D'
                : isKw
                  ? '#FF8A5C'
                  : '#FFFFFF'
              : isPassed
                ? '#FF5A1F'
                : 'rgba(255,255,255,0.78)';
          ctx.fillText(item.word, drawX, y);
          ctx.restore();
          cx += item.w + sidePad * 2;
        });
        // Render trailing autoEmoji cleanly WITHOUT black text stroke, clamped inside safe right margin
        if (autoEmoji && isLastLine) {
          const emojiX = Math.min(width - safeRightPad - autoEmojiW, cx + autoEmojiGap);
          ctx.save();
          ctx.textAlign = 'left';
          ctx.shadowColor = 'rgba(0,0,0,0.65)';
          ctx.shadowBlur = Math.max(3, Math.round(width * 0.006));
          ctx.fillText(autoEmoji, emojiX, y);
          ctx.restore();
        }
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
      const cleanFont = Math.round(fontSize * 0.9);
      ctx.font = `${Math.min(800, subMeta.weight)} ${cleanFont}px ${subMeta.canvasFamily}`;
      const lines = wrapLines(ctx, subTextRaw, maxLineW);
      const lineH = cleanFont * 1.3;
      const startY = baseY - ((lines.length - 1) * lineH) / 2;
      ctx.save();
      ctx.textAlign = 'center';
      ctx.lineJoin = 'round';
      ctx.miterLimit = 2;
      ctx.lineWidth = Math.max(2.5, Math.round(fontSize * 0.12));
      ctx.strokeStyle = 'rgba(0,0,0,0.88)';
      ctx.fillStyle = '#FFFFFF';
      ctx.shadowColor = 'rgba(0,0,0,0.95)';
      ctx.shadowBlur = Math.max(6, Math.round(width * 0.01));
      ctx.shadowOffsetY = 2;
      lines.forEach((line, idx) => {
        const ly = startY + idx * lineH;
        ctx.shadowColor = 'rgba(0,0,0,0.9)';
        ctx.shadowBlur = Math.max(5, Math.round(width * 0.009));
        ctx.shadowOffsetY = 2;
        ctx.strokeText(line, width / 2, ly);
        ctx.shadowColor = 'transparent';
        ctx.shadowBlur = 0;
        ctx.shadowOffsetY = 0;
        ctx.fillText(line, width / 2, ly);
      });
      ctx.restore();
    }
  }

  // Pre-bumper Promo Message + CTA End Card (anchored strictly inside final body clip BEFORE any trailing Official Bumper!)
  const dedupedCard = dedupePromoAndCta(project.promoBannerText, project.ctaBannerText);
  const hasPromo = Boolean(dedupedCard.promo);
  const hasCta = Boolean(dedupedCard.cta);
  const ctaWin = resolvePreBumperCtaWindow(
    project.clips,
    totalDuration,
    project.ctaEndDurationSec || (hasPromo ? 4.5 : 3.5)
  );
  if (
    project.showCtaEndCard &&
    (hasPromo || hasCta) &&
    ctaWin.end > 0 &&
    seqTime >= ctaWin.start &&
    seqTime < ctaWin.end
  ) {
    const ctaSize = Math.round(Math.max(14, width * 0.032));
    const promoSize = Math.round(Math.max(11, width * 0.024));
    ctx.font = `700 ${ctaSize}px "Plus Jakarta Sans", sans-serif`;
    const ctaLines = hasCta ? wrapLines(ctx, dedupedCard.cta, width * 0.82) : [];
    ctx.font = `500 ${promoSize}px "Plus Jakarta Sans", sans-serif`;
    const promoLines = hasPromo ? wrapLines(ctx, dedupedCard.promo, width * 0.82) : [];

    const promoLh = promoSize * 1.3;
    const ctaLh = ctaSize * 1.28;
    const gap = promoLines.length > 0 && ctaLines.length > 0 ? Math.round(ctaSize * 0.45) : 0;
    const padV = Math.round(ctaSize * 0.65);
    const padH = Math.round(ctaSize * 1.0);

    ctx.font = `500 ${promoSize}px "Plus Jakarta Sans", sans-serif`;
    const maxPromoW = promoLines.length ? Math.max(...promoLines.map((l) => ctx.measureText(l).width)) : 0;
    ctx.font = `700 ${ctaSize}px "Plus Jakarta Sans", sans-serif`;
    const maxCtaW = ctaLines.length ? Math.max(...ctaLines.map((l) => ctx.measureText(l).width)) : 0;

    const bh = promoLines.length * promoLh + gap + ctaLines.length * ctaLh + padV * 2;
    const bw = Math.min(width * 0.92, Math.max(maxPromoW, maxCtaW) + padH * 2);
    const bx = (width - bw) / 2;
    const isVertical = height > width * 1.05;
    const bottomSafeFrac = isVertical ? (letterboxActive ? 0.20 : 0.18) : (letterboxActive ? 0.11 : 0.07);
    const by = height - bh - height * bottomSafeFrac;

    ctx.fillStyle = 'rgba(11,12,14,0.88)';
    roundRectPath(ctx, bx, by, bw, bh, 14);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,90,31,0.65)';
    ctx.lineWidth = Math.max(1.5, Math.round(width / 420));
    ctx.stroke();

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    let curY = by + padV;
    if (promoLines.length > 0) {
      ctx.font = `500 ${promoSize}px "Plus Jakarta Sans", sans-serif`;
      ctx.fillStyle = 'rgba(255,255,255,0.92)';
      promoLines.forEach((l, idx) => ctx.fillText(l, width / 2, curY + promoLh * (idx + 0.5)));
      curY += promoLines.length * promoLh + gap;
    }
    if (ctaLines.length > 0) {
      ctx.font = `700 ${ctaSize}px "Plus Jakarta Sans", sans-serif`;
      ctx.fillStyle = '#FFD93D';
      ctaLines.forEach((l, idx) => ctx.fillText(l, width / 2, curY + ctaLh * (idx + 0.5)));
    }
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
  fps = 30,
  format = 'auto',
  normalizeLoudness = true,
  previewCanvas,
  shouldCancel,
  onProgress,
}: {
  project: SequenceProject;
  assets: MediaAsset[];
  resolution: 720 | 1080;
  fps?: 30 | 60;
  format?: ExportFormatPreference;
  normalizeLoudness?: boolean;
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

  // Use visible live preview canvas when supplied so Chromium never throttles rendering
  const canvas = previewCanvas ?? document.createElement('canvas');
  canvas.width = dims.width;
  canvas.height = dims.height;
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) throw new Error('Gagal membuat canvas export.');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  const glitchScratch = document.createElement('canvas');

  // Soft 160px ambient blur buffer (smooth cinematic fit-blur, zero pixel blocks!)
  const blurCanvas = document.createElement('canvas');
  blurCanvas.width = 160;
  blurCanvas.height = Math.max(90, Math.round((160 * dims.height) / dims.width));
  const blurCtx = blurCanvas.getContext('2d');
  const edgeCanvas = document.createElement('canvas');
  edgeCanvas.width = 16;
  edgeCanvas.height = 16;

  // Snapshot buffer of the last frame of previous clip for genuine optical crossfade dissolve
  const prevFrameCanvas = document.createElement('canvas');
  prevFrameCanvas.width = dims.width;
  prevFrameCanvas.height = dims.height;
  const prevFrameCtx = prevFrameCanvas.getContext('2d');
  let hasPrevFrame = false;

  // Cache radial vignette gradient (avoids GC churn every frame)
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

  // Web Audio mixing graph with master DynamicsCompressorNode limiter (zero clipping!)
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const audioCtx = new AudioCtx();
  await Promise.race([
    audioCtx.resume().catch(() => {}),
    new Promise<void>((r) => setTimeout(r, 400)),
  ]);
  const audioDest = audioCtx.createMediaStreamDestination();
  const masterLimiter = audioCtx.createDynamicsCompressor();
  masterLimiter.threshold.value = -2.0;
  masterLimiter.knee.value = 0;
  masterLimiter.ratio.value = 20;
  masterLimiter.attack.value = 0.002;
  masterLimiter.release.value = 0.08;
  masterLimiter.connect(audioDest);
  // Vocal polish chain (high-pass rumble cut + subtle presence lift for Indonesian speech)
  const vocalHp = audioCtx.createBiquadFilter();
  vocalHp.type = 'highpass';
  vocalHp.frequency.value = 95;
  vocalHp.Q.value = 0.7;
  const vocalPresence = audioCtx.createBiquadFilter();
  vocalPresence.type = 'peaking';
  vocalPresence.frequency.value = 2800;
  vocalPresence.Q.value = 0.9;
  vocalPresence.gain.value = 2.4;
  vocalHp.connect(vocalPresence);
  vocalPresence.connect(masterLimiter);
  const sfxBus = audioCtx.createGain();
  sfxBus.gain.value = 1.05;
  sfxBus.connect(masterLimiter);

  // Ensure custom Google Fonts are loaded before drawing frame 1
  if (typeof document !== 'undefined' && document.fonts?.ready) {
    await Promise.race([
      document.fonts.ready.catch(() => {}),
      new Promise<void>((r) => setTimeout(r, 1500)),
    ]);
  }

  // Non-occluded staging element so Chromium's compositor keeps video textures alive
  const stagingEl = document.createElement('div');
  stagingEl.setAttribute('aria-hidden', 'true');
  stagingEl.style.cssText =
    'position:fixed;right:2px;bottom:2px;width:96px;height:96px;opacity:0.03;pointer-events:none;overflow:hidden;z-index:9999;';
  document.body.appendChild(stagingEl);

  // Double-buffered video elements for instant preloaded cuts
  const decks: Array<{
    el: VideoWithRVFC;
    gain: GainNode;
    flatGain: GainNode;
    assetId: string | null;
  }> = [0, 1].map(() => {
    const el = document.createElement('video') as VideoWithRVFC;
    el.playsInline = true;
    el.preload = 'auto';
    el.volume = 1;
    stagingEl.appendChild(el);
    const srcNode = audioCtx.createMediaElementSource(el);
    const gain = audioCtx.createGain();
    gain.gain.value = 0;
    const flatGain = audioCtx.createGain();
    flatGain.gain.value = 0;
    srcNode.connect(gain);
    srcNode.connect(flatGain);
    gain.connect(vocalHp);
    flatGain.connect(masterLimiter);
    return { el, gain, flatGain, assetId: null };
  });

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
      bgmGain.connect(masterLimiter);
      try {
        bgmEl.currentTime = Math.min(project.bgmStartOffset, Math.max(0, bgmAsset.duration - 0.5));
      } catch {
        // Ignore
      }
    }
  }

  const activeFilterString = computeColorFilterString(
    project.colorGrade,
    project.brightness ?? 1,
    project.contrast ?? 1,
    project.saturation ?? 1
  );
  const filmGrainAlpha = Math.max(0, Math.min(0.35, project.filmGrain ?? 0));
  const sfxVol = typeof project.sfxVolume === 'number' ? project.sfxVolume : 0.72;
  const barColor = project.progressBarColor || '#FF5A1F';
  const exportCtaWin =
    project.ctaBannerText || project.promoBannerText
      ? resolvePreBumperCtaWindow(
          project.clips,
          totalDuration,
          project.ctaEndDurationSec ?? (project.promoBannerText ? 4.5 : 3.5)
        )
      : null;
  let ctaSfxTriggered = false;

  // Prefer H.264 High/Main Profile over legacy Baseline (avc1.42E01E) for crisp 1080p!
  const mp4Candidates = [
    'video/mp4;codecs=avc1.64002a,mp4a.40.2',
    'video/mp4;codecs=avc1.640028,mp4a.40.2',
    'video/mp4;codecs=avc1.4d002a,mp4a.40.2',
    'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
    'video/mp4',
  ];
  const webmCandidates = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];
  const mimeCandidates =
    format === 'webm'
      ? [...webmCandidates, ...mp4Candidates]
      : [...mp4Candidates, ...webmCandidates];

  const chosenMime = mimeCandidates.find((m) => MediaRecorder.isTypeSupported(m)) || 'video/webm';
  const ext: 'mp4' | 'webm' = chosenMime.includes('mp4') ? 'mp4' : 'webm';
  const fallbackNotice =
    format === 'mp4' && ext !== 'mp4'
      ? 'Browser ini belum mendukung rekaman MP4 langsung, otomatis diekspor ke WebM.'
      : undefined;

  // Use manual captureStream(0) + requestFrame() when supported to avoid duplicate/irregular frame timing
  const hasManualStream = typeof (canvas as HTMLCanvasElement & { captureStream?: (f?: number) => MediaStream }).captureStream === 'function';
  const canvasStream = hasManualStream ? canvas.captureStream(0) : canvas.captureStream(fps);
  const videoTrack = canvasStream.getVideoTracks()[0] as (MediaStreamTrack & {
    requestFrame?: () => void;
  }) | undefined;
  if (!videoTrack) {
    throw new Error('Browser ini tidak mendukung perekaman canvas stream.');
  }
  const outStream = new MediaStream([videoTrack, ...audioDest.stream.getAudioTracks()]);
  const videoBps = resolution === 1080 ? (fps === 60 ? 15_000_000 : 11_000_000) : (fps === 60 ? 8_000_000 : 5_500_000);

  const recorder = new MediaRecorder(outStream, {
    mimeType: chosenMime,
    videoBitsPerSecond: videoBps,
    audioBitsPerSecond: 192_000,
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

  const preloadDeck = async (
    deck: { el: VideoWithRVFC; gain: GainNode; assetId: string | null },
    asset: MediaAsset,
    seekTime: number
  ) => {
    if (deck.assetId !== asset.id) {
      deck.el.pause();
      deck.el.src = asset.objectUrl;
      deck.el.load();
      await waitEvent(deck.el, 'loadeddata', 7000);
      deck.assetId = asset.id;
    }
    const clampedSeek = Math.max(0, Math.min(Math.max(0, asset.duration - 0.08), seekTime));
    if (Math.abs(deck.el.currentTime - clampedSeek) > 0.08) {
      try {
        deck.el.currentTime = clampedSeek;
      } catch {
        // Ignore
      }
      await waitEvent(deck.el, 'seeked', 2200);
    }
    if (deck.el.readyState < 2) {
      await waitEvent(deck.el, 'canplay', 2200);
    }
  };

  recorder.start(250);
  // Immediately pause while cueing clip #1 so zero blank frames are recorded
  if (typeof recorder.pause === 'function' && recorder.state === 'recording') {
    try {
      recorder.pause();
    } catch {
      // Ignore if browser doesn't support pause
    }
  }

  let activeDeckIdx: 0 | 1 = 0;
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

      // Pause recorder & BGM during clip transition/seek to prevent freeze frames & audio drift!
      if (typeof recorder.pause === 'function' && recorder.state === 'recording') {
        try {
          recorder.pause();
        } catch {
          // Ignore
        }
      }
      if (bgmEl && !bgmEl.paused) {
        bgmEl.pause();
      }

      const activeDeck = decks[activeDeckIdx];
      const standbyIdx: 0 | 1 = activeDeckIdx === 0 ? 1 : 0;
      const standbyDeck = decks[standbyIdx];

      standbyDeck.el.pause();
      standbyDeck.gain.gain.value = 0;
      standbyDeck.flatGain.gain.value = 0;

      // Ensure active deck has current clip loaded & seeked accurately
      await preloadDeck(activeDeck, asset, clip.startTime);

      const isBumperAudio = clip.category === 'bumper' || asset.category === 'bumper';
      const loudGain =
        normalizeLoudness && !isBumperAudio
          ? await measureClipLoudnessGain(asset.file, clip.startTime, clip.endTime, -14)
          : 1;
      activeDeck.el.playbackRate = isBumperAudio ? 1 : clip.speed || 1;
      const targetVol = Math.max(0, Math.min(2.4, clip.volume * loudGain));
      if (isBumperAudio) {
        activeDeck.gain.gain.value = 0;
        activeDeck.flatGain.gain.value = Math.max(0, Math.min(1, clip.volume));
      } else {
        activeDeck.flatGain.gain.value = 0;
        activeDeck.gain.gain.value = targetVol;
      }

      // Kick off silent background preload of NEXT clip while this clip plays!
      const nextSlot = i + 1 < slots.length ? slots[i + 1] : null;
      const nextAsset = nextSlot ? assetMap.get(nextSlot.clip.assetId) : null;
      if (nextSlot && nextAsset) {
        // Avoid disturbing active deck; preload onto standby deck asynchronously
        if (standbyDeck.assetId !== nextAsset.id) {
          standbyDeck.el.src = nextAsset.objectUrl;
          standbyDeck.el.load();
          standbyDeck.assetId = nextAsset.id;
          standbyDeck.el.addEventListener(
            'loadeddata',
            () => {
              try {
                standbyDeck.el.currentTime = Math.max(
                  0,
                  Math.min(Math.max(0, nextAsset.duration - 0.08), nextSlot.clip.startTime)
                );
              } catch {
                // Ignore
              }
            },
            { once: true }
          );
        } else {
          try {
            standbyDeck.el.currentTime = Math.max(
              0,
              Math.min(Math.max(0, nextAsset.duration - 0.08), nextSlot.clip.startTime)
            );
          } catch {
            // Ignore
          }
        }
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

      // Resume recorder + BGM + video tightly together right before rendering frames
      if (typeof recorder.resume === 'function' && recorder.state === 'paused') {
        try {
          recorder.resume();
        } catch {
          // Ignore
        }
      }
      if (bgmEl) {
        await bgmEl.play().catch(() => {});
      }

      const videoEl = activeDeck.el;
      await videoEl.play().catch(() => {});

      // Trigger cut SFX right after playback begins so decoder buffering doesn't swallow short hits
      const isClimax = !isBumperClip && clip.cueRole === 'climax' && i > 0;
      const cutSfx = isClimax
        ? resolveClimaxSfx(project.sfxPack)
        : resolveSmartCueSfx(project.sfxPack, clip.cueRole, i, isBumperClip);
      if (cutSfx) {
        try {
          triggerSfxOnContext(audioCtx, sfxBus, cutSfx, sfxVol);
        } catch {
          // Ignore transient audio scheduling issue
        }
      }

      const clipDurSec = slot.effectiveDuration;
      let lastVideoTime = videoEl.currentTime;
      let lastProgressWall = performance.now();

      await new Promise<void>((resolve) => {
        let finished = false;
        let timerId = 0;
        let rafId = 0;
        let lastDrawnWallMs = 0;
        const targetFrameMs = 1000 / Math.max(15, fps);

        const done = () => {
          if (finished) return;
          finished = true;
          if (timerId) window.clearTimeout(timerId);
          if (rafId && typeof window.cancelAnimationFrame === 'function') {
            window.cancelAnimationFrame(rafId);
          }
          resolve();
        };

        const scheduleNext = () => {
          if (finished) return;
          if (!document.hidden && typeof window.requestAnimationFrame === 'function') {
            rafId = window.requestAnimationFrame(() => step());
          } else {
            timerId = window.setTimeout(step, Math.max(12, Math.round(targetFrameMs)));
          }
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

          // Throttle manual captureStream(0) draws to the requested target FPS (30 or 60)
          const localOffsetCheck = Math.max(
            0,
            (videoEl.currentTime - clip.startTime) / (clip.speed || 1)
          );
          const isEndingNow =
            localOffsetCheck >= clipDurSec - 0.008 ||
            videoEl.currentTime >= clip.endTime - 0.008 ||
            videoEl.ended ||
            now - lastProgressWall > 9000;
          if (lastDrawnWallMs > 0 && !isEndingNow && now - lastDrawnWallMs < targetFrameMs - 2) {
            scheduleNext();
            return;
          }
          lastDrawnWallMs = now;

          const localOffset = Math.max(
            0,
            (videoEl.currentTime - clip.startTime) / (clip.speed || 1)
          );
          const seqTime = Math.min(totalDuration, seqTimeBase + localOffset);
          if (!ctaSfxTriggered && exportCtaWin && seqTime >= exportCtaWin.start && seqTime < exportCtaWin.end) {
            ctaSfxTriggered = true;
            const ctaSfx = resolveCtaSfx(project.sfxPack);
            if (ctaSfx) {
              try {
                triggerSfxOnContext(audioCtx, sfxBus, ctaSfx, sfxVol);
              } catch {
                // Ignore transient scheduling issue
              }
            }
          }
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
            const clipProgress = slot.effectiveDuration > 0
              ? Math.max(0, Math.min(1, localOffset / slot.effectiveDuration))
              : 0;
            const dynPose = resolveClipFocusAndZoomAtProgress(clip, clipProgress);
            const effZoom = Math.max(1, dynPose.zoom * fx.zoomBoost);
            const shakePxX = fx.shakeX * dims.width * 0.012;
            const shakePxY = fx.shakeY * dims.height * 0.012;

            ctx.save();
            if (!isBumperClip && activeFilterString !== 'none') {
              ctx.filter = activeFilterString;
            }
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
              if (!isBumperClip && activeFilterString !== 'none') {
                ctx.filter = activeFilterString;
              }
              const maxHFactor = 1;
              const zoomFactor = isBumperClip ? 1 : Math.min(1.6, effZoom);
              const scale =
                Math.min(
                  dims.width / videoEl.videoWidth,
                  (dims.height * maxHFactor) / videoEl.videoHeight
                ) * zoomFactor;
              const fw = videoEl.videoWidth * scale;
              const fh = videoEl.videoHeight * scale;
              const fxPos = (dims.width - fw) * (zoomFactor > 1.01 && fw > dims.width ? dynPose.focusX : 0.5);
              const fyPos = (dims.height - fh) * (zoomFactor > 1.01 && fh > dims.height ? dynPose.focusY : 0.5);
              ctx.drawImage(videoEl, fxPos, fyPos, fw, fh);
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

          // Genuine optical crossfade dissolve using previous clip's final frame
          if (hasPrevFrame && fx.crossfadeAlpha > 0.01) {
            ctx.save();
            ctx.globalAlpha = fx.crossfadeAlpha;
            ctx.drawImage(prevFrameCanvas, 0, 0, dims.width, dims.height);
            ctx.restore();
          }
          // Snapshot CLEAN video frame AFTER crossfade blend, BEFORE vignette/letterbox/grain/glitch/overlays
          if (prevFrameCtx && localOffset >= Math.max(0, clipDurSec - 0.14)) {
            prevFrameCtx.drawImage(canvas, 0, 0);
            hasPrevFrame = true;
          }

          // Cached cinematic radial vignette (skipped on mandatory bumper ending)
          if (!isBumperClip && cachedVignette) {
            ctx.fillStyle = cachedVignette;
            ctx.fillRect(0, 0, dims.width, dims.height);
          }

          // Subtle 2.35:1 cinema letterbox bars (only on full-bleed fill clips)
          if (!isBumperClip && project.letterboxBars && clip.fitMode === 'fill') {
            const barH = Math.round(dims.height * 0.075);
            ctx.fillStyle = '#000000';
            ctx.fillRect(0, 0, dims.width, barH);
            ctx.fillRect(0, dims.height - barH, dims.width, barH);
          }

          // Authentic soft tileable monochrome film grain overlay (matches PreviewStage)
          if (!isBumperClip && filmGrainAlpha > 0.01) {
            drawFilmGrainOverlay(ctx, dims.width, dims.height, filmGrainAlpha, seqTime);
          }

          // Real horizontal slice displacement + chromatic fringe glitch on cut
          if (fx.glitchStrength > 0.02) {
            drawRealGlitchOverlay(ctx, canvas, glitchScratch, dims.width, dims.height, fx.glitchStrength);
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

          drawOverlays(ctx, dims.width, dims.height, project, clip, seqTime, totalDuration, {
            width: videoEl.videoWidth || asset?.width,
            height: videoEl.videoHeight || asset?.height,
          });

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

          if (now - lastProgressWall > 900 && videoEl.paused && !videoEl.ended) {
            videoEl.play().catch(() => {});
          }
          const stalledTooLong = now - lastProgressWall > 9000;
          if (
            localOffset >= clipDurSec - 0.008 ||
            videoEl.currentTime >= clip.endTime - 0.008 ||
            videoEl.ended ||
            stalledTooLong
          ) {
            // Snapshot final frame cleanly even on very short clips
            if (prevFrameCtx && !hasPrevFrame) {
              prevFrameCtx.drawImage(canvas, 0, 0);
              hasPrevFrame = true;
            }
            done();
            return;
          }

          scheduleNext();
        };

        step();
      });

      videoEl.pause();
      activeDeck.gain.gain.value = 0;
      activeDeck.flatGain.gain.value = 0;
      seqTimeBase = slot.seqEnd;

      // Flip active deck for the next preloaded clip!
      if (nextSlot && nextAsset && standbyDeck.assetId === nextAsset.id) {
        activeDeckIdx = standbyIdx;
      }
    }
  } finally {
    decks.forEach((d) => {
      d.el.pause();
      d.el.removeAttribute('src');
      d.el.load();
    });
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
    engine: 'mediarecorder',
    fallbackNotice,
  };
}
