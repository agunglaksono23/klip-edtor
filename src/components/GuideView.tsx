import { useEffect, useMemo, useState } from 'react';
import { ExternalLink, Plus, Trash2 } from 'lucide-react';
import { PLATFORM_GUIDES } from '../data/seedData';
import { calculateCpmEarnings, formatCurrencyIdr, formatCurrencyUsd } from '../utils/briefEngine';

type SubmissionStatus = 'Draf' | 'Menunggu ACC' | 'ACC' | 'Revisi' | 'Ditolak';

interface CampaignSubmission {
  id: string;
  campaign: string;
  platform: 'TikTok' | 'Instagram Reels' | 'YouTube Shorts';
  postUrl: string;
  views: number;
  cpmIdr: number;
  status: SubmissionStatus;
  createdAt: number;
}

const STORAGE_TRACKER_KEY = 'klipsiap_campaign_tracker_v1';

const STATUS_OPTIONS: SubmissionStatus[] = ['Draf', 'Menunggu ACC', 'ACC', 'Revisi', 'Ditolak'];

const STATUS_COLORS: Record<SubmissionStatus, string> = {
  Draf: 'text-[#9CA3B0] border-[#2E3440] bg-[#181B21]',
  'Menunggu ACC': 'text-[#FCD34D] border-[#F59E0B]/40 bg-[#1D160B]',
  ACC: 'text-[#86EFAC] border-[#22C55E]/40 bg-[#132219]',
  Revisi: 'text-[#FFB094] border-[#FF5A1F]/40 bg-[#261611]',
  Ditolak: 'text-[#FCA5A5] border-[#EF4444]/40 bg-[#241315]',
};

function loadSubmissions(): CampaignSubmission[] {
  try {
    const raw = localStorage.getItem(STORAGE_TRACKER_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as CampaignSubmission[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function GuideView() {
  const [currency, setCurrency] = useState<'IDR' | 'USD'>('IDR');
  const [views, setViews] = useState(50000);
  const [cpmRate, setCpmRate] = useState(5000);
  const [floorViews, setFloorViews] = useState(5000);
  const [maxCap, setMaxCap] = useState(500000);

  // Persistent Campaign Submission & Earnings Tracker
  const [submissions, setSubmissions] = useState<CampaignSubmission[]>(loadSubmissions);
  const [newCampaign, setNewCampaign] = useState('');
  const [newPlatform, setNewPlatform] = useState<CampaignSubmission['platform']>('TikTok');
  const [newUrl, setNewUrl] = useState('');
  const [newViews, setNewViews] = useState(0);
  const [newCpm, setNewCpm] = useState(5000);
  const [newStatus, setNewStatus] = useState<SubmissionStatus>('Menunggu ACC');

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_TRACKER_KEY, JSON.stringify(submissions));
    } catch {
      // Ignore quota errors
    }
  }, [submissions]);

  const trackerKpi = useMemo(() => {
    const totalClips = submissions.length;
    const accCount = submissions.filter((s) => s.status === 'ACC').length;
    const totalViews = submissions.reduce((sum, s) => sum + Math.max(0, s.views), 0);
    const estEarningsIdr = submissions.reduce((sum, s) => {
      if (s.status === 'Ditolak') return sum;
      return sum + (Math.max(0, s.views) / 1000) * Math.max(0, s.cpmIdr);
    }, 0);
    return { totalClips, accCount, totalViews, estEarningsIdr };
  }, [submissions]);

  const handleAddSubmission = (e: React.FormEvent) => {
    e.preventDefault();
    const title = newCampaign.trim();
    if (!title) return;
    const item: CampaignSubmission = {
      id: `subm-${Date.now()}`,
      campaign: title,
      platform: newPlatform,
      postUrl: newUrl.trim(),
      views: Math.max(0, Number(newViews) || 0),
      cpmIdr: Math.max(0, Number(newCpm) || 0),
      status: newStatus,
      createdAt: Date.now(),
    };
    setSubmissions((prev) => [item, ...prev]);
    setNewCampaign('');
    setNewUrl('');
    setNewViews(0);
  };

  const handleUpdateSubmission = (id: string, patch: Partial<CampaignSubmission>) => {
    setSubmissions((prev) => prev.map((s) => (s.id === id ? { ...s, ...patch } : s)));
  };

  const handleDeleteSubmission = (id: string) => {
    setSubmissions((prev) => prev.filter((s) => s.id !== id));
  };

  const handleSwitchCurrency = (next: 'IDR' | 'USD') => {
    setCurrency(next);
    if (next === 'USD') {
      setCpmRate(1.5);
      setFloorViews(2000);
      setMaxCap(300);
    } else {
      setCpmRate(5000);
      setFloorViews(5000);
      setMaxCap(500000);
    }
  };

  const result = calculateCpmEarnings(views, cpmRate, floorViews, maxCap);
  const fmt = currency === 'IDR' ? formatCurrencyIdr : formatCurrencyUsd;

  return (
    <main className="mx-auto w-full max-w-6xl space-y-10 px-4 py-8 sm:px-6">
      <header className="space-y-1.5 border-b border-[#232730] pb-6">
        <h1 className="text-2xl font-bold tracking-tight text-[#F4F5F7] sm:text-3xl">
          Panduan, Kalkulator & Tracker Campaign
        </h1>
        <p className="max-w-2xl text-sm text-[#9CA3B0]">
          Catat link postingan, status ACC, views, dan estimasi bayaran CPM di browsermu (tersimpan otomatis lokal).
        </p>
      </header>

      {/* Campaign Submission & Earnings Tracker */}
      <section className="rounded-xl border border-[#232730] bg-[#111317] p-5 sm:p-6">
        <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[#232730] pb-4">
          <div>
            <h2 className="text-base font-semibold text-[#F4F5F7]">Tracker Submission Campaign</h2>
            <p className="mt-0.5 text-xs text-[#9CA3B0]">
              Pantau klip yang sudah tayang, progres review ACC, dan akumulasi pendapatan.
            </p>
          </div>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="rounded-lg border border-[#232730] bg-[#0B0C0E] px-3 py-2">
              <span className="block text-[10px] text-[#6E7685]">Total Klip</span>
              <span className="font-mono text-sm font-semibold text-[#F4F5F7] tabular-nums">
                {trackerKpi.totalClips}
              </span>
            </div>
            <div className="rounded-lg border border-[#232730] bg-[#0B0C0E] px-3 py-2">
              <span className="block text-[10px] text-[#6E7685]">Disetujui ACC</span>
              <span className="font-mono text-sm font-semibold text-[#4ADE80] tabular-nums">
                {trackerKpi.accCount}
              </span>
            </div>
            <div className="rounded-lg border border-[#232730] bg-[#0B0C0E] px-3 py-2">
              <span className="block text-[10px] text-[#6E7685]">Total Views</span>
              <span className="font-mono text-sm font-semibold text-[#F4F5F7] tabular-nums">
                {trackerKpi.totalViews.toLocaleString('id-ID')}
              </span>
            </div>
            <div className="rounded-lg border border-[#232730] bg-[#0B0C0E] px-3 py-2">
              <span className="block text-[10px] text-[#6E7685]">Estimasi Hasil</span>
              <span
                data-testid="tracker-total-earnings"
                className="font-mono text-sm font-semibold text-[#FF5A1F] tabular-nums"
              >
                {formatCurrencyIdr(trackerKpi.estEarningsIdr)}
              </span>
            </div>
          </div>
        </div>

        {/* Add row form */}
        <form onSubmit={handleAddSubmission} className="mt-4 space-y-2.5">
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-12">
            <input
              type="text"
              value={newCampaign}
              onChange={(e) => setNewCampaign(e.target.value)}
              placeholder="Nama campaign / judul klip"
              aria-label="Nama campaign"
              className="rounded-lg border border-[#232730] bg-[#0B0C0E] px-3 py-2 text-xs text-[#F4F5F7] placeholder:text-[#525866] focus:border-[#FF5A1F] focus:outline-none lg:col-span-5"
            />
            <select
              value={newPlatform}
              onChange={(e) => setNewPlatform(e.target.value as CampaignSubmission['platform'])}
              aria-label="Platform posting"
              className="rounded-lg border border-[#232730] bg-[#0B0C0E] px-2.5 py-2 text-xs text-[#F4F5F7] focus:border-[#FF5A1F] focus:outline-none lg:col-span-3"
            >
              <option value="TikTok">TikTok</option>
              <option value="Instagram Reels">Instagram Reels</option>
              <option value="YouTube Shorts">YouTube Shorts</option>
            </select>
            <input
              type="url"
              value={newUrl}
              onChange={(e) => setNewUrl(e.target.value)}
              placeholder="Link post (opsional)"
              aria-label="Link postingan"
              className="rounded-lg border border-[#232730] bg-[#0B0C0E] px-3 py-2 text-xs text-[#F4F5F7] placeholder:text-[#525866] focus:border-[#FF5A1F] focus:outline-none lg:col-span-4"
            />
          </div>
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 lg:grid-cols-12">
            <label className="flex items-center gap-2 rounded-lg border border-[#232730] bg-[#0B0C0E] px-3 py-1.5 text-[11px] text-[#6E7685] lg:col-span-3">
              <span className="shrink-0">Views</span>
              <input
                type="number"
                min={0}
                step={1000}
                value={newViews}
                onChange={(e) => setNewViews(Math.max(0, Number(e.target.value) || 0))}
                aria-label="Jumlah views"
                className="w-full bg-transparent font-mono text-xs text-[#F4F5F7] tabular-nums focus:outline-none"
              />
            </label>
            <label className="flex items-center gap-2 rounded-lg border border-[#232730] bg-[#0B0C0E] px-3 py-1.5 text-[11px] text-[#6E7685] lg:col-span-3">
              <span className="shrink-0">CPM Rp</span>
              <input
                type="number"
                min={0}
                step={500}
                value={newCpm}
                onChange={(e) => setNewCpm(Math.max(0, Number(e.target.value) || 0))}
                aria-label="Tarif CPM rupiah"
                className="w-full bg-transparent font-mono text-xs text-[#F4F5F7] tabular-nums focus:outline-none"
              />
            </label>
            <select
              value={newStatus}
              onChange={(e) => setNewStatus(e.target.value as SubmissionStatus)}
              aria-label="Status review"
              className="rounded-lg border border-[#232730] bg-[#0B0C0E] px-2.5 py-2 text-xs text-[#F4F5F7] focus:border-[#FF5A1F] focus:outline-none lg:col-span-4"
            >
              {STATUS_OPTIONS.map((st) => (
                <option key={st} value={st}>
                  {st}
                </option>
              ))}
            </select>
            <button
              type="submit"
              className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-lg bg-[#FF5A1F] px-3 py-2 text-xs font-semibold text-[#0B0C0E] hover:bg-[#FF7340] lg:col-span-2"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              Catat
            </button>
          </div>
        </form>

        {/* Submission Table */}
        {submissions.length === 0 ? (
          <p className="mt-4 rounded-lg border border-dashed border-[#232730] py-6 text-center text-xs text-[#6E7685]">
            Belum ada submission tercatat. Tambahkan klip pertamamu di atas untuk mulai melacak hasil CPM.
          </p>
        ) : (
          <div className="mt-4 overflow-x-auto rounded-lg border border-[#232730]">
            <table className="w-full min-w-[700px] border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-[#232730] bg-[#0B0C0E] text-[#9CA3B0]">
                  <th className="px-3 py-2.5 font-medium">Campaign</th>
                  <th className="px-3 py-2.5 font-medium">Platform</th>
                  <th className="px-3 py-2.5 font-medium">Views</th>
                  <th className="px-3 py-2.5 font-medium">CPM (Rp)</th>
                  <th className="px-3 py-2.5 font-medium">Estimasi</th>
                  <th className="px-3 py-2.5 font-medium">Status</th>
                  <th className="px-3 py-2.5 text-right font-medium">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#232730]">
                {submissions.map((item) => {
                  const est = item.status === 'Ditolak' ? 0 : (item.views / 1000) * item.cpmIdr;
                  return (
                    <tr key={item.id} className="hover:bg-[#181B21]/60">
                      <td className="px-3 py-2.5">
                        <div className="flex items-center gap-1.5 font-medium text-[#F4F5F7]">
                          <span>{item.campaign}</span>
                          {item.postUrl && (
                            <a
                              href={item.postUrl}
                              target="_blank"
                              rel="noreferrer"
                              aria-label={`Buka tautan ${item.campaign}`}
                              className="text-[#9CA3B0] hover:text-[#FF5A1F]"
                            >
                              <ExternalLink className="h-3 w-3" />
                            </a>
                          )}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 text-[#9CA3B0]">{item.platform}</td>
                      <td className="px-3 py-2.5">
                        <input
                          type="number"
                          min={0}
                          step={1000}
                          value={item.views}
                          onChange={(e) =>
                            handleUpdateSubmission(item.id, {
                              views: Math.max(0, Number(e.target.value) || 0),
                            })
                          }
                          aria-label={`Views ${item.campaign}`}
                          className="w-24 rounded bg-[#0B0C0E] px-2 py-1 font-mono text-xs text-[#F4F5F7] tabular-nums focus:outline-none focus:ring-1 focus:ring-[#FF5A1F]"
                        />
                      </td>
                      <td className="px-3 py-2.5 font-mono text-[#9CA3B0] tabular-nums">
                        {formatCurrencyIdr(item.cpmIdr)}
                      </td>
                      <td className="px-3 py-2.5 font-mono font-medium text-[#FF5A1F] tabular-nums">
                        {formatCurrencyIdr(est)}
                      </td>
                      <td className="px-3 py-2.5">
                        <select
                          value={item.status}
                          onChange={(e) =>
                            handleUpdateSubmission(item.id, {
                              status: e.target.value as SubmissionStatus,
                            })
                          }
                          aria-label={`Status ${item.campaign}`}
                          className={`rounded border px-2 py-1 text-[11px] font-medium focus:outline-none ${STATUS_COLORS[item.status]}`}
                        >
                          {STATUS_OPTIONS.map((st) => (
                            <option key={st} value={st} className="bg-[#111317] text-[#F4F5F7]">
                              {st}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="px-3 py-2.5 text-right">
                        <button
                          type="button"
                          onClick={() => handleDeleteSubmission(item.id)}
                          aria-label={`Hapus ${item.campaign}`}
                          className="inline-flex h-7 w-7 items-center justify-center rounded text-[#6E7685] hover:text-[#F87171]"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Interactive CPM Calculator */}
      <section className="rounded-xl border border-[#232730] bg-[#111317] p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#232730] pb-4">
          <div>
            <h2 className="text-base font-semibold text-[#F4F5F7]">Kalkulator Estimasi CPM</h2>
            <p className="mt-0.5 text-xs text-[#9CA3B0]">
              Hitung potensi pendapatan per klip dengan batas minimum views (floor) dan batas bayaran maksimal (cap).
            </p>
          </div>
          <div className="flex items-center gap-1 rounded-lg bg-[#0B0C0E] p-1" role="group" aria-label="Mata uang">
            <button
              type="button"
              onClick={() => handleSwitchCurrency('IDR')}
              className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
                currency === 'IDR' ? 'bg-[#252A34] text-[#F4F5F7]' : 'text-[#9CA3B0] hover:text-[#F4F5F7]'
              }`}
            >
              Rupiah (IDR)
            </button>
            <button
              type="button"
              onClick={() => handleSwitchCurrency('USD')}
              className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
                currency === 'USD' ? 'bg-[#252A34] text-[#F4F5F7]' : 'text-[#9CA3B0] hover:text-[#F4F5F7]'
              }`}
            >
              Dollar (USD)
            </button>
          </div>
        </div>

        <div className="mt-5 grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:col-span-7">
            <div className="space-y-1.5">
              <label htmlFor="calc-views" className="block text-xs text-[#9CA3B0]">
                Total Views Valid
              </label>
              <input
                id="calc-views"
                type="number"
                min={0}
                step={1000}
                value={views}
                onChange={(e) => setViews(Math.max(0, Number(e.target.value) || 0))}
                className="w-full rounded-lg border border-[#232730] bg-[#0B0C0E] px-3 py-2 font-mono text-sm text-[#F4F5F7] tabular-nums focus:border-[#FF5A1F] focus:outline-none"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="calc-cpm" className="block text-xs text-[#9CA3B0]">
                Tarif CPM ({currency === 'IDR' ? 'Rp' : '$'} / 1.000 views)
              </label>
              <input
                id="calc-cpm"
                type="number"
                min={0}
                step={currency === 'IDR' ? 500 : 0.1}
                value={cpmRate}
                onChange={(e) => setCpmRate(Math.max(0, Number(e.target.value) || 0))}
                className="w-full rounded-lg border border-[#232730] bg-[#0B0C0E] px-3 py-2 font-mono text-sm text-[#F4F5F7] tabular-nums focus:border-[#FF5A1F] focus:outline-none"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="calc-floor" className="block text-xs text-[#9CA3B0]">
                Minimum Views (Floor)
              </label>
              <input
                id="calc-floor"
                type="number"
                min={0}
                step={1000}
                value={floorViews}
                onChange={(e) => setFloorViews(Math.max(0, Number(e.target.value) || 0))}
                className="w-full rounded-lg border border-[#232730] bg-[#0B0C0E] px-3 py-2 font-mono text-sm text-[#F4F5F7] tabular-nums focus:border-[#FF5A1F] focus:outline-none"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="calc-cap" className="block text-xs text-[#9CA3B0]">
                Maks. Bayaran per Klip (0 = tanpa batas)
              </label>
              <input
                id="calc-cap"
                type="number"
                min={0}
                step={currency === 'IDR' ? 50000 : 10}
                value={maxCap}
                onChange={(e) => setMaxCap(Math.max(0, Number(e.target.value) || 0))}
                className="w-full rounded-lg border border-[#232730] bg-[#0B0C0E] px-3 py-2 font-mono text-sm text-[#F4F5F7] tabular-nums focus:border-[#FF5A1F] focus:outline-none"
              />
            </div>
          </div>

          <div className="flex flex-col justify-center rounded-xl border border-[#232730] bg-[#0B0C0E] p-5 lg:col-span-5">
            <span className="text-xs text-[#9CA3B0]">Estimasi Pendapatan Bersih</span>
            <p
              data-testid="cpm-result-value"
              className="mt-1 font-mono text-3xl font-bold tracking-tight text-[#FF5A1F] tabular-nums"
            >
              {fmt(result.cappedEarnings)}
            </p>
            <p className="mt-2 text-xs leading-relaxed text-[#9CA3B0]">
              {!result.reachedFloor
                ? `Belum mencapai batas minimum ${floorViews.toLocaleString('id-ID')} views.`
                : result.hitCap
                  ? `Kena batas maksimal per klip (nilai penuh ${fmt(result.rawEarnings)}).`
                  : `Dihitung dari ${views.toLocaleString('id-ID')} views organik yang memenuhi syarat.`}
            </p>
          </div>
        </div>
      </section>

      {/* Platform comparison */}
      <section className="space-y-4">
        <h2 className="text-lg font-semibold text-[#F4F5F7]">Perbandingan Platform Campaign</h2>
        <div className="overflow-x-auto rounded-xl border border-[#232730] bg-[#111317]">
          <table className="w-full min-w-[740px] border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-[#232730] text-xs font-medium text-[#9CA3B0]">
                <th className="px-4 py-3">Platform</th>
                <th className="px-4 py-3">Wilayah</th>
                <th className="px-4 py-3">Kisaran CPM</th>
                <th className="px-4 py-3">Pencairan & Syarat</th>
                <th className="px-4 py-3">Aturan Utama</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#232730]">
              {PLATFORM_GUIDES.map((g) => (
                <tr key={g.name} className="align-top">
                  <td className="px-4 py-4 font-semibold text-[#F4F5F7]">{g.name}</td>
                  <td className="px-4 py-4 text-xs text-[#9CA3B0]">{g.region}</td>
                  <td className="px-4 py-4 font-mono text-xs text-[#FF5A1F] tabular-nums">
                    {g.cpmRange}
                  </td>
                  <td className="px-4 py-4 text-xs text-[#9CA3B0]">
                    <p className="text-[#F4F5F7]">{g.minThreshold}</p>
                    <p className="mt-1">{g.payoutWindow}</p>
                  </td>
                  <td className="px-4 py-4">
                    <ul className="space-y-1 text-xs text-[#9CA3B0]">
                      {g.keyRules.map((rule, idx) => (
                        <li key={idx}>• {rule}</li>
                      ))}
                    </ul>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Gemini API & Free Tip */}
      <section className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <div className="space-y-2 rounded-xl border border-[#232730] bg-[#111317] p-5">
          <h3 className="text-sm font-semibold text-[#F4F5F7]">Tips Hemat Kuota Gemini API Gratis</h3>
          <p className="text-xs leading-relaxed text-[#9CA3B0]">
            Klik tombol <strong className="text-[#F4F5F7]">Subtitle Otomatis dari Suara</strong> di tab AI Cepat agar KlipSiap mengekstrak audio menjadi WAV mono 16 kHz ringan (maks 2 menit) langsung di browser sebelum dikirim ke AI — atau tempel transkrip teks untuk hemat token maksimal.
          </p>
        </div>
        <div className="space-y-2 rounded-xl border border-[#232730] bg-[#111317] p-5">
          <h3 className="text-sm font-semibold text-[#F4F5F7]">Checklist Anti-Ditolak</h3>
          <p className="text-xs leading-relaxed text-[#9CA3B0]">
            Aktifkan tombol &ldquo;Area Aman&rdquo; di Studio sebelum ekspor supaya hook dan subtitle tidak tertutup ikon TikTok/Reels. Manfaatkan &ldquo;Potong Hening&rdquo; &amp; &ldquo;Zoom 1.1×&rdquo; agar retensi 3–10 detik pertama tetap tinggi.
          </p>
        </div>
      </section>
    </main>
  );
}
