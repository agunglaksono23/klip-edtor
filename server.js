// server.ts
import "dotenv/config";
import express from "express";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

// api/_lib/gemini.ts
import { GoogleGenAI } from "@google/genai";
var PRO_MODEL = "gemini-helium";
var FAST_MODEL = "gemini-3.5-flash-lite";
var TRANSCRIBE_MODEL = "gemini-3.5-transcribe";
var ALLOWED_PRESETS = /* @__PURE__ */ new Set([
  "hormozi",
  "cinema-film",
  "gaming-hype",
  "ugc-affiliate",
  "clean-editorial",
  "drama-noir"
]);
var ALLOWED_MODES = /* @__PURE__ */ new Set([
  "universal",
  "podcast",
  "reaksi",
  "film",
  "gaming",
  "affiliate",
  "custom"
]);
var ALLOWED_RATIOS = /* @__PURE__ */ new Set(["9:16", "4:5", "1:1", "16:9"]);
var ALLOWED_CATEGORIES = /* @__PURE__ */ new Set([
  "hook",
  "reaksi",
  "trailer",
  "bloopers",
  "bumper",
  "other"
]);
var ALLOWED_CUE_ROLES = /* @__PURE__ */ new Set([
  "hook",
  "setup",
  "reaction",
  "climax",
  "cta",
  "bumper"
]);
function readGeminiApiKey() {
  const proc = globalThis.process;
  const k = proc?.env?.GEMINI_API_KEY?.trim();
  if (!k || k === "MY_GEMINI_API_KEY") return void 0;
  return k;
}
function hasGeminiApiKey() {
  return Boolean(readGeminiApiKey());
}
var cachedClient = null;
var cachedKey;
var cachedAudioClient = null;
var cachedAudioKey;
function getGeminiClient() {
  const apiKey = readGeminiApiKey();
  if (!apiKey) {
    throw new Error("GEMINI_API_KEY_MISSING");
  }
  if (!cachedClient || cachedKey !== apiKey) {
    cachedKey = apiKey;
    cachedClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: { "User-Agent": "aistudio-build" },
        // Only retry transient 5xx blips briefly; fail fast on 429 so fallback runs in <1s
        retryOptions: {
          attempts: 2,
          initialDelay: 0.5,
          maxDelay: 1.5,
          httpStatusCodes: [500, 502, 503]
        }
      }
    });
  }
  return cachedClient;
}
function getAudioGeminiClient() {
  const apiKey = readGeminiApiKey();
  if (!apiKey) {
    throw new Error("GEMINI_API_KEY_MISSING");
  }
  if (!cachedAudioClient || cachedAudioKey !== apiKey) {
    cachedAudioKey = apiKey;
    cachedAudioClient = new GoogleGenAI({
      apiKey,
      apiVersion: "v1beta",
      httpOptions: {
        headers: { "User-Agent": "aistudio-build" },
        retryOptions: {
          attempts: 2,
          initialDelay: 0.5,
          maxDelay: 1.5,
          httpStatusCodes: [500, 502, 503]
        }
      }
    });
  }
  return cachedAudioClient;
}
function mapGeminiError(err, context = "memproses permintaan AI") {
  const raw = err instanceof Error ? err.message : String(err);
  const statusObj = err;
  const errStatus = Number(statusObj?.status ?? statusObj?.code);
  if (raw.includes("GEMINI_API_KEY_MISSING")) {
    return {
      status: 503,
      message: "GEMINI_API_KEY belum tersedia di environment server ini. Pastikan sudah terpasang di Settings > Secrets atau Vercel Environment Variables (Production & Preview) lalu Redeploy."
    };
  }
  if (raw.includes("AI_TIMEOUT") || raw.toLowerCase().includes("deadline exceeded") || errStatus === 504) {
    return {
      status: 504,
      message: `Waktu proses Gemini habis saat ${context}. Coba ulangi atau kurangi jumlah/durasi klip.`
    };
  }
  if (raw.includes("GROUNDING_EMPTY")) {
    return {
      status: 502,
      message: "Hasil pencarian tren live kosong untuk kata kunci ini. Coba tambahkan nama tokoh/film/topik yang lebih spesifik."
    };
  }
  if (raw.includes("INVALID_JSON") || raw.includes("AI_RESPONSE_EMPTY") || raw.includes("Unexpected token")) {
    return {
      status: 502,
      message: `Respons Gemini tidak valid/kosong saat ${context}. Silakan ulangi proses ini.`
    };
  }
  if (raw.includes("API_KEY_INVALID") || raw.includes("PERMISSION_DENIED") || raw.includes("403") || errStatus === 401 || errStatus === 403) {
    return {
      status: 403,
      message: "GEMINI_API_KEY tidak valid atau tidak memiliki izin. Periksa kunci API di Vercel Environment Variables lalu Redeploy."
    };
  }
  if (raw.includes("NOT_FOUND") || raw.includes("404") || errStatus === 404) {
    return {
      status: 404,
      message: `Model Gemini tidak ditemukan saat ${context}. Pastikan API key memiliki akses ke model yang dikonfigurasi.`
    };
  }
  if (raw.includes("RESOURCE_EXHAUSTED") || raw.includes("429") || errStatus === 429) {
    return {
      status: 429,
      message: "Kuota Gemini API sedang penuh (rate limit). Tunggu beberapa detik lalu ulangi."
    };
  }
  if (raw.includes("PAYLOAD_TOO_LARGE") || raw.includes("413") || errStatus === 413) {
    return {
      status: 413,
      message: "Ukuran data audio/storyboard terlalu besar untuk server Vercel (maks 4.5 MB). Kurangi durasi atau jumlah klip."
    };
  }
  if (raw.includes("INVALID_ARGUMENT") || errStatus === 400) {
    return {
      status: 400,
      message: `Permintaan ke Gemini ditolak (parameter/media tidak valid) saat ${context}: ${raw.slice(0, 140)}`
    };
  }
  return {
    status: 500,
    message: `Gagal ${context}: ${raw.slice(0, 180)}`
  };
}
function withTimeout(promise, timeoutMs, label = "AI_TIMEOUT") {
  return new Promise((resolve, reject) => {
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
function sanitizeJsonText(text) {
  const trimmed = text.trim();
  const unfenced = trimmed.startsWith("```") ? trimmed.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "").trim() : trimmed;
  if (unfenced.startsWith("{") || unfenced.startsWith("[")) {
    return unfenced;
  }
  const firstObj = unfenced.indexOf("{");
  const lastObj = unfenced.lastIndexOf("}");
  if (firstObj !== -1 && lastObj > firstObj) {
    return unfenced.slice(firstObj, lastObj + 1);
  }
  return unfenced;
}
function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
function scrubServerText(text, bannedWords) {
  let clean = text;
  const sorted = Array.from(
    new Set(bannedWords.map((w) => w.trim()).filter((w) => w.length >= 2))
  ).sort((a, b) => b.length - a.length);
  for (const term of sorted) {
    const isPrefixed = term.startsWith("@") || term.startsWith("#");
    const pat = isPrefixed ? new RegExp(`${escapeRegExp(term)}(?=$|[\\s.,!?;:)"'])`, "gi") : new RegExp(`(?<=^|[\\s.,!?;:("'#@])${escapeRegExp(term)}(?=$|[\\s.,!?;:)"'])`, "gi");
    clean = clean.replace(pat, "");
  }
  return clean.replace(/[ \t]{2,}/g, " ").replace(/\s+([.,!?;:])/g, "$1").trim();
}
function normalizeHashtags(rawTags, bannedWords = [], limit = 8) {
  if (!Array.isArray(rawTags)) return [];
  const bannedLower = bannedWords.map((w) => w.trim().toLowerCase().replace(/^#/, "")).filter((w) => w.length >= 2);
  const seen = /* @__PURE__ */ new Set();
  const out = [];
  for (const raw of rawTags) {
    const compacted = String(raw ?? "").trim().replace(/\s+/g, "");
    if (compacted.length < 2) continue;
    const tag = compacted.startsWith("#") ? compacted : `#${compacted}`;
    const stripped = tag.slice(1).toLowerCase();
    if (!stripped || seen.has(stripped)) continue;
    if (bannedLower.some((b) => stripped.includes(b))) continue;
    seen.add(stripped);
    out.push(tag);
    if (out.length >= limit) break;
  }
  return out;
}
function extractStringList(raw, limit = 20) {
  if (!Array.isArray(raw)) return [];
  return Array.from(
    new Set(raw.map((item) => String(item ?? "").trim()).filter(Boolean))
  ).slice(0, limit);
}
function formatCastList(raw, limit = 12) {
  if (!Array.isArray(raw)) return [];
  return raw.map((c) => {
    if (typeof c === "string") return c.trim();
    if (c && typeof c === "object") {
      const obj = c;
      const n = String(obj.name ?? "").trim();
      const r = String(obj.role ?? "").trim();
      return n ? r ? `${n} (${r})` : n : "";
    }
    return "";
  }).filter(Boolean).slice(0, limit);
}
function normalizeBriefPayload(parsed) {
  const modeRaw = String(parsed.mode ?? "universal");
  const ratioRaw = String(parsed.aspectRatio ?? "9:16");
  const minRaw = Math.round(Number(parsed.minDuration));
  const maxRaw = Math.round(Number(parsed.maxDuration));
  const minDuration = Number.isFinite(minRaw) ? Math.max(5, Math.min(180, minRaw)) : 15;
  const maxDuration = Number.isFinite(maxRaw) ? Math.max(minDuration, Math.min(300, maxRaw)) : Math.max(minDuration + 15, 60);
  const hookPctRaw = Math.round(Number(parsed.maxHookPercent));
  const maxHookPercent = Number.isFinite(hookPctRaw) && hookPctRaw > 0 ? Math.max(10, Math.min(100, hookPctRaw)) : 0;
  const bannedWords = extractStringList(parsed.bannedWords, 30);
  const requiredHashtags = normalizeHashtags(parsed.requiredHashtags, [], 15);
  const recommendedHooks = extractStringList(parsed.recommendedHooks, 8).map(
    (h) => scrubServerText(h, bannedWords)
  );
  const castList = Array.isArray(parsed.castList) ? parsed.castList.map((c) => {
    if (typeof c === "string") {
      const name = c.trim();
      return name ? { name, role: "Tokoh" } : null;
    }
    if (c && typeof c === "object") {
      const obj = c;
      const name = String(obj.name ?? "").trim();
      if (!name) return null;
      return { name, role: String(obj.role ?? "Tokoh").trim() || "Tokoh" };
    }
    return null;
  }).filter((x) => Boolean(x)).slice(0, 15) : [];
  const requiredPromoMessage = String(parsed.requiredPromoMessage ?? "").trim().slice(0, 400);
  const requiredHookKeywords = extractStringList(parsed.requiredHookKeywords, 10);
  const prohibitedRules = extractStringList(parsed.prohibitedRules, 15).map((r) => r.slice(0, 220));
  const editingStandards = extractStringList(parsed.editingStandards, 12).map((s) => s.slice(0, 220));
  const endingOrder = String(parsed.endingOrder ?? "").trim().slice(0, 200);
  const editorialConcepts = Array.isArray(parsed.editorialConcepts) ? parsed.editorialConcepts.map((item) => {
    if (!item || typeof item !== "object") return null;
    const obj = item;
    const title = String(obj.title ?? "").trim();
    const headline = scrubServerText(String(obj.headline ?? "").trim(), bannedWords);
    if (!title && !headline) return null;
    return {
      title: title || "Konsep",
      theme: String(obj.theme ?? "").trim().slice(0, 140),
      headline: headline.slice(0, 160),
      flow: String(obj.flow ?? "").trim().slice(0, 320)
    };
  }).filter((x) => Boolean(x)).slice(0, 5) : [];
  return {
    ...parsed,
    title: String(parsed.title ?? "").trim() || "Campaign Baru",
    mode: ALLOWED_MODES.has(modeRaw) ? modeRaw : "universal",
    aspectRatio: ALLOWED_RATIOS.has(ratioRaw) ? ratioRaw : "9:16",
    minDuration,
    maxDuration,
    maxHookPercent,
    allowedPlatforms: extractStringList(parsed.allowedPlatforms, 6),
    requiredHashtags,
    bannedWords,
    recommendedHooks: recommendedHooks.filter(Boolean),
    castList,
    ...requiredPromoMessage ? { requiredPromoMessage } : {},
    ...requiredHookKeywords.length ? { requiredHookKeywords } : {},
    ...editorialConcepts.length ? { editorialConcepts } : {},
    ...prohibitedRules.length ? { prohibitedRules } : {},
    ...editingStandards.length ? { editingStandards } : {},
    ...endingOrder ? { endingOrder } : {}
  };
}
function formatMasterBriefDirectives(brief) {
  const lines = [];
  const promo = String(brief.requiredPromoMessage ?? "").trim();
  if (promo) lines.push(`Pesan Promosi Wajib: "${promo}"`);
  const hookKeywords = extractStringList(brief.requiredHookKeywords, 10);
  if (hookKeywords.length) {
    lines.push(`Kata Kunci WAJIB di Hook/Headline awal: ${hookKeywords.join(" ATAU ")}`);
  }
  const endingOrder = String(brief.endingOrder ?? "").trim();
  if (endingOrder) lines.push(`Urutan Ending Wajib: ${endingOrder}`);
  if (Array.isArray(brief.editorialConcepts) && brief.editorialConcepts.length > 0) {
    const concepts = brief.editorialConcepts.slice(0, 5).map((c, idx) => {
      if (!c || typeof c !== "object") return "";
      const o = c;
      return `  ${idx + 1}) ${String(o.title ?? "Konsep")} [Tema: ${String(o.theme ?? "-")}] \u2014 Headline: "${String(o.headline ?? "-")}" \u2014 Alur: ${String(o.flow ?? "-")}`;
    }).filter(Boolean);
    if (concepts.length) {
      lines.push(
        `Konsep Kreatif Resmi (PILIH SATU yang paling cocok dengan materi, JANGAN digabung paksa!):
${concepts.join("\n")}`
      );
    }
  }
  const prohibited = extractStringList(brief.prohibitedRules, 15);
  if (prohibited.length) {
    lines.push(`LARANGAN CAMPAIGN WAJIB DIPATUHI:
${prohibited.map((r) => `  - ${r}`).join("\n")}`);
  }
  const standards = extractStringList(brief.editingStandards, 12);
  if (standards.length) {
    lines.push(`Standar Editing Brief:
${standards.map((s) => `  - ${s}`).join("\n")}`);
  }
  return lines.join("\n");
}
function stripStageDirections(text) {
  return text.replace(/\[(?:tawa|tertawa|ketawa|musik|music|lagu|audio|sfx|sound|applause|tepuk\s*tangan|hening|silence|inaudible|tidak\s*terdengar|menghela\s*napas|napas|sigh|groan|laugh|laughter|giggle|chuckle|snicker|crying|menangis|noise|suara|bisik|terbatuk|batuk)[^\]]*\]/gi, " ").replace(/\((?:tawa|tertawa|ketawa|musik|music|lagu|audio|sfx|sound|applause|tepuk\s*tangan|hening|silence|inaudible|tidak\s*terdengar|menghela\s*napas|napas|sigh|groan|laugh|laughter|giggle|chuckle|snicker|crying|menangis|noise|suara|bisik|terbatuk|batuk)[^)]*\)/gi, " ").replace(/[ \t]{2,}/g, " ").trim();
}
function normalizeSubtitleRows(rawSubs, maxDuration, bannedWords = []) {
  if (!Array.isArray(rawSubs)) return [];
  const cap = Number.isFinite(maxDuration) && maxDuration > 0 ? maxDuration : 120;
  const rows = [];
  for (const item of rawSubs) {
    if (!item || typeof item !== "object") continue;
    const obj = item;
    const cleanText = scrubServerText(
      stripStageDirections(String(obj.text ?? "").trim()),
      bannedWords
    ).replace(/^[\s.,!?;:\-–—]+|[\s\-–—]+$/g, "").trim();
    if (!cleanText || !/[\p{L}\p{N}]/u.test(cleanText)) continue;
    const rawStart = Number(obj.start);
    const rawEnd = Number(obj.end);
    if (!Number.isFinite(rawStart) || rawStart >= cap - 0.15) continue;
    const start = Math.max(0, rawStart);
    if (Number.isFinite(rawEnd) && rawEnd - start <= 0.12) continue;
    const fallbackEnd = Math.min(cap, start + 1.4);
    const end = Number.isFinite(rawEnd) ? Math.min(cap, rawEnd) : fallbackEnd;
    if (end <= start + 0.12) continue;
    const highlightRaw = obj.highlightWord ? scrubServerText(stripStageDirections(String(obj.highlightWord).trim()), bannedWords) : "";
    rows.push({
      start: Number(start.toFixed(2)),
      end: Number(end.toFixed(2)),
      text: cleanText,
      ...highlightRaw ? { highlightWord: highlightRaw } : {}
    });
  }
  rows.sort((a, b) => a.start - b.start || a.end - b.end);
  const deduped = [];
  const norm = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}\s]+/gu, "").replace(/\s+/g, " ").trim();
  for (const row of rows) {
    const prev = deduped[deduped.length - 1];
    if (prev) {
      if (norm(prev.text) === norm(row.text) && row.start - prev.end < 0.4) {
        prev.end = Number(Math.max(prev.end, row.end).toFixed(2));
        continue;
      }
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
function extractCastBareNames(raw, limit = 15) {
  if (!Array.isArray(raw)) return [];
  const names = [];
  for (const item of raw) {
    const rawName = typeof item === "string" ? item.split("(")[0] : item && typeof item === "object" ? String(item.name ?? "") : "";
    const cleaned = rawName.trim();
    if (cleaned.length >= 3) {
      names.push(cleaned);
    }
    if (names.length >= limit) break;
  }
  return Array.from(new Set(names));
}
function phoneticSkeleton(word) {
  return word.toLowerCase().replace(/[^a-z]/g, "").replace(/ph/g, "f").replace(/[ckq]/g, "k").replace(/[gj]/g, "g").replace(/[dt]/g, "t").replace(/[bp]/g, "p").replace(/[vw]/g, "v").replace(/[sz]/g, "s").replace(/y/g, "i").replace(/[aeiou]+/g, "a").replace(/(.)\1+/g, "$1");
}
function levenshteinDistance(a, b) {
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
function correctCastNamesInText(text, castNames) {
  if (!text.trim() || castNames.length === 0) return text;
  const targets = castNames.map((n) => n.trim()).filter((n) => n.length >= 4 && !n.includes(" ")).map((n) => ({
    canonical: n,
    lower: n.toLowerCase(),
    skel: phoneticSkeleton(n)
  }));
  if (targets.length === 0) return text;
  const commonIndonesianWords = /* @__PURE__ */ new Set([
    "dengan",
    "dalam",
    "dapat",
    "datang",
    "jalan",
    "jangan",
    "karena",
    "keren",
    "kerja",
    "kecil",
    "besar",
    "banyak",
    "bagus",
    "benar",
    "belum",
    "bukan",
    "makan",
    "makanan",
    "minum",
    "masuk",
    "masih",
    "mulai",
    "orang",
    "punya",
    "pakai",
    "pasti",
    "pergi",
    "pesan",
    "salah",
    "sama",
    "sangat",
    "selalu",
    "semua",
    "senang",
    "siapa",
    "sudah",
    "suka",
    "tahu",
    "tahun",
    "tapi",
    "teman",
    "terima",
    "tidak",
    "untuk",
    "waktu",
    "kalau",
    "rasanya",
    "masakan",
    "doyan",
    "sini",
    "ganti"
  ]);
  return text.split(/(\s+)/).map((token) => {
    if (!token.trim()) return token;
    const match = token.match(/^([^a-zA-Z]*)([a-zA-Z]+)([^a-zA-Z]*)$/);
    if (!match) return token;
    const [, prefix, core, suffix] = match;
    const lower = core.toLowerCase();
    if (core.length < 4 || commonIndonesianWords.has(lower)) return token;
    const exact = targets.find((t) => t.lower === lower);
    if (exact) return `${prefix}${exact.canonical}${suffix}`;
    const tokenSkel = phoneticSkeleton(core);
    const isCapitalized = core[0] === core[0].toUpperCase() && core[0] !== core[0].toLowerCase();
    let best = null;
    for (const t of targets) {
      if (Math.abs(core.length - t.lower.length) > 2) continue;
      const dist = levenshteinDistance(lower, t.lower);
      const skelDist = levenshteinDistance(tokenSkel, t.skel);
      const maxLen = Math.max(lower.length, t.lower.length);
      const sim = 1 - dist / maxLen;
      const sameInitial = lower[0] === t.lower[0];
      const strongMatch = sameInitial && skelDist === 0 && dist <= 2 || isCapitalized && sameInitial && skelDist <= 1 && sim >= 0.6 || isCapitalized && sameInitial && dist === 1 && maxLen >= 5;
      if (strongMatch && (!best || sim > best.score)) {
        best = { canonical: t.canonical, score: sim };
      }
    }
    return best ? `${prefix}${best.canonical}${suffix}` : token;
  }).join("");
}
function ensureSubtitlePhraseQuality(aligned, verbatimTranscript, maxDuration, bannedWords = []) {
  const cleanWords = stripStageDirections(verbatimTranscript).split(/\s+/).map((w) => w.trim()).filter(Boolean);
  if (cleanWords.length === 0) {
    return { rows: aligned, usedFallback: false };
  }
  const alignedWordsCount = aligned.reduce(
    (sum, r) => sum + r.text.trim().split(/\s+/).filter(Boolean).length,
    0
  );
  if (aligned.length > 0 && (cleanWords.length < 4 || alignedWordsCount >= cleanWords.length)) {
    return { rows: aligned, usedFallback: false };
  }
  const singleWordRows = aligned.filter(
    (r) => r.text.trim().split(/\s+/).filter(Boolean).length === 1
  ).length;
  const droppedTooMany = cleanWords.length >= 6 && alignedWordsCount < cleanWords.length * 0.45;
  const shreddedToSingles = aligned.length >= 4 && cleanWords.length >= 8 && singleWordRows / aligned.length > 0.6;
  if (aligned.length > 0 && !droppedTooMany && !shreddedToSingles) {
    return { rows: aligned, usedFallback: false };
  }
  const chunkSize = 3;
  const groups = [];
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
      const text = g.join(" ");
      const dur = idx === groups.length - 1 ? Math.max(0.45, safeDur - cursor) : Math.max(0.55, g.length / totalWords * safeDur);
      const row = { start: cursor, end: Math.min(safeDur, cursor + dur), text };
      cursor += dur;
      return row;
    }),
    safeDur,
    bannedWords
  );
  return { rows: rebuilt, usedFallback: true };
}
function sanitizeScanResponse(parsed, inputAssets, bannedWords) {
  const assetDurMap = new Map(
    inputAssets.map((a) => [a.id, Math.max(0.5, Number(a.duration) || 10)])
  );
  const rawHookOptions = Array.isArray(parsed.hookOptions) ? parsed.hookOptions.map((h) => scrubServerText(String(h ?? ""), bannedWords)).filter((h) => h.length >= 4).slice(0, 4) : [];
  const suggestedHook = scrubServerText(
    String(parsed.suggestedHook ?? rawHookOptions[0] ?? ""),
    bannedWords
  );
  const suggestedCaption = scrubServerText(String(parsed.suggestedCaption ?? ""), bannedWords);
  const overallSummary = scrubServerText(String(parsed.overallSummary ?? ""), bannedWords);
  const rawCue = Array.isArray(parsed.cueSheet) ? parsed.cueSheet : [];
  const cueSheet = rawCue.map((item) => {
    if (!item || typeof item !== "object") return null;
    const obj = item;
    const assetId = String(obj.assetId ?? "");
    const dur = assetDurMap.get(assetId);
    if (!dur) return null;
    const startTime = Math.max(0, Math.min(dur - 0.3, Number(obj.startTime) || 0));
    const rawEnd = Number(obj.endTime);
    const endTime = Number.isFinite(rawEnd) ? Math.max(startTime + 0.3, Math.min(dur, rawEnd)) : dur;
    const roleRaw = String(obj.role ?? "setup");
    const role = ALLOWED_CUE_ROLES.has(roleRaw) ? roleRaw : "setup";
    const zoomRaw = Number(obj.zoom);
    const zoom = role === "bumper" ? 1 : Number.isFinite(zoomRaw) ? Math.max(1, Math.min(1.22, zoomRaw)) : 1.04;
    return {
      assetId,
      startTime: Number(startTime.toFixed(2)),
      endTime: Number(endTime.toFixed(2)),
      role,
      label: scrubServerText(String(obj.label ?? role), bannedWords).slice(0, 60),
      reason: scrubServerText(String(obj.reason ?? ""), bannedWords).slice(0, 200),
      energy: Math.max(1, Math.min(5, Math.round(Number(obj.energy) || 3))),
      zoom: Number(zoom.toFixed(2))
    };
  }).filter(Boolean).slice(0, 12);
  const rawAssets = Array.isArray(parsed.assets) ? parsed.assets : [];
  const assets = rawAssets.map((item) => {
    if (!item || typeof item !== "object") return null;
    const obj = item;
    const id = String(obj.id ?? "");
    if (!assetDurMap.has(id)) return null;
    const catRaw = String(obj.category ?? "other");
    return {
      id,
      category: ALLOWED_CATEGORIES.has(catRaw) ? catRaw : "other",
      hasBakedSubtitles: Boolean(obj.hasBakedSubtitles),
      visualSummary: scrubServerText(String(obj.visualSummary ?? ""), bannedWords),
      orderRank: Number.isFinite(Number(obj.orderRank)) ? Math.round(Number(obj.orderRank)) : 50,
      matchesBrief: obj.matchesBrief !== false,
      briefNote: obj.briefNote ? scrubServerText(String(obj.briefNote), bannedWords) : void 0
    };
  }).filter(Boolean);
  const editDirection = parsed.editDirection && typeof parsed.editDirection === "object" ? {
    ...parsed.editDirection,
    directorNote: scrubServerText(
      String(parsed.editDirection.directorNote ?? ""),
      bannedWords
    )
  } : parsed.editDirection;
  const clampScore = (v, fallback) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(10, Math.min(99, Math.round(n)));
  };
  const viralityScore = parsed.viralityScore !== void 0 ? clampScore(parsed.viralityScore, 75) : void 0;
  const rawBd = parsed.scoreBreakdown && typeof parsed.scoreBreakdown === "object" ? parsed.scoreBreakdown : null;
  const scoreBreakdown = rawBd ? {
    hook: clampScore(rawBd.hook, viralityScore ?? 75),
    pacing: clampScore(rawBd.pacing, viralityScore ?? 75),
    emotion: clampScore(rawBd.emotion, viralityScore ?? 75),
    clarity: clampScore(rawBd.clarity, viralityScore ?? 75)
  } : void 0;
  const rawScoredHooks = Array.isArray(parsed.scoredHooks) ? parsed.scoredHooks.map((item) => {
    if (!item || typeof item !== "object") return null;
    const o = item;
    const text = scrubServerText(String(o.text ?? "").trim(), bannedWords);
    if (text.length < 4) return null;
    return {
      text,
      angle: String(o.angle ?? "Hook Viral").trim().slice(0, 32),
      score: clampScore(o.score, 80)
    };
  }).filter((x) => Boolean(x)).slice(0, 4) : void 0;
  const selectedConcept = parsed.selectedConcept ? scrubServerText(String(parsed.selectedConcept).trim(), bannedWords).slice(0, 100) : void 0;
  const storyArc = parsed.storyArc ? scrubServerText(String(parsed.storyArc).trim(), bannedWords).slice(0, 240) : void 0;
  const briefCompliance = Array.isArray(parsed.briefCompliance) ? parsed.briefCompliance.map((item) => {
    if (!item || typeof item !== "object") return null;
    const o = item;
    const rule = scrubServerText(String(o.rule ?? "").trim(), bannedWords).slice(0, 120);
    if (!rule) return null;
    const status = String(o.status ?? "").toLowerCase() === "warning" ? "warning" : "met";
    const note = scrubServerText(String(o.note ?? "").trim(), bannedWords).slice(0, 180);
    return { rule, status, note };
  }).filter((x) => Boolean(x)).slice(0, 10) : void 0;
  return {
    ...parsed,
    overallSummary,
    suggestedHook,
    hookOptions: rawHookOptions,
    suggestedCaption,
    cueSheet,
    assets,
    editDirection,
    ...viralityScore !== void 0 ? { viralityScore } : {},
    ...scoreBreakdown ? { scoreBreakdown } : {},
    ...rawScoredHooks && rawScoredHooks.length > 0 ? { scoredHooks: rawScoredHooks } : {},
    ...selectedConcept ? { selectedConcept } : {},
    ...storyArc ? { storyArc } : {},
    ...briefCompliance && briefCompliance.length > 0 ? { briefCompliance } : {}
  };
}
function extractCitationSources(interaction) {
  const byUrl = /* @__PURE__ */ new Map();
  for (const step of interaction.steps ?? []) {
    if (step.type === "model_output") {
      for (const block of step.content ?? []) {
        if (block.type === "text") {
          for (const ann of block.annotations ?? []) {
            if (ann.type === "url_citation" && ann.url && !byUrl.has(ann.url)) {
              try {
                const u = new URL(ann.url);
                if (u.protocol === "https:" || u.protocol === "http:") {
                  byUrl.set(ann.url, ann.title?.trim() || u.hostname);
                }
              } catch {
              }
            }
          }
        }
      }
    }
  }
  return Array.from(byUrl.entries()).slice(0, 8).map(([url, title]) => ({ url, title }));
}

// api/_lib/aiProviderManager.ts
var AI_TASK_ROUTES = {
  brief_parsing: {
    task: "brief_parsing",
    primaryModel: FAST_MODEL,
    fallbackModel: PRO_MODEL,
    method: "text_reasoning",
    timeoutMs: 25e3,
    fallbackTimeoutMs: 55e3,
    thinkingLevel: "low",
    description: "Ekstraksi aturan, larangan, konsep, dan batasan dari brief pengguna."
  },
  transcript_extraction: {
    task: "transcript_extraction",
    primaryModel: PRO_MODEL,
    fallbackModel: FAST_MODEL,
    method: "audio_transcript",
    timeoutMs: 65e3,
    fallbackTimeoutMs: 25e3,
    thinkingLevel: "low",
    description: "Transkripsi audio ucapan asli dengan timestamp per frasa."
  },
  vision_scene_analysis: {
    task: "vision_scene_analysis",
    primaryModel: PRO_MODEL,
    fallbackModel: FAST_MODEL,
    method: "storyboard_vision",
    timeoutMs: 65e3,
    fallbackTimeoutMs: 3e4,
    thinkingLevel: "low",
    description: "Analisa storyboard contact sheet ber-timestamp dan konteks dialog untuk memilih momen."
  },
  story_planning: {
    task: "story_planning",
    primaryModel: PRO_MODEL,
    fallbackModel: FAST_MODEL,
    method: "text_reasoning",
    timeoutMs: 6e4,
    fallbackTimeoutMs: 25e3,
    thinkingLevel: "low",
    description: "Penyusunan alur cerita dan urutan adegan sesuai karakter materi."
  },
  creative_direction: {
    task: "creative_direction",
    primaryModel: PRO_MODEL,
    fallbackModel: FAST_MODEL,
    method: "text_reasoning",
    timeoutMs: 55e3,
    fallbackTimeoutMs: 25e3,
    thinkingLevel: "low",
    description: "Penentuan pacing, transisi, warna, subtitle, dan audio berdasarkan konteks konten."
  },
  copy_generation: {
    task: "copy_generation",
    primaryModel: PRO_MODEL,
    fallbackModel: FAST_MODEL,
    method: "text_reasoning",
    timeoutMs: 5e4,
    fallbackTimeoutMs: 25e3,
    thinkingLevel: "low",
    description: "Pembuatan hook pembuka, judul, caption, dan hashtag sesuai brief."
  },
  trend_research: {
    task: "trend_research",
    primaryModel: PRO_MODEL,
    fallbackModel: FAST_MODEL,
    method: "web_grounded_search",
    timeoutMs: 65e3,
    fallbackTimeoutMs: 25e3,
    thinkingLevel: "minimal",
    description: "Riset tren opsional berbasis pencarian web real-time (hanya saat diminta pengguna)."
  },
  render_critique: {
    task: "render_critique",
    primaryModel: FAST_MODEL,
    fallbackModel: PRO_MODEL,
    method: "keyframe_vision",
    timeoutMs: 35e3,
    fallbackTimeoutMs: 55e3,
    thinkingLevel: "low",
    description: "Inspeksi visual sampel keyframe hasil render akhir."
  }
};
var MAX_TELEMETRY_HISTORY = 120;
var telemetryLog = [];
function recordAITelemetry(entry) {
  telemetryLog.push(entry);
  if (telemetryLog.length > MAX_TELEMETRY_HISTORY) {
    telemetryLog.splice(0, telemetryLog.length - MAX_TELEMETRY_HISTORY);
  }
}
function getAITelemetrySummary() {
  const totalCalls = telemetryLog.length;
  if (totalCalls === 0) {
    return {
      totalCalls: 0,
      succeededCalls: 0,
      fallbackCalls: 0,
      failedCalls: 0,
      avgLatencyMs: 0,
      totalEstimatedTokens: 0,
      recentCalls: []
    };
  }
  const succeededCalls = telemetryLog.filter((t) => t.ok).length;
  const fallbackCalls = telemetryLog.filter((t) => t.usedFallback).length;
  const failedCalls = totalCalls - succeededCalls;
  const avgLatencyMs = Math.round(
    telemetryLog.reduce((s, t) => s + t.latencyMs, 0) / totalCalls
  );
  const totalEstimatedTokens = telemetryLog.reduce(
    (s, t) => s + t.estimatedInputTokens + t.estimatedOutputTokens,
    0
  );
  return {
    totalCalls,
    succeededCalls,
    fallbackCalls,
    failedCalls,
    avgLatencyMs,
    totalEstimatedTokens,
    recentCalls: telemetryLog.slice(-15)
  };
}
var modelRateLimitUntil = /* @__PURE__ */ new Map();
function markModelRateLimited(model, cooldownMs = 6e4) {
  if (!model) return;
  const until = Date.now() + Math.max(5e3, cooldownMs);
  const prev = modelRateLimitUntil.get(model) ?? 0;
  if (until > prev) {
    modelRateLimitUntil.set(model, until);
  }
}
function isModelRateLimited(model) {
  const until = modelRateLimitUntil.get(model);
  if (!until) return false;
  if (Date.now() >= until) {
    modelRateLimitUntil.delete(model);
    return false;
  }
  return true;
}
function listConfiguredProviders() {
  const geminiReady = hasGeminiApiKey();
  return [
    {
      id: "gemini",
      name: "Google Gemini (Server-Side)",
      configured: geminiReady,
      role: "primary",
      capabilities: [
        "brief_parsing",
        "transcript_extraction",
        "vision_scene_analysis",
        "story_planning",
        "creative_direction",
        "copy_generation",
        "trend_research",
        "render_critique"
      ],
      note: geminiReady ? "API key terpasang di server. Kunci tidak pernah dikirim ke browser." : "GEMINI_API_KEY belum terpasang di environment server \u2014 sistem akan menggunakan mode lokal deterministik."
    },
    {
      id: "local-deterministic",
      name: "Engine Lokal Deterministik",
      configured: true,
      role: "fallback",
      capabilities: ["brief_parsing", "story_planning", "creative_direction"],
      note: "Aktif otomatis saat AI tidak tersedia atau gagal. Tidak mengklaim analisa semantik AI."
    }
  ];
}
function getPublicRoutingSnapshot() {
  const routes = {};
  for (const key of Object.keys(AI_TASK_ROUTES)) {
    const r = AI_TASK_ROUTES[key];
    routes[key] = {
      model: r.primaryModel,
      fallbackModel: r.fallbackModel,
      method: r.method,
      description: r.description
    };
  }
  return {
    providers: listConfiguredProviders(),
    routes,
    usage: getAITelemetrySummary()
  };
}
function classifyAIError(err) {
  const raw = err instanceof Error ? err.message : String(err);
  const statusObj = err;
  const errStatus = Number(statusObj?.status ?? statusObj?.code);
  const lower = raw.toLowerCase();
  if (raw.includes("AI_TIMEOUT") || lower.includes("timeout") || lower.includes("deadline exceeded") || errStatus === 504) {
    return "timeout";
  }
  if (raw.includes("429") || raw.includes("RESOURCE_EXHAUSTED") || lower.includes("rate limit") || errStatus === 429) {
    return "rate_limit";
  }
  if (raw.includes("API_KEY") || raw.includes("PERMISSION_DENIED") || raw.includes("403") || errStatus === 401 || errStatus === 403) {
    return "auth";
  }
  if (raw.includes("EMPTY")) return "empty";
  if (raw.includes("INVALID_JSON") || raw.includes("JSON") || raw.includes("Unexpected token")) return "invalid_json";
  return "provider_error";
}
function isFatalAIAuthOrQuotaError(err) {
  const kind = classifyAIError(err);
  return kind === "auth";
}
function estimateApproxChars(input) {
  if (typeof input === "string") return input.length;
  if (Array.isArray(input)) {
    return input.reduce((sum, item) => {
      if (typeof item === "string") return sum + item.length;
      if (item && typeof item === "object") {
        const o = item;
        if (typeof o.text === "string") return sum + o.text.length;
        if (typeof o.data === "string") return sum + Math.min(2400, Math.round(o.data.length / 800));
      }
      return sum + 120;
    }, 0);
  }
  return 0;
}
function tryParseJsonObject(rawText) {
  const cleaned = sanitizeJsonText(rawText);
  if (!cleaned.trim()) {
    return { ok: false, error: "Respons JSON kosong." };
  }
  try {
    const parsed = JSON.parse(cleaned);
    if (parsed === null || typeof parsed !== "object") {
      return { ok: false, error: "Respons bukan objek JSON valid." };
    }
    return { ok: true, value: parsed };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Gagal parsing JSON respons AI."
    };
  }
}
async function executeRoutedJsonTask(opts) {
  const route = AI_TASK_ROUTES[opts.task];
  const t0 = Date.now();
  const inputApproxChars = estimateApproxChars(opts.input);
  const estimatedInputTokens = Math.max(1, Math.round(inputApproxChars / 4));
  const callModel = async (model, thinkingLevel, timeoutMs, isFallback) => {
    if (opts.invokeModel) {
      return opts.invokeModel({
        model,
        systemInstruction: opts.systemInstruction,
        input: opts.input,
        thinkingLevel,
        responseFormat: opts.responseFormat,
        timeoutMs
      });
    }
    const ai = getGeminiClient();
    const interaction = await withTimeout(
      ai.interactions.create(
        {
          model,
          system_instruction: opts.systemInstruction,
          input: opts.input,
          generation_config: { thinking_level: thinkingLevel },
          store: false,
          response_format: opts.responseFormat
        },
        // Prevent SDK default 1-hour backoff loop on HTTP 429 so fallback triggers immediately
        { maxRetries: isFallback ? 1 : 0, timeout: timeoutMs }
      ),
      timeoutMs
    );
    return interaction.output_text ?? "";
  };
  const candidates = [
    {
      model: route.primaryModel,
      thinking: opts.thinkingLevel ?? route.thinkingLevel,
      timeout: opts.timeoutMs ?? route.timeoutMs,
      isFallback: false
    }
  ];
  if (route.fallbackModel && route.fallbackModel !== route.primaryModel) {
    candidates.push({
      model: route.fallbackModel,
      thinking: opts.fallbackThinkingLevel ?? "minimal",
      timeout: opts.fallbackTimeoutMs ?? route.fallbackTimeoutMs ?? Math.round((opts.timeoutMs ?? route.timeoutMs) * 0.5),
      isFallback: true
    });
  }
  let lastError = null;
  let fallbackReason;
  let attempts = 0;
  for (const cand of candidates) {
    if (!cand.isFallback && candidates.length > 1 && isModelRateLimited(cand.model)) {
      fallbackReason = `rate_limit_cooldown (${cand.model})`;
      continue;
    }
    attempts++;
    try {
      const rawText = await callModel(cand.model, cand.thinking, cand.timeout, cand.isFallback);
      if (!rawText || !rawText.trim()) {
        throw new Error("AI_RESPONSE_EMPTY");
      }
      const parsed = tryParseJsonObject(rawText);
      if (!parsed.ok) {
        throw new Error(`INVALID_JSON: ${parsed.error}`);
      }
      const latencyMs2 = Date.now() - t0;
      const estimatedOutputTokens = Math.max(1, Math.round(rawText.length / 4));
      recordAITelemetry({
        provider: "gemini",
        task: opts.task,
        model: cand.model,
        method: route.method,
        latencyMs: latencyMs2,
        usedFallback: cand.isFallback,
        attempts,
        inputApproxChars,
        outputApproxChars: rawText.length,
        estimatedInputTokens,
        estimatedOutputTokens,
        ok: true,
        timestamp: Date.now()
      });
      return {
        data: parsed.value,
        aiMeta: {
          provider: "gemini",
          task: opts.task,
          modelUsed: cand.model,
          usedFallback: cand.isFallback,
          ...cand.isFallback && fallbackReason ? { fallbackReason } : {},
          method: route.method,
          latencyMs: latencyMs2,
          attempts,
          estimatedInputTokens,
          estimatedOutputTokens
        }
      };
    } catch (err) {
      lastError = err;
      const kind = classifyAIError(err);
      if (kind === "rate_limit") {
        markModelRateLimited(cand.model, 6e4);
      }
      if (!cand.isFallback) {
        const msg = err instanceof Error ? err.message : String(err);
        fallbackReason = kind === "provider_error" || kind === "rate_limit" ? `${kind}: ${msg.replace(/\s+/g, " ").slice(0, 60)}` : kind;
      }
      if (isFatalAIAuthOrQuotaError(err)) {
        break;
      }
    }
  }
  const latencyMs = Date.now() - t0;
  recordAITelemetry({
    provider: "gemini",
    task: opts.task,
    model: candidates[candidates.length - 1].model,
    method: route.method,
    latencyMs,
    usedFallback: candidates.length > 1 && attempts > 1,
    attempts,
    inputApproxChars,
    outputApproxChars: 0,
    estimatedInputTokens,
    estimatedOutputTokens: 0,
    ok: false,
    errorKind: classifyAIError(lastError),
    timestamp: Date.now()
  });
  throw lastError instanceof Error ? lastError : new Error(String(lastError || "AI_TASK_FAILED"));
}

// api/_lib/handlers.ts
var MAX_SCAN_JSON_BYTES = 39e5;
var MAX_AUDIO_BASE64_BYTES = 38e5;
var MAX_CRITIQUE_JSON_BYTES = 39e5;
var VERCEL_SAFE_BUDGET_MS = 105e3;
function remainingMs(deadlineMs) {
  return Math.max(0, deadlineMs - Date.now());
}
function handleHealth(runtime) {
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
        transcribe: TRANSCRIBE_MODEL
      },
      providers: snapshot.providers,
      routes: snapshot.routes,
      usage: snapshot.usage
    }
  };
}
async function handleParseBrief(rawBody) {
  const body = rawBody ?? {};
  const rawBrief = body?.rawBrief;
  if (typeof rawBrief !== "string" || rawBrief.trim().length < 15) {
    return {
      status: 400,
      body: { error: "Tempel teks panduan brief minimal 15 karakter." }
    };
  }
  const routed = await executeRoutedJsonTask({
    task: "brief_parsing",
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
    input: rawBrief.trim().slice(0, 24e3),
    thinkingLevel: rawBrief.trim().length > 1800 ? "low" : "minimal",
    fallbackThinkingLevel: "low",
    timeoutMs: 25e3,
    fallbackTimeoutMs: 55e3,
    responseFormat: {
      type: "text",
      mime_type: "application/json",
      schema: {
        type: "object",
        properties: {
          title: { type: "string" },
          mode: {
            type: "string",
            enum: ["universal", "podcast", "reaksi", "film", "gaming", "affiliate", "custom"]
          },
          objective: { type: "string" },
          aspectRatio: { type: "string", enum: ["9:16", "4:5", "1:1", "16:9"] },
          minDuration: { type: "integer" },
          maxDuration: { type: "integer" },
          maxHookPercent: { type: "integer" },
          allowedPlatforms: { type: "array", items: { type: "string" } },
          requiredHashtags: { type: "array", items: { type: "string" } },
          requiredCta: { type: "string" },
          requiredPromoMessage: { type: "string" },
          requiredHookKeywords: { type: "array", items: { type: "string" } },
          optionalScreenLabel: { type: "string" },
          bannedWords: { type: "array", items: { type: "string" } },
          prohibitedRules: { type: "array", items: { type: "string" } },
          editingStandards: { type: "array", items: { type: "string" } },
          endingOrder: { type: "string" },
          requireReactionFootage: { type: "boolean" },
          requireMixingAsset: { type: "boolean" },
          requireBumperEnding: { type: "boolean" },
          bumperLabel: { type: "string" },
          recommendedHooks: { type: "array", items: { type: "string" } },
          editorialConcepts: {
            type: "array",
            items: {
              type: "object",
              properties: {
                title: { type: "string" },
                theme: { type: "string" },
                headline: { type: "string" },
                flow: { type: "string" }
              },
              required: ["title", "headline"]
            }
          },
          castList: {
            type: "array",
            items: {
              type: "object",
              properties: {
                name: { type: "string" },
                role: { type: "string" }
              },
              required: ["name", "role"]
            }
          },
          materialSlots: {
            type: "array",
            items: {
              type: "object",
              properties: {
                category: {
                  type: "string",
                  enum: ["reaksi", "trailer", "bloopers", "hook", "bumper", "music", "other"]
                },
                label: { type: "string" },
                required: { type: "boolean" }
              },
              required: ["category", "label", "required"]
            }
          }
        },
        required: ["title", "mode", "objective", "aspectRatio", "minDuration", "maxDuration"]
      }
    }
  });
  return {
    status: 200,
    body: {
      ...normalizeBriefPayload(routed.data),
      modelUsed: routed.aiMeta.modelUsed,
      latencyMs: routed.aiMeta.latencyMs,
      aiMeta: routed.aiMeta
    }
  };
}
async function handleRewriteHook(rawBody) {
  const t0 = Date.now();
  const body = rawBody ?? {};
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
    trendContext
  } = body ?? {};
  if (!clipTitle && !currentHook && !briefObjective && !briefTitle) {
    return {
      status: 400,
      body: { error: "Isi judul klip, hook, atau ringkasan brief terlebih dahulu." }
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
  const hookInput = `Campaign: ${String(briefTitle || "-")}
Mode Konten: ${String(mode || "universal")}
Durasi Target: ${Number(minDuration) || 10}\u2013${Number(maxDuration) || 60} detik${Number(maxHookPercent) > 0 ? ` (Hook luar maks ${Number(maxHookPercent)}%)` : ""}
Judul Klip: ${String(clipTitle || "-")}
Hook Saat Ini: ${String(currentHook || "-")}
Brief / Tujuan: ${String(briefObjective || "-").slice(0, 2200)}
${masterDirectives ? `
ATURAN MASTER BRIEF:
${masterDirectives}` : ""}
Riset Tren Live: ${String(trendContext || "-").slice(0, 1500)}
Isi Visual Klip yang Terbaca: ${String(visualContext || "-").slice(0, 1500)}
Label Layar: ${String(optionalScreenLabel || "-")}
Narasi: ${narList.length ? narList.join(" | ") : "-"}
Cast / Tokoh: ${cast.length ? cast.join(", ") : "-"}
Referensi Hook Brief: ${refHooks.length ? refHooks.join(" | ") : "-"}
Platform: ${String(platform || "TikTok, Instagram, Shorts")}
Hashtag Wajib: ${reqTags.length ? reqTags.join(" ") : "-"}
CTA Wajib: ${String(requiredCta || "-")}
KATA/TAG TERLARANG (MUTLAK HINDARI): ${bannedList.length ? bannedList.join(", ") : "-"}`;
  const hookFormat = {
    type: "text",
    mime_type: "application/json",
    schema: {
      type: "object",
      properties: {
        hooks: { type: "array", items: { type: "string" } },
        scoredHooks: {
          type: "array",
          items: {
            type: "object",
            properties: {
              text: { type: "string" },
              angle: { type: "string" },
              score: { type: "integer" }
            },
            required: ["text", "angle", "score"]
          }
        },
        caption: { type: "string" },
        suggestedHashtags: { type: "array", items: { type: "string" } }
      },
      required: ["hooks", "caption"]
    }
  };
  let routedHook;
  try {
    routedHook = await executeRoutedJsonTask({
      task: "copy_generation",
      systemInstruction: hookSysInstruction,
      input: hookInput,
      thinkingLevel: "low",
      fallbackThinkingLevel: "minimal",
      timeoutMs: 5e4,
      fallbackTimeoutMs: 25e3,
      responseFormat: hookFormat
    });
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    if (rawMsg.includes("INVALID_JSON") || rawMsg.includes("AI_RESPONSE_EMPTY")) {
      return {
        status: 502,
        body: {
          error: "Respons Gemini kosong atau format JSON tidak valid saat membuat hook. Silakan klik ulang.",
          latencyMs: Date.now() - t0
        }
      };
    }
    throw err;
  }
  const parsed = routedHook.data;
  const cleanScored = Array.isArray(parsed.scoredHooks) ? parsed.scoredHooks.map((item) => {
    const text = scrubServerText(String(item?.text ?? ""), bannedList);
    if (text.length < 4) return null;
    const scoreNum = Number(item?.score);
    return {
      text,
      angle: String(item?.angle ?? "Viral Hook").trim().slice(0, 32),
      score: Number.isFinite(scoreNum) ? Math.max(20, Math.min(99, Math.round(scoreNum))) : 80
    };
  }).filter((x) => Boolean(x)).slice(0, 4) : [];
  const cleanHooks = cleanScored.length > 0 ? cleanScored.map((h) => h.text) : Array.isArray(parsed.hooks) ? parsed.hooks.map((h) => scrubServerText(String(h ?? ""), bannedList)).filter((h) => h.length >= 4).slice(0, 4) : [];
  const cleanCaption = scrubServerText(String(parsed.caption ?? ""), bannedList);
  const cleanTags = normalizeHashtags(parsed.suggestedHashtags, bannedList, 8);
  return {
    status: 200,
    body: {
      hooks: cleanHooks,
      ...cleanScored.length > 0 ? { scoredHooks: cleanScored } : {},
      caption: cleanCaption,
      suggestedHashtags: cleanTags,
      modelUsed: routedHook.aiMeta.modelUsed,
      usedFallback: routedHook.aiMeta.usedFallback,
      latencyMs: routedHook.aiMeta.latencyMs,
      aiMeta: routedHook.aiMeta
    }
  };
}
async function handleAnalyzeBrief(rawBody) {
  const t0 = Date.now();
  const body = rawBody ?? {};
  const {
    brief,
    transcript,
    audioBase64,
    audioMimeType,
    durationSeconds,
    niche,
    sourceTitle,
    subtitleOnly
  } = body ?? {};
  if (!brief || typeof brief !== "object") {
    return { status: 400, body: { error: "Data brief wajib diisi." } };
  }
  const briefObj = brief;
  const hasTranscript = typeof transcript === "string" && transcript.trim().length >= 10;
  const hasAudio = typeof audioBase64 === "string" && audioBase64.length > 100;
  const isSubtitleOnly = Boolean(subtitleOnly) && hasAudio && !hasTranscript;
  if (!hasTranscript && !hasAudio) {
    return {
      status: 400,
      body: {
        error: "Tempel transkrip dialog atau gunakan audio video agar Gemini AI bisa menyusun hook, caption, dan subtitle."
      }
    };
  }
  if (hasAudio && audioBase64.length > MAX_AUDIO_BASE64_BYTES) {
    return {
      status: 413,
      body: {
        error: "Ukuran audio terlalu besar untuk batas serverless Vercel (4.5 MB). Potong klip lebih singkat."
      }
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
  const audioBlock = hasAudio ? {
    type: "audio",
    mime_type: typeof audioMimeType === "string" && audioMimeType.startsWith("audio/") ? audioMimeType : "audio/wav",
    data: audioBase64
  } : null;
  const isFatalAuthOrQuotaError = (err) => {
    const msg = err instanceof Error ? err.message : String(err);
    return msg.includes("GEMINI_API_KEY") || msg.includes("API_KEY") || msg.includes("PERMISSION_DENIED") || msg.includes("403");
  };
  if (isSubtitleOnly && audioBlock) {
    const castBareNames = extractCastBareNames(briefObj.castList, 15);
    const subSysInstruction = `Kamu transkriber & time-aligner subtitle profesional Indonesia untuk TikTok/Reels (film, podcast, komedi, reaksi, gaming, affiliate, edukasi).
Tugas: transkripsikan SELURUH dialog/ucapan Bahasa Indonesia nyata dari audio menjadi frasa subtitle pendek gaya viral.
Aturan ketat ANTI-HALUSINASI:
- Pecah 2\u20134 kata per baris (JANGAN pecah 1 kata terus-menerus kecuali memang teriakan/panggilan berdiri sendiri seperti "Hati-hati!" atau "Halo!").
- Timestamp detik presisi (start, end) dalam rentang 0 sampai ${maxDuration.toFixed(1)} detik.
- Gunakan ejaan Bahasa Indonesia alami & spasi normal antar kata (JANGAN menggabung kata!).
- DENGARKAN dengan teliti panggilan nama/teriakan tokoh di balik musik latar. Gunakan ejaan resmi dari daftar tokoh HANYA jika benar-benar terdengar cocok.
- JANGAN menulis keterangan non-ucapan seperti [tawa], [musik], [sfx], (tertawa), atau suku kata terpotong yang tidak jelas! Lewati suara tawa/desahan/musik saja.
- MUTLAK JANGAN mengarang kalimat pengisi (contoh salah: menebak "Halo. Kamu di..." atau "Ibu..." dari nada telepon/musik padahal tidak diucapkan!). Lebih baik sedikit tapi 100% akurat daripada mengarang!
- Pastikan setiap baris berurutan secara kronologis tanpa tumpang tindih (prev.end <= next.start).
- Isi highlightWord dengan 1 kata paling berdampak di baris tersebut (bukan kata sambung seperti "yang", "dan", "di").
- Kembalikan [] HANYA jika audio benar-benar musik instrumental murni, tawa saja, atau hening tanpa ucapan manusia.`;
    const subFormat = {
      type: "text",
      mime_type: "application/json",
      schema: {
        type: "object",
        properties: {
          subtitles: {
            type: "array",
            items: {
              type: "object",
              properties: {
                start: { type: "number" },
                end: { type: "number" },
                text: { type: "string" },
                highlightWord: { type: "string" }
              },
              required: ["start", "end", "text"]
            }
          }
        },
        required: ["subtitles"]
      }
    };
    const applyCastFix = (rows) => castBareNames.length === 0 ? rows : rows.map((r) => ({
      ...r,
      text: correctCastNamesInText(r.text, castBareNames),
      ...r.highlightWord ? { highlightWord: correctCastNamesInText(r.highlightWord, castBareNames) } : {}
    }));
    const deadlineMs = t0 + VERCEL_SAFE_BUDGET_MS;
    let verbatimTranscript = "";
    let usedTranscribeStage = false;
    let firstErr = null;
    let fallbackReason;
    if (!isModelRateLimited(TRANSCRIBE_MODEL)) {
      try {
        const tier1Timeout = Math.min(18e3, remainingMs(deadlineMs));
        if (tier1Timeout >= 4e3) {
          const audioAi = getAudioGeminiClient();
          const transcribeHint = castList.length ? `Transkripsikan seluruh ucapan Bahasa Indonesia secara verbatim (termasuk panggilan/teriakan di balik musik latar). Nama tokoh resmi: ${castList.join(", ")}. Jika TIDAK ada ucapan manusia (hanya hening atau musik), kembalikan kosong.` : "Transkripsikan seluruh ucapan Bahasa Indonesia secara verbatim (termasuk panggilan/teriakan di balik musik latar). Jika TIDAK ada ucapan manusia (hanya hening atau musik), kembalikan kosong.";
          const txRes = await withTimeout(
            audioAi.interactions.create(
              {
                model: TRANSCRIBE_MODEL,
                input: [audioBlock, { type: "text", text: transcribeHint }],
                store: false
              },
              { maxRetries: 0, timeout: tier1Timeout }
            ),
            tier1Timeout
          );
          const txText = (txRes.output_text ?? "").trim();
          const isNoSpeechMarker = !txText || txText.length < 2 || /^(no speech|tidak ada ucapan|musik saja|silence|\[music\]|\(music\)|\[musik\]|instrumental|hening|\.+|\-+)$/i.test(
            txText
          );
          if (!isNoSpeechMarker) {
            verbatimTranscript = correctCastNamesInText(txText.slice(0, 8e3), castBareNames);
            usedTranscribeStage = true;
          }
        }
      } catch (err) {
        if (isFatalAuthOrQuotaError(err)) throw err;
        if (classifyAIError(err) === "rate_limit") {
          markModelRateLimited(TRANSCRIBE_MODEL, 45e3);
        }
        firstErr = err;
        fallbackReason = err instanceof Error ? err.message.slice(0, 60) : "transcribe_error";
      }
    }
    let normalizedSubs = [];
    let modelUsed = usedTranscribeStage ? `${TRANSCRIBE_MODEL}+${PRO_MODEL}` : PRO_MODEL;
    let proOrFastSucceeded = false;
    let usedFallbackModel = false;
    const tier2Timeout = Math.min(6e4, remainingMs(deadlineMs));
    if (isModelRateLimited(PRO_MODEL)) {
      fallbackReason = `rate_limit_cooldown (${PRO_MODEL})`;
    } else if (tier2Timeout >= 1e4) {
      const proPrompt = `Durasi klip audio: ${maxDuration.toFixed(1)} detik.
Mode: ${String(briefObj.mode || niche || "universal")}
${castList.length ? `Daftar nama tokoh/istilah resmi (gunakan ejaan tepat bila terdengar): ${castList.join(", ")}` : ""}
${verbatimTranscript ? `TRANSKRIP REFERENSI VERBATIM (pastikan tidak ada kalimat yang terlewat, namun tetap prioritaskan apa yang benar-benar terdengar di audio):
"""
${verbatimTranscript}
"""
Transkripsikan SELURUH ucapan Bahasa Indonesia di audio terlampir kata demi kata (termasuk teriakan/panggilan nama di balik musik latar!) menjadi frasa subtitle 2\u20134 kata dengan timestamp start/end akurat (0..${maxDuration.toFixed(1)} dtk).` : `Transkripsikan SELURUH ucapan Bahasa Indonesia di audio terlampir kata demi kata (termasuk teriakan/panggilan nama di balik musik latar dan akhir kalimat!) menjadi frasa subtitle 2\u20134 kata dengan timestamp start/end akurat (0..${maxDuration.toFixed(1)} dtk). Jika benar-benar musik/hening saja, kembalikan [].`}`;
      try {
        const proRes = await withTimeout(
          ai.interactions.create(
            {
              model: PRO_MODEL,
              system_instruction: subSysInstruction,
              input: [audioBlock, { type: "text", text: proPrompt }],
              generation_config: { thinking_level: "low" },
              store: false,
              response_format: subFormat
            },
            { maxRetries: 0, timeout: tier2Timeout }
          ),
          tier2Timeout
        );
        const proText = proRes.output_text ?? "";
        if (proText.trim()) {
          const parsedPro = tryParseJsonObject(proText);
          if (parsedPro.ok) {
            proOrFastSucceeded = true;
            normalizedSubs = applyCastFix(
              normalizeSubtitleRows(parsedPro.value.subtitles, maxDuration, bannedWords)
            );
          } else {
            fallbackReason = "invalid_json";
          }
        } else {
          fallbackReason = "empty_response";
        }
      } catch (err) {
        if (isFatalAuthOrQuotaError(err)) throw err;
        if (classifyAIError(err) === "rate_limit") {
          markModelRateLimited(PRO_MODEL, 6e4);
        }
        if (!firstErr) firstErr = err;
        fallbackReason = err instanceof Error ? err.message.slice(0, 60) : "pro_error";
        normalizedSubs = [];
      }
    }
    if (normalizedSubs.length === 0) {
      const tier3Timeout = Math.min(25e3, remainingMs(deadlineMs));
      if (tier3Timeout >= 6e3) {
        usedFallbackModel = true;
        modelUsed = usedTranscribeStage ? `${TRANSCRIBE_MODEL}+${FAST_MODEL}` : FAST_MODEL;
        const fastPrompt = `Durasi klip audio: ${maxDuration.toFixed(1)} detik.
Mode: ${String(briefObj.mode || niche || "universal")}
${castList.length ? `Ejaan nama tokoh/istilah resmi: ${castList.join(", ")}` : ""}
${verbatimTranscript ? `TRANSKRIP VERBATIM (ACUAN WAJIB \u2014 JANGAN BUANG KATA, PECAH JADI FRASA 2\u20134 KATA & BERI TIMESTAMP):
"""
${verbatimTranscript}
"""
Cocokkan seluruh kata di atas ke suara audio terlampir dengan timestamp start/end (0..${maxDuration.toFixed(1)} dtk). Perbaiki ejaan nama tokoh bila cocok dengan daftar resmi.` : `Transkripsikan HANYA ucapan manusia nyata dalam audio terlampir menjadi frasa 2\u20134 kata dengan timestamp start/end (0..${maxDuration.toFixed(1)} dtk). Jika hening/musik saja, kembalikan [].`}`;
        try {
          const fastRes = await withTimeout(
            ai.interactions.create(
              {
                model: FAST_MODEL,
                system_instruction: subSysInstruction,
                input: [audioBlock, { type: "text", text: fastPrompt }],
                generation_config: { thinking_level: "low" },
                store: false,
                response_format: subFormat
              },
              { maxRetries: 1, timeout: tier3Timeout }
            ),
            tier3Timeout
          );
          const fastText = fastRes.output_text ?? "";
          if (fastText.trim()) {
            const parsedFast = tryParseJsonObject(fastText);
            if (parsedFast.ok) {
              proOrFastSucceeded = true;
              normalizedSubs = applyCastFix(
                normalizeSubtitleRows(parsedFast.value.subtitles, maxDuration, bannedWords)
              );
            } else if (!fallbackReason) {
              fallbackReason = "invalid_json";
            }
          }
        } catch (err) {
          if (isFatalAuthOrQuotaError(err)) throw err;
          if (!firstErr) firstErr = err;
          if (!fallbackReason) {
            fallbackReason = err instanceof Error ? err.message.slice(0, 60) : "fast_align_error";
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
          fallbackReason = fallbackReason ?? "uniform_phrase_rebuild";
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
        fallbackReason = "uniform_phrase_rebuild";
      }
    }
    const totalLatencyMs = Date.now() - t0;
    return {
      status: 200,
      body: {
        summary: normalizedSubs.length > 0 ? `${normalizedSubs.length} baris subtitle diekstrak.` : "",
        subtitles: normalizedSubs,
        clips: [
          {
            title: String(sourceTitle || "Klip"),
            startTime: 0,
            endTime: Number(maxDuration.toFixed(2)),
            hookText: "",
            caption: "",
            hashtags: [],
            subtitles: normalizedSubs
          }
        ],
        modelUsed,
        usedTranscribeStage,
        latencyMs: totalLatencyMs,
        aiMeta: {
          provider: "gemini",
          task: "transcript_extraction",
          modelUsed,
          method: "audio_transcript",
          latencyMs: totalLatencyMs,
          usedFallback: usedFallbackModel,
          ...usedFallbackModel && fallbackReason ? { fallbackReason } : {}
        }
      }
    };
  }
  const systemInstruction = `Kamu editor video vertikal profesional untuk semua niche clipping Indonesia (podcast, reaksi, film, gaming, affiliate, edukasi).
Aturan ketat:
- Durasi target ${minClip}-${maxClip} detik (maks total sumber ${Math.round(maxDuration)} detik${maxHookPct > 0 ? `, hook luar maks ${maxHookPct}%` : ""}).
- Hook pembuka maksimal 9 kata, tajam, dan WAJIB memuat kata kunci wajib di brief bila ditentukan.
- Field subtitles: transkripsikan dialog/ucapan nyata (termasuk panggilan singkat atau dialog di balik musik latar). Pecah per 2\u20134 kata per baris agar ritme cepat gaya TikTok/Reels dengan timestamp detik (start/end) presisi dan tidak melewati ${maxDuration.toFixed(1)} detik. Isi highlightWord dengan 1 kata paling berdampak. Kembalikan [] hanya jika benar-benar tidak ada ucapan sama sekali.
- Masukkan pesan promosi wajib (bila ada), hashtag wajib (${requiredHashtags.join(", ") || "bebas"}) & CTA wajib (${String(briefObj.requiredCta || "bebas")}) di caption.
- Hindari kata/tag terlarang: ${bannedWords.join(", ") || "tidak ada"}.`;
  const promptText = `Campaign: ${String(briefObj.title || "-")}
Mode: ${String(briefObj.mode || niche || "universal")}
Judul: ${String(sourceTitle || "Klip")}
Durasi: ${maxDuration.toFixed(1)}s
Brief: ${String(briefObj.objective || briefObj.rawBrief || "-").slice(0, 2600)}
${masterDirectives ? `
${masterDirectives}` : ""}
${narratives.length ? `Narasi: ${narratives.join(" | ")}` : ""}
${castList.length ? `Cast / Tokoh: ${castList.join(", ")}` : ""}
${hasTranscript ? `
Transkrip / Catatan:
${transcript.trim().slice(0, 12e3)}` : "\nTranskripsikan dialog nyata dari audio terlampir ke subtitle pendek 2\u20134 kata dengan timestamp detik presisi."}`;
  const inputBlocks = [];
  if (audioBlock) inputBlocks.push(audioBlock);
  inputBlocks.push({ type: "text", text: promptText });
  const analyzeFormat = {
    type: "text",
    mime_type: "application/json",
    schema: {
      type: "object",
      properties: {
        summary: { type: "string" },
        clips: {
          type: "array",
          items: {
            type: "object",
            properties: {
              title: { type: "string" },
              startTime: { type: "number" },
              endTime: { type: "number" },
              hookText: { type: "string" },
              caption: { type: "string" },
              hashtags: { type: "array", items: { type: "string" } },
              subtitles: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    start: { type: "number" },
                    end: { type: "number" },
                    text: { type: "string" },
                    highlightWord: { type: "string" }
                  },
                  required: ["start", "end", "text"]
                }
              }
            },
            required: ["title", "hookText", "caption", "hashtags", "subtitles"]
          }
        }
      },
      required: ["summary", "clips"]
    }
  };
  const analyzeDeadlineMs = t0 + 1e5;
  let analyzeModel = hasAudio && !isModelRateLimited(PRO_MODEL) ? PRO_MODEL : FAST_MODEL;
  let rawText = "";
  try {
    const primaryAnalyzeTimeout = hasAudio && analyzeModel === PRO_MODEL ? 6e4 : 35e3;
    const interaction = await withTimeout(
      ai.interactions.create(
        {
          model: analyzeModel,
          system_instruction: systemInstruction,
          input: inputBlocks,
          generation_config: { thinking_level: hasAudio ? "low" : "minimal" },
          store: false,
          response_format: analyzeFormat
        },
        { maxRetries: analyzeModel === PRO_MODEL ? 0 : 1, timeout: primaryAnalyzeTimeout }
      ),
      primaryAnalyzeTimeout
    );
    rawText = interaction.output_text ?? "";
  } catch (err) {
    if (!hasAudio || analyzeModel !== PRO_MODEL || isFatalAuthOrQuotaError(err)) throw err;
    if (classifyAIError(err) === "rate_limit") {
      markModelRateLimited(PRO_MODEL, 6e4);
    }
    rawText = "";
  }
  if (!rawText.trim() && hasAudio) {
    const fbTimeout = Math.min(25e3, remainingMs(analyzeDeadlineMs));
    if (fbTimeout >= 6e3) {
      analyzeModel = FAST_MODEL;
      const fastInteraction = await withTimeout(
        ai.interactions.create(
          {
            model: FAST_MODEL,
            system_instruction: systemInstruction,
            input: inputBlocks,
            generation_config: { thinking_level: "low" },
            store: false,
            response_format: analyzeFormat
          },
          { maxRetries: 1, timeout: fbTimeout }
        ),
        fbTimeout
      );
      rawText = fastInteraction.output_text ?? "";
    }
  }
  if (!rawText.trim()) {
    return { status: 502, body: { error: "Respons Gemini kosong. Silakan coba ulangi." } };
  }
  const parsedRes = tryParseJsonObject(rawText);
  if (!parsedRes.ok) {
    return {
      status: 502,
      body: { error: "Format JSON respons Gemini tidak valid. Silakan ulangi proses analisa." }
    };
  }
  const parsed = parsedRes.value;
  const sanitizedClips = (Array.isArray(parsed.clips) ? parsed.clips : []).map((clip) => ({
    ...clip,
    title: scrubServerText(String(clip.title ?? ""), bannedWords),
    hookText: scrubServerText(String(clip.hookText ?? ""), bannedWords),
    caption: scrubServerText(String(clip.caption ?? ""), bannedWords),
    hashtags: normalizeHashtags(clip.hashtags, bannedWords, 12),
    subtitles: normalizeSubtitleRows(clip.subtitles, maxDuration, bannedWords)
  }));
  return {
    status: 200,
    body: {
      summary: scrubServerText(String(parsed.summary ?? ""), bannedWords),
      clips: sanitizedClips,
      modelUsed: analyzeModel,
      latencyMs: Date.now() - t0
    }
  };
}
function computeTargetViralSec(minD, maxD) {
  const safeMin = Math.max(6, minD || 10);
  const safeMax = Math.max(safeMin, maxD || 60);
  if (safeMax <= 45) return safeMax;
  return Math.min(48, Math.max(safeMin, 36));
}
async function handleScanAssets(rawBody) {
  const body = rawBody ?? {};
  const approxBytes = JSON.stringify(body ?? {}).length;
  if (approxBytes > MAX_SCAN_JSON_BYTES) {
    return {
      status: 413,
      body: {
        error: "Total storyboard gambar terlalu besar untuk batas serverless (4.5 MB). Kurangi jumlah video atau coba ulangi."
      }
    };
  }
  const brief = body?.brief ?? {};
  const transcriptHint = typeof body?.transcriptHint === "string" ? body.transcriptHint.trim().slice(0, 4500) : "";
  const assets = Array.isArray(body?.assets) ? body.assets.slice(0, 12) : [];
  if (assets.length === 0) {
    return { status: 400, body: { error: "Upload minimal 1 video untuk dianalisa AI." } };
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
  const inputBlocks = [];
  const requireBumperEnding = Boolean(brief.requireBumperEnding);
  const requireReactionFootage = Boolean(brief.requireReactionFootage);
  const requireMixingAsset = Boolean(brief.requireMixingAsset);
  const targetAspectRatio = String(brief.aspectRatio || "9:16");
  const hookPctCap = Number(brief.maxHookPercent) || 0;
  const briefHeader = `TUGAS: Kamu adalah Creative Director & Senior Video Editor Universal Indonesia (ahli menangani podcast, wawancara, webinar, edukasi, film/drama, vlog, berita, promosi produk, dokumentasi acara, maupun media sosial).
Kamu diberi STORYBOARD CONTACT SHEET berisi potongan frame BER-TIMESTAMP KUNING (mis. 00:05.2, 00:14.8, 00:23.4) dari SELURUH durasi setiap video yang diupload.
Pilih momen terbaik, paling relevan, paling kuat secara cerita/emosi/informasi \u2014 JANGAN sekadar menaruh semua video mentah utuh tanpa kurasi!
Sesuaikan gaya editing, pacing, transisi, dan audio dengan KARAKTER ASLI materi serta brief pengguna (jangan pakai satu pola yang sama untuk semua genre!).

KONTEKS BRIEF / PROYEK:
Judul: ${String(brief.title || "Bebas")}
Mode: ${String(brief.mode || "universal")}
Rasio Output Target: ${targetAspectRatio}
Tujuan: ${String(brief.objective || brief.rawBrief || "-").slice(0, 12e3)}
Batas durasi brief: ${minDur}\u2013${maxDur} detik (Total bahan mentah: ${totalRawDur.toFixed(1)} dtk)
TARGET DURASI IDEAL: ~${idealTotal} detik (WAJIB <= ${maxDur} detik!)
${hookPctCap > 0 ? `Hook luar maks: ${hookPctCap}%` : "Hook luar: bebas (tidak dibatasi brief)"}
Bumper penutup wajib: ${requireBumperEnding ? "YA (WAJIB ditaruh paling akhir utuh tanpa dipotong)" : "TIDAK (akhiri secara natural sesuai cerita/CTA)"}
Footage reaksi wajib: ${requireReactionFootage ? "YA (sertakan momen reaksi penonton/pembicara bila tersedia)" : "opsional"}
Mixing/penggabungan multi-aset wajib: ${requireMixingAsset ? "YA (gabungkan klip terbaik dari beberapa aset yang tersedia)" : "opsional"}
Cast/Tokoh/Pembicara: ${castList.join(", ") || "-"}
CTA wajib: ${String(brief.requiredCta || "-")}
Hashtag wajib: ${reqHashtags.join(" ") || "-"}
Kata terlarang: ${bannedWords.join(", ") || "-"}
${masterDirectives ? `
=== ATURAN WAJIB BRIEF ===
${masterDirectives}` : ""}
${transcriptHint ? `
KONTEKS DIALOG ASLI (PRIORITAS TINGGI! Potong tepat di awal/akhir kalimat atau poin penting sesuai timestamp di bawah, JANGAN potong tengah kata!):
${transcriptHint}` : ""}

PANDUAN KLASIFIKASI ASSET:
- "bumper": logo akhir, outro, end card, sponsor card${requireBumperEnding ? " (WAJIB taruh paling akhir, orderRank 99)" : " (opsional; taruh di akhir hanya bila sesuai konteks penutup)"}.
- "reaksi": ekspresi penonton/testimoni/orang bicara ke kamera/review/emosi dekat.
- "hook": cuplikan pembuka yang kuat atau pernyataan paling menarik.
- "bloopers": adegan santai/belakang layar/BTS.
- "trailer": potongan adegan utama/presentasi/diskusi/acara.
- "other": klip tidak relevan dengan brief.

ATURAN CUE SHEET (BERLAKU UNIVERSAL UNTUK SEMUA GENRE VIDEO):
1. Baca timestamp kuning pada setiap tile contact sheet${transcriptHint ? " DAN timestamp dialog asli di atas" : ""}! Gunakan startTime & endTime NYATA sesuai detik di masing-masing video (0 <= startTime < endTime <= durasi_dtk).
2. Buat 2\u20137 potongan terstruktur (cueSheet) yang mengikuti SATU alur utuh (isi field "selectedConcept" dan "storyArc"):
   - Cut #1 role="hook" durasi 2.5\u20134.5 detik: pilih pernyataan/momen pembuka paling relevan dan menarik dari seluruh durasi video (tidak harus detik 0.0 bila ada momen kuat di tengah).
   - KOHERENSI VISUAL, RASIO & CERITA:
     \u2022 Utamakan satu video tulang punggung yang utuh dan relevan bila ada; hindari lompatan orientasi mendadak (mis. 9:16 disambung 16:9 tanpa alasan kuat).
     \u2022 Jangan melompat zig-zag antar adegan tanpa benang merah dan hindari pengulangan gag/kalimat identik.
     \u2022 Mulai & akhiri potongan di batas kalimat atau jeda natural (JANGAN memotong tengah kata/poin penting!).
     \u2022 Hindari potongan serpihan super pendek (< 2.5 detik) kecuali memang reaksi/accent yang tajam.
     \u2022 Untuk edukasi/webinar/podcast: utamakan alur Pertanyaan/Masalah -> Penjelasan -> Insight/Kesimpulan. Untuk film/cerita: Setup -> Konflik -> Puncak/Emosi. Untuk promo: Hook -> Manfaat/Demo -> CTA. Untuk acara: Opening -> Momen Puncak -> Recap/Penutup.
   ${requireBumperEnding ? '- Karena brief MEWAJIBKAN bumper akhir: taruh asset kategori "bumper" paling akhir dengan role="bumper", startTime=0, endTime=durasi_dtk utuh (JANGAN DIPOTONG).' : "- Jika tidak ada kewajiban bumper di brief, JANGAN memaksa harus ada bumper; tutup dengan kalimat/momen penutup yang bersih."}
3. Total durasi semua cut cueSheet WAJIB padat (~${idealTotal} dtk bila bahan cukup) dan MUTLAK <= ${maxDur} dtk!
4. Isi "reason" singkat (1 kalimat konkret berdasarkan visual/dialog timestamp) menjelaskan ALASAN KREATIF kenapa momen tersebut dipilih, dan "energy" 1\u20135.
5. Isi "storyArc" (1 kalimat ringkas alur awal -> tengah -> akhir) dan "briefCompliance" (audit aturan penting brief dengan status "met" atau "warning" + alasan singkat!).
6. Zoom: 1.0\u20131.14 (hook/reaksi/puncak bisa 1.05\u20131.12; bumper/slide edukasi/presentasi cukup 1.0).
7. ANTI DUPLIKAT VARIAN: Jika terdapat dua file identik beda rasio (misal vertical vs landscape), pilih satu yang paling sesuai rasio target agar tidak mengulang adegan.

ATURAN HOOK:
- Buat "hookOptions": 3 kalimat hook BERBEDA, MAKS 9 KATA, merujuk isi nyata Cut #1 + konteks utama${hookKeywords.length ? ` \u2014 WAJIB memuat salah satu kata kunci: ${hookKeywords.join(" / ")}!` : "."}
- Hindari kalimat klise kosong ("Jangan lupa", "Nonton sekarang", "Wajib tonton", "Keseruan", "Momen seru").
- "suggestedHook" = pilihan hook terkuat dari "hookOptions".
- "suggestedCaption" = caption natural yang memuat pesan wajib (bila ada), CTA wajib, hashtag wajib, dan bebas kata terlarang.

PENTING LAINNYA:
- Deteksi "hasBakedSubtitles" = true HANYA bila terlihat subtitle dialog terbakar yang berganti-ganti mengikuti ucapan.
- "editDirection": sesuaikan sound design, pacing, dan transisi dengan KARAKTER KONTEN:
  \u2022 Podcast / wawancara / webinar / edukasi / berita -> preset "clean-editorial" atau "hormozi", transisi "crossfade", sfxPack "podcast" atau "subtle", sfxVolume 0.35\u20130.52, cutShake false, bgmDucking true (utamakan kejernihan suara!).
  \u2022 Komedi / reaksi / vlog dinamis -> preset "hormozi" atau "clean-editorial", transisi "slide-left" atau "whip-zoom", sfxPack "comedy" atau "hype", sfxVolume 0.55\u20130.7, bgmDucking true.
  \u2022 Film / drama / dokumenter / storytelling emosional -> preset "cinema-film" atau "drama-noir", transisi "crossfade" atau "film-burn", sfxPack "cinema", sfxVolume 0.50\u20130.68, cutShake false.
  \u2022 Film komedi / ringan / sitcom -> preset "cinema-film" atau "clean-editorial", transisi "crossfade" atau "slide-left" (hindari whip-zoom berlebihan), sfxPack "subtle" atau "cinema", cutShake false.
  \u2022 Gaming / esport / aksi cepat -> preset "gaming-hype", transisi "glitch-rgb" atau "whip-zoom", sfxPack "gaming", sfxVolume 0.7\u20130.8.
  \u2022 Promosi produk / bisnis / UMKM / affiliate -> preset "ugc-affiliate", transisi "slide-left" atau "crossfade", sfxPack "subtle", sfxVolume 0.5\u20130.65.
  \u2022 Isi "directorNote" dengan 1 kalimat Bahasa Indonesia spesifik menjelaskan alasan pilihan gaya, transisi, warna, dan audio untuk materi ini.
- "viralityScore" (0..99) dan "scoreBreakdown" ({ hook, pacing, emotion, clarity } 0..99): estimasi jujur kualitas kreatif internal (bukan jaminan viral).
- "scoredHooks": kembalikan 3 hook terbaik dengan format { text, angle, score }.`;
  inputBlocks.push({ type: "text", text: briefHeader });
  for (let i = 0; i < assets.length; i++) {
    const a = assets[i];
    const stampsText = Array.isArray(a.frameTimestamps) && a.frameTimestamps.length > 0 ? a.frameTimestamps.map((t) => `${Number(t).toFixed(1)}s`).join(", ") : "terlihat di label kuning pada setiap tile";
    const peaksText = Array.isArray(a.audioPeaks) && a.audioPeaks.length > 0 ? a.audioPeaks.slice(0, 5).map((p) => `${Number(p.start).toFixed(1)}\u2013${Number(p.end).toFixed(1)}s (${Math.round(Number(p.score) * 100)}%)`).join(", ") : "tidak tersedia";
    const wNum = Number(a.width) || 0;
    const hNum = Number(a.height) || 0;
    const orientasi = wNum > 0 && hNum > 0 ? hNum > wNum ? "portrait" : wNum > hNum ? "landscape" : "square" : "unknown";
    inputBlocks.push({
      type: "text",
      text: `
=== ASSET #${i + 1} ===
id: ${a.id}
nama_file: ${a.name}
durasi_dtk: ${Number(a.duration).toFixed(1)}
resolusi: ${wNum || "?"}x${hNum || "?"} (${orientasi})
timestamp_storyboard: ${stampsText}
puncak_energi_audio: ${peaksText}`
    });
    if (typeof a.storyboard === "string" && a.storyboard.length > 100) {
      inputBlocks.push({
        type: "image",
        mime_type: "image/jpeg",
        data: a.storyboard.replace(/^data:image\/[a-z]+;base64,/, "")
      });
    } else {
      const frames = Array.isArray(a.frames) ? a.frames.slice(0, 2) : [];
      for (const b64 of frames) {
        if (typeof b64 === "string" && b64.length > 100) {
          inputBlocks.push({
            type: "image",
            mime_type: "image/jpeg",
            data: b64.replace(/^data:image\/[a-z]+;base64,/, "")
          });
        }
      }
    }
  }
  const scanSystemInstruction = "Kamu senior editor video pendek universal Indonesia. Baca timestamp kuning pada storyboard contact sheet DAN dialog ber-timestamp (jika tersedia). Potong tepat pada batas kalimat & poin penting (jangan dump video mentah utuh dan jangan potong tengah kata!), tulis 3 hook tajam non-generik, dan sesuaikan paket edit (warna, transisi, audio, pacing) dengan karakter asli materi. Kembalikan JSON ketat sesuai schema.";
  const scanResponseFormat = {
    type: "text",
    mime_type: "application/json",
    schema: {
      type: "object",
      properties: {
        selectedConcept: { type: "string" },
        storyArc: { type: "string" },
        briefCompliance: {
          type: "array",
          items: {
            type: "object",
            properties: {
              rule: { type: "string" },
              status: { type: "string", enum: ["met", "warning"] },
              note: { type: "string" }
            },
            required: ["rule", "status", "note"]
          }
        },
        overallSummary: { type: "string" },
        suggestedHook: { type: "string" },
        hookOptions: { type: "array", items: { type: "string" } },
        scoredHooks: {
          type: "array",
          items: {
            type: "object",
            properties: {
              text: { type: "string" },
              angle: { type: "string" },
              score: { type: "integer" }
            },
            required: ["text", "angle", "score"]
          }
        },
        viralityScore: { type: "integer" },
        scoreBreakdown: {
          type: "object",
          properties: {
            hook: { type: "integer" },
            pacing: { type: "integer" },
            emotion: { type: "integer" },
            clarity: { type: "integer" }
          },
          required: ["hook", "pacing", "emotion", "clarity"]
        },
        suggestedCaption: { type: "string" },
        cueSheet: {
          type: "array",
          items: {
            type: "object",
            properties: {
              assetId: { type: "string" },
              startTime: { type: "number" },
              endTime: { type: "number" },
              role: {
                type: "string",
                enum: ["hook", "setup", "reaction", "climax", "cta", "bumper"]
              },
              label: { type: "string" },
              reason: { type: "string" },
              energy: { type: "integer" },
              zoom: { type: "number" }
            },
            required: ["assetId", "startTime", "endTime", "role", "label", "reason", "energy"]
          }
        },
        editDirection: {
          type: "object",
          properties: {
            viralStylePreset: {
              type: "string",
              enum: ["hormozi", "cinema-film", "gaming-hype", "ugc-affiliate", "clean-editorial", "drama-noir"]
            },
            colorGrade: {
              type: "string",
              enum: ["none", "cinema", "punch", "warm-ugc", "noir-drama", "cyber-gaming"]
            },
            transitionStyle: {
              type: "string",
              enum: ["none", "flash-white", "flash-black", "whip-zoom", "crossfade", "glitch-rgb", "slide-left", "film-burn", "zoom-blur"]
            },
            sfxPack: {
              type: "string",
              enum: ["none", "subtle", "hype", "cinema", "gaming", "comedy", "podcast"]
            },
            sfxVolume: { type: "number" },
            bgmDucking: { type: "boolean" },
            showProgressBar: { type: "boolean" },
            progressBarColor: { type: "string" },
            vignetteIntensity: { type: "number" },
            letterboxBars: { type: "boolean" },
            cutShake: { type: "boolean" },
            hookStyle: {
              type: "string",
              enum: ["glass", "accent", "minimal", "impact-bar", "pill-marker", "cinema-stack"]
            },
            hookFont: {
              type: "string",
              enum: ["jakarta", "montserrat", "poppins", "anton", "bebas"]
            },
            captionStyle: {
              type: "string",
              enum: ["bold-pop", "clean-editorial", "box-highlight", "karaoke-amber"]
            },
            subtitleFont: {
              type: "string",
              enum: ["jakarta", "montserrat", "poppins", "anton", "bebas"]
            },
            subtitleUppercase: { type: "boolean" },
            punchZoom: { type: "number" },
            hookDurationSec: { type: "number" },
            directorNote: { type: "string" }
          },
          required: [
            "viralStylePreset",
            "colorGrade",
            "transitionStyle",
            "sfxPack",
            "hookStyle",
            "hookFont",
            "captionStyle",
            "subtitleFont",
            "directorNote"
          ]
        },
        assets: {
          type: "array",
          items: {
            type: "object",
            properties: {
              id: { type: "string" },
              category: {
                type: "string",
                enum: ["hook", "reaksi", "trailer", "bloopers", "bumper", "other"]
              },
              hasBakedSubtitles: { type: "boolean" },
              visualSummary: { type: "string" },
              orderRank: { type: "integer" },
              matchesBrief: { type: "boolean" },
              briefNote: { type: "string" }
            },
            required: [
              "id",
              "category",
              "hasBakedSubtitles",
              "visualSummary",
              "orderRank",
              "matchesBrief"
            ]
          }
        }
      },
      required: [
        "overallSummary",
        "suggestedHook",
        "hookOptions",
        "suggestedCaption",
        "cueSheet",
        "editDirection",
        "assets"
      ]
    }
  };
  const routedScan = await executeRoutedJsonTask({
    task: "vision_scene_analysis",
    systemInstruction: scanSystemInstruction,
    input: inputBlocks,
    thinkingLevel: "low",
    fallbackThinkingLevel: "low",
    timeoutMs: 65e3,
    fallbackTimeoutMs: 3e4,
    responseFormat: scanResponseFormat
  });
  const sanitized = sanitizeScanResponse(routedScan.data, assets, bannedWords);
  return {
    status: 200,
    body: {
      ...sanitized,
      modelUsed: routedScan.aiMeta.modelUsed,
      usedProModel: routedScan.aiMeta.modelUsed === PRO_MODEL,
      latencyMs: routedScan.aiMeta.latencyMs,
      aiMeta: routedScan.aiMeta
    }
  };
}
async function handleResearchTrends(rawBody) {
  const t0 = Date.now();
  const body = rawBody ?? {};
  const briefTitle = typeof body.briefTitle === "string" ? body.briefTitle.trim() : "";
  const rawBrief = typeof body.rawBrief === "string" ? body.rawBrief.trim().slice(0, 6e3) : "";
  const topicHint = typeof body.topicHint === "string" ? body.topicHint.trim() : "";
  const mode = typeof body.mode === "string" ? body.mode : "universal";
  const castNames = formatCastList(body.castList, 12);
  const bannedWords = extractStringList(body.bannedWords, 30);
  const requiredCta = typeof body.requiredCta === "string" ? body.requiredCta.trim() : "";
  const requiredHashtags = normalizeHashtags(body.requiredHashtags, [], 15);
  if (!briefTitle && !rawBrief && castNames.length === 0 && !topicHint) {
    return {
      status: 400,
      body: {
        error: "Isi judul brief, tempel teks brief, atau sebutkan nama tokoh/topik terlebih dahulu."
      }
    };
  }
  const ai = getGeminiClient();
  const searchPrompt = [
    "Kamu adalah produser kreatif & analis tren TikTok/Reels/Shorts Indonesia kelas atas.",
    "Gunakan pencarian web live untuk mengidentifikasi:",
    "1) Tokoh, artis, kreator, host, film, brand, atau figur publik utama yang disebut atau relevan dari konteks campaign di bawah.",
    "2) Apa yang sedang trending / hangat dibicarakan publik & media sosial Indonesia tentang tokoh/karya/topik tersebut saat ini.",
    "3) Sudut pandang (angle) emosional, fakta mengejutkan, atau kontroversi sehat yang paling memancing retensi 3 detik pertama & komentar.",
    "4) Hindari kata/tag terlarang berikut bila ada: " + (bannedWords.join(", ") || "tidak ada"),
    "",
    `Mode konten: ${mode}`,
    briefTitle ? `Judul Campaign/Topik: ${briefTitle}` : "",
    castNames.length > 0 ? `Daftar Tokoh Awal: ${castNames.join(", ")}` : "",
    topicHint ? `Petunjuk tambahan: ${topicHint}` : "",
    rawBrief ? `Isi Brief:
${rawBrief}` : "",
    "",
    "Tulis ringkasan riset faktual, padat, dan tajam dalam Bahasa Indonesia."
  ].filter(Boolean).join("\n");
  const trendsDeadlineMs = t0 + 1e5;
  const grounded = await withTimeout(
    ai.interactions.create(
      {
        model: PRO_MODEL,
        input: searchPrompt,
        tools: [{ type: "google_search" }],
        store: false
      },
      { maxRetries: 0, timeout: 6e4 }
    ),
    6e4
  );
  const groundedText = (grounded.output_text ?? "").trim();
  if (groundedText.length < 30) {
    throw new Error("GROUNDING_EMPTY");
  }
  const sources = extractCitationSources(grounded);
  const structInteraction = await withTimeout(
    ai.interactions.create(
      {
        model: FAST_MODEL,
        system_instruction: "Kamu adalah Clipper Pro Indonesia & Creative Director. Ubah hasil riset web live menjadi rencana hook, gaya edit, dan caption viral dalam JSON valid. Hook wajib pendek (maks 12 kata), nampol di 3 detik pertama, berbasis fakta riset, dan bebas kata terlarang. Jangan mengarang fakta di luar hasil riset.",
        input: [
          `Mode: ${mode}`,
          `Brief: ${briefTitle}`,
          `CTA wajib: ${requiredCta || "-"}`,
          `Hashtag wajib: ${requiredHashtags.join(" ") || "-"}`,
          `Kata terlarang: ${bannedWords.join(", ") || "-"}`,
          "",
          "HASIL RISET LIVE:",
          groundedText.slice(0, 7500)
        ].join("\n"),
        generation_config: { thinking_level: "minimal" },
        store: false,
        response_format: {
          type: "text",
          mime_type: "application/json",
          schema: {
            type: "object",
            properties: {
              researchSummary: { type: "string" },
              detectedFigures: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    name: { type: "string" },
                    role: { type: "string" },
                    trendAngle: { type: "string" }
                  },
                  required: ["name", "role", "trendAngle"]
                }
              },
              trendingTopics: { type: "array", items: { type: "string" } },
              viralHooks: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    text: { type: "string" },
                    angle: { type: "string" },
                    score: { type: "integer" }
                  },
                  required: ["text", "angle", "score"]
                }
              },
              bestHook: { type: "string" },
              recommendedPreset: {
                type: "string",
                enum: ["hormozi", "cinema-film", "gaming-hype", "ugc-affiliate", "clean-editorial", "drama-noir"]
              },
              directorNote: { type: "string" },
              captionIdea: { type: "string" },
              suggestedHashtags: { type: "array", items: { type: "string" } }
            },
            required: [
              "researchSummary",
              "detectedFigures",
              "trendingTopics",
              "viralHooks",
              "bestHook",
              "recommendedPreset",
              "directorNote",
              "captionIdea",
              "suggestedHashtags"
            ]
          }
        }
      },
      { maxRetries: 1, timeout: Math.min(25e3, Math.max(8e3, remainingMs(trendsDeadlineMs))) }
    ),
    Math.min(25e3, Math.max(8e3, remainingMs(trendsDeadlineMs)))
  );
  const parsedTrend = tryParseJsonObject(structInteraction.output_text ?? "");
  const parsed = parsedTrend.ok ? parsedTrend.value : {};
  const cleanHooks = (parsed.viralHooks ?? []).map((h) => ({
    text: scrubServerText(String(h.text || ""), bannedWords),
    angle: String(h.angle || "Curiosity Gap"),
    score: Math.max(60, Math.min(99, Number(h.score) || 85))
  })).filter((h) => h.text.length > 0).slice(0, 5);
  const safePreset = parsed.recommendedPreset && ALLOWED_PRESETS.has(parsed.recommendedPreset) ? parsed.recommendedPreset : "hormozi";
  return {
    status: 200,
    body: {
      briefId: body.briefId,
      researchSummary: scrubServerText(parsed.researchSummary || groundedText.slice(0, 260), bannedWords),
      detectedFigures: (parsed.detectedFigures ?? []).slice(0, 6),
      trendingTopics: (parsed.trendingTopics ?? []).slice(0, 5),
      viralHooks: cleanHooks,
      bestHook: scrubServerText(parsed.bestHook || cleanHooks[0]?.text || "", bannedWords),
      recommendedPreset: safePreset,
      directorNote: scrubServerText(parsed.directorNote || "", bannedWords),
      captionIdea: scrubServerText(parsed.captionIdea || "", bannedWords),
      suggestedHashtags: normalizeHashtags(parsed.suggestedHashtags, bannedWords, 8),
      sources,
      searchGrounded: sources.length > 0,
      modelUsed: `${PRO_MODEL} + google_search`,
      searchedAt: Date.now(),
      latencyMs: Date.now() - t0
    }
  };
}
async function handleCritiqueRender(rawBody) {
  const body = rawBody ?? {};
  const critiqueBytes = JSON.stringify(body ?? {}).length;
  if (critiqueBytes > MAX_CRITIQUE_JSON_BYTES) {
    return {
      status: 413,
      body: { error: "Ukuran frame inspeksi terlalu besar untuk batas Vercel (4.5 MB)." }
    };
  }
  const frames = Array.isArray(body.framesBase64) ? body.framesBase64.filter((f) => typeof f === "string" && f.length > 100).slice(0, 8) : [];
  if (frames.length === 0) {
    return { status: 400, body: { error: "Minimal 1 frame hasil render diperlukan untuk inspeksi visual." } };
  }
  const inputBlocks = [
    {
      type: "text",
      text: [
        "TUGAS: Kamu adalah Senior Video QC Inspector untuk video pendek vertikal (TikTok/Reels/Shorts).",
        "Periksa frame AKTUAL hasil render yang dilampirkan. Laporkan HANYA masalah yang benar-benar tampak pada gambar (jangan mengarang!).",
        `Ringkasan Brief: ${String(body.briefSummary || "-").slice(0, 1200)}`,
        `Hook Pembuka: ${String(body.hookText || "-").slice(0, 240)}`,
        `Caption: ${String(body.caption || "-").slice(0, 400)}`,
        `Durasi Render: ${Number(body.durationSec || 0).toFixed(1)} detik`,
        "",
        "Evaluasi maksimal 5 temuan nyata (pembingkaian wajah/subjek terpotong, subtitle menumpuk/sulit dibaca, kontras/warna gelap/overexposed, layar hitam, atau ending kurang jelas)."
      ].join("\n")
    }
  ];
  for (const frame of frames) {
    inputBlocks.push({
      type: "image",
      mime_type: "image/jpeg",
      data: frame.replace(/^data:image\/[a-z]+;base64,/, "")
    });
  }
  const routedCritique = await executeRoutedJsonTask({
    task: "render_critique",
    systemInstruction: "Kamu inspektor QC video profesional. Nilailah frame hasil render secara jujur dan objektif dalam Bahasa Indonesia. Kembalikan JSON ketat sesuai schema.",
    input: inputBlocks,
    thinkingLevel: "low",
    fallbackThinkingLevel: "low",
    timeoutMs: 35e3,
    fallbackTimeoutMs: 55e3,
    responseFormat: {
      type: "text",
      mime_type: "application/json",
      schema: {
        type: "object",
        properties: {
          findings: {
            type: "array",
            items: {
              type: "object",
              properties: {
                status: { type: "string", enum: ["PASS", "WARNING", "FAIL"] },
                severity: { type: "string", enum: ["critical", "major", "minor", "info"] },
                category: {
                  type: "string",
                  enum: [
                    "opening_hook",
                    "subtitle_readability",
                    "visual_framing",
                    "color_consistency",
                    "ending_quality",
                    "technical_integrity"
                  ]
                },
                evidence: { type: "string" },
                explanation: { type: "string" },
                suggestedCorrection: { type: "string" },
                confidence: { type: "number" }
              },
              required: ["status", "severity", "category", "evidence", "explanation", "suggestedCorrection", "confidence"]
            }
          }
        },
        required: ["findings"]
      }
    }
  });
  const safeFindings = (Array.isArray(routedCritique.data.findings) ? routedCritique.data.findings : []).slice(0, 6).map((f) => ({
    status: f.status === "FAIL" || f.status === "WARNING" || f.status === "PASS" ? f.status : "WARNING",
    severity: f.severity === "critical" || f.severity === "major" || f.severity === "minor" || f.severity === "info" ? f.severity : "minor",
    category: typeof f.category === "string" && [
      "opening_hook",
      "subtitle_readability",
      "visual_framing",
      "color_consistency",
      "ending_quality",
      "technical_integrity"
    ].includes(f.category) ? f.category : "visual_framing",
    evidence: String(f.evidence || "").slice(0, 260),
    explanation: String(f.explanation || "").slice(0, 320),
    suggestedCorrection: String(f.suggestedCorrection || "").slice(0, 260),
    confidence: Math.max(0.2, Math.min(1, Number(f.confidence) || 0.7))
  })).filter((f) => f.explanation.length > 0);
  return {
    status: 200,
    body: {
      findings: safeFindings,
      modelUsed: routedCritique.aiMeta.modelUsed,
      framesInspected: frames.length,
      latencyMs: routedCritique.aiMeta.latencyMs,
      aiMeta: routedCritique.aiMeta
    }
  };
}

// server.ts
var __filename = fileURLToPath(import.meta.url);
var __dirname = path.dirname(__filename);
var PORT = Number(process.env.PORT) || 3e3;
var isProd = process.env.NODE_ENV === "production";
var app = express();
app.use(express.json({ limit: "16mb" }));
app.use((err, _req, res, next) => {
  if (err?.type === "entity.too.large" || err?.status === 413) {
    res.status(413).json({
      error: "Ukuran audio/data terlalu besar untuk server. Potong durasi klip terlebih dahulu."
    });
    return;
  }
  next(err);
});
app.get("/api/health", (_req, res) => {
  const result = handleHealth("express-node");
  res.status(result.status).json(result.body);
});
function mountHandler(route, handler, context) {
  app.post(route, async (req, res) => {
    try {
      const result = await handler(req.body);
      res.status(result.status).json(result.body);
    } catch (err) {
      const mapped = mapGeminiError(err, context);
      res.status(mapped.status).json({ error: mapped.message });
    }
  });
}
mountHandler("/api/parse-brief", handleParseBrief, "membaca brief");
mountHandler("/api/rewrite-hook", handleRewriteHook, "membuat variasi hook");
mountHandler("/api/analyze-brief", handleAnalyzeBrief, "menganalisis audio/transkrip");
mountHandler("/api/scan-assets", handleScanAssets, "menganalisa storyboard video");
mountHandler("/api/critique-render", handleCritiqueRender, "menginspeksi visual hasil render");
mountHandler("/api/research-trends", handleResearchTrends, "meriset tren live");
async function startServer() {
  if (!isProd) {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa"
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, "dist");
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get("*", (_req, res) => {
        res.sendFile(path.join(distDir, "index.html"));
      });
    }
  }
  app.listen(PORT, "0.0.0.0", () => {
    console.log(`KlipSiap server running at http://localhost:${PORT}`);
  });
}
startServer().catch((err) => {
  console.error("Failed to start server:", err);
  process.exit(1);
});
