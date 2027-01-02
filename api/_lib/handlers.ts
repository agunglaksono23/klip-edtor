import {
  ALLOWED_PRESETS,
  FAST_MODEL,
  PRO_MODEL,
  TRANSCRIBE_MODEL,
  correctCastNamesInText,
  ensureSubtitlePhraseQuality,
  extractCastBareNames,
  extractCitationSources,
  extractStringList,
  formatCastList,
  formatMasterBriefDirectives,
  getAudioGeminiClient,
  getGeminiClient,
  hasGeminiApiKey,
  normalizeBriefPayload,
  normalizeHashtags,
  normalizeSubtitleRows,
  sanitizeScanResponse,
  scrubServerText,
  withTimeout,
} from './gemini.js';
import {
  classifyAIError,
  executeRoutedJsonTask,
  getPublicRoutingSnapshot,
  isModelRateLimited,
  markModelRateLimited,
  tryParseJsonObject,
} from './aiProviderManager.js';

export interface HandlerResult {
  status: number;
  body: Record<string, unknown>;
}

const MAX_SCAN_JSON_BYTES = 3_900_000;
const MAX_AUDIO_BASE64_BYTES = 3_800_000;
const MAX_CRITIQUE_JSON_BYTES = 3_900_000;
const VERCEL_SAFE_BUDGET_MS = 105_000;

function remainingMs(deadlineMs: number): number {
  return Math.max(0, deadlineMs - Date.now());
}

export function handleHealth(runtime: 'vercel-web' | 'express-node'): HandlerResult {
  const snapshot = getPublicRoutingSnapshot();
  return {
    status: 200,
    body: {
      ok: true,
      aiConfigured: hasGeminiApiKey(),
      runtime,
      models: {
        director: PRO_MODEL,
        fast: FAST_MODEL,
        transcribe: TRANSCRIBE_MODEL,
      },
      providers: snapshot.providers,
      routes: snapshot.routes,
      usage: snapshot.usage,
    },
  };
}

export async function handleParseBrief(rawBody: unknown): Promise<HandlerResult> {
  const body = (rawBody ?? {}) as { rawBrief?: unknown };
  const rawBrief = body?.rawBrief;
  if (typeof rawBrief !== 'string' || rawBrief.trim().length < 15) {
    return {
      status: 400,
      body: { error: 'Tempel teks panduan brief minimal 15 karakter.' },
    };
  }

  const routed = await executeRoutedJsonTask<Record<string, unknown>>({
    task: 'brief_parsing',
    systemInstruction: `Ekstrak SELURUH aturan dari brief/panduan produksi video pendek (podcast, edukasi, wawancara, film, webinar, vlog, promosi produk, dokumentasi acara, maupun kampanye brand) menjadi JSON akurat. Jangan mengarang aturan yang tidak tertulis di brief.
WAJIB ekstrak jika tertulis di brief:
- castList: semua tokoh, pembicara, host, narasumber, atau bintang tamu beserta perannya.
- requiredPromoMessage: pesan utama atau pesan promosi wajib yang harus disampaikan kepada penonton (beda dari CTA jika keduanya terpisah).
- requiredHookKeywords: kata/nama/topik yang WAJIB muncul di headline/hook pembuka (biarkan [] bila tidak diwajibkan brief).
- editorialConcepts: setiap pilihan konsep/ide kreatif resmi (title, theme, headline, flow).
- recommendedHooks: daftar headline pembuka dari setiap konsep/rekomendasi brief.
- prohibitedRules: ringkasan larangan khusus yang tertulis di brief (biarkan [] bila tidak ada).
- bannedWords: kata/brand/tag spesifik yang dilarang disebut di teks/caption/hashtag (biarkan [] bila tidak ada).
- editingStandards: aturan teknis/gaya editing penting (mis. "Satu fokus utama", "Bumper utuh tanpa dipotong", "Transisi sederhana").
- endingOrder: urutan penutup video jika diwajibkan brief (biarkan "" bila tidak diminta).
- maxHookPercent: 0 bila brief TIDAK membatasi persentase durasi hook eksternal.
- requireBumperEnding: true HANYA bila brief secara eksplisit mewajibkan bumper/outro penutup.
- materialSlots: semua daftar materi yang disebut (Klip utama, Reaksi, B-roll, Bumper, dll).
- requiredHashtags selalu diawali "#". Deteksi mode: universal, podcast, reaksi, film, gaming, affiliate, atau custom.`,
    input: rawBrief.trim().slice(0, 24000),
    thinkingLevel: rawBrief.trim().length > 1800 ? 'low' : 'minimal',
    fallbackThinkingLevel: 'low',
    timeoutMs: 25_000,
    fallbackTimeoutMs: 55_000,
    responseFormat: {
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
            requiredPromoMessage: { type: 'string' },
            requiredHookKeywords: { type: 'array', items: { type: 'string' } },
            optionalScreenLabel: { type: 'string' },
            bannedWords: { type: 'array', items: { type: 'string' } },
            prohibitedRules: { type: 'array', items: { type: 'string' } },
            editingStandards: { type: 'array', items: { type: 'string' } },
            endingOrder: { type: 'string' },
            requireReactionFootage: { type: 'boolean' },
            requireMixingAsset: { type: 'boolean' },
            requireBumperEnding: { type: 'boolean' },
            bumperLabel: { type: 'string' },
            recommendedHooks: { type: 'array', items: { type: 'string' } },
            editorialConcepts: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  title: { type: 'string' },
                  theme: { type: 'string' },
                  headline: { type: 'string' },
                  flow: { type: 'string' },
                },
                required: ['title', 'headline'],
              },
            },
            castList: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  name: { type: 'string' },
                  role: { type: 'string' },
                },
                required: ['name', 'role'],
              },
            },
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

  return {
    status: 200,
    body: {
      ...normalizeBriefPayload(routed.data),
      modelUsed: routed.aiMeta.modelUsed,
      latencyMs: routed.aiMeta.latencyMs,
      aiMeta: routed.aiMeta,
    },
  };
}

export async function handleRewriteHook(rawBody: unknown): Promise<HandlerResult> {
  const t0 = Date.now();
  const body = (rawBody ?? {}) as Record<string, unknown>;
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
    trendContext,
  } = body ?? {};

  if (!clipTitle && !currentHook && !briefObjective && !briefTitle) {
    return {
      status: 400,
      body: { error: 'Isi judul klip, hook, atau ringkasan brief terlebih dahulu.' },
    };
  }

  const bannedList = extractStringList(bannedWords, 30);
  const reqTags = normalizeHashtags(requiredHashtags, [], 12);
  const narList = extractStringList(narratives, 6);
  const refHooks = extractStringList(recommendedHooks, 5);
  const cast = formatCastList(castList, 12);
  const masterDirectives = formatMasterBriefDirectives(body);

  const hookSysInstruction = `Kamu spesialis hook viral video pendek Indonesia (TikTok, Reels, Shorts) kelas clipper pro.
Buat 4 hook pembuka tajam, natural, dan siap tampil di layar 3 detik pertama:
1) Plot Twist / Kontras (maks 8 kata)
2) In Media Res / Dialog Langsung (maks 8 kata)
3) Curiosity Gap / Bikin Penasaran (maks 9 kata)
4) Spesifik / Reaksi Nyata (maks 9 kata)
ATURAN WAJIB:
- Sinkron 100% dengan brief, narasi, cast, tren live (jika ada), isi visual video (jika ada), dan mode kampanye.
- Jika brief menetapkan "Kata Kunci WAJIB di Hook/Headline awal", SEMUA 4 hook WAJIB menyebut minimal salah satu kata kunci tersebut!
- JANGAN tulis kalimat generik membosankan ("Jangan lupa", "Nonton sekarang", "Wajib tonton", "Keseruan", "Video ini seru banget").
- JANGAN sebut atau selipkan kata/tag/@akun terlarang dan PATUHI seluruh LARANGAN CAMPAIGN.
- Nilai setiap hook di "scoredHooks" (score 1..99 berdasarkan daya tahan retensi 3 detik pertama, kejelasan, dan kesesuaian brief).
- Caption harus menyertakan pesan promosi wajib (bila ada), CTA wajib & hashtag wajib persis bila ada.`;

  const hookInput = `Campaign: ${String(briefTitle || '-')}
Mode Konten: ${String(mode || 'universal')}
Durasi Target: ${Number(minDuration) || 10}–${Number(maxDuration) || 60} detik${Number(maxHookPercent) > 0 ? ` (Hook luar maks ${Number(maxHookPercent)}%)` : ''}
Judul Klip: ${String(clipTitle || '-')}
Hook Saat Ini: ${String(currentHook || '-')}
Brief / Tujuan: ${String(briefObjective || '-').slice(0, 2200)}
${masterDirectives ? `\nATURAN MASTER BRIEF:\n${masterDirectives}` : ''}
Riset Tren Live: ${String(trendContext || '-').slice(0, 1500)}
Isi Visual Klip yang Terbaca: ${String(visualContext || '-').slice(0, 1500)}
Label Layar: ${String(optionalScreenLabel || '-')}
Narasi: ${narList.length ? narList.join(' | ') : '-'}
Cast / Tokoh: ${cast.length ? cast.join(', ') : '-'}
Referensi Hook Brief: ${refHooks.length ? refHooks.join(' | ') : '-'}
Platform: ${String(platform || 'TikTok, Instagram, Shorts')}
Hashtag Wajib: ${reqTags.length ? reqTags.join(' ') : '-'}
CTA Wajib: ${String(requiredCta || '-')}
KATA/TAG TERLARANG (MUTLAK HINDARI): ${bannedList.length ? bannedList.join(', ') : '-'}`;

  const hookFormat = {
    type: 'text' as const,
    mime_type: 'application/json' as const,
    schema: {
      type: 'object',
      properties: {
        hooks: { type: 'array', items: { type: 'string' } },
        scoredHooks: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              text: { type: 'string' },
              angle: { type: 'string' },
              score: { type: 'integer' },
            },
            required: ['text', 'angle', 'score'],
          },
        },
        caption: { type: 'string' },
        suggestedHashtags: { type: 'array', items: { type: 'string' } },
      },
      required: ['hooks', 'caption'],
    },
  };

  let routedHook: Awaited<
    ReturnType<
      typeof executeRoutedJsonTask<{
        hooks?: unknown[];
        scoredHooks?: Array<{ text?: unknown; angle?: unknown; score?: unknown }>;
        caption?: unknown;
        suggestedHashtags?: unknown[];
      }>
    >
  >;
  try {
    routedHook = await executeRoutedJsonTask({
      task: 'copy_generation',
      systemInstruction: hookSysInstruction,
      input: hookInput,
      thinkingLevel: 'low',
      fallbackThinkingLevel: 'minimal',
      timeoutMs: 50_000,
      fallbackTimeoutMs: 25_000,
      responseFormat: hookFormat,
    });
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    if (rawMsg.includes('INVALID_JSON') || rawMsg.includes('AI_RESPONSE_EMPTY')) {
      return {
        status: 502,
        body: {
          error: 'Respons Gemini kosong atau format JSON tidak valid saat membuat hook. Silakan klik ulang.',
          latencyMs: Date.now() - t0,
        },
      };
    }
    throw err;
  }

  const parsed = routedHook.data;
  const cleanScored = Array.isArray(parsed.scoredHooks)
    ? parsed.scoredHooks
        .map((item) => {
          const text = scrubServerText(String(item?.text ?? ''), bannedList);
          if (text.length < 4) return null;
          const scoreNum = Number(item?.score);
          return {
            text,
            angle: String(item?.angle ?? 'Viral Hook').trim().slice(0, 32),
            score: Number.isFinite(scoreNum) ? Math.max(20, Math.min(99, Math.round(scoreNum))) : 80,
          };
        })
        .filter((x): x is { text: string; angle: string; score: number } => Boolean(x))
        .slice(0, 4)
    : [];

  const cleanHooks =
    cleanScored.length > 0
      ? cleanScored.map((h) => h.text)
      : Array.isArray(parsed.hooks)
        ? parsed.hooks
            .map((h) => scrubServerText(String(h ?? ''), bannedList))
            .filter((h) => h.length >= 4)
            .slice(0, 4)
        : [];
  const cleanCaption = scrubServerText(String(parsed.caption ?? ''), bannedList);
  const cleanTags = normalizeHashtags(parsed.suggestedHashtags, bannedList, 8);

  return {
    status: 200,
    body: {
      hooks: cleanHooks,
      ...(cleanScored.length > 0 ? { scoredHooks: cleanScored } : {}),
      caption: cleanCaption,
      suggestedHashtags: cleanTags,
      modelUsed: routedHook.aiMeta.modelUsed,
      usedFallback: routedHook.aiMeta.usedFallback,
      latencyMs: routedHook.aiMeta.latencyMs,
      aiMeta: routedHook.aiMeta,
    },
  };
}

export async function handleAnalyzeBrief(rawBody: unknown): Promise<HandlerResult> {
  const t0 = Date.now();
  const body = (rawBody ?? {}) as Record<string, unknown>;
  const {
    brief,
    transcript,
    audioBase64,
    audioMimeType,
    durationSeconds,
    niche,
    sourceTitle,
    subtitleOnly,
  } = body ?? {};

  if (!brief || typeof brief !== 'object') {
    return { status: 400, body: { error: 'Data brief wajib diisi.' } };
  }

  const briefObj = brief as Record<string, unknown>;
  const hasTranscript = typeof transcript === 'string' && transcript.trim().length >= 10;
  const hasAudio = typeof audioBase64 === 'string' && audioBase64.length > 100;
  const isSubtitleOnly = Boolean(subtitleOnly) && hasAudio && !hasTranscript;

  if (!hasTranscript && !hasAudio) {
    return {
      status: 400,
      body: {
        error:
          'Tempel transkrip dialog atau gunakan audio video agar Gemini AI bisa menyusun hook, caption, dan subtitle.',
      },
    };
  }

  if (hasAudio && (audioBase64 as string).length > MAX_AUDIO_BASE64_BYTES) {
    return {
      status: 413,
      body: {
        error: 'Ukuran audio terlalu besar untuk batas serverless Vercel (4.5 MB). Potong klip lebih singkat.',
      },
    };
  }

  const maxDuration = Number(durationSeconds) > 0 ? Math.max(1, Number(durationSeconds)) : 60;
  const minClip = Math.max(5, Number(briefObj.minDuration) || 10);
  const maxClip = Math.max(minClip + 5, Number(briefObj.maxDuration) || 60);
  const requiredHashtags = normalizeHashtags(briefObj.requiredHashtags, [], 15);
  const bannedWords = extractStringList(briefObj.bannedWords, 30);
  const narratives = extractStringList(briefObj.narratives, 5);
  const castList = formatCastList(briefObj.castList, 12);
  const maxHookPct = Number(briefObj.maxHookPercent) || 0;
  const masterDirectives = formatMasterBriefDirectives(briefObj);

  const ai = getGeminiClient();
  const audioBlock: { type: 'audio'; mime_type: string; data: string } | null = hasAudio
    ? {
        type: 'audio',
        mime_type:
          typeof audioMimeType === 'string' && audioMimeType.startsWith('audio/')
            ? audioMimeType
            : 'audio/wav',
        data: audioBase64 as string,
      }
    : null;

  const isFatalAuthOrQuotaError = (err: unknown): boolean => {
    const msg = err instanceof Error ? err.message : String(err);
    return (
      msg.includes('GEMINI_API_KEY') ||
      msg.includes('API_KEY') ||
      msg.includes('PERMISSION_DENIED') ||
      msg.includes('403')
    );
  };

  // 3-Tier High-Accuracy Indonesian Audio-to-Subtitle Pipeline:
  // Tier 1: Dedicated gemini-3.5-transcribe (v1beta, ~0.6-1.5s) acts as ultra-fast VAD/silence gate.
  //         If it detects NO human speech (silence / pure music), return [] immediately (zero hallucination!).
  // Tier 2: PRO_MODEL (gemini-helium, thinking_level: 'low', ~28-32s) listens directly to the real audio
  //         with official castList spellings — empirically FAR better at Indonesian names shouted over music
  //         and complete sentences than transcribe or flash-lite alone!
  // Tier 3: If PRO_MODEL times out or errors, fall back seamlessly to FAST_MODEL aligned against
  //         Tier 1's verbatim transcript + word-retention/phrase-chunking guard + castList correction.
  if (isSubtitleOnly && audioBlock) {
    const castBareNames = extractCastBareNames(briefObj.castList, 15);
    const subSysInstruction = `Kamu transkriber & time-aligner subtitle profesional Indonesia untuk TikTok/Reels (film, podcast, komedi, reaksi, gaming, affiliate, edukasi).
Tugas: transkripsikan SELURUH dialog/ucapan Bahasa Indonesia nyata dari audio menjadi frasa subtitle pendek gaya viral.
Aturan ketat ANTI-HALUSINASI:
- Pecah 2–4 kata per baris (JANGAN pecah 1 kata terus-menerus kecuali memang teriakan/panggilan berdiri sendiri seperti "Hati-hati!" atau "Halo!").
- Timestamp detik presisi (start, end) dalam rentang 0 sampai ${maxDuration.toFixed(1)} detik.
- Gunakan ejaan Bahasa Indonesia alami & spasi normal antar kata (JANGAN menggabung kata!).
- DENGARKAN dengan teliti panggilan nama/teriakan tokoh di balik musik latar. Gunakan ejaan resmi dari daftar tokoh HANYA jika benar-benar terdengar cocok.
- JANGAN menulis keterangan non-ucapan seperti [tawa], [musik], [sfx], (tertawa), atau suku kata terpotong yang tidak jelas! Lewati suara tawa/desahan/musik saja.
- MUTLAK JANGAN mengarang kalimat pengisi (contoh salah: menebak "Halo. Kamu di..." atau "Ibu..." dari nada telepon/musik padahal tidak diucapkan!). Lebih baik sedikit tapi 100% akurat daripada mengarang!
- Pastikan setiap baris berurutan secara kronologis tanpa tumpang tindih (prev.end <= next.start).
- Isi highlightWord dengan 1 kata paling berdampak di baris tersebut (bukan kata sambung seperti "yang", "dan", "di").
- Kembalikan [] HANYA jika audio benar-benar musik instrumental murni, tawa saja, atau hening tanpa ucapan manusia.`;

    const subFormat = {
      type: 'text' as const,
      mime_type: 'application/json' as const,
      schema: {
        type: 'object',
        properties: {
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
        required: ['subtitles'],
      },
    };

    const applyCastFix = (
      rows: Array<{ start: number; end: number; text: string; highlightWord?: string }>
    ) =>
      castBareNames.length === 0
        ? rows
        : rows.map((r) => ({
            ...r,
            text: correctCastNamesInText(r.text, castBareNames),
            ...(r.highlightWord
              ? { highlightWord: correctCastNamesInText(r.highlightWord, castBareNames) }
              : {}),
          }));

    const deadlineMs = t0 + VERCEL_SAFE_BUDGET_MS;
    let verbatimTranscript = '';
    let usedTranscribeStage = false;
    let firstErr: unknown = null;
    let fallbackReason: string | undefined;

    // Quality-First 3-Tier Indonesian Audio-to-Subtitle Pipeline (105s safe budget / 120s Vercel Fluid Compute):
    // Tier 1: gemini-3.5-transcribe (v1beta, max 18s, maxRetries: 0) extracts verbatim dialogue / reference text.
    // Tier 2: PRO_MODEL (gemini-helium, thinking_level: 'low', max 60s, maxRetries: 0) listens directly to the real audio
    //         when NOT in 429 rate-limit cooldown. Fails fast (<1s) on HTTP 429 instead of sleeping 37-55s in SDK retries.
    // Tier 3: FAST_MODEL (gemini-3.5-flash-lite, thinking_level: 'low', remaining <= 25s, maxRetries: 1) runs cleanly
    //         when PRO_MODEL is rate-limited, times out, or fails.
    if (!isModelRateLimited(TRANSCRIBE_MODEL)) {
      try {
        const tier1Timeout = Math.min(18_000, remainingMs(deadlineMs));
        if (tier1Timeout >= 4_000) {
          const audioAi = getAudioGeminiClient();
          const transcribeHint = castList.length
            ? `Transkripsikan seluruh ucapan Bahasa Indonesia secara verbatim (termasuk panggilan/teriakan di balik musik latar). Nama tokoh resmi: ${castList.join(', ')}. Jika TIDAK ada ucapan manusia (hanya hening atau musik), kembalikan kosong.`
            : 'Transkripsikan seluruh ucapan Bahasa Indonesia secara verbatim (termasuk panggilan/teriakan di balik musik latar). Jika TIDAK ada ucapan manusia (hanya hening atau musik), kembalikan kosong.';
          const txRes = await withTimeout(
            audioAi.interactions.create(
              {
                model: TRANSCRIBE_MODEL,
                input: [audioBlock, { type: 'text', text: transcribeHint }],
                store: false,
              },
              { maxRetries: 0, timeout: tier1Timeout }
            ),
            tier1Timeout
          );
          const txText = (txRes.output_text ?? '').trim();
          const isNoSpeechMarker =
            !txText ||
            txText.length < 2 ||
            /^(no speech|tidak ada ucapan|musik saja|silence|\[music\]|\(music\)|\[musik\]|instrumental|hening|\.+|\-+)$/i.test(
              txText
            );
          if (!isNoSpeechMarker) {
            verbatimTranscript = correctCastNamesInText(txText.slice(0, 8000), castBareNames);
            usedTranscribeStage = true;
          }
        }
      } catch (err) {
        if (isFatalAuthOrQuotaError(err)) throw err;
        if (classifyAIError(err) === 'rate_limit') {
          markModelRateLimited(TRANSCRIBE_MODEL, 45_000);
        }
        firstErr = err;
        fallbackReason = err instanceof Error ? err.message.slice(0, 60) : 'transcribe_error';
      }
    }

    let normalizedSubs: Array<{ start: number; end: number; text: string; highlightWord?: string }> = [];
    let modelUsed = usedTranscribeStage ? `${TRANSCRIBE_MODEL}+${PRO_MODEL}` : PRO_MODEL;
    let proOrFastSucceeded = false;
    let usedFallbackModel = false;

    // Tier 2: High-accuracy audio alignment via PRO_MODEL (skipped immediately if rate-limited)
    const tier2Timeout = Math.min(60_000, remainingMs(deadlineMs));
    if (isModelRateLimited(PRO_MODEL)) {
      fallbackReason = `rate_limit_cooldown (${PRO_MODEL})`;
    } else if (tier2Timeout >= 10_000) {
      const proPrompt = `Durasi klip audio: ${maxDuration.toFixed(1)} detik.
Mode: ${String(briefObj.mode || niche || 'universal')}
${castList.length ? `Daftar nama tokoh/istilah resmi (gunakan ejaan tepat bila terdengar): ${castList.join(', ')}` : ''}
${
  verbatimTranscript
    ? `TRANSKRIP REFERENSI VERBATIM (pastikan tidak ada kalimat yang terlewat, namun tetap prioritaskan apa yang benar-benar terdengar di audio):\n"""\n${verbatimTranscript}\n"""\nTranskripsikan SELURUH ucapan Bahasa Indonesia di audio terlampir kata demi kata (termasuk teriakan/panggilan nama di balik musik latar!) menjadi frasa subtitle 2–4 kata dengan timestamp start/end akurat (0..${maxDuration.toFixed(1)} dtk).`
    : `Transkripsikan SELURUH ucapan Bahasa Indonesia di audio terlampir kata demi kata (termasuk teriakan/panggilan nama di balik musik latar dan akhir kalimat!) menjadi frasa subtitle 2–4 kata dengan timestamp start/end akurat (0..${maxDuration.toFixed(1)} dtk). Jika benar-benar musik/hening saja, kembalikan [].`
}`;
      try {
        const proRes = await withTimeout(
          ai.interactions.create(
            {
              model: PRO_MODEL,
              system_instruction: subSysInstruction,
              input: [audioBlock, { type: 'text', text: proPrompt }],
              generation_config: { thinking_level: 'low' },
              store: false,
              response_format: subFormat,
            },
            { maxRetries: 0, timeout: tier2Timeout }
          ),
          tier2Timeout
        );
        const proText = proRes.output_text ?? '';
        if (proText.trim()) {
          const parsedPro = tryParseJsonObject<{ subtitles?: unknown }>(proText);
          if (parsedPro.ok) {
            proOrFastSucceeded = true;
            normalizedSubs = applyCastFix(
              normalizeSubtitleRows(parsedPro.value.subtitles, maxDuration, bannedWords)
            );
          } else {
            fallbackReason = 'invalid_json';
          }
        } else {
          fallbackReason = 'empty_response';
        }
      } catch (err) {
        if (isFatalAuthOrQuotaError(err)) throw err;
        if (classifyAIError(err) === 'rate_limit') {
          markModelRateLimited(PRO_MODEL, 60_000);
        }
        if (!firstErr) firstErr = err;
        fallbackReason = err instanceof Error ? err.message.slice(0, 60) : 'pro_error';
        normalizedSubs = [];
      }
    }

    // Tier 3: Safety-net fallback to FAST_MODEL (gemini-3.5-flash-lite) if PRO_MODEL returned empty/failed/rate-limited
    if (normalizedSubs.length === 0) {
      const tier3Timeout = Math.min(25_000, remainingMs(deadlineMs));
      if (tier3Timeout >= 6_000) {
        usedFallbackModel = true;
        modelUsed = usedTranscribeStage ? `${TRANSCRIBE_MODEL}+${FAST_MODEL}` : FAST_MODEL;
        const fastPrompt = `Durasi klip audio: ${maxDuration.toFixed(1)} detik.
Mode: ${String(briefObj.mode || niche || 'universal')}
${castList.length ? `Ejaan nama tokoh/istilah resmi: ${castList.join(', ')}` : ''}
${
  verbatimTranscript
    ? `TRANSKRIP VERBATIM (ACUAN WAJIB — JANGAN BUANG KATA, PECAH JADI FRASA 2–4 KATA & BERI TIMESTAMP):\n"""\n${verbatimTranscript}\n"""\nCocokkan seluruh kata di atas ke suara audio terlampir dengan timestamp start/end (0..${maxDuration.toFixed(1)} dtk). Perbaiki ejaan nama tokoh bila cocok dengan daftar resmi.`
    : `Transkripsikan HANYA ucapan manusia nyata dalam audio terlampir menjadi frasa 2–4 kata dengan timestamp start/end (0..${maxDuration.toFixed(1)} dtk). Jika hening/musik saja, kembalikan [].`
}`;
        try {
          const fastRes = await withTimeout(
            ai.interactions.create(
              {
                model: FAST_MODEL,
                system_instruction: subSysInstruction,
                input: [audioBlock, { type: 'text', text: fastPrompt }],
                generation_config: { thinking_level: 'low' },
                store: false,
                response_format: subFormat,
              },
              { maxRetries: 1, timeout: tier3Timeout }
            ),
            tier3Timeout
          );
          const fastText = fastRes.output_text ?? '';
          if (fastText.trim()) {
            const parsedFast = tryParseJsonObject<{ subtitles?: unknown }>(fastText);
            if (parsedFast.ok) {
              proOrFastSucceeded = true;
              normalizedSubs = applyCastFix(
                normalizeSubtitleRows(parsedFast.value.subtitles, maxDuration, bannedWords)
              );
            } else if (!fallbackReason) {
              fallbackReason = 'invalid_json';
            }
          }
        } catch (err) {
          if (isFatalAuthOrQuotaError(err)) throw err;
          if (!firstErr) firstErr = err;
          if (!fallbackReason) {
            fallbackReason = err instanceof Error ? err.message.slice(0, 60) : 'fast_align_error';
          }
          normalizedSubs = [];
        }
      }

      if (verbatimTranscript) {
        const checked = ensureSubtitlePhraseQuality(
          normalizedSubs,
          verbatimTranscript,
          maxDuration,
          bannedWords
        );
        if (checked.usedFallback) {
          normalizedSubs = applyCastFix(checked.rows);
          modelUsed = TRANSCRIBE_MODEL;
          usedFallbackModel = true;
          fallbackReason = fallbackReason ?? 'uniform_phrase_rebuild';
        }
      } else if (normalizedSubs.length === 0 && !proOrFastSucceeded && firstErr) {
        throw firstErr;
      }
    } else if (verbatimTranscript) {
      const checked = ensureSubtitlePhraseQuality(
        normalizedSubs,
        verbatimTranscript,
        maxDuration,
        bannedWords
      );
      if (checked.usedFallback) {
        normalizedSubs = applyCastFix(checked.rows);
        modelUsed = TRANSCRIBE_MODEL;
        usedFallbackModel = true;
        fallbackReason = 'uniform_phrase_rebuild';
      }
    }

    const totalLatencyMs = Date.now() - t0;

    return {
      status: 200,
      body: {
        summary: normalizedSubs.length > 0 ? `${normalizedSubs.length} baris subtitle diekstrak.` : '',
        subtitles: normalizedSubs,
        clips: [
          {
            title: String(sourceTitle || 'Klip'),
            startTime: 0,
            endTime: Number(maxDuration.toFixed(2)),
            hookText: '',
            caption: '',
            hashtags: [],
            subtitles: normalizedSubs,
          },
        ],
        modelUsed,
        usedTranscribeStage,
        latencyMs: totalLatencyMs,
        aiMeta: {
          provider: 'gemini',
          task: 'transcript_extraction',
          modelUsed,
          method: 'audio_transcript',
          latencyMs: totalLatencyMs,
          usedFallback: usedFallbackModel,
          ...(usedFallbackModel && fallbackReason ? { fallbackReason } : {}),
        },
      },
    };
  }

  const systemInstruction = `Kamu editor video vertikal profesional untuk semua niche clipping Indonesia (podcast, reaksi, film, gaming, affiliate, edukasi).
Aturan ketat:
- Durasi target ${minClip}-${maxClip} detik (maks total sumber ${Math.round(maxDuration)} detik${maxHookPct > 0 ? `, hook luar maks ${maxHookPct}%` : ''}).
- Hook pembuka maksimal 9 kata, tajam, dan WAJIB memuat kata kunci wajib di brief bila ditentukan.
- Field subtitles: transkripsikan dialog/ucapan nyata (termasuk panggilan singkat atau dialog di balik musik latar). Pecah per 2–4 kata per baris agar ritme cepat gaya TikTok/Reels dengan timestamp detik (start/end) presisi dan tidak melewati ${maxDuration.toFixed(1)} detik. Isi highlightWord dengan 1 kata paling berdampak. Kembalikan [] hanya jika benar-benar tidak ada ucapan sama sekali.
- Masukkan pesan promosi wajib (bila ada), hashtag wajib (${requiredHashtags.join(', ') || 'bebas'}) & CTA wajib (${String(briefObj.requiredCta || 'bebas')}) di caption.
- Hindari kata/tag terlarang: ${bannedWords.join(', ') || 'tidak ada'}.`;

  const promptText = `Campaign: ${String(briefObj.title || '-')}
Mode: ${String(briefObj.mode || niche || 'universal')}
Judul: ${String(sourceTitle || 'Klip')}
Durasi: ${maxDuration.toFixed(1)}s
Brief: ${String(briefObj.objective || briefObj.rawBrief || '-').slice(0, 2600)}
${masterDirectives ? `\n${masterDirectives}` : ''}
${narratives.length ? `Narasi: ${narratives.join(' | ')}` : ''}
${castList.length ? `Cast / Tokoh: ${castList.join(', ')}` : ''}
${hasTranscript ? `\nTranskrip / Catatan:\n${(transcript as string).trim().slice(0, 12000)}` : '\nTranskripsikan dialog nyata dari audio terlampir ke subtitle pendek 2–4 kata dengan timestamp detik presisi.'}`;

  const inputBlocks: Array<
    | { type: 'text'; text: string }
    | { type: 'audio'; mime_type: string; data: string }
  > = [];

  if (audioBlock) inputBlocks.push(audioBlock);
  inputBlocks.push({ type: 'text', text: promptText });

  const analyzeFormat = {
    type: 'text' as const,
    mime_type: 'application/json' as const,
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
  };

  const analyzeDeadlineMs = t0 + 100_000;
  let analyzeModel = hasAudio && !isModelRateLimited(PRO_MODEL) ? PRO_MODEL : FAST_MODEL;
  let rawText = '';

  try {
    const primaryAnalyzeTimeout = hasAudio && analyzeModel === PRO_MODEL ? 60_000 : 35_000;
    const interaction = await withTimeout(
      ai.interactions.create(
        {
          model: analyzeModel,
          system_instruction: systemInstruction,
          input: inputBlocks,
          generation_config: { thinking_level: hasAudio ? 'low' : 'minimal' },
          store: false,
          response_format: analyzeFormat,
        },
        { maxRetries: analyzeModel === PRO_MODEL ? 0 : 1, timeout: primaryAnalyzeTimeout }
      ),
      primaryAnalyzeTimeout
    );
    rawText = interaction.output_text ?? '';
  } catch (err) {
    if (!hasAudio || analyzeModel !== PRO_MODEL || isFatalAuthOrQuotaError(err)) throw err;
    if (classifyAIError(err) === 'rate_limit') {
      markModelRateLimited(PRO_MODEL, 60_000);
    }
    rawText = '';
  }

  if (!rawText.trim() && hasAudio) {
    const fbTimeout = Math.min(25_000, remainingMs(analyzeDeadlineMs));
    if (fbTimeout >= 6_000) {
      analyzeModel = FAST_MODEL;
      const fastInteraction = await withTimeout(
        ai.interactions.create(
          {
            model: FAST_MODEL,
            system_instruction: systemInstruction,
            input: inputBlocks,
            generation_config: { thinking_level: 'low' },
            store: false,
            response_format: analyzeFormat,
          },
          { maxRetries: 1, timeout: fbTimeout }
        ),
        fbTimeout
      );
      rawText = fastInteraction.output_text ?? '';
    }
  }

  if (!rawText.trim()) {
    return { status: 502, body: { error: 'Respons Gemini kosong. Silakan coba ulangi.' } };
  }
  const parsedRes = tryParseJsonObject<{
    summary?: unknown;
    clips?: Array<Record<string, unknown>>;
  }>(rawText);
  if (!parsedRes.ok) {
    return {
      status: 502,
      body: { error: 'Format JSON respons Gemini tidak valid. Silakan ulangi proses analisa.' },
    };
  }
  const parsed = parsedRes.value;

  const sanitizedClips = (Array.isArray(parsed.clips) ? parsed.clips : []).map((clip) => ({
    ...clip,
    title: scrubServerText(String(clip.title ?? ''), bannedWords),
    hookText: scrubServerText(String(clip.hookText ?? ''), bannedWords),
    caption: scrubServerText(String(clip.caption ?? ''), bannedWords),
    hashtags: normalizeHashtags(clip.hashtags, bannedWords, 12),
    subtitles: normalizeSubtitleRows(clip.subtitles, maxDuration, bannedWords),
  }));

  return {
    status: 200,
    body: {
      summary: scrubServerText(String(parsed.summary ?? ''), bannedWords),
      clips: sanitizedClips,
      modelUsed: analyzeModel,
      latencyMs: Date.now() - t0,
    },
  };
}

interface ScanInputAsset {
  id: string;
  name: string;
  duration: number;
  width?: number;
  height?: number;
  storyboard?: string;
  frameTimestamps?: number[];
  audioPeaks?: Array<{ start: number; end: number; score: number }>;
  frames?: string[];
}

function computeTargetViralSec(minD: number, maxD: number): number {
  const safeMin = Math.max(6, minD || 10);
  const safeMax = Math.max(safeMin, maxD || 60);
  if (safeMax <= 45) return safeMax;
  return Math.min(48, Math.max(safeMin, 36));
}

export async function handleScanAssets(rawBody: unknown): Promise<HandlerResult> {
  const body = (rawBody ?? {}) as {
    brief?: Record<string, unknown>;
    assets?: ScanInputAsset[];
    transcriptHint?: string;
  };

  const approxBytes = JSON.stringify(body ?? {}).length;
  if (approxBytes > MAX_SCAN_JSON_BYTES) {
    return {
      status: 413,
      body: {
        error:
          'Total storyboard gambar terlalu besar untuk batas serverless (4.5 MB). Kurangi jumlah video atau coba ulangi.',
      },
    };
  }

  const brief = body?.brief ?? {};
  const transcriptHint =
    typeof body?.transcriptHint === 'string'
      ? body.transcriptHint.trim().slice(0, 4500)
      : '';
  const assets = Array.isArray(body?.assets) ? body.assets.slice(0, 12) : [];
  if (assets.length === 0) {
    return { status: 400, body: { error: 'Upload minimal 1 video untuk dianalisa AI.' } };
  }

  const minDur = Number(brief.minDuration) || 10;
  const maxDur = Math.max(minDur, Number(brief.maxDuration) || 120);
  const idealTotal = computeTargetViralSec(minDur, maxDur);
  const totalRawDur = assets.reduce((acc, a) => acc + Math.max(0, Number(a.duration) || 0), 0);
  const bannedWords = extractStringList(brief.bannedWords, 30);
  const reqHashtags = normalizeHashtags(brief.requiredHashtags, [], 15);
  const castList = formatCastList(brief.castList, 12);
  const masterDirectives = formatMasterBriefDirectives(brief);
  const hookKeywords = extractStringList(brief.requiredHookKeywords, 10);

  const inputBlocks: Array<
    | { type: 'text'; text: string }
    | { type: 'image'; mime_type: 'image/jpeg'; data: string }
  > = [];

  const requireBumperEnding = Boolean(brief.requireBumperEnding);
  const requireReactionFootage = Boolean(brief.requireReactionFootage);
  const requireMixingAsset = Boolean(brief.requireMixingAsset);
  const targetAspectRatio = String(brief.aspectRatio || '9:16');
  const hookPctCap = Number(brief.maxHookPercent) || 0;
  const briefHeader = `TUGAS: Kamu adalah Creative Director & Senior Video Editor Universal Indonesia (ahli menangani podcast, wawancara, webinar, edukasi, film/drama, vlog, berita, promosi produk, dokumentasi acara, maupun media sosial).
Kamu diberi STORYBOARD CONTACT SHEET berisi potongan frame BER-TIMESTAMP KUNING (mis. 00:05.2, 00:14.8, 00:23.4) dari SELURUH durasi setiap video yang diupload.
Pilih momen terbaik, paling relevan, paling kuat secara cerita/emosi/informasi — JANGAN sekadar menaruh semua video mentah utuh tanpa kurasi!
Sesuaikan gaya editing, pacing, transisi, dan audio dengan KARAKTER ASLI materi serta brief pengguna (jangan pakai satu pola yang sama untuk semua genre!).

KONTEKS BRIEF / PROYEK:
Judul: ${String(brief.title || 'Bebas')}
Mode: ${String(brief.mode || 'universal')}
Rasio Output Target: ${targetAspectRatio}
Tujuan: ${String(brief.objective || brief.rawBrief || '-').slice(0, 12000)}
Batas durasi brief: ${minDur}–${maxDur} detik (Total bahan mentah: ${totalRawDur.toFixed(1)} dtk)
TARGET DURASI IDEAL: ~${idealTotal} detik (WAJIB <= ${maxDur} detik!)
${hookPctCap > 0 ? `Hook luar maks: ${hookPctCap}%` : 'Hook luar: bebas (tidak dibatasi brief)'}
Bumper penutup wajib: ${requireBumperEnding ? 'YA (WAJIB ditaruh paling akhir utuh tanpa dipotong)' : 'TIDAK (akhiri secara natural sesuai cerita/CTA)'}
Footage reaksi wajib: ${requireReactionFootage ? 'YA (sertakan momen reaksi penonton/pembicara bila tersedia)' : 'opsional'}
Mixing/penggabungan multi-aset wajib: ${requireMixingAsset ? 'YA (gabungkan klip terbaik dari beberapa aset yang tersedia)' : 'opsional'}
Cast/Tokoh/Pembicara: ${castList.join(', ') || '-'}
CTA wajib: ${String(brief.requiredCta || '-')}
Hashtag wajib: ${reqHashtags.join(' ') || '-'}
Kata terlarang: ${bannedWords.join(', ') || '-'}
${masterDirectives ? `\n=== ATURAN WAJIB BRIEF ===\n${masterDirectives}` : ''}
${transcriptHint ? `\nKONTEKS DIALOG ASLI (PRIORITAS TINGGI! Potong tepat di awal/akhir kalimat atau poin penting sesuai timestamp di bawah, JANGAN potong tengah kata!):\n${transcriptHint}` : ''}

PANDUAN KLASIFIKASI ASSET:
- "bumper": logo akhir, outro, end card, sponsor card${requireBumperEnding ? ' (WAJIB taruh paling akhir, orderRank 99)' : ' (opsional; taruh di akhir hanya bila sesuai konteks penutup)'}.
- "reaksi": ekspresi penonton/testimoni/orang bicara ke kamera/review/emosi dekat.
- "hook": cuplikan pembuka yang kuat atau pernyataan paling menarik.
- "bloopers": adegan santai/belakang layar/BTS.
- "trailer": potongan adegan utama/presentasi/diskusi/acara.
- "other": klip tidak relevan dengan brief.

ATURAN CUE SHEET (BERLAKU UNIVERSAL UNTUK SEMUA GENRE VIDEO):
1. Baca timestamp kuning pada setiap tile contact sheet${transcriptHint ? ' DAN timestamp dialog asli di atas' : ''}! Gunakan startTime & endTime NYATA sesuai detik di masing-masing video (0 <= startTime < endTime <= durasi_dtk).
2. Buat 2–7 potongan terstruktur (cueSheet) yang mengikuti SATU alur utuh (isi field "selectedConcept" dan "storyArc"):
   - Cut #1 role="hook" durasi 2.5–4.5 detik: pilih pernyataan/momen pembuka paling relevan dan menarik dari seluruh durasi video (tidak harus detik 0.0 bila ada momen kuat di tengah).
   - KOHERENSI VISUAL, RASIO & CERITA:
     • Utamakan satu video tulang punggung yang utuh dan relevan bila ada; hindari lompatan orientasi mendadak (mis. 9:16 disambung 16:9 tanpa alasan kuat).
     • Jangan melompat zig-zag antar adegan tanpa benang merah dan hindari pengulangan gag/kalimat identik.
     • Mulai & akhiri potongan di batas kalimat atau jeda natural (JANGAN memotong tengah kata/poin penting!).
     • Hindari potongan serpihan super pendek (< 2.5 detik) kecuali memang reaksi/accent yang tajam.
     • Untuk edukasi/webinar/podcast: utamakan alur Pertanyaan/Masalah -> Penjelasan -> Insight/Kesimpulan. Untuk film/cerita: Setup -> Konflik -> Puncak/Emosi. Untuk promo: Hook -> Manfaat/Demo -> CTA. Untuk acara: Opening -> Momen Puncak -> Recap/Penutup.
   ${requireBumperEnding ? '- Karena brief MEWAJIBKAN bumper akhir: taruh asset kategori "bumper" paling akhir dengan role="bumper", startTime=0, endTime=durasi_dtk utuh (JANGAN DIPOTONG).' : '- Jika tidak ada kewajiban bumper di brief, JANGAN memaksa harus ada bumper; tutup dengan kalimat/momen penutup yang bersih.'}
3. Total durasi semua cut cueSheet WAJIB padat (~${idealTotal} dtk bila bahan cukup) dan MUTLAK <= ${maxDur} dtk!
4. Isi "reason" singkat (1 kalimat konkret berdasarkan visual/dialog timestamp) menjelaskan ALASAN KREATIF kenapa momen tersebut dipilih, dan "energy" 1–5.
5. Isi "storyArc" (1 kalimat ringkas alur awal -> tengah -> akhir) dan "briefCompliance" (audit aturan penting brief dengan status "met" atau "warning" + alasan singkat!).
6. Zoom: 1.0–1.14 (hook/reaksi/puncak bisa 1.05–1.12; bumper/slide edukasi/presentasi cukup 1.0).
7. ANTI DUPLIKAT VARIAN: Jika terdapat dua file identik beda rasio (misal vertical vs landscape), pilih satu yang paling sesuai rasio target agar tidak mengulang adegan.

ATURAN HOOK:
- Buat "hookOptions": 3 kalimat hook BERBEDA, MAKS 9 KATA, merujuk isi nyata Cut #1 + konteks utama${hookKeywords.length ? ` — WAJIB memuat salah satu kata kunci: ${hookKeywords.join(' / ')}!` : '.'}
- Hindari kalimat klise kosong ("Jangan lupa", "Nonton sekarang", "Wajib tonton", "Keseruan", "Momen seru").
- "suggestedHook" = pilihan hook terkuat dari "hookOptions".
- "suggestedCaption" = caption natural yang memuat pesan wajib (bila ada), CTA wajib, hashtag wajib, dan bebas kata terlarang.

PENTING LAINNYA:
- Deteksi "hasBakedSubtitles" = true HANYA bila terlihat subtitle dialog terbakar yang berganti-ganti mengikuti ucapan.
- "editDirection": sesuaikan sound design, pacing, dan transisi dengan KARAKTER KONTEN:
  • Podcast / wawancara / webinar / edukasi / berita -> preset "clean-editorial" atau "hormozi", transisi "crossfade", sfxPack "podcast" atau "subtle", sfxVolume 0.35–0.52, cutShake false, bgmDucking true (utamakan kejernihan suara!).
  • Komedi / reaksi / vlog dinamis -> preset "hormozi" atau "clean-editorial", transisi "slide-left" atau "whip-zoom", sfxPack "comedy" atau "hype", sfxVolume 0.55–0.7, bgmDucking true.
  • Film / drama / dokumenter / storytelling emosional -> preset "cinema-film" atau "drama-noir", transisi "crossfade" atau "film-burn", sfxPack "cinema", sfxVolume 0.50–0.68, cutShake false.
  • Film komedi / ringan / sitcom -> preset "cinema-film" atau "clean-editorial", transisi "crossfade" atau "slide-left" (hindari whip-zoom berlebihan), sfxPack "subtle" atau "cinema", cutShake false.
  • Gaming / esport / aksi cepat -> preset "gaming-hype", transisi "glitch-rgb" atau "whip-zoom", sfxPack "gaming", sfxVolume 0.7–0.8.
  • Promosi produk / bisnis / UMKM / affiliate -> preset "ugc-affiliate", transisi "slide-left" atau "crossfade", sfxPack "subtle", sfxVolume 0.5–0.65.
  • Isi "directorNote" dengan 1 kalimat Bahasa Indonesia spesifik menjelaskan alasan pilihan gaya, transisi, warna, dan audio untuk materi ini.
- "viralityScore" (0..99) dan "scoreBreakdown" ({ hook, pacing, emotion, clarity } 0..99): estimasi jujur kualitas kreatif internal (bukan jaminan viral).
- "scoredHooks": kembalikan 3 hook terbaik dengan format { text, angle, score }.`;

  inputBlocks.push({ type: 'text', text: briefHeader });

  for (let i = 0; i < assets.length; i++) {
    const a = assets[i];
    const stampsText =
      Array.isArray(a.frameTimestamps) && a.frameTimestamps.length > 0
        ? a.frameTimestamps.map((t) => `${Number(t).toFixed(1)}s`).join(', ')
        : 'terlihat di label kuning pada setiap tile';
    const peaksText =
      Array.isArray(a.audioPeaks) && a.audioPeaks.length > 0
        ? a.audioPeaks
            .slice(0, 5)
            .map((p) => `${Number(p.start).toFixed(1)}–${Number(p.end).toFixed(1)}s (${Math.round(Number(p.score) * 100)}%)`)
            .join(', ')
        : 'tidak tersedia';
    const wNum = Number(a.width) || 0;
    const hNum = Number(a.height) || 0;
    const orientasi =
      wNum > 0 && hNum > 0
        ? hNum > wNum
          ? 'portrait'
          : wNum > hNum
            ? 'landscape'
            : 'square'
        : 'unknown';
    inputBlocks.push({
      type: 'text',
      text: `\n=== ASSET #${i + 1} ===\nid: ${a.id}\nnama_file: ${a.name}\ndurasi_dtk: ${Number(a.duration).toFixed(1)}\nresolusi: ${wNum || '?'}x${hNum || '?'} (${orientasi})\ntimestamp_storyboard: ${stampsText}\npuncak_energi_audio: ${peaksText}`,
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

  const scanSystemInstruction =
    'Kamu senior editor video pendek universal Indonesia. Baca timestamp kuning pada storyboard contact sheet DAN dialog ber-timestamp (jika tersedia). Potong tepat pada batas kalimat & poin penting (jangan dump video mentah utuh dan jangan potong tengah kata!), tulis 3 hook tajam non-generik, dan sesuaikan paket edit (warna, transisi, audio, pacing) dengan karakter asli materi. Kembalikan JSON ketat sesuai schema.';
  const scanResponseFormat = {
    type: 'text' as const,
    mime_type: 'application/json' as const,
    schema: {
      type: 'object',
      properties: {
        selectedConcept: { type: 'string' },
        storyArc: { type: 'string' },
        briefCompliance: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              rule: { type: 'string' },
              status: { type: 'string', enum: ['met', 'warning'] },
              note: { type: 'string' },
            },
            required: ['rule', 'status', 'note'],
          },
        },
        overallSummary: { type: 'string' },
        suggestedHook: { type: 'string' },
        hookOptions: { type: 'array', items: { type: 'string' } },
        scoredHooks: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              text: { type: 'string' },
              angle: { type: 'string' },
              score: { type: 'integer' },
            },
            required: ['text', 'angle', 'score'],
          },
        },
        viralityScore: { type: 'integer' },
        scoreBreakdown: {
          type: 'object',
          properties: {
            hook: { type: 'integer' },
            pacing: { type: 'integer' },
            emotion: { type: 'integer' },
            clarity: { type: 'integer' },
          },
          required: ['hook', 'pacing', 'emotion', 'clarity'],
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
              enum: ['none', 'flash-white', 'flash-black', 'whip-zoom', 'crossfade', 'glitch-rgb', 'slide-left', 'film-burn', 'zoom-blur'],
            },
            sfxPack: {
              type: 'string',
              enum: ['none', 'subtle', 'hype', 'cinema', 'gaming', 'comedy', 'podcast'],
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
  };

  const routedScan = await executeRoutedJsonTask<Record<string, unknown>>({
    task: 'vision_scene_analysis',
    systemInstruction: scanSystemInstruction,
    input: inputBlocks,
    thinkingLevel: 'low',
    fallbackThinkingLevel: 'low',
    timeoutMs: 65_000,
    fallbackTimeoutMs: 30_000,
    responseFormat: scanResponseFormat,
  });
  const sanitized = sanitizeScanResponse(routedScan.data, assets, bannedWords);

  return {
    status: 200,
    body: {
      ...sanitized,
      modelUsed: routedScan.aiMeta.modelUsed,
      usedProModel: routedScan.aiMeta.modelUsed === PRO_MODEL,
      latencyMs: routedScan.aiMeta.latencyMs,
      aiMeta: routedScan.aiMeta,
    },
  };
}

export async function handleResearchTrends(rawBody: unknown): Promise<HandlerResult> {
  const t0 = Date.now();
  const body = (rawBody ?? {}) as {
    briefId?: string;
    briefTitle?: string;
    rawBrief?: string;
    mode?: string;
    castList?: Array<{ name?: string; role?: string } | string>;
    topicHint?: string;
    bannedWords?: string[];
    requiredCta?: string;
    requiredHashtags?: string[];
  };

  const briefTitle = typeof body.briefTitle === 'string' ? body.briefTitle.trim() : '';
  const rawBrief = typeof body.rawBrief === 'string' ? body.rawBrief.trim().slice(0, 6000) : '';
  const topicHint = typeof body.topicHint === 'string' ? body.topicHint.trim() : '';
  const mode = typeof body.mode === 'string' ? body.mode : 'universal';
  const castNames = formatCastList(body.castList, 12);
  const bannedWords = extractStringList(body.bannedWords, 30);
  const requiredCta = typeof body.requiredCta === 'string' ? body.requiredCta.trim() : '';
  const requiredHashtags = normalizeHashtags(body.requiredHashtags, [], 15);

  if (!briefTitle && !rawBrief && castNames.length === 0 && !topicHint) {
    return {
      status: 400,
      body: {
        error: 'Isi judul brief, tempel teks brief, atau sebutkan nama tokoh/topik terlebih dahulu.',
      },
    };
  }

  const ai = getGeminiClient();
  const searchPrompt = [
    'Kamu adalah produser kreatif & analis tren TikTok/Reels/Shorts Indonesia kelas atas.',
    'Gunakan pencarian web live untuk mengidentifikasi:',
    '1) Tokoh, artis, kreator, host, film, brand, atau figur publik utama yang disebut atau relevan dari konteks campaign di bawah.',
    '2) Apa yang sedang trending / hangat dibicarakan publik & media sosial Indonesia tentang tokoh/karya/topik tersebut saat ini.',
    '3) Sudut pandang (angle) emosional, fakta mengejutkan, atau kontroversi sehat yang paling memancing retensi 3 detik pertama & komentar.',
    '4) Hindari kata/tag terlarang berikut bila ada: ' + (bannedWords.join(', ') || 'tidak ada'),
    '',
    `Mode konten: ${mode}`,
    briefTitle ? `Judul Campaign/Topik: ${briefTitle}` : '',
    castNames.length > 0 ? `Daftar Tokoh Awal: ${castNames.join(', ')}` : '',
    topicHint ? `Petunjuk tambahan: ${topicHint}` : '',
    rawBrief ? `Isi Brief:\n${rawBrief}` : '',
    '',
    'Tulis ringkasan riset faktual, padat, dan tajam dalam Bahasa Indonesia.',
  ]
    .filter(Boolean)
    .join('\n');

  // Step 1: Real-time Google Search Grounding (capped at 60s inside Vercel 120s Fluid Compute budget)
  const trendsDeadlineMs = t0 + 100_000;
  const grounded = await withTimeout(
    ai.interactions.create(
      {
        model: PRO_MODEL,
        input: searchPrompt,
        tools: [{ type: 'google_search' }],
        store: false,
      },
      { maxRetries: 0, timeout: 60_000 }
    ),
    60_000
  );

  const groundedText = (grounded.output_text ?? '').trim();
  if (groundedText.length < 30) {
    throw new Error('GROUNDING_EMPTY');
  }

  const sources = extractCitationSources(grounded as Parameters<typeof extractCitationSources>[0]);

  // Step 2: Distill grounded research into structured JSON (capped at 18s)
  const structInteraction = await withTimeout(
    ai.interactions.create({
      model: FAST_MODEL,
      system_instruction:
        'Kamu adalah Clipper Pro Indonesia & Creative Director. Ubah hasil riset web live menjadi rencana hook, gaya edit, dan caption viral dalam JSON valid. Hook wajib pendek (maks 12 kata), nampol di 3 detik pertama, berbasis fakta riset, dan bebas kata terlarang. Jangan mengarang fakta di luar hasil riset.',
      input: [
        `Mode: ${mode}`,
        `Brief: ${briefTitle}`,
        `CTA wajib: ${requiredCta || '-'}`,
        `Hashtag wajib: ${requiredHashtags.join(' ') || '-'}`,
        `Kata terlarang: ${bannedWords.join(', ') || '-'}`,
        '',
        'HASIL RISET LIVE:',
        groundedText.slice(0, 7500),
      ].join('\n'),
      generation_config: { thinking_level: 'minimal' },
      store: false,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: {
          type: 'object',
          properties: {
            researchSummary: { type: 'string' },
            detectedFigures: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  name: { type: 'string' },
                  role: { type: 'string' },
                  trendAngle: { type: 'string' },
                },
                required: ['name', 'role', 'trendAngle'],
              },
            },
            trendingTopics: { type: 'array', items: { type: 'string' } },
            viralHooks: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  text: { type: 'string' },
                  angle: { type: 'string' },
                  score: { type: 'integer' },
                },
                required: ['text', 'angle', 'score'],
              },
            },
            bestHook: { type: 'string' },
            recommendedPreset: {
              type: 'string',
              enum: ['hormozi', 'cinema-film', 'gaming-hype', 'ugc-affiliate', 'clean-editorial', 'drama-noir'],
            },
            directorNote: { type: 'string' },
            captionIdea: { type: 'string' },
            suggestedHashtags: { type: 'array', items: { type: 'string' } },
          },
          required: [
            'researchSummary',
            'detectedFigures',
            'trendingTopics',
            'viralHooks',
            'bestHook',
            'recommendedPreset',
            'directorNote',
            'captionIdea',
            'suggestedHashtags',
          ],
        },
      },
      },
      { maxRetries: 1, timeout: Math.min(25_000, Math.max(8_000, remainingMs(trendsDeadlineMs))) }
    ),
    Math.min(25_000, Math.max(8_000, remainingMs(trendsDeadlineMs)))
  );

  const parsedTrend = tryParseJsonObject<{
    researchSummary?: string;
    detectedFigures?: Array<{ name: string; role: string; trendAngle: string }>;
    trendingTopics?: string[];
    viralHooks?: Array<{ text: string; angle: string; score: number }>;
    bestHook?: string;
    recommendedPreset?: string;
    directorNote?: string;
    captionIdea?: string;
    suggestedHashtags?: string[];
  }>(structInteraction.output_text ?? '');
  const parsed = parsedTrend.ok ? parsedTrend.value : {};

  const cleanHooks = (parsed.viralHooks ?? [])
    .map((h) => ({
      text: scrubServerText(String(h.text || ''), bannedWords),
      angle: String(h.angle || 'Curiosity Gap'),
      score: Math.max(60, Math.min(99, Number(h.score) || 85)),
    }))
    .filter((h) => h.text.length > 0)
    .slice(0, 5);

  const safePreset =
    parsed.recommendedPreset && ALLOWED_PRESETS.has(parsed.recommendedPreset)
      ? parsed.recommendedPreset
      : 'hormozi';

  return {
    status: 200,
    body: {
      briefId: body.briefId,
      researchSummary: scrubServerText(parsed.researchSummary || groundedText.slice(0, 260), bannedWords),
      detectedFigures: (parsed.detectedFigures ?? []).slice(0, 6),
      trendingTopics: (parsed.trendingTopics ?? []).slice(0, 5),
      viralHooks: cleanHooks,
      bestHook: scrubServerText(parsed.bestHook || cleanHooks[0]?.text || '', bannedWords),
      recommendedPreset: safePreset,
      directorNote: scrubServerText(parsed.directorNote || '', bannedWords),
      captionIdea: scrubServerText(parsed.captionIdea || '', bannedWords),
      suggestedHashtags: normalizeHashtags(parsed.suggestedHashtags, bannedWords, 8),
      sources,
      searchGrounded: sources.length > 0,
      modelUsed: `${PRO_MODEL} + google_search`,
      searchedAt: Date.now(),
      latencyMs: Date.now() - t0,
    },
  };
}

export async function handleCritiqueRender(rawBody: unknown): Promise<HandlerResult> {
  const body = (rawBody ?? {}) as {
    briefSummary?: string;
    hookText?: string;
    caption?: string;
    durationSec?: number;
    framesBase64?: string[];
  };

  const critiqueBytes = JSON.stringify(body ?? {}).length;
  if (critiqueBytes > MAX_CRITIQUE_JSON_BYTES) {
    return {
      status: 413,
      body: { error: 'Ukuran frame inspeksi terlalu besar untuk batas Vercel (4.5 MB).' },
    };
  }

  const frames = Array.isArray(body.framesBase64)
    ? body.framesBase64
        .filter((f): f is string => typeof f === 'string' && f.length > 100)
        .slice(0, 8)
    : [];
  if (frames.length === 0) {
    return { status: 400, body: { error: 'Minimal 1 frame hasil render diperlukan untuk inspeksi visual.' } };
  }

  const inputBlocks: Array<
    | { type: 'text'; text: string }
    | { type: 'image'; mime_type: 'image/jpeg'; data: string }
  > = [
    {
      type: 'text',
      text: [
        'TUGAS: Kamu adalah Senior Video QC Inspector untuk video pendek vertikal (TikTok/Reels/Shorts).',
        'Periksa frame AKTUAL hasil render yang dilampirkan. Laporkan HANYA masalah yang benar-benar tampak pada gambar (jangan mengarang!).',
        `Ringkasan Brief: ${String(body.briefSummary || '-').slice(0, 1200)}`,
        `Hook Pembuka: ${String(body.hookText || '-').slice(0, 240)}`,
        `Caption: ${String(body.caption || '-').slice(0, 400)}`,
        `Durasi Render: ${Number(body.durationSec || 0).toFixed(1)} detik`,
        '',
        'Evaluasi maksimal 5 temuan nyata (pembingkaian wajah/subjek terpotong, subtitle menumpuk/sulit dibaca, kontras/warna gelap/overexposed, layar hitam, atau ending kurang jelas).',
      ].join('\n'),
    },
  ];

  for (const frame of frames) {
    inputBlocks.push({
      type: 'image',
      mime_type: 'image/jpeg',
      data: frame.replace(/^data:image\/[a-z]+;base64,/, ''),
    });
  }

  const routedCritique = await executeRoutedJsonTask<{
    findings?: Array<{
      status?: string;
      severity?: string;
      category?: string;
      evidence?: string;
      explanation?: string;
      suggestedCorrection?: string;
      confidence?: number;
    }>;
  }>({
    task: 'render_critique',
    systemInstruction:
      'Kamu inspektor QC video profesional. Nilailah frame hasil render secara jujur dan objektif dalam Bahasa Indonesia. Kembalikan JSON ketat sesuai schema.',
    input: inputBlocks,
    thinkingLevel: 'low',
    fallbackThinkingLevel: 'low',
    timeoutMs: 35_000,
    fallbackTimeoutMs: 55_000,
    responseFormat: {
      type: 'text',
      mime_type: 'application/json',
      schema: {
        type: 'object',
        properties: {
          findings: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                status: { type: 'string', enum: ['PASS', 'WARNING', 'FAIL'] },
                severity: { type: 'string', enum: ['critical', 'major', 'minor', 'info'] },
                category: {
                  type: 'string',
                  enum: [
                    'opening_hook',
                    'subtitle_readability',
                    'visual_framing',
                    'color_consistency',
                    'ending_quality',
                    'technical_integrity',
                  ],
                },
                evidence: { type: 'string' },
                explanation: { type: 'string' },
                suggestedCorrection: { type: 'string' },
                confidence: { type: 'number' },
              },
              required: ['status', 'severity', 'category', 'evidence', 'explanation', 'suggestedCorrection', 'confidence'],
            },
          },
        },
        required: ['findings'],
      },
    },
  });

  const safeFindings = (Array.isArray(routedCritique.data.findings) ? routedCritique.data.findings : [])
    .slice(0, 6)
    .map((f) => ({
      status: f.status === 'FAIL' || f.status === 'WARNING' || f.status === 'PASS' ? f.status : 'WARNING',
      severity:
        f.severity === 'critical' || f.severity === 'major' || f.severity === 'minor' || f.severity === 'info'
          ? f.severity
          : 'minor',
      category:
        typeof f.category === 'string' &&
        [
          'opening_hook',
          'subtitle_readability',
          'visual_framing',
          'color_consistency',
          'ending_quality',
          'technical_integrity',
        ].includes(f.category)
          ? f.category
          : 'visual_framing',
      evidence: String(f.evidence || '').slice(0, 260),
      explanation: String(f.explanation || '').slice(0, 320),
      suggestedCorrection: String(f.suggestedCorrection || '').slice(0, 260),
      confidence: Math.max(0.2, Math.min(1, Number(f.confidence) || 0.7)),
    }))
    .filter((f) => f.explanation.length > 0);

  return {
    status: 200,
    body: {
      findings: safeFindings,
      modelUsed: routedCritique.aiMeta.modelUsed,
      framesInspected: frames.length,
      latencyMs: routedCritique.aiMeta.latencyMs,
      aiMeta: routedCritique.aiMeta,
    },
  };
}

