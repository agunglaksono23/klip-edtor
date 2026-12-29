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
}

function fmtShortStamp(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

/**
 * Captures 6–8 evenly spaced frames across a video and stitches them into ONE
 * lightweight timestamped contact sheet JPEG so Gemini Vision sees the ENTIRE
 * video timeline (opening, peaks, reactions, ending) in a single image block!
 */
export function captureTimestampedStoryboard(
  url: string,
  durationHint: number,
  maxFrames?: number
): Promise<StoryboardCapture | null> {
  return new Promise((resolve) => {
    const safeDur = Number.isFinite(durationHint) && durationHint > 0.6 ? durationHint : 4;
    const count = maxFrames
      ? Math.max(2, Math.min(8, maxFrames))
      : safeDur >= 40
        ? 8
        : safeDur >= 15
          ? 6
          : 4;
    const cols = count >= 8 ? 4 : count >= 6 ? 3 : 2;
    const rows = Math.ceil(count / cols);

    const targets: number[] = [];
    for (let i = 0; i < count; i++) {
      const ratio = count === 1 ? 0.5 : 0.06 + (0.88 * i) / (count - 1);
      targets.push(Number(Math.max(0.08, Math.min(safeDur - 0.12, safeDur * ratio)).toFixed(1)));
    }

    const tileW = cols === 4 ? 220 : cols === 3 ? 256 : 300;
    const tileH = 148;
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
      if (captured === 0) {
        resolve(null);
        return;
      }
      try {
        const dataUrl = sheet.toDataURL('image/jpeg', 0.72);
        const base64 = dataUrl.replace(/^data:image\/jpeg;base64,/, '');
        resolve(
          base64.length > 200
            ? { base64, frameTimestamps: targets, cols, rows }
            : null
        );
      } catch {
        resolve(null);
      }
    };

    const timer = setTimeout(finish, 9500);
    video.onerror = finish;

    const drawTile = () => {
      try {
        const w = video.videoWidth || 0;
        const h = video.videoHeight || 0;
        if (w > 0 && h > 0) {
          const col = idx % cols;
          const row = Math.floor(idx / cols);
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

          // Crisp border + timestamp pill badge so Gemini reads exact second of every scene!
          sctx.strokeStyle = 'rgba(255,255,255,0.18)';
          sctx.lineWidth = 1;
          sctx.strokeRect(x + 0.5, y + 0.5, tileW - 1, tileH - 1);

          const stamp = fmtShortStamp(targets[idx]);
          sctx.font = 'bold 14px monospace';
          const tw = sctx.measureText(stamp).width;
          sctx.fillStyle = 'rgba(0,0,0,0.82)';
          sctx.fillRect(x + 6, y + 6, tw + 12, 22);
          sctx.fillStyle = '#FFD93D';
          sctx.textAlign = 'left';
          sctx.textBaseline = 'middle';
          sctx.fillText(stamp, x + 12, y + 17);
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

export function isPlayheadInsideClip(
  seqTime: number,
  clipStart: number,
  clipEnd: number,
  marginSec = 0.4
): boolean {
  return seqTime > clipStart + marginSec && seqTime < clipEnd - marginSec;
}
