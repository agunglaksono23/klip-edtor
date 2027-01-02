import { scoreFrameQuality } from '../../utils/localSmartAnalyzer';
import type { RenderedMediaInspection } from '../types';

/**
 * Inspects actual container magic bytes so WebM is never falsely labeled as MP4.
 */
export async function detectContainerFormat(
  blob: Blob
): Promise<'mp4' | 'webm' | 'unknown'> {
  if (!blob || blob.size < 8) return 'unknown';
  try {
    const header = new Uint8Array(await blob.slice(0, 32).arrayBuffer());
    // WebM / Matroska EBML header: 1A 45 DF A3
    if (
      header[0] === 0x1a &&
      header[1] === 0x45 &&
      header[2] === 0xdf &&
      header[3] === 0xa3
    ) {
      return 'webm';
    }
    // MP4 / QuickTime ISO BMFF: bytes 4..7 == 'ftyp'
    if (
      header[4] === 0x66 &&
      header[5] === 0x74 &&
      header[6] === 0x79 &&
      header[7] === 0x70
    ) {
      return 'mp4';
    }
  } catch {
    return 'unknown';
  }
  const type = (blob.type || '').toLowerCase();
  if (type.includes('mp4')) return 'mp4';
  if (type.includes('webm')) return 'webm';
  return 'unknown';
}

function waitElEvent(el: HTMLVideoElement, ev: string, timeoutMs = 4000): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      el.removeEventListener(ev, onOk);
      el.removeEventListener('error', onErr);
      resolve(ok);
    };
    const onOk = () => finish(true);
    const onErr = () => finish(false);
    const timer = setTimeout(() => finish(false), timeoutMs);
    el.addEventListener(ev, onOk, { once: true });
    el.addEventListener('error', onErr, { once: true });
  });
}

function computeFrameMeanDiff(a: Uint8ClampedArray, b: Uint8ClampedArray): number {
  if (a.length !== b.length || a.length < 16) return 100;
  let diff = 0;
  let n = 0;
  for (let i = 0; i < a.length; i += 16) {
    diff += Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
    n += 3;
  }
  return n > 0 ? diff / n : 100;
}

/**
 * Actually inspects the rendered video Blob: verifies container header,
 * duration/dimensions via <video>, samples rendered frames for black/blur/freeze
 * defects, and decodes rendered audio for peak clipping, loudness RMS, and silence.
 */
export async function inspectRenderedVideoBlob(
  blob: Blob,
  opts: {
    expectedExtension: 'mp4' | 'webm';
    expectedDurationSec: number;
    expectedWidth: number;
    expectedHeight: number;
    sampleFramesForAi?: boolean;
    maxSampledFrames?: number;
  }
): Promise<RenderedMediaInspection> {
  const errors: string[] = [];
  const warnings: string[] = [];
  const containerFormat = await detectContainerFormat(blob);
  const extensionMatchesContainer =
    containerFormat === 'unknown' ? false : containerFormat === opts.expectedExtension;

  if (blob.size < 1024) {
    errors.push('File hasil render terlalu kecil/kosong (< 1 KB).');
  }
  if (containerFormat !== 'unknown' && !extensionMatchesContainer) {
    errors.push(
      `Format kontainer asli (${containerFormat.toUpperCase()}) tidak cocok dengan ekstensi (.${opts.expectedExtension}).`
    );
  }

  const inspection: RenderedMediaInspection = {
    verified: false,
    containerFormat,
    mimeType: blob.type || '',
    extensionMatchesContainer,
    fileSizeBytes: blob.size,
    measuredDurationSec: null,
    expectedDurationSec: opts.expectedDurationSec,
    durationDeltaSec: null,
    measuredWidth: null,
    measuredHeight: null,
    expectedWidth: opts.expectedWidth,
    expectedHeight: opts.expectedHeight,
    playableInBrowser: false,
    blackFrameRatio: null,
    avgSharpness: null,
    avgLuminance: null,
    freezeFrameDetected: null,
    sampledFrameCount: 0,
    sampledFramesBase64: [],
    audioVerified: false,
    audioPeak: null,
    audioRmsDb: null,
    audioClippingRatio: null,
    audioSilenceRatio: null,
    errors,
    warnings,
  };

  if (typeof document === 'undefined' || typeof URL === 'undefined' || blob.size < 1024) {
    if (errors.length === 0) {
      warnings.push('Inspeksi frame/audio video tidak tersedia di environment non-browser.');
    }
    return inspection;
  }

  // 1. Visual & metadata inspection via real rendered Blob playback element
  const blobUrl = URL.createObjectURL(blob);
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.src = blobUrl;

  try {
    const loaded = await waitElEvent(video, 'loadeddata', 6000);
    if (!loaded || video.videoWidth === 0 || video.videoHeight === 0) {
      errors.push('Video hasil render gagal didecode oleh browser.');
    } else {
      inspection.playableInBrowser = true;
      inspection.measuredWidth = video.videoWidth;
      inspection.measuredHeight = video.videoHeight;
      if (Number.isFinite(video.duration) && video.duration > 0) {
        inspection.measuredDurationSec = Number(video.duration.toFixed(2));
        inspection.durationDeltaSec = Number(
          Math.abs(video.duration - opts.expectedDurationSec).toFixed(2)
        );
        if (inspection.durationDeltaSec > Math.max(1.5, opts.expectedDurationSec * 0.12)) {
          warnings.push(
            `Durasi render (${video.duration.toFixed(1)}s) berbeda cukup jauh dari target timeline (${opts.expectedDurationSec.toFixed(1)}s).`
          );
        }
      }
      if (
        video.videoWidth !== opts.expectedWidth ||
        video.videoHeight !== opts.expectedHeight
      ) {
        warnings.push(
          `Resolusi render (${video.videoWidth}x${video.videoHeight}) berbeda dari target (${opts.expectedWidth}x${opts.expectedHeight}).`
        );
      }

      // Sample real rendered frames across duration
      const targetDur = inspection.measuredDurationSec ?? opts.expectedDurationSec;
      const frameCount = Math.max(4, Math.min(opts.maxSampledFrames ?? 10, Math.ceil(targetDur / 3.5)));
      const probeW = 160;
      const probeH = Math.max(90, Math.round((probeW * video.videoHeight) / video.videoWidth));
      const probeCanvas = document.createElement('canvas');
      probeCanvas.width = probeW;
      probeCanvas.height = probeH;
      const probeCtx = probeCanvas.getContext('2d', { willReadFrequently: true });

      const aiCanvas = opts.sampleFramesForAi ? document.createElement('canvas') : null;
      const aiW = 480;
      const aiH = Math.max(270, Math.round((aiW * video.videoHeight) / video.videoWidth));
      if (aiCanvas) {
        aiCanvas.width = aiW;
        aiCanvas.height = aiH;
      }
      const aiCtx = aiCanvas?.getContext('2d') ?? null;

      if (probeCtx && targetDur > 0.3) {
        let blackCount = 0;
        let lumSum = 0;
        let sharpSum = 0;
        let freezeHits = 0;
        let prevPixels: Uint8ClampedArray | null = null;
        const sampledB64: string[] = [];

        for (let i = 0; i < frameCount; i++) {
          const frac = (i + 0.5) / frameCount;
          const ts = Math.max(0.05, Math.min(Math.max(0.05, targetDur - 0.12), targetDur * frac));
          try {
            video.currentTime = ts;
            await waitElEvent(video, 'seeked', 2200);
          } catch {
            continue;
          }
          probeCtx.drawImage(video, 0, 0, probeW, probeH);
          const img = probeCtx.getImageData(0, 0, probeW, probeH);
          let frameLum = 0;
          const pxCount = probeW * probeH;
          for (let p = 0; p < img.data.length; p += 4) {
            frameLum += 0.299 * img.data[p] + 0.587 * img.data[p + 1] + 0.114 * img.data[p + 2];
          }
          const meanLum = frameLum / pxCount;
          lumSum += meanLum;
          if (meanLum < 10) blackCount++;
          sharpSum += scoreFrameQuality(img.data, probeW, probeH);

          if (prevPixels) {
            const diff = computeFrameMeanDiff(prevPixels, img.data);
            if (diff < 0.8 && meanLum >= 10) freezeHits++;
          }
          prevPixels = new Uint8ClampedArray(img.data);
          inspection.sampledFrameCount++;

          if (aiCanvas && aiCtx && sampledB64.length < 8) {
            aiCtx.drawImage(video, 0, 0, aiW, aiH);
            const dataUrl = aiCanvas.toDataURL('image/jpeg', 0.68);
            const b64 = dataUrl.split(',')[1];
            if (b64) sampledB64.push(b64);
          }
        }

        if (inspection.sampledFrameCount > 0) {
          inspection.blackFrameRatio = Number((blackCount / inspection.sampledFrameCount).toFixed(2));
          inspection.avgLuminance = Number((lumSum / inspection.sampledFrameCount).toFixed(1));
          inspection.avgSharpness = Number((sharpSum / inspection.sampledFrameCount).toFixed(2));
          inspection.freezeFrameDetected =
            inspection.sampledFrameCount >= 4 && freezeHits >= Math.ceil((inspection.sampledFrameCount - 1) * 0.65);
          inspection.sampledFramesBase64 = sampledB64;

          if (inspection.blackFrameRatio >= 0.4) {
            errors.push(`Banyak frame hitam terdeteksi pada hasil render (${Math.round(inspection.blackFrameRatio * 100)}%).`);
          } else if (inspection.blackFrameRatio >= 0.2) {
            warnings.push(`Sebagian frame terlihat sangat gelap/hitam (${Math.round(inspection.blackFrameRatio * 100)}%).`);
          }
          if (inspection.freezeFrameDetected) {
            warnings.push('Beberapa frame berurutan terlihat identik/beku.');
          }
        }
      }
    }
  } finally {
    video.pause();
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(blobUrl);
  }

  // 2. Real rendered audio inspection (peak clipping, RMS loudness, dead-air silence)
  const AudioCtx =
    typeof window !== 'undefined'
      ? window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
      : undefined;
  if (AudioCtx && blob.size <= 160 * 1024 * 1024) {
    const audioCtx = new AudioCtx();
    try {
      const ab = await blob.arrayBuffer();
      const buf = await audioCtx.decodeAudioData(ab);
      const chCount = Math.max(1, buf.numberOfChannels);
      const len = buf.length;
      if (len > 0) {
        let sumSq = 0;
        let peak = 0;
        let clipped = 0;
        let silentSamples = 0;
        let counted = 0;
        const step = Math.max(1, Math.floor(len / 120_000));
        const channels: Float32Array[] = [];
        for (let c = 0; c < chCount; c++) channels.push(buf.getChannelData(c));

        for (let i = 0; i < len; i += step) {
          let mono = 0;
          for (let c = 0; c < chCount; c++) mono += channels[c][i];
          mono /= chCount;
          const abs = Math.abs(mono);
          if (abs > peak) peak = abs;
          if (abs >= 0.992) clipped++;
          if (abs < 0.004) silentSamples++;
          sumSq += mono * mono;
          counted++;
        }

        if (counted > 0) {
          const rms = Math.sqrt(sumSq / counted);
          const rmsDb = rms > 0.00001 ? 20 * Math.log10(rms) : -96;
          inspection.audioVerified = true;
          inspection.audioPeak = Number(peak.toFixed(3));
          inspection.audioRmsDb = Number(rmsDb.toFixed(1));
          inspection.audioClippingRatio = Number((clipped / counted).toFixed(4));
          inspection.audioSilenceRatio = Number((silentSamples / counted).toFixed(2));

          if (inspection.audioClippingRatio > 0.005) {
            warnings.push(`Clipping audio terdeteksi (${(inspection.audioClippingRatio * 100).toFixed(2)}% sampel mencapai puncak).`);
          }
          if (inspection.audioSilenceRatio >= 0.85) {
            warnings.push('Audio hasil render hampir seluruhnya hening.');
          } else if (rmsDb < -30) {
            warnings.push(`Volume rata-rata hasil render terlalu pelan (${rmsDb.toFixed(1)} dBFS).`);
          }
        }
      }
    } catch {
      warnings.push('Track audio hasil render tidak dapat didecode untuk verifikasi clipping/RMS.');
    } finally {
      await audioCtx.close().catch(() => {});
    }
  }

  inspection.verified = errors.length === 0 && inspection.playableInBrowser;
  return inspection;
}
