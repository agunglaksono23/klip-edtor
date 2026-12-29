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

export function isPlayheadInsideClip(
  seqTime: number,
  clipStart: number,
  clipEnd: number,
  marginSec = 0.4
): boolean {
  return seqTime > clipStart + marginSec && seqTime < clipEnd - marginSec;
}
