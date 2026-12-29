import {
  CLIP_MODEL,
  FAST_MODEL,
  getGeminiClient,
  jsonResponse,
  mapGeminiError,
  sanitizeJsonText,
} from './_gemini';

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
      return jsonResponse({ error: 'Data brief wajib diisi.' }, 400);
    }

    const briefObj = brief as Record<string, unknown>;
    const hasTranscript = typeof transcript === 'string' && transcript.trim().length >= 10;
    const hasAudio = typeof audioBase64 === 'string' && audioBase64.length > 100;

    if (!hasTranscript && !hasAudio) {
      return jsonResponse(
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
      ? briefObj.castList.filter(Boolean).slice(0, 10).join(', ')
      : '';
    const maxHookPct = Number(briefObj.maxHookPercent) || 40;

    const systemInstruction = `Kamu editor video vertikal profesional untuk semua niche clipping Indonesia (podcast, reaksi, film, gaming, affiliate, edukasi).
Aturan ketat:
- Durasi target ${minClip}-${maxClip} detik (maks total sumber ${maxDuration} detik, hook luar maks ${maxHookPct}%).
- Hook pembuka maksimal 8 kata, tajam (kontras / in media res / rasa penasaran) dan sinkron 100% dengan brief.
- Field subtitles: HANYA isi jika ada transkrip dialog/audio nyata. Pecah per 2–4 kata per baris agar ritme cepat gaya TikTok/Reels. Jika hanya berisi catatan nama klip tanpa dialog, kembalikan array kosong []. JANGAN mengarang subtitle dan JANGAN pernah menaruh instruksi brief ke dalam subtitle!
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
      return jsonResponse({ error: 'Respons AI kosong. Silakan coba ulangi.' }, 502);
    }
    const parsed = JSON.parse(sanitizeJsonText(rawText));
    return jsonResponse({ ...parsed, latencyMs: Date.now() - t0 });
  } catch (err) {
    const mapped = mapGeminiError(err);
    return jsonResponse({ error: mapped.message }, mapped.status);
  }
}
