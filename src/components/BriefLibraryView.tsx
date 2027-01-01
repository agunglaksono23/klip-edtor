import { useState } from 'react';
import { ArrowRight, Loader2, Plus, Search, Sparkles, Trash2, Wand2 } from 'lucide-react';
import { CLIPPING_MODE_META } from '../data/seedData';
import type { CampaignBrief, ClippingMode } from '../types/clip';
import { parseRawBriefText } from '../utils/briefEngine';

interface BriefLibraryViewProps {
  briefs: CampaignBrief[];
  activeBriefId: string;
  onUseBrief: (brief: CampaignBrief) => void;
  onCreateBrief: (brief: CampaignBrief) => void;
  onDeleteBrief: (briefId: string) => void;
  onAiParseRawBrief: (rawBrief: string) => Promise<Partial<CampaignBrief>>;
}

export function BriefLibraryView({
  briefs,
  activeBriefId,
  onUseBrief,
  onCreateBrief,
  onDeleteBrief,
  onAiParseRawBrief,
}: BriefLibraryViewProps) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<'all' | 'preset' | 'campaign'>('all');
  const [showForm, setShowForm] = useState(false);

  const [title, setTitle] = useState('');
  const [mode, setMode] = useState<ClippingMode>('custom');
  const [platform, setPlatform] = useState('Konten.com / TryBuzzer / Whop');
  const [rawBrief, setRawBrief] = useState('');
  const [minDuration, setMinDuration] = useState(10);
  const [maxDuration, setMaxDuration] = useState(90);
  const [maxHookPercent, setMaxHookPercent] = useState(0);
  const [hashtags, setHashtags] = useState('');
  const [cta, setCta] = useState('');
  const [banned, setBanned] = useState('hoaks, sara, bot');
  const [requireBumper, setRequireBumper] = useState(false);
  const [requireReaksi, setRequireReaksi] = useState(false);
  const [parsingAi, setParsingAi] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const filtered = briefs.filter((b) => {
    if (filter === 'preset' && !b.isPreset) return false;
    if (filter === 'campaign' && b.isPreset) return false;
    const q = query.trim().toLowerCase();
    return (
      !q ||
      b.title.toLowerCase().includes(q) ||
      b.platform.toLowerCase().includes(q) ||
      CLIPPING_MODE_META[b.mode].label.toLowerCase().includes(q)
    );
  });

  const applyParsedFields = (parsed: Partial<CampaignBrief>) => {
    if (parsed.title && !title.trim()) setTitle(parsed.title);
    if (parsed.mode) setMode(parsed.mode);
    if (parsed.minDuration) setMinDuration(parsed.minDuration);
    if (parsed.maxDuration) setMaxDuration(parsed.maxDuration);
    if (typeof parsed.maxHookPercent === 'number') setMaxHookPercent(parsed.maxHookPercent);
    if (parsed.requiredHashtags) setHashtags(parsed.requiredHashtags.join(', '));
    if (parsed.requiredCta) setCta(parsed.requiredCta);
    if (parsed.bannedWords) setBanned(parsed.bannedWords.join(', '));
    if (parsed.requireBumperEnding !== undefined) setRequireBumper(Boolean(parsed.requireBumperEnding));
    if (parsed.requireReactionFootage !== undefined) setRequireReaksi(Boolean(parsed.requireReactionFootage));
  };

  const handleLocalParse = () => {
    applyParsedFields(parseRawBriefText(rawBrief));
  };

  const handleAiParse = async () => {
    setFormError(null);
    setParsingAi(true);
    try {
      const parsed = await onAiParseRawBrief(rawBrief);
      applyParsedFields(parsed);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Gagal mengurai brief.');
    } finally {
      setParsingAi(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) {
      setFormError('Judul template atau campaign wajib diisi.');
      return;
    }
    setFormError(null);
    const parsed = parseRawBriefText(rawBrief);
    const created: CampaignBrief = {
      id: `brief-custom-${Date.now()}`,
      title: title.trim(),
      version: 'Kustom',
      mode,
      createdDate: new Date().toLocaleDateString('id-ID', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
      }),
      platform: platform.trim() || 'Campaign',
      allowedPlatforms: parsed.allowedPlatforms ?? ['TikTok', 'Instagram', 'YouTube Shorts'],
      objective: rawBrief.trim().slice(0, 180) || title.trim(),
      rawBrief: rawBrief.trim(),
      aspectRatio: parsed.aspectRatio ?? '9:16',
      minDuration: Math.max(3, Number(minDuration) || 10),
      maxDuration: Math.max(10, Number(maxDuration) || 90),
      maxHookPercent: Math.max(0, Math.min(90, Number(maxHookPercent) || 0)),
      requireReactionFootage: requireReaksi,
      requireMixingAsset: requireReaksi,
      requireBumperEnding: requireBumper,
      bumperLabel: requireBumper ? 'Ending / Bumper Wajib' : '',
      requiredHashtags: hashtags
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
      requiredCta: cta.trim(),
      optionalScreenLabel: '',
      bannedWords: banned
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
      narratives: [],
      recommendedHooks: parsed.recommendedHooks ?? [],
      castList: [],
      materialSlots: [
        ...(requireReaksi
          ? [{ category: 'reaksi' as const, label: 'Reaksi / Testimoni', required: true }]
          : []),
        { category: 'trailer', label: 'Video Utama', required: !requireReaksi },
        { category: 'bloopers', label: 'B-Roll / Pendukung', required: false },
        { category: 'music', label: 'Musik / BGM', required: false },
        ...(requireBumper
          ? [{ category: 'bumper' as const, label: 'Ending / Bumper Wajib', required: true }]
          : []),
      ],
      defaultCaptionStyle: 'clean-editorial',
      isCustom: true,
    };
    onCreateBrief(created);
    setTitle('');
    setRawBrief('');
    setShowForm(false);
  };

  return (
    <main className="mx-auto w-full max-w-6xl px-4 py-8 sm:px-6">
      <div className="flex flex-col gap-4 border-b border-[#232730] pb-6 sm:flex-row sm:items-end sm:justify-between">
        <div className="space-y-1">
          <h1 className="text-2xl font-bold tracking-tight text-[#F4F5F7]">
            Template & Brief
          </h1>
          <p className="max-w-2xl text-sm text-[#9CA3B0]">
            Pilih mode clipping siap pakai (podcast, reaksi, gaming, affiliate, film) atau tempel brief campaign apa pun untuk diurai otomatis dengan AI.
          </p>
        </div>

        <button
          type="button"
          onClick={() => setShowForm((v) => !v)}
          className="inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-lg bg-[#FF5A1F] px-4 py-2 text-xs font-semibold text-[#0B0C0E] hover:bg-[#FF7340]"
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
          {showForm ? 'Tutup Form' : 'Buat Brief Baru'}
        </button>
      </div>

      {showForm && (
        <form onSubmit={handleSubmit} className="mt-6 space-y-4 rounded-xl border border-[#232730] bg-[#111317] p-5">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label htmlFor="nb-raw" className="text-xs font-medium text-[#9CA3B0]">
                Tempel Panduan Brief (Opsional)
              </label>
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  disabled={parsingAi}
                  onClick={handleAiParse}
                  className="inline-flex items-center gap-1 text-xs font-semibold text-[#FF5A1F] hover:text-[#FF7340] disabled:opacity-50"
                >
                  {parsingAi ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  Urai dengan Gemini AI
                </button>
                <button
                  type="button"
                  onClick={handleLocalParse}
                  className="inline-flex items-center gap-1 text-xs text-[#6E7685] hover:text-[#9CA3B0]"
                  title="Cadangan cepat jika koneksi API sedang gangguan"
                >
                  <Wand2 className="h-3 w-3" aria-hidden="true" />
                  Cadangan
                </button>
              </div>
            </div>
            <textarea
              id="nb-raw"
              rows={4}
              value={rawBrief}
              onChange={(e) => setRawBrief(e.target.value)}
              placeholder="Tempel seluruh panduan campaign di sini..."
              className="w-full rounded-lg border border-[#232730] bg-[#0B0C0E] px-3 py-2 text-xs leading-relaxed text-[#F4F5F7] focus:border-[#FF5A1F] focus:outline-none"
            />
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div className="space-y-1">
              <label htmlFor="nb-title" className="block text-xs text-[#9CA3B0]">Nama</label>
              <input
                id="nb-title"
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Mis: Podcast Episode 12"
                className="w-full rounded-lg border border-[#232730] bg-[#0B0C0E] px-3 py-2 text-xs text-[#F4F5F7]"
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="nb-mode" className="block text-xs text-[#9CA3B0]">Mode Clipping</label>
              <select
                id="nb-mode"
                value={mode}
                onChange={(e) => setMode(e.target.value as ClippingMode)}
                className="w-full rounded-lg border border-[#232730] bg-[#0B0C0E] px-3 py-2 text-xs text-[#F4F5F7]"
              >
                {Object.entries(CLIPPING_MODE_META).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <label htmlFor="nb-plat" className="block text-xs text-[#9CA3B0]">Platform</label>
              <input
                id="nb-plat"
                type="text"
                value={platform}
                onChange={(e) => setPlatform(e.target.value)}
                className="w-full rounded-lg border border-[#232730] bg-[#0B0C0E] px-3 py-2 text-xs text-[#F4F5F7]"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="space-y-1">
              <label htmlFor="nb-min" className="block text-xs text-[#9CA3B0]">Min (dtk)</label>
              <input
                id="nb-min"
                type="number"
                value={minDuration}
                onChange={(e) => setMinDuration(Number(e.target.value))}
                className="w-full rounded-lg border border-[#232730] bg-[#0B0C0E] px-3 py-2 font-mono text-xs text-[#F4F5F7] tabular-nums"
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="nb-max" className="block text-xs text-[#9CA3B0]">Maks (dtk)</label>
              <input
                id="nb-max"
                type="number"
                value={maxDuration}
                onChange={(e) => setMaxDuration(Number(e.target.value))}
                className="w-full rounded-lg border border-[#232730] bg-[#0B0C0E] px-3 py-2 font-mono text-xs text-[#F4F5F7] tabular-nums"
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="nb-hook" className="block text-xs text-[#9CA3B0]">Maks Hook (%)</label>
              <input
                id="nb-hook"
                type="number"
                value={maxHookPercent}
                onChange={(e) => setMaxHookPercent(Number(e.target.value))}
                className="w-full rounded-lg border border-[#232730] bg-[#0B0C0E] px-3 py-2 font-mono text-xs text-[#F4F5F7] tabular-nums"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <input
              type="text"
              value={hashtags}
              onChange={(e) => setHashtags(e.target.value)}
              placeholder="#Hashtag1, #Hashtag2"
              className="rounded-lg border border-[#232730] bg-[#0B0C0E] px-3 py-2 text-xs text-[#F4F5F7]"
            />
            <input
              type="text"
              value={cta}
              onChange={(e) => setCta(e.target.value)}
              placeholder="CTA wajib (opsional)"
              className="rounded-lg border border-[#232730] bg-[#0B0C0E] px-3 py-2 text-xs text-[#F4F5F7]"
            />
            <input
              type="text"
              value={banned}
              onChange={(e) => setBanned(e.target.value)}
              placeholder="Kata terlarang (pisah koma)"
              className="rounded-lg border border-[#232730] bg-[#0B0C0E] px-3 py-2 text-xs text-[#F4F5F7]"
            />
          </div>

          <div className="flex flex-wrap gap-5 text-xs text-[#F4F5F7]">
            <label className="inline-flex cursor-pointer items-center gap-2">
              <input
                type="checkbox"
                checked={requireReaksi}
                onChange={(e) => setRequireReaksi(e.target.checked)}
                className="accent-[#FF5A1F]"
              />
              Wajib footage Reaksi / UGC
            </label>
            <label className="inline-flex cursor-pointer items-center gap-2">
              <input
                type="checkbox"
                checked={requireBumper}
                onChange={(e) => setRequireBumper(e.target.checked)}
                className="accent-[#FF5A1F]"
              />
              Wajib Ending / Bumper di akhir
            </label>
          </div>

          {formError && <p className="text-xs text-[#FCA5A5]" role="alert">{formError}</p>}

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowForm(false)}
              className="rounded-lg border border-[#232730] px-4 py-2 text-xs text-[#9CA3B0]"
            >
              Batal
            </button>
            <button
              type="submit"
              className="rounded-lg bg-[#F4F5F7] px-4 py-2 text-xs font-semibold text-[#0B0C0E] hover:bg-white"
            >
              Simpan
            </button>
          </div>
        </form>
      )}

      {/* Filter Bar + Search */}
      <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1 rounded-lg bg-[#111317] p-1">
          {(
            [
              { id: 'all', label: 'Semua' },
              { id: 'preset', label: 'Mode Siap Pakai' },
              { id: 'campaign', label: 'Campaign' },
            ] as const
          ).map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setFilter(f.id)}
              className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                filter === f.id
                  ? 'bg-[#252A34] text-[#F4F5F7]'
                  : 'text-[#9CA3B0] hover:text-[#F4F5F7]'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>

        <div className="relative w-full max-w-xs">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#6E7685]" aria-hidden="true" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Cari mode atau campaign..."
            className="w-full rounded-lg border border-[#232730] bg-[#111317] py-1.5 pl-8 pr-3 text-xs text-[#F4F5F7] focus:border-[#FF5A1F] focus:outline-none"
          />
        </div>
      </div>

      {(() => {
        const renderCard = (b: CampaignBrief) => {
          const isCurrent = b.id === activeBriefId;
          return (
            <article
              key={b.id}
              className={`flex flex-col justify-between rounded-xl border p-4 ${
                isCurrent ? 'border-[#FF5A1F] bg-[#181B21]' : 'border-[#232730] bg-[#111317]'
              }`}
            >
              <div className="space-y-2">
                <div className="text-[11px] text-[#9CA3B0]">
                  <span>{CLIPPING_MODE_META[b.mode].shortLabel}</span>
                  <span className="mx-1.5" aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums">{b.minDuration}–{b.maxDuration}s</span>
                  <span className="mx-1.5" aria-hidden="true">·</span>
                  <span>{b.aspectRatio}</span>
                </div>
                <h2 className="text-[15px] font-semibold text-[#F4F5F7]">{b.title}</h2>
                <p className="text-xs leading-relaxed text-[#9CA3B0]">{b.objective}</p>
              </div>

              <div className="mt-4 flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => onUseBrief(b)}
                  className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-[#F4F5F7] px-3 py-1.5 text-xs font-semibold text-[#0B0C0E] hover:bg-white"
                >
                  {isCurrent ? 'Aktif' : 'Pakai'}
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
                {b.isCustom && (
                  <button
                    type="button"
                    onClick={() => onDeleteBrief(b.id)}
                    aria-label={`Hapus ${b.title}`}
                    className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[#232730] text-[#9CA3B0] hover:text-[#EF4444]"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                )}
              </div>
            </article>
          );
        };

        const presetList = filtered.filter((b) => b.isPreset);
        const campaignList = filtered.filter((b) => !b.isPreset);

        if (filter !== 'all') {
          return (
            <div className="mt-5 grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
              {filtered.map(renderCard)}
            </div>
          );
        }

        return (
          <div className="mt-6 space-y-8">
            {presetList.length > 0 && (
              <section className="space-y-3">
                <h2 className="text-xs font-semibold tracking-wide text-[#9CA3B0]">
                  Mode Clipping Siap Pakai
                </h2>
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
                  {presetList.map(renderCard)}
                </div>
              </section>
            )}
            {campaignList.length > 0 && (
              <section className="space-y-3">
                <h2 className="text-xs font-semibold tracking-wide text-[#9CA3B0]">
                  Campaign & Contoh Brief
                </h2>
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                  {campaignList.map(renderCard)}
                </div>
              </section>
            )}
          </div>
        );
      })()}
    </main>
  );
}
