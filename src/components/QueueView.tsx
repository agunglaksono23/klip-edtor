import { useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  CopyPlus,
  Download,
  FilePlus2,
  FileText,
  FolderOpen,
  Layers,
  Pencil,
  Trash2,
} from 'lucide-react';
import type { CampaignBrief, MediaAsset, SequenceProject } from '../types/clip';
import {
  composeFullCaption,
  generateSrtContent,
  getSequenceDuration,
  validateProjectAgainstBrief,
} from '../utils/briefEngine';
import { buildBatchCaptionPackText, downloadTextFile } from '../utils/exportExtras';

interface QueueViewProps {
  queue: SequenceProject[];
  brief: CampaignBrief;
  allBriefs?: CampaignBrief[];
  assets?: MediaAsset[];
  activeProjectId?: string;
  hasActiveClips?: boolean;
  onNewProject?: () => void;
  onDuplicateDraft?: (project: SequenceProject) => void;
  onRenameDraft?: (projectId: string, newTitle: string) => void;
  onGenerateBatch?: (count: number) => void;
  onOpenInStudio: (project: SequenceProject) => void;
  onRemoveFromQueue: (projectId: string) => void;
  onGoToStudio: () => void;
}

export function QueueView({
  queue,
  brief,
  allBriefs,
  assets,
  activeProjectId,
  hasActiveClips,
  onNewProject,
  onDuplicateDraft,
  onRenameDraft,
  onGenerateBatch,
  onOpenInStudio,
  onRemoveFromQueue,
  onGoToStudio,
}: QueueViewProps) {
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [batchCount, setBatchCount] = useState<number>(4);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftTitle, setDraftTitle] = useState<string>('');
  const loadedAssetIds = new Set((assets ?? []).map((a) => a.id));
  const hasAssetCheck = Array.isArray(assets);

  const commitRename = (projectId: string) => {
    const clean = draftTitle.trim();
    if (clean && onRenameDraft) onRenameDraft(projectId, clean);
    setEditingId(null);
  };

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
      <div className="flex flex-col gap-3 border-b border-[#232730] pb-6 sm:flex-row sm:items-end sm:justify-between">
        <div className="space-y-1.5">
          <h1 className="text-2xl font-bold tracking-tight text-[#F4F5F7] sm:text-3xl">
            Draft & Antrean
          </h1>
          <p className="text-sm text-[#9CA3B0]">
            Simpan banyak versi edit, ganti nama, duplikat, atau buat proyek baru tanpa kehilangan bahan video yang sudah diunggah.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {onNewProject && (
            <button
              type="button"
              onClick={onNewProject}
              className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#232730] bg-[#181B21] px-3 py-2 text-xs font-semibold text-[#F4F5F7] hover:border-[#FF5A1F]"
            >
              <FilePlus2 className="h-3.5 w-3.5 text-[#FF5A1F]" aria-hidden="true" />
              Buat Proyek Baru
            </button>
          )}
          {onGenerateBatch && (
            <div className="flex items-center gap-1 rounded-lg border border-[#232730] bg-[#111317] p-1">
              <select
                aria-label="Jumlah variasi batch"
                value={batchCount}
                onChange={(e) => setBatchCount(Number(e.target.value))}
                className="rounded bg-[#0B0C0E] px-2 py-1 text-xs font-medium text-[#F4F5F7] focus:outline-none"
              >
                <option value={3}>3 Varian</option>
                <option value={4}>4 Varian</option>
                <option value={5}>5 Varian</option>
              </select>
              <button
                type="button"
                disabled={!hasActiveClips}
                onClick={() => onGenerateBatch(batchCount)}
                title={
                  hasActiveClips
                    ? 'Buat variasi hook, gaya, dan cut window otomatis dari proyek aktif'
                    : 'Muat minimal 1 video di Studio dulu'
                }
                className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-md bg-[#FF5A1F] px-3 py-1 text-xs font-semibold text-[#0B0C0E] hover:bg-[#FF7340] disabled:opacity-45"
              >
                <Layers className="h-3.5 w-3.5" aria-hidden="true" />
                Buat Batch
              </button>
            </div>
          )}
          {queue.length > 0 && (
            <button
              type="button"
              onClick={() =>
                downloadTextFile(
                  'klipsiap-paket-caption-batch.txt',
                  buildBatchCaptionPackText(queue, allBriefs ?? [brief])
                )
              }
              className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#232730] bg-[#111317] px-3 py-2 text-xs font-medium text-[#F4F5F7] hover:border-[#FF5A1F]"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              Paket .TXT
            </button>
          )}
          <button
            type="button"
            onClick={onGoToStudio}
            className="inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-lg border border-[#232730] bg-[#111317] px-4 py-2 text-sm font-medium text-[#F4F5F7] hover:border-[#FF5A1F]"
          >
            Kembali ke Studio
          </button>
        </div>
      </div>

      {queue.length === 0 ? (
        <div className="mt-8 rounded-xl border border-[#232730] bg-[#111317] p-12 text-center">
          <p className="text-base font-medium text-[#F4F5F7]">Belum ada draft tersimpan</p>
          <p className="mt-1.5 text-sm text-[#9CA3B0]">
            Klik tombol <strong className="text-[#F4F5F7]">Simpan Draft</strong> di bar atas Studio untuk menyimpan versi editmu kapan saja.
          </p>
        </div>
      ) : (
        <div className="mt-6 overflow-x-auto rounded-xl border border-[#232730] bg-[#111317]">
          <table className="w-full min-w-[680px] border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-[#232730] text-xs font-medium text-[#9CA3B0]">
                <th className="px-4 py-3">Judul Draft</th>
                <th className="px-4 py-3">Isi Sequence</th>
                <th className="px-4 py-3">Status Brief</th>
                <th className="px-4 py-3 text-right">Aksi</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#232730]">
              {queue.map((proj) => {
                const projBrief =
                  allBriefs?.find((b) => b.id === proj.briefId) ?? brief;
                const check = validateProjectAgainstBrief(proj, projBrief);
                const dur = getSequenceDuration(proj.clips);
                const missingMediaCount = hasAssetCheck
                  ? proj.clips.filter((c) => !loadedAssetIds.has(c.assetId)).length
                  : 0;
                const isActive = activeProjectId === proj.id;
                const isEditing = editingId === proj.id;
                return (
                  <tr
                    key={proj.id}
                    className={isActive ? 'bg-[#1D1614]/60' : 'hover:bg-[#181B21]/70'}
                  >
                    <td className="px-4 py-3.5">
                      {isEditing ? (
                        <div className="flex items-center gap-1.5">
                          <input
                            autoFocus
                            type="text"
                            value={draftTitle}
                            onChange={(e) => setDraftTitle(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') commitRename(proj.id);
                              if (e.key === 'Escape') setEditingId(null);
                            }}
                            onBlur={() => commitRename(proj.id)}
                            className="w-56 rounded border border-[#FF5A1F] bg-[#0B0C0E] px-2 py-1 text-xs text-[#F4F5F7] focus:outline-none"
                          />
                        </div>
                      ) : (
                        <div className="flex items-center gap-2">
                          <p className="font-medium text-[#F4F5F7]">{proj.title}</p>
                          {isActive && (
                            <span className="rounded bg-[#FF5A1F]/20 px-1.5 py-0.5 font-mono text-[9.5px] font-semibold text-[#FFB094]">
                              Aktif
                            </span>
                          )}
                          {onRenameDraft && (
                            <button
                              type="button"
                              onClick={() => {
                                setDraftTitle(proj.title);
                                setEditingId(proj.id);
                              }}
                              aria-label={`Ubah nama ${proj.title}`}
                              className="text-[#6E7685] hover:text-[#F4F5F7]"
                            >
                              <Pencil className="h-3 w-3" aria-hidden="true" />
                            </button>
                          )}
                        </div>
                      )}
                      <p className="mt-0.5 max-w-xs truncate text-xs text-[#9CA3B0]">
                        {proj.hookText || 'Tanpa hook'}
                      </p>
                      <p className="mt-0.5 text-[10.5px] text-[#6E7685]">
                        Brief: {projBrief.title} · {proj.subtitles.length} subtitle
                      </p>
                      {missingMediaCount > 0 && (
                        <p className="mt-1 inline-flex items-center gap-1 text-[10.5px] text-[#F59E0B]">
                          <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden="true" />
                          {missingMediaCount} file video belum dimuat ulang di sesi ini
                        </p>
                      )}
                    </td>
                    <td className="px-4 py-3.5 font-mono text-xs text-[#9CA3B0] tabular-nums">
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
                      <div className="flex items-center justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() => onOpenInStudio(proj)}
                          className="inline-flex items-center gap-1 rounded-md border border-[#232730] bg-[#0B0C0E] px-2.5 py-1.5 text-xs font-medium text-[#F4F5F7] hover:border-[#FF5A1F]"
                        >
                          <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
                          Buka
                        </button>
                        {onDuplicateDraft && (
                          <button
                            type="button"
                            onClick={() => onDuplicateDraft(proj)}
                            title="Duplikat draft ini"
                            aria-label={`Duplikat ${proj.title}`}
                            className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-[#232730] bg-[#0B0C0E] text-[#9CA3B0] hover:border-[#FF5A1F] hover:text-[#F4F5F7]"
                          >
                            <CopyPlus className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handleDownloadSrt(proj)}
                          className="inline-flex items-center gap-1 rounded-md border border-[#232730] bg-[#0B0C0E] px-2 py-1.5 text-xs font-medium text-[#F4F5F7] hover:border-[#FF5A1F]"
                        >
                          <FileText className="h-3.5 w-3.5" aria-hidden="true" />
                          SRT
                        </button>
                        <button
                          type="button"
                          onClick={() => handleCopyCaption(proj)}
                          className="inline-flex items-center gap-1 rounded-md border border-[#232730] bg-[#0B0C0E] px-2 py-1.5 text-xs font-medium text-[#F4F5F7] hover:border-[#FF5A1F]"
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
                          className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[#9CA3B0] hover:text-[#F87171]"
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

