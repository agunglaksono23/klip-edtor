import { memo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Film,
  Loader2,
  Music,
  Plus,
  Sparkles,
  Trash2,
  Upload,
  Wand2,
} from 'lucide-react';
import { CLIPPING_MODE_META } from '../data/seedData';
import type {
  AssetCategory,
  CampaignBrief,
  MediaAsset,
} from '../types/clip';
import {
  ASSET_CATEGORY_LABELS,
  formatBytes,
  formatTimeShort,
  parseRawBriefText,
  type MaterialReadinessResult,
} from '../utils/briefEngine';

interface MediaBinPanelProps {
  assets: MediaAsset[];
  bgmAssetId: string | null;
  brief: CampaignBrief;
  allBriefs: CampaignBrief[];
  readiness: MaterialReadinessResult;
  autoEditNotice: string | null;
  isScanningAssets: boolean;
  isFullAutoRunning: boolean;
  aiScanSummary: string | null;
  aiScanError: string | null;
  uploadSectionRef?: React.RefObject<HTMLDivElement | null>;
  onUploadFiles: (files: FileList | File[], defaultCategory?: AssetCategory) => void;
  onUpdateAssetCategory: (assetId: string, category: AssetCategory) => void;
  onRemoveAsset: (assetId: string) => void;
  onAddAssetToTimeline: (asset: MediaAsset) => void;
  onSelectBgm: (assetId: string | null) => void;
  onSelectBriefTemplate: (briefId: string) => void;
  onUpdateBrief: (patch: Partial<CampaignBrief>) => void;
  onAiParseBrief: (rawBrief: string) => Promise<{ latencyMs?: number }>;
  onScanAssetsWithAi: () => void;
  onRunAutoEdit: () => void;
  onOpenAutonomous?: () => void;
}

const ALL_CATEGORIES: AssetCategory[] = [
  'trailer',
  'hook',
  'reaksi',
  'bloopers',
  'bumper',
  'music',
  'other',
];

export const MediaBinPanel = memo(function MediaBinPanel({
  assets,
  bgmAssetId,
  brief,
  allBriefs,
  readiness,
  autoEditNotice,
  isScanningAssets,
  isFullAutoRunning,
  aiScanSummary,
  aiScanError,
  uploadSectionRef,
  onUploadFiles,
  onUpdateAssetCategory,
  onRemoveAsset,
  onAddAssetToTimeline,
  onSelectBgm,
  onSelectBriefTemplate,
  onUpdateBrief,
  onAiParseBrief,
  onScanAssetsWithAi,
  onRunAutoEdit,
  onOpenAutonomous,
}: MediaBinPanelProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const slotCategoryRef = useRef<AssetCategory | undefined>(undefined);
  const [dragging, setDragging] = useState(false);
  const [briefExpanded, setBriefExpanded] = useState(true);
  const [parsingAi, setParsingAi] = useState(false);
  const [parseNotice, setParseNotice] = useState<string | null>(null);
  const [parseError, setParseError] = useState<string | null>(null);

  const presetBriefs = allBriefs.filter((b) => b.isPreset);
  const campaignBriefs = allBriefs.filter((b) => !b.isPreset);

  const triggerUploadFor = (category?: AssetCategory) => {
    slotCategoryRef.current = category;
    fileInputRef.current?.click();
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      onUploadFiles(e.target.files, slotCategoryRef.current);
    }
    slotCategoryRef.current = undefined;
    e.target.value = '';
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragging(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      onUploadFiles(e.dataTransfer.files);
    }
  };

  const handleReadBriefLocal = () => {
    setParseError(null);
    const parsed = parseRawBriefText(brief.rawBrief);
    const keys = Object.keys(parsed);
    if (keys.length === 0) {
      setParseNotice('Tidak ada aturan khusus terdeteksi. Coba "Urai AI".');
      return;
    }
    onUpdateBrief({
      ...parsed,
      // Explicitly reset flags that weren't detected so switching briefs stays clean
      requireReactionFootage: Boolean(parsed.requireReactionFootage),
      requireBumperEnding: Boolean(parsed.requireBumperEnding),
      requireMixingAsset: Boolean(parsed.requireMixingAsset),
    });
    const reqCount = (parsed.materialSlots ?? []).filter((s) => s.required).length;
    setParseNotice(
      reqCount > 0
        ? `Brief terbaca: ${reqCount} bahan wajib terdeteksi.`
        : `Brief terbaca (${keys.length} aturan diterapkan).`
    );
  };

  const handleAiParse = async () => {
    setParseError(null);
    setParseNotice(null);
    setParsingAi(true);
    try {
      const res = await onAiParseBrief(brief.rawBrief);
      setParseNotice(
        res.latencyMs
          ? `Brief diurai AI (${(res.latencyMs / 1000).toFixed(1)} dtk).`
          : 'Brief berhasil diurai AI.'
      );
    } catch (err) {
      setParseError(err instanceof Error ? err.message : 'Gagal mengurai brief.');
    } finally {
      setParsingAi(false);
    }
  };

  return (
    <aside className="flex flex-col border-b border-[#232730] bg-[#111317] lg:h-full lg:overflow-hidden lg:border-b-0 lg:border-r">
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept="video/*,audio/*,.mp4,.webm,.mov,.mkv,.mp3,.wav,.m4a"
        onChange={handleFileChange}
        className="hidden"
        aria-label="Upload banyak file video dan audio"
      />

      <div className="flex-1 space-y-3 overflow-y-auto p-3">
        {/* LANGKAH 1: Brief & Mode */}
        <section className="rounded-lg border border-[#232730] bg-[#15181E] p-2.5">
          <button
            type="button"
            onClick={() => setBriefExpanded((v) => !v)}
            className="flex w-full items-center justify-between gap-2 text-left"
          >
            <div className="flex min-w-0 items-center gap-2">
              <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#FF5A1F] text-[10px] font-bold text-[#0B0C0E]">
                1
              </span>
              <span className="truncate text-xs font-semibold text-[#F4F5F7]">
                Brief & Aturan
              </span>
            </div>
            <span className="flex shrink-0 items-center gap-1 text-[10px] text-[#9CA3B0]">
              {CLIPPING_MODE_META[brief.mode].shortLabel}
              {briefExpanded ? (
                <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
              )}
            </span>
          </button>

          {briefExpanded && (
            <div className="mt-2.5 space-y-2.5">
              {/* Quick Mode Pills */}
              <div className="flex flex-wrap gap-1">
                {presetBriefs.map((preset) => {
                  const active = brief.mode === preset.mode;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => {
                        setParseNotice(null);
                        onSelectBriefTemplate(preset.id);
                      }}
                      className={`rounded px-2 py-1 text-[10.5px] font-medium transition-colors ${
                        active
                          ? 'bg-[#FF5A1F] text-[#0B0C0E]'
                          : 'bg-[#0B0C0E] text-[#9CA3B0] hover:text-[#F4F5F7]'
                      }`}
                    >
                      {CLIPPING_MODE_META[preset.mode].shortLabel}
                    </button>
                  );
                })}
              </div>

              {campaignBriefs.length > 0 && (
                <select
                  aria-label="Pilih contoh brief tersimpan"
                  value={campaignBriefs.some((b) => b.id === brief.id) ? brief.id : ''}
                  onChange={(e) => {
                    if (e.target.value) {
                      setParseNotice(null);
                      onSelectBriefTemplate(e.target.value);
                    }
                  }}
                  className="w-full rounded border border-[#232730] bg-[#0B0C0E] px-2 py-1.5 text-[11px] text-[#F4F5F7] focus:border-[#FF5A1F] focus:outline-none"
                >
                  <option value="">Contoh brief tersimpan...</option>
                  {campaignBriefs.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.title}
                    </option>
                  ))}
                </select>
              )}

              <textarea
                id="raw-brief-edit"
                rows={3}
                value={brief.rawBrief}
                onChange={(e) => onUpdateBrief({ rawBrief: e.target.value })}
                placeholder="Tempel brief lengkap campaign di sini..."
                className="w-full resize-y rounded-md border border-[#232730] bg-[#0B0C0E] px-2.5 py-2 text-[11.5px] leading-relaxed text-[#F4F5F7] placeholder:text-[#525866] focus:border-[#FF5A1F] focus:outline-none"
              />

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={handleReadBriefLocal}
                  className="flex flex-1 items-center justify-center gap-1.5 rounded-md bg-[#F4F5F7] px-2.5 py-1.5 text-[11px] font-semibold text-[#0B0C0E] hover:bg-white"
                >
                  <Wand2 className="h-3 w-3" aria-hidden="true" />
                  Baca Brief
                </button>
                <button
                  type="button"
                  disabled={parsingAi}
                  onClick={handleAiParse}
                  className="inline-flex shrink-0 items-center gap-1 rounded-md border border-[#2A2F3A] bg-[#0B0C0E] px-2.5 py-1.5 text-[11px] font-medium text-[#F4F5F7] hover:border-[#FF5A1F] disabled:opacity-60"
                >
                  {parsingAi ? (
                    <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                  ) : (
                    <Sparkles className="h-3 w-3 text-[#FF5A1F]" aria-hidden="true" />
                  )}
                  AI
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[10px] text-[#6E7685] tabular-nums">
                <span>{brief.aspectRatio}</span>
                <span>·</span>
                <span>{brief.minDuration}–{brief.maxDuration}s</span>
                {brief.maxHookPercent > 0 && (
                  <>
                    <span>·</span>
                    <span>Hook ≤{brief.maxHookPercent}%</span>
                  </>
                )}
                {readiness.totalRequiredCount > 0 && (
                  <>
                    <span>·</span>
                    <span className={readiness.canAutoEdit ? 'text-[#4ADE80]' : 'text-[#FBBF24]'}>
                      {readiness.readyRequiredCount}/{readiness.totalRequiredCount} wajib
                    </span>
                  </>
                )}
              </div>

              {parseNotice && (
                <p className="text-[11px] text-[#4ADE80]" role="status">
                  {parseNotice}
                </p>
              )}
              {parseError && (
                <div
                  role="alert"
                  className="flex items-start gap-1.5 rounded border border-[#EF4444]/35 bg-[#EF4444]/10 p-2 text-[10.5px] text-[#FCA5A5]"
                >
                  <AlertCircle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
                  <span>{parseError}</span>
                </div>
              )}
            </div>
          )}
        </section>

        {/* LANGKAH 2: Upload & Cek Kekurangan Bahan */}
        <section
          ref={uploadSectionRef}
          className="space-y-2.5 rounded-lg border border-[#232730] bg-[#15181E] p-2.5"
        >
          <div className="flex items-center justify-between gap-1.5">
            <div className="flex min-w-0 items-center gap-1.5">
              <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#232730] text-[10px] font-bold text-[#F4F5F7]">
                2
              </span>
              <span className="whitespace-nowrap text-xs font-semibold text-[#F4F5F7]">
                Bahan ({assets.length})
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              {assets.some((a) => a.kind === 'video') && (
                <button
                  type="button"
                  disabled={isScanningAssets || isFullAutoRunning}
                  onClick={onScanAssetsWithAi}
                  title="AI membaca isi frame tiap video, mendeteksi subtitle bawaan & mengklasifikasikan sesuai brief"
                  className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded border border-[#FF5A1F]/45 bg-[#FF5A1F]/12 px-1.5 py-1 text-[10px] font-semibold text-[#FFB094] hover:bg-[#FF5A1F]/22 disabled:opacity-50"
                >
                  {isScanningAssets ? (
                    <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                  ) : (
                    <Sparkles className="h-3 w-3" aria-hidden="true" />
                  )}
                  Analisa
                </button>
              )}
              <button
                type="button"
                onClick={() => triggerUploadFor(undefined)}
                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded bg-[#232730] px-2 py-1 text-[10.5px] font-medium text-[#F4F5F7] hover:bg-[#2F3542]"
              >
                <Upload className="h-3 w-3" aria-hidden="true" />
                Upload
              </button>
            </div>
          </div>

          {aiScanSummary && (
            <p className="rounded border border-[#232730] bg-[#0B0C0E] px-2 py-1.5 text-[10.5px] leading-snug text-[#D4D8E0]" role="status">
              {aiScanSummary}
            </p>
          )}
          {aiScanError && (
            <p className="rounded border border-[#EF4444]/35 bg-[#EF4444]/10 px-2 py-1.5 text-[10.5px] leading-snug text-[#FCA5A5]" role="alert">
              {aiScanError}
            </p>
          )}

          {/* Required & Optional Material Checklist */}
          <ul className="divide-y divide-[#232730] rounded-md border border-[#232730] bg-[#0B0C0E] px-2">
            {readiness.slots.map((slot) => (
              <li
                key={`${slot.category}-${slot.label}`}
                className="flex items-center justify-between gap-2 py-1.5"
              >
                <div className="flex min-w-0 flex-1 items-center gap-1.5">
                  {slot.ready ? (
                    <CheckCircle2
                      className="h-3.5 w-3.5 shrink-0 text-[#22C55E]"
                      aria-hidden="true"
                    />
                  ) : slot.required ? (
                    <AlertTriangle
                      className="h-3.5 w-3.5 shrink-0 text-[#F59E0B]"
                      aria-hidden="true"
                    />
                  ) : (
                    <span
                      className="h-2 w-2 shrink-0 rounded-full bg-[#3A4150]"
                      aria-hidden="true"
                    />
                  )}
                  <span
                    className={`truncate text-[11px] ${
                      slot.ready
                        ? 'text-[#D4D8E0]'
                        : slot.required
                          ? 'font-medium text-[#FCD34D]'
                          : 'text-[#6E7685]'
                    }`}
                    title={slot.label}
                  >
                    {slot.label}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => triggerUploadFor(slot.category)}
                  className={`shrink-0 whitespace-nowrap rounded px-1.5 py-0.5 text-[10px] font-medium ${
                    slot.ready
                      ? 'bg-[#181B21] text-[#9CA3B0] hover:text-[#F4F5F7]'
                      : slot.required
                        ? 'bg-[#F59E0B]/20 text-[#FDE68A] hover:bg-[#F59E0B]/30'
                        : 'bg-[#181B21] text-[#6E7685] hover:text-[#F4F5F7]'
                  }`}
                >
                  {slot.ready ? `${slot.count} file` : slot.required ? 'Wajib +' : 'Opsional'}
                </button>
              </li>
            ))}
          </ul>

          {/* Multi-file Dropzone */}
          <button
            type="button"
            onClick={() => triggerUploadFor(undefined)}
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={handleDrop}
            className={`flex w-full items-center justify-center gap-2 rounded-md border border-dashed px-2.5 py-2 text-[11px] transition-colors ${
              dragging
                ? 'border-[#FF5A1F] bg-[#FF5A1F]/10 text-[#FFB094]'
                : 'border-[#2E3440] bg-[#0B0C0E]/60 text-[#9CA3B0] hover:border-[#4B5364] hover:text-[#F4F5F7]'
            }`}
          >
            <Upload className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="truncate">Tarik banyak file MP4 / WebM / MP3</span>
          </button>

          {/* Compact Uploaded Assets List */}
          {assets.length > 0 && (
            <div className="space-y-1.5">
              {assets.map((asset) => {
                const isAudio = asset.kind === 'audio';
                const isSelectedBgm = isAudio && bgmAssetId === asset.id;
                return (
                  <div
                    key={asset.id}
                    className="space-y-1.5 rounded-md bg-[#0B0C0E] p-1.5"
                  >
                    <div className="flex items-center gap-2">
                      <div className="relative h-9 w-12 shrink-0 overflow-hidden rounded bg-[#181B21]">
                        {asset.thumbnailUrl ? (
                          <img
                            src={asset.thumbnailUrl}
                            alt={asset.name}
                            decoding="async"
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <div className="flex h-full w-full items-center justify-center text-[#6E7685]">
                            {isAudio ? (
                              <Music className="h-3.5 w-3.5 text-[#FF5A1F]" aria-hidden="true" />
                            ) : (
                              <Film className="h-3.5 w-3.5" aria-hidden="true" />
                            )}
                          </div>
                        )}
                        <span className="absolute right-0.5 bottom-0.5 rounded bg-black/80 px-1 font-mono text-[8.5px] text-white tabular-nums">
                          {formatTimeShort(asset.duration)}
                        </span>
                      </div>

                      <div className="min-w-0 flex-1">
                        <p
                          className="truncate text-[11px] font-medium text-[#F4F5F7]"
                          title={asset.name}
                        >
                          {asset.name}
                        </p>
                        <p className="font-mono text-[9.5px] text-[#6E7685] tabular-nums">
                          {formatBytes(asset.sizeBytes)}
                          {asset.aiScanned && (
                            <span className={asset.matchesBrief === false ? ' text-[#FCA5A5]' : ' text-[#4ADE80]'}>
                              {asset.matchesBrief === false ? ' · Kurang sesuai' : ' · AI OK'}
                            </span>
                          )}
                        </p>
                      </div>

                      <button
                        type="button"
                        onClick={() => onRemoveAsset(asset.id)}
                        aria-label={`Hapus ${asset.name}`}
                        className="shrink-0 p-1 text-[#6E7685] hover:text-[#EF4444]"
                      >
                        <Trash2 className="h-3 w-3" aria-hidden="true" />
                      </button>
                    </div>

                    {asset.aiScanned && (asset.visualSummary || asset.hasBakedSubtitles || asset.matchesBrief === false) && (
                      <div className="space-y-0.5 border-t border-[#1D212A] pt-1 text-[10px] leading-snug">
                        {asset.visualSummary && (
                          <p className="line-clamp-2 text-[#B8BFCC]">{asset.visualSummary}</p>
                        )}
                        {asset.hasBakedSubtitles && (
                          <p className="text-[#FCD34D]">Teks bawaan terdeteksi (anti tumpang tindih)</p>
                        )}
                        {asset.matchesBrief === false && asset.briefNote && (
                          <p className="text-[#FCA5A5]">{asset.briefNote}</p>
                        )}
                      </div>
                    )}

                    <div className="flex items-center gap-1">
                      <select
                        aria-label={`Label untuk ${asset.name}`}
                        value={asset.category}
                        onChange={(e) =>
                          onUpdateAssetCategory(asset.id, e.target.value as AssetCategory)
                        }
                        className="min-w-0 flex-1 rounded border border-[#232730] bg-[#15181E] px-1.5 py-0.5 text-[10.5px] text-[#F4F5F7] focus:border-[#FF5A1F] focus:outline-none"
                      >
                        {ALL_CATEGORIES.map((cat) => (
                          <option key={cat} value={cat}>
                            {ASSET_CATEGORY_LABELS[cat]}
                          </option>
                        ))}
                      </select>

                      {isAudio ? (
                        <button
                          type="button"
                          onClick={() => onSelectBgm(isSelectedBgm ? null : asset.id)}
                          className={`shrink-0 whitespace-nowrap rounded px-2 py-0.5 text-[10px] font-semibold ${
                            isSelectedBgm
                              ? 'bg-[#FF5A1F] text-[#0B0C0E]'
                              : 'border border-[#2A2F3A] bg-[#15181E] text-[#F4F5F7]'
                          }`}
                        >
                          {isSelectedBgm ? 'BGM ✓' : 'BGM'}
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => onAddAssetToTimeline(asset)}
                          className="inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded bg-[#1F242D] px-2 py-0.5 text-[10px] font-medium text-[#F4F5F7] hover:bg-[#2B3240]"
                        >
                          <Plus className="h-2.5 w-2.5" aria-hidden="true" />
                          Timeline
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* LANGKAH 3: Peringatan Bahan Kurang & Tombol Edit Otomatis */}
        <section
          className={`space-y-2 rounded-lg border p-2.5 ${
            readiness.canAutoEdit
              ? 'border-[#22C55E]/35 bg-[#101C14]'
              : 'border-[#F59E0B]/35 bg-[#1A150B]'
          }`}
        >
          <div className="flex items-center gap-2">
            <span
              className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[10px] font-bold ${
                readiness.canAutoEdit
                  ? 'bg-[#22C55E] text-[#0B0C0E]'
                  : 'bg-[#F59E0B] text-[#0B0C0E]'
              }`}
            >
              3
            </span>
            <span className="text-xs font-semibold text-[#F4F5F7]">
              Edit Otomatis
            </span>
          </div>

          {readiness.canAutoEdit ? (
            <p className="flex items-center gap-1.5 text-[11px] text-[#86EFAC]">
              <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              Semua bahan wajib lengkap! Siap disusun otomatis.
            </p>
          ) : (
            <div role="alert" className="space-y-1 text-[11px] leading-snug text-[#FCD34D]">
              <p className="font-medium">
                Belum bisa otomatis — bahan kurang:
              </p>
              <ul className="list-disc space-y-0.5 pl-4 text-[#FDE68A]">
                {readiness.missingRequired.map((m) => (
                  <li key={`${m.category}-${m.label}`}>{m.label}</li>
                ))}
                {readiness.missingMixing && (
                  <li>Materi mix (Trailer / B-Roll / Lagu)</li>
                )}
              </ul>
            </div>
          )}

          {onOpenAutonomous && (
            <button
              type="button"
              disabled={!assets.some((a) => a.kind === 'video')}
              onClick={onOpenAutonomous}
              data-testid="mediabin-autonomous-btn"
              className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-[#FF5A1F] px-3 py-2.5 text-xs font-bold text-[#0B0C0E] transition-colors hover:bg-[#FF7340] disabled:cursor-not-allowed disabled:bg-[#181B21] disabled:text-[#6E7685]"
            >
              <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
              PRODUKSI VIDEO OTOMATIS
            </button>
          )}

          <button
            type="button"
            disabled={isFullAutoRunning || isScanningAssets || !assets.some((a) => a.kind === 'video')}
            onClick={onRunAutoEdit}
            className={`flex w-full items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold transition-colors ${
              assets.some((a) => a.kind === 'video') && !isFullAutoRunning
                ? readiness.canAutoEdit
                  ? onOpenAutonomous
                    ? 'border border-[#3A404D] bg-[#181B21] text-[#E2E8F0] hover:border-[#FF5A1F]'
                    : 'bg-[#FF5A1F] text-[#0B0C0E] hover:bg-[#FF7340]'
                  : 'border border-[#F59E0B]/55 bg-[#F59E0B]/18 text-[#FDE68A] hover:bg-[#F59E0B]/28'
                : 'cursor-not-allowed border border-[#3A3120] bg-[#181B21] text-[#6E7685]'
            }`}
          >
            {isFullAutoRunning || isScanningAssets ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                Menyusun & Menganalisa...
              </>
            ) : (
              <>
                <Wand2 className="h-3.5 w-3.5" aria-hidden="true" />
                {readiness.canAutoEdit
                  ? 'Susun Cepat Timeline (AI)'
                  : 'Analisa & Cek Kelengkapan'}
              </>
            )}
          </button>

          {autoEditNotice && (
            <p className="text-[10.5px] leading-snug text-[#86EFAC]" role="status">
              {autoEditNotice}
            </p>
          )}
        </section>
      </div>
    </aside>
  );
});
