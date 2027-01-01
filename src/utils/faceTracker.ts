export interface TrackedSubjectKeyframes {
  focusX: number;
  focusY: number;
  focusEndX: number;
  focusEndY: number;
  method: 'face-api' | 'saliency';
  confidence: number; // 0..1
}

/**
 * Pure, deterministic, browser-agnostic subject centroid estimator.
 * Combines YCbCr skin-tone likelihood + subtle edge contrast + upper-center rule-of-thirds prior
 * so speakers stay cleanly centered inside vertical 9:16 crops even without FaceDetector API.
 */
export function computeWeightedSubjectCentroid(
  rgba: Uint8ClampedArray,
  width: number,
  height: number
): { x: number; y: number; confidence: number } {
  if (width < 4 || height < 4 || rgba.length < width * height * 4) {
    return { x: 0.5, y: 0.38, confidence: 0 };
  }

  let sumW = 0;
  let sumX = 0;
  let sumY = 0;
  let skinPixels = 0;
  let totalSampled = 0;

  for (let y = 1; y < height - 1; y += 2) {
    const ny = y / height;
    // Slight upper-center prior (faces typically live in upper 18%..68% of frame)
    const verticalPrior = ny >= 0.12 && ny <= 0.72 ? 1.35 : 0.45;
    for (let x = 1; x < width - 1; x += 2) {
      totalSampled++;
      const idx = (y * width + x) * 4;
      const r = rgba[idx];
      const g = rgba[idx + 1];
      const b = rgba[idx + 2];

      // Convert RGB -> YCbCr skin-tone band (robust across diverse skin tones & warm/cool lighting)
      const yLum = 0.299 * r + 0.587 * g + 0.114 * b;
      const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
      const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
      const isSkin =
        yLum > 45 &&
        cb >= 77 &&
        cb <= 127 &&
        cr >= 133 &&
        cr <= 173;

      // Local luminance edge energy (salient subjects have crisp contrast vs smooth wall/bg)
      const idxR = (y * width + (x + 1)) * 4;
      const rLum = 0.299 * rgba[idxR] + 0.587 * rgba[idxR + 1] + 0.114 * rgba[idxR + 2];
      const edge = Math.abs(yLum - rLum) / 255;

      const weight = (isSkin ? 3.2 : 0.05) + edge * verticalPrior;
      if (isSkin) skinPixels++;

      sumW += weight;
      sumX += (x / width) * weight;
      sumY += ny * weight;
    }
  }

  if (sumW <= 0.001) {
    return { x: 0.5, y: 0.38, confidence: 0 };
  }

  const cx = Math.max(0.15, Math.min(0.85, sumX / sumW));
  const cy = Math.max(0.18, Math.min(0.72, sumY / sumW));
  const skinRatio = totalSampled > 0 ? skinPixels / totalSampled : 0;
  const confidence = Number(Math.max(0.2, Math.min(0.95, skinRatio * 8)).toFixed(2));

  return {
    x: Number(cx.toFixed(3)),
    y: Number(cy.toFixed(3)),
    confidence,
  };
}

function waitVideoEvent(el: HTMLVideoElement, event: string, timeoutMs = 2500): Promise<void> {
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

type FaceDetectorCtor = new (opts?: { fastMode?: boolean; maxDetectedFaces?: number }) => {
  detect: (source: CanvasImageSource) => Promise<Array<{ boundingBox: DOMRectReadOnly }>>;
};

/**
 * Automatically tracks speaker/face position across a video clip segment and outputs
 * smooth start->end focusX/focusY keyframes for 9:16 vertical reframing.
 * Prefers Chromium's built-in FaceDetector API when available; falls back seamlessly to
 * YCbCr skin-tone + edge saliency centroid so it works free on every browser!
 */
export async function trackSubjectKeyframesInClip(
  objectUrl: string,
  startSec: number,
  endSec: number,
  sampleCount = 4
): Promise<TrackedSubjectKeyframes> {
  const safeFallback: TrackedSubjectKeyframes = {
    focusX: 0.5,
    focusY: 0.38,
    focusEndX: 0.5,
    focusEndY: 0.38,
    method: 'saliency',
    confidence: 0,
  };
  if (typeof document === 'undefined') return safeFallback;

  const videoEl = document.createElement('video');
  videoEl.muted = true;
  videoEl.playsInline = true;
  videoEl.preload = 'auto';

  const probeW = 128;
  const probeH = 72;
  const canvas = document.createElement('canvas');
  canvas.width = probeW;
  canvas.height = probeH;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return safeFallback;

  const FaceDetectorApi = (window as unknown as { FaceDetector?: FaceDetectorCtor }).FaceDetector;
  let faceDetector: InstanceType<FaceDetectorCtor> | null = null;
  if (typeof FaceDetectorApi === 'function') {
    try {
      faceDetector = new FaceDetectorApi({ fastMode: true, maxDetectedFaces: 2 });
    } catch {
      faceDetector = null;
    }
  }

  try {
    videoEl.src = objectUrl;
    videoEl.load();
    await waitVideoEvent(videoEl, 'loadeddata', 4500);
    if (videoEl.readyState < 2 || !videoEl.videoWidth) return safeFallback;

    const dur = Math.max(0.2, endSec - startSec);
    const n = Math.max(2, Math.min(6, sampleCount));
    const points: Array<{ x: number; y: number; conf: number; usedFace: boolean }> = [];

    for (let i = 0; i < n; i++) {
      const frac = i / (n - 1);
      const ts = Math.max(0, Math.min(Math.max(0, (videoEl.duration || endSec) - 0.1), startSec + dur * frac));
      try {
        videoEl.currentTime = ts;
      } catch {
        continue;
      }
      await waitVideoEvent(videoEl, 'seeked', 1400);

      ctx.drawImage(videoEl, 0, 0, probeW, probeH);

      let foundFace = false;
      if (faceDetector) {
        try {
          const faces = await faceDetector.detect(canvas);
          if (faces.length > 0) {
            // Pick largest face (primary speaker)
            faces.sort(
              (a, b) =>
                b.boundingBox.width * b.boundingBox.height -
                a.boundingBox.width * a.boundingBox.height
            );
            const box = faces[0].boundingBox;
            const cx = Math.max(0.12, Math.min(0.88, (box.x + box.width / 2) / probeW));
            const cy = Math.max(0.15, Math.min(0.7, (box.y + box.height * 0.45) / probeH));
            points.push({ x: Number(cx.toFixed(3)), y: Number(cy.toFixed(3)), conf: 0.92, usedFace: true });
            foundFace = true;
          }
        } catch {
          // Fall through to saliency
        }
      }

      if (!foundFace) {
        const data = ctx.getImageData(0, 0, probeW, probeH);
        const est = computeWeightedSubjectCentroid(data.data, probeW, probeH);
        points.push({ x: est.x, y: est.y, conf: est.confidence, usedFace: false });
      }
    }

    if (points.length === 0) return safeFallback;

    const usedFaceApi = points.some((p) => p.usedFace);
    const half = Math.max(1, Math.floor(points.length / 2));
    const firstGroup = points.slice(0, half);
    const lastGroup = points.slice(points.length - half);
    const avg = (arr: typeof points, key: 'x' | 'y') =>
      Number((arr.reduce((a, p) => a + p[key], 0) / arr.length).toFixed(3));

    const startX = avg(firstGroup, 'x');
    const startY = avg(firstGroup, 'y');
    const endX = avg(lastGroup, 'x');
    const endY = avg(lastGroup, 'y');

    // Keep camera locked gently if movement is tiny (< 5%) to avoid jittery micro-panning
    const moved = Math.hypot(endX - startX, endY - startY) >= 0.05;
    const avgConf = Number((points.reduce((a, p) => a + p.conf, 0) / points.length).toFixed(2));

    return {
      focusX: startX,
      focusY: startY,
      focusEndX: moved ? endX : startX,
      focusEndY: moved ? endY : startY,
      method: usedFaceApi ? 'face-api' : 'saliency',
      confidence: avgConf,
    };
  } finally {
    videoEl.pause();
    videoEl.removeAttribute('src');
    videoEl.load();
  }
}
