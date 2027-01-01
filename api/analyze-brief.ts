import { GoogleGenAI } from '@google/genai';

const FAST_MODEL = 'gemini-3.5-flash-lite';
const CLIP_MODEL = 'gemini-helium';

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
  return { status: 500, message: `Gagal menganalisis audio/transkrip: ${raw.slice(0, 180)}` };
}

export async function POST(request: Request): Promise<Response> {
  const t0 = Date.now();
  try {
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const {
      brief,
      transcript,
      audioBase64,
      audioMimeType,
      durationSeconds,
      niche,
      sourceTitle,
    } = body ?? {};

    if (!brief || typeof brief !== 'object') {
      return json({ error: 'Data brief wajib diisi.' }, 400);
    }

    const briefObj = brief as Record<string, unknown>;
    const hasTranscript = typeof transcript === 'string' && transcript.trim().length >= 10;
    const hasAudio = typeof audioBase64 === 'string' && audioBase64.length > 100;

    if (!hasTranscript && !hasAudio) {
      return json(
        {
          error:
            'Tempel transkrip dialog atau gunakan audio video agar AI bisa menyusun hook, caption, dan subtitle.',
        },
        400
      );
    }

    const maxDuration = Number(durationSeconds) > 0 ? Math.round(Number(durationSeconds)) : 60;
    const minClip = Math.max(5, Number(briefObj.minDuration) || 10);
    const maxClip = Math.max(minClip + 5, Number(briefObj.maxDuration) || 60);
    const requiredHashtags = Array.isArray(briefObj.requiredHashtags)
      ? briefObj.requiredHashtags.filter(Boolean).join(', ')
      : '';
    const bannedWords = Array.isArray(briefObj.bannedWords)
      ? briefObj.bannedWords.filter(Boolean).join(', ')
      : '';
    const narratives = Array.isArray(briefObj.narratives)
      ? briefObj.narratives.filter(Boolean).slice(0, 5).join(' | ')
      : '';
    const castList = Array.isArray(briefObj.castList)
      ? briefObj.castList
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
    const maxHookPct = Number(briefObj.maxHookPercent) || 40;

    const systemInstruction = `Kamu editor video vertikal profesional untuk semua niche clipping Indonesia (podcast, reaksi, film, gaming, affiliate, edukasi).
Aturan ketat:
- Durasi target ${minClip}-${maxClip} detik (maks total sumber ${maxDuration} detik, hook luar maks ${maxHookPct}%).
- Hook pembuka maksimal 8 kata, tajam (kontras / in media res / rasa penasaran) dan sinkron 100% dengan brief.
- Field subtitles: HANYA isi jika ada transkrip dialog/audio nyata. Pecah per 2–4 kata per baris agar ritme cepat gaya TikTok/Reels. Jika hanya berisi catatan nama klip tanpa dialog, kembalikan array kosong []. JANGAN mengarang subtitle dan JANGAN menaruh instruksi brief ke subtitle!
- Masukkan hashtag wajib (${requiredHashtags || 'bebas'}) & CTA wajib (${String(briefObj.requiredCta || 'bebas')}) di caption.
- Hindari kata/tag terlarang: ${bannedWords || 'tidak ada'}.`;

    const promptText = `Campaign: ${String(briefObj.title || '-')}
Mode: ${String(briefObj.mode || niche || 'universal')}
Judul: ${String(sourceTitle || 'Klip')}
Durasi: ${maxDuration}s
Brief: ${String(briefObj.objective || briefObj.rawBrief || '-').slice(0, 2000)}
${narratives ? `Narasi: ${narratives}` : ''}
${castList ? `Cast / Tokoh: ${castList}` : ''}
${hasTranscript ? `\nTranskrip / Catatan:\n${(transcript as string).trim().slice(0, 10000)}` : '\nTranskripsikan dialog nyata dari audio terlampir ke subtitle pendek 2–4 kata dengan timestamp detik yang presisi.'}`;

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
        data: audioBase64 as string,
      });
    }
    inputBlocks.push({ type: 'text', text: promptText });

    const ai = new GoogleGenAI({
      apiKey: getKey(),
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });

    const interaction = await ai.interactions.create({
      model: hasAudio ? CLIP_MODEL : FAST_MODEL,
      system_instruction: systemInstruction,
      input: inputBlocks,
      generation_config: { thinking_level: 'minimal' },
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
    if (!rawText.trim()) return json({ error: 'Respons AI kosong. Silakan coba ulangi.' }, 502);
    const parsed = JSON.parse(sanitize(rawText));
    return json({ ...parsed, latencyMs: Date.now() - t0 });
  } catch (err) {
    const mapped = mapErr(err);
    return json({ error: mapped.message }, mapped.status);
  }
}
