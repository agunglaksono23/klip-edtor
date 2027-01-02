import { useEffect, useRef, useState } from 'react';
import { Check, Copy, Download, FileCode, FileText, Image as ImageIcon, Loader2, X } from 'lucide-react';
import type { CampaignBrief, MediaAsset, SequenceProject } from '../types/clip';
import {
  composeFullCaption,
  formatBytes,
  generateSrtContent,
  getCanvasDimensions,
  getSequenceDuration,
  runPreExportQualityChecks,
  validateProjectAgainstBrief,
} from '../utils/briefEngine';
import {
  exportSequenceToVideo,
  isMp4RecordingSupported,
  type ExportFormatPreference,
  type ExportProgress,
  type ExportResult,
} from '../utils/videoExporter';
import {
  exportSequenceWebCodecsMp4,
  isWebCodecsMp4Supported,
} from '../utils/webCodecsExporter';
import {
  buildCaptionPackText,
  downloadTextFile,
  slugifyFilename,
} from '../utils/exportExtras';
import { captureBestCoverFrame } from '../utils/localSmartAnalyzer';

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
  const [resolution, setResolution] = useState<720 | 1080>(1080);
  const [fps, setFps] = useState<30 | 60>(30);
  const [format, setFormat] = useState<ExportFormatPreference>('auto');
  const [normalizeLoudness, setNormalizeLoudness] = useState(true);
  const [webCodecsReady, setWebCodecsReady] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [progress, setProgress] = useState<ExportProgress | null>(null);
  const [result, setResult] = useState<ExportResult | null>(null);
  const [resultUrl, setResultUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copiedCaption, setCopiedCaption] = useState(false);
  const [generatingCover, setGeneratingCover] = useState(false);
  const cancelRef = useRef(false);
  const liveCanvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    const d = getCanvasDimensions(project.aspectRatio, resolution);
    isWebCodecsMp4Supported(d.width, d.height).then((ok) => {
      if (alive) setWebCodecsReady(ok);
    });
    return () => {
      alive = false;
    };
  }, [open, project.aspectRatio, resolution]);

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
  const qcItems = runPreExportQualityChecks(project, brief);
  const qcIssues = qcItems.filter((item) => item.status !== 'ok');
  const totalDuration = getSequenceDuration(project.clips);
  const dims720 = getCanvasDimensions(project.aspectRatio, 720);
  const dims1080 = getCanvasDimensions(project.aspectRatio, 1080);
  const mp4Supported = isMp4RecordingSupported();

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
        zoom: c.zoom,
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

  const handleDownloadTxtPack = () => {
    const content = buildCaptionPackText(project, brief);
    downloadTextFile(`${slugifyFilename(project.title)}-caption.txt`, content);
  };

  const handleDownloadCover = async () => {
    if (project.clips.length === 0) return;
    setError(null);
    setGeneratingCover(true);
    try {
      const cover = await captureBestCoverFrame(project, assets, 720);
      if (!cover) {
        setError('Belum bisa mengambil frame cover dari video ini.');
        return;
      }
      const url = URL.createObjectURL(cover.blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${slugifyFilename(project.title)}-cover.jpg`;
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      setError('Gagal membuat cover JPG.');
    } finally {
      setGeneratingCover(false);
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
      let exported: ExportResult | null = null;
      let webCodecsFallbackReason: string | null = null;
      const tryWebCodecs = format !== 'webm' && webCodecsReady;

      if (tryWebCodecs) {
        try {
          exported = await exportSequenceWebCodecsMp4({
            project,
            assets,
            resolution,
            fps,
            normalizeLoudness,
            previewCanvas: liveCanvasRef.current,
            shouldCancel: () => cancelRef.current,
            onProgress: (info) => setProgress(info),
          });
        } catch (wcErr) {
          if (cancelRef.current || (wcErr instanceof Error && wcErr.message === 'EXPORT_CANCELLED')) {
            return;
          }
          // Graceful fallback to MediaRecorder if codec rejected at runtime
          const msg = wcErr instanceof Error ? wcErr.message : '';
          if (msg !== 'WEBCODECS_UNSUPPORTED') {
            setProgress(null);
            webCodecsFallbackReason =
              'Engine WebCodecs gagal di perangkat ini, otomatis beralih ke perekam standar browser.';
          } else {
            webCodecsFallbackReason =
              'Codec H.264/AAC WebCodecs tidak tersedia di browser ini, otomatis beralih ke perekam standar browser.';
          }
          exported = null;
        }
      }

      if (!exported && !cancelRef.current) {
        exported = await exportSequenceToVideo({
          project,
          assets,
          resolution,
          fps,
          format,
          normalizeLoudness,
          previewCanvas: liveCanvasRef.current,
          shouldCancel: () => cancelRef.current,
          onProgress: (info) => setProgress(info),
        });
        if (webCodecsFallbackReason) {
          exported = {
            ...exported,
            fallbackNotice: [webCodecsFallbackReason, exported.fallbackNotice]
              .filter(Boolean)
              .join(' '),
          };
        }
      }

      if (exported && !cancelRef.current) {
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
            className="rounded-md p-1 text-[#9CA3B0] hover:bg-[#181B21] hover:text-[#F4F5F7]"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="space-y-4 p-5">
          <div className="flex items-baseline justify-between gap-2">
            <p className="truncate text-sm font-semibold text-[#F4F5F7]">{project.title}</p>
            <p className="shrink-0 font-mono text-[11px] text-[#9CA3B0] tabular-nums">
              {project.clips.length} klip · {totalDuration.toFixed(1)} dtk · {project.aspectRatio}
            </p>
          </div>

          {!compliance.ready && project.clips.length > 0 && (
            <div className="rounded-lg border border-[#F59E0B]/35 bg-[#1D160B] px-3 py-2 text-xs text-[#FCD34D]">
              {compliance.totalCount - compliance.passedCount} aturan brief belum lengkap — tetap bisa dirender sebagai draf.
            </div>
          )}

          {project.clips.length > 0 && qcItems.length > 0 && (
            <div
              data-testid="pre-export-qc"
              className="space-y-1 rounded-lg border border-[#232730] bg-[#0B0C0E] px-3 py-2"
            >
              <div className="flex items-center justify-between text-[11px]">
                <span className="font-semibold text-[#F4F5F7]">QC Otomatis Sebelum Ekspor</span>
                <span className={qcIssues.length === 0 ? 'text-[#4ADE80]' : 'text-[#FCD34D]'}>
                  {qcIssues.length === 0
                    ? 'Semua aman'
                    : `${qcIssues.length} perlu dicek`}
                </span>
              </div>
              <div className="grid gap-1 pt-0.5 sm:grid-cols-2">
                {qcItems.map((item) => (
                  <div
                    key={item.id}
                    title={item.detail}
                    className={`flex items-start gap-1.5 text-[11px] leading-snug ${
                      item.status === 'error'
                        ? 'text-[#FCA5A5]'
                        : item.status === 'warn'
                          ? 'text-[#FCD34D]'
                          : 'text-[#86EFAC]'
                    }`}
                  >
                    <span className="shrink-0 font-mono">
                      {item.status === 'error' ? '!' : item.status === 'warn' ? '•' : '✓'}
                    </span>
                    <span>{item.label}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Resolution selector with exact pixel dimensions */}
          <div className="grid grid-cols-2 gap-2">
            {([720, 1080] as const).map((res) => {
              const d = res === 720 ? dims720 : dims1080;
              return (
                <button
                  key={res}
                  type="button"
                  disabled={exporting}
                  onClick={() => setResolution(res)}
                  className={`rounded-lg border px-3 py-2 text-left text-xs transition-colors ${
                    resolution === res
                      ? 'border-[#FF5A1F] bg-[#181B21] text-[#F4F5F7]'
                      : 'border-[#232730] bg-[#0B0C0E] text-[#9CA3B0] hover:text-[#F4F5F7]'
                  }`}
                >
                  <span className="block font-mono font-semibold tabular-nums">
                    {res === 720 ? 'HD 720p' : 'Full HD 1080p'} · {d.width}×{d.height}
                  </span>
                  <span className="mt-0.5 block text-[11px] text-[#6E7685]">
                    {res === 720 ? 'Ringan (6 Mbps · AAC 192k)' : 'Standar Upload Pro (12–16 Mbps)'}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Frame rate selector */}
          <div className="flex items-center justify-between gap-2 text-[11px]">
            <span className="text-[#9CA3B0]">Frame Rate</span>
            <div className="flex gap-1.5">
              {([30, 60] as const).map((rate) => (
                <button
                  key={rate}
                  type="button"
                  disabled={exporting}
                  onClick={() => setFps(rate)}
                  className={`rounded-md border px-2.5 py-1 font-mono text-[11px] font-semibold transition-colors ${
                    fps === rate
                      ? 'border-[#FF5A1F] bg-[#181B21] text-[#F4F5F7]'
                      : 'border-[#232730] bg-[#0B0C0E] text-[#9CA3B0] hover:text-[#F4F5F7]'
                  }`}
                >
                  {rate} fps
                </button>
              ))}
            </div>
          </div>

          {/* Output format selector */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[11px]">
              <span className="text-[#9CA3B0]">Format File</span>
              <span className="text-[#6E7685]">
                {webCodecsReady
                  ? 'Engine WebCodecs MP4 (frame-by-frame) aktif'
                  : mp4Supported
                    ? 'MP4 H.264 didukung browser ini'
                    : 'Browser ini pakai fallback WebM otomatis'}
              </span>
            </div>
            <div className="grid grid-cols-3 gap-2">
              <button
                type="button"
                disabled={exporting}
                onClick={() => setFormat('auto')}
                className={`rounded-lg border px-2.5 py-1.5 text-left text-xs transition-colors ${
                  format === 'auto'
                    ? 'border-[#FF5A1F] bg-[#181B21] text-[#F4F5F7]'
                    : 'border-[#232730] bg-[#0B0C0E] text-[#9CA3B0] hover:text-[#F4F5F7]'
                }`}
              >
                <span className="block font-mono font-semibold">Auto</span>
                <span className="text-[10px] text-[#6E7685]">
                  {webCodecsReady ? 'WebCodecs MP4' : mp4Supported ? 'Prioritas MP4' : 'WebM'}
                </span>
              </button>
              <button
                type="button"
                disabled={exporting}
                onClick={() => setFormat('mp4')}
                className={`rounded-lg border px-2.5 py-1.5 text-left text-xs transition-colors ${
                  format === 'mp4'
                    ? 'border-[#FF5A1F] bg-[#181B21] text-[#F4F5F7]'
                    : 'border-[#232730] bg-[#0B0C0E] text-[#9CA3B0] hover:text-[#F4F5F7]'
                }`}
              >
                <span className="block font-mono font-semibold">MP4</span>
                <span className="text-[10px] text-[#6E7685]">
                  {webCodecsReady ? 'H.264/AAC' : mp4Supported ? 'H.264' : 'Auto WebM'}
                </span>
              </button>
              <button
                type="button"
                disabled={exporting}
                onClick={() => setFormat('webm')}
                className={`rounded-lg border px-2.5 py-1.5 text-left text-xs transition-colors ${
                  format === 'webm'
                    ? 'border-[#FF5A1F] bg-[#181B21] text-[#F4F5F7]'
                    : 'border-[#232730] bg-[#0B0C0E] text-[#9CA3B0] hover:text-[#F4F5F7]'
                }`}
              >
                <span className="block font-mono font-semibold">WebM</span>
                <span className="text-[10px] text-[#6E7685]">VP9/VP8</span>
              </button>
            </div>
            <label className="flex cursor-pointer items-center gap-2 pt-1 text-[11px] text-[#9CA3B0]">
              <input
                type="checkbox"
                checked={normalizeLoudness}
                disabled={exporting}
                onChange={(e) => setNormalizeLoudness(e.target.checked)}
                className="accent-[#FF5A1F]"
              />
              Mastering vokal + sidechain ducking BGM + limiter (-14 dBFS · AAC 192k)
            </label>
          </div>

          {/* Live Rendering Preview Canvas (visible while exporting so user sees real smooth frames!) */}
          <div className={exporting ? 'flex justify-center' : 'hidden'}>
            <canvas
              ref={liveCanvasRef}
              className="max-h-[240px] w-auto rounded-lg border border-[#232730] bg-black shadow-lg"
            />
          </div>

          {exporting && progress && (
            <div className="space-y-1.5 rounded-lg bg-[#181B21] p-3">
              <div className="flex items-center justify-between gap-2 text-xs text-[#F4F5F7]">
                <span className="inline-flex min-w-0 items-center gap-1.5 truncate">
                  <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[#FF5A1F]" aria-hidden="true" />
                  <span className="truncate">
                    Klip {progress.clipIndex}/{progress.clipCount}: {progress.currentClipTitle}
                  </span>
                </span>
                <span className="shrink-0 font-mono tabular-nums">{Math.round(progress.percent)}%</span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#232730]">
                <div
                  className="h-full rounded-full bg-[#FF5A1F] transition-all duration-150"
                  style={{ width: `${progress.percent}%` }}
                />
              </div>
              <p className="font-mono text-[11px] text-[#9CA3B0] tabular-nums">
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
              {result.fallbackNotice && (
                <p className="text-[11px] text-[#FCD34D]">{result.fallbackNotice}</p>
              )}
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-medium text-[#86EFAC]">
                  Selesai · {result.width}×{result.height} · {formatBytes(result.sizeBytes)} · {result.renderedFrames} frame
                </span>
                <span className="font-mono text-[11px] text-[#9CA3B0]">
                  {result.engine === 'webcodecs' ? 'WebCodecs · ' : ''}.{result.extension.toUpperCase()}
                </span>
              </div>
              <a
                href={resultUrl}
                download={`${project.title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.${result.extension}`}
                className="flex w-full items-center justify-center gap-2 rounded-lg bg-[#22C55E] px-4 py-2 text-xs font-semibold text-[#0B0C0E] hover:bg-[#4ADE80]"
              >
                <Download className="h-4 w-4" aria-hidden="true" />
                Unduh Video Final (.{result.extension.toUpperCase()})
              </a>
            </div>
          )}

          <div className="grid grid-cols-5 gap-1.5 border-t border-[#232730] pt-3">
            <button
              type="button"
              disabled={generatingCover || project.clips.length === 0}
              onClick={handleDownloadCover}
              title="Pilih otomatis frame paling tajam & terang sebagai cover"
              className="inline-flex items-center justify-center gap-1 rounded-md border border-[#232730] bg-[#181B21] px-2 py-1.5 text-[11px] font-medium text-[#F4F5F7] hover:border-[#FF5A1F] disabled:opacity-45"
            >
              {generatingCover ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-[#FF5A1F]" aria-hidden="true" />
              ) : (
                <ImageIcon className="h-3.5 w-3.5 text-[#FFD93D]" aria-hidden="true" />
              )}
              Cover
            </button>
            <button
              type="button"
              onClick={handleDownloadSrt}
              className="inline-flex items-center justify-center gap-1 rounded-md border border-[#232730] bg-[#181B21] px-2 py-1.5 text-[11px] font-medium text-[#F4F5F7] hover:border-[#FF5A1F]"
            >
              <FileText className="h-3.5 w-3.5" aria-hidden="true" />
              .SRT
            </button>
            <button
              type="button"
              onClick={handleDownloadTxtPack}
              className="inline-flex items-center justify-center gap-1 rounded-md border border-[#232730] bg-[#181B21] px-2 py-1.5 text-[11px] font-medium text-[#F4F5F7] hover:border-[#FF5A1F]"
            >
              <FileText className="h-3.5 w-3.5" aria-hidden="true" />
              .TXT
            </button>
            <button
              type="button"
              onClick={handleDownloadEdl}
              className="inline-flex items-center justify-center gap-1 rounded-md border border-[#232730] bg-[#181B21] px-2 py-1.5 text-[11px] font-medium text-[#F4F5F7] hover:border-[#FF5A1F]"
            >
              <FileCode className="h-3.5 w-3.5" aria-hidden="true" />
              EDL
            </button>
            <button
              type="button"
              onClick={handleCopyCaption}
              className="inline-flex items-center justify-center gap-1 rounded-md border border-[#232730] bg-[#181B21] px-2 py-1.5 text-[11px] font-medium text-[#F4F5F7] hover:border-[#FF5A1F]"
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

        <div className="flex items-center justify-end gap-2 border-t border-[#232730] px-5 py-3">
          <button
            type="button"
            onClick={() => {
              cancelRef.current = true;
              onClose();
            }}
            className="rounded-lg border border-[#232730] px-4 py-1.5 text-xs font-medium text-[#9CA3B0] hover:text-[#F4F5F7]"
          >
            {exporting ? 'Batalkan' : 'Tutup'}
          </button>
          <button
            type="button"
            disabled={exporting || project.clips.length === 0}
            onClick={handleStartRender}
            className="inline-flex items-center gap-2 rounded-lg bg-[#FF5A1F] px-4 py-1.5 text-xs font-semibold text-[#0B0C0E] hover:bg-[#FF7340] disabled:opacity-45"
          >
            {exporting ? 'Merender...' : resultUrl ? 'Render Ulang' : 'Mulai Render'}
          </button>
        </div>
      </div>
    </div>
  );
}
