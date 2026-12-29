import { GoogleGenAI } from '@google/genai';

const FAST_MODEL = 'gemini-3.5-flash-lite';

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}

function getKey(): string {
  const proc = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process;
  const k = proc?.env?.GEMINI_API_KEY;
  if (!k || k === 'MY_GEMINI_API_KEY') throw new Error('GEMINI_API_KEY_MISSING');
  return k;
}

function sanitize(text: string): string {
  const t = text.trim();
  return t.startsWith('```') ? t.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim() : t;
}

function mapErr(err: unknown): { status: number; message: string } {
  const raw = err instanceof Error ? err.message : String(err);
  if (raw.includes('GEMINI_API_KEY_MISSING')) {
    return {
      status: 503,
      message: 'GEMINI_API_KEY belum diatur di Vercel Environment Variables.',
    };
  }
  if (raw.includes('API_KEY_INVALID') || raw.includes('PERMISSION_DENIED') || raw.includes('403')) {
    return {
      status: 403,
      message: 'GEMINI_API_KEY tidak valid atau tidak memiliki izin. Periksa di Vercel Settings.',
    };
  }
  if (raw.includes('RESOURCE_EXHAUSTED') || raw.includes('429')) {
    return {
      status: 429,
      message: 'Kuota Gemini sedang penuh (rate limit). Tunggu beberapa detik lalu ulangi.',
    };
  }
  return { status: 500, message: `Gagal menganalisa video: ${raw.slice(0, 180)}` };
}

interface ScanInputAsset {
  id: string;
  name: string;
  duration: number;
  width?: number;
  height?: number;
  frames: string[]; // base64 JPEG (no data: prefix)
}

export async function POST(request: Request): Promise<Response> {
  const t0 = Date.now();
  try {
    const body = (await request.json().catch(() => ({}))) as {
      brief?: Record<string, unknown>;
      assets?: ScanInputAsset[];
    };

    const brief = body?.brief ?? {};
    const assets = Array.isArray(body?.assets) ? body.assets.slice(0, 12) : [];
    if (assets.length === 0) {
      return json({ error: 'Upload minimal 1 video untuk dianalisa AI.' }, 400);
    }

    const inputBlocks: Array<
      | { type: 'text'; text: string }
      | { type: 'image'; mime_type: 'image/jpeg'; data: string }
    > = [];

    const briefHeader = `TUGAS: Kamu adalah editor senior video pendek viral Indonesia. Analisa SETIAP video berdasarkan FRAME GAMBAR ASLI + nama file + durasi terhadap brief campaign berikut:
Campaign: ${String(brief.title || 'Bebas')}
Mode: ${String(brief.mode || 'universal')}
Tujuan: ${String(brief.objective || brief.rawBrief || '-').slice(0, 1200)}
Durasi target: ${Number(brief.minDuration) || 10}–${Number(brief.maxDuration) || 120} detik (Hook luar maks ${Number(brief.maxHookPercent) || 40}%)
Cast/Tokoh: ${
      Array.isArray(brief.castList)
        ? brief.castList
            .slice(0, 10)
            .map((c) => {
              if (typeof c === 'string') return c.trim();
              if (c && typeof c === 'object') {
                const obj = c as { name?: unknown; role?: unknown };
                const n = String(obj.name ?? '').trim();
                const r = String(obj.role ?? '').trim();
                return n ? (r ? `${n} (${r})` : n) : '';
              }
              return '';
            })
            .filter(Boolean)
            .join(', ') || '-'
        : '-'
    }
CTA wajib: ${String(brief.requiredCta || '-')}
Hashtag wajib: ${Array.isArray(brief.requiredHashtags) ? brief.requiredHashtags.join(' ') : '-'}
Kata terlarang: ${Array.isArray(brief.bannedWords) ? brief.bannedWords.join(', ') : '-'}

PANDUAN KLASIFIKASI:
- "bumper": logo akhir, judul film + tanggal tayang, sponsor end card (selalu taruh paling akhir, orderRank 99).
- "reaksi": ekspresi penonton/testimoni/orang bicara ke kamera/review/emosi dekat.
- "hook": cuplikan pembuka yang sangat kuat/menarik perhatian atau podcast hook.
- "bloopers": adegan lucu belakang layar/gagal take/BTS/santai.
- "trailer": potongan adegan film/aksi/utama.
- "other": klip tidak relevan dengan brief.

PENTING:
- Deteksi "hasBakedSubtitles" = true bila pada frame gambar terlihat subtitle/teks dialog/tulisan besar bawaan yang sudah tertanam di area tengah/bawah video, agar sistem TIDAK menumpuk subtitle baru di atasnya!
- "suggestedHook": WAJIB kalimat hook viral pendek (maks 8 kata) yang memancing penasaran/emosi/reaksi. JANGAN pernah awali dengan kata CTA seperti "Nonton", "Beli", atau "Jangan lupa".
- "editDirection": Bertindaklah sebagai Creative Director video pendek viral kelas dunia (Opus Clip / Submagic / CapCut Pro). Berdasarkan MOOD VISUAL frame asli, pencahayaan, ekspresi, genre, dan brief, TENTUKAN paket edit viral paling tepat:
  • Horor / misteri / plot twist / gelap -> preset "drama-noir", grade "noir-drama", transisi "flash-black", sfxPack "cinema", letterboxBars true, cutShake true, hookStyle "cinema-stack", hookFont "bebas".
  • Film bioskop / trailer / reaksi penonton emosional -> preset "cinema-film", grade "cinema", transisi "flash-white", sfxPack "cinema", letterboxBars true, hookStyle "cinema-stack", hookFont "bebas".
  • Podcast / edukasi / bisnis / opini tajam -> preset "hormozi", grade "punch", transisi "whip-zoom", sfxPack "hype", hookStyle "impact-bar", hookFont "anton", captionStyle "bold-pop", subtitleFont "anton", subtitleUppercase true.
  • Gaming / clutch / aksi cepat -> preset "gaming-hype", grade "cyber-gaming", transisi "glitch-rgb", sfxPack "gaming", cutShake true, hookStyle "accent", hookFont "anton".
  • Review produk / affiliate / UGC terang -> preset "ugc-affiliate", grade "warm-ugc", transisi "flash-white", sfxPack "subtle", hookStyle "pill-marker", hookFont "montserrat", captionStyle "karaoke-amber".
  • Konten santai / story / editorial bersih -> preset "clean-editorial", grade "punch", transisi "crossfade", sfxPack "subtle", hookStyle "glass", hookFont "jakarta", captionStyle "box-highlight".
  • Isi "directorNote" dengan 1 kalimat Bahasa Indonesia singkat dan jelas tentang alasan pemilihan gaya, warna, transisi, SFX, dan ritme zoom.`;

    inputBlocks.push({ type: 'text', text: briefHeader });

    for (let i = 0; i < assets.length; i++) {
      const a = assets[i];
      inputBlocks.push({
        type: 'text',
        text: `\n=== ASSET #${i + 1} ===\nid: ${a.id}\nnama_file: ${a.name}\ndurasi_dtk: ${Number(a.duration).toFixed(1)}\nresolusi: ${a.width || '?'}x${a.height || '?'}\nFrame sampel dari video ini:`,
      });
      const frames = Array.isArray(a.frames) ? a.frames.slice(0, 2) : [];
      for (const b64 of frames) {
        if (typeof b64 === 'string' && b64.length > 100) {
          inputBlocks.push({
            type: 'image',
            mime_type: 'image/jpeg',
            data: b64.replace(/^data:image\/[a-z]+;base64,/, ''),
          });
        }
      }
    }

    const ai = new GoogleGenAI({
      apiKey: getKey(),
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });

    const interaction = await ai.interactions.create({
      model: FAST_MODEL,
      system_instruction:
        'Analisa visual frame asli setiap klip video dengan presisi tinggi dan bertindak sebagai Creative Director video viral. Jangan mengarang isi yang tidak terlihat. Kembalikan JSON ketat sesuai schema.',
      input: inputBlocks,
      generation_config: { thinking_level: 'minimal' },
      store: false,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: {
          type: 'object',
          properties: {
            overallSummary: { type: 'string' },
            suggestedHook: { type: 'string' },
            suggestedCaption: { type: 'string' },
            editDirection: {
              type: 'object',
              properties: {
                viralStylePreset: {
                  type: 'string',
                  enum: ['hormozi', 'cinema-film', 'gaming-hype', 'ugc-affiliate', 'clean-editorial', 'drama-noir'],
                },
                colorGrade: {
                  type: 'string',
                  enum: ['none', 'cinema', 'punch', 'warm-ugc', 'noir-drama', 'cyber-gaming'],
                },
                transitionStyle: {
                  type: 'string',
                  enum: ['none', 'flash-white', 'flash-black', 'whip-zoom', 'crossfade', 'glitch-rgb'],
                },
                sfxPack: {
                  type: 'string',
                  enum: ['none', 'subtle', 'hype', 'cinema', 'gaming'],
                },
                sfxVolume: { type: 'number' },
                bgmDucking: { type: 'boolean' },
                showProgressBar: { type: 'boolean' },
                progressBarColor: { type: 'string' },
                vignetteIntensity: { type: 'number' },
                letterboxBars: { type: 'boolean' },
                cutShake: { type: 'boolean' },
                hookStyle: {
                  type: 'string',
                  enum: ['glass', 'accent', 'minimal', 'impact-bar', 'pill-marker', 'cinema-stack'],
                },
                hookFont: {
                  type: 'string',
                  enum: ['jakarta', 'montserrat', 'poppins', 'anton', 'bebas'],
                },
                captionStyle: {
                  type: 'string',
                  enum: ['bold-pop', 'clean-editorial', 'box-highlight', 'karaoke-amber'],
                },
                subtitleFont: {
                  type: 'string',
                  enum: ['jakarta', 'montserrat', 'poppins', 'anton', 'bebas'],
                },
                subtitleUppercase: { type: 'boolean' },
                punchZoom: { type: 'number' },
                hookDurationSec: { type: 'number' },
                directorNote: { type: 'string' },
              },
              required: [
                'viralStylePreset',
                'colorGrade',
                'transitionStyle',
                'sfxPack',
                'hookStyle',
                'hookFont',
                'captionStyle',
                'subtitleFont',
                'directorNote',
              ],
            },
            assets: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  id: { type: 'string' },
                  category: {
                    type: 'string',
                    enum: ['hook', 'reaksi', 'trailer', 'bloopers', 'bumper', 'other'],
                  },
                  hasBakedSubtitles: { type: 'boolean' },
                  visualSummary: { type: 'string' },
                  orderRank: { type: 'integer' },
                  matchesBrief: { type: 'boolean' },
                  briefNote: { type: 'string' },
                },
                required: [
                  'id',
                  'category',
                  'hasBakedSubtitles',
                  'visualSummary',
                  'orderRank',
                  'matchesBrief',
                ],
              },
            },
          },
          required: ['overallSummary', 'suggestedHook', 'suggestedCaption', 'editDirection', 'assets'],
        },
      },
    });

    const rawText = interaction.output_text ?? '';
    if (!rawText.trim()) return json({ error: 'Respons AI kosong.' }, 502);
    const parsed = JSON.parse(sanitize(rawText));
    return json({ ...parsed, latencyMs: Date.now() - t0 });
  } catch (err) {
    const mapped = mapErr(err);
    return json({ error: mapped.message }, mapped.status);
  }
}
