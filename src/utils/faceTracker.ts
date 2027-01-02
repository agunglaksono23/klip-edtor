export interface TrackedSubjectKeyframes {
  focusX: number;
  focusY: number;
  focusEndX: number;
  focusEndY: number;
  method: 'face-api' | 'saliency';
  confidence: number;
}

/**
 * Pure frame saliency estimator combining YCbCr skin-tone likelihood (with saturation
 * guard to avoid beige walls/tables), local edge contrast, optional frame-to-frame
 * motion energy (so moving speakers stand out over static backgrounds), and an
 * upper-center rule-of-thirds prior.
 */
export function computeWeightedSubjectCentroid(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  prevRgba?: Uint8ClampedArray
): { x: number; y: number; confidence: number } {
  if (width < 4 || height < 4 || rgba.length < width * height * 4) {
    return { x: 0.5, y: 0.38, confidence: 0 };
  }

  let sumW = 0;
  let sumX = 0;
  let sumY = 0;
  let skinPixels = 0;
  let motionPixels = 0;
  let totalSampled = 0;
  const hasPrev = Boolean(prevRgba && prevRgba.length >= width * height * 4);

  for (let y = 1; y < height - 1; y += 2) {
    const ny = y / height;
    // Faces typically occupy upper-middle band (14%..68%) of talking-head/film frames
    const verticalPrior = ny >= 0.14 && ny <= 0.68 ? 1.45 : 0.42;
    for (let x = 1; x < width - 1; x += 2) {
      totalSampled++;
      const idx = (y * width + x) * 4;
      const r = rgba[idx];
      const g = rgba[idx + 1];
      const b = rgba[idx + 2];

      const maxC = Math.max(r, g, b);
      const minC = Math.min(r, g, b);
      const sat = maxC > 10 ? (maxC - minC) / maxC : 0;

      // Convert RGB -> YCbCr skin-tone band with chroma guard against neutral walls
      const yLum = 0.299 * r + 0.587 * g + 0.114 * b;
      const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
      const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
      const isSkin =
        yLum > 48 &&
        sat >= 0.14 &&
        sat <= 0.72 &&
        cb >= 80 &&
        cb <= 126 &&
        cr >= 134 &&
        cr <= 172;

      // Local luminance edge energy
      const idxR = (y * width + (x + 1)) * 4;
      const rLum = 0.299 * rgba[idxR] + 0.587 * rgba[idxR + 1] + 0.114 * rgba[idxR + 2];
      const edge = Math.abs(yLum - rLum) / 255;

      // Frame-to-frame motion delta strongly favors live speakers over static beige walls
      let motion = 0;
      if (hasPrev && prevRgba) {
        const pLum = 0.299 * prevRgba[idx] + 0.587 * prevRgba[idx + 1] + 0.114 * prevRgba[idx + 2];
        const diff = Math.abs(yLum - pLum) / 255;
        if (diff > 0.08) {
          motion = Math.min(1, diff * 3.5);
          motionPixels++;
        }
      }

      const skinWeight = isSkin ? (2.8 + motion * 2.2) : 0.04;
      const weight = (skinWeight + motion * 1.9 + edge * 1.35) * verticalPrior;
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
  const cy = Math.max(0.18, Math.min(0.68, sumY / sumW));
  const skinRatio = totalSampled > 0 ? skinPixels / totalSampled : 0;
  const motionRatio = totalSampled > 0 ? motionPixels / totalSampled : 0;
  // Require both plausible skin cluster and some live motion; cap heuristic confidence conservatively
  const hasRealCluster = skinRatio >= 0.025 && skinRatio <= 0.45;
  const rawConf = hasRealCluster ? skinRatio * 4.2 + motionRatio * 1.9 : motionRatio * 1.2;
  const confidence = Number(Math.max(0.15, Math.min(0.62, rawConf)).toFixed(2));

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

function medianOf(values: number[], fallback: number): number {
  if (values.length === 0) return fallback;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return Number(sorted[mid].toFixed(3));
  return Number(((sorted[mid - 1] + sorted[mid]) / 2).toFixed(3));
}

type FaceDetectorCtor = new (opts?: { fastMode?: boolean; maxDetectedFaces?: number }) => {
  detect: (source: CanvasImageSource) => Promise<Array<{ boundingBox: DOMRectReadOnly }>>;
};

/**
 * Automatically tracks speaker/face position across a video clip segment and outputs
 * smooth start->end focusX/focusY keyframes for 9:16 vertical reframing.
 * Uses higher 256x144 probe resolution, motion-delta + chroma saliency fallback,
 * and median filtering so outliers (flashes/passing hands) never jerk the crop.
 */
export async function trackSubjectKeyframesInClip(
  objectUrl: string,
  startSec: number,
  endSec: number,
  sampleCount = 8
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

  const probeW = 256;
  const probeH = 144;
  const canvas = document.createElement('canvas');
  canvas.width = probeW;
  canvas.height = probeH;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return safeFallback;

  const FaceDetectorApi = (window as unknown as { FaceDetector?: FaceDetectorCtor }).FaceDetector;
  let faceDetector: InstanceType<FaceDetectorCtor> | null = null;
  if (typeof FaceDetectorApi === 'function') {
    try {
      faceDetector = new FaceDetectorApi({ fastMode: true, maxDetectedFaces: 3 });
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
    const n = Math.max(2, Math.min(10, sampleCount));
    const points: Array<{ x: number; y: number; conf: number; usedFace: boolean }> = [];
    let prevRgba: Uint8ClampedArray | undefined;

    for (let i = 0; i < n; i++) {
      const frac = i / (n - 1);
      const ts = Math.max(
        0,
        Math.min(Math.max(0, (videoEl.duration || endSec) - 0.1), startSec + dur * frac)
      );
      try {
        videoEl.currentTime = ts;
      } catch {
        continue;
      }
      await waitVideoEvent(videoEl, 'seeked', 1800);

      ctx.drawImage(videoEl, 0, 0, probeW, probeH);

      let foundFace = false;
      if (faceDetector) {
        try {
          const faces = await faceDetector.detect(canvas);
          if (faces.length > 0) {
            // Favor larger + upper-centered faces (active primary speaker)
            faces.sort((a, b) => {
              const areaA = a.boundingBox.width * a.boundingBox.height;
              const areaB = b.boundingBox.width * b.boundingBox.height;
              const cxA = Math.abs((a.boundingBox.x + a.boundingBox.width / 2) / probeW - 0.5);
              const cxB = Math.abs((b.boundingBox.x + b.boundingBox.width / 2) / probeW - 0.5);
              return areaB * (1.2 - cxB * 0.4) - areaA * (1.2 - cxA * 0.4);
            });
            const box = faces[0].boundingBox;
            const cx = Math.max(0.12, Math.min(0.88, (box.x + box.width / 2) / probeW));
            const cy = Math.max(0.15, Math.min(0.68, (box.y + box.height * 0.44) / probeH));
            points.push({ x: Number(cx.toFixed(3)), y: Number(cy.toFixed(3)), conf: 0.92, usedFace: true });
            foundFace = true;
          }
        } catch {
          // Fall through to motion-aware saliency
        }
      }

      const data = ctx.getImageData(0, 0, probeW, probeH);
      if (!foundFace) {
        const est = computeWeightedSubjectCentroid(data.data, probeW, probeH, prevRgba);
        points.push({ x: est.x, y: est.y, conf: est.confidence, usedFace: false });
      }
      prevRgba = new Uint8ClampedArray(data.data);
    }

    if (points.length === 0) return safeFallback;

    const usedFaceApi = points.some((p) => p.usedFace);
    const half = Math.max(1, Math.floor(points.length / 2));
    const firstGroup = points.slice(0, half);
    const lastGroup = points.slice(points.length - half);

    const startX = medianOf(firstGroup.map((p) => p.x), 0.5);
    const startY = medianOf(firstGroup.map((p) => p.y), 0.38);
    const endX = medianOf(lastGroup.map((p) => p.x), startX);
    const endY = medianOf(lastGroup.map((p) => p.y), startY);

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
