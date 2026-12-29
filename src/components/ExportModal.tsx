import { useEffect, useRef, useState } from 'react';
import { Check, Copy, Download, FileCode, FileText, Loader2, X } from 'lucide-react';
import type { CampaignBrief, MediaAsset, SequenceProject } from '../types/clip';
import {
  composeFullCaption,
  formatBytes,
  generateSrtContent,
  getSequenceDuration,
  validateProjectAgainstBrief,
} from '../utils/briefEngine';
import { exportSequenceToVideo, type ExportProgress, type ExportResult } from '../utils/videoExporter';

interface ExportModalProps {
  open: boolean;
  project: SequenceProject;
  assets: MediaAsset[];
  brief: CampaignBrief;
  onClose: () => void;
}

export function ExportModal({
  open,
  project,
  assets,
  brief,
  onClose,
}: ExportModalProps) {
  const [resolution, setResolution] = useState<720 | 1080>(720);
  const [exporting, setExporting] = useState(false);
  const [progress, setProgress] = useState<ExportProgress | null>(null);
  const [result, setResult] = useState<ExportResult | null>(null);
  const [resultUrl, setResultUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copiedCaption, setCopiedCaption] = useState(false);
  const cancelRef = useRef(false);
  const liveCanvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    return () => {
      cancelRef.current = true;
      if (resultUrl) URL.revokeObjectURL(resultUrl);
    };
  }, [resultUrl]);

  useEffect(() => {
    if (open) {
      setError(null);
      setProgress(null);
      if (resultUrl) {
        URL.revokeObjectURL(resultUrl);
        setResultUrl(null);
      }
      setResult(null);
    }
  }, [open]);

  if (!open) return null;

  const compliance = validateProjectAgainstBrief(project, brief);
  const totalDuration = getSequenceDuration(project.clips);

  const handleDownloadSrt = () => {
    const srt = generateSrtContent(project.subtitles, totalDuration);
    const blob = new Blob([srt || '1\n00:00:00,000 --> 00:00:03,000\nSubtitle kosong'], {
      type: 'text/plain;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${project.title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.srt`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleDownloadEdl = () => {
    const edl = {
      title: project.title,
      brief: brief.title,
      version: brief.version,
      aspectRatio: project.aspectRatio,
      totalDurationSec: Number(totalDuration.toFixed(2)),
      clips: project.clips.map((c, idx) => ({
        order: idx + 1,
        title: c.title,
        category: c.category,
        startSec: c.startTime,
        endSec: c.endTime,
        fitMode: c.fitMode,
      })),
      hookText: project.hookText,
      cta: project.ctaBannerText,
      caption: composeFullCaption(project.caption, project.hashtags),
    };
    const blob = new Blob([JSON.stringify(edl, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${project.title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-edl.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleCopyCaption = async () => {
    try {
      await navigator.clipboard.writeText(composeFullCaption(project.caption, project.hashtags));
      setCopiedCaption(true);
      setTimeout(() => setCopiedCaption(false), 1800);
    } catch {
      // Ignore cleanly
    }
  };

  const handleStartRender = async () => {
    cancelRef.current = false;
    setExporting(true);
    setError(null);
    setProgress(null);
    if (resultUrl) {
      URL.revokeObjectURL(resultUrl);
      setResultUrl(null);
    }
    setResult(null);

    try {
      const exported = await exportSequenceToVideo({
        project,
        assets,
        resolution,
        previewCanvas: liveCanvasRef.current,
        shouldCancel: () => cancelRef.current,
        onProgress: (info) => setProgress(info),
      });
      if (!cancelRef.current) {
        const url = URL.createObjectURL(exported.blob);
        setResult(exported);
        setResultUrl(url);
      }
    } catch (err) {
      if (!cancelRef.current) {
        setError(err instanceof Error ? err.message : 'Gagal merender video sequence.');
      }
    } finally {
      setExporting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="export-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/82 p-4"
    >
      <div className="w-full max-w-xl rounded-xl border border-[#232730] bg-[#111317] shadow-2xl">
        <div className="flex items-center justify-between border-b border-[#232730] px-5 py-3.5">
          <h2 id="export-modal-title" className="text-sm font-semibold text-[#F4F5F7]">
            Ekspor Video
          </h2>
          <button
            type="button"
            onClick={() => {
              cancelRef.current = true;
              onClose();
            }}
            aria-label="Tutup dialog ekspor"
            className="rounded-md p-1 text-[#A1A1AA] hover:bg-[#1F2229] hover:text-[#F4F4F5]"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="space-y-4 p-5">
          <div className="flex items-baseline justify-between gap-2">
            <p className="truncate text-sm font-semibold text-[#F4F4F5]">{project.title}</p>
            <p className="shrink-0 font-mono text-[11px] text-[#A1A1AA] tabular-nums">
              {project.clips.length} klip · {totalDuration.toFixed(1)} dtk · {project.aspectRatio}
            </p>
          </div>

          {!compliance.ready && project.clips.length > 0 && (
            <div className="rounded-lg border border-[#F59E0B]/35 bg-[#F59E0B]/10 px-3 py-2 text-xs text-[#FCD34D]">
              {compliance.totalCount - compliance.passedCount} aturan brief belum lengkap — tetap bisa dirender sebagai draf.
            </div>
          )}

          {/* Resolution selector */}
          <div className="grid grid-cols-2 gap-2">
            {([720, 1080] as const).map((res) => (
              <button
                key={res}
                type="button"
                disabled={exporting}
                onClick={() => setResolution(res)}
                className={`rounded-lg border px-3 py-2 text-left text-xs transition-colors ${
                  resolution === res
                    ? 'border-[#FF6B2C] bg-[#181A1F] text-[#F4F4F5]'
                    : 'border-[#23262E] bg-[#0A0B0D] text-[#A1A1AA] hover:text-[#F4F4F5]'
                }`}
              >
                <span className="block font-mono font-semibold tabular-nums">
                  {res === 720 ? 'HD Cepat (720p)' : 'Full HD (1080p)'}
                </span>
                <span className="mt-0.5 block text-[11px] text-[#71717A]">
                  {res === 720 ? 'Paling lancar & cepat' : 'Ukuran file lebih besar'}
                </span>
              </button>
            ))}
          </div>

          {/* Live Rendering Preview Canvas (visible while exporting so user sees real smooth frames!) */}
          <div className={exporting ? 'flex justify-center' : 'hidden'}>
            <canvas
              ref={liveCanvasRef}
              className="max-h-[240px] w-auto rounded-lg border border-[#23262E] bg-black shadow-lg"
            />
          </div>

          {exporting && progress && (
            <div className="space-y-1.5 rounded-lg bg-[#181A1F] p-3">
              <div className="flex items-center justify-between gap-2 text-xs text-[#F4F4F5]">
                <span className="inline-flex min-w-0 items-center gap-1.5 truncate">
                  <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[#FF6B2C]" aria-hidden="true" />
                  <span className="truncate">
                    Klip {progress.clipIndex}/{progress.clipCount}: {progress.currentClipTitle}
                  </span>
                </span>
                <span className="shrink-0 font-mono tabular-nums">{Math.round(progress.percent)}%</span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#272A33]">
                <div
                  className="h-full rounded-full bg-[#FF6B2C] transition-all duration-150"
                  style={{ width: `${progress.percent}%` }}
                />
              </div>
              <p className="font-mono text-[11px] text-[#A1A1AA] tabular-nums">
                {progress.elapsedSec.toFixed(1)}/{progress.totalSec.toFixed(1)} dtk · {progress.fps} fps · {formatBytes(progress.encodedBytes)}
              </p>
            </div>
          )}

          {error && (
            <p className="rounded-lg border border-[#EF4444]/40 bg-[#EF4444]/10 p-3 text-xs text-[#FCA5A5]" role="alert">
              {error}
            </p>
          )}

          {/* Built-in Export Result Video Player + Download */}
          {result && resultUrl && (
            <div className="space-y-3 rounded-lg border border-[#22C55E]/40 bg-[#132219] p-3">
              <video
                src={resultUrl}
                controls
                playsInline
                className="mx-auto max-h-[240px] w-auto rounded-md bg-black"
              />
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-medium text-[#86EFAC]">
                  Selesai · {formatBytes(result.sizeBytes)} · {result.renderedFrames} frame
                </span>
                <span className="font-mono text-[11px] text-[#A1A1AA]">
                  .{result.extension.toUpperCase()}
                </span>
              </div>
              <a
                href={resultUrl}
                download={`${project.title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.${result.extension}`}
                className="flex w-full items-center justify-center gap-2 rounded-lg bg-[#22C55E] px-4 py-2 text-xs font-semibold text-[#0A0B0D] hover:bg-[#4ADE80]"
              >
                <Download className="h-4 w-4" aria-hidden="true" />
                Unduh Video Final (.{result.extension.toUpperCase()})
              </a>
            </div>
          )}

          <div className="grid grid-cols-3 gap-2 border-t border-[#23262E] pt-3">
            <button
              type="button"
              onClick={handleDownloadSrt}
              className="inline-flex items-center justify-center gap-1 rounded-md border border-[#23262E] bg-[#181A1F] px-2 py-1.5 text-xs font-medium text-[#F4F4F5] hover:border-[#FF6B2C]"
            >
              <FileText className="h-3.5 w-3.5" aria-hidden="true" />
              .SRT
            </button>
            <button
              type="button"
              onClick={handleDownloadEdl}
              className="inline-flex items-center justify-center gap-1 rounded-md border border-[#23262E] bg-[#181A1F] px-2 py-1.5 text-xs font-medium text-[#F4F4F5] hover:border-[#FF6B2C]"
            >
              <FileCode className="h-3.5 w-3.5" aria-hidden="true" />
              EDL JSON
            </button>
            <button
              type="button"
              onClick={handleCopyCaption}
              className="inline-flex items-center justify-center gap-1 rounded-md border border-[#23262E] bg-[#181A1F] px-2 py-1.5 text-xs font-medium text-[#F4F4F5] hover:border-[#FF6B2C]"
            >
              {copiedCaption ? (
                <>
                  <Check className="h-3.5 w-3.5 text-[#4ADE80]" aria-hidden="true" />
                  Disalin
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                  Caption
                </>
              )}
            </button>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-[#23262E] px-5 py-3">
          <button
            type="button"
            onClick={() => {
              cancelRef.current = true;
              onClose();
            }}
            className="rounded-lg border border-[#23262E] px-4 py-1.5 text-xs font-medium text-[#A1A1AA] hover:text-[#F4F4F5]"
          >
            {exporting ? 'Batalkan' : 'Tutup'}
          </button>
          <button
            type="button"
            disabled={exporting || project.clips.length === 0}
            onClick={handleStartRender}
            className="inline-flex items-center gap-2 rounded-lg bg-[#FF6B2C] px-4 py-1.5 text-xs font-semibold text-[#0A0B0D] hover:bg-[#FF824D] disabled:opacity-45"
          >
            {exporting ? 'Merender...' : resultUrl ? 'Render Ulang' : 'Mulai Render'}
          </button>
        </div>
      </div>
    </div>
  );
}
