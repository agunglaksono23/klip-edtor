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
  return { status: 500, message: `Gagal memproses brief: ${raw.slice(0, 180)}` };
}

export async function POST(request: Request): Promise<Response> {
  const t0 = Date.now();
  try {
    const body = (await request.json().catch(() => ({}))) as { rawBrief?: unknown };
    const rawBrief = body?.rawBrief;
    if (typeof rawBrief !== 'string' || rawBrief.trim().length < 15) {
      return json({ error: 'Tempel teks panduan brief minimal 15 karakter.' }, 400);
    }

    const ai = new GoogleGenAI({
      apiKey: getKey(),
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });

    const interaction = await ai.interactions.create({
      model: FAST_MODEL,
      system_instruction:
        'Ekstrak aturan penting dari brief campaign video pendek (Bahasa Indonesia atau Inggris) menjadi JSON ringkas dan akurat. Jangan mengarang aturan yang tidak tertulis di brief. Deteksi mode paling cocok: universal, podcast, reaksi, film, gaming, affiliate, atau custom.',
      input: rawBrief.trim().slice(0, 12000),
      generation_config: { thinking_level: 'minimal' },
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

    const parsed = JSON.parse(sanitize(interaction.output_text ?? '{}'));
    return json({ ...parsed, latencyMs: Date.now() - t0 });
  } catch (err) {
    const mapped = mapErr(err);
    return json({ error: mapped.message }, mapped.status);
  }
}
