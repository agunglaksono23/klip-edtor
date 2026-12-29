import { useState } from 'react';
import { PLATFORM_GUIDES } from '../data/seedData';
import { calculateCpmEarnings, formatCurrencyIdr, formatCurrencyUsd } from '../utils/briefEngine';

export function GuideView() {
  const [currency, setCurrency] = useState<'IDR' | 'USD'>('IDR');
  const [views, setViews] = useState(50000);
  const [cpmRate, setCpmRate] = useState(5000);
  const [floorViews, setFloorViews] = useState(5000);
  const [maxCap, setMaxCap] = useState(500000);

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
      <header className="space-y-1.5 border-b border-[#23262E] pb-6">
        <h1 className="text-2xl font-bold tracking-tight text-[#F4F4F5] sm:text-3xl">
          Panduan & Kalkulator Clipping
        </h1>
        <p className="max-w-2xl text-sm text-[#A1A1AA]">
          Ringkasan platform campaign populer di Indonesia & global beserta aturan umum agar klipmu lebih aman lolos review dan dibayar penuh.
        </p>
      </header>

      {/* Interactive CPM Calculator */}
      <section className="rounded-xl border border-[#23262E] bg-[#111215] p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#23262E] pb-4">
          <div>
            <h2 className="text-base font-semibold text-[#F4F4F5]">Kalkulator Estimasi CPM</h2>
            <p className="mt-0.5 text-xs text-[#A1A1AA]">
              Hitung potensi pendapatan per klip dengan batas minimum views (floor) dan batas bayaran maksimal (cap).
            </p>
          </div>
          <div className="flex items-center gap-1 rounded-lg bg-[#0A0B0D] p-1" role="group" aria-label="Mata uang">
            <button
              type="button"
              onClick={() => handleSwitchCurrency('IDR')}
              className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
                currency === 'IDR' ? 'bg-[#23262E] text-[#F4F4F5]' : 'text-[#A1A1AA] hover:text-[#F4F4F5]'
              }`}
            >
              Rupiah (IDR)
            </button>
            <button
              type="button"
              onClick={() => handleSwitchCurrency('USD')}
              className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
                currency === 'USD' ? 'bg-[#23262E] text-[#F4F4F5]' : 'text-[#A1A1AA] hover:text-[#F4F4F5]'
              }`}
            >
              Dollar (USD)
            </button>
          </div>
        </div>

        <div className="mt-5 grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:col-span-7">
            <div className="space-y-1.5">
              <label htmlFor="calc-views" className="block text-xs text-[#A1A1AA]">
                Total Views Valid
              </label>
              <input
                id="calc-views"
                type="number"
                min={0}
                step={1000}
                value={views}
                onChange={(e) => setViews(Math.max(0, Number(e.target.value) || 0))}
                className="w-full rounded-lg border border-[#23262E] bg-[#0A0B0D] px-3 py-2 font-mono text-sm text-[#F4F4F5] tabular-nums focus:border-[#FF6B2C] focus:outline-none"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="calc-cpm" className="block text-xs text-[#A1A1AA]">
                Tarif CPM ({currency === 'IDR' ? 'Rp' : '$'} / 1.000 views)
              </label>
              <input
                id="calc-cpm"
                type="number"
                min={0}
                step={currency === 'IDR' ? 500 : 0.1}
                value={cpmRate}
                onChange={(e) => setCpmRate(Math.max(0, Number(e.target.value) || 0))}
                className="w-full rounded-lg border border-[#23262E] bg-[#0A0B0D] px-3 py-2 font-mono text-sm text-[#F4F4F5] tabular-nums focus:border-[#FF6B2C] focus:outline-none"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="calc-floor" className="block text-xs text-[#A1A1AA]">
                Minimum Views (Floor)
              </label>
              <input
                id="calc-floor"
                type="number"
                min={0}
                step={1000}
                value={floorViews}
                onChange={(e) => setFloorViews(Math.max(0, Number(e.target.value) || 0))}
                className="w-full rounded-lg border border-[#23262E] bg-[#0A0B0D] px-3 py-2 font-mono text-sm text-[#F4F4F5] tabular-nums focus:border-[#FF6B2C] focus:outline-none"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="calc-cap" className="block text-xs text-[#A1A1AA]">
                Maks. Bayaran per Klip (0 = tanpa batas)
              </label>
              <input
                id="calc-cap"
                type="number"
                min={0}
                step={currency === 'IDR' ? 50000 : 10}
                value={maxCap}
                onChange={(e) => setMaxCap(Math.max(0, Number(e.target.value) || 0))}
                className="w-full rounded-lg border border-[#23262E] bg-[#0A0B0D] px-3 py-2 font-mono text-sm text-[#F4F4F5] tabular-nums focus:border-[#FF6B2C] focus:outline-none"
              />
            </div>
          </div>

          <div className="flex flex-col justify-center rounded-xl border border-[#23262E] bg-[#0A0B0D] p-5 lg:col-span-5">
            <span className="text-xs text-[#A1A1AA]">Estimasi Pendapatan Bersih</span>
            <p
              data-testid="cpm-result-value"
              className="mt-1 font-mono text-3xl font-bold tracking-tight text-[#FF6B2C] tabular-nums"
            >
              {fmt(result.cappedEarnings)}
            </p>
            <p className="mt-2 text-xs leading-relaxed text-[#A1A1AA]">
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
        <h2 className="text-lg font-semibold text-[#F4F4F5]">Perbandingan Platform Campaign</h2>
        <div className="overflow-x-auto rounded-xl border border-[#23262E] bg-[#111215]">
          <table className="w-full min-w-[740px] border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-[#23262E] text-xs font-medium text-[#A1A1AA]">
                <th className="px-4 py-3">Platform</th>
                <th className="px-4 py-3">Wilayah</th>
                <th className="px-4 py-3">Kisaran CPM</th>
                <th className="px-4 py-3">Pencairan & Syarat</th>
                <th className="px-4 py-3">Aturan Utama</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#23262E]">
              {PLATFORM_GUIDES.map((g) => (
                <tr key={g.name} className="align-top">
                  <td className="px-4 py-4 font-semibold text-[#F4F4F5]">{g.name}</td>
                  <td className="px-4 py-4 text-xs text-[#A1A1AA]">{g.region}</td>
                  <td className="px-4 py-4 font-mono text-xs text-[#FF6B2C] tabular-nums">
                    {g.cpmRange}
                  </td>
                  <td className="px-4 py-4 text-xs text-[#A1A1AA]">
                    <p className="text-[#F4F4F5]">{g.minThreshold}</p>
                    <p className="mt-1">{g.payoutWindow}</p>
                  </td>
                  <td className="px-4 py-4">
                    <ul className="space-y-1 text-xs text-[#A1A1AA]">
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
        <div className="space-y-2 rounded-xl border border-[#23262E] bg-[#111215] p-5">
          <h3 className="text-sm font-semibold text-[#F4F4F5]">Tips Hemat Kuota Gemini API Gratis</h3>
          <p className="text-xs leading-relaxed text-[#A1A1AA]">
            Gunakan kolom transkrip/catatan momen atau video berdurasi ringkas (di bawah 3 menit). Saat mengupload video, KlipSiap otomatis mengonversi audio menjadi WAV mono 16 kHz sebelum dikirim ke server AI agar pemakaian token tetap ringan dan cepat.
          </p>
        </div>
        <div className="space-y-2 rounded-xl border border-[#23262E] bg-[#111215] p-5">
          <h3 className="text-sm font-semibold text-[#F4F4F5]">Checklist Anti-Ditolak</h3>
          <p className="text-xs leading-relaxed text-[#A1A1AA]">
            Pastikan aktifkan tampilan &ldquo;Area Aman&rdquo; di Studio sebelum ekspor supaya hook dan subtitle tidak tertutup ikon TikTok/Reels. Selalu cek sisa budget campaign dan segera submit tautan postingan asli setelah tayang.
          </p>
        </div>
      </section>
    </main>
  );
}
