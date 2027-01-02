import type { MediaAsset, SequenceProject } from '../../types/clip';
import { getCanvasDimensions, getSequenceDuration } from '../../utils/briefEngine';
import { exportSequenceToVideo, type ExportProgress, type ExportResult } from '../../utils/videoExporter';
import {
  exportSequenceWebCodecsMp4,
  isWebCodecsMp4Supported,
} from '../../utils/webCodecsExporter';
import { inspectRenderedVideoBlob } from './renderValidator';
import type {
  RenderExecutionResult,
  RenderProfileFps,
  RenderProfileResolution,
} from '../types';

export interface RenderPipelineOptions {
  resolution?: RenderProfileResolution;
  fps?: RenderProfileFps;
  normalizeLoudness?: boolean;
  sampleFramesForAi?: boolean;
  previewCanvas?: HTMLCanvasElement | null;
  signal?: AbortSignal;
  onProgress?: (progress: ExportProgress, engine: 'webcodecs' | 'mediarecorder') => void;
}

/**
 * Engine 07 entry point: runs deterministic WebCodecs MP4 export when supported,
 * gracefully falls back to MediaRecorder (never mislabeling WebM as MP4), and
 * always validates the finalized Blob before reporting success.
 */
export async function executeValidatedRender(
  project: SequenceProject,
  assets: MediaAsset[],
  opts: RenderPipelineOptions = {}
): Promise<RenderExecutionResult> {
  const resolution: RenderProfileResolution = opts.resolution ?? 1080;
  const fps: RenderProfileFps = opts.fps ?? 30;
  const normalizeLoudness = opts.normalizeLoudness ?? true;
  const dims = getCanvasDimensions(project.aspectRatio, resolution);
  const expectedDurationSec = Math.max(0.5, getSequenceDuration(project.clips));
  const shouldCancel = () => Boolean(opts.signal?.aborted);
  const t0 = performance.now();

  let rawResult: ExportResult | null = null;
  let usedEngine: 'webcodecs' | 'mediarecorder' = 'mediarecorder';

  const canWebCodecs = await isWebCodecsMp4Supported(dims.width, dims.height).catch(() => false);
  let fallbackNotice: string | undefined;

  if (canWebCodecs) {
    try {
      rawResult = await exportSequenceWebCodecsMp4({
        project,
        assets,
        resolution,
        fps,
        normalizeLoudness,
        previewCanvas: opts.previewCanvas ?? null,
        shouldCancel,
        onProgress: (p) => opts.onProgress?.(p, 'webcodecs'),
      });
      usedEngine = rawResult.engine ?? 'webcodecs';
    } catch (err) {
      if (shouldCancel()) {
        const abortErr = new Error('Render dibatalkan.');
        abortErr.name = 'AbortError';
        throw abortErr;
      }
      fallbackNotice = `WebCodecs gagal (${err instanceof Error ? err.message.slice(0, 80) : 'error'}) — beralih ke MediaRecorder.`;
      rawResult = null;
    }
  }

  let finalRaw: ExportResult;
  if (rawResult) {
    finalRaw = rawResult;
  } else {
    if (shouldCancel()) {
      const abortErr = new Error('Render dibatalkan.');
      abortErr.name = 'AbortError';
      throw abortErr;
    }
    const mrResult = await exportSequenceToVideo({
      project,
      assets,
      resolution,
      fps,
      format: 'auto',
      normalizeLoudness,
      shouldCancel,
      onProgress: (p) => opts.onProgress?.(p, 'mediarecorder'),
    });
    usedEngine = mrResult.engine ?? 'mediarecorder';
    finalRaw = fallbackNotice
      ? {
          ...mrResult,
          fallbackNotice: mrResult.fallbackNotice
            ? `${fallbackNotice} ${mrResult.fallbackNotice}`
            : fallbackNotice,
        }
      : mrResult;
  }

  if (shouldCancel()) {
    const abortErr = new Error('Render dibatalkan.');
    abortErr.name = 'AbortError';
    throw abortErr;
  }

  const inspection = await inspectRenderedVideoBlob(finalRaw.blob, {
    expectedExtension: finalRaw.extension,
    expectedDurationSec,
    expectedWidth: dims.width,
    expectedHeight: dims.height,
    sampleFramesForAi: opts.sampleFramesForAi ?? true,
    maxSampledFrames: 6,
  });

  // Never falsely label a WebM container as MP4
  const trueExtension: 'mp4' | 'webm' =
    inspection.containerFormat === 'webm'
      ? 'webm'
      : inspection.containerFormat === 'mp4'
        ? 'mp4'
        : finalRaw.extension;

  return {
    blob: finalRaw.blob,
    extension: trueExtension,
    mimeType: finalRaw.mimeType,
    engine: usedEngine,
    durationSec: inspection.measuredDurationSec ?? finalRaw.durationSec,
    sizeBytes: finalRaw.sizeBytes,
    renderedFrames: finalRaw.renderedFrames,
    width: inspection.measuredWidth ?? finalRaw.width,
    height: inspection.measuredHeight ?? finalRaw.height,
    fps,
    renderTimeMs: Math.round(performance.now() - t0),
    fallbackNotice: finalRaw.fallbackNotice,
    inspection,
  };
}
