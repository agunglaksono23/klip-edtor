/**
 * Extracts a compact mono 16kHz WAV audio clip from a local video File
 * to minimize Gemini API token usage and stay comfortably within free-tier quotas.
 */
export interface ExtractedAudio {
  base64: string;
  mimeType: string;
  durationSeconds: number;
  sizeBytes: number;
}

function encodeWavMono16k(samples: Float32Array, sampleRate: number): Uint8Array {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);

  const writeString = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeString(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  writeString(8, 'WAVE');
  writeString(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeString(36, 'data');
  view.setUint32(40, samples.length * 2, true);

  let offset = 44;
  for (let i = 0; i < samples.length; i++, offset += 2) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }

  return new Uint8Array(buffer);
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export async function extractCompactAudio(
  file: File,
  maxSeconds = 180
): Promise<ExtractedAudio> {
  const arrayBuffer = await file.arrayBuffer();
  const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const ctx = new AudioCtx();

  try {
    const decoded = await ctx.decodeAudioData(arrayBuffer.slice(0));
    const targetRate = 16000;
    const clippedDuration = Math.min(decoded.duration, maxSeconds);
    const frameCount = Math.max(1, Math.floor(clippedDuration * targetRate));

    const offline = new OfflineAudioContext(1, frameCount, targetRate);
    const source = offline.createBufferSource();
    source.buffer = decoded;
    source.connect(offline.destination);
    source.start(0, 0, clippedDuration);

    const rendered = await offline.startRendering();
    const wavBytes = encodeWavMono16k(rendered.getChannelData(0), targetRate);

    // Keep payload under ~12MB for reliable upload & free-tier speed
    if (wavBytes.byteLength > 12 * 1024 * 1024) {
      throw new Error('Ukuran audio terlalu besar. Gunakan video di bawah 3 menit atau isi transkrip manual.');
    }

    return {
      base64: bytesToBase64(wavBytes),
      mimeType: 'audio/wav',
      durationSeconds: decoded.duration,
      sizeBytes: wavBytes.byteLength,
    };
  } finally {
    await ctx.close().catch(() => {});
  }
}
