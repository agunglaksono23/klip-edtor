import { useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  FileText,
  FolderOpen,
  Trash2,
} from 'lucide-react';
import type { CampaignBrief, SequenceProject } from '../types/clip';
import {
  composeFullCaption,
  generateSrtContent,
  getSequenceDuration,
  validateProjectAgainstBrief,
} from '../utils/briefEngine';

interface QueueViewProps {
  queue: SequenceProject[];
  brief: CampaignBrief;
  onOpenInStudio: (project: SequenceProject) => void;
  onRemoveFromQueue: (projectId: string) => void;
  onGoToStudio: () => void;
}

export function QueueView({
  queue,
  brief,
  onOpenInStudio,
  onRemoveFromQueue,
  onGoToStudio,
}: QueueViewProps) {
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const handleDownloadSrt = (proj: SequenceProject) => {
    const srt = generateSrtContent(proj.subtitles, getSequenceDuration(proj.clips));
    const blob = new Blob([srt || '1\n00:00:00,000 --> 00:00:03,000\nSubtitle kosong'], {
      type: 'text/plain;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${proj.title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.srt`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleCopyCaption = async (proj: SequenceProject) => {
    try {
      await navigator.clipboard.writeText(composeFullCaption(proj.caption, proj.hashtags));
      setCopiedId(proj.id);
      setTimeout(() => setCopiedId(null), 1600);
    } catch {
      // Ignore cleanly
    }
  };

  return (
    <main className="mx-auto w-full max-w-6xl px-4 py-8 sm:px-6">
      <div className="flex flex-col gap-3 border-b border-[#23262E] pb-6 sm:flex-row sm:items-end sm:justify-between">
        <div className="space-y-1.5">
          <h1 className="text-2xl font-bold tracking-tight text-[#F4F4F5] sm:text-3xl">
            Antrean Proyek
          </h1>
          <p className="text-sm text-[#A1A1AA]">
            Daftar draf sequence yang disimpan terhadap brief aktif:{' '}
            <span className="font-medium text-[#F4F4F5]">{brief.title}</span>.
          </p>
        </div>
        <button
          type="button"
          onClick={onGoToStudio}
          className="inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-lg border border-[#23262E] bg-[#111215] px-4 py-2 text-sm font-medium text-[#F4F4F5] hover:border-[#FF6B2C]"
        >
          Kembali ke Studio
        </button>
      </div>

      {queue.length === 0 ? (
        <div className="mt-8 rounded-xl border border-[#23262E] bg-[#111215] p-12 text-center">
          <p className="text-base font-medium text-[#F4F4F5]">Antrean masih kosong</p>
          <p className="mt-1.5 text-sm text-[#A1A1AA]">
            Simpan draf sequence dari tab &ldquo;Cek&rdquo; di Studio agar mudah dilanjutkan atau disalin caption-nya.
          </p>
        </div>
      ) : (
        <div className="mt-6 overflow-x-auto rounded-xl border border-[#23262E] bg-[#111215]">
          <table className="w-full min-w-[680px] border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-[#23262E] text-xs font-medium text-[#A1A1AA]">
                <th className="px-4 py-3">Judul Proyek</th>
                <th className="px-4 py-3">Isi Sequence</th>
                <th className="px-4 py-3">Status Brief</th>
                <th className="px-4 py-3 text-right">Aksi</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#23262E]">
              {queue.map((proj) => {
                const check = validateProjectAgainstBrief(proj, brief);
                const dur = getSequenceDuration(proj.clips);
                return (
                  <tr key={proj.id} className="hover:bg-[#181A1F]/60">
                    <td className="px-4 py-3.5">
                      <p className="font-medium text-[#F4F4F5]">{proj.title}</p>
                      <p className="mt-0.5 max-w-xs truncate text-xs text-[#A1A1AA]">
                        {proj.hookText || 'Tanpa hook'}
                      </p>
                    </td>
                    <td className="px-4 py-3.5 font-mono text-xs text-[#A1A1AA] tabular-nums">
                      {proj.clips.length} klip · {dur.toFixed(1)} dtk · {proj.aspectRatio}
                    </td>
                    <td className="px-4 py-3.5">
                      <span
                        className={`inline-flex items-center gap-1.5 text-xs font-medium tabular-nums ${
                          check.ready ? 'text-[#4ADE80]' : 'text-[#FBBF24]'
                        }`}
                      >
                        {check.ready ? (
                          <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                        ) : (
                          <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                        {check.ready ? 'Siap ACC' : `${check.passedCount}/${check.totalCount} Sesuai`}
                      </span>
                    </td>
                    <td className="px-4 py-3.5">
                      <div className="flex items-center justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => onOpenInStudio(proj)}
                          className="inline-flex items-center gap-1 rounded-md border border-[#23262E] bg-[#0A0B0D] px-2.5 py-1.5 text-xs font-medium text-[#F4F4F5] hover:border-[#FF6B2C]"
                        >
                          <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
                          Buka
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDownloadSrt(proj)}
                          className="inline-flex items-center gap-1 rounded-md border border-[#23262E] bg-[#0A0B0D] px-2.5 py-1.5 text-xs font-medium text-[#F4F4F5] hover:border-[#FF6B2C]"
                        >
                          <FileText className="h-3.5 w-3.5" aria-hidden="true" />
                          SRT
                        </button>
                        <button
                          type="button"
                          onClick={() => handleCopyCaption(proj)}
                          className="inline-flex items-center gap-1 rounded-md border border-[#23262E] bg-[#0A0B0D] px-2.5 py-1.5 text-xs font-medium text-[#F4F4F5] hover:border-[#FF6B2C]"
                        >
                          {copiedId === proj.id ? (
                            <Check className="h-3.5 w-3.5 text-[#4ADE80]" aria-hidden="true" />
                          ) : (
                            <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                          )}
                          Caption
                        </button>
                        <button
                          type="button"
                          onClick={() => onRemoveFromQueue(proj.id)}
                          aria-label={`Hapus ${proj.title}`}
                          className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[#A1A1AA] hover:text-[#F87171]"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </main>
  );
}
