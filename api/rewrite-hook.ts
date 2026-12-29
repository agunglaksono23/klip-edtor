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

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function scrub(text: string, bannedWords: string[]): string {
  let clean = text;
  const sorted = Array.from(
    new Set(bannedWords.map((w) => w.trim()).filter((w) => w.length >= 2))
  ).sort((a, b) => b.length - a.length);
  for (const term of sorted) {
    const isPrefixed = term.startsWith('@') || term.startsWith('#');
    const pat = isPrefixed
      ? new RegExp(`${escapeRegExp(term)}(?=$|[\\s.,!?;:)"'])`, 'gi')
      : new RegExp(`(?<=^|[\\s.,!?;:("'#@])${escapeRegExp(term)}(?=$|[\\s.,!?;:)"'])`, 'gi');
    clean = clean.replace(pat, '');
  }
  return clean.replace(/[ \t]{2,}/g, ' ').replace(/\s+([.,!?;:])/g, '$1').trim();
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
  return { status: 500, message: `Gagal membuat hook AI: ${raw.slice(0, 180)}` };
}

export async function POST(request: Request): Promise<Response> {
  const t0 = Date.now();
  try {
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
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
    } = body ?? {};

    if (!clipTitle && !currentHook && !briefObjective && !briefTitle) {
      return json(
        { error: 'Isi judul klip, hook, atau ringkasan brief terlebih dahulu.' },
        400
      );
    }

    const bannedList = Array.isArray(bannedWords)
      ? bannedWords.map((b) => String(b).trim()).filter(Boolean)
      : [];
    const reqTags = Array.isArray(requiredHashtags)
      ? requiredHashtags.map((t) => String(t).trim()).filter(Boolean)
      : [];
    const narList = Array.isArray(narratives)
      ? narratives.map((n) => String(n).trim()).filter(Boolean).slice(0, 6)
      : [];
    const refHooks = Array.isArray(recommendedHooks)
      ? recommendedHooks.map((h) => String(h).trim()).filter(Boolean).slice(0, 5)
      : [];
    const cast = Array.isArray(castList)
      ? castList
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
          .slice(0, 10)
      : [];

    const ai = new GoogleGenAI({
      apiKey: getKey(),
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });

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
- JANGAN sebut kata/tag/@akun terlarang.
- Caption harus menyertakan CTA wajib & hashtag wajib persis bila ada.`,
      input: `Campaign: ${String(briefTitle || '-')}
Mode Konten: ${String(mode || 'universal')}
Durasi Target: ${Number(minDuration) || 10}–${Number(maxDuration) || 60} detik (Hook luar maks ${Number(maxHookPercent) || 40}%)
Judul Klip: ${String(clipTitle || '-')}
Hook Saat Ini: ${String(currentHook || '-')}
Brief / Tujuan: ${String(briefObjective || '-').slice(0, 1800)}
Isi Visual Klip yang Terbaca: ${String(visualContext || '-').slice(0, 1000)}
Label Layar: ${String(optionalScreenLabel || '-')}
Narasi: ${narList.length ? narList.join(' | ') : '-'}
Cast / Tokoh: ${cast.length ? cast.join(', ') : '-'}
Referensi Hook Brief: ${refHooks.length ? refHooks.join(' | ') : '-'}
Platform: ${String(platform || 'TikTok, Instagram, Shorts')}
Hashtag Wajib: ${reqTags.length ? reqTags.join(' ') : '-'}
CTA Wajib: ${String(requiredCta || '-')}
KATA/TAG TERLARANG (MUTLAK HINDARI): ${bannedList.length ? bannedList.join(', ') : '-'}`,
      generation_config: { thinking_level: 'minimal' },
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

    const parsed = JSON.parse(sanitize(interaction.output_text ?? '{}')) as {
      hooks?: unknown[];
      caption?: unknown;
      suggestedHashtags?: unknown[];
    };

    const cleanHooks = Array.isArray(parsed.hooks)
      ? parsed.hooks
          .map((h) => scrub(String(h ?? ''), bannedList))
          .filter((h) => h.length >= 4)
          .slice(0, 4)
      : [];
    const cleanCaption = scrub(String(parsed.caption ?? ''), bannedList);
    const cleanTags = Array.isArray(parsed.suggestedHashtags)
      ? parsed.suggestedHashtags
          .map((t) => scrub(String(t ?? ''), bannedList))
          .filter((t) => t.length >= 2)
      : [];

    return json({
      hooks: cleanHooks,
      caption: cleanCaption,
      suggestedHashtags: cleanTags,
      latencyMs: Date.now() - t0,
    });
  } catch (err) {
    const mapped = mapErr(err);
    return json({ error: mapped.message }, mapped.status);
  }
}
