import { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Download,
  FileJson,
  FileText,
  Film,
  Image as ImageIcon,
  Layers,
  Loader2,
  Play,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Square,
  Subtitles,
  X,
} from 'lucide-react';
import {
  detectDeviceCapabilities,
  resolveRenderProfileSettings,
  type DeviceCapabilityReport,
} from '../services/capabilities/deviceCapabilities';
import { summarizeAIUsage } from '../services/ai/aiTaskRouter';
import { formatQCReportText } from '../services/publication/publicationPackage';
import { computeWeightedProgressPercent } from '../services/production/productionProgress';
import { ALL_PRODUCTION_STAGES, STAGE_LABELS } from '../services/production/productionState';
import type {
  ProcessingProvenance,
  ProductionJobState,
  ProductionRunResult,
  QCStatus,
  RenderProfileResolution,
  RenderQualityProfile,
} from '../services/types';

interface AutonomousProductionModalProps {
  open: boolean;
  onClose: () => void;
  hasVideoAssets: boolean;
  videoCount: number;
  aiConfigured: boolean | null;
  isRunning: boolean;
  job: ProductionJobState | null;
  result: ProductionRunResult | null;
  errorMessage: string | null;
  onStartProduction: (opts: {
    shouldRender: boolean;
    resolution: RenderProfileResolution;
    qualityProfile?: RenderQualityProfile;
    preferredCandidateId?: string;
    startFromStage?: 'planning_story' | 'building_edl' | 'rendering';
  }) => void;
  onCancel: () => void;
  onRerenderManualEdit: (resolution: RenderProfileResolution) => void;
}

type ModalTab = 'monitor' | 'intelligence' | 'review';

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function downloadText(content: string, filename: string, mime = 'text/plain;charset=utf-8') {
  downloadBlob(new Blob([content], { type: mime }), filename);
}

function ProvenanceBadge({ prov }: { prov?: ProcessingProvenance }) {
  if (!prov) return null;
  const styles =
    prov === 'ai'
      ? 'border-[#3B82F6]/40 bg-[#3B82F6]/12 text-[#93C5FD]'
      : prov === 'hybrid'
        ? 'border-[#A855F7]/40 bg-[#A855F7]/12 text-[#D8B4FE]'
        : prov === 'fallback'
          ? 'border-[#F59E0B]/40 bg-[#F59E0B]/12 text-[#FCD34D]'
          : 'border-[#3A404D] bg-[#1D2129] text-[#B3BAC6]';
  const label =
    prov === 'ai'
      ? 'AI'
      : prov === 'hybrid'
        ? 'Hybrid'
        : prov === 'fallback'
          ? 'Cadangan'
          : 'Lokal';
  return (
    <span className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${styles}`}>
      {label}
    </span>
  );
}

function QCStatusBadge({ status }: { status: QCStatus }) {
  const map: Record<QCStatus, { label: string; cls: string }> = {
    PASS: { label: 'PASS', cls: 'border-[#22C55E]/40 bg-[#22C55E]/12 text-[#86EFAC]' },
    WARNING: { label: 'WARNING', cls: 'border-[#F59E0B]/40 bg-[#F59E0B]/12 text-[#FCD34D]' },
    FAIL: { label: 'FAIL', cls: 'border-[#EF4444]/40 bg-[#EF4444]/12 text-[#FCA5A5]' },
    NOT_VERIFIABLE: {
      label: 'BELUM DIVERIFIKASI',
      cls: 'border-[#3A404D] bg-[#1D2129] text-[#9CA3B0]',
    },
  };
  const cfg = map[status];
  return (
    <span className={`shrink-0 rounded border px-1.5 py-0.5 text-[10px] font-semibold ${cfg.cls}`}>
      {cfg.label}
    </span>
  );
}

export function AutonomousProductionModal({
  open,
  onClose,
  hasVideoAssets,
  videoCount,
  aiConfigured,
  isRunning,
  job,
  result,
  errorMessage,
  onStartProduction,
  onCancel,
  onRerenderManualEdit,
}: AutonomousProductionModalProps) {
  const [tab, setTab] = useState<ModalTab>('monitor');
  const [shouldRender, setShouldRender] = useState(true);
  const [qualityProfile, setQualityProfile] = useState<RenderQualityProfile>('balanced');
  const [capabilities, setCapabilities] = useState<DeviceCapabilityReport | null>(null);
  const [renderedUrl, setRenderedUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let active = true;
    detectDeviceCapabilities(aiConfigured)
      .then((cap) => {
        if (!active) return;
        setCapabilities(cap);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [open, aiConfigured]);

  const resolvedProfile = resolveRenderProfileSettings(qualityProfile, capabilities ?? undefined);
  const resolution = resolvedProfile.resolution;

  // Switch cleanly to Review when a fresh run finishes
  useEffect(() => {
    if (!open) return;
    if (isRunning) {
      setTab('monitor');
    } else if (result && (job?.status === 'completed' || job?.status === 'completed_with_warnings')) {
      setTab('review');
    }
  }, [open, isRunning, result, job?.status]);

  // Create & safely revoke object URL for the actual rendered video Blob
  useEffect(() => {
    const blob = result?.renderResult?.blob;
    if (!blob) {
      setRenderedUrl(null);
      return;
    }
    const url = URL.createObjectURL(blob);
    setRenderedUrl(url);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [result?.renderResult?.blob]);

  const progressPct = useMemo(() => {
    if (!job) return 0;
    if (job.status === 'completed' || job.status === 'completed_with_warnings') return 100;
    return computeWeightedProgressPercent(
      job.completedStages,
      job.currentStage,
      job.stageProgress
    );
  }, [job]);

  if (!open) return null;

  const safeFileBase = (result?.project.title || 'klip-editor')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40) || 'klip-editor';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-3 sm:p-5"
      role="dialog"
      aria-modal="true"
      aria-label="Produksi Video Otomatis Klip Editor 2.0"
    >
      <div className="flex max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-xl border border-[#232730] bg-[#0F1115] shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-[#232730] bg-[#14171D] px-4 py-3 sm:px-5">
          <div className="min-w-0">
            <h2 className="flex items-center gap-2 text-sm font-bold text-[#F4F5F7] sm:text-base">
              <Sparkles className="h-4 w-4 shrink-0 text-[#FF5A1F]" aria-hidden="true" />
              <span>Produksi Video Otomatis</span>
            </h2>
            <p className="truncate text-[11.5px] text-[#9CA3B0]">
              Alur terpadu 10-engine: Brief → Analisa Media → Cerita → Master EDL → Render → QC → Self-Revision
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Tutup panel produksi"
            className="rounded-md p-1.5 text-[#9CA3B0] transition-colors hover:bg-[#1E222B] hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Navigation Tabs */}
        <div className="flex items-center gap-1 border-b border-[#232730] bg-[#111317] px-4 pt-2 sm:px-5">
          {[
            { id: 'monitor' as ModalTab, label: 'Monitor & Kontrol' },
            {
              id: 'intelligence' as ModalTab,
              label: result
                ? `Brief & Media (${result.assetAnalyses.length})`
                : 'Brief & Media',
            },
            {
              id: 'review' as ModalTab,
              label: result
                ? `Review Final & Publikasi (${result.qcReport.scores.publicationStatus})`
                : 'Review Final & Publikasi',
            },
          ].map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`border-b-2 px-3 py-2 text-xs font-semibold transition-colors ${
                tab === t.id
                  ? 'border-[#FF5A1F] text-[#F4F5F7]'
                  : 'border-transparent text-[#8B93A1] hover:text-[#E2E8F0]'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-5">
          {tab === 'monitor' && (
            <div className="space-y-4">
              {/* Control Bar */}
              <div className="flex flex-col gap-3 rounded-lg border border-[#232730] bg-[#14171D] p-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-[#CBD5E1]">
                    <span className="font-semibold text-[#F4F5F7]">
                      {videoCount} video upload
                    </span>
                    <span className="text-[#525866]">•</span>
                    <span>
                      AI Server:{' '}
                      <strong className={aiConfigured ? 'text-[#86EFAC]' : 'text-[#FCD34D]'}>
                        {aiConfigured === true
                          ? 'Aktif (Gemini)'
                          : aiConfigured === false
                            ? 'Nonaktif (Mode Lokal Deterministik)'
                            : 'Memeriksa...'}
                      </strong>
                    </span>
                  </div>
                  {aiConfigured === false && (
                    <div
                      role="alert"
                      className="mt-1.5 flex items-start gap-2 rounded-md border border-[#F59E0B]/45 bg-[#2A1D0A] px-2.5 py-1.5 text-[11px] leading-snug text-[#FDE68A]"
                    >
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#F59E0B]" aria-hidden="true" />
                      <span>
                        <strong>GEMINI_API_KEY belum aktif di server.</strong> Tanpa API key, aplikasi tidak bisa membuat transkrip/subtitle, analisa visual, maupun penyutradaraan AI — potongan hanya memakai puncak volume audio lokal.
                      </span>
                    </div>
                  )}
                  <div className="flex flex-wrap items-center gap-3 pt-1 text-[11.5px] text-[#9CA3B0]">
                    <label className="inline-flex cursor-pointer items-center gap-1.5">
                      <input
                        type="checkbox"
                        checked={shouldRender}
                        disabled={isRunning}
                        onChange={(e) => setShouldRender(e.target.checked)}
                        className="accent-[#FF5A1F]"
                      />
                      Render & QC Video Aktual
                    </label>
                    <label className="inline-flex items-center gap-1.5">
                      <span>Profil Kualitas:</span>
                      <select
                        value={qualityProfile}
                        disabled={isRunning}
                        onChange={(e) => setQualityProfile(e.target.value as RenderQualityProfile)}
                        className="rounded border border-[#2A2F3A] bg-[#0B0C0E] px-1.5 py-0.5 text-[11.5px] text-[#E2E8F0]"
                      >
                        {(capabilities?.renderProfiles ?? [
                          { id: 'fast', label: 'Fast · 720p 30fps' },
                          { id: 'balanced', label: 'Balanced · 1080p 30fps' },
                          { id: 'high', label: 'High · 1080p 30/60fps' },
                        ]).map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.label}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                </div>

                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  {isRunning ? (
                    <button
                      type="button"
                      onClick={onCancel}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[#EF4444]/60 bg-[#EF4444]/15 px-4 py-2 text-xs font-bold text-[#FCA5A5] transition-colors hover:bg-[#EF4444]/25"
                    >
                      <Square className="h-3.5 w-3.5" aria-hidden="true" />
                      Batalkan
                    </button>
                  ) : (
                    <>
                      {result && (
                        <button
                          type="button"
                          onClick={() =>
                            onStartProduction({
                              shouldRender,
                              resolution,
                              qualityProfile,
                              startFromStage: 'planning_story',
                            })
                          }
                          title="Susun ulang alur cerita & render tanpa memindai ulang media yang sudah di-cache"
                          className="inline-flex items-center gap-1.5 rounded-lg border border-[#3A404D] bg-[#181B21] px-3 py-2 text-[11px] font-semibold text-[#E2E8F0] transition-colors hover:border-[#FF5A1F]"
                        >
                          <RefreshCw className="h-3 w-3" aria-hidden="true" />
                          Ulang dari Cerita
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={!hasVideoAssets}
                        onClick={() => onStartProduction({ shouldRender, resolution, qualityProfile })}
                        data-testid="start-autonomous-production-btn"
                        className="inline-flex items-center gap-1.5 rounded-lg bg-[#FF5A1F] px-4 py-2.5 text-xs font-bold text-[#0B0C0E] transition-colors hover:bg-[#FF7340] disabled:cursor-not-allowed disabled:bg-[#232730] disabled:text-[#6E7685]"
                      >
                        <Play className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                        PRODUKSI VIDEO OTOMATIS
                      </button>
                    </>
                  )}
                </div>
              </div>

              {/* Device & AI Capability Strip */}
              {capabilities && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#232730] bg-[#11141A] px-3.5 py-2 text-[11px] text-[#9CA3B0]">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span>
                      Strategi:{' '}
                      <strong className="text-[#E2E8F0]">{capabilities.executionStrategyLabel}</strong>
                    </span>
                    <span>
                      WebCodecs:{' '}
                      <strong className={capabilities.webCodecsSupported ? 'text-[#86EFAC]' : 'text-[#FCD34D]'}>
                        {capabilities.webCodecsSupported ? 'Aktif' : 'Fallback'}
                      </strong>
                    </span>
                    <span>
                      WebGPU:{' '}
                      <strong className="text-[#CBD5E1]">
                        {capabilities.webGpuSupported ? 'Tersedia' : 'Canvas 2D'}
                      </strong>
                    </span>
                    {capabilities.cpuCores != null && <span>{capabilities.cpuCores} core</span>}
                    {capabilities.deviceMemoryGb != null && <span>~{capabilities.deviceMemoryGb} GB RAM</span>}
                  </div>
                  {result?.analysisMethodSummary && (
                    <span className="text-[10.5px] text-[#93C5FD]">
                      Metode: {result.analysisMethodSummary}
                    </span>
                  )}
                </div>
              )}

              {errorMessage && (
                <div className="flex items-start gap-2 rounded-lg border border-[#EF4444]/40 bg-[#EF4444]/10 p-3 text-xs text-[#FCA5A5]">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{errorMessage}</span>
                </div>
              )}

              {/* Honest Progress Bar */}
              {job && (
                <div className="space-y-2 rounded-lg border border-[#232730] bg-[#14171D] p-4">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="flex items-center gap-2 font-semibold text-[#F4F5F7]">
                      {isRunning && <Loader2 className="h-3.5 w-3.5 animate-spin text-[#FF5A1F]" />}
                      {job.currentOperation}
                    </span>
                    <span className="font-mono text-[#CBD5E1]">{progressPct}%</span>
                  </div>
                  <div className="h-2 w-full overflow-hidden rounded-full bg-[#232730]">
                    <div
                      className="h-full bg-[#FF5A1F] transition-all duration-300"
                      style={{ width: `${progressPct}%` }}
                    />
                  </div>
                  {job.currentAssetName && (
                    <p className="text-[11px] text-[#9CA3B0]">
                      File aktif: <span className="text-[#E2E8F0]">{job.currentAssetName}</span>
                    </p>
                  )}
                  {job.totalDurationMs != null && !isRunning && (
                    <p className="text-[11px] text-[#8B93A1]">
                      Total waktu proses: {(job.totalDurationMs / 1000).toFixed(1)} detik • Revisi otomatis: {job.revisionCount}/{job.maxRevisions}
                    </p>
                  )}
                </div>
              )}

              {/* Stage Timeline */}
              <div className="grid gap-1.5 sm:grid-cols-2">
                {ALL_PRODUCTION_STAGES.map((stageKey) => {
                  const rec = job?.timings[stageKey];
                  const status = rec?.status ?? 'pending';
                  return (
                    <div
                      key={stageKey}
                      className={`flex items-start justify-between gap-2 rounded-md border px-3 py-2 text-[11.5px] ${
                        status === 'running'
                          ? 'border-[#FF5A1F]/70 bg-[#FF5A1F]/10'
                          : status === 'done'
                            ? 'border-[#22C55E]/30 bg-[#101A14]'
                            : status === 'warning'
                              ? 'border-[#F59E0B]/35 bg-[#1B160C]'
                              : status === 'failed'
                                ? 'border-[#EF4444]/40 bg-[#1E1010]'
                                : 'border-[#232730] bg-[#13161C]'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 font-semibold text-[#E2E8F0]">
                          {status === 'running' ? (
                            <Loader2 className="h-3 w-3 shrink-0 animate-spin text-[#FF5A1F]" />
                          ) : status === 'done' ? (
                            <CheckCircle2 className="h-3 w-3 shrink-0 text-[#4ADE80]" />
                          ) : status === 'warning' ? (
                            <AlertTriangle className="h-3 w-3 shrink-0 text-[#FBBF24]" />
                          ) : status === 'failed' ? (
                            <AlertCircle className="h-3 w-3 shrink-0 text-[#F87171]" />
                          ) : (
                            <Clock className="h-3 w-3 shrink-0 text-[#6E7685]" />
                          )}
                          <span className="truncate">{STAGE_LABELS[stageKey]}</span>
                        </div>
                        {rec?.detail && (
                          <p className="mt-0.5 line-clamp-2 text-[10.5px] text-[#9CA3B0]">
                            {rec.detail}
                          </p>
                        )}
                      </div>
                      <div className="flex shrink-0 flex-col items-end gap-1">
                        <ProvenanceBadge prov={rec?.provenance} />
                        {typeof rec?.durationMs === 'number' && status !== 'running' && (
                          <span className="font-mono text-[10px] text-[#6E7685]">
                            {(rec.durationMs / 1000).toFixed(1)}s
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>

              {job && job.warnings.length > 0 && (
                <div className="space-y-1 rounded-lg border border-[#F59E0B]/35 bg-[#1A150B] p-3 text-[11.5px] text-[#FDE68A]">
                  <div className="font-semibold">Catatan & Peringatan</div>
                  <ul className="list-disc space-y-0.5 pl-4">
                    {job.warnings.map((w, i) => (
                      <li key={i}>{w}</li>
                    ))}
                  </ul>
                </div>
              )}

              {job?.logs && job.logs.length > 0 && (
                <div className="space-y-1.5 rounded-lg border border-[#232730] bg-[#111318] p-3">
                  <div className="flex items-center justify-between text-[11px] font-semibold text-[#CBD5E1]">
                    <span>Log Eksekusi ({job.logs.length})</span>
                    {result?.aiUsage && result.aiUsage.length > 0 && (
                      <span className="font-mono text-[10px] text-[#93C5FD]">
                        {summarizeAIUsage(result.aiUsage).totalCalls} panggilan AI ·{' '}
                        {summarizeAIUsage(result.aiUsage).modelsUsed.join(', ')}
                      </span>
                    )}
                  </div>
                  <div className="max-h-36 space-y-1 overflow-y-auto pr-1 font-mono text-[10.5px]">
                    {job.logs.slice(-24).map((entry) => (
                      <div key={entry.id} className="flex items-start justify-between gap-2 text-[#9CA3B0]">
                        <span className={entry.level === 'warning' ? 'text-[#FCD34D]' : entry.level === 'error' ? 'text-[#FCA5A5]' : ''}>
                          [{entry.stage}] {entry.message}
                        </span>
                        <ProvenanceBadge prov={entry.provenance} />
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {tab === 'intelligence' && (
            <div className="space-y-4">
              {!result ? (
                <div className="rounded-lg border border-[#232730] bg-[#14171D] p-8 text-center text-xs text-[#9CA3B0]">
                  Jalankan <strong className="text-[#F4F5F7]">PRODUKSI VIDEO OTOMATIS</strong> terlebih dahulu untuk melihat hasil ekstraksi Master Brief, analisa semua media, deteksi duplikat, dan opsi alur cerita.
                </div>
              ) : (
                <>
                  {/* Master Brief Summary */}
                  <section className="space-y-2 rounded-lg border border-[#232730] bg-[#14171D] p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="text-xs font-bold text-[#F4F5F7]">
                        Master Brief Intelligence ({result.briefSpec.chunkCount} segmen)
                      </h3>
                      <ProvenanceBadge prov={result.briefSpec.parsedWith} />
                    </div>
                    <p className="text-[11.5px] text-[#9CA3B0]">
                      Durasi {result.briefSpec.constraints.minDurationSec}–{result.briefSpec.constraints.maxDurationSec}s • Rasio {result.briefSpec.constraints.aspectRatio} • {result.briefSpec.rules.filter((r) => r.mandatory).length} aturan wajib • {result.briefSpec.conflicts.length} konflik
                    </p>
                    {result.briefSpec.missingRequiredMaterials.length > 0 && (
                      <div className="rounded border border-[#F59E0B]/40 bg-[#F59E0B]/10 p-2 text-[11px] text-[#FCD34D]">
                        Bahan wajib belum lengkap: {result.briefSpec.missingRequiredMaterials.map((m) => m.label).join(', ')}
                      </div>
                    )}
                    <div className="grid gap-1.5 pt-1 sm:grid-cols-2">
                      {result.briefSpec.rules.slice(0, 12).map((rule) => (
                        <div
                          key={rule.ruleId}
                          className="rounded border border-[#232730] bg-[#0F1115] px-2.5 py-1.5 text-[11px]"
                        >
                          <div className="flex items-center justify-between gap-1">
                            <span className="font-semibold uppercase text-[#CBD5E1]">
                              {rule.category}
                            </span>
                            {rule.mandatory && (
                              <span className="text-[9.5px] font-bold text-[#FF7340]">WAJIB</span>
                            )}
                          </div>
                          <p className="text-[#9CA3B0]">{rule.normalizedInstruction}</p>
                        </div>
                      ))}
                    </div>
                    {result.briefSpec.constraintTaxonomy && (
                      <div className="grid gap-1.5 pt-2 text-[10.5px] sm:grid-cols-3">
                        <div className="rounded border border-[#232730] bg-[#0F1115] p-2">
                          <div className="font-semibold text-[#FF956B]">Aturan Wajib ({result.briefSpec.constraintTaxonomy.mandatoryRules.length})</div>
                          <div className="mt-0.5 line-clamp-3 text-[#9CA3B0]">
                            {result.briefSpec.constraintTaxonomy.mandatoryRules.join(' • ') || 'Tidak ada syarat wajib khusus.'}
                          </div>
                        </div>
                        <div className="rounded border border-[#232730] bg-[#0F1115] p-2">
                          <div className="font-semibold text-[#93C5FD]">Preferensi & Genre ({result.briefSpec.detectedGenre ?? result.briefSpec.mode})</div>
                          <div className="mt-0.5 line-clamp-3 text-[#9CA3B0]">
                            {result.briefSpec.constraintTaxonomy.userPreferences.join(' • ')}
                          </div>
                        </div>
                        <div className="rounded border border-[#232730] bg-[#0F1115] p-2">
                          <div className="font-semibold text-[#CBD5E1]">Aturan Platform & Perangkat</div>
                          <div className="mt-0.5 line-clamp-3 text-[#9CA3B0]">
                            {[
                              ...result.briefSpec.constraintTaxonomy.platformRules,
                              ...result.briefSpec.constraintTaxonomy.technicalConstraints.slice(0, 1),
                            ].join(' • ')}
                          </div>
                        </div>
                      </div>
                    )}
                  </section>

                  {/* Creative Direction Rationale */}
                  <section className="space-y-1.5 rounded-lg border border-[#232730] bg-[#14171D] p-4 text-[11.5px]">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="text-xs font-bold text-[#F4F5F7]">
                        Alasan Keputusan Kreatif ({result.direction.styleId} · {result.direction.cuttingRhythm})
                      </h3>
                      <ProvenanceBadge prov={result.direction.provenance} />
                    </div>
                    <p className="text-[#CBD5E1]">{result.direction.directorNote}</p>
                    <p className="text-[10.5px] text-[#8B93A1]">
                      Transisi: {result.direction.transitionStrategy} • SFX: {result.direction.audioStrategy.sfxPack} ({Math.round(result.direction.audioStrategy.sfxVolume * 100)}%) • BGM Ducking: {result.direction.audioStrategy.bgmDucking ? 'Aktif' : 'Nonaktif'}
                    </p>
                  </section>

                  {/* Media & Duplicate Summary */}
                  <section className="space-y-2 rounded-lg border border-[#232730] bg-[#14171D] p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="text-xs font-bold text-[#F4F5F7]">
                        Media & Semantic Index ({result.semanticIndex.analyzedAssets}/{result.semanticIndex.totalAssets} file)
                      </h3>
                      <ProvenanceBadge prov={result.semanticIndex.builtWith} />
                    </div>
                    {result.semanticIndex.duplicates.length > 0 && (
                      <p className="text-[11px] text-[#FCD34D]">
                        {result.semanticIndex.duplicates.length} grup duplikat/varian rasio terdeteksi & dihindari otomatis.
                      </p>
                    )}
                    <div className="max-h-56 space-y-1.5 overflow-y-auto pr-1">
                      {result.assetAnalyses.map((an) => (
                        <div
                          key={an.assetId}
                          className="flex items-center justify-between gap-2 rounded border border-[#232730] bg-[#0F1115] px-2.5 py-1.5 text-[11px]"
                        >
                          <div className="min-w-0">
                            <div className="truncate font-medium text-[#E2E8F0]">{an.name}</div>
                            <div className="truncate text-[10.5px] text-[#8B93A1]">
                              {an.inferredCategory} • {an.duration.toFixed(1)}s • {an.transcriptRows.length} baris dialog • {an.audio.audioPeaks.length} puncak audio
                            </div>
                          </div>
                          <ProvenanceBadge prov={an.provenance} />
                        </div>
                      ))}
                    </div>
                  </section>

                  {/* Story Candidates Switcher */}
                  <section className="space-y-2 rounded-lg border border-[#232730] bg-[#14171D] p-4">
                    <h3 className="flex items-center gap-1.5 text-xs font-bold text-[#F4F5F7]">
                      <Layers className="h-3.5 w-3.5 text-[#FF5A1F]" />
                      Kandidat Alur Cerita ({result.storyPlan.candidates.length})
                    </h3>
                    <div className="grid gap-2 sm:grid-cols-2">
                      {result.storyPlan.candidates.map((cand) => {
                        const active = cand.candidateId === result.storyPlan.selectedCandidateId;
                        return (
                          <div
                            key={cand.candidateId}
                            className={`flex flex-col justify-between gap-2 rounded-lg border p-3 text-[11.5px] ${
                              active
                                ? 'border-[#FF5A1F]/70 bg-[#FF5A1F]/10'
                                : 'border-[#232730] bg-[#0F1115]'
                            }`}
                          >
                            <div>
                              <div className="flex items-center justify-between gap-2">
                                <span className="font-semibold text-[#F4F5F7]">{cand.title}</span>
                                <span className="font-mono text-[11px] text-[#FF7340]">
                                  {cand.score.weightedTotal}/100
                                </span>
                              </div>
                              <p className="mt-1 text-[10.5px] text-[#9CA3B0]">{cand.summary}</p>
                              {cand.aiRationale && (
                                <p className="mt-0.5 text-[10px] text-[#93C5FD]/90">
                                  Alasan: {cand.aiRationale}
                                </p>
                              )}
                              <p className="mt-1 text-[10.5px] text-[#6E7685]">
                                {cand.moments.length} potongan • ~{cand.estimatedDurationSec}s • Kepatuhan {cand.score.briefCompliance}/100
                              </p>
                            </div>
                            {!active && (
                              <button
                                type="button"
                                disabled={isRunning}
                                onClick={() =>
                                  onStartProduction({
                                    shouldRender,
                                    resolution,
                                    qualityProfile,
                                    preferredCandidateId: cand.candidateId,
                                    startFromStage: 'planning_story',
                                  })
                                }
                                className="w-fit rounded border border-[#3A404D] bg-[#181B21] px-2.5 py-1 text-[11px] font-medium text-[#E2E8F0] hover:border-[#FF5A1F]"
                              >
                                Gunakan Alur Ini
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </section>
                </>
              )}
            </div>
          )}

          {tab === 'review' && (
            <div className="space-y-4">
              {!result ? (
                <div className="rounded-lg border border-[#232730] bg-[#14171D] p-8 text-center text-xs text-[#9CA3B0]">
                  Belum ada hasil produksi. Klik <strong className="text-[#F4F5F7]">PRODUKSI VIDEO OTOMATIS</strong> pada tab Monitor.
                </div>
              ) : (
                <div className="grid gap-4 lg:grid-cols-12">
                  {/* Left: Actual rendered video preview */}
                  <div className="space-y-3 lg:col-span-5">
                    <div className="overflow-hidden rounded-lg border border-[#232730] bg-black">
                      {renderedUrl ? (
                        <video
                          src={renderedUrl}
                          controls
                          playsInline
                          className="mx-auto max-h-[380px] w-full object-contain"
                        />
                      ) : (
                        <div className="flex h-64 flex-col items-center justify-center gap-2 p-4 text-center text-xs text-[#9CA3B0]">
                          <Film className="h-8 w-8 text-[#525866]" />
                          <span>Video akhir belum dirender. Timeline sudah terpasang di Studio dan siap diedit atau dirender.</span>
                          <button
                            type="button"
                            disabled={isRunning}
                            onClick={() => onRerenderManualEdit(resolution)}
                            className="mt-1 inline-flex items-center gap-1.5 rounded-md bg-[#FF5A1F] px-3 py-1.5 text-xs font-semibold text-[#0B0C0E] hover:bg-[#FF7340]"
                          >
                            <RefreshCw className="h-3.5 w-3.5" />
                            Render & Inspeksi Sekarang
                          </button>
                        </div>
                      )}
                    </div>

                    {/* Downloads */}
                    <div className="space-y-2 rounded-lg border border-[#232730] bg-[#14171D] p-3">
                      <div className="text-xs font-bold text-[#F4F5F7]">Paket Publikasi</div>
                      <div className="grid grid-cols-2 gap-1.5">
                        <button
                          type="button"
                          disabled={!result.renderResult}
                          onClick={() => {
                            if (result.renderResult) {
                              downloadBlob(
                                result.renderResult.blob,
                                `${safeFileBase}.${result.renderResult.extension}`
                              );
                            }
                          }}
                          className="inline-flex items-center justify-center gap-1.5 rounded bg-[#FF5A1F] px-2.5 py-2 text-[11px] font-bold text-[#0B0C0E] hover:bg-[#FF7340] disabled:bg-[#232730] disabled:text-[#6E7685]"
                        >
                          <Download className="h-3.5 w-3.5" />
                          {result.renderResult ? result.renderResult.extension.toUpperCase() : 'Video'}
                        </button>
                        <button
                          type="button"
                          disabled={!result.publicationPackage.thumbnailBlob}
                          onClick={() => {
                            if (result.publicationPackage.thumbnailBlob) {
                              downloadBlob(
                                result.publicationPackage.thumbnailBlob,
                                `${safeFileBase}-cover.jpg`
                              );
                            }
                          }}
                          className="inline-flex items-center justify-center gap-1.5 rounded border border-[#2E3440] bg-[#1A1E26] px-2.5 py-2 text-[11px] font-medium text-[#E2E8F0] hover:border-[#FF5A1F] disabled:opacity-40"
                        >
                          <ImageIcon className="h-3.5 w-3.5" />
                          Cover JPG
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            downloadText(
                              result.publicationPackage.fullCaption,
                              `${safeFileBase}-caption.txt`
                            )
                          }
                          className="inline-flex items-center justify-center gap-1.5 rounded border border-[#2E3440] bg-[#1A1E26] px-2.5 py-1.5 text-[11px] font-medium text-[#E2E8F0] hover:border-[#FF5A1F]"
                        >
                          <FileText className="h-3.5 w-3.5" />
                          Caption
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            downloadText(
                              result.publicationPackage.srtContent,
                              `${safeFileBase}.srt`
                            )
                          }
                          className="inline-flex items-center justify-center gap-1.5 rounded border border-[#2E3440] bg-[#1A1E26] px-2.5 py-1.5 text-[11px] font-medium text-[#E2E8F0] hover:border-[#FF5A1F]"
                        >
                          <Subtitles className="h-3.5 w-3.5" />
                          SRT
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            downloadText(
                              result.publicationPackage.edlJson,
                              `${safeFileBase}-edl.json`,
                              'application/json'
                            )
                          }
                          className="inline-flex items-center justify-center gap-1.5 rounded border border-[#2E3440] bg-[#1A1E26] px-2.5 py-1.5 text-[11px] font-medium text-[#E2E8F0] hover:border-[#FF5A1F]"
                        >
                          <FileJson className="h-3.5 w-3.5" />
                          EDL JSON
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            downloadText(
                              formatQCReportText(result.publicationPackage),
                              `${safeFileBase}-qc-report.txt`
                            )
                          }
                          className="inline-flex items-center justify-center gap-1.5 rounded border border-[#2E3440] bg-[#1A1E26] px-2.5 py-1.5 text-[11px] font-medium text-[#E2E8F0] hover:border-[#FF5A1F]"
                        >
                          <ShieldCheck className="h-3.5 w-3.5" />
                          Laporan QC
                        </button>
                      </div>
                      <button
                        type="button"
                        disabled={isRunning}
                        onClick={() => onRerenderManualEdit(resolution)}
                        className="flex w-full items-center justify-center gap-1.5 rounded border border-[#3A404D] bg-[#0F1115] px-2.5 py-1.5 text-[11px] font-medium text-[#CBD5E1] hover:border-[#FF5A1F]"
                      >
                        <RefreshCw className="h-3 w-3" />
                        Render Ulang & QC Setelah Edit Manual
                      </button>
                    </div>
                  </div>

                  {/* Right: Scores, QC Findings & Revisions */}
                  <div className="space-y-3 lg:col-span-7">
                    {/* Publication Status Banner */}
                    <div
                      className={`flex items-start gap-2.5 rounded-lg border p-3 ${
                        result.qcReport.scores.publicationStatus === 'READY'
                          ? 'border-[#22C55E]/40 bg-[#101C14]'
                          : result.qcReport.scores.publicationStatus === 'READY_WITH_WARNINGS'
                            ? 'border-[#F59E0B]/40 bg-[#1A150B]'
                            : 'border-[#EF4444]/40 bg-[#1D1010]'
                      }`}
                    >
                      {result.qcReport.scores.publicationStatus === 'READY' ? (
                        <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-[#4ADE80]" />
                      ) : (
                        <ShieldAlert
                          className={`mt-0.5 h-5 w-5 shrink-0 ${
                            result.qcReport.scores.publicationStatus === 'BLOCKED'
                              ? 'text-[#F87171]'
                              : 'text-[#FBBF24]'
                          }`}
                        />
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2 text-xs font-bold text-[#F4F5F7]">
                          <span>Status: {result.qcReport.scores.publicationStatus}</span>
                          <ProvenanceBadge prov={result.qcReport.criticProvenance} />
                        </div>
                        <p className="mt-0.5 text-[11.5px] text-[#CBD5E1]">{result.qcReport.summary}</p>
                      </div>
                    </div>

                    {/* Strictly Separated Scores */}
                    <div className="grid grid-cols-3 gap-2">
                      <div className="rounded-lg border border-[#232730] bg-[#14171D] p-2.5">
                        <div className="text-[10px] font-semibold uppercase text-[#8B93A1]">
                          Kepatuhan Wajib
                        </div>
                        <div className="mt-0.5 font-mono text-lg font-bold text-[#F4F5F7]">
                          {result.qcReport.scores.mandatoryComplianceScore}
                          <span className="text-xs text-[#6E7685]">/100</span>
                        </div>
                      </div>
                      <div className="rounded-lg border border-[#232730] bg-[#14171D] p-2.5">
                        <div className="text-[10px] font-semibold uppercase text-[#8B93A1]">
                          Kualitas Teknis
                        </div>
                        <div className="mt-0.5 font-mono text-lg font-bold text-[#F4F5F7]">
                          {result.qcReport.scores.technicalQualityScore}
                          <span className="text-xs text-[#6E7685]">/100</span>
                        </div>
                      </div>
                      <div className="rounded-lg border border-[#232730] bg-[#14171D] p-2.5">
                        <div className="text-[10px] font-semibold uppercase text-[#8B93A1]">
                          Estimasi Kreatif
                        </div>
                        <div className="mt-0.5 font-mono text-lg font-bold text-[#F4F5F7]">
                          {result.qcReport.scores.creativeQualityScore}
                          <span className="text-xs text-[#6E7685]">/100</span>
                        </div>
                        <div className="text-[9.5px] text-[#6E7685]">Bukan jaminan viral</div>
                      </div>
                    </div>

                    {/* Caption Preview */}
                    <div className="space-y-1 rounded-lg border border-[#232730] bg-[#14171D] p-3 text-[11.5px]">
                      <div className="font-semibold text-[#F4F5F7]">Hook & Caption Final</div>
                      <p className="text-[#FF956B]">Hook: {result.publicationPackage.hookText || '-'}</p>
                      <p className="whitespace-pre-wrap text-[#CBD5E1]">
                        {result.publicationPackage.fullCaption}
                      </p>
                    </div>

                    {/* QC Findings */}
                    <div className="space-y-1.5 rounded-lg border border-[#232730] bg-[#14171D] p-3">
                      <div className="text-xs font-bold text-[#F4F5F7]">
                        Temuan Inspeksi QC ({result.qcReport.findings.length})
                      </div>
                      <div className="max-h-52 space-y-1.5 overflow-y-auto pr-1">
                        {result.qcReport.findings.map((f) => (
                          <div
                            key={f.issueId}
                            className="rounded border border-[#232730] bg-[#0F1115] p-2 text-[11px]"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-semibold text-[#E2E8F0]">
                                {f.category}
                                {f.mandatory ? ' • WAJIB' : ''}
                              </span>
                              <QCStatusBadge status={f.status} />
                            </div>
                            <p className="mt-0.5 text-[#CBD5E1]">{f.explanation}</p>
                            <p className="mt-0.5 text-[10.5px] text-[#8B93A1]">Bukti: {f.evidence}</p>
                          </div>
                        ))}
                      </div>
                    </div>

                    {/* Revision History */}
                    {result.revisions.length > 0 && (
                      <div className="space-y-1 rounded-lg border border-[#232730] bg-[#14171D] p-3 text-[11px]">
                        <div className="font-bold text-[#F4F5F7]">
                          Riwayat Revisi Otomatis ({result.revisions.length})
                        </div>
                        {result.revisions.map((r) => (
                          <div key={r.revisionIndex} className="text-[#CBD5E1]">
                            #{r.revisionIndex}: kepatuhan {r.beforeComplianceScore}→{r.afterComplianceScore ?? r.beforeComplianceScore}, teknis {r.beforeTechnicalScore}→{r.afterTechnicalScore ?? r.beforeTechnicalScore} — {r.actions.map((a) => a.description).join('; ')}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
