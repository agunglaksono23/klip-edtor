import type { AssetCategory, CampaignBrief, MediaAsset } from '../../types/clip';
import {
  analyzeMaterialReadiness,
  ASSET_CATEGORY_LABELS,
  parseRawBriefText,
} from '../../utils/briefEngine';
import { getIdealViralTargetDuration } from '../../utils/cueSheetEngine';
import { computeBriefSignatureFull, computeFastHash } from '../production/productionState';
import { withRetryBackoff } from '../production/productionRecovery';
import type {
  BriefConflict,
  BriefRule,
  BriefRuleCategory,
  BriefRuleValidationMethod,
  ConstraintTaxonomy,
  ContentGenre,
  ProcessingProvenance,
  ProductionBriefSpec,
  ProductionConstraints,
} from '../types';

export interface BriefChunk {
  index: number;
  startChar: number;
  endChar: number;
  section?: string;
  text: string;
}

const DEFAULT_CHUNK_SIZE = 7000;
const CHUNK_OVERLAP = 350;

/**
 * Splits arbitrarily long master briefs into overlapping semantic chunks so
 * zero mandatory rules are ever silently truncated.
 */
export function chunkLongBrief(rawBrief: string, maxChars = DEFAULT_CHUNK_SIZE): BriefChunk[] {
  const clean = rawBrief.replace(/\r\n/g, '\n');
  if (clean.length <= maxChars) {
    return [{ index: 0, startChar: 0, endChar: clean.length, text: clean }];
  }
  const chunks: BriefChunk[] = [];
  let cursor = 0;
  let index = 0;

  while (cursor < clean.length) {
    let end = Math.min(clean.length, cursor + maxChars);
    if (end < clean.length) {
      // Snap back to a clean paragraph/line boundary when possible
      const paraBreak = clean.lastIndexOf('\n\n', end);
      const lineBreak = clean.lastIndexOf('\n', end);
      if (paraBreak > cursor + maxChars * 0.55) end = paraBreak;
      else if (lineBreak > cursor + maxChars * 0.65) end = lineBreak;
    }
    const slice = clean.slice(cursor, end);
    const headingMatch = slice.match(/^\s*(?:#{1,4}\s+|[A-Z0-9 ._-]{3,40}:)(.+)?$/m);
    chunks.push({
      index,
      startChar: cursor,
      endChar: end,
      section: headingMatch ? headingMatch[0].trim().slice(0, 60) : undefined,
      text: slice,
    });
    if (end >= clean.length) break;
    cursor = Math.max(cursor + 1, end - CHUNK_OVERLAP);
    index++;
  }
  return chunks;
}

function classifyRuleFromLine(line: string): {
  category: BriefRuleCategory;
  mandatory: boolean;
  priority: BriefRule['priority'];
  validationMethod: BriefRuleValidationMethod;
} {
  const lower = line.toLowerCase();
  const isNegative = /\b(dilarang|jangan|tidak boleh|hindari|prohibited|forbidden|no |banned|haram)\b/i.test(lower);
  const isMandatory = /\b(wajib|harus|must|required|mandatory|minimal|maksimal|max|min|dilarang|tidak boleh|jangan)\b/i.test(lower);

  if (/\b(bumper|ending|outro|logo akhir|end card)\b/i.test(lower)) {
    return { category: 'ending_sequence', mandatory: isMandatory || lower.includes('wajib'), priority: 'critical', validationMethod: 'bumper_ending_check' };
  }
  if (isNegative && /\b(kata|word|sebut|mention|hashtag|kompetitor|brand lain)\b/i.test(lower)) {
    return { category: 'banned_word', mandatory: true, priority: 'critical', validationMethod: 'banned_word_absent_check' };
  }
  if (isNegative) {
    return { category: 'prohibition', mandatory: true, priority: 'critical', validationMethod: 'manual_review' };
  }
  if (/#\w+|hashtag/i.test(lower)) {
    return { category: 'hashtag', mandatory: isMandatory, priority: isMandatory ? 'critical' : 'medium', validationMethod: 'hashtag_presence_check' };
  }
  if (/\b(durasi|detik|dtk|menit|second|sec)\b/i.test(lower)) {
    return { category: 'duration', mandatory: true, priority: 'critical', validationMethod: 'duration_check' };
  }
  if (/\b(9:16|16:9|4:5|1:1|rasio|aspect ratio|vertikal|vertical|landscape)\b/i.test(lower)) {
    return { category: 'aspect_ratio', mandatory: true, priority: 'critical', validationMethod: 'aspect_ratio_check' };
  }
  if (/\b(cta|call to action|saksikan|beli|checkout|klik|daftar|kunjungi|hubungi|subscribe|follow|link di bio|tonton lengkap)\b/i.test(lower)) {
    return { category: 'cta', mandatory: isMandatory, priority: isMandatory ? 'high' : 'medium', validationMethod: 'caption_contains_check' };
  }
  if (/\b(hook|headline|3 detik pertama|pembuka)\b/i.test(lower)) {
    return { category: 'hook', mandatory: isMandatory, priority: isMandatory ? 'high' : 'medium', validationMethod: 'hook_keyword_check' };
  }
  if (/\b(promo|diskon|tayang|tanggal|harga|voucher|event|webinar|jadwal|seminar|rilis|launching|penawaran)\b/i.test(lower)) {
    return { category: 'promo', mandatory: isMandatory, priority: 'high', validationMethod: 'caption_contains_check' };
  }
  if (/\b(tiktok|reels|instagram|youtube|shorts|platform)\b/i.test(lower)) {
    return { category: 'platform', mandatory: isMandatory, priority: 'medium', validationMethod: 'manual_review' };
  }
  if (/\b(reaksi|reaction|trailer|footage|klip|bahan|material|bloopers|music|bgm)\b/i.test(lower)) {
    return { category: 'asset_requirement', mandatory: isMandatory, priority: isMandatory ? 'high' : 'medium', validationMethod: 'asset_presence_check' };
  }
  if (/\b(subtitle|font|warna|pacing|transisi|kualitas|resolusi|audio|zoom|crop)\b/i.test(lower)) {
    return { category: 'editing_standard', mandatory: isMandatory, priority: isMandatory ? 'high' : 'medium', validationMethod: 'visual_inspection' };
  }
  if (/\b(cast|tokoh|pemeran|aktor|karakter|host|brand)\b/i.test(lower)) {
    return { category: 'cast', mandatory: false, priority: 'medium', validationMethod: 'manual_review' };
  }
  return { category: 'other', mandatory: isMandatory, priority: isMandatory ? 'high' : 'low', validationMethod: 'manual_review' };
}

/**
 * Extracts granular, provenance-tracked rules from raw brief chunks so nothing
 * in a long master brief is ever silently dropped.
 */
export function extractRulesWithProvenance(chunks: BriefChunk[]): BriefRule[] {
  const rules: BriefRule[] = [];
  const seenNormalized = new Set<string>();
  let seq = 0;

  for (const chunk of chunks) {
    const lines = chunk.text.split('\n');
    let localOffset = 0;
    let activeSection = chunk.section;

    for (const rawLine of lines) {
      const trimmed = rawLine.trim();
      const startChar = chunk.startChar + localOffset;
      const endChar = startChar + rawLine.length;
      localOffset += rawLine.length + 1;

      if (!trimmed) continue;
      if (/^#{1,4}\s+/.test(trimmed) || (/^[A-Z0-9 &/()_-]{4,45}:$/.test(trimmed))) {
        activeSection = trimmed.replace(/^#+\s*/, '').replace(/:$/, '').trim();
        continue;
      }

      const cleaned = trimmed.replace(/^[-*•\d.)]+\s+/, '').trim();
      if (cleaned.length < 8) continue;

      const meta = classifyRuleFromLine(cleaned);
      // Keep mandatory/critical rules plus clear campaign directives (avoid noisy boilerplate paragraphs > 320 chars)
      if (!meta.mandatory && meta.category === 'other' && cleaned.length > 260) continue;
      if (!meta.mandatory && meta.category === 'other' && !/^[-*•\d]/.test(trimmed)) continue;

      const normKey = cleaned.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
      if (seenNormalized.has(normKey)) continue;
      seenNormalized.add(normKey);

      seq++;
      rules.push({
        ruleId: `rule-${seq}-${computeFastHash(normKey).slice(0, 4)}`,
        category: meta.category,
        originalText: trimmed.slice(0, 320),
        normalizedInstruction: cleaned.slice(0, 280),
        priority: meta.priority,
        mandatory: meta.mandatory,
        confidence: meta.category === 'other' ? 0.62 : meta.mandatory ? 0.9 : 0.78,
        sourceLocation: {
          chunkIndex: chunk.index,
          startChar,
          endChar,
          section: activeSection,
        },
        validationMethod: meta.validationMethod,
      });
    }
  }
  return rules;
}

/**
 * Adds canonical rules synthesized from structured brief fields (preserving
 * provenance even when a brief was loaded from a preset template).
 */
function ensureStructuredRules(brief: CampaignBrief, existing: BriefRule[]): BriefRule[] {
  const out = [...existing];
  const pushIfMissing = (
    predicate: (r: BriefRule) => boolean,
    rule: Omit<BriefRule, 'ruleId' | 'sourceLocation'>
  ) => {
    if (out.some(predicate)) return;
    out.push({
      ...rule,
      ruleId: `rule-struct-${out.length + 1}`,
      sourceLocation: { chunkIndex: 0, startChar: 0, endChar: Math.min(200, brief.rawBrief.length), section: 'Structured Brief' },
    });
  };

  pushIfMissing((r) => r.category === 'duration', {
    category: 'duration',
    originalText: `Durasi ${brief.minDuration}–${brief.maxDuration} detik`,
    normalizedInstruction: `Durasi akhir wajib antara ${brief.minDuration} dan ${brief.maxDuration} detik.`,
    priority: 'critical',
    mandatory: true,
    confidence: 1,
    validationMethod: 'duration_check',
  });

  pushIfMissing((r) => r.category === 'aspect_ratio', {
    category: 'aspect_ratio',
    originalText: `Rasio aspek ${brief.aspectRatio}`,
    normalizedInstruction: `Rasio video wajib ${brief.aspectRatio}.`,
    priority: 'critical',
    mandatory: true,
    confidence: 1,
    validationMethod: 'aspect_ratio_check',
  });

  if (brief.requireBumperEnding) {
    pushIfMissing((r) => r.category === 'ending_sequence', {
      category: 'ending_sequence',
      originalText: brief.endingOrder || `Ending bumper wajib: ${brief.bumperLabel}`,
      normalizedInstruction: brief.endingOrder || `Tutup video dengan bumper wajib (${brief.bumperLabel}) utuh tanpa dipotong.`,
      priority: 'critical',
      mandatory: true,
      confidence: 1,
      validationMethod: 'bumper_ending_check',
    });
  }

  if (brief.requiredHashtags.length > 0) {
    pushIfMissing((r) => r.category === 'hashtag', {
      category: 'hashtag',
      originalText: brief.requiredHashtags.join(' '),
      normalizedInstruction: `Wajib menyertakan hashtag: ${brief.requiredHashtags.join(' ')}`,
      priority: 'critical',
      mandatory: true,
      confidence: 1,
      validationMethod: 'hashtag_presence_check',
    });
  }

  if (brief.requiredCta.trim()) {
    pushIfMissing((r) => r.category === 'cta', {
      category: 'cta',
      originalText: brief.requiredCta,
      normalizedInstruction: `Wajib menampilkan CTA: "${brief.requiredCta}"`,
      priority: 'high',
      mandatory: true,
      confidence: 1,
      validationMethod: 'caption_contains_check',
    });
  }

  if (brief.requiredPromoMessage?.trim()) {
    pushIfMissing((r) => r.category === 'promo', {
      category: 'promo',
      originalText: brief.requiredPromoMessage!,
      normalizedInstruction: `Wajib menyampaikan pesan promo: "${brief.requiredPromoMessage}"`,
      priority: 'high',
      mandatory: true,
      confidence: 1,
      validationMethod: 'caption_contains_check',
    });
  }

  if (brief.requiredHookKeywords?.length) {
    pushIfMissing((r) => r.category === 'hook' && r.mandatory, {
      category: 'hook',
      originalText: brief.requiredHookKeywords!.join(' / '),
      normalizedInstruction: `Hook awal wajib mengandung salah satu kata kunci: ${brief.requiredHookKeywords!.join(', ')}`,
      priority: 'high',
      mandatory: true,
      confidence: 1,
      validationMethod: 'hook_keyword_check',
    });
  }

  if (brief.bannedWords.length > 0) {
    pushIfMissing((r) => r.category === 'banned_word', {
      category: 'banned_word',
      originalText: brief.bannedWords.join(', '),
      normalizedInstruction: `Dilarang menyebut kata/akun/hashtag: ${brief.bannedWords.join(', ')}`,
      priority: 'critical',
      mandatory: true,
      confidence: 1,
      validationMethod: 'banned_word_absent_check',
    });
  }

  for (const pRule of brief.prohibitedRules ?? []) {
    pushIfMissing((r) => r.category === 'prohibition' && r.normalizedInstruction.toLowerCase() === pRule.toLowerCase(), {
      category: 'prohibition',
      originalText: pRule,
      normalizedInstruction: pRule,
      priority: 'critical',
      mandatory: true,
      confidence: 0.95,
      validationMethod: 'manual_review',
    });
  }

  return out;
}

/**
 * Detects contradictory instructions inside the structured brief and rules
 * (e.g., minDuration > maxDuration, banned word present inside required CTA/hashtags).
 */
export function resolveBriefConflicts(
  brief: CampaignBrief,
  rules: BriefRule[]
): { normalizedBrief: CampaignBrief; conflicts: BriefConflict[] } {
  const conflicts: BriefConflict[] = [];
  let next: CampaignBrief = { ...brief };

  // 1. Duration inversion
  if (next.minDuration > next.maxDuration) {
    conflicts.push({
      conflictId: `cf-duration-${conflicts.length + 1}`,
      category: 'duration',
      description: `Durasi minimum (${next.minDuration}s) lebih besar dari maksimum (${next.maxDuration}s).`,
      ruleIds: rules.filter((r) => r.category === 'duration').map((r) => r.ruleId),
      resolution: `Nilai ditukar otomatis menjadi ${next.maxDuration}–${next.minDuration} detik.`,
      resolvedAutomatically: true,
    });
    const minD = Math.min(next.minDuration, next.maxDuration);
    const maxD = Math.max(next.minDuration, next.maxDuration);
    next = { ...next, minDuration: minD, maxDuration: maxD };
  }

  // 2. Banned word appearing inside required hashtags
  const bannedLower = next.bannedWords.map((w) => w.trim().toLowerCase()).filter((w) => w.length >= 2);
  for (const tag of next.requiredHashtags) {
    const stripped = tag.toLowerCase().replace(/^#/, '');
    const hit = bannedLower.find((b) => stripped === b.replace(/^#/, ''));
    if (hit) {
      conflicts.push({
        conflictId: `cf-tag-${conflicts.length + 1}`,
        category: 'banned_word',
        description: `Hashtag wajib "${tag}" berbenturan dengan kata terlarang "${hit}".`,
        ruleIds: rules.filter((r) => r.category === 'hashtag' || r.category === 'banned_word').map((r) => r.ruleId),
        resolution: 'Perlu verifikasi manual; aturan kata terlarang diprioritaskan pada teks bebas.',
        resolvedAutomatically: false,
      });
    }
  }

  // 3. Banned word appearing inside required CTA
  if (next.requiredCta.trim()) {
    const ctaLower = next.requiredCta.toLowerCase();
    for (const b of bannedLower) {
      if (new RegExp(`\\b${b.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(ctaLower)) {
        conflicts.push({
          conflictId: `cf-cta-${conflicts.length + 1}`,
          category: 'cta',
          description: `CTA wajib "${next.requiredCta}" mengandung kata terlarang "${b}".`,
          ruleIds: rules.filter((r) => r.category === 'cta' || r.category === 'banned_word').map((r) => r.ruleId),
          resolution: 'Tinjau ulang aturan campaign — konflik tidak dapat dihapus tanpa mengubah CTA resmi.',
          resolvedAutomatically: false,
        });
      }
    }
  }

  // 4. Multiple aspect ratios mentioned in raw brief
  const ratioMentions = new Set((next.rawBrief.match(/\b(9:16|16:9|4:5|1:1)\b/g) ?? []));
  if (ratioMentions.size > 1) {
    conflicts.push({
      conflictId: `cf-ratio-${conflicts.length + 1}`,
      category: 'aspect_ratio',
      description: `Brief menyebut lebih dari satu rasio (${Array.from(ratioMentions).join(', ')}).`,
      ruleIds: rules.filter((r) => r.category === 'aspect_ratio').map((r) => r.ruleId),
      resolution: `Menggunakan rasio aktif "${next.aspectRatio}" dari konfigurasi utama.`,
      resolvedAutomatically: true,
    });
  }

  // 5. Bumper required with very short maxDuration
  if (next.requireBumperEnding && next.maxDuration < 10) {
    conflicts.push({
      conflictId: `cf-bumper-${conflicts.length + 1}`,
      category: 'ending_sequence',
      description: `Bumper ending wajib tetapi durasi maksimum hanya ${next.maxDuration}s.`,
      ruleIds: rules.filter((r) => r.category === 'ending_sequence' || r.category === 'duration').map((r) => r.ruleId),
      resolution: 'Bumper dijaga utuh; sisa durasi body sangat singkat.',
      resolvedAutomatically: false,
    });
  }

  return { normalizedBrief: next, conflicts };
}

export function createProductionConstraints(brief: CampaignBrief): ProductionConstraints {
  const requiredAssetCategories = Array.from(
    new Set(
      [
        ...(brief.materialSlots ?? []).filter((s) => s.required).map((s) => s.category),
        ...(brief.requireBumperEnding ? (['bumper'] as AssetCategory[]) : []),
        ...(brief.requireReactionFootage ? (['reaksi'] as AssetCategory[]) : []),
      ]
    )
  );
  return {
    aspectRatio: brief.aspectRatio,
    minDurationSec: brief.minDuration,
    maxDurationSec: brief.maxDuration,
    idealDurationSec: getIdealViralTargetDuration(brief),
    maxHookPercent: brief.maxHookPercent,
    requiredAssetCategories,
    requireBumperEnding: brief.requireBumperEnding,
    requireReactionFootage: brief.requireReactionFootage,
    requireMixingAsset: brief.requireMixingAsset,
    requiredHashtags: [...brief.requiredHashtags],
    requiredHookKeywords: [...(brief.requiredHookKeywords ?? [])],
    requiredCta: brief.requiredCta,
    requiredPromoMessage: brief.requiredPromoMessage ?? '',
    bannedWords: [...brief.bannedWords],
    prohibitedRules: [...(brief.prohibitedRules ?? [])],
    editingStandards: [...(brief.editingStandards ?? [])],
    endingOrder: brief.endingOrder ?? '',
    castNames: brief.castList.map((c) => c.name).filter(Boolean),
  };
}

/**
 * Infers the primary content genre dynamically from brief mode, title, objective,
 * and raw brief text so no single campaign style dominates editing decisions.
 */
export function detectContentGenre(brief: CampaignBrief): ContentGenre {
  // Explicit user-selected mode takes priority when not universal/custom
  if (brief.mode === 'podcast') return 'podcast';
  if (brief.mode === 'film') return 'film';
  if (brief.mode === 'gaming') return 'gaming';
  if (brief.mode === 'reaksi') return 'reaction';
  if (brief.mode === 'affiliate') return 'promo';

  const text = `${brief.title} ${brief.objective} ${brief.rawBrief}`.toLowerCase();
  const titleText = `${brief.title} ${brief.objective}`.toLowerCase();
  const matchScore = (re: RegExp) => {
    let score = 0;
    const tHits = text.match(new RegExp(re.source, 'gi'))?.length ?? 0;
    const hHits = titleText.match(new RegExp(re.source, 'gi'))?.length ?? 0;
    score += tHits + hHits * 2;
    return score;
  };
  const candidates: Array<{ genre: ContentGenre; score: number }> = [
    { genre: 'podcast', score: matchScore(/\b(podcast|ngobrol bareng|episode podcast|host dan tamu)\b/) },
    { genre: 'webinar', score: matchScore(/\b(webinar|seminar|kuliah umum|workshop|keynote|presentasi slide)\b/) },
    { genre: 'interview', score: matchScore(/\b(wawancara|interview|q\s*&\s*a|tanya jawab|narasumber|talkshow)\b/) },
    { genre: 'news', score: matchScore(/\b(berita terkini|breaking news|liputan berita|analisis berita|jurnalistik|isu terkini)\b/) },
    { genre: 'event', score: matchScore(/\b(dokumentasi event|recap acara|aftermovie|konser|festival musik|gathering|launching produk)\b/) },
    { genre: 'vlog', score: matchScore(/\b(vlog|daily vlog|a day in my life|travel vlog|behind the scenes)\b/) },
    { genre: 'storytelling', score: matchScore(/\b(storytelling|kisah nyata|cerita inspiratif|pengalaman pribadi|refleksi hidup)\b/) },
    { genre: 'promo', score: matchScore(/\b(promo|diskon|keranjang kuning|tiktok shop|shopee video|affiliate|review produk|checkout)\b/) },
    { genre: 'education', score: matchScore(/\b(tutorial|edukasi|panduan lengkap|step by step|how to|pembelajaran)\b/) },
    { genre: 'film', score: matchScore(/\b(bioskop|trailer film|teaser film|official bumper|pemeran film|sinetron|tayang di bioskop)\b/) },
    { genre: 'gaming', score: matchScore(/\b(gameplay|gaming|esport|turnamen game|clutch|mabar|live stream game)\b/) },
    { genre: 'reaction', score: matchScore(/\b(reaksi penonton|reaction video|react to|testimoni penonton|komedi sketsa)\b/) },
  ];
  candidates.sort((a, b) => b.score - a.score);
  return candidates[0] && candidates[0].score > 0 ? candidates[0].genre : 'universal';
}

/**
 * Separates all constraints into 5 explicit layers so technical limits,
 * platform norms, AI tips, and user preferences never impersonate mandatory rules.
 */
export function buildConstraintTaxonomy(
  brief: CampaignBrief,
  constraints: ProductionConstraints,
  rules: BriefRule[],
  detectedGenre: ContentGenre
): ConstraintTaxonomy {
  const mandatoryRules: string[] = [];
  if (constraints.requireBumperEnding) {
    mandatoryRules.push(`Bumper ending wajib: ${brief.bumperLabel || 'Penutup resmi utuh'}`);
  }
  if (constraints.requiredHashtags.length > 0) {
    mandatoryRules.push(`Hashtag wajib: ${constraints.requiredHashtags.join(' ')}`);
  }
  if (constraints.requiredCta.trim()) {
    mandatoryRules.push(`CTA wajib: ${constraints.requiredCta}`);
  }
  if (constraints.requiredPromoMessage.trim()) {
    mandatoryRules.push(`Pesan wajib: ${constraints.requiredPromoMessage}`);
  }
  if (constraints.requiredHookKeywords.length > 0) {
    mandatoryRules.push(`Kata kunci wajib di hook: ${constraints.requiredHookKeywords.join(' / ')}`);
  }
  if (constraints.bannedWords.length > 0) {
    mandatoryRules.push(`Kata/tag dilarang: ${constraints.bannedWords.join(', ')}`);
  }
  for (const p of constraints.prohibitedRules) {
    mandatoryRules.push(`Larangan: ${p}`);
  }
  for (const r of rules) {
    if (r.mandatory && r.category !== 'duration' && r.category !== 'aspect_ratio' && mandatoryRules.length < 18) {
      if (!mandatoryRules.some((x) => x.includes(r.normalizedInstruction.slice(0, 28)))) {
        mandatoryRules.push(r.normalizedInstruction);
      }
    }
  }

  const userPreferences: string[] = [
    `Mode/genre pilihan: ${detectedGenre}`,
    ...constraints.editingStandards,
  ];
  if (brief.optionalScreenLabel?.trim()) {
    userPreferences.push(`Label layar opsional: ${brief.optionalScreenLabel}`);
  }
  if (brief.maxHookPercent > 0) {
    userPreferences.push(`Preferensi batas hook eksternal: ≤${brief.maxHookPercent}%`);
  }

  const aiRecommendations: string[] = [
    `Target durasi ideal adaptif: ~${constraints.idealDurationSec} detik`,
    detectedGenre === 'podcast' || detectedGenre === 'interview' || detectedGenre === 'webinar' || detectedGenre === 'education'
      ? 'Gunakan transisi halus & SFX minimal agar ucapan pembicara tetap jelas.'
      : detectedGenre === 'event'
        ? 'Susun alur pembuka suasana → momen puncak → ringkasan penutup.'
        : 'Pilih pembuka dengan kalimat/momen utuh tanpa memotong tengah kata.',
  ];

  const technicalConstraints: string[] = [
    'Render memakai WebCodecs bila didukung browser; fallback otomatis ke MediaRecorder.',
    'File storyboard dianalisa per batch agar stabil dalam batas memori serverless.',
  ];

  const platformRules: string[] = [
    `Rasio target: ${constraints.aspectRatio}`,
    `Rentang durasi: ${constraints.minDurationSec}–${constraints.maxDurationSec} detik`,
    constraints.aspectRatio === '9:16'
      ? 'Jaga subtitle & hook berada di area aman vertikal (safe zone TikTok/Reels/Shorts).'
      : `Sesuaikan tata letak subtitle untuk rasio ${constraints.aspectRatio}.`,
  ];

  return {
    mandatoryRules,
    userPreferences,
    aiRecommendations,
    technicalConstraints,
    platformRules,
  };
}

export function getMissingRequiredMaterials(
  brief: CampaignBrief,
  assets: MediaAsset[]
): ProductionBriefSpec['missingRequiredMaterials'] {
  const readiness = analyzeMaterialReadiness(brief, assets);
  return readiness.missingRequired.map((slot) => ({
    category: slot.category,
    label: slot.label || ASSET_CATEGORY_LABELS[slot.category],
    reason: slot.note || `Bahan kategori "${ASSET_CATEGORY_LABELS[slot.category]}" wajib diupload sesuai brief.`,
  }));
}

export function validateMasterBrief(spec: ProductionBriefSpec): {
  valid: boolean;
  warnings: string[];
  mandatoryCount: number;
  unverifiedCount: number;
} {
  const warnings: string[] = [];
  const mandatoryRules = spec.rules.filter((r) => r.mandatory);
  if (mandatoryRules.length === 0) {
    warnings.push('Tidak ada aturan wajib spesifik yang terdeteksi — pastikan brief sudah lengkap.');
  }
  if (spec.conflicts.some((c) => !c.resolvedAutomatically)) {
    warnings.push(`${spec.conflicts.filter((c) => !c.resolvedAutomatically).length} konflik aturan brief memerlukan perhatian.`);
  }
  if (spec.missingRequiredMaterials.length > 0) {
    warnings.push(
      `Bahan wajib belum lengkap: ${spec.missingRequiredMaterials.map((m) => m.label).join(', ')}.`
    );
  }
  const unverifiedCount = spec.rules.filter((r) => r.confidence < 0.7).length;
  return {
    valid: spec.conflicts.every((c) => c.resolvedAutomatically) && spec.missingRequiredMaterials.length === 0,
    warnings,
    mandatoryCount: mandatoryRules.length,
    unverifiedCount,
  };
}

function mergeParsedBriefPatches(
  base: CampaignBrief,
  patches: Array<Partial<CampaignBrief>>
): CampaignBrief {
  let out: CampaignBrief = { ...base };
  for (const p of patches) {
    if (!p || Object.keys(p).length === 0) continue;
    out = {
      ...out,
      ...p,
      mode: base.mode !== 'universal' ? base.mode : (p.mode ?? out.mode),
      // Union array rules across chunks so later chunks NEVER erase earlier mandatory rules!
      requiredHashtags: Array.from(
        new Set([...(out.requiredHashtags ?? []), ...(p.requiredHashtags ?? [])].filter(Boolean))
      ),
      bannedWords: Array.from(
        new Set([...(out.bannedWords ?? []), ...(p.bannedWords ?? [])].filter(Boolean))
      ),
      requiredHookKeywords: Array.from(
        new Set([...(out.requiredHookKeywords ?? []), ...(p.requiredHookKeywords ?? [])].filter(Boolean))
      ),
      prohibitedRules: Array.from(
        new Set([...(out.prohibitedRules ?? []), ...(p.prohibitedRules ?? [])].filter(Boolean))
      ),
      editingStandards: Array.from(
        new Set([...(out.editingStandards ?? []), ...(p.editingStandards ?? [])].filter(Boolean))
      ),
      recommendedHooks: Array.from(
        new Set([...(out.recommendedHooks ?? []), ...(p.recommendedHooks ?? [])].filter(Boolean))
      ).slice(0, 8),
      castList: Array.from(
        new Map(
          [...(out.castList ?? []), ...(p.castList ?? [])]
            .filter((c) => c && c.name)
            .map((c) => [c.name.toLowerCase(), c])
        ).values()
      ),
      editorialConcepts: Array.from(
        new Map(
          [...(out.editorialConcepts ?? []), ...(p.editorialConcepts ?? [])]
            .filter((c) => c && (c.title || c.headline))
            .map((c) => [`${c.title}:${c.headline}`.toLowerCase(), c])
        ).values()
      ).slice(0, 6),
      materialSlots:
        (p.materialSlots?.length ?? 0) > 0
          ? Array.from(
              new Map(
                [...(out.materialSlots ?? []), ...(p.materialSlots ?? [])].map((s) => [
                  `${s.category}:${s.label}`.toLowerCase(),
                  s,
                ])
              ).values()
            )
          : out.materialSlots,
      requireReactionFootage: Boolean(out.requireReactionFootage || p.requireReactionFootage),
      requireBumperEnding: Boolean(out.requireBumperEnding || p.requireBumperEnding),
      requireMixingAsset: Boolean(out.requireMixingAsset || p.requireMixingAsset),
    };
  }
  return out;
}

export interface ParseMasterBriefOptions {
  aiParser?: (chunkText: string, signal?: AbortSignal) => Promise<Partial<CampaignBrief>>;
  aiEnabled?: boolean;
  assets?: MediaAsset[];
  signal?: AbortSignal;
  onProgress?: (done: number, total: number, provenance: ProcessingProvenance) => void;
}

/**
 * Engine 01 entry point: parses arbitrarily long briefs via hierarchical chunking,
 * preserves every mandatory rule with provenance, resolves conflicts, and
 * validates missing required materials against uploaded assets.
 */
export async function parseMasterBrief(
  brief: CampaignBrief,
  opts: ParseMasterBriefOptions = {}
): Promise<ProductionBriefSpec> {
  const rawText = brief.rawBrief ?? '';
  const chunks = chunkLongBrief(rawText);
  const rawSig = computeBriefSignatureFull(brief);
  const coverageWarnings: string[] = [];

  let parsedWith: ProcessingProvenance = 'deterministic';
  const patches: Array<Partial<CampaignBrief>> = [];

  if (rawText.trim().length >= 15) {
    let anyAiSucceeded = false;
    let anyAiFailed = false;

    for (let i = 0; i < chunks.length; i++) {
      const chunk = chunks[i];
      if (opts.aiEnabled && opts.aiParser) {
        try {
          const { value } = await withRetryBackoff(
            () => opts.aiParser!(chunk.text, opts.signal),
            { maxRetries: 1, baseDelayMs: 600, signal: opts.signal, stage: 'parsing_brief' }
          );
          if (value && Object.keys(value).length > 0) {
            patches.push(value);
            anyAiSucceeded = true;
            opts.onProgress?.(i + 1, chunks.length, 'ai');
            continue;
          }
        } catch (err) {
          if (err instanceof Error && err.name === 'AbortError') throw err;
          anyAiFailed = true;
          coverageWarnings.push(
            `Segmen brief #${i + 1} gagal diurai AI (${err instanceof Error ? err.message : 'error'}) — menggunakan ekstraksi deterministik.`
          );
        }
      }
      patches.push(parseRawBriefText(chunk.text));
      opts.onProgress?.(i + 1, chunks.length, anyAiFailed ? 'fallback' : 'deterministic');
    }

    parsedWith = anyAiSucceeded && !anyAiFailed ? 'ai' : anyAiSucceeded ? 'fallback' : anyAiFailed ? 'fallback' : 'deterministic';
  }

  // Merge deterministic extraction too so regex-guaranteed tags/durations aren't lost
  const deterministicFull = rawText.trim().length >= 15 ? parseRawBriefText(rawText) : {};
  const merged = mergeParsedBriefPatches(brief, [deterministicFull, ...patches]);
  const rawRules = extractRulesWithProvenance(chunks);
  const withStructRules = ensureStructuredRules(merged, rawRules);
  const { normalizedBrief, conflicts } = resolveBriefConflicts(merged, withStructRules);
  const finalBrief: CampaignBrief = {
    ...normalizedBrief,
    rawBrief: rawText,
    rawBriefParsedSignature: computeBriefSignatureFull(normalizedBrief),
  };
  const constraints = createProductionConstraints(finalBrief);
  const detectedGenre = detectContentGenre(finalBrief);
  const constraintTaxonomy = buildConstraintTaxonomy(finalBrief, constraints, withStructRules, detectedGenre);
  const missingRequiredMaterials = getMissingRequiredMaterials(finalBrief, opts.assets ?? []);

  const spec: ProductionBriefSpec = {
    specVersion: 1,
    briefId: finalBrief.id,
    title: finalBrief.title,
    mode: finalBrief.mode,
    rawBriefText: rawText,
    rawBriefSignature: rawSig,
    chunkCount: chunks.length,
    parsedWith,
    normalizedBrief: finalBrief,
    rules: withStructRules,
    editorialConcepts: finalBrief.editorialConcepts ?? [],
    conflicts,
    constraints,
    constraintTaxonomy,
    detectedGenre,
    missingRequiredMaterials,
    coverageWarnings,
    parsedAt: Date.now(),
  };

  const validation = validateMasterBrief(spec);
  if (validation.warnings.length > 0) {
    spec.coverageWarnings = Array.from(new Set([...spec.coverageWarnings, ...validation.warnings]));
  }

  return spec;
}
