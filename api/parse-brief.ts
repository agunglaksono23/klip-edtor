import {
  FAST_MODEL,
  getGeminiClient,
  jsonResponse,
  mapGeminiError,
  sanitizeJsonText,
} from './_gemini';

export async function POST(request: Request): Promise<Response> {
  const t0 = Date.now();
  try {
    const body = (await request.json().catch(() => ({}))) as { rawBrief?: unknown };
    const rawBrief = body?.rawBrief;
    if (typeof rawBrief !== 'string' || rawBrief.trim().length < 15) {
      return jsonResponse({ error: 'Tempel teks panduan brief minimal 15 karakter.' }, 400);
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
    return jsonResponse({ ...parsed, latencyMs: Date.now() - t0 });
  } catch (err) {
    const mapped = mapGeminiError(err);
    return jsonResponse({ error: mapped.message }, mapped.status);
  }
}
