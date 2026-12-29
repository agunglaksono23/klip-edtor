import type { TimelineClip } from '../types/clip';

export interface SpeechInterval {
  start: number;
  end: number;
}

export interface SpeechDetectionOptions {
  /** Minimum RMS amplitude (0..1) considered speech. Default auto-adapts from peak. */
  threshold?: number;
  /** Minimum consecutive silence duration (sec) before splitting. */
  minSilenceSec?: number;
  /** Minimum speech segment duration (sec) to keep. */
  minSpeechSec?: number;
  /** Padding (sec) kept before and after each speech segment. */
  padSec?: number;
}

/**
 * Pure, unit-testable RMS silence stripper.
 * Groups active RMS frames into speech intervals, removing silences >= minSilenceSec
 * while preserving natural lead-in/lead-out padding.
 */
export function computeActiveSpeechIntervals(
  rmsValues: number[],
  frameDurSec: number,
  opts: SpeechDetectionOptions = {}
): SpeechInterval[] {
  if (rmsValues.length === 0 || frameDurSec <= 0) return [];

  const peak = rmsValues.reduce((m, v) => (v > m ? v : m), 0);
  if (peak <= 0.002) return [];

  const threshold =
    typeof opts.threshold === 'number'
      ? Math.max(0.001, opts.threshold)
      : Math.max(0.012, Math.min(0.06, peak * 0.14));
  const minSilenceSec = opts.minSilenceSec ?? 0.45;
  const minSpeechSec = opts.minSpeechSec ?? 0.35;
  const padSec = opts.padSec ?? 0.08;
  const totalSec = rmsValues.length * frameDurSec;

  const raw: SpeechInterval[] = [];
  let segStart: number | null = null;
  let lastActiveIdx = -1;

  for (let i = 0; i < rmsValues.length; i++) {
    const active = rmsValues[i] >= threshold;
    if (active) {
      if (segStart === null) {
        segStart = i * frameDurSec;
      }
      lastActiveIdx = i;
    } else if (segStart !== null) {
      const silentDur = (i - lastActiveIdx) * frameDurSec;
      if (silentDur >= minSilenceSec) {
        const end = Math.min(totalSec, (lastActiveIdx + 1) * frameDurSec);
        if (end - segStart >= minSpeechSec) {
          raw.push({
            start: Math.max(0, segStart - padSec),
            end: Math.min(totalSec, end + padSec),
          });
        }
        segStart = null;
        lastActiveIdx = -1;
      }
    }
  }

  if (segStart !== null && lastActiveIdx >= 0) {
    const end = Math.min(totalSec, (lastActiveIdx + 1) * frameDurSec);
    if (end - segStart >= minSpeechSec) {
      raw.push({
        start: Math.max(0, segStart - padSec),
        end: Math.min(totalSec, end + padSec),
      });
    }
  }

  // Merge overlapping padded intervals
  const merged: SpeechInterval[] = [];
  for (const seg of raw) {
    const prev = merged[merged.length - 1];
    if (prev && seg.start <= prev.end + 0.05) {
      prev.end = Math.max(prev.end, seg.end);
    } else {
      merged.push({
        start: Number(seg.start.toFixed(2)),
        end: Number(seg.end.toFixed(2)),
      });
    }
  }

  return merged;
}

/**
 * Pure helper: splits a timeline clip into tight jump-cut segments based on
 * relative speech intervals detected inside [clip.startTime, clip.endTime].
 */
export function splitClipBySpeechIntervals(
  clip: TimelineClip,
  relativeIntervals: SpeechInterval[],
  minClipSec = 0.45
): TimelineClip[] {
  const valid = relativeIntervals
    .map((iv) => ({
      start: Number(Math.max(clip.startTime, clip.startTime + iv.start).toFixed(2)),
      end: Number(Math.min(clip.endTime, clip.startTime + iv.end).toFixed(2)),
    }))
    .filter((iv) => iv.end - iv.start >= minClipSec);

  if (valid.length === 0) return [clip];

  return valid.map((iv, idx) => ({
    ...clip,
    id: idx === 0 ? clip.id : `tclip-cut-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 5)}`,
    startTime: iv.start,
    endTime: iv.end,
    title: valid.length > 1 ? `${clip.title.slice(0, 34)} (${idx + 1})` : clip.title,
  }));
}

/**
 * Encodes mono Float32 PCM samples into a lightweight 16-bit PCM WAV Blob.
 */
export function encodeWav16kMono(samples: Float32Array, sampleRate = 16000): Blob {
  const bytesPerSample = 2;
  const dataSize = samples.length * bytesPerSample;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * bytesPerSample, true);
  view.setUint16(32, bytesPerSample, true);
  view.setUint16(34, 16, true); // 16-bit
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
    offset += 2;
  }

  return new Blob([buffer], { type: 'audio/wav' });
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

async function decodeFileAudioBuffer(file: File): Promise<AudioBuffer> {
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const ctx = new AudioCtx();
  try {
    const raw = await file.arrayBuffer();
    return await ctx.decodeAudioData(raw);
  } catch {
    throw new Error(
      'File ini tidak memiliki trek suara yang bisa dibaca browser (atau format audio tidak didukung).'
    );
  } finally {
    await ctx.close().catch(() => {});
  }
}

/**
 * Extracts up to `maxSeconds` of audio from a local video/audio file,
 * automatically adjusting sample rate (16 kHz / 12 kHz / 8 kHz mono WAV)
 * so encoded base64 ALWAYS stays safely under Vercel's 4.5 MB serverless body limit!
 */
export async function extractAudioWav16kBase64(
  file: File,
  maxSeconds = 120
): Promise<{
  base64: string;
  mimeType: 'audio/wav';
  durationSec: number;
  sizeBytes: number;
  sampleRate: number;
}> {
  const decoded = await decodeFileAudioBuffer(file);
  const rawDur = Math.max(0.5, decoded.duration);
  const durationSec = Math.min(maxSeconds, rawDur);

  // Target <= 2.6 MB raw WAV (~3.47 MB base64, comfortably below 4.5 MB limit)
  const MAX_RAW_BYTES = 2_600_000;
  let targetRate = 16000;
  if (durationSec * 16000 * 2 > MAX_RAW_BYTES) {
    targetRate = 12000;
  }
  if (durationSec * targetRate * 2 > MAX_RAW_BYTES) {
    targetRate = 8000;
  }
  const safeDuration = Math.min(
    durationSec,
    Math.max(1, (MAX_RAW_BYTES - 44) / (targetRate * 2))
  );
  const frameCount = Math.ceil(safeDuration * targetRate);

  const offline = new OfflineAudioContext(1, frameCount, targetRate);
  const source = offline.createBufferSource();
  source.buffer = decoded;
  source.connect(offline.destination);
  source.start(0, 0, safeDuration);

  const rendered = await offline.startRendering();
  const pcm = rendered.getChannelData(0);
  const wavBlob = encodeWav16kMono(pcm, targetRate);
  const wavBuffer = await wavBlob.arrayBuffer();

  return {
    base64: arrayBufferToBase64(wavBuffer),
    mimeType: 'audio/wav',
    durationSec: safeDuration,
    sizeBytes: wavBlob.size,
    sampleRate: targetRate,
  };
}

/**
 * Scans [clipStart, clipEnd] inside a local media file using 50 ms RMS windows
 * and returns relative speech intervals plus how many seconds of dead air can be cut.
 */
export async function detectClipSilenceIntervals(
  file: File,
  clipStart: number,
  clipEnd: number,
  opts: SpeechDetectionOptions = {}
): Promise<{ intervals: SpeechInterval[]; savedSec: number; totalSec: number }> {
  const decoded = await decodeFileAudioBuffer(file);
  const sr = decoded.sampleRate;
  const safeStart = Math.max(0, Math.min(decoded.duration, clipStart));
  const safeEnd = Math.max(safeStart, Math.min(decoded.duration, clipEnd));
  const totalSec = Math.max(0, safeEnd - safeStart);

  if (totalSec < 1) {
    return { intervals: [{ start: 0, end: totalSec }], savedSec: 0, totalSec };
  }

  const startSample = Math.floor(safeStart * sr);
  const endSample = Math.floor(safeEnd * sr);
  const windowSec = 0.05; // 50 ms RMS frame
  const windowSize = Math.max(1, Math.floor(sr * windowSec));
  const chCount = decoded.numberOfChannels;
  const channels: Float32Array[] = [];
  for (let c = 0; c < chCount; c++) {
    channels.push(decoded.getChannelData(c));
  }

  const rmsValues: number[] = [];
  for (let pos = startSample; pos < endSample; pos += windowSize) {
    const limit = Math.min(endSample, pos + windowSize);
    let sumSq = 0;
    let count = 0;
    for (let i = pos; i < limit; i += 2) {
      let sample = 0;
      for (let c = 0; c < chCount; c++) {
        sample += channels[c][i];
      }
      sample /= chCount;
      sumSq += sample * sample;
      count++;
    }
    rmsValues.push(count > 0 ? Math.sqrt(sumSq / count) : 0);
  }

  const intervals = computeActiveSpeechIntervals(rmsValues, windowSec, opts);
  const keptSec = intervals.reduce((acc, iv) => acc + Math.max(0, iv.end - iv.start), 0);
  const savedSec = intervals.length > 0 ? Math.max(0, Number((totalSec - keptSec).toFixed(1))) : 0;

  return { intervals, savedSec, totalSec };
}
