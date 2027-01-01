import type { MediaAsset, SequenceProject, TimelineClip } from '../types/clip';
import { buildSequenceSlots, resolveClipFocusAndZoomAtProgress } from './briefEngine';

export interface HookScoreResult {
  score: number;        // 0..100
  label: 'Kuat' | 'Cukup' | 'Lemah';
  tip: string;
}

const HOOK_POWER_WORDS = [
  'jangan',
  'rahasia',
  'ternyata',
  'fakta',
  'bikin',
  'terbongkar',
  'shock',
  'parah',
  'gila',
  'kenapa',
  'alasan',
  'cara',
  'bukti',
  'bukan',
  'stop',
  'kesalahan',
  'wajib',
  'paling',
  'akhirnya',
  'nekat',
  'kacau',
  'ketahuan',
  'langsung',
  'plot twist',
  'malah',
  'sampai',
  'berani',
  'detik',
  'kaget',
  'bongkar',
  'secret',
  'never',
  'truth',
  'why',
  'mistake',
  'before',
  'wait',
];

const HOOK_CLICHE_PATTERNS = [
  /\bjangan lupa\b/i,
  /\bnonton sekarang\b/i,
  /\bwajib tonton\b/i,
  /\bkeseruan\b/i,
  /\bmomen seru\b/i,
  /\bbehind the scenes\b/i,
  /\bseru banget\b/i,
];

/**
 * Deterministic, 100% free local Hook Retention Scorer (0..100).
 * Evaluates brevity (3-second readability), numbers/specificity, curiosity/contrast words,
 * punctuation energy, cliché penalties, and avoids weak generic greetings.
 */
export function scoreHookText(rawText: string): HookScoreResult {
  const text = rawText.trim();
  if (!text) {
    return {
      score: 0,
      label: 'Lemah',
      tip: 'Tulis hook 4–10 kata yang langsung memancing rasa penasaran.',
    };
  }

  const words = text.split(/\s+/).filter(Boolean);
  const lower = text.toLowerCase();
  let score = 48;
  const tips: string[] = [];

  // 1. Optimal 3-second readability (4..11 words)
  if (words.length >= 4 && words.length <= 11) {
    score += 18;
  } else if (words.length <= 3) {
    score += 4;
    tips.push('Tambahkan konteks singkat (4–10 kata lebih kuat)');
  } else if (words.length <= 15) {
    score += 6;
    tips.push('Persingkat agar terbaca dalam < 3 detik');
  } else {
    score -= 10;
    tips.push('Terlalu panjang — pangkas jadi maks 11 kata');
  }

  // 2. Power/curiosity/contrast words
  const hits = HOOK_POWER_WORDS.filter((w) => lower.includes(w));
  if (hits.length >= 2) score += 18;
  else if (hits.length === 1) score += 12;
  else tips.push('Tambahkan kata pemicu (mis. Ternyata, Jangan, Kenapa, Rahasia)');

  // 3. Specificity: numbers or percentages
  if (/\d/.test(text)) {
    score += 10;
  }

  // 4. Question or punchy contrast punctuation
  if (/[?!]/.test(text) || /—|–|:/.test(text)) {
    score += 8;
  }

  // 5. Penalize weak slow intros
  if (/^(halo|hai|assalamualaikum|selamat (pagi|siang|sore|malam)|video ini|kali ini)\b/.test(lower)) {
    score -= 18;
    tips.unshift('Hindari sapaan pembuka — langsung masuk ke inti konflik/fakta');
  }

  // 6. Penalize generic filler clichés
  const clicheHit = HOOK_CLICHE_PATTERNS.some((re) => re.test(lower));
  if (clicheHit) {
    score -= 16;
    tips.unshift('Hindari frasa klise ("jangan lupa", "momen seru", "wajib tonton")');
  }

  const clamped = Math.max(10, Math.min(99, Math.round(score)));
  const label: HookScoreResult['label'] =
    clamped >= 78 ? 'Kuat' : clamped >= 56 ? 'Cukup' : 'Lemah';

  return {
    score: clamped,
    label,
    tip: tips[0] || 'Hook padat & kuat untuk menahan viewer di 3 detik pertama.',
  };
}

export interface HighlightWindow {
  start: number;
  end: number;
  score: number; // 0..1 normalized energy peak score
}

/**
 * Pure peak-moment finder over an audio RMS envelope.
 * Returns top non-overlapping highlight windows sorted chronologically.
 */
export function scoreHighlightWindows(
  rmsValues: number[],
  frameDurSec: number,
  opts: { windowSec?: number; count?: number; minGapSec?: number } = {}
): HighlightWindow[] {
  if (rmsValues.length < 4 || frameDurSec <= 0) return [];
  const windowSec = opts.windowSec ?? 7;
  const count = Math.max(1, opts.count ?? 4);
  const minGapSec = opts.minGapSec ?? 2.5;
  const totalSec = rmsValues.length * frameDurSec;

  if (totalSec <= windowSec * 1.15) {
    return [{ start: 0, end: Number(totalSec.toFixed(2)), score: 1 }];
  }

  const winFrames = Math.max(2, Math.round(windowSec / frameDurSec));
  const stepFrames = Math.max(1, Math.round(0.5 / frameDurSec));
  const maxRms = rmsValues.reduce((m, v) => (v > m ? v : m), 0) || 1;

  const candidates: HighlightWindow[] = [];
  for (let startIdx = 0; startIdx + winFrames <= rmsValues.length; startIdx += stepFrames) {
    let sum = 0;
    let localPeak = 0;
    let variance = 0;
    for (let i = startIdx; i < startIdx + winFrames; i++) {
      const v = rmsValues[i];
      sum += v;
      if (v > localPeak) localPeak = v;
    }
    const mean = sum / winFrames;
    for (let i = startIdx; i < startIdx + winFrames; i++) {
      const d = rmsValues[i] - mean;
      variance += d * d;
    }
    const std = Math.sqrt(variance / winFrames);
    // Favor segments with high energy AND dynamic expressiveness (reactions/laughter/emphasis)
    const rawScore = (mean * 0.5 + localPeak * 0.3 + std * 0.8) / maxRms;
    candidates.push({
      start: Number((startIdx * frameDurSec).toFixed(2)),
      end: Number(((startIdx + winFrames) * frameDurSec).toFixed(2)),
      score: rawScore,
    });
  }

  candidates.sort((a, b) => b.score - a.score);

  const picked: HighlightWindow[] = [];
  const topScore = candidates[0]?.score || 1;
  for (const cand of candidates) {
    const overlaps = picked.some(
      (p) => cand.start < p.end + minGapSec && cand.end > p.start - minGapSec
    );
    if (!overlaps) {
      picked.push({
        ...cand,
        score: Number(Math.max(0.1, Math.min(1, cand.score / topScore)).toFixed(2)),
      });
      if (picked.length >= count) break;
    }
  }

  return picked.sort((a, b) => a.start - b.start);
}

/**
 * Decodes a video/audio file locally and finds the highest-energy reaction/highlight
 * windows inside [clipStart, clipEnd] — 100% free & works completely offline!
 */
export async function findPeakMomentsInAsset(
  file: File,
  clipStart = 0,
  clipEnd?: number,
  targetCount = 3,
  windowSec = 6.5
): Promise<HighlightWindow[]> {
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return [];
  const ctx = new AudioCtx();
  try {
    const ab = await file.arrayBuffer();
    const decoded = await ctx.decodeAudioData(ab);
    const sr = decoded.sampleRate;
    const safeStart = Math.max(0, Math.min(decoded.duration, clipStart));
    const safeEnd =
      typeof clipEnd === 'number' && clipEnd > safeStart
        ? Math.min(decoded.duration, clipEnd)
        : decoded.duration;
    const frameDurSec = 0.1;
    const hop = Math.max(1, Math.floor(sr * frameDurSec));
    const chCount = Math.max(1, decoded.numberOfChannels);
    const channels: Float32Array[] = [];
    for (let c = 0; c < chCount; c++) channels.push(decoded.getChannelData(c));

    const startIdx = Math.floor(safeStart * sr);
    const endIdx = Math.floor(safeEnd * sr);
    const rms: number[] = [];
    for (let pos = startIdx; pos < endIdx; pos += hop) {
      const lim = Math.min(endIdx, pos + hop);
      let sum = 0;
      let n = 0;
      for (let i = pos; i < lim; i += 4) {
        let s = 0;
        for (let c = 0; c < chCount; c++) s += channels[c][i];
        s /= chCount;
        sum += s * s;
        n++;
      }
      rms.push(n > 0 ? Math.sqrt(sum / n) : 0);
    }

    const rel = scoreHighlightWindows(rms, frameDurSec, { windowSec, count: targetCount });
    return rel.map((w) => ({
      start: Number((safeStart + w.start).toFixed(1)),
      end: Number(Math.min(safeEnd, safeStart + w.end).toFixed(1)),
      score: w.score,
    }));
  } catch {
    return [];
  } finally {
    await ctx.close().catch(() => {});
  }
}

/**
 * Pure frame sharpness & exposure scorer for automatic cover/thumbnail selection.
 * Rewards crisp edges (gradient variance) and balanced mid-range brightness (penalizes black/blown frames).
 */
export function scoreFrameQuality(
  rgba: Uint8ClampedArray,
  width: number,
  height: number
): number {
  if (width < 4 || height < 4 || rgba.length < width * height * 4) return 0;

  let lumSum = 0;
  let edgeSum = 0;
  let count = 0;

  for (let y = 1; y < height - 1; y += 2) {
    for (let x = 1; x < width - 1; x += 2) {
      const idx = (y * width + x) * 4;
      const lum = 0.299 * rgba[idx] + 0.587 * rgba[idx + 1] + 0.114 * rgba[idx + 2];
      const idxR = (y * width + (x + 1)) * 4;
      const idxD = ((y + 1) * width + x) * 4;
      const lumR = 0.299 * rgba[idxR] + 0.587 * rgba[idxR + 1] + 0.114 * rgba[idxR + 2];
      const lumD = 0.299 * rgba[idxD] + 0.587 * rgba[idxD + 1] + 0.114 * rgba[idxD + 2];
      lumSum += lum;
      edgeSum += Math.abs(lum - lumR) + Math.abs(lum - lumD);
      count++;
    }
  }

  if (count === 0) return 0;
  const meanLum = lumSum / count;
  const sharpness = edgeSum / count;

  // Strongly penalize dark fade-to-black (<28) or overexposed (>230) frames
  let exposureWeight = 1;
  if (meanLum < 28) exposureWeight = Math.max(0.05, meanLum / 28);
  else if (meanLum > 230) exposureWeight = Math.max(0.1, (255 - meanLum) / 25);
  else if (meanLum >= 65 && meanLum <= 185) exposureWeight = 1.2;

  return Number((sharpness * exposureWeight).toFixed(2));
}

function waitVideoSeek(el: HTMLVideoElement, event: string, timeoutMs = 2500): Promise<void> {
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

/**
 * Automatically selects the sharpest, best-exposed frame from the active sequence
 * (excluding bumper endings) and returns a ready-to-download high-res JPEG cover Blob.
 */
export async function captureBestCoverFrame(
  project: SequenceProject,
  assets: MediaAsset[],
  outWidth = 720
): Promise<{ blob: Blob; dataUrl: string; sourceTime: number } | null> {
  const slots = buildSequenceSlots(project.clips).filter((s) => s.clip.category !== 'bumper');
  const pool = slots.length > 0 ? slots : buildSequenceSlots(project.clips);
  if (pool.length === 0) return null;

  const assetMap = new Map(assets.map((a) => [a.id, a]));
  const ratio =
    project.aspectRatio === '9:16'
      ? 16 / 9
      : project.aspectRatio === '4:5'
        ? 5 / 4
        : project.aspectRatio === '1:1'
          ? 1
          : 9 / 16;
  const outHeight = Math.round(outWidth * ratio);

  const probeW = 96;
  const probeH = Math.max(54, Math.round(probeW * ratio));
  const probeCanvas = document.createElement('canvas');
  probeCanvas.width = probeW;
  probeCanvas.height = probeH;
  const probeCtx = probeCanvas.getContext('2d', { willReadFrequently: true });
  if (!probeCtx) return null;

  const outCanvas = document.createElement('canvas');
  outCanvas.width = outWidth;
  outCanvas.height = outHeight;
  const outCtx = outCanvas.getContext('2d');
  if (!outCtx) return null;

  const videoEl = document.createElement('video');
  videoEl.muted = true;
  videoEl.playsInline = true;
  videoEl.preload = 'auto';

  let bestScore = -1;
  let bestSourceTime = 0;
  let hasBest = false;
  let loadedAssetId: string | null = null;

  try {
    // Sample up to 8 candidate frames evenly across the first 3 body clips
    const targetSlots = pool.slice(0, 3);
    const samplesPerSlot = targetSlots.length === 1 ? 6 : 3;

    for (const slot of targetSlots) {
      const clip: TimelineClip = slot.clip;
      const asset = assetMap.get(clip.assetId);
      if (!asset || asset.kind !== 'video') continue;
      if (loadedAssetId !== asset.id) {
        videoEl.src = asset.objectUrl;
        videoEl.load();
        await waitVideoSeek(videoEl, 'loadeddata', 4500);
        loadedAssetId = asset.id;
      }
      if (videoEl.readyState < 2 || !videoEl.videoWidth) continue;

      const dur = Math.max(0.2, clip.endTime - clip.startTime);
      for (let i = 0; i < samplesPerSlot; i++) {
        const frac = (i + 0.5) / samplesPerSlot;
        const ts = Math.max(0, Math.min(Math.max(0, asset.duration - 0.1), clip.startTime + dur * frac));
        try {
          videoEl.currentTime = ts;
        } catch {
          continue;
        }
        await waitVideoSeek(videoEl, 'seeked', 1500);

        const pose = resolveClipFocusAndZoomAtProgress(clip, frac);
        const srcW = videoEl.videoWidth;
        const srcH = videoEl.videoHeight;
        const srcRatio = srcW / srcH;
        const dstRatio = outWidth / outHeight;
        let dw = srcW;
        let dh = srcH;
        if (srcRatio > dstRatio) dw = srcH * dstRatio;
        else dh = srcW / dstRatio;
        dw /= Math.max(1, pose.zoom);
        dh /= Math.max(1, pose.zoom);
        const sx = Math.max(0, srcW - dw) * Math.max(0, Math.min(1, pose.focusX));
        const sy = Math.max(0, srcH - dh) * Math.max(0, Math.min(1, pose.focusY));

        probeCtx.drawImage(videoEl, sx, sy, dw, dh, 0, 0, probeW, probeH);
        const img = probeCtx.getImageData(0, 0, probeW, probeH);
        const q = scoreFrameQuality(img.data, probeW, probeH);

        if (q > bestScore) {
          bestScore = q;
          bestSourceTime = ts;
          outCtx.drawImage(videoEl, sx, sy, dw, dh, 0, 0, outWidth, outHeight);
          hasBest = true;
        }
      }
    }

    if (!hasBest) return null;

    // Optional clean hook badge across bottom-middle for viral cover readiness
    if (project.hookText.trim()) {
      const grad = outCtx.createLinearGradient(0, outHeight * 0.55, 0, outHeight);
      grad.addColorStop(0, 'rgba(0,0,0,0)');
      grad.addColorStop(1, 'rgba(0,0,0,0.78)');
      outCtx.fillStyle = grad;
      outCtx.fillRect(0, outHeight * 0.55, outWidth, outHeight * 0.45);

      const fontSize = Math.round(outWidth * 0.068);
      outCtx.font = `800 ${fontSize}px "Montserrat", "Plus Jakarta Sans", sans-serif`;
      outCtx.textAlign = 'center';
      outCtx.textBaseline = 'middle';
      outCtx.lineJoin = 'round';
      outCtx.lineWidth = Math.max(4, Math.round(fontSize * 0.18));
      outCtx.strokeStyle = 'rgba(0,0,0,0.92)';

      const words = project.hookText.trim().toUpperCase().split(/\s+/).filter(Boolean);
      const lines: string[] = [];
      let cur = '';
      for (const w of words) {
        const next = cur ? `${cur} ${w}` : w;
        if (outCtx.measureText(next).width > outWidth * 0.84 && cur) {
          lines.push(cur);
          cur = w;
        } else {
          cur = next;
        }
      }
      if (cur) lines.push(cur);
      const shown = lines.slice(0, 3);
      const lineH = fontSize * 1.15;
      const startY = outHeight * 0.78 - ((shown.length - 1) * lineH) / 2;
      shown.forEach((line, idx) => {
        const y = startY + idx * lineH;
        outCtx.strokeText(line, outWidth / 2, y);
        outCtx.fillStyle = idx === 0 ? '#FFD93D' : '#FFFFFF';
        outCtx.fillText(line, outWidth / 2, y);
      });
    }

    const blob = await new Promise<Blob | null>((resolve) =>
      outCanvas.toBlob((b) => resolve(b), 'image/jpeg', 0.92)
    );
    if (!blob) return null;
    return { blob, dataUrl: outCanvas.toDataURL('image/jpeg', 0.82), sourceTime: bestSourceTime };
  } finally {
    videoEl.pause();
    videoEl.removeAttribute('src');
    videoEl.load();
  }
}
