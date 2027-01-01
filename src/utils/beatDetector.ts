import type { TimelineClip } from '../types/clip';

export interface BeatDetectionResult {
  beats: number[];      // beat timestamps in seconds (relative to BGM start)
  bpm: number;          // estimated BPM (0 if unreliable)
  confidence: number;   // 0..1
}

/**
 * Pure, unit-testable onset/beat detector over a short-time energy envelope.
 * Computes positive spectral/energy flux, adaptive local threshold, peak-picking
 * with a minimum refractory period, and median inter-onset interval BPM estimate.
 */
export function detectBeatsFromEnvelope(
  energyFrames: number[],
  frameDurSec: number,
  opts: { minIntervalSec?: number; sensitivity?: number; maxBeats?: number } = {}
): BeatDetectionResult {
  if (energyFrames.length < 8 || frameDurSec <= 0) {
    return { beats: [], bpm: 0, confidence: 0 };
  }

  const minIntervalSec = opts.minIntervalSec ?? 0.3; // <= 200 BPM
  const sensitivity = opts.sensitivity ?? 1.45;
  const maxBeats = opts.maxBeats ?? 240;

  // First-order half-wave rectified energy flux
  const flux: number[] = new Array(energyFrames.length).fill(0);
  for (let i = 1; i < energyFrames.length; i++) {
    const diff = energyFrames[i] - energyFrames[i - 1];
    flux[i] = diff > 0 ? diff : 0;
  }

  const peakFlux = flux.reduce((m, v) => (v > m ? v : m), 0);
  if (peakFlux <= 0.0008) {
    return { beats: [], bpm: 0, confidence: 0 };
  }

  // Adaptive moving window threshold (~0.7s radius)
  const winRadius = Math.max(4, Math.round(0.7 / frameDurSec));
  const minGapFrames = Math.max(1, Math.round(minIntervalSec / frameDurSec));
  const beats: number[] = [];
  let lastBeatIdx = -minGapFrames;

  for (let i = 2; i < flux.length - 1; i++) {
    const start = Math.max(0, i - winRadius);
    const end = Math.min(flux.length - 1, i + winRadius);
    let sum = 0;
    let cnt = 0;
    for (let k = start; k <= end; k++) {
      sum += flux[k];
      cnt++;
    }
    const mean = cnt > 0 ? sum / cnt : 0;
    const thresh = Math.max(peakFlux * 0.16, mean * sensitivity);

    if (
      flux[i] >= thresh &&
      flux[i] >= flux[i - 1] &&
      flux[i] >= flux[i + 1] &&
      i - lastBeatIdx >= minGapFrames
    ) {
      beats.push(Number((i * frameDurSec).toFixed(3)));
      lastBeatIdx = i;
      if (beats.length >= maxBeats) break;
    }
  }

  if (beats.length < 3) {
    return { beats, bpm: 0, confidence: beats.length > 0 ? 0.2 : 0 };
  }

  // Estimate BPM via median inter-beat interval (folded into 70..165 BPM musical range)
  const iois: number[] = [];
  for (let i = 1; i < beats.length; i++) {
    const dt = beats[i] - beats[i - 1];
    if (dt >= 0.28 && dt <= 1.5) iois.push(dt);
  }
  if (iois.length === 0) {
    return { beats, bpm: 0, confidence: 0.25 };
  }
  iois.sort((a, b) => a - b);
  const medianIoi = iois[Math.floor(iois.length / 2)];
  let bpm = 60 / medianIoi;
  while (bpm < 70 && bpm > 0) bpm *= 2;
  while (bpm > 165) bpm /= 2;

  // Consistency score from how many intervals cluster within ±18% of median
  const within = iois.filter((d) => Math.abs(d - medianIoi) <= medianIoi * 0.18).length;
  const confidence = Number(Math.max(0.15, Math.min(1, within / iois.length)).toFixed(2));

  return {
    beats,
    bpm: Math.round(bpm),
    confidence,
  };
}

/**
 * Decodes a local BGM file via Web Audio API and detects real musical beat timestamps.
 * 100% free & client-side — zero API calls.
 */
export async function detectBgmBeats(
  file: File,
  maxSeconds = 90
): Promise<BeatDetectionResult> {
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) {
    return { beats: [], bpm: 0, confidence: 0 };
  }
  const ctx = new AudioCtx();
  try {
    const raw = await file.arrayBuffer();
    const decoded = await ctx.decodeAudioData(raw);
    const sr = decoded.sampleRate;
    const limitSec = Math.min(maxSeconds, decoded.duration);
    const totalSamples = Math.floor(limitSec * sr);

    // Mix down to mono and focus slightly on punchy low-mid frequencies using a simple
    // energy envelope at 20ms hop (50 Hz resolution — sharp enough for tight beat cuts!)
    const frameDurSec = 0.02;
    const hop = Math.max(1, Math.floor(sr * frameDurSec));
    const chCount = Math.max(1, decoded.numberOfChannels);
    const channels: Float32Array[] = [];
    for (let c = 0; c < chCount; c++) {
      channels.push(decoded.getChannelData(c));
    }

    // One-pole low-pass filter (~220 Hz) to emphasize kick/bass pulse
    const rc = 1 / (2 * Math.PI * 220);
    const dt = 1 / sr;
    const alpha = dt / (rc + dt);
    let lp = 0;

    const env: number[] = [];
    for (let pos = 0; pos < totalSamples; pos += hop) {
      const end = Math.min(totalSamples, pos + hop);
      let sumSq = 0;
      let count = 0;
      for (let i = pos; i < end; i++) {
        let smp = 0;
        for (let c = 0; c < chCount; c++) smp += channels[c][i];
        smp /= chCount;
        lp = lp + alpha * (smp - lp);
        sumSq += lp * lp;
        count++;
      }
      env.push(count > 0 ? Math.sqrt(sumSq / count) : 0);
    }

    return detectBeatsFromEnvelope(env, frameDurSec);
  } catch {
    return { beats: [], bpm: 0, confidence: 0 };
  } finally {
    await ctx.close().catch(() => {});
  }
}

/**
 * Pure helper: gently snaps non-bumper clip cut durations onto the nearest BGM beat
 * so visual cuts hit right on the rhythm without destroying clip ordering or minimums.
 */
export function snapClipsToBeats(
  clips: TimelineClip[],
  beats: number[],
  bgmStartOffset = 0,
  minClipSec = 1.2,
  maxSnapShiftSec = 0.85
): { clips: TimelineClip[]; snappedCount: number } {
  if (clips.length <= 1 || beats.length < 2) {
    return { clips, snappedCount: 0 };
  }

  // Shift beats relative to bgmStartOffset
  const relBeats = beats
    .map((b) => b - bgmStartOffset)
    .filter((b) => b > 0.25)
    .sort((a, b) => a - b);

  if (relBeats.length < 2) {
    return { clips, snappedCount: 0 };
  }

  let cursor = 0;
  let snappedCount = 0;
  const out = clips.map((clip) => {
    const speed = clip.speed > 0 ? clip.speed : 1;
    const rawDur = Math.max(0.2, (clip.endTime - clip.startTime) / speed);

    if (clip.category === 'bumper') {
      cursor += rawDur;
      return clip;
    }

    const rawEnd = cursor + rawDur;
    // Find nearest beat to rawEnd
    let bestBeat = rawEnd;
    let bestDiff = Infinity;
    for (const b of relBeats) {
      const d = Math.abs(b - rawEnd);
      if (d < bestDiff) {
        bestDiff = d;
        bestBeat = b;
      }
    }

    if (bestDiff <= maxSnapShiftSec && bestDiff >= 0.04) {
      const targetSeqDur = bestBeat - cursor;
      if (targetSeqDur >= minClipSec) {
        const nextSrcEnd = Number((clip.startTime + targetSeqDur * speed).toFixed(2));
        // Only trim slightly or expand slightly safely (avoid huge jumps past original clip)
        if (nextSrcEnd <= clip.endTime + 0.05 && nextSrcEnd > clip.startTime + 0.6) {
          snappedCount++;
          cursor += (nextSrcEnd - clip.startTime) / speed;
          return { ...clip, endTime: nextSrcEnd };
        }
      }
    }

    cursor += rawDur;
    return clip;
  });

  return { clips: out, snappedCount };
}
