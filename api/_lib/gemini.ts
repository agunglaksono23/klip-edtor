import { GoogleGenAI } from '@google/genai';

export const PRO_MODEL = 'gemini-helium';
export const FAST_MODEL = 'gemini-3.5-flash-lite';
export const TRANSCRIBE_MODEL = 'gemini-3.5-transcribe';

export const ALLOWED_PRESETS = new Set([
  'hormozi',
  'cinema-film',
  'gaming-hype',
  'ugc-affiliate',
  'clean-editorial',
  'drama-noir',
]);

export const ALLOWED_MODES = new Set([
  'universal',
  'podcast',
  'reaksi',
  'film',
  'gaming',
  'affiliate',
  'custom',
]);

export const ALLOWED_RATIOS = new Set(['9:16', '4:5', '1:1', '16:9']);

export const ALLOWED_CATEGORIES = new Set([
  'hook',
  'reaksi',
  'trailer',
  'bloopers',
  'bumper',
  'other',
]);

export const ALLOWED_CUE_ROLES = new Set([
  'hook',
  'setup',
  'reaction',
  'climax',
  'cta',
  'bumper',
]);

export function readGeminiApiKey(): string | undefined {
  const proc = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process;
  const k = proc?.env?.GEMINI_API_KEY?.trim();
  if (!k || k === 'MY_GEMINI_API_KEY') return undefined;
  return k;
}

export function hasGeminiApiKey(): boolean {
  return Boolean(readGeminiApiKey());
}

let cachedClient: GoogleGenAI | null = null;
let cachedKey: string | undefined;
let cachedAudioClient: GoogleGenAI | null = null;
let cachedAudioKey: string | undefined;

export function getGeminiClient(): GoogleGenAI {
  const apiKey = readGeminiApiKey();
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY_MISSING');
  }
  if (!cachedClient || cachedKey !== apiKey) {
    cachedKey = apiKey;
    cachedClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: { 'User-Agent': 'aistudio-build' },
        // Only retry transient 5xx blips briefly; fail fast on 429 so fallback runs in <1s
        retryOptions: {
          attempts: 2,
          initialDelay: 0.5,
          maxDelay: 1.5,
          httpStatusCodes: [500, 502, 503],
        },
      },
    });
  }
  return cachedClient;
}

/**
 * Dedicated module-scope v1beta client for gemini-3.5-transcribe & TTS models.
 * @google/genai >= 3.0 defaults to v1 where transcribe returns HTTP 404.
 */
export function getAudioGeminiClient(): GoogleGenAI {
  const apiKey = readGeminiApiKey();
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY_MISSING');
  }
  if (!cachedAudioClient || cachedAudioKey !== apiKey) {
    cachedAudioKey = apiKey;
    cachedAudioClient = new GoogleGenAI({
      apiKey,
      apiVersion: 'v1beta',
      httpOptions: {
        headers: { 'User-Agent': 'aistudio-build' },
        retryOptions: {
          attempts: 2,
          initialDelay: 0.5,
          maxDelay: 1.5,
          httpStatusCodes: [500, 502, 503],
        },
      },
    });
  }
  return cachedAudioClient;
}

export function mapGeminiError(
  err: unknown,
  context = 'memproses permintaan AI'
): { status: number; message: string } {
  const raw = err instanceof Error ? err.message : String(err);
  const statusObj = err as { status?: unknown; code?: unknown } | null;
  const errStatus = Number(statusObj?.status ?? statusObj?.code);
  if (raw.includes('GEMINI_API_KEY_MISSING')) {
    return {
      status: 503,
      message:
        'GEMINI_API_KEY belum tersedia di environment server ini. Pastikan sudah terpasang di Settings > Secrets atau Vercel Environment Variables (Production & Preview) lalu Redeploy.',
    };
  }
  if (raw.includes('AI_TIMEOUT') || raw.toLowerCase().includes('deadline exceeded') || errStatus === 504) {
    return {
      status: 504,
      message: `Waktu proses Gemini habis saat ${context}. Coba ulangi atau kurangi jumlah/durasi klip.`,
    };
  }
  if (raw.includes('GROUNDING_EMPTY')) {
    return {
      status: 502,
      message:
        'Hasil pencarian tren live kosong untuk kata kunci ini. Coba tambahkan nama tokoh/film/topik yang lebih spesifik.',
    };
  }
  if (raw.includes('INVALID_JSON') || raw.includes('AI_RESPONSE_EMPTY') || raw.includes('Unexpected token')) {
    return {
      status: 502,
      message: `Respons Gemini tidak valid/kosong saat ${context}. Silakan ulangi proses ini.`,
    };
  }
  if (
    raw.includes('API_KEY_INVALID') ||
    raw.includes('PERMISSION_DENIED') ||
    raw.includes('403') ||
    errStatus === 401 ||
    errStatus === 403
  ) {
    return {
      status: 403,
      message:
        'GEMINI_API_KEY tidak valid atau tidak memiliki izin. Periksa kunci API di Vercel Environment Variables lalu Redeploy.',
    };
  }
  if (raw.includes('NOT_FOUND') || raw.includes('404') || errStatus === 404) {
    return {
      status: 404,
      message: `Model Gemini tidak ditemukan saat ${context}. Pastikan API key memiliki akses ke model yang dikonfigurasi.`,
    };
  }
  if (raw.includes('RESOURCE_EXHAUSTED') || raw.includes('429') || errStatus === 429) {
    return {
      status: 429,
      message: 'Kuota Gemini API sedang penuh (rate limit). Tunggu beberapa detik lalu ulangi.',
    };
  }
  if (raw.includes('PAYLOAD_TOO_LARGE') || raw.includes('413') || errStatus === 413) {
    return {
      status: 413,
      message: 'Ukuran data audio/storyboard terlalu besar untuk server Vercel (maks 4.5 MB). Kurangi durasi atau jumlah klip.',
    };
  }
  if (raw.includes('INVALID_ARGUMENT') || errStatus === 400) {
    return {
      status: 400,
      message: `Permintaan ke Gemini ditolak (parameter/media tidak valid) saat ${context}: ${raw.slice(0, 140)}`,
    };
  }
  return {
    status: 500,
    message: `Gagal ${context}: ${raw.slice(0, 180)}`,
  };
}

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}

export function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label = 'AI_TIMEOUT'): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(label)), timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

export function sanitizeJsonText(text: string): string {
  const trimmed = text.trim();
  const unfenced = trimmed.startsWith('```')
    ? trimmed.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim()
    : trimmed;
  if (unfenced.startsWith('{') || unfenced.startsWith('[')) {
    return unfenced;
  }
  const firstObj = unfenced.indexOf('{');
  const lastObj = unfenced.lastIndexOf('}');
  if (firstObj !== -1 && lastObj > firstObj) {
    return unfenced.slice(firstObj, lastObj + 1);
  }
  return unfenced;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function scrubServerText(text: string, bannedWords: string[]): string {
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

export function normalizeHashtags(rawTags: unknown, bannedWords: string[] = [], limit = 8): string[] {
  if (!Array.isArray(rawTags)) return [];
  const bannedLower = bannedWords
    .map((w) => w.trim().toLowerCase().replace(/^#/, ''))
    .filter((w) => w.length >= 2);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of rawTags) {
    const compacted = String(raw ?? '').trim().replace(/\s+/g, '');
    if (compacted.length < 2) continue;
    const tag = compacted.startsWith('#') ? compacted : `#${compacted}`;
    const stripped = tag.slice(1).toLowerCase();
    if (!stripped || seen.has(stripped)) continue;
    if (bannedLower.some((b) => stripped.includes(b))) continue;
    seen.add(stripped);
    out.push(tag);
    if (out.length >= limit) break;
  }
  return out;
}

export function extractStringList(raw: unknown, limit = 20): string[] {
  if (!Array.isArray(raw)) return [];
  return Array.from(
    new Set(raw.map((item) => String(item ?? '').trim()).filter(Boolean))
  ).slice(0, limit);
}

export function formatCastList(raw: unknown, limit = 12): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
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
    .slice(0, limit);
}

export function normalizeBriefPayload(parsed: Record<string, unknown>): Record<string, unknown> {
  const modeRaw = String(parsed.mode ?? 'universal');
  const ratioRaw = String(parsed.aspectRatio ?? '9:16');
  const minRaw = Math.round(Number(parsed.minDuration));
  const maxRaw = Math.round(Number(parsed.maxDuration));
  const minDuration = Number.isFinite(minRaw) ? Math.max(5, Math.min(180, minRaw)) : 15;
  const maxDuration = Number.isFinite(maxRaw)
    ? Math.max(minDuration, Math.min(300, maxRaw))
    : Math.max(minDuration + 15, 60);
  const hookPctRaw = Math.round(Number(parsed.maxHookPercent));
  const maxHookPercent = Number.isFinite(hookPctRaw) && hookPctRaw > 0 ? Math.max(10, Math.min(100, hookPctRaw)) : 0;
  const bannedWords = extractStringList(parsed.bannedWords, 30);
  const requiredHashtags = normalizeHashtags(parsed.requiredHashtags, [], 15);
  const recommendedHooks = extractStringList(parsed.recommendedHooks, 8).map((h) =>
    scrubServerText(h, bannedWords)
  );
  const castList = Array.isArray(parsed.castList)
    ? parsed.castList
        .map((c) => {
          if (typeof c === 'string') {
            const name = c.trim();
            return name ? { name, role: 'Tokoh' } : null;
          }
          if (c && typeof c === 'object') {
            const obj = c as { name?: unknown; role?: unknown };
            const name = String(obj.name ?? '').trim();
            if (!name) return null;
            return { name, role: String(obj.role ?? 'Tokoh').trim() || 'Tokoh' };
          }
          return null;
        })
        .filter((x): x is { name: string; role: string } => Boolean(x))
        .slice(0, 15)
    : [];

  const requiredPromoMessage = String(parsed.requiredPromoMessage ?? '').trim().slice(0, 400);
  const requiredHookKeywords = extractStringList(parsed.requiredHookKeywords, 10);
  const prohibitedRules = extractStringList(parsed.prohibitedRules, 15).map((r) => r.slice(0, 220));
  const editingStandards = extractStringList(parsed.editingStandards, 12).map((s) => s.slice(0, 220));
  const endingOrder = String(parsed.endingOrder ?? '').trim().slice(0, 200);
  const editorialConcepts = Array.isArray(parsed.editorialConcepts)
    ? parsed.editorialConcepts
        .map((item) => {
          if (!item || typeof item !== 'object') return null;
          const obj = item as Record<string, unknown>;
          const title = String(obj.title ?? '').trim();
          const headline = scrubServerText(String(obj.headline ?? '').trim(), bannedWords);
          if (!title && !headline) return null;
          return {
            title: title || 'Konsep',
            theme: String(obj.theme ?? '').trim().slice(0, 140),
            headline: headline.slice(0, 160),
            flow: String(obj.flow ?? '').trim().slice(0, 320),
          };
        })
        .filter((x): x is { title: string; theme: string; headline: string; flow: string } => Boolean(x))
        .slice(0, 5)
    : [];

  return {
    ...parsed,
    title: String(parsed.title ?? '').trim() || 'Campaign Baru',
    mode: ALLOWED_MODES.has(modeRaw) ? modeRaw : 'universal',
    aspectRatio: ALLOWED_RATIOS.has(ratioRaw) ? ratioRaw : '9:16',
    minDuration,
    maxDuration,
    maxHookPercent,
    allowedPlatforms: extractStringList(parsed.allowedPlatforms, 6),
    requiredHashtags,
    bannedWords,
    recommendedHooks: recommendedHooks.filter(Boolean),
    castList,
    ...(requiredPromoMessage ? { requiredPromoMessage } : {}),
    ...(requiredHookKeywords.length ? { requiredHookKeywords } : {}),
    ...(editorialConcepts.length ? { editorialConcepts } : {}),
    ...(prohibitedRules.length ? { prohibitedRules } : {}),
    ...(editingStandards.length ? { editingStandards } : {}),
    ...(endingOrder ? { endingOrder } : {}),
  };
}

export function formatMasterBriefDirectives(brief: Record<string, unknown>): string {
  const lines: string[] = [];
  const promo = String(brief.requiredPromoMessage ?? '').trim();
  if (promo) lines.push(`Pesan Promosi Wajib: "${promo}"`);

  const hookKeywords = extractStringList(brief.requiredHookKeywords, 10);
  if (hookKeywords.length) {
    lines.push(`Kata Kunci WAJIB di Hook/Headline awal: ${hookKeywords.join(' ATAU ')}`);
  }

  const endingOrder = String(brief.endingOrder ?? '').trim();
  if (endingOrder) lines.push(`Urutan Ending Wajib: ${endingOrder}`);

  if (Array.isArray(brief.editorialConcepts) && brief.editorialConcepts.length > 0) {
    const concepts = brief.editorialConcepts
      .slice(0, 5)
      .map((c, idx) => {
        if (!c || typeof c !== 'object') return '';
        const o = c as Record<string, unknown>;
        return `  ${idx + 1}) ${String(o.title ?? 'Konsep')} [Tema: ${String(o.theme ?? '-')}] — Headline: "${String(o.headline ?? '-')}" — Alur: ${String(o.flow ?? '-')}`;
      })
      .filter(Boolean);
    if (concepts.length) {
      lines.push(
        `Konsep Kreatif Resmi (PILIH SATU yang paling cocok dengan materi, JANGAN digabung paksa!):\n${concepts.join('\n')}`
      );
    }
  }

  const prohibited = extractStringList(brief.prohibitedRules, 15);
  if (prohibited.length) {
    lines.push(`LARANGAN CAMPAIGN WAJIB DIPATUHI:\n${prohibited.map((r) => `  - ${r}`).join('\n')}`);
  }

  const standards = extractStringList(brief.editingStandards, 12);
  if (standards.length) {
    lines.push(`Standar Editing Brief:\n${standards.map((s) => `  - ${s}`).join('\n')}`);
  }

  return lines.join('\n');
}

/**
 * Removes bracketed/parenthesized non-speech stage directions (e.g. [tawa], [musik],
 * (tertawa), [sfx], [silence]) that STT models occasionally emit alongside dialogue.
 */
export function stripStageDirections(text: string): string {
  return text
    .replace(/\[(?:tawa|tertawa|ketawa|musik|music|lagu|audio|sfx|sound|applause|tepuk\s*tangan|hening|silence|inaudible|tidak\s*terdengar|menghela\s*napas|napas|sigh|groan|laugh|laughter|giggle|chuckle|snicker|crying|menangis|noise|suara|bisik|terbatuk|batuk)[^\]]*\]/gi, ' ')
    .replace(/\((?:tawa|tertawa|ketawa|musik|music|lagu|audio|sfx|sound|applause|tepuk\s*tangan|hening|silence|inaudible|tidak\s*terdengar|menghela\s*napas|napas|sigh|groan|laugh|laughter|giggle|chuckle|snicker|crying|menangis|noise|suara|bisik|terbatuk|batuk)[^)]*\)/gi, ' ')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

export function normalizeSubtitleRows(
  rawSubs: unknown,
  maxDuration: number,
  bannedWords: string[] = []
): Array<{ start: number; end: number; text: string; highlightWord?: string }> {
  if (!Array.isArray(rawSubs)) return [];
  const cap = Number.isFinite(maxDuration) && maxDuration > 0 ? maxDuration : 120;
  const rows: Array<{ start: number; end: number; text: string; highlightWord?: string }> = [];

  for (const item of rawSubs) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as { start?: unknown; end?: unknown; text?: unknown; highlightWord?: unknown };
    const cleanText = scrubServerText(
      stripStageDirections(String(obj.text ?? '').trim()),
      bannedWords
    )
      .replace(/^[\s.,!?;:\-–—]+|[\s\-–—]+$/g, '')
      .trim();
    if (!cleanText || !/[\p{L}\p{N}]/u.test(cleanText)) continue;

    const rawStart = Number(obj.start);
    const rawEnd = Number(obj.end);
    if (!Number.isFinite(rawStart) || rawStart >= cap - 0.15) continue;
    const start = Math.max(0, rawStart);
    if (Number.isFinite(rawEnd) && rawEnd - start <= 0.12) continue;
    const fallbackEnd = Math.min(cap, start + 1.4);
    const end = Number.isFinite(rawEnd) ? Math.min(cap, rawEnd) : fallbackEnd;
    if (end <= start + 0.12) continue;

    const highlightRaw = obj.highlightWord
      ? scrubServerText(stripStageDirections(String(obj.highlightWord).trim()), bannedWords)
      : '';
    rows.push({
      start: Number(start.toFixed(2)),
      end: Number(end.toFixed(2)),
      text: cleanText,
      ...(highlightRaw ? { highlightWord: highlightRaw } : {}),
    });
  }

  // Sort chronologically and fix overlapping adjacent intervals / duplicate echo rows
  rows.sort((a, b) => a.start - b.start || a.end - b.end);
  const deduped: Array<{ start: number; end: number; text: string; highlightWord?: string }> = [];
  const norm = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]+/gu, '')
      .replace(/\s+/g, ' ')
      .trim();

  for (const row of rows) {
    const prev = deduped[deduped.length - 1];
    if (prev) {
      // Merge immediate duplicate echo lines
      if (norm(prev.text) === norm(row.text) && row.start - prev.end < 0.4) {
        prev.end = Number(Math.max(prev.end, row.end).toFixed(2));
        continue;
      }
      // Trim previous segment end so adjacent captions never flicker/overlap
      if (prev.end > row.start) {
        const clampedEnd = Number(Math.max(prev.start + 0.12, row.start - 0.03).toFixed(2));
        prev.end = clampedEnd;
      }
      if (row.start < prev.start + 0.08 && row.end <= prev.end + 0.08) {
        continue;
      }
    }
    deduped.push(row);
  }

  return deduped.slice(0, 140);
}

export function extractCastBareNames(raw: unknown, limit = 15): string[] {
  if (!Array.isArray(raw)) return [];
  const names: string[] = [];
  for (const item of raw) {
    const rawName =
      typeof item === 'string'
        ? item.split('(')[0]
        : item && typeof item === 'object'
          ? String((item as { name?: unknown }).name ?? '')
          : '';
    const cleaned = rawName.trim();
    if (cleaned.length >= 3) {
      names.push(cleaned);
    }
    if (names.length >= limit) break;
  }
  return Array.from(new Set(names));
}

function phoneticSkeleton(word: string): string {
  return word
    .toLowerCase()
    .replace(/[^a-z]/g, '')
    .replace(/ph/g, 'f')
    .replace(/[ckq]/g, 'k')
    .replace(/[gj]/g, 'g')
    .replace(/[dt]/g, 't')
    .replace(/[bp]/g, 'p')
    .replace(/[vw]/g, 'v')
    .replace(/[sz]/g, 's')
    .replace(/y/g, 'i')
    .replace(/[aeiou]+/g, 'a')
    .replace(/(.)\1+/g, '$1');
}

function levenshteinDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  let prev = Array.from({ length: n + 1 }, (_, i) => i);
  for (let i = 1; i <= m; i++) {
    const curr = [i];
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    prev = curr;
  }
  return prev[n];
}

/**
 * Generic cast-list spelling correction: repairs close phonetic/edit-distance STT slips
 * (e.g. a shouted proper noun misheard as a near-sounding word) strictly against the active
 * campaign's castList without any hardcoded movie/character names.
 */
export function correctCastNamesInText(text: string, castNames: string[]): string {
  if (!text.trim() || castNames.length === 0) return text;
  const targets = castNames
    .map((n) => n.trim())
    .filter((n) => n.length >= 4 && !n.includes(' '))
    .map((n) => ({
      canonical: n,
      lower: n.toLowerCase(),
      skel: phoneticSkeleton(n),
    }));
  if (targets.length === 0) return text;

  const commonIndonesianWords = new Set([
    'dengan',
    'dalam',
    'dapat',
    'datang',
    'jalan',
    'jangan',
    'karena',
    'keren',
    'kerja',
    'kecil',
    'besar',
    'banyak',
    'bagus',
    'benar',
    'belum',
    'bukan',
    'makan',
    'makanan',
    'minum',
    'masuk',
    'masih',
    'mulai',
    'orang',
    'punya',
    'pakai',
    'pasti',
    'pergi',
    'pesan',
    'salah',
    'sama',
    'sangat',
    'selalu',
    'semua',
    'senang',
    'siapa',
    'sudah',
    'suka',
    'tahu',
    'tahun',
    'tapi',
    'teman',
    'terima',
    'tidak',
    'untuk',
    'waktu',
    'kalau',
    'rasanya',
    'masakan',
    'doyan',
    'sini',
    'ganti',
  ]);

  return text
    .split(/(\s+)/)
    .map((token) => {
      if (!token.trim()) return token;
      const match = token.match(/^([^a-zA-Z]*)([a-zA-Z]+)([^a-zA-Z]*)$/);
      if (!match) return token;
      const [, prefix, core, suffix] = match;
      const lower = core.toLowerCase();
      if (core.length < 4 || commonIndonesianWords.has(lower)) return token;
      // Already matches a cast name exactly
      const exact = targets.find((t) => t.lower === lower);
      if (exact) return `${prefix}${exact.canonical}${suffix}`;

      const tokenSkel = phoneticSkeleton(core);
      // Only correct strong phonetic/spelling candidates (capitalized callouts or near-identical skeletons)
      const isCapitalized = core[0] === core[0].toUpperCase() && core[0] !== core[0].toLowerCase();
      let best: { canonical: string; score: number } | null = null;
      for (const t of targets) {
        if (Math.abs(core.length - t.lower.length) > 2) continue;
        const dist = levenshteinDistance(lower, t.lower);
        const skelDist = levenshteinDistance(tokenSkel, t.skel);
        const maxLen = Math.max(lower.length, t.lower.length);
        const sim = 1 - dist / maxLen;
        const sameInitial = lower[0] === t.lower[0];
        const strongMatch =
          (sameInitial && skelDist === 0 && dist <= 2) ||
          (isCapitalized && sameInitial && skelDist <= 1 && sim >= 0.6) ||
          (isCapitalized && sameInitial && dist === 1 && maxLen >= 5);
        if (strongMatch && (!best || sim > best.score)) {
          best = { canonical: t.canonical, score: sim };
        }
      }
      return best ? `${prefix}${best.canonical}${suffix}` : token;
    })
    .join('');
}

/**
 * Ensures Stage 2 subtitle alignment never shreds dialogue into sparse single-word flickers
 * or drops >22% of words from the verified verbatim transcript.
 */
export function ensureSubtitlePhraseQuality(
  aligned: Array<{ start: number; end: number; text: string; highlightWord?: string }>,
  verbatimTranscript: string,
  maxDuration: number,
  bannedWords: string[] = []
): { rows: Array<{ start: number; end: number; text: string; highlightWord?: string }>; usedFallback: boolean } {
  const cleanWords = stripStageDirections(verbatimTranscript)
    .split(/\s+/)
    .map((w) => w.trim())
    .filter(Boolean);

  if (cleanWords.length === 0) {
    return { rows: aligned, usedFallback: false };
  }

  const alignedWordsCount = aligned.reduce(
    (sum, r) => sum + r.text.trim().split(/\s+/).filter(Boolean).length,
    0
  );
  // Never overwrite a valid multi-phrase PRO result when Tier 1 returned a short/garbled snippet
  if (aligned.length > 0 && (cleanWords.length < 4 || alignedWordsCount >= cleanWords.length)) {
    return { rows: aligned, usedFallback: false };
  }

  const singleWordRows = aligned.filter(
    (r) => r.text.trim().split(/\s+/).filter(Boolean).length === 1
  ).length;

  const droppedTooMany = cleanWords.length >= 6 && alignedWordsCount < cleanWords.length * 0.45;
  const shreddedToSingles =
    aligned.length >= 4 && cleanWords.length >= 8 && singleWordRows / aligned.length > 0.6;

  if (aligned.length > 0 && !droppedTooMany && !shreddedToSingles) {
    return { rows: aligned, usedFallback: false };
  }

  // Group verbatim words into balanced 3-word phrases (avoiding lonely 1-word trailing orphans)
  const chunkSize = 3;
  const groups: string[][] = [];
  for (let i = 0; i < cleanWords.length; i += chunkSize) {
    groups.push(cleanWords.slice(i, i + chunkSize));
  }
  if (groups.length >= 2 && groups[groups.length - 1].length === 1 && groups[groups.length - 2].length >= 3) {
    const moved = groups[groups.length - 2].pop();
    if (moved) groups[groups.length - 1].unshift(moved);
  }

  const totalWords = Math.max(1, cleanWords.length);
  const safeDur = Number.isFinite(maxDuration) && maxDuration > 0 ? maxDuration : Math.max(2, totalWords * 0.45);
  let cursor = 0;
  const rebuilt = normalizeSubtitleRows(
    groups.map((g, idx) => {
      const text = g.join(' ');
      const dur =
        idx === groups.length - 1
          ? Math.max(0.45, safeDur - cursor)
          : Math.max(0.55, (g.length / totalWords) * safeDur);
      const row = { start: cursor, end: Math.min(safeDur, cursor + dur), text };
      cursor += dur;
      return row;
    }),
    safeDur,
    bannedWords
  );

  return { rows: rebuilt, usedFallback: true };
}

export function sanitizeScanResponse(
  parsed: Record<string, unknown>,
  inputAssets: Array<{ id: string; duration: number }>,
  bannedWords: string[]
): Record<string, unknown> {
  const assetDurMap = new Map(
    inputAssets.map((a) => [a.id, Math.max(0.5, Number(a.duration) || 10)])
  );

  const rawHookOptions = Array.isArray(parsed.hookOptions)
    ? parsed.hookOptions
        .map((h) => scrubServerText(String(h ?? ''), bannedWords))
        .filter((h) => h.length >= 4)
        .slice(0, 4)
    : [];
  const suggestedHook = scrubServerText(
    String(parsed.suggestedHook ?? rawHookOptions[0] ?? ''),
    bannedWords
  );
  const suggestedCaption = scrubServerText(String(parsed.suggestedCaption ?? ''), bannedWords);
  const overallSummary = scrubServerText(String(parsed.overallSummary ?? ''), bannedWords);

  const rawCue = Array.isArray(parsed.cueSheet) ? parsed.cueSheet : [];
  const cueSheet = rawCue
    .map((item) => {
      if (!item || typeof item !== 'object') return null;
      const obj = item as Record<string, unknown>;
      const assetId = String(obj.assetId ?? '');
      const dur = assetDurMap.get(assetId);
      if (!dur) return null;
      const startTime = Math.max(0, Math.min(dur - 0.3, Number(obj.startTime) || 0));
      const rawEnd = Number(obj.endTime);
      const endTime = Number.isFinite(rawEnd)
        ? Math.max(startTime + 0.3, Math.min(dur, rawEnd))
        : dur;
      const roleRaw = String(obj.role ?? 'setup');
      const role = ALLOWED_CUE_ROLES.has(roleRaw) ? roleRaw : 'setup';
      const zoomRaw = Number(obj.zoom);
      const zoom = role === 'bumper' ? 1 : Number.isFinite(zoomRaw) ? Math.max(1, Math.min(1.22, zoomRaw)) : 1.04;
      return {
        assetId,
        startTime: Number(startTime.toFixed(2)),
        endTime: Number(endTime.toFixed(2)),
        role,
        label: scrubServerText(String(obj.label ?? role), bannedWords).slice(0, 60),
        reason: scrubServerText(String(obj.reason ?? ''), bannedWords).slice(0, 200),
        energy: Math.max(1, Math.min(5, Math.round(Number(obj.energy) || 3))),
        zoom: Number(zoom.toFixed(2)),
      };
    })
    .filter(Boolean)
    .slice(0, 12);

  const rawAssets = Array.isArray(parsed.assets) ? parsed.assets : [];
  const assets = rawAssets
    .map((item) => {
      if (!item || typeof item !== 'object') return null;
      const obj = item as Record<string, unknown>;
      const id = String(obj.id ?? '');
      if (!assetDurMap.has(id)) return null;
      const catRaw = String(obj.category ?? 'other');
      return {
        id,
        category: ALLOWED_CATEGORIES.has(catRaw) ? catRaw : 'other',
        hasBakedSubtitles: Boolean(obj.hasBakedSubtitles),
        visualSummary: scrubServerText(String(obj.visualSummary ?? ''), bannedWords),
        orderRank: Number.isFinite(Number(obj.orderRank)) ? Math.round(Number(obj.orderRank)) : 50,
        matchesBrief: obj.matchesBrief !== false,
        briefNote: obj.briefNote ? scrubServerText(String(obj.briefNote), bannedWords) : undefined,
      };
    })
    .filter(Boolean);

  const editDirection =
    parsed.editDirection && typeof parsed.editDirection === 'object'
      ? {
          ...(parsed.editDirection as Record<string, unknown>),
          directorNote: scrubServerText(
            String((parsed.editDirection as Record<string, unknown>).directorNote ?? ''),
            bannedWords
          ),
        }
      : parsed.editDirection;

  const clampScore = (v: unknown, fallback: number): number => {
    const n = Number(v);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(10, Math.min(99, Math.round(n)));
  };

  const viralityScore =
    parsed.viralityScore !== undefined ? clampScore(parsed.viralityScore, 75) : undefined;
  const rawBd =
    parsed.scoreBreakdown && typeof parsed.scoreBreakdown === 'object'
      ? (parsed.scoreBreakdown as Record<string, unknown>)
      : null;
  const scoreBreakdown = rawBd
    ? {
        hook: clampScore(rawBd.hook, viralityScore ?? 75),
        pacing: clampScore(rawBd.pacing, viralityScore ?? 75),
        emotion: clampScore(rawBd.emotion, viralityScore ?? 75),
        clarity: clampScore(rawBd.clarity, viralityScore ?? 75),
      }
    : undefined;

  const rawScoredHooks = Array.isArray(parsed.scoredHooks)
    ? parsed.scoredHooks
        .map((item) => {
          if (!item || typeof item !== 'object') return null;
          const o = item as Record<string, unknown>;
          const text = scrubServerText(String(o.text ?? '').trim(), bannedWords);
          if (text.length < 4) return null;
          return {
            text,
            angle: String(o.angle ?? 'Hook Viral').trim().slice(0, 32),
            score: clampScore(o.score, 80),
          };
        })
        .filter((x): x is { text: string; angle: string; score: number } => Boolean(x))
        .slice(0, 4)
    : undefined;

  const selectedConcept = parsed.selectedConcept
    ? scrubServerText(String(parsed.selectedConcept).trim(), bannedWords).slice(0, 100)
    : undefined;
  const storyArc = parsed.storyArc
    ? scrubServerText(String(parsed.storyArc).trim(), bannedWords).slice(0, 240)
    : undefined;
  const briefCompliance = Array.isArray(parsed.briefCompliance)
    ? parsed.briefCompliance
        .map((item) => {
          if (!item || typeof item !== 'object') return null;
          const o = item as Record<string, unknown>;
          const rule = scrubServerText(String(o.rule ?? '').trim(), bannedWords).slice(0, 120);
          if (!rule) return null;
          const status: 'met' | 'warning' =
            String(o.status ?? '').toLowerCase() === 'warning' ? 'warning' : 'met';
          const note = scrubServerText(String(o.note ?? '').trim(), bannedWords).slice(0, 180);
          return { rule, status, note };
        })
        .filter((x): x is { rule: string; status: 'met' | 'warning'; note: string } => Boolean(x))
        .slice(0, 10)
    : undefined;

  return {
    ...parsed,
    overallSummary,
    suggestedHook,
    hookOptions: rawHookOptions,
    suggestedCaption,
    cueSheet,
    assets,
    editDirection,
    ...(viralityScore !== undefined ? { viralityScore } : {}),
    ...(scoreBreakdown ? { scoreBreakdown } : {}),
    ...(rawScoredHooks && rawScoredHooks.length > 0 ? { scoredHooks: rawScoredHooks } : {}),
    ...(selectedConcept ? { selectedConcept } : {}),
    ...(storyArc ? { storyArc } : {}),
    ...(briefCompliance && briefCompliance.length > 0 ? { briefCompliance } : {}),
  };
}

export function extractCitationSources(interaction: {
  steps?: Array<{
    type?: string;
    content?: Array<{
      type?: string;
      annotations?: Array<{ type?: string; url?: string; title?: string }>;
    }>;
  }>;
}): Array<{ url: string; title: string }> {
  const byUrl = new Map<string, string>();
  for (const step of interaction.steps ?? []) {
    if (step.type === 'model_output') {
      for (const block of step.content ?? []) {
        if (block.type === 'text') {
          for (const ann of block.annotations ?? []) {
            if (ann.type === 'url_citation' && ann.url && !byUrl.has(ann.url)) {
              try {
                const u = new URL(ann.url);
                if (u.protocol === 'https:' || u.protocol === 'http:') {
                  byUrl.set(ann.url, ann.title?.trim() || u.hostname);
                }
              } catch {
                // Skip invalid URL
              }
            }
          }
        }
      }
    }
  }
  return Array.from(byUrl.entries())
    .slice(0, 8)
    .map(([url, title]) => ({ url, title }));
}
