import 'dotenv/config';
import express, { type Request, type Response } from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const isProd = process.env.NODE_ENV === 'production';

// Fast zero-thinking model for sub-second hooks, captions & brief parsing
const FAST_MODEL = 'gemini-3.5-flash-lite';
// Light-reasoning model for deeper transcript / audio clipping
const CLIP_MODEL = 'gemini-helium';

let cachedAiClient: GoogleGenAI | null = null;
function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error('GEMINI_API_KEY_MISSING');
  }
  if (!cachedAiClient) {
    cachedAiClient = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
  }
  return cachedAiClient;
}

function mapGeminiError(err: unknown): { status: number; message: string } {
  const raw = err instanceof Error ? err.message : String(err);
  if (raw.includes('GEMINI_API_KEY_MISSING')) {
    return {
      status: 503,
      message:
        'Kunci Gemini API belum diatur. Buka panel Settings > Secrets untuk menghubungkan GEMINI_API_KEY.',
    };
  }
  if (raw.includes('API_KEY_INVALID') || raw.includes('PERMISSION_DENIED') || raw.includes('403')) {
    return {
      status: 403,
      message:
        'Kunci Gemini API tidak valid atau tidak memiliki izin. Periksa kembali kunci di Settings > Secrets.',
    };
  }
  if (raw.includes('RESOURCE_EXHAUSTED') || raw.includes('429')) {
    return {
      status: 429,
      message:
        'Kuota Gemini API sedang penuh (rate limit). Tunggu beberapa detik lalu coba lagi.',
    };
  }
  return {
    status: 500,
    message: `Gagal menghubungi Gemini API: ${raw.slice(0, 180)}`,
  };
}

function sanitizeJsonText(text: string): string {
  const trimmed = text.trim();
  if (trimmed.startsWith('```')) {
    return trimmed.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  }
  return trimmed;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function scrubServerText(text: string, bannedWords: string[]): string {
  let clean = text;
  const sorted = Array.from(new Set(bannedWords.map((w) => w.trim()).filter((w) => w.length >= 2))).sort(
    (a, b) => b.length - a.length
  );
  for (const term of sorted) {
    const isPrefixed = term.startsWith('@') || term.startsWith('#');
    const pat = isPrefixed
      ? new RegExp(`${escapeRegExp(term)}(?=$|[\\s.,!?;:)"'])`, 'gi')
      : new RegExp(`(?<=^|[\\s.,!?;:("'#@])${escapeRegExp(term)}(?=$|[\\s.,!?;:)"'])`, 'gi');
    clean = clean.replace(pat, '');
  }
  return clean.replace(/[ \t]{2,}/g, ' ').replace(/\s+([.,!?;:])/g, '$1').trim();
}

const app = express();
app.use(express.json({ limit: '16mb' }));
app.use((err: { type?: string; status?: number }, _req: Request, res: Response, next: express.NextFunction) => {
  if (err?.type === 'entity.too.large' || err?.status === 413) {
    res.status(413).json({
      error: 'Ukuran audio/data terlalu besar untuk server. Potong durasi klip terlebih dahulu.',
    });
    return;
  }
  next(err);
});

app.get('/api/health', (_req: Request, res: Response) => {
  res.json({
    ok: true,
    aiConfigured: Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY'),
    runtime: 'express-node',
  });
});

// 1. Ultra-fast universal AI brief parser (works for ANY clipping campaign!)
app.post('/api/parse-brief', async (req: Request, res: Response) => {
  const t0 = Date.now();
  try {
    const { rawBrief } = req.body ?? {};
    if (typeof rawBrief !== 'string' || rawBrief.trim().length < 15) {
      res.status(400).json({ error: 'Tempel teks panduan brief minimal 15 karakter.' });
      return;
    }

    const ai = getGeminiClient();
    const interaction = await ai.interactions.create({
      model: FAST_MODEL,
      system_instruction:
        'Ekstrak aturan penting dari brief campaign video pendek (Bahasa Indonesia atau Inggris) menjadi JSON ringkas dan akurat. Jangan mengarang aturan yang tidak tertulis di brief. Deteksi mode yang paling cocok: universal, podcast, reaksi, film, gaming, affiliate, atau custom.',
      input: rawBrief.trim().slice(0, 12000),
      generation_config: {
        thinking_level: 'minimal',
      },
      store: false,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: {
          type: 'object',
          properties: {
            title: { type: 'string' },
            mode: {
              type: 'string',
              enum: ['universal', 'podcast', 'reaksi', 'film', 'gaming', 'affiliate', 'custom'],
            },
            objective: { type: 'string' },
            aspectRatio: { type: 'string', enum: ['9:16', '4:5', '1:1', '16:9'] },
            minDuration: { type: 'integer' },
            maxDuration: { type: 'integer' },
            maxHookPercent: { type: 'integer' },
            allowedPlatforms: { type: 'array', items: { type: 'string' } },
            requiredHashtags: { type: 'array', items: { type: 'string' } },
            requiredCta: { type: 'string' },
            optionalScreenLabel: { type: 'string' },
            bannedWords: { type: 'array', items: { type: 'string' } },
            requireReactionFootage: { type: 'boolean' },
            requireMixingAsset: { type: 'boolean' },
            requireBumperEnding: { type: 'boolean' },
            bumperLabel: { type: 'string' },
            recommendedHooks: { type: 'array', items: { type: 'string' } },
            materialSlots: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  category: {
                    type: 'string',
                    enum: ['reaksi', 'trailer', 'bloopers', 'hook', 'bumper', 'music', 'other'],
                  },
                  label: { type: 'string' },
                  required: { type: 'boolean' },
                },
                required: ['category', 'label', 'required'],
              },
            },
          },
          required: ['title', 'mode', 'objective', 'aspectRatio', 'minDuration', 'maxDuration'],
        },
      },
    });

    const parsed = JSON.parse(sanitizeJsonText(interaction.output_text ?? '{}'));
    res.json({ ...parsed, latencyMs: Date.now() - t0 });
  } catch (err) {
    const mapped = mapGeminiError(err);
    res.status(mapped.status).json({ error: mapped.message });
  }
});

// 2. Ultra-fast brief-synced hook + caption generator (sub-second on gemini-3.5-flash-lite!)
app.post('/api/rewrite-hook', async (req: Request, res: Response) => {
  const t0 = Date.now();
  try {
    const {
      currentHook,
      clipTitle,
      briefTitle,
      briefObjective,
      mode,
      platform,
      requiredHashtags,
      requiredCta,
      bannedWords,
      narratives,
      recommendedHooks,
      castList,
      optionalScreenLabel,
      maxHookPercent,
      minDuration,
      maxDuration,
      visualContext,
    } = req.body ?? {};

    if (!clipTitle && !currentHook && !briefObjective && !briefTitle) {
      res.status(400).json({ error: 'Isi judul klip, hook, atau ringkasan brief terlebih dahulu.' });
      return;
    }

    const bannedList = Array.isArray(bannedWords)
      ? bannedWords.map((b: unknown) => String(b).trim()).filter(Boolean)
      : [];
    const reqTags = Array.isArray(requiredHashtags)
      ? requiredHashtags.map((t: unknown) => String(t).trim()).filter(Boolean)
      : [];
    const narList = Array.isArray(narratives)
      ? narratives.map((n: unknown) => String(n).trim()).filter(Boolean).slice(0, 6)
      : [];
    const refHooks = Array.isArray(recommendedHooks)
      ? recommendedHooks.map((h: unknown) => String(h).trim()).filter(Boolean).slice(0, 5)
      : [];
    const cast = Array.isArray(castList)
      ? castList
          .map((c: unknown) => {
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
          .slice(0, 10)
      : [];

    const ai = getGeminiClient();
    const interaction = await ai.interactions.create({
      model: FAST_MODEL,
      system_instruction: `Kamu spesialis hook viral video pendek Indonesia (TikTok, Reels, Shorts) untuk kampanye clipping.
Buat 4 hook pembuka tajam, natural, dan siap tampil di layar 3 detik pertama:
1) Pola Kontras / Plot Twist (maks 8 kata)
2) Pola In Media Res / Kalimat Langsung (maks 8 kata)
3) Pola Curiosity Gap / Bikin Penasaran (maks 9 kata)
4) Pola Spesifik / Reaksi Nyata (maks 9 kata)
ATURAN WAJIB:
- Sinkron 100% dengan brief, narasi, cast, isi visual video (jika ada), dan mode kampanye.
- JANGAN tulis kalimat generik membosankan ("Jangan lupa tonton", "Video ini seru banget").
- JANGAN sebut atau selipkan kata/tag/@akun terlarang.
- Caption harus menyertakan CTA wajib & hashtag wajib persis bila ada.`,
      input: `Campaign: ${String(briefTitle || '-')}
Mode Konten: ${String(mode || 'universal')}
Durasi Target: ${Number(minDuration) || 10}–${Number(maxDuration) || 60} detik (Hook luar maks ${Number(maxHookPercent) || 40}%)
Judul Klip: ${String(clipTitle || '-')}
Hook Saat Ini: ${String(currentHook || '-')}
Brief / Tujuan: ${String(briefObjective || '-').slice(0, 1800)}
Isi Visual Klip yang Terbaca: ${String(visualContext || '-').slice(0, 1000)}
Label Layar: ${String(optionalScreenLabel || '-')}
Narasi Wajib/Rekomendasi: ${narList.length ? narList.join(' | ') : '-'}
Cast / Tokoh: ${cast.length ? cast.join(', ') : '-'}
Referensi Hook Brief: ${refHooks.length ? refHooks.join(' | ') : '-'}
Platform: ${String(platform || 'TikTok, Instagram, Shorts')}
Hashtag Wajib: ${reqTags.length ? reqTags.join(' ') : '-'}
CTA Wajib: ${String(requiredCta || '-')}
KATA/TAG TERLARANG (MUTLAK HINDARI): ${bannedList.length ? bannedList.join(', ') : '-'}`,
      generation_config: {
        thinking_level: 'minimal',
      },
      store: false,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: {
          type: 'object',
          properties: {
            hooks: { type: 'array', items: { type: 'string' } },
            caption: { type: 'string' },
            suggestedHashtags: { type: 'array', items: { type: 'string' } },
          },
          required: ['hooks', 'caption'],
        },
      },
    });

    const parsed = JSON.parse(sanitizeJsonText(interaction.output_text ?? '{}')) as {
      hooks?: unknown[];
      caption?: unknown;
      suggestedHashtags?: unknown[];
    };

    const cleanHooks = Array.isArray(parsed.hooks)
      ? parsed.hooks
          .map((h) => scrubServerText(String(h ?? ''), bannedList))
          .filter((h) => h.length >= 4)
          .slice(0, 4)
      : [];
    const cleanCaption = scrubServerText(String(parsed.caption ?? ''), bannedList);
    const cleanTags = Array.isArray(parsed.suggestedHashtags)
      ? parsed.suggestedHashtags
          .map((t) => scrubServerText(String(t ?? ''), bannedList))
          .filter((t) => t.length >= 2)
      : [];

    res.json({
      hooks: cleanHooks,
      caption: cleanCaption,
      suggestedHashtags: cleanTags,
      latencyMs: Date.now() - t0,
    });
  } catch (err) {
    const mapped = mapGeminiError(err);
    res.status(mapped.status).json({ error: mapped.message });
  }
});

// 3. Fast transcript-to-subtitle & clip analyzer (minimal thinking, zero hallucination!)
app.post('/api/analyze-brief', async (req: Request, res: Response) => {
  const t0 = Date.now();
  try {
    const {
      brief,
      transcript,
      audioBase64,
      audioMimeType,
      durationSeconds,
      niche,
      sourceTitle,
    } = req.body ?? {};

    if (!brief || typeof brief !== 'object') {
      res.status(400).json({ error: 'Data brief wajib diisi.' });
      return;
    }

    const hasTranscript = typeof transcript === 'string' && transcript.trim().length >= 10;
    const hasAudio = typeof audioBase64 === 'string' && audioBase64.length > 100;

    if (!hasTranscript && !hasAudio) {
      res.status(400).json({
        error: 'Tempel transkrip dialog atau catatan momen agar AI bisa menyusun hook, caption, dan subtitle.',
      });
      return;
    }

    const maxDuration = Number(durationSeconds) > 0 ? Math.round(Number(durationSeconds)) : 60;
    const minClip = Math.max(5, Number(brief.minDuration) || 10);
    const maxClip = Math.max(minClip + 5, Number(brief.maxDuration) || 60);
    const requiredHashtags = Array.isArray(brief.requiredHashtags)
      ? brief.requiredHashtags.filter(Boolean).join(', ')
      : '';
    const bannedWords = Array.isArray(brief.bannedWords)
      ? brief.bannedWords.filter(Boolean).join(', ')
      : '';

    const narratives = Array.isArray(brief.narratives)
      ? brief.narratives.filter(Boolean).slice(0, 5).join(' | ')
      : '';
    const castList = Array.isArray(brief.castList)
      ? brief.castList
          .slice(0, 10)
          .map((c: unknown) => {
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
          .join(', ')
      : '';
    const maxHookPct = Number(brief.maxHookPercent) || 40;

    const systemInstruction = `Kamu editor video vertikal profesional untuk semua niche clipping Indonesia (podcast, reaksi, film, gaming, affiliate, edukasi).
Aturan ketat:
- Durasi target ${minClip}-${maxClip} detik (maks total sumber ${maxDuration} detik, hook luar maks ${maxHookPct}%).
- Hook pembuka maksimal 8 kata, tajam (kontras / in media res / rasa penasaran) dan sinkron 100% dengan brief.
- Field subtitles: HANYA isi jika ada transkrip dialog/audio nyata. Pecah per 2–4 kata per baris agar ritme cepat gaya TikTok/Reels. Jika hanya berisi catatan nama klip tanpa dialog, kembalikan array kosong []. JANGAN mengarang subtitle dan JANGAN pernah menaruh instruksi brief ke dalam subtitle!
- Masukkan hashtag wajib (${requiredHashtags || 'bebas'}) & CTA wajib (${brief.requiredCta || 'bebas'}) di caption.
- Hindari kata/tag terlarang: ${bannedWords || 'tidak ada'}.`;

    const promptText = `Campaign: ${String(brief.title || '-')}
Mode: ${String(brief.mode || niche || 'universal')}
Judul: ${String(sourceTitle || 'Klip')}
Durasi: ${maxDuration}s
Brief: ${String(brief.objective || brief.rawBrief || '-').slice(0, 2000)}
${narratives ? `Narasi: ${narratives}` : ''}
${castList ? `Cast / Tokoh: ${castList}` : ''}
${hasTranscript ? `\nTranskrip / Catatan:\n${transcript.trim().slice(0, 10000)}` : '\nTranskripsikan dialog nyata dari audio terlampir ke subtitle pendek 2–4 kata dengan timestamp detik yang presisi.'}`;

    const inputBlocks: Array<
      | { type: 'text'; text: string }
      | { type: 'audio'; mime_type: string; data: string }
    > = [];

    if (hasAudio) {
      inputBlocks.push({
        type: 'audio',
        mime_type:
          typeof audioMimeType === 'string' && audioMimeType.startsWith('audio/')
            ? audioMimeType
            : 'audio/wav',
        data: audioBase64,
      });
    }
    inputBlocks.push({ type: 'text', text: promptText });

    const ai = getGeminiClient();
    const interaction = await ai.interactions.create({
      model: hasAudio ? CLIP_MODEL : FAST_MODEL,
      system_instruction: systemInstruction,
      input: inputBlocks,
      generation_config: {
        thinking_level: 'minimal',
      },
      store: false,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: {
          type: 'object',
          properties: {
            summary: { type: 'string' },
            clips: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  title: { type: 'string' },
                  startTime: { type: 'number' },
                  endTime: { type: 'number' },
                  hookText: { type: 'string' },
                  caption: { type: 'string' },
                  hashtags: { type: 'array', items: { type: 'string' } },
                  subtitles: {
                    type: 'array',
                    items: {
                      type: 'object',
                      properties: {
                        start: { type: 'number' },
                        end: { type: 'number' },
                        text: { type: 'string' },
                        highlightWord: { type: 'string' },
                      },
                      required: ['start', 'end', 'text'],
                    },
                  },
                },
                required: ['title', 'hookText', 'caption', 'hashtags', 'subtitles'],
              },
            },
          },
          required: ['summary', 'clips'],
        },
      },
    });

    const rawText = interaction.output_text ?? '';
    if (!rawText.trim()) {
      res.status(502).json({ error: 'Respons AI kosong. Silakan coba ulangi.' });
      return;
    }
    const parsed = JSON.parse(sanitizeJsonText(rawText));
    res.json({ ...parsed, latencyMs: Date.now() - t0 });
  } catch (err) {
    const mapped = mapGeminiError(err);
    res.status(mapped.status).json({ error: mapped.message });
  }
});

// 4. Multimodal Gemini Vision storyboard scanner (per-second Cue Sheet EDL, baked-subtitle guard & sharp hooks)
app.post('/api/scan-assets', async (req: Request, res: Response) => {
  const t0 = Date.now();
  try {
    const body = (req.body ?? {}) as {
      brief?: Record<string, unknown>;
      transcriptHint?: string;
      assets?: Array<{
        id: string;
        name: string;
        duration: number;
        width?: number;
        height?: number;
        storyboard?: string;
        frameTimestamps?: number[];
        frames?: string[];
      }>;
    };

    const brief = body?.brief ?? {};
    const transcriptHint =
      typeof body?.transcriptHint === 'string' ? body.transcriptHint.trim().slice(0, 5000) : '';
    const assets = Array.isArray(body?.assets) ? body.assets.slice(0, 12) : [];
    if (assets.length === 0) {
      res.status(400).json({ error: 'Upload minimal 1 video untuk dianalisa AI.' });
      return;
    }

    const minDur = Number(brief.minDuration) || 10;
    const maxDur = Math.max(minDur, Number(brief.maxDuration) || 120);
    const idealTotal = maxDur <= 45 ? maxDur : Math.min(48, Math.max(Math.max(6, minDur), 36));
    const totalRawDur = assets.reduce((acc, a) => acc + Math.max(0, Number(a.duration) || 0), 0);

    const castText = Array.isArray(brief.castList)
      ? brief.castList
          .slice(0, 10)
          .map((c: unknown) => {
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
          .join(', ')
      : '';

    const inputBlocks: Array<
      | { type: 'text'; text: string }
      | { type: 'image'; mime_type: 'image/jpeg'; data: string }
    > = [];

    const briefHeader = `TUGAS: Kamu adalah Creative Director & Senior Video Editor pendek viral Indonesia (level Opus Clip / CapCut Pro / Trailer Editor Bioskop).
Kamu diberi STORYBOARD CONTACT SHEET berisi potongan frame BER-TIMESTAMP KUNING (mis. 00:05.2, 00:14.8, 00:23.4) dari SELURUH durasi setiap video yang diupload.
JANGAN PERNAH menaruh semua video mentah utuh end-to-end! POTONG dan PILIH HANYA momen terbaik, terpanas, paling emosional, atau paling memancing penasaran!

BRIEF CAMPAIGN:
Campaign: ${String(brief.title || 'Bebas')}
Mode: ${String(brief.mode || 'universal')}
Tujuan: ${String(brief.objective || brief.rawBrief || '-').slice(0, 1200)}
Batas durasi brief: ${minDur}–${maxDur} detik (Total bahan mentah: ${totalRawDur.toFixed(1)} dtk)
TARGET DURASI VIRAL IDEAL: ~${idealTotal} detik (WAJIB <= ${maxDur} detik! Buat potongan padat & cepat!)
Hook luar maks: ${Number(brief.maxHookPercent) || 40}%
Cast/Tokoh: ${castText || '-'}
CTA wajib: ${String(brief.requiredCta || '-')}
Hashtag wajib: ${Array.isArray(brief.requiredHashtags) ? brief.requiredHashtags.join(' ') : '-'}
Kata terlarang: ${Array.isArray(brief.bannedWords) ? brief.bannedWords.join(', ') : '-'}
${transcriptHint ? `\nTRANSKRIP / CATATAN DIALOG (gunakan agar potongan jatuh di batas kalimat utuh!):\n${transcriptHint}` : ''}

PANDUAN KLASIFIKASI ASSET:
- "bumper": logo akhir, judul film + tanggal tayang, sponsor end card (selalu taruh paling akhir, orderRank 99).
- "reaksi": ekspresi penonton/testimoni/orang bicara ke kamera/review/emosi dekat.
- "hook": cuplikan pembuka yang sangat kuat/menarik perhatian atau podcast hook.
- "bloopers": adegan lucu belakang layar/gagal take/BTS/santai.
- "trailer": potongan adegan film/aksi/utama.
- "other": klip tidak relevan dengan brief.

ATURAN WAJIB CUE SHEET (STRUKTUR EDIT PER DETIK):
1. Baca timestamp kuning pada setiap tile contact sheet! Gunakan startTime & endTime NYATA sesuai detik di masing-masing video (0 <= startTime < endTime <= durasi_dtk).
2. Buat 4–9 potongan tajam (cueSheet) yang alurnya seperti editor pro:
   - Cut #1 WAJIB role="hook" durasi 2.5–4.0 detik! Ambil dari MOMEN PALING PANAS / ekspresi puncak / konflik / kejutan di video mana pun (cold open, boleh lompat dari tengah video!).
   - Cut tengah: selang-seling "setup", "reaction", "climax" (masing-masing 3–9 detik, JANGAN lebih dari 12 detik!). Manfaatkan variasi dari beberapa video yang diupload supaya ritme dinamis.
   - Jika ada asset kategori "bumper", taruh WAJIB paling akhir dengan role="bumper", startTime=0, endTime=durasi_dtk utuh!
3. Total durasi semua cut cueSheet WAJIB padat (~${idealTotal} dtk bila bahan cukup) dan MUTLAK <= ${maxDur} dtk!
4. Isi "reason" singkat (1 kalimat konkret berdasarkan visual timestamp) kenapa momen detik itu dipilih, dan "energy" 1–5 (5 paling panas/viral).
5. Zoom: 1.0–1.16 (hook/reaksi/puncak bisa 1.08–1.14, bumper WAJIB 1.0).

ATURAN WAJIB HOOK (anti bias & anti generik!):
- Buat "hookOptions": 3 kalimat hook SANGAT BERBEDA, MAKS 7 KATA, langsung merujuk ke adegan Cut #1 (role="hook") yang kamu lihat!
- Pola wajib: (1) Plot twist/kontras tajam, (2) Kalimat penasaran/emosi mentah, (3) Reaksi penonton/detail spesifik.
- HARAM memakai kata klise/generik seperti "Jangan lupa", "Nonton sekarang", "Wajib tonton", "Keseruan", "Momen seru", "Behind the scenes", atau judul film saja!
- "suggestedHook" = pilihan hook TERKUAT dari "hookOptions".

PENTING LAINNYA:
- Deteksi "hasBakedSubtitles" = true bila terlihat subtitle/teks dialog/tulisan besar bawaan yang sudah tertanam di area tengah/bawah video, agar sistem TIDAK menumpuk subtitle baru di atasnya!
- "editDirection": tentukan paket visual & audio paling pas dengan mood frame asli:
  • Horor / misteri / plot twist / gelap -> preset "drama-noir", grade "noir-drama", transisi "flash-black", sfxPack "cinema", letterboxBars true, cutShake true, hookStyle "cinema-stack", hookFont "bebas".
  • Film bioskop / trailer / reaksi penonton emosional -> preset "cinema-film", grade "cinema", transisi "flash-white", sfxPack "cinema", letterboxBars true, hookStyle "cinema-stack", hookFont "bebas".
  • Podcast / edukasi / bisnis / opini tajam -> preset "hormozi", grade "punch", transisi "whip-zoom", sfxPack "hype", hookStyle "impact-bar", hookFont "anton", captionStyle "bold-pop", subtitleFont "anton", subtitleUppercase true.
  • Gaming / clutch / aksi cepat -> preset "gaming-hype", grade "cyber-gaming", transisi "glitch-rgb", sfxPack "gaming", cutShake true, hookStyle "accent", hookFont "anton".
  • Review produk / affiliate / UGC terang -> preset "ugc-affiliate", grade "warm-ugc", transisi "flash-white", sfxPack "subtle", hookStyle "pill-marker", hookFont "montserrat", captionStyle "karaoke-amber".
  • Konten santai / story / editorial bersih -> preset "clean-editorial", grade "punch", transisi "crossfade", sfxPack "subtle", hookStyle "glass", hookFont "jakarta", captionStyle "box-highlight".
  • Isi "directorNote" dengan 1 kalimat Bahasa Indonesia tajam & spesifik menyebut isi video dan alasan potongan, warna, transisi, serta SFX.`;

    inputBlocks.push({ type: 'text', text: briefHeader });

    for (let i = 0; i < assets.length; i++) {
      const a = assets[i];
      const stampsText =
        Array.isArray(a.frameTimestamps) && a.frameTimestamps.length > 0
          ? a.frameTimestamps.map((t) => `${Number(t).toFixed(1)}s`).join(', ')
          : 'terlihat di label kuning pada setiap tile';
      inputBlocks.push({
        type: 'text',
        text: `\n=== ASSET #${i + 1} ===\nid: ${a.id}\nnama_file: ${a.name}\ndurasi_dtk: ${Number(a.duration).toFixed(1)}\nresolusi: ${a.width || '?'}x${a.height || '?'}\ntimestamp_storyboard: ${stampsText}`,
      });

      if (typeof a.storyboard === 'string' && a.storyboard.length > 100) {
        inputBlocks.push({
          type: 'image',
          mime_type: 'image/jpeg',
          data: a.storyboard.replace(/^data:image\/[a-z]+;base64,/, ''),
        });
      } else {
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
    }

    const ai = getGeminiClient();
    const interaction = await ai.interactions.create({
      model: FAST_MODEL,
      system_instruction:
        'Kamu senior editor video pendek viral Indonesia. Baca timestamp kuning pada storyboard contact sheet, susun Cue Sheet potongan detik nyata yang padat (jangan dump video mentah utuh!), tulis 3 hook tajam non-generik, dan tentukan paket edit viral. Kembalikan JSON ketat sesuai schema.',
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
            hookOptions: {
              type: 'array',
              items: { type: 'string' },
            },
            suggestedCaption: { type: 'string' },
            cueSheet: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  assetId: { type: 'string' },
                  startTime: { type: 'number' },
                  endTime: { type: 'number' },
                  role: {
                    type: 'string',
                    enum: ['hook', 'setup', 'reaction', 'climax', 'cta', 'bumper'],
                  },
                  label: { type: 'string' },
                  reason: { type: 'string' },
                  energy: { type: 'integer' },
                  zoom: { type: 'number' },
                },
                required: ['assetId', 'startTime', 'endTime', 'role', 'label', 'reason', 'energy'],
              },
            },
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
          required: [
            'overallSummary',
            'suggestedHook',
            'hookOptions',
            'suggestedCaption',
            'cueSheet',
            'editDirection',
            'assets',
          ],
        },
      },
    });

    const rawText = interaction.output_text ?? '';
    if (!rawText.trim()) {
      res.status(502).json({ error: 'Respons AI kosong.' });
      return;
    }
    const parsed = JSON.parse(sanitizeJsonText(rawText));
    res.json({ ...parsed, latencyMs: Date.now() - t0 });
  } catch (err) {
    const mapped = mapGeminiError(err);
    res.status(mapped.status).json({ error: mapped.message });
  }
});

async function startServer() {
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req: Request, res: Response) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`KlipSiap server running at http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
