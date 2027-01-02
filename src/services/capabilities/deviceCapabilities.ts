import type { RenderProfileFps, RenderProfileResolution, RenderQualityProfile } from '../types';

export type ExecutionStrategy = 'cloud_ai' | 'hybrid' | 'local';

export interface RenderProfileConfig {
  id: RenderQualityProfile;
  label: string;
  resolution: RenderProfileResolution;
  fps: RenderProfileFps;
  description: string;
  recommended: boolean;
}

export interface DeviceCapabilityReport {
  detectedAt: number;
  environment: 'browser' | 'node';
  webGpuSupported: boolean;
  webCodecsSupported: boolean;
  audioContextSupported: boolean;
  mediaRecorderSupported: boolean;
  webWorkerSupported: boolean;
  deviceMemoryGb: number | null;
  cpuCores: number | null;
  storageQuotaMb: number | null;
  storageUsedMb: number | null;
  aiServerConfigured: boolean | null;
  executionStrategy: ExecutionStrategy;
  executionStrategyLabel: string;
  executionStrategyReason: string;
  recommendedRenderProfile: RenderQualityProfile;
  renderProfiles: RenderProfileConfig[];
  notes: string[];
}

export function resolveRenderProfileSettings(
  profile: RenderQualityProfile,
  capabilities?: Pick<DeviceCapabilityReport, 'deviceMemoryGb' | 'cpuCores' | 'webCodecsSupported'>
): { resolution: RenderProfileResolution; fps: RenderProfileFps } {
  const constrained =
    (capabilities?.deviceMemoryGb !== null &&
      capabilities?.deviceMemoryGb !== undefined &&
      capabilities.deviceMemoryGb < 4) ||
    (capabilities?.cpuCores !== null &&
      capabilities?.cpuCores !== undefined &&
      capabilities.cpuCores <= 2);

  switch (profile) {
    case 'fast':
      return { resolution: 720, fps: 30 };
    case 'high':
      return {
        resolution: 1080,
        fps: capabilities?.webCodecsSupported && !constrained ? 60 : 30,
      };
    case 'balanced':
    default:
      return {
        resolution: constrained ? 720 : 1080,
        fps: 30,
      };
  }
}

export function selectExecutionStrategy(args: {
  aiServerConfigured: boolean | null;
  webCodecsSupported: boolean;
  webGpuSupported: boolean;
  deviceMemoryGb: number | null;
}): {
  strategy: ExecutionStrategy;
  label: string;
  reason: string;
} {
  if (args.aiServerConfigured === true) {
    if (args.webCodecsSupported) {
      return {
        strategy: 'hybrid',
        label: 'Hybrid (AI Cloud + Engine Lokal)',
        reason:
          'Analisis kreatif & cerita dijalankan oleh AI Cloud (Gemini di server), sedangkan decoding, subtitle, audio, dan render MP4 dijalankan cepat di perangkat via WebCodecs.',
      };
    }
    return {
      strategy: 'cloud_ai',
      label: 'AI Cloud + Render Fallback',
      reason:
        'Analisis kreatif menggunakan AI Cloud (Gemini di server). Perangkat tidak mendukung WebCodecs penuh sehingga render menggunakan fallback MediaRecorder/Canvas.',
    };
  }

  return {
    strategy: 'local',
    label: 'Lokal Deterministik',
    reason:
      args.aiServerConfigured === false
        ? 'AI Server belum terkonfigurasi. Seluruh analisa berjalan secara lokal deterministik tanpa mengunduh model AI besar secara diam-diam.'
        : 'Status AI Server belum diketahui — menggunakan strategi lokal sementara.',
  };
}

/**
 * Honestly detects browser/device hardware & API capabilities without
 * downloading large local AI models or faking unsupported hardware acceleration.
 */
export async function detectDeviceCapabilities(
  aiServerConfigured: boolean | null = null
): Promise<DeviceCapabilityReport> {
  const isBrowser = typeof window !== 'undefined' && typeof navigator !== 'undefined';
  const notes: string[] = [];

  if (!isBrowser) {
    const strat = selectExecutionStrategy({
      aiServerConfigured,
      webCodecsSupported: false,
      webGpuSupported: false,
      deviceMemoryGb: null,
    });
    return {
      detectedAt: Date.now(),
      environment: 'node',
      webGpuSupported: false,
      webCodecsSupported: false,
      audioContextSupported: false,
      mediaRecorderSupported: false,
      webWorkerSupported: false,
      deviceMemoryGb: null,
      cpuCores: null,
      storageQuotaMb: null,
      storageUsedMb: null,
      aiServerConfigured,
      executionStrategy: strat.strategy,
      executionStrategyLabel: strat.label,
      executionStrategyReason: strat.reason,
      recommendedRenderProfile: 'balanced',
      renderProfiles: buildRenderProfiles(false, null, null),
      notes: ['Lingkungan non-browser terdeteksi: encoding video & WebGPU tidak tersedia di sini.'],
    };
  }

  const nav = navigator as Navigator & {
    gpu?: unknown;
    deviceMemory?: number;
    hardwareConcurrency?: number;
    storage?: { estimate?: () => Promise<{ quota?: number; usage?: number }> };
  };
  const win = window as Window & {
    VideoEncoder?: unknown;
    AudioEncoder?: unknown;
    VideoFrame?: unknown;
    OfflineAudioContext?: unknown;
    webkitOfflineAudioContext?: unknown;
    MediaRecorder?: unknown;
    Worker?: unknown;
  };

  const webGpuSupported = Boolean(nav.gpu);
  const webCodecsSupported = Boolean(win.VideoEncoder && win.AudioEncoder && win.VideoFrame);
  const audioContextSupported = Boolean(win.OfflineAudioContext || win.webkitOfflineAudioContext);
  const mediaRecorderSupported = Boolean(win.MediaRecorder);
  const webWorkerSupported = Boolean(win.Worker);
  const deviceMemoryGb = typeof nav.deviceMemory === 'number' ? nav.deviceMemory : null;
  const cpuCores = typeof nav.hardwareConcurrency === 'number' ? nav.hardwareConcurrency : null;

  let storageQuotaMb: number | null = null;
  let storageUsedMb: number | null = null;
  if (nav.storage?.estimate) {
    try {
      const est = await nav.storage.estimate();
      if (typeof est.quota === 'number') storageQuotaMb = Math.round(est.quota / (1024 * 1024));
      if (typeof est.usage === 'number') storageUsedMb = Math.round(est.usage / (1024 * 1024));
    } catch {
      // Storage estimate optional
    }
  }

  if (!webCodecsSupported) {
    notes.push('WebCodecs belum didukung browser ini — render akan beralih ke MediaRecorder (WebM/MP4).');
  }
  if (!webGpuSupported) {
    notes.push('WebGPU tidak aktif — pemrosesan grafis lokal menggunakan Canvas 2D standar.');
  }
  if (deviceMemoryGb !== null && deviceMemoryGb < 4) {
    notes.push(`Memori perangkat terbatas (~${deviceMemoryGb} GB) — profil "Cepat (720p)" direkomendasikan.`);
  }
  if (storageQuotaMb !== null && storageUsedMb !== null && storageQuotaMb - storageUsedMb < 150) {
    notes.push('Sisa ruang penyimpanan browser mulai sempit (<150 MB).');
  }

  const strat = selectExecutionStrategy({
    aiServerConfigured,
    webCodecsSupported,
    webGpuSupported,
    deviceMemoryGb,
  });

  const lowSpec = (deviceMemoryGb !== null && deviceMemoryGb < 4) || (cpuCores !== null && cpuCores <= 2);
  const recommendedRenderProfile: RenderQualityProfile = lowSpec ? 'fast' : 'balanced';

  return {
    detectedAt: Date.now(),
    environment: 'browser',
    webGpuSupported,
    webCodecsSupported,
    audioContextSupported,
    mediaRecorderSupported,
    webWorkerSupported,
    deviceMemoryGb,
    cpuCores,
    storageQuotaMb,
    storageUsedMb,
    aiServerConfigured,
    executionStrategy: strat.strategy,
    executionStrategyLabel: strat.label,
    executionStrategyReason: strat.reason,
    recommendedRenderProfile,
    renderProfiles: buildRenderProfiles(webCodecsSupported, deviceMemoryGb, cpuCores),
    notes,
  };
}

function buildRenderProfiles(
  webCodecsSupported: boolean,
  deviceMemoryGb: number | null,
  cpuCores: number | null
): RenderProfileConfig[] {
  const lowSpec = (deviceMemoryGb !== null && deviceMemoryGb < 4) || (cpuCores !== null && cpuCores <= 2);
  const can60 = webCodecsSupported && !lowSpec;
  return [
    {
      id: 'fast',
      label: 'Fast · 720p 30fps',
      resolution: 720,
      fps: 30,
      description: 'Paling cepat & ringan untuk perangkat berspesifikasi terbatas atau preview cepat.',
      recommended: lowSpec,
    },
    {
      id: 'balanced',
      label: 'Balanced · 1080p 30fps',
      resolution: 1080,
      fps: 30,
      description: 'Seimbang antara ketajaman Full HD dan kecepatan render stabil.',
      recommended: !lowSpec,
    },
    {
      id: 'high',
      label: can60 ? 'High · 1080p 60fps' : 'High · 1080p 30fps',
      resolution: 1080,
      fps: can60 ? 60 : 30,
      description: can60
        ? 'Kualitas & kehalusan gerak maksimal menggunakan WebCodecs.'
        : '1080p kualitas penuh (60fps dinonaktifkan karena batas perangkat/WebCodecs).',
      recommended: false,
    },
  ];
}
