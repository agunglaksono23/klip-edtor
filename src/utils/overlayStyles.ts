import type {
  CampaignBrief,
  CaptionStyle,
  ClippingMode,
  HookStyle,
  OverlayFontId,
  SubtitleSegment,
  SubtitleSize,
} from '../types/clip';

export interface OverlayFontMeta {
  id: OverlayFontId;
  label: string;
  cssFamily: string;
  canvasFamily: string;
  weight: number;
  letterSpacing: string;
  defaultUppercase: boolean;
  recommendedFor: string;
}

export const OVERLAY_FONTS: Record<OverlayFontId, OverlayFontMeta> = {
  jakarta: {
    id: 'jakarta',
    label: 'Plus Jakarta Sans',
    cssFamily: '"Plus Jakarta Sans", system-ui, sans-serif',
    canvasFamily: '"Plus Jakarta Sans", sans-serif',
    weight: 800,
    letterSpacing: '-0.02em',
    defaultUppercase: false,
    recommendedFor: 'Editorial / Edukasi',
  },
  montserrat: {
    id: 'montserrat',
    label: 'Montserrat Black',
    cssFamily: '"Montserrat", "Plus Jakarta Sans", sans-serif',
    canvasFamily: '"Montserrat", sans-serif',
    weight: 900,
    letterSpacing: '-0.02em',
    defaultUppercase: true,
    recommendedFor: 'Hormozi / Podcast Viral',
  },
  poppins: {
    id: 'poppins',
    label: 'Poppins Bold',
    cssFamily: '"Poppins", "Plus Jakarta Sans", sans-serif',
    canvasFamily: '"Poppins", sans-serif',
    weight: 800,
    letterSpacing: '-0.01em',
    defaultUppercase: false,
    recommendedFor: 'TikTok ID / Reaksi & UGC',
  },
  anton: {
    id: 'anton',
    label: 'Anton Punch',
    cssFamily: '"Anton", Impact, sans-serif',
    canvasFamily: '"Anton", Impact, sans-serif',
    weight: 400,
    letterSpacing: '0.02em',
    defaultUppercase: true,
    recommendedFor: 'Hook Keras / Gaming / Klip Cepat',
  },
  bebas: {
    id: 'bebas',
    label: 'Bebas Neue',
    cssFamily: '"Bebas Neue", Impact, sans-serif',
    canvasFamily: '"Bebas Neue", Impact, sans-serif',
    weight: 400,
    letterSpacing: '0.04em',
    defaultUppercase: true,
    recommendedFor: 'Film / Trailer / Cinema',
  },
};

export const OVERLAY_FONT_LIST: OverlayFontMeta[] = [
  OVERLAY_FONTS.montserrat,
  OVERLAY_FONTS.anton,
  OVERLAY_FONTS.bebas,
  OVERLAY_FONTS.poppins,
  OVERLAY_FONTS.jakarta,
];

export const HOOK_STYLE_META: Array<{ id: HookStyle; label: string; hint: string }> = [
  { id: 'impact-bar', label: 'Impact', hint: 'Stroke tebal kontras tinggi' },
  { id: 'pill-marker', label: 'Marker', hint: 'Stabilo kuning gaya TikTok' },
  { id: 'cinema-stack', label: 'Cinema', hint: 'Tebal bersih + garis aksen' },
  { id: 'glass', label: 'Gelap', hint: 'Kotak hitam transparan' },
  { id: 'accent', label: 'Aksen', hint: 'Blok oranye tajam' },
  { id: 'minimal', label: 'Minimal', hint: 'Teks putih + bayangan' },
];

export const SUBTITLE_SIZE_SCALE: Record<SubtitleSize, number> = {
  sm: 0.86,
  md: 1.0,
  lg: 1.18,
};

export interface ModeStylePreset {
  hookFont: OverlayFontId;
  hookStyle: HookStyle;
  subtitleFont: OverlayFontId;
  captionStyle: CaptionStyle;
  subtitleUppercase: boolean;
  subtitlePositionY: number;
  subtitleSize: SubtitleSize;
}

export function getDefaultFontsForMode(mode: ClippingMode): ModeStylePreset {
  switch (mode) {
    case 'film':
      return {
        hookFont: 'bebas',
        hookStyle: 'cinema-stack',
        subtitleFont: 'poppins',
        captionStyle: 'bold-pop',
        subtitleUppercase: false,
        subtitlePositionY: 0.68,
        subtitleSize: 'md',
      };
    case 'podcast':
      return {
        hookFont: 'montserrat',
        hookStyle: 'impact-bar',
        subtitleFont: 'montserrat',
        captionStyle: 'bold-pop',
        subtitleUppercase: true,
        subtitlePositionY: 0.65,
        subtitleSize: 'md',
      };
    case 'reaksi':
      return {
        hookFont: 'poppins',
        hookStyle: 'pill-marker',
        subtitleFont: 'poppins',
        captionStyle: 'bold-pop',
        subtitleUppercase: false,
        subtitlePositionY: 0.66,
        subtitleSize: 'md',
      };
    case 'gaming':
      return {
        hookFont: 'anton',
        hookStyle: 'impact-bar',
        subtitleFont: 'anton',
        captionStyle: 'bold-pop',
        subtitleUppercase: true,
        subtitlePositionY: 0.66,
        subtitleSize: 'lg',
      };
    case 'affiliate':
      return {
        hookFont: 'poppins',
        hookStyle: 'pill-marker',
        subtitleFont: 'montserrat',
        captionStyle: 'karaoke-amber',
        subtitleUppercase: true,
        subtitlePositionY: 0.66,
        subtitleSize: 'md',
      };
    default:
      return {
        hookFont: 'montserrat',
        hookStyle: 'impact-bar',
        subtitleFont: 'poppins',
        captionStyle: 'bold-pop',
        subtitleUppercase: false,
        subtitlePositionY: 0.66,
        subtitleSize: 'md',
      };
  }
}

export function getOverlayFontCss(fontId?: OverlayFontId): string {
  return (fontId && OVERLAY_FONTS[fontId]?.cssFamily) || OVERLAY_FONTS.jakarta.cssFamily;
}

export function getOverlayFontCanvas(fontId?: OverlayFontId): OverlayFontMeta {
  return (fontId && OVERLAY_FONTS[fontId]) || OVERLAY_FONTS.jakarta;
}

/**
 * Shared responsive font sizing for both DOM PreviewStage and Canvas VideoExporter
 * so preview and exported MP4/WebM match 1:1 regardless of stage width or aspect ratio.
 */
export function computeHookFontPx(
  stageWidth: number,
  stageHeight: number,
  fontId?: OverlayFontId,
  hookStyle?: HookStyle
): number {
  const safeW = Math.max(180, stageWidth);
  const safeH = Math.max(180, stageHeight);
  const isVertical = safeH > safeW;
  const isTallFont = fontId === 'anton' || fontId === 'bebas';
  const baseRatio = isVertical ? (isTallFont ? 0.068 : 0.054) : isTallFont ? 0.048 : 0.039;
  const styleBoost = hookStyle === 'impact-bar' || hookStyle === 'cinema-stack' ? 1.06 : 1;
  return Math.max(12, safeW * baseRatio * styleBoost);
}

export function computeSubtitleFontPx(
  stageWidth: number,
  stageHeight: number,
  fontId?: OverlayFontId,
  subtitleSize?: SubtitleSize
): number {
  const safeW = Math.max(180, stageWidth);
  const safeH = Math.max(180, stageHeight);
  const isVertical = safeH > safeW;
  const sizeScale = SUBTITLE_SIZE_SCALE[subtitleSize ?? 'md'] ?? 1;
  const isTallFont = fontId === 'anton' || fontId === 'bebas';
  const baseRatio = isVertical ? (isTallFont ? 0.068 : 0.056) : isTallFont ? 0.046 : 0.038;
  return Math.max(11, safeW * baseRatio * sizeScale);
}

function parseSrtTimestamp(raw: string): number | null {
  const m = raw.trim().match(/^(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})$/);
  if (!m) return null;
  const hrs = Number(m[1]);
  const mins = Number(m[2]);
  const secs = Number(m[3]);
  const ms = Number(m[4].padEnd(3, '0'));
  if (![hrs, mins, secs, ms].every(Number.isFinite)) return null;
  return hrs * 3600 + mins * 60 + secs + ms / 1000;
}

/**
 * Parses standard .SRT (or WebVTT-like timestamped) text into clean SubtitleSegments.
 * Tolerates CRLF, comma or dot decimal ms, inline HTML tags, and extra blank lines.
 */
export function parseSrtContent(raw: string): SubtitleSegment[] {
  const cleaned = raw.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const blocks = cleaned.split(/\n{2,}/);
  const segments: SubtitleSegment[] = [];

  for (let i = 0; i < blocks.length; i++) {
    const lines = blocks[i]
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) continue;

    // Skip WEBVTT header
    if (lines[0].toUpperCase().startsWith('WEBVTT')) continue;

    const arrowIdx = lines.findIndex((l) => l.includes('-->'));
    if (arrowIdx < 0) continue;

    const [startRaw, endRaw] = lines[arrowIdx].split('-->');
    if (!startRaw || !endRaw) continue;

    const start = parseSrtTimestamp(startRaw);
    const end = parseSrtTimestamp(endRaw.trim().split(/\s+/)[0]);
    if (start === null || end === null || end <= start) continue;

    const text = lines
      .slice(arrowIdx + 1)
      .join(' ')
      .replace(/<[^>]+>/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!text) continue;

    segments.push({
      id: `srt-${Date.now()}-${i}`,
      start: Number(start.toFixed(2)),
      end: Number(end.toFixed(2)),
      text,
    });
  }

  return segments.sort((a, b) => a.start - b.start);
}

const INDONESIAN_STOPWORDS = new Set([
  'yang',
  'dan',
  'di',
  'ke',
  'dari',
  'itu',
  'ini',
  'dengan',
  'untuk',
  'ada',
  'atau',
  'aja',
  'sih',
  'kok',
  'ya',
  'nya',
  'aku',
  'kamu',
  'dia',
  'juga',
  'bisa',
  'akan',
  'karena',
  'pada',
  'saat',
  'tapi',
  'kalau',
  'jadi',
  'udah',
  'sudah',
  'yg',
]);

function pickHighlightWord(words: string[]): string | undefined {
  let best: string | undefined;
  let bestScore = -1;
  for (const w of words) {
    const clean = w.replace(/[^a-zA-Z0-9]/g, '');
    if (clean.length < 3) continue;
    const lower = clean.toLowerCase();
    let score = clean.length;
    if (/\d/.test(clean)) score += 6; // numbers pop hard in hooks/subs
    if (INDONESIAN_STOPWORDS.has(lower)) score -= 8;
    if (score > bestScore) {
      bestScore = score;
      best = clean;
    }
  }
  return bestScore > 0 ? best : undefined;
}

/**
 * Splits long subtitle sentences into snappy viral 2–3 word chunks (Hormozi style)
 * while preserving exact start/end span proportionally by character weight.
 */
export function chunkSubtitlesForViral(
  segments: SubtitleSegment[],
  maxWords = 3
): SubtitleSegment[] {
  const safeMax = Math.max(1, Math.min(6, Math.round(maxWords)));
  const out: SubtitleSegment[] = [];

  for (let sIdx = 0; sIdx < segments.length; sIdx++) {
    const seg = segments[sIdx];
    const words = seg.text.trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) continue;

    if (words.length <= safeMax) {
      out.push({
        ...seg,
        highlightWord: seg.highlightWord || pickHighlightWord(words),
      });
      continue;
    }

    const groups: string[][] = [];
    for (let i = 0; i < words.length; i += safeMax) {
      groups.push(words.slice(i, i + safeMax));
    }
    // Avoid lonely 1-word trailing orphan when previous chunk can stay balanced
    if (groups.length >= 2 && groups[groups.length - 1].length === 1 && groups[groups.length - 2].length >= 3) {
      const moved = groups[groups.length - 2].pop();
      if (moved) groups[groups.length - 1].unshift(moved);
    }

    const start = Math.max(0, seg.start);
    const totalDur = Math.max(0.4, seg.end - start);
    // Keep sentence together if splitting would create frantic <0.55s unreadable flashes
    if (totalDur / groups.length < 0.55 && words.length <= 6) {
      out.push({
        ...seg,
        highlightWord: seg.highlightWord || pickHighlightWord(words),
      });
      continue;
    }

    const totalChars = groups.reduce((acc, g) => acc + g.join(' ').length, 0) || 1;
    let cursor = start;

    groups.forEach((group, gIdx) => {
      const chunkText = group.join(' ');
      const weight = chunkText.length / totalChars;
      const chunkEnd =
        gIdx === groups.length - 1
          ? Math.max(cursor + 0.15, seg.end)
          : Number(Math.min(seg.end, cursor + totalDur * weight).toFixed(2));
      out.push({
        id: `${seg.id}-c${gIdx}`,
        start: Number(cursor.toFixed(2)),
        end: Number(chunkEnd.toFixed(2)),
        text: chunkText,
        highlightWord: pickHighlightWord(group),
      });
      cursor = chunkEnd;
    });
  }

  return out;
}

/**
 * Cleans noisy consecutive echo/stutter lines (e.g. "Kerani..." -> "Kerani..." -> "Kerani Kerani Kerani")
 * and drops punctuation-only slivers while preserving legitimate spoken emphasis.
 */
export function cleanSequentialDuplicateSubtitles(
  segments: SubtitleSegment[]
): SubtitleSegment[] {
  const out: SubtitleSegment[] = [];
  const norm = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]+/gu, '')
      .replace(/\s+/g, ' ')
      .trim();

  for (const seg of segments) {
    // Collapse absurd >3x immediate word echoes within one caption line
    const words = seg.text.trim().split(/\s+/).filter(Boolean);
    const collapsedWords: string[] = [];
    for (const w of words) {
      const wn = norm(w);
      const prev1 = collapsedWords.length >= 1 ? norm(collapsedWords[collapsedWords.length - 1]) : '';
      const prev2 = collapsedWords.length >= 2 ? norm(collapsedWords[collapsedWords.length - 2]) : '';
      if (wn && wn === prev1 && wn === prev2) continue;
      collapsedWords.push(w);
    }
    const cleanText = collapsedWords.join(' ').trim();
    const key = norm(cleanText);
    if (!key) continue;

    const prev = out[out.length - 1];
    if (prev && norm(prev.text) === key && seg.start - prev.end < 0.45) {
      prev.end = Number(Math.max(prev.end, seg.end).toFixed(2));
      continue;
    }
    out.push({ ...seg, text: cleanText });
  }
  return out;
}

/**
 * Returns indices of non-bumper body slots (>= minDurationSec) that have no
 * subtitle overlapping them yet, preventing partial single-shot transcripts
 * from leaving the rest of the timeline blank.
 */
export function findMissingSubtitleSlotIndices(
  bodySlots: Array<{ seqStart: number; seqEnd: number }>,
  existingSubs: Array<{ start: number; end: number; text: string }>,
  minDurationSec = 1.8
): number[] {
  const validSubs = existingSubs.filter((s) => s.text.trim().length > 0 && s.end > s.start + 0.1);
  const missing: number[] = [];
  for (let i = 0; i < bodySlots.length; i++) {
    const slot = bodySlots[i];
    const dur = slot.seqEnd - slot.seqStart;
    if (dur < minDurationSec) continue;
    const covered = validSubs.some(
      (s) => s.end > slot.seqStart + 0.15 && s.start < slot.seqEnd - 0.15
    );
    if (!covered) missing.push(i);
  }
  return missing;
}

/**
 * Computes consistent subtitle vertical position (0..1) for both PreviewStage and Canvas export.
 * When displaying a landscape video inside a vertical frame via fit-blur, gently anchors
 * mid-lower subtitles cleanly beneath the sharp video frame so faces remain unobstructed.
 */
export function resolveSubtitleRenderY(
  userPositionY: number,
  opts: {
    fitMode?: 'fill' | 'fit-blur';
    isBumper?: boolean;
    stageWidth: number;
    stageHeight: number;
    sourceWidth?: number;
    sourceHeight?: number;
  }
): number {
  const clamped = Math.max(0.18, Math.min(0.84, userPositionY));
  if (opts.isBumper || opts.fitMode !== 'fit-blur') return clamped;
  const stageW = Math.max(1, opts.stageWidth);
  const stageH = Math.max(1, opts.stageHeight);
  if (stageH <= stageW * 1.05) return clamped;
  const srcW = opts.sourceWidth ?? 0;
  const srcH = opts.sourceHeight ?? 0;
  if (!srcW || !srcH || srcW <= srcH * 1.15) return clamped;
  // Rendered video height fraction inside the vertical container
  const videoHFrac = (stageW / stageH) / (srcW / srcH);
  const bottomEdgeFrac = 0.5 + videoHFrac / 2;
  const idealBelow = Math.min(0.79, bottomEdgeFrac + 0.065);
  // Only shift down if the user's Y falls inside the lower half of the video frame
  if (clamped >= 0.48 && clamped < idealBelow) {
    return Number(idealBelow.toFixed(3));
  }
  return clamped;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Removes any brief-banned words, @mentions, or #hashtags cleanly without leaving ugly double spaces.
 */
export function scrubBannedWords(
  text: string,
  bannedWords: string[]
): { clean: string; removed: string[] } {
  let clean = text;
  const removed: string[] = [];

  const normalized = Array.from(
    new Set(
      bannedWords
        .map((w) => w.trim())
        .filter((w) => w.length >= 2)
    )
  ).sort((a, b) => b.length - a.length);

  for (const term of normalized) {
    const isPrefixed = term.startsWith('@') || term.startsWith('#');
    const pattern = isPrefixed
      ? new RegExp(`${escapeRegExp(term)}(?=$|[\\s.,!?;:)"'])`, 'gi')
      : new RegExp(`(?<=^|[\\s.,!?;:("'#@])${escapeRegExp(term)}(?=$|[\\s.,!?;:)"'])`, 'gi');
    if (pattern.test(clean)) {
      removed.push(term);
      clean = clean.replace(pattern, '');
    }
  }

  clean = clean
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/\s+([.,!?;:])/g, '$1')
    .trim();

  return { clean, removed };
}

function normalizeTagLocal(tag: string): string {
  const c = tag.trim().replace(/^#+/, '').replace(/\s+/g, '');
  return c ? `#${c}` : '';
}

/**
 * Guarantees caption obeys active brief: zero banned words, includes required CTA & required hashtags.
 */
export function enforceBriefCaption(caption: string, brief: CampaignBrief): string {
  let { clean } = scrubBannedWords(caption || '', brief.bannedWords || []);

  const promo = (brief.requiredPromoMessage || '').trim();
  if (promo) {
    const promoLower = promo.toLowerCase();
    const promoTokens = promoLower.split(/\s+/).filter((t) => t.length > 3);
    const hasPromo =
      clean.toLowerCase().includes(promoLower) ||
      (promoTokens.length > 0 &&
        promoTokens.filter((t) => clean.toLowerCase().includes(t)).length >=
          Math.max(2, Math.ceil(promoTokens.length * 0.65)));
    if (!hasPromo) {
      clean = clean ? `${clean}\n\n${promo}` : promo;
    }
  }

  const cta = (brief.requiredCta || '').trim();
  if (cta) {
    const ctaLower = cta.toLowerCase();
    const tokens = ctaLower.split(/\s+/).filter((t) => t.length > 3);
    const hasCta =
      clean.toLowerCase().includes(ctaLower) ||
      (tokens.length > 0 &&
        tokens.filter((t) => clean.toLowerCase().includes(t)).length >=
          Math.max(2, Math.ceil(tokens.length * 0.7)));
    if (!hasCta) {
      clean = clean ? `${clean}\n\n${cta}` : cta;
    }
  }

  const reqTags = Array.from(
    new Set((brief.requiredHashtags || []).map(normalizeTagLocal).filter(Boolean))
  );
  const missingTags = reqTags.filter(
    (tag) => !clean.toLowerCase().includes(tag.toLowerCase())
  );
  if (missingTags.length > 0) {
    clean = clean ? `${clean}\n\n${missingTags.join(' ')}` : missingTags.join(' ');
  }

  return clean;
}

/**
 * Deduplicates stacked Promo + CTA card copy so identical movie titles / release dates
 * are never repeated across two stacked lines at the bottom of the video.
 */
export function dedupePromoAndCta(
  promoText?: string,
  ctaText?: string
): { promo: string; cta: string } {
  const promo = (promoText ?? '').trim();
  const cta = (ctaText ?? '').trim();
  if (!promo || !cta) return { promo, cta };

  const tokenize = (s: string) =>
    Array.from(
      new Set(
        s
          .toLowerCase()
          .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
          .split(/\s+/)
          .filter((t) => t.length >= 3 && !INDONESIAN_STOPWORDS.has(t))
      )
    );

  const ctaTokens = tokenize(cta);
  const promoTokens = tokenize(promo);
  if (ctaTokens.length === 0 || promoTokens.length === 0) return { promo, cta };

  const promoSet = new Set(promoTokens);
  const overlapWithPromo = ctaTokens.filter((t) => promoSet.has(t)).length;
  const ctaCoveredRatio = overlapWithPromo / ctaTokens.length;

  // If CTA repeats >=65% of its key words inside Promo, keep the cleaner, fuller Promo text alone
  // OR if Promo is basically the same short phrase as CTA, keep the punchier CTA alone.
  if (ctaCoveredRatio >= 0.65) {
    if (promo.length >= cta.length + 12) {
      return { promo, cta: '' };
    }
    return { promo: '', cta };
  }

  return { promo, cta };
}

/**
 * Safely reads a fetch Response as JSON, giving clear Indonesian error messages
 * when Vercel/proxy returns HTML or empty 413/504 responses instead of JSON.
 */
export async function readJsonSafe<T = Record<string, unknown>>(
  response: Response
): Promise<{ ok: boolean; status: number; data: T | null; error?: string }> {
  const text = await response.text();
  if (!text.trim()) {
    return {
      ok: false,
      status: response.status,
      data: null,
      error:
        response.status === 413
          ? 'Ukuran audio/storyboard terlalu besar untuk batas Vercel (maks 4.5 MB). Potong klip atau kurangi jumlah video.'
          : response.status === 504
            ? 'Waktu proses serverless habis (HTTP 504). Coba ulangi dengan durasi/jumlah klip lebih ringkas.'
            : response.status === 503
              ? 'Layanan AI belum aktif (HTTP 503). Pastikan GEMINI_API_KEY aktif di Vercel Production & Preview lalu Redeploy.'
              : `Respons server kosong (HTTP ${response.status}).`,
    };
  }
  try {
    const data = JSON.parse(text) as T & { error?: string };
    if (!response.ok) {
      return {
        ok: false,
        status: response.status,
        data,
        error: data?.error || `Permintaan gagal (HTTP ${response.status}).`,
      };
    }
    return { ok: true, status: response.status, data };
  } catch {
    return {
      ok: false,
      status: response.status,
      data: null,
      error:
        response.status === 413
          ? 'Data audio/storyboard terlalu besar (batas upload Vercel 4.5 MB). Potong durasi atau kurangi jumlah klip.'
          : response.status === 504
            ? 'Waktu proses server habis (HTTP 504). Coba ulangi proses dengan klip lebih singkat.'
            : response.status >= 500
              ? `Server AI mengembalikan error non-JSON (HTTP ${response.status}). Cek log Vercel Functions dan pastikan GEMINI_API_KEY sudah di-Redeploy.`
              : 'Respons server bukan format JSON valid. Pastikan endpoint /api sudah aktif.',
    };
  }
}

const INDONESIAN_FILLER_TOKENS = new Set([
  'eh',
  'ehh',
  'ee',
  'eee',
  'eeee',
  'em',
  'emm',
  'er',
  'erm',
  'uh',
  'uhh',
  'um',
  'umm',
  'hm',
  'hmm',
  'hmmm',
  'anu',
]);

/**
 * Removes common Indonesian & English spoken filler words ("eh", "eee", "anu", "umm", "hmm")
 * like Descript so captions read punchy and crisp. Drops lines that become empty.
 */
export function removeFillerWordsFromSubtitles(
  segments: SubtitleSegment[]
): { subtitles: SubtitleSegment[]; removedCount: number } {
  let removedCount = 0;
  const out: SubtitleSegment[] = [];

  for (const seg of segments) {
    const tokens = seg.text.trim().split(/\s+/).filter(Boolean);
    const kept: string[] = [];
    for (const tok of tokens) {
      const bare = tok.toLowerCase().replace(/[^a-z0-9]/g, '');
      if (bare && INDONESIAN_FILLER_TOKENS.has(bare)) {
        removedCount += 1;
        continue;
      }
      kept.push(tok);
    }
    if (kept.length === 0) continue;
    const cleanText = kept
      .join(' ')
      .replace(/^[,.\-–—\s]+|[,.\-–—\s]+$/g, (m) => (m.includes('.') || m.includes(',') ? '' : m))
      .replace(/\s+/g, ' ')
      .trim();
    if (!cleanText) continue;
    out.push({
      ...seg,
      text: cleanText,
      highlightWord:
        seg.highlightWord && !INDONESIAN_FILLER_TOKENS.has(seg.highlightWord.toLowerCase())
          ? seg.highlightWord
          : pickHighlightWord(kept),
    });
  }

  return { subtitles: out, removedCount };
}

/**
 * Shifts all subtitle timestamps by `deltaSec` (e.g. -0.2 or +0.2) to fix audio/caption sync
 * instantaneously without re-running AI transcription.
 */
export function shiftSubtitles(
  segments: SubtitleSegment[],
  deltaSec: number,
  maxDurationSec?: number
): SubtitleSegment[] {
  const cap =
    typeof maxDurationSec === 'number' && Number.isFinite(maxDurationSec) && maxDurationSec > 0
      ? maxDurationSec
      : Infinity;

  return segments
    .map((seg) => {
      const len = Math.max(0.2, seg.end - seg.start);
      const nextStart = Math.max(0, seg.start + deltaSec);
      const nextEnd = Math.min(cap, Math.max(nextStart + 0.18, nextStart + len));
      if (nextStart >= cap - 0.1) return null;
      return {
        ...seg,
        start: Number(nextStart.toFixed(2)),
        end: Number(nextEnd.toFixed(2)),
      };
    })
    .filter((s): s is SubtitleSegment => Boolean(s));
}

/**
 * Automatically populates missing `highlightWord` values with the strongest
 * noun/number/power word in each subtitle line.
 */
export function autoAssignHighlightWords(segments: SubtitleSegment[]): SubtitleSegment[] {
  return segments.map((seg) => {
    const words = seg.text.trim().split(/\s+/).filter(Boolean);
    const chosen = pickHighlightWord(words);
    return {
      ...seg,
      highlightWord: chosen ?? seg.highlightWord,
    };
  });
}

const EMOJI_KEYWORD_RULES: Array<[RegExp, string]> = [
  [/\b(uang|duit|gaji|kaya|rupiah|juta|miliar|cuan|untung|profit|harga|diskon|murah|promo|gratis)\b/i, '💰'],
  [/\b(kaget|shock|gila|parah|anjir|astaga|waduh|terkejut|sumpah|beneran)\b/i, '😱'],
  [/\b(lucu|ngakak|ketawa|kocak|lawak|komedi|receh|gokil)\b/i, '😂'],
  [/\b(api|panas|viral|trending|meledak|pecah|mantap|keren|juara|gacor)\b/i, '🔥'],
  [/\b(rahasia|fakta|ternyata|bukti|terbongkar|spoil|bongkar|twist|Plot)\b/i, '🤫'],
  [/\b(hati|cinta|sayang|baper|sedih|nangis|haru|keluarga|ibu|ayah)\b/i, '❤️'],
  [/\b(awas|bahaya|jangan|stop|salah|gagal|hancur|rugi|warning)\b/i, '⚠️'],
  [/\b(bioskop|film|nonton|trailer|layar|akting|tayang)\b/i, '🎬'],
  [/\b(tips|cara|trik|langkah|ide|belajar|strategi|sukses)\b/i, '💡'],
  [/\b(cepat|detik|sekarang|langsung|waktu|hari|besok|akhirnya)\b/i, '⚡'],
  [/\b(game|gaming|clutch|win|menang|kill|pro|rank)\b/i, '🎮'],
  [/\b(horor|hantu|seram|takut|misteri|gelap|merinding)\b/i, '👻'],
];

/**
 * Lightweight Indonesian keyword -> emoji accent helper (Opus Clip / CapCut style).
 */
export function pickViralEmojiForText(text: string): string | null {
  if (!text || text.trim().length < 2) return null;
  for (const [regex, emoji] of EMOJI_KEYWORD_RULES) {
    if (regex.test(text)) return emoji;
  }
  return null;
}
