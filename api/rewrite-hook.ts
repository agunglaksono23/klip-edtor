import {
  FAST_MODEL,
  getGeminiClient,
  jsonResponse,
  mapGeminiError,
  sanitizeJsonText,
} from './_gemini';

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
    } = body ?? {};

    if (!clipTitle && !currentHook && !briefObjective && !briefTitle) {
      return jsonResponse(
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
      ? castList.map((c) => String(c).trim()).filter(Boolean).slice(0, 10)
      : [];

    const ai = getGeminiClient();
    const interaction = await ai.interactions.create({
      model: FAST_MODEL,
      system_instruction: `Kamu spesialis hook viral video pendek Indonesia (TikTok, Reels, Shorts) untuk kampanye clipping.
Buat 4 hook pembuka yang tajam, natural, dan siap tampil di layar 3 detik pertama:
1) Pola Kontras / Plot Twist (maks 8 kata)
2) Pola In Media Res / Kalimat Langsung (maks 8 kata)
3) Pola Curiosity Gap / Bikin Penasaran (maks 9 kata)
4) Pola Spesifik / Reaksi Nyata (maks 9 kata)
ATURAN WAJIB:
- Sinkron 100% dengan brief, narasi, cast, dan mode kampanye.
- JANGAN tulis kalimat generik membosankan ("Jangan lupa tonton", "Video ini seru banget").
- JANGAN sebut atau selipkan kata/tag/@akun terlarang.
- Caption harus menyertakan CTA wajib & hashtag wajib persis bila ada.`,
      input: `Campaign: ${String(briefTitle || '-')}
Mode Konten: ${String(mode || 'universal')}
Durasi Target: ${Number(minDuration) || 10}–${Number(maxDuration) || 60} detik (Hook luar maks ${Number(maxHookPercent) || 40}%)
Judul Klip: ${String(clipTitle || '-')}
Hook Saat Ini: ${String(currentHook || '-')}
Brief / Tujuan: ${String(briefObjective || '-').slice(0, 1800)}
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

    return jsonResponse({
      hooks: cleanHooks,
      caption: cleanCaption,
      suggestedHashtags: cleanTags,
      latencyMs: Date.now() - t0,
    });
  } catch (err) {
    const mapped = mapGeminiError(err);
    return jsonResponse({ error: mapped.message }, mapped.status);
  }
}
