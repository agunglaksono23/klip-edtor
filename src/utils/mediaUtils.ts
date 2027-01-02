/**
 * Ultra-light non-blocking media probe + lazy background thumbnail queue.
 * Adds uploaded videos IMMEDIATELY after fast metadata read so the Studio
 * never stalls when uploading 5–20 clips at once.
 */

export interface FastProbeMeta {
  duration: number;
  width?: number;
  height?: number;
}

export function fastProbeMedia(
  url: string,
  kind: 'video' | 'audio'
): Promise<FastProbeMeta> {
  return new Promise((resolve) => {
    if (kind === 'audio') {
      const audio = document.createElement('audio');
      audio.preload = 'metadata';
      audio.src = url;
      const timer = setTimeout(() => {
        audio.src = '';
        resolve({ duration: 10 });
      }, 3000);
      audio.onloadedmetadata = () => {
        clearTimeout(timer);
        const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 10;
        audio.src = '';
        resolve({ duration: dur });
      };
      audio.onerror = () => {
        clearTimeout(timer);
        resolve({ duration: 10 });
      };
      return;
    }

    const video = document.createElement('video');
    video.preload = 'metadata';
    video.muted = true;
    video.playsInline = true;
    video.src = url;

    let finished = false;
    const finish = (res: FastProbeMeta) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      video.onloadedmetadata = null;
      video.onseeked = null;
      video.onerror = null;
      video.removeAttribute('src');
      video.load();
      resolve(res);
    };

    const timer = setTimeout(() => {
      const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 10;
      finish({
        duration: dur,
        width: video.videoWidth || undefined,
        height: video.videoHeight || undefined,
      });
    }, 3500);

    video.onerror = () => finish({ duration: 10 });

    video.onloadedmetadata = () => {
      const w = video.videoWidth || undefined;
      const h = video.videoHeight || undefined;
      if (Number.isFinite(video.duration) && video.duration > 0) {
        finish({ duration: video.duration, width: w, height: h });
        return;
      }

      // Chromium WebM streams report duration === Infinity until sought once
      video.onseeked = () => {
        const resolvedDur =
          Number.isFinite(video.duration) && video.duration > 0 && video.duration < 86400
            ? video.duration
            : Math.max(1, video.currentTime || 10);
        finish({ duration: resolvedDur, width: w, height: h });
      };
      try {
        video.currentTime = 1e6;
      } catch {
        finish({ duration: 10, width: w, height: h });
      }
    };
  });
}

export function captureVideoThumbnail(
  url: string,
  durationHint: number
): Promise<string | undefined> {
  return new Promise((resolve) => {
    const video = document.createElement('video');
    video.preload = 'auto';
    video.muted = true;
    video.playsInline = true;
    video.src = url;

    let finished = false;
    const finish = (thumb?: string) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      video.onloadeddata = null;
      video.onseeked = null;
      video.onerror = null;
      video.removeAttribute('src');
      video.load();
      resolve(thumb);
    };

    const timer = setTimeout(() => finish(undefined), 4000);
    video.onerror = () => finish(undefined);

    const draw = () => {
      try {
        const w = video.videoWidth || 0;
        const h = video.videoHeight || 0;
        if (!w || !h) {
          finish(undefined);
          return;
        }
        const thumbW = 144;
        const thumbH = Math.max(81, Math.round((thumbW * h) / w));
        const canvas = document.createElement('canvas');
        canvas.width = thumbW;
        canvas.height = thumbH;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          finish(undefined);
          return;
        }
        ctx.drawImage(video, 0, 0, thumbW, thumbH);
        finish(canvas.toDataURL('image/jpeg', 0.65));
      } catch {
        finish(undefined);
      }
    };

    video.onloadeddata = () => {
      const target = Math.min(0.6, Math.max(0.05, durationHint * 0.12));
      if (video.currentTime >= target - 0.05) {
        draw();
        return;
      }
      video.onseeked = draw;
      try {
        video.currentTime = target;
      } catch {
        draw();
      }
    };
  });
}

export function captureSampleFramesForAi(
  url: string,
  durationHint: number,
  count = 2
): Promise<string[]> {
  return new Promise((resolve) => {
    const safeDur = Number.isFinite(durationHint) && durationHint > 0.4 ? durationHint : 4;
    const ratios = count <= 1 ? [0.3] : count === 2 ? [0.22, 0.62] : [0.15, 0.45, 0.78];
    const targets = ratios.slice(0, count).map((r) => Math.max(0.08, Math.min(safeDur - 0.12, safeDur * r)));

    const video = document.createElement('video');
    video.preload = 'auto';
    video.muted = true;
    video.playsInline = true;
    video.src = url;

    const frames: string[] = [];
    let idx = 0;
    let finished = false;

    const finish = () => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      video.onloadeddata = null;
      video.onseeked = null;
      video.onerror = null;
      video.removeAttribute('src');
      video.load();
      resolve(frames);
    };

    const timer = setTimeout(finish, 4800);
    video.onerror = finish;

    const drawFrame = () => {
      try {
        const w = video.videoWidth || 0;
        const h = video.videoHeight || 0;
        if (w > 0 && h > 0) {
          const targetW = Math.min(320, w);
          const targetH = Math.max(180, Math.round((targetW * h) / w));
          const canvas = document.createElement('canvas');
          canvas.width = targetW;
          canvas.height = targetH;
          const ctx = canvas.getContext('2d');
          if (ctx) {
            ctx.drawImage(video, 0, 0, targetW, targetH);
            const dataUrl = canvas.toDataURL('image/jpeg', 0.62);
            const b64 = dataUrl.replace(/^data:image\/jpeg;base64,/, '');
            if (b64.length > 100) frames.push(b64);
          }
        }
      } catch {
        // Ignore single frame errors
      }
      idx++;
      if (idx >= targets.length) {
        finish();
        return;
      }
      try {
        video.currentTime = targets[idx];
      } catch {
        finish();
      }
    };

    video.onloadeddata = () => {
      video.onseeked = drawFrame;
      try {
        video.currentTime = targets[0];
      } catch {
        drawFrame();
      }
    };
  });
}

export interface StoryboardCapture {
  base64: string;
  frameTimestamps: number[];
  cols: number;
  rows: number;
  timedOut?: boolean;
  attemptedCount?: number;
}

function fmtShortStamp(sec: number): string {
  const safe = Math.max(0, Number.isFinite(sec) ? sec : 0);
  const m = Math.floor(safe / 60);
  const s = safe - m * 60;
  const whole = Math.floor(s);
  const tenths = Math.floor((s - whole) * 10);
  return `${String(m).padStart(2, '0')}:${String(whole).padStart(2, '0')}.${tenths}`;
}

/**
 * Captures 4–12 evenly spaced frames across a video and stitches them into ONE
 * crisp timestamped contact sheet JPEG so Gemini Vision sees the ENTIRE
 * video timeline (opening, peaks, reactions, ending) with sub-second accuracy.
 */
export function captureTimestampedStoryboard(
  url: string,
  durationHint: number,
  maxFrames?: number,
  jpegQuality = 0.78,
  peakTimestamps?: number[],
  isPortrait = false
): Promise<StoryboardCapture | null> {
  return new Promise((resolve) => {
    const safeDur = Number.isFinite(durationHint) && durationHint > 0.6 ? durationHint : 4;
    const count = maxFrames
      ? Math.max(2, Math.min(16, maxFrames))
      : safeDur >= 50
        ? 16
        : safeDur >= 30
          ? 12
          : safeDur >= 12
            ? 9
            : 6;
    const cols = count >= 10 ? 4 : count >= 6 ? 3 : 2;
    const rows = Math.ceil(count / cols);

    // Blend evenly spaced coverage with high-energy audio peaks so Vision sees punchlines/reactions!
    const validPeaks = Array.isArray(peakTimestamps)
      ? peakTimestamps
          .filter((t) => Number.isFinite(t) && t > 0.25 && t < safeDur - 0.25)
          .slice(0, Math.max(1, Math.floor(count / 2)))
      : [];
    const baseTargets: number[] = [];
    const baseCount = Math.max(2, count - validPeaks.length);
    for (let i = 0; i < baseCount; i++) {
      const ratio = baseCount === 1 ? 0.5 : 0.04 + (0.92 * i) / (baseCount - 1);
      baseTargets.push(Number(Math.max(0.08, Math.min(safeDur - 0.12, safeDur * ratio)).toFixed(1)));
    }
    const merged: number[] = [];
    for (const t of [...baseTargets, ...validPeaks].sort((a, b) => a - b)) {
      const rounded = Number(Math.max(0.08, Math.min(safeDur - 0.12, t)).toFixed(1));
      if (merged.length === 0 || rounded - merged[merged.length - 1] >= Math.max(0.5, safeDur / (count * 3.5))) {
        merged.push(rounded);
      }
    }
    // Fill back up to `count` if dedupe dropped too many
    for (let i = 0; merged.length < count && i < count * 2; i++) {
      const cand = Number(Math.max(0.08, Math.min(safeDur - 0.12, (safeDur * (i + 0.5)) / (count * 2))).toFixed(1));
      if (!merged.some((m) => Math.abs(m - cand) < Math.max(0.4, safeDur / (count * 3.2)))) {
        merged.push(cand);
      }
    }
    const targets = merged.sort((a, b) => a - b).slice(0, count);

    const tileW = isPortrait
      ? cols === 4 ? 236 : cols === 3 ? 276 : 316
      : cols === 4 ? 360 : cols === 3 ? 420 : 460;
    const tileH = isPortrait
      ? cols === 4 ? 380 : cols === 3 ? 432 : 480
      : cols === 4 ? 224 : cols === 3 ? 252 : 276;
    const sheet = document.createElement('canvas');
    sheet.width = cols * tileW;
    sheet.height = rows * tileH;
    const sctx = sheet.getContext('2d');
    if (!sctx) {
      resolve(null);
      return;
    }
    sctx.fillStyle = '#0B0C0E';
    sctx.fillRect(0, 0, sheet.width, sheet.height);

    const video = document.createElement('video');
    video.preload = 'auto';
    video.muted = true;
    video.playsInline = true;
    video.src = url;

    let idx = 0;
    let captured = 0;
    const capturedTimestamps: number[] = [];
    let timedOut = false;
    let finished = false;

    const finish = (wasTimeout = false) => {
      if (finished) return;
      if (wasTimeout) timedOut = true;
      finished = true;
      clearTimeout(timer);
      video.onloadeddata = null;
      video.onseeked = null;
      video.onerror = null;
      video.removeAttribute('src');
      video.load();
      if (captured === 0) {
        resolve(null);
        return;
      }
      try {
        const clampedQ = Math.max(0.45, Math.min(0.88, jpegQuality));
        const dataUrl = sheet.toDataURL('image/jpeg', clampedQ);
        const base64 = dataUrl.replace(/^data:image\/jpeg;base64,/, '');
        resolve(
          base64.length > 200
            ? {
                base64,
                frameTimestamps: capturedTimestamps,
                cols,
                rows,
                timedOut,
                attemptedCount: targets.length,
              }
            : null
        );
      } catch {
        resolve(null);
      }
    };

    const timer = setTimeout(() => finish(true), 12000);
    video.onerror = () => finish(false);

    const drawTile = () => {
      try {
        const w = video.videoWidth || 0;
        const h = video.videoHeight || 0;
        if (w > 0 && h > 0 && video.readyState >= 2) {
          // Pack captured tiles contiguously so no unrendered black slot interrupts Vision reading
          const col = captured % cols;
          const row = Math.floor(captured / cols);
          const x = col * tileW;
          const y = row * tileH;

          // Draw frame centered cleanly preserving aspect ratio
          const srcRatio = w / h;
          const dstRatio = tileW / tileH;
          let dw = tileW;
          let dh = tileH;
          let dx = x;
          let dy = y;
          if (srcRatio > dstRatio) {
            dh = tileW / srcRatio;
            dy = y + (tileH - dh) / 2;
          } else {
            dw = tileH * srcRatio;
            dx = x + (tileW - dw) / 2;
          }
          sctx.fillStyle = '#111317';
          sctx.fillRect(x, y, tileW, tileH);
          sctx.drawImage(video, dx, dy, dw, dh);

          // Crisp border + timestamp pill badge with tenths so Gemini reads exact timing
          sctx.strokeStyle = 'rgba(255,255,255,0.18)';
          sctx.lineWidth = 1;
          sctx.strokeRect(x + 0.5, y + 0.5, tileW - 1, tileH - 1);

          const stampTime = targets[idx];
          const stamp = fmtShortStamp(stampTime);
          sctx.font = 'bold 13px monospace';
          const tw = sctx.measureText(stamp).width;
          // Place timestamp pill in bottom-right corner so faces/logos at top stay unobstructed
          const px = x + tileW - tw - 16;
          const py = y + tileH - 26;
          sctx.fillStyle = 'rgba(0,0,0,0.78)';
          sctx.fillRect(px, py, tw + 10, 20);
          sctx.fillStyle = '#FFD93D';
          sctx.textAlign = 'left';
          sctx.textBaseline = 'middle';
          sctx.fillText(stamp, px + 5, py + 10);
          capturedTimestamps.push(stampTime);
          captured++;
        }
      } catch {
        // Ignore single tile error
      }
      idx++;
      if (idx >= targets.length) {
        finish();
        return;
      }
      try {
        video.currentTime = targets[idx];
      } catch {
        finish();
      }
    };

    video.onloadeddata = () => {
      video.onseeked = drawTile;
      try {
        video.currentTime = targets[0];
      } catch {
        drawTile();
      }
    };
  });
}

/**
 * Computes real normalized peak amplitudes (0.08..1) from an audio/video File
 * for rendering an authentic timeline waveform instead of static CSS stripes.
 */
export async function computeAudioWaveformPeaks(
  file: File,
  barCount = 96
): Promise<number[]> {
  const safeBars = Math.max(16, Math.min(200, Math.round(barCount)));
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return [];

  const ctx = new AudioCtx();
  try {
    const raw = await file.arrayBuffer();
    const decoded = await ctx.decodeAudioData(raw);
    const ch = decoded.getChannelData(0);
    if (!ch || ch.length === 0) return [];
    const blockSize = Math.max(1, Math.floor(ch.length / safeBars));
    const peaks: number[] = new Array(safeBars);
    let maxPeak = 0.01;
    for (let i = 0; i < safeBars; i++) {
      const start = i * blockSize;
      const end = Math.min(ch.length, start + blockSize);
      const step = Math.max(1, Math.floor((end - start) / 64));
      let sum = 0;
      let count = 0;
      for (let j = start; j < end; j += step) {
        const v = Math.abs(ch[j]);
        if (v > sum) sum = v;
        count++;
      }
      const val = count > 0 ? sum : 0;
      peaks[i] = val;
      if (val > maxPeak) maxPeak = val;
    }
    return peaks.map((p) => Number(Math.max(0.08, Math.min(1, p / maxPeak)).toFixed(2)));
  } catch {
    return [];
  } finally {
    await ctx.close().catch(() => {});
  }
}

export function isPlayheadInsideClip(
  seqTime: number,
  clipStart: number,
  clipEnd: number,
  marginSec = 0.4
): boolean {
  return seqTime > clipStart + marginSec && seqTime < clipEnd - marginSec;
}
