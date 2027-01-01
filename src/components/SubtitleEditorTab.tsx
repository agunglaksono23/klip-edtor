import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AudioLines,
  Copy,
  FileUp,
  Loader2,
  Play,
  Plus,
  Scissors,
  Search,
  Trash2,
} from 'lucide-react';
import type {
  CaptionStyle,
  OverlayFontId,
  SequenceProject,
  SubtitleSegment,
  SubtitleSize,
} from '../types/clip';
import {
  autoAssignHighlightWords,
  OVERLAY_FONT_LIST,
  removeFillerWordsFromSubtitles,
  shiftSubtitles,
} from '../utils/overlayStyles';

interface SubtitleEditorTabProps {
  project: SequenceProject;
  isExtractingAudio: boolean;
  analyzeStatus: string | null;
  analyzeError: string | null;
  selectedSubtitleId?: string | null;
  subtitleFocusNonce?: number;
  getCurrentPlayhead: () => number;
  onSelectSubtitle?: (subId: string | null) => void;
  onSeekToTime?: (seqTime: number) => void;
  onAutoSubtitleFromAudio: () => void;
  onImportSrt: (rawText: string) => { count: number };
  onChunkSubtitles: () => number;
  onUpdateProject: (patch: Partial<SequenceProject>) => void;
}

const CAPTION_PRESETS: Array<{ id: CaptionStyle; label: string; sampleClass: string }> = [
  { id: 'bold-pop', label: 'Hormozi', sampleClass: 'font-black text-[#FFD93D]' },
  { id: 'karaoke-amber', label: 'Karaoke', sampleClass: 'font-bold text-[#FF5A1F]' },
  { id: 'box-highlight', label: 'Kotak', sampleClass: 'rounded bg-black px-1.5 py-0.5 text-white' },
  { id: 'clean-editorial', label: 'Bersih', sampleClass: 'font-semibold text-white' },
];

const SIZE_OPTIONS: Array<{ id: SubtitleSize; label: string }> = [
  { id: 'sm', label: 'S' },
  { id: 'md', label: 'M' },
  { id: 'lg', label: 'L' },
];

interface SubtitleRowCardProps {
  seg: SubtitleSegment;
  index: number;
  isSelected: boolean;
  focusNonce?: number;
  getCurrentPlayhead: () => number;
  onSelect: () => void;
  onSeek: () => void;
  onUpdate: (patch: Partial<SubtitleSegment>) => void;
  onSplit: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
}

function SubtitleRowCard({
  seg,
  index,
  isSelected,
  focusNonce,
  getCurrentPlayhead,
  onSelect,
  onSeek,
  onUpdate,
  onSplit,
  onDuplicate,
  onDelete,
}: SubtitleRowCardProps) {
  const [startText, setStartText] = useState(() => seg.start.toFixed(1));
  const [endText, setEndText] = useState(() => seg.end.toFixed(1));
  const cardRef = useRef<HTMLDivElement>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    setStartText(seg.start.toFixed(1));
  }, [seg.start]);

  useEffect(() => {
    setEndText(seg.end.toFixed(1));
  }, [seg.end]);

  useEffect(() => {
    if (isSelected && focusNonce && cardRef.current) {
      cardRef.current.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      textRef.current?.focus();
    }
  }, [isSelected, focusNonce]);

  const commitStart = () => {
    const parsed = parseFloat(startText.replace(',', '.'));
    if (!Number.isFinite(parsed)) {
      setStartText(seg.start.toFixed(1));
      return;
    }
    const nextStart = Math.max(0, Number(parsed.toFixed(2)));
    const nextEnd = seg.end <= nextStart + 0.15 ? Number((nextStart + 0.5).toFixed(2)) : seg.end;
    onUpdate({ start: nextStart, end: nextEnd });
  };

  const commitEnd = () => {
    const parsed = parseFloat(endText.replace(',', '.'));
    if (!Number.isFinite(parsed)) {
      setEndText(seg.end.toFixed(1));
      return;
    }
    const nextEnd = Math.max(Number((seg.start + 0.2).toFixed(2)), Number(parsed.toFixed(2)));
    onUpdate({ end: nextEnd });
  };

  return (
    <div
      ref={cardRef}
      onClick={onSelect}
      className={`space-y-1.5 rounded-lg border p-2 transition-colors ${
        isSelected
          ? 'border-[#FF5A1F] bg-[#1D1614]'
          : 'border-[#232730] bg-[#181B21] hover:border-[#3A4150]'
      }`}
    >
      {/* Timing & Quick Actions Row */}
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <div className="flex items-center gap-1 font-mono text-[10.5px] tabular-nums">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onSelect();
              onSeek();
            }}
            title="Lompat ke waktu subtitle ini"
            aria-label={`Putar subtitle ${index + 1}`}
            className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded bg-[#0B0C0E] text-[#FF5A1F] hover:bg-[#FF5A1F] hover:text-[#0B0C0E]"
          >
            <Play className="h-2.5 w-2.5 fill-current" aria-hidden="true" />
          </button>
          <input
            type="text"
            inputMode="decimal"
            aria-label={`Awal subtitle ${index + 1}`}
            value={startText}
            onChange={(e) => setStartText(e.target.value)}
            onBlur={commitStart}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.currentTarget.blur();
              }
            }}
            className="w-12 rounded border border-[#2A2F3A] bg-[#0B0C0E] px-1.5 py-0.5 text-center text-[#F4F5F7] focus:border-[#FF5A1F] focus:outline-none"
          />
          <span className="text-[#6E7685]">–</span>
          <input
            type="text"
            inputMode="decimal"
            aria-label={`Akhir subtitle ${index + 1}`}
            value={endText}
            onChange={(e) => setEndText(e.target.value)}
            onBlur={commitEnd}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.currentTarget.blur();
              }
            }}
            className="w-12 rounded border border-[#2A2F3A] bg-[#0B0C0E] px-1.5 py-0.5 text-center text-[#F4F5F7] focus:border-[#FF5A1F] focus:outline-none"
          />
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              const t = Number(Math.max(0, getCurrentPlayhead()).toFixed(2));
              onUpdate({
                start: t,
                end: seg.end <= t + 0.15 ? Number((t + 0.8).toFixed(2)) : seg.end,
              });
            }}
            title="Set awal = posisi playhead sekarang"
            className="rounded bg-[#0B0C0E] px-1 py-0.5 font-sans text-[9px] text-[#9CA3B0] hover:text-[#F4F5F7]"
          >
            In
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              const t = Number(Math.max(seg.start + 0.2, getCurrentPlayhead()).toFixed(2));
              onUpdate({ end: t });
            }}
            title="Set akhir = posisi playhead sekarang"
            className="rounded bg-[#0B0C0E] px-1 py-0.5 font-sans text-[9px] text-[#9CA3B0] hover:text-[#F4F5F7]"
          >
            Out
          </button>
        </div>
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onSplit();
            }}
            title="Pecah baris ini jadi 2 bagian"
            aria-label={`Pecah subtitle ${index + 1}`}
            className="rounded p-1 text-[#6E7685] hover:bg-[#0B0C0E] hover:text-[#F4F5F7]"
          >
            <Scissors className="h-3 w-3" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onDuplicate();
            }}
            title="Duplikat baris ini"
            aria-label={`Duplikat subtitle ${index + 1}`}
            className="rounded p-1 text-[#6E7685] hover:bg-[#0B0C0E] hover:text-[#F4F5F7]"
          >
            <Copy className="h-3 w-3" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onDelete();
            }}
            aria-label={`Hapus subtitle ${seg.text}`}
            className="rounded p-1 text-[#6E7685] hover:bg-[#0B0C0E] hover:text-[#EF4444]"
          >
            <Trash2 className="h-3 w-3" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Main Editable Subtitle Text */}
      <textarea
        ref={textRef}
        rows={2}
        value={seg.text}
        onChange={(e) => onUpdate({ text: e.target.value })}
        placeholder="Ketik teks subtitle..."
        className="w-full resize-none rounded border border-[#2A2F3A] bg-[#0B0C0E] px-2 py-1.5 text-xs leading-snug text-[#F4F5F7] placeholder:text-[#525866] focus:border-[#FF5A1F] focus:outline-none"
      />

      {/* Optional highlight word */}
      <div className="flex items-center gap-1.5">
        <span className="shrink-0 text-[9.5px] text-[#6E7685]">Sorot kata:</span>
        <input
          type="text"
          value={seg.highlightWord ?? ''}
          onChange={(e) => onUpdate({ highlightWord: e.target.value.trim() || undefined })}
          placeholder="opsional (warna aksen)"
          className="min-w-0 flex-1 rounded border border-[#232730] bg-[#0B0C0E] px-1.5 py-0.5 text-[10.5px] text-[#FFD93D] placeholder:text-[#525866] focus:border-[#FF5A1F] focus:outline-none"
        />
      </div>
    </div>
  );
}

export function SubtitleEditorTab({
  project,
  isExtractingAudio,
  analyzeStatus,
  analyzeError,
  selectedSubtitleId,
  subtitleFocusNonce,
  getCurrentPlayhead,
  onSelectSubtitle,
  onSeekToTime,
  onAutoSubtitleFromAudio,
  onImportSrt,
  onChunkSubtitles,
  onUpdateProject,
}: SubtitleEditorTabProps) {
  const [srtNotice, setSrtNotice] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const srtInputRef = useRef<HTMLInputElement>(null);

  const hasBakedHidden =
    Boolean(project.suppressSubtitlesForBaked) ||
    project.clips.some((c) => c.category !== 'bumper' && Boolean(c.hasBakedSubtitles));

  const filteredSubs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return project.subtitles;
    return project.subtitles.filter((s) => s.text.toLowerCase().includes(q));
  }, [project.subtitles, searchQuery]);

  const handleAddSubtitle = () => {
    const start = Number(Math.max(0, getCurrentPlayhead()).toFixed(1));
    const newId = `sub-${Date.now()}`;
    const seg: SubtitleSegment = {
      id: newId,
      start,
      end: Number((start + 2.5).toFixed(1)),
      text: 'Teks subtitle baru',
    };
    onUpdateProject({
      suppressSubtitlesForBaked: false,
      subtitles: [...project.subtitles, seg].sort((a, b) => a.start - b.start),
    });
    onSelectSubtitle?.(newId);
  };

  const handleUpdateSubtitle = (id: string, patch: Partial<SubtitleSegment>) => {
    onUpdateProject({
      subtitles: project.subtitles
        .map((s) => (s.id === id ? { ...s, ...patch } : s))
        .sort((a, b) => a.start - b.start),
    });
  };

  const handleSplitSubtitle = (seg: SubtitleSegment) => {
    const words = seg.text.trim().split(/\s+/).filter(Boolean);
    const midTime = Number(((seg.start + seg.end) / 2).toFixed(2));
    if (midTime <= seg.start + 0.1 || seg.end <= midTime + 0.1) return;
    const midWord = Math.max(1, Math.ceil(words.length / 2));
    const firstText = words.length > 1 ? words.slice(0, midWord).join(' ') : seg.text;
    const secondText = words.length > 1 ? words.slice(midWord).join(' ') : seg.text;
    const secondId = `sub-sp-${Date.now()}`;
    const nextSubs = project.subtitles.flatMap((s) =>
      s.id === seg.id
        ? [
            { ...s, end: midTime, text: firstText },
            { id: secondId, start: midTime, end: seg.end, text: secondText },
          ]
        : [s]
    );
    onUpdateProject({ subtitles: nextSubs.sort((a, b) => a.start - b.start) });
    onSelectSubtitle?.(secondId);
  };

  const handleDuplicateSubtitle = (seg: SubtitleSegment) => {
    const len = Math.max(0.8, seg.end - seg.start);
    const copyId = `sub-dup-${Date.now()}`;
    const copy: SubtitleSegment = {
      ...seg,
      id: copyId,
      start: Number(seg.end.toFixed(2)),
      end: Number((seg.end + len).toFixed(2)),
    };
    onUpdateProject({
      subtitles: [...project.subtitles, copy].sort((a, b) => a.start - b.start),
    });
    onSelectSubtitle?.(copyId);
  };

  const handleDeleteSubtitle = (id: string) => {
    onUpdateProject({
      subtitles: project.subtitles.filter((s) => s.id !== id),
    });
    if (selectedSubtitleId === id) onSelectSubtitle?.(null);
  };

  return (
    <div className="space-y-3">
      <input
        ref={srtInputRef}
        type="file"
        accept=".srt,.vtt,text/plain"
        className="hidden"
        onChange={async (e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (!file) return;
          try {
            const text = await file.text();
            const res = onImportSrt(text);
            setSrtNotice(
              res.count > 0
                ? `${res.count} baris subtitle .SRT diimpor & langsung ditampilkan.`
                : 'File .SRT kosong atau format waktunya belum sesuai.'
            );
            if (res.count > 0) {
              onUpdateProject({ suppressSubtitlesForBaked: false });
            }
          } catch {
            setSrtNotice('Gagal membaca file .SRT.');
          }
        }}
      />

      {/* Primary Subtitle Action Bar */}
      <div className="space-y-1.5">
        <button
          type="button"
          disabled={isExtractingAudio || project.clips.length === 0}
          onClick={onAutoSubtitleFromAudio}
          className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-[#FF5A1F] px-3 py-2 text-xs font-semibold text-[#0B0C0E] hover:bg-[#FF7340] disabled:opacity-45"
        >
          {isExtractingAudio ? (
            <>
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              Mengekstrak Subtitle dari Audio...
            </>
          ) : (
            <>
              <AudioLines className="h-3.5 w-3.5" aria-hidden="true" />
              Buat Subtitle Otomatis dari Audio
            </>
          )}
        </button>

        <div className="grid grid-cols-3 gap-1.5">
          <button
            type="button"
            onClick={handleAddSubtitle}
            className="inline-flex items-center justify-center gap-1 rounded-md border border-[#2A2F3A] bg-[#181B21] px-2 py-1.5 text-[10.5px] font-medium text-[#F4F5F7] hover:border-[#FF5A1F]"
          >
            <Plus className="h-3 w-3 text-[#FF5A1F]" aria-hidden="true" />
            Tambah
          </button>
          <button
            type="button"
            onClick={() => srtInputRef.current?.click()}
            className="inline-flex items-center justify-center gap-1 rounded-md border border-[#2A2F3A] bg-[#181B21] px-2 py-1.5 text-[10.5px] font-medium text-[#D4D8E0] hover:border-[#FF5A1F]"
          >
            <FileUp className="h-3 w-3 text-[#FF5A1F]" aria-hidden="true" />
            Impor .SRT
          </button>
          <button
            type="button"
            disabled={project.subtitles.length === 0}
            onClick={() => {
              const next = onChunkSubtitles();
              setSrtNotice(`Dipecah jadi ${next} baris pendek (maks 3 kata).`);
            }}
            className="inline-flex items-center justify-center gap-1 rounded-md border border-[#2A2F3A] bg-[#181B21] px-2 py-1.5 text-[10.5px] font-medium text-[#D4D8E0] hover:border-[#FF5A1F] disabled:opacity-40"
          >
            Pecah 3 Kata
          </button>
        </div>

        {/* Pro Subtitle Utility Tools (Descript / CapCut style) */}
        <div className="grid grid-cols-4 gap-1">
          <button
            type="button"
            disabled={project.subtitles.length === 0}
            onClick={() => {
              const res = removeFillerWordsFromSubtitles(project.subtitles);
              onUpdateProject({ subtitles: res.subtitles });
              setSrtNotice(
                res.removedCount > 0
                  ? `${res.removedCount} kata filler (eh/anu/umm) dibersihkan.`
                  : 'Tidak ada kata filler yang perlu dihapus.'
              );
            }}
            title="Hapus kata filler otomatis (eh, eee, anu, umm, hmm)"
            className="rounded border border-[#232730] bg-[#14171D] px-1 py-1 text-[9.5px] font-medium text-[#CBD5E1] hover:border-[#FF5A1F] hover:text-white disabled:opacity-40"
          >
            Anti Filler
          </button>
          <button
            type="button"
            disabled={project.subtitles.length === 0}
            onClick={() => {
              const next = autoAssignHighlightWords(project.subtitles);
              onUpdateProject({ subtitles: next });
              setSrtNotice('Kata penting otomatis disorot di setiap baris.');
            }}
            title="Pilih otomatis 1 kata paling berdampak di setiap baris"
            className="rounded border border-[#232730] bg-[#14171D] px-1 py-1 text-[9.5px] font-medium text-[#CBD5E1] hover:border-[#FF5A1F] hover:text-white disabled:opacity-40"
          >
            Auto Sorot
          </button>
          <button
            type="button"
            disabled={project.subtitles.length === 0}
            onClick={() => {
              onUpdateProject({ subtitles: shiftSubtitles(project.subtitles, -0.2) });
              setSrtNotice('Timing subtitle dimajukan -0.2 detik.');
            }}
            title="Majukan semua subtitle 0.2 detik lebih awal"
            className="rounded border border-[#232730] bg-[#14171D] px-1 py-1 font-mono text-[9.5px] font-medium text-[#CBD5E1] hover:border-[#FF5A1F] hover:text-white disabled:opacity-40"
          >
            -0.2s
          </button>
          <button
            type="button"
            disabled={project.subtitles.length === 0}
            onClick={() => {
              onUpdateProject({ subtitles: shiftSubtitles(project.subtitles, 0.2) });
              setSrtNotice('Timing subtitle dimundurkan +0.2 detik.');
            }}
            title="Mundurkan semua subtitle 0.2 detik lebih lambat"
            className="rounded border border-[#232730] bg-[#14171D] px-1 py-1 font-mono text-[9.5px] font-medium text-[#CBD5E1] hover:border-[#FF5A1F] hover:text-white disabled:opacity-40"
          >
            +0.2s
          </button>
        </div>
      </div>

      {/* Clear baked-subtitle lock notice */}
      {hasBakedHidden && (
        <div className="flex items-center justify-between gap-2 rounded-md border border-[#FF5A1F]/45 bg-[#FF5A1F]/12 px-2.5 py-2 text-[10.5px] leading-snug text-[#FFD7C7]">
          <span>Subtitle sedang disembunyikan (anti tumpang tindih).</span>
          <button
            type="button"
            onClick={() =>
              onUpdateProject({
                suppressSubtitlesForBaked: false,
                clips: project.clips.map((c) =>
                  c.category === 'bumper' ? c : { ...c, hasBakedSubtitles: false }
                ),
              })
            }
            className="shrink-0 whitespace-nowrap rounded bg-[#FF5A1F] px-2 py-0.5 font-semibold text-[#0B0C0E] hover:bg-[#FF7340]"
          >
            Tampilkan
          </button>
        </div>
      )}

      {analyzeError && (
        <div
          role="alert"
          className="flex items-start gap-1.5 rounded-md border border-[#EF4444]/40 bg-[#EF4444]/10 p-2 text-[10.5px] leading-snug text-[#FCA5A5]"
        >
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{analyzeError}</span>
        </div>
      )}

      {analyzeStatus && (
        <p className="text-[10.5px] leading-snug text-[#4ADE80]" role="status">
          {analyzeStatus}
        </p>
      )}

      {srtNotice && (
        <p className="text-[10.5px] leading-snug text-[#4ADE80]" role="status">
          {srtNotice}
        </p>
      )}

      {/* Style & Position Controls */}
      <div className="space-y-2 border-y border-[#232730] py-2.5">
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-semibold text-[#F4F5F7]">Gaya & Posisi</span>
          <span className="font-mono text-[10px] text-[#9CA3B0] tabular-nums">
            Y {Math.round(project.subtitlePositionY * 100)}%
          </span>
        </div>
        <input
          type="range"
          min={0.22}
          max={0.82}
          step={0.02}
          value={project.subtitlePositionY}
          onChange={(e) => onUpdateProject({ subtitlePositionY: Number(e.target.value) })}
          aria-label="Posisi vertikal subtitle"
          className="studio-slider w-full"
        />
        <div className="grid grid-cols-4 gap-1">
          {CAPTION_PRESETS.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => onUpdateProject({ captionStyle: p.id })}
              className={`rounded-md border px-1 py-1 text-center transition-colors ${
                project.captionStyle === p.id
                  ? 'border-[#FF5A1F] bg-[#1D1614]'
                  : 'border-[#232730] bg-[#181B21] hover:border-[#3A4150]'
              }`}
            >
              <span className={`block text-[10.5px] ${p.sampleClass}`}>Aa</span>
              <span className="mt-0.5 block text-[9px] text-[#9CA3B0]">{p.label}</span>
            </button>
          ))}
        </div>
        <div className="flex items-center gap-1.5">
          <select
            aria-label="Font Subtitle"
            value={project.subtitleFont ?? 'poppins'}
            onChange={(e) => onUpdateProject({ subtitleFont: e.target.value as OverlayFontId })}
            className="min-w-0 flex-1 rounded-md border border-[#232730] bg-[#181B21] px-2 py-1 text-[11px] text-[#F4F5F7] focus:border-[#FF5A1F] focus:outline-none"
          >
            {OVERLAY_FONT_LIST.map((f) => (
              <option key={f.id} value={f.id}>
                {f.label}
              </option>
            ))}
          </select>
          <div className="flex shrink-0 items-center rounded-md bg-[#0B0C0E] p-0.5">
            {SIZE_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => onUpdateProject({ subtitleSize: opt.id })}
                className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
                  (project.subtitleSize ?? 'md') === opt.id
                    ? 'bg-[#252A34] text-[#F4F5F7]'
                    : 'text-[#6E7685] hover:text-[#D4D8E0]'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={() => onUpdateProject({ subtitleUppercase: !project.subtitleUppercase })}
            className={`shrink-0 rounded-md border px-1.5 py-1 font-mono text-[10px] font-semibold ${
              project.subtitleUppercase
                ? 'border-[#FF5A1F]/70 bg-[#FF5A1F]/15 text-[#FFB094]'
                : 'border-[#232730] bg-[#181B21] text-[#6E7685]'
            }`}
            title="Huruf besar semua (gaya Hormozi)"
          >
            AA
          </button>
          <button
            type="button"
            onClick={() => onUpdateProject({ subtitleAutoEmoji: !project.subtitleAutoEmoji })}
            className={`shrink-0 rounded-md border px-1.5 py-1 text-[11px] leading-none ${
              project.subtitleAutoEmoji
                ? 'border-[#FF5A1F]/70 bg-[#FF5A1F]/15 text-[#FFD93D]'
                : 'border-[#232730] bg-[#181B21] text-[#6E7685]'
            }`}
            title="Tambahkan emoji otomatis pada kata kunci viral"
          >
            Emoji
          </button>
        </div>
      </div>

      {/* Editable Subtitle List */}
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <h2 className="text-xs font-semibold text-[#F4F5F7]">
            Daftar Baris ({project.subtitles.length})
          </h2>
          {project.subtitles.length > 0 && (
            <button
              type="button"
              onClick={() => {
                onUpdateProject({ subtitles: [] });
                onSelectSubtitle?.(null);
                setSrtNotice(null);
              }}
              className="text-[10.5px] text-[#9CA3B0] hover:text-[#EF4444]"
            >
              Hapus semua
            </button>
          )}
        </div>

        {project.subtitles.length > 6 && (
          <div className="relative">
            <Search
              className="pointer-events-none absolute top-1/2 left-2 h-3 w-3 -translate-y-1/2 text-[#6E7685]"
              aria-hidden="true"
            />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Cari teks subtitle..."
              className="w-full rounded-md border border-[#232730] bg-[#0B0C0E] py-1 pr-2 pl-7 text-[11px] text-[#F4F5F7] placeholder:text-[#525866] focus:border-[#FF5A1F] focus:outline-none"
            />
          </div>
        )}

        {project.subtitles.length === 0 ? (
          <div className="rounded-lg border border-dashed border-[#2A2F3A] bg-[#14171D] p-4 text-center text-[11px] leading-relaxed text-[#9CA3B0]">
            Belum ada subtitle. Klik <strong className="text-[#F4F5F7]">Buat Subtitle Otomatis dari Audio</strong>, <strong className="text-[#F4F5F7]">Tambah</strong> manual, atau impor file <strong className="text-[#F4F5F7]">.SRT</strong>.
          </div>
        ) : filteredSubs.length === 0 ? (
          <p className="text-center text-[11px] text-[#6E7685]">
            Tidak ada subtitle yang cocok dengan &ldquo;{searchQuery}&rdquo;.
          </p>
        ) : (
          <div className="space-y-2">
            {filteredSubs.map((seg, idx) => (
              <SubtitleRowCard
                key={seg.id}
                seg={seg}
                index={idx}
                isSelected={selectedSubtitleId === seg.id}
                focusNonce={selectedSubtitleId === seg.id ? subtitleFocusNonce : undefined}
                getCurrentPlayhead={getCurrentPlayhead}
                onSelect={() => onSelectSubtitle?.(seg.id)}
                onSeek={() => onSeekToTime?.(seg.start)}
                onUpdate={(patch) => handleUpdateSubtitle(seg.id, patch)}
                onSplit={() => handleSplitSubtitle(seg)}
                onDuplicate={() => handleDuplicateSubtitle(seg)}
                onDelete={() => handleDeleteSubtitle(seg.id)}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
