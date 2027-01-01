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

  // Guard against videos with a continuous loud music bed / soundtrack (e.g. trailers/films)
  // so RMS cutting does not slice through quiet dialogue or dramatic pauses.
  // Use the 10th percentile (p10) rather than p20 so dense speech with brief pauses
  // (>80% active) is not misclassified as a continuous music bed.
  const sorted = [...rmsValues].sort((a, b) => a - b);
  const p10 = sorted[Math.floor(sorted.length * 0.1)] ?? 0;
  if (typeof opts.threshold !== 'number' && (p10 > 0.045 || p10 > peak * 0.28)) {
    return [];
  }

  const threshold =
    typeof opts.threshold === 'number'
      ? Math.max(0.001, opts.threshold)
      : Math.max(0.012, Math.min(0.06, Math.max(p10 * 2.1, peak * 0.14)));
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

const decodedAudioCache = new WeakMap<File, Promise<AudioBuffer>>();

async function decodeFileAudioBuffer(file: File): Promise<AudioBuffer> {
  const cached = decodedAudioCache.get(file);
  if (cached) return cached;

  const promise = (async () => {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new AudioCtx();
    try {
      const raw = await file.arrayBuffer();
      return await ctx.decodeAudioData(raw);
    } catch {
      decodedAudioCache.delete(file);
      throw new Error(
        'File ini tidak memiliki trek suara yang bisa dibaca browser (atau format audio tidak didukung).'
      );
    } finally {
      await ctx.close().catch(() => {});
    }
  })();

  decodedAudioCache.set(file, promise);
  return promise;
}

/**
 * Lightweight speech-clarity pre-filter inside OfflineAudioContext:
 * - High-pass 110 Hz suppresses low-end BGM rumble / bass boom
 * - Gentle +3.5 dB peaking boost at 2.6 kHz lifts Indonesian consonants (s/t/k/p/f)
 * - Soft headroom gain avoids clipping loud reactions
 */
function createSpeechClarityChain(offline: OfflineAudioContext): AudioNode {
  const hp = offline.createBiquadFilter();
  hp.type = 'highpass';
  hp.frequency.value = 110;
  hp.Q.value = 0.7;

  const presence = offline.createBiquadFilter();
  presence.type = 'peaking';
  presence.frequency.value = 2600;
  presence.Q.value = 0.9;
  presence.gain.value = 3.5;

  const headroom = offline.createGain();
  headroom.gain.value = 0.9;

  hp.connect(presence);
  presence.connect(headroom);
  headroom.connect(offline.destination);
  return hp;
}

/**
 * Extracts up to `maxSeconds` of audio from a local video/audio file
 * (optionally sliced to `[startSec, endSec]`), preferring crisp 16 kHz mono WAV
 * so Indonesian speech stays accurate while staying under server body limits.
 */
export async function extractAudioWav16kBase64(
  file: File,
  maxSeconds = 120,
  sliceStartSec = 0,
  sliceEndSec?: number
): Promise<{
  base64: string;
  mimeType: 'audio/wav';
  durationSec: number;
  sizeBytes: number;
  sampleRate: number;
}> {
  const decoded = await decodeFileAudioBuffer(file);
  const rawDur = Math.max(0.5, decoded.duration);
  const start = Math.max(0, Math.min(rawDur - 0.1, sliceStartSec));
  const end =
    typeof sliceEndSec === 'number' && sliceEndSec > start
      ? Math.min(rawDur, sliceEndSec)
      : rawDur;
  const durationSec = Math.min(maxSeconds, Math.max(0.5, end - start));

  // Keep WAV <= 2.9 MB (~3.86 MB base64) so clips up to ~90s stay crisp at 16 kHz mono
  const MAX_RAW_BYTES = 2_900_000;
  let targetRate = 16000;
  if (durationSec * 16000 * 2 > MAX_RAW_BYTES) {
    targetRate = 12000;
  }
  const safeDuration = Math.min(
    durationSec,
    Math.max(1, (MAX_RAW_BYTES - 44) / (targetRate * 2))
  );
  const frameCount = Math.ceil(safeDuration * targetRate);

  const offline = new OfflineAudioContext(1, frameCount, targetRate);
  const source = offline.createBufferSource();
  source.buffer = decoded;
  const inputNode = createSpeechClarityChain(offline);
  source.connect(inputNode);
  source.start(0, start, safeDuration);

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

export interface RawTimedSubtitle {
  start: number;
  end: number;
  text: string;
  highlightWord?: string;
}

/**
 * Pure helper: shifts per-clip subtitle timestamps into sequence timeline coordinates
 * while clamping safely inside [offsetSec, maxEndSec] and skipping tiny slivers.
 */
export function offsetSubtitleSegments(
  rows: RawTimedSubtitle[],
  offsetSec: number,
  maxEndSec: number,
  speed = 1
): RawTimedSubtitle[] {
  const safeSpeed = speed > 0 ? speed : 1;
  const out: RawTimedSubtitle[] = [];
  for (const row of rows) {
    const text = String(row.text ?? '').trim();
    if (!text) continue;
    const rawStart = Number(row.start);
    const rawEnd = Number(row.end);
    if (!Number.isFinite(rawStart) || !Number.isFinite(rawEnd)) continue;
    const s = Math.max(offsetSec, offsetSec + Math.max(0, rawStart) / safeSpeed);
    const e = Math.min(maxEndSec, offsetSec + Math.max(0, rawEnd) / safeSpeed);
    if (e - s <= 0.14) continue;
    out.push({
      start: Number(s.toFixed(2)),
      end: Number(e.toFixed(2)),
      text,
      ...(row.highlightWord ? { highlightWord: String(row.highlightWord).trim() } : {}),
    });
  }
  return out.sort((a, b) => a.start - b.start);
}

/**
 * Pure helper: slices a full-asset transcript to [clipStart, clipEnd] FIRST (dropping rows
 * completely outside the clip and trimming edge crossings cleanly without piling pre-cut words
 * at offset 0), then maps surviving rows into sequence coordinates [seqStart, seqEnd].
 */
export function sliceAndOffsetSubtitles(
  rows: RawTimedSubtitle[],
  clipStart: number,
  clipEnd: number,
  seqStart: number,
  seqEnd: number,
  speed = 1
): RawTimedSubtitle[] {
  const safeSpeed = speed > 0 ? speed : 1;
  const out: RawTimedSubtitle[] = [];
  for (const row of rows) {
    const text = String(row.text ?? '').trim();
    if (!text) continue;
    const rawStart = Number(row.start);
    const rawEnd = Number(row.end);
    if (!Number.isFinite(rawStart) || !Number.isFinite(rawEnd)) continue;
    // Drop lines whose midpoint or majority falls outside [clipStart, clipEnd]
    const overlapStart = Math.max(clipStart, rawStart);
    const overlapEnd = Math.min(clipEnd, rawEnd);
    const rowDur = Math.max(0.01, rawEnd - rawStart);
    const overlapDur = overlapEnd - overlapStart;
    if (overlapDur <= 0.14 || overlapDur / rowDur < 0.35) continue;

    const s = Math.max(seqStart, seqStart + (overlapStart - clipStart) / safeSpeed);
    const e = Math.min(seqEnd, seqStart + (overlapEnd - clipStart) / safeSpeed);
    if (e - s <= 0.14) continue;
    out.push({
      start: Number(s.toFixed(2)),
      end: Number(e.toFixed(2)),
      text,
      ...(row.highlightWord ? { highlightWord: String(row.highlightWord).trim() } : {}),
    });
  }
  return out.sort((a, b) => a.start - b.start);
}

/**
 * Pure helper: formats pre-transcribed timestamped dialogue into a compact hint
 * for Gemini Vision Director so cuts align cleanly with sentence/punchline boundaries.
 */
export function formatTranscriptHintFromSubtitles(
  entries: Array<{ assetName: string; rows: RawTimedSubtitle[] }>,
  maxChars = 1900
): string {
  const lines: string[] = [];
  for (const entry of entries) {
    const cleanName = entry.assetName.replace(/\.[^/.]+$/, '').slice(0, 28);
    for (const r of entry.rows) {
      const s = Math.max(0, r.start).toFixed(1);
      const e = Math.max(0, r.end).toFixed(1);
      lines.push(`[${cleanName} ${s}s-${e}s] ${r.text.trim()}`);
      if (lines.join('\n').length >= maxChars) {
        return lines.join('\n').slice(0, maxChars);
      }
    }
  }
  return lines.join('\n').slice(0, maxChars);
}

/**
 * Extracts ONE clip window [clipStart, clipEnd] as crisp mono WAV (16 kHz <= 45s)
 * so chunked per-clip transcription works reliably even when total project files exceed 200 MB.
 */
export async function extractSingleClipAudioWavBase64(
  file: File,
  clipStart: number,
  clipEnd: number,
  maxSeconds = 45
): Promise<{
  base64: string;
  mimeType: 'audio/wav';
  durationSec: number;
  sizeBytes: number;
  sampleRate: number;
}> {
  return extractAudioWav16kBase64(file, maxSeconds, clipStart, clipEnd);
}

/**
 * Extracts and concatenates the EXACT active timeline sequence audio
 * (respecting clip order, in/out trim points, and clip speed!) into one
 * mono WAV so AI subtitles match the edited video 1:1.
 */
export async function extractClipSequenceAudioWavBase64(
  clips: TimelineClip[],
  assets: Array<{ id: string; file: File }>,
  maxTotalSeconds = 95
): Promise<{
  base64: string;
  mimeType: 'audio/wav';
  durationSec: number;
  sizeBytes: number;
  sampleRate: number;
}> {
  const nonBumper = clips.filter((c) => c.category !== 'bumper');
  const targetClips = nonBumper.length > 0 ? nonBumper : clips;
  if (targetClips.length === 0) {
    throw new Error('Timeline masih kosong.');
  }

  const assetMap = new Map(assets.map((a) => [a.id, a]));
  const decodedCache = new Map<string, AudioBuffer>();

  // Calculate total effective timeline duration
  const totalTimelineSec = targetClips.reduce(
    (acc, c) => acc + Math.max(0.1, (c.endTime - c.startTime) / (c.speed || 1)),
    0
  );
  const durationSec = Math.min(maxTotalSeconds, Math.max(0.5, totalTimelineSec));

  // Keep WAV <= 2.9 MB (~3.86 MB base64) so clips stay crisp at 16 kHz mono instead of degrading to 8 kHz
  const MAX_RAW_BYTES = 2_900_000;
  let targetRate = 16000;
  if (durationSec * 16000 * 2 > MAX_RAW_BYTES) {
    targetRate = 12000;
  }
  const safeDuration = Math.min(
    durationSec,
    Math.max(0.5, (MAX_RAW_BYTES - 44) / (targetRate * 2))
  );
  const frameCount = Math.max(1, Math.ceil(safeDuration * targetRate));
  const offline = new OfflineAudioContext(1, frameCount, targetRate);
  const clarityBus = createSpeechClarityChain(offline);

  let cursor = 0;
  let scheduledAny = false;
  for (const clip of targetClips) {
    if (cursor >= safeDuration - 0.05) break;
    const asset = assetMap.get(clip.assetId);
    if (!asset) continue;

    let buf = decodedCache.get(asset.id);
    if (!buf) {
      try {
        buf = await decodeFileAudioBuffer(asset.file);
        decodedCache.set(asset.id, buf);
      } catch {
        // Skip silent/unreadable clips cleanly while keeping timeline cursor aligned
        const eff = Math.max(0.1, (clip.endTime - clip.startTime) / (clip.speed || 1));
        cursor += eff;
        continue;
      }
    }

    const speed = clip.speed > 0 ? clip.speed : 1;
    const clipStart = Math.max(0, Math.min(buf.duration - 0.05, clip.startTime));
    const clipEnd = Math.max(clipStart + 0.05, Math.min(buf.duration, clip.endTime));
    const srcDur = clipEnd - clipStart;
    const effDur = srcDur / speed;
    const writeDur = Math.min(effDur, safeDuration - cursor);
    if (writeDur <= 0.05) break;

    const src = offline.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = speed;
    const gain = offline.createGain();
    gain.gain.value = Math.max(0, Math.min(1, clip.volume));
    src.connect(gain);
    gain.connect(clarityBus);
    src.start(cursor, clipStart, writeDur * speed);
    scheduledAny = true;
    cursor += effDur;
  }

  if (!scheduledAny) {
    throw new Error('Tidak ada klip dengan trek audio yang bisa diekstrak dari timeline.');
  }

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

/**
 * Pure loudness normalization helper (approximating TikTok/Reels -14 LUFS target).
 * Given RMS samples of speech/content, returns a safe makeup gain multiplier [0.4..2.4].
 */
export function computeLoudnessMakeupGain(
  rmsValues: number[],
  targetDbfs = -14,
  maxBoostGain = 2.4,
  minGain = 0.45
): number {
  const active = rmsValues.filter((v) => v > 0.008);
  if (active.length === 0) return 1;
  const meanSq = active.reduce((acc, v) => acc + v * v, 0) / active.length;
  const rms = Math.sqrt(meanSq);
  if (rms <= 0.001) return 1;
  const currentDbfs = 20 * Math.log10(rms);
  const diffDb = targetDbfs - currentDbfs;
  const rawGain = Math.pow(10, diffDb / 20);
  return Number(Math.max(minGain, Math.min(maxBoostGain, rawGain)).toFixed(3));
}

/**
 * Measures a local audio/video clip slice and computes its recommended makeup gain
 * to align loudness near -14 dBFS without clipping (paired with DynamicsCompressorNode).
 */
export async function measureClipLoudnessGain(
  file: File,
  clipStart: number,
  clipEnd: number,
  targetDbfs = -14
): Promise<number> {
  try {
    const decoded = await decodeFileAudioBuffer(file);
    const sr = decoded.sampleRate;
    const s = Math.max(0, Math.min(decoded.duration, clipStart));
    const e = Math.max(s, Math.min(decoded.duration, clipEnd));
    if (e - s < 0.25) return 1;
    const startIdx = Math.floor(s * sr);
    const endIdx = Math.floor(e * sr);
    const win = Math.max(1, Math.floor(sr * 0.1));
    const chCount = decoded.numberOfChannels;
    const channels: Float32Array[] = [];
    for (let c = 0; c < chCount; c++) channels.push(decoded.getChannelData(c));
    const rmsList: number[] = [];
    for (let pos = startIdx; pos < endIdx; pos += win) {
      const lim = Math.min(endIdx, pos + win);
      let sum = 0;
      let n = 0;
      for (let i = pos; i < lim; i += 4) {
        let smp = 0;
        for (let c = 0; c < chCount; c++) smp += channels[c][i];
        smp /= chCount;
        sum += smp * smp;
        n++;
      }
      if (n > 0) rmsList.push(Math.sqrt(sum / n));
    }
    return computeLoudnessMakeupGain(rmsList, targetDbfs);
  } catch {
    return 1;
  }
}

