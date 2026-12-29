// server.ts
import "dotenv/config";
import express from "express";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { GoogleGenAI } from "@google/genai";
var __filename = fileURLToPath(import.meta.url);
var __dirname = path.dirname(__filename);
var PORT = Number(process.env.PORT) || 3e3;
var isProd = process.env.NODE_ENV === "production";
var FAST_MODEL = "gemini-3.5-flash-lite";
var CLIP_MODEL = "gemini-helium";
var cachedAiClient = null;
function getGeminiClient() {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === "MY_GEMINI_API_KEY") {
    throw new Error("GEMINI_API_KEY_MISSING");
  }
  if (!cachedAiClient) {
    cachedAiClient = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { "User-Agent": "aistudio-build" } }
    });
  }
  return cachedAiClient;
}
function mapGeminiError(err) {
  const raw = err instanceof Error ? err.message : String(err);
  if (raw.includes("GEMINI_API_KEY_MISSING")) {
    return {
      status: 503,
      message: "Kunci Gemini API belum diatur. Buka panel Settings > Secrets untuk menghubungkan GEMINI_API_KEY."
    };
  }
  if (raw.includes("API_KEY_INVALID") || raw.includes("PERMISSION_DENIED") || raw.includes("403")) {
    return {
      status: 403,
      message: "Kunci Gemini API tidak valid atau tidak memiliki izin. Periksa kembali kunci di Settings > Secrets."
    };
  }
  if (raw.includes("RESOURCE_EXHAUSTED") || raw.includes("429")) {
    return {
      status: 429,
      message: "Kuota Gemini API sedang penuh (rate limit). Tunggu beberapa detik lalu coba lagi."
    };
  }
  return {
    status: 500,
    message: `Gagal menghubungi Gemini API: ${raw.slice(0, 180)}`
  };
}
function sanitizeJsonText(text) {
  const trimmed = text.trim();
  if (trimmed.startsWith("```")) {
    return trimmed.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "").trim();
  }
  return trimmed;
}
var app = express();
app.use(express.json({ limit: "16mb" }));
app.get("/api/health", (_req, res) => {
  res.json({
    ok: true,
    aiConfigured: Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY !== "MY_GEMINI_API_KEY")
  });
});
app.post("/api/parse-brief", async (req, res) => {
  const t0 = Date.now();
  try {
    const { rawBrief } = req.body ?? {};
    if (typeof rawBrief !== "string" || rawBrief.trim().length < 15) {
      res.status(400).json({ error: "Tempel teks panduan brief minimal 15 karakter." });
      return;
    }
    const ai = getGeminiClient();
    const interaction = await ai.interactions.create({
      model: FAST_MODEL,
      system_instruction: "Ekstrak aturan penting dari brief campaign video pendek (Bahasa Indonesia atau Inggris) menjadi JSON ringkas dan akurat. Jangan mengarang aturan yang tidak tertulis di brief. Deteksi mode yang paling cocok: universal, podcast, reaksi, film, gaming, affiliate, atau custom.",
      input: rawBrief.trim().slice(0, 12e3),
      generation_config: {
        thinking_level: "minimal"
      },
      store: false,
      response_format: {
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
            optionalScreenLabel: { type: "string" },
            bannedWords: { type: "array", items: { type: "string" } },
            requireReactionFootage: { type: "boolean" },
            requireMixingAsset: { type: "boolean" },
            requireBumperEnding: { type: "boolean" },
            bumperLabel: { type: "string" },
            recommendedHooks: { type: "array", items: { type: "string" } },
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
    const parsed = JSON.parse(sanitizeJsonText(interaction.output_text ?? "{}"));
    res.json({ ...parsed, latencyMs: Date.now() - t0 });
  } catch (err) {
    const mapped = mapGeminiError(err);
    res.status(mapped.status).json({ error: mapped.message });
  }
});
app.post("/api/rewrite-hook", async (req, res) => {
  const t0 = Date.now();
  try {
    const {
      currentHook,
      clipTitle,
      briefObjective,
      mode,
      platform,
      requiredHashtags,
      requiredCta,
      bannedWords
    } = req.body ?? {};
    if (!clipTitle && !currentHook && !briefObjective) {
      res.status(400).json({ error: "Isi judul klip, hook, atau ringkasan brief terlebih dahulu." });
      return;
    }
    const ai = getGeminiClient();
    const interaction = await ai.interactions.create({
      model: FAST_MODEL,
      system_instruction: "Kamu penulis hook video pendek Indonesia (TikTok, Reels, Shorts) untuk semua jenis konten: podcast, reaksi, film, gaming, affiliate, edukasi. Hasilkan 4 hook pembuka berbeda (tajam, natural, maks 10 kata) dan 1 caption siap posting yang patuh CTA, hashtag, dan larangan.",
      input: `Mode Konten: ${String(mode || "universal")}
Judul Klip: ${String(clipTitle || "-")}
Hook Saat Ini: ${String(currentHook || "-")}
Brief / Konteks: ${String(briefObjective || "-")}
Platform: ${String(platform || "TikTok, Instagram, Shorts")}
Hashtag Wajib: ${Array.isArray(requiredHashtags) && requiredHashtags.length ? requiredHashtags.join(", ") : "-"}
CTA Wajib: ${String(requiredCta || "-")}
Kata Terlarang: ${Array.isArray(bannedWords) && bannedWords.length ? bannedWords.join(", ") : "-"}`,
      generation_config: {
        thinking_level: "minimal"
      },
      store: false,
      response_format: {
        type: "text",
        mime_type: "application/json",
        schema: {
          type: "object",
          properties: {
            hooks: { type: "array", items: { type: "string" } },
            caption: { type: "string" },
            suggestedHashtags: { type: "array", items: { type: "string" } }
          },
          required: ["hooks", "caption"]
        }
      }
    });
    const parsed = JSON.parse(sanitizeJsonText(interaction.output_text ?? "{}"));
    res.json({ ...parsed, latencyMs: Date.now() - t0 });
  } catch (err) {
    const mapped = mapGeminiError(err);
    res.status(mapped.status).json({ error: mapped.message });
  }
});
app.post("/api/analyze-brief", async (req, res) => {
  const t0 = Date.now();
  try {
    const {
      brief,
      transcript,
      audioBase64,
      audioMimeType,
      durationSeconds,
      niche,
      sourceTitle
    } = req.body ?? {};
    if (!brief || typeof brief !== "object") {
      res.status(400).json({ error: "Data brief wajib diisi." });
      return;
    }
    const hasTranscript = typeof transcript === "string" && transcript.trim().length >= 10;
    const hasAudio = typeof audioBase64 === "string" && audioBase64.length > 100;
    if (!hasTranscript && !hasAudio) {
      res.status(400).json({
        error: "Tempel transkrip dialog atau catatan momen agar AI bisa menyusun hook, caption, dan subtitle."
      });
      return;
    }
    const maxDuration = Number(durationSeconds) > 0 ? Math.round(Number(durationSeconds)) : 60;
    const minClip = Math.max(5, Number(brief.minDuration) || 10);
    const maxClip = Math.max(minClip + 5, Number(brief.maxDuration) || 60);
    const requiredHashtags = Array.isArray(brief.requiredHashtags) ? brief.requiredHashtags.filter(Boolean).join(", ") : "";
    const bannedWords = Array.isArray(brief.bannedWords) ? brief.bannedWords.filter(Boolean).join(", ") : "";
    const systemInstruction = `Kamu editor video vertikal profesional untuk semua niche clipping Indonesia (podcast, reaksi, film, gaming, affiliate, edukasi).
Aturan ketat:
- Durasi target ${minClip}-${maxClip} detik (maks total sumber ${maxDuration} detik).
- Hook pembuka maksimal 9 kata, langsung memicu rasa penasaran tanpa clickbait bohong.
- Field subtitles: HANYA isi jika ada transkrip dialog/audio nyata. Jika hanya berisi catatan nama klip tanpa dialog, kembalikan array kosong []. JANGAN mengarang subtitle dan JANGAN pernah menaruh instruksi brief ke dalam subtitle!
- Masukkan hashtag wajib (${requiredHashtags || "bebas"}) & CTA wajib (${brief.requiredCta || "bebas"}) di caption.
- Hindari kata terlarang: ${bannedWords || "tidak ada"}.`;
    const promptText = `Mode: ${String(brief.mode || niche || "universal")}
Judul: ${String(sourceTitle || "Klip")}
Durasi: ${maxDuration}s
Brief: ${String(brief.objective || brief.rawBrief || "-").slice(0, 2e3)}
${hasTranscript ? `
Transkrip / Catatan:
${transcript.trim().slice(0, 1e4)}` : "\nAnalisis dari audio terlampir."}`;
    const inputBlocks = [];
    if (hasAudio) {
      inputBlocks.push({
        type: "audio",
        mime_type: typeof audioMimeType === "string" && audioMimeType.startsWith("audio/") ? audioMimeType : "audio/wav",
        data: audioBase64
      });
    }
    inputBlocks.push({ type: "text", text: promptText });
    const ai = getGeminiClient();
    const interaction = await ai.interactions.create({
      model: hasAudio ? CLIP_MODEL : FAST_MODEL,
      system_instruction: systemInstruction,
      input: inputBlocks,
      generation_config: {
        thinking_level: "minimal"
      },
      store: false,
      response_format: {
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
      }
    });
    const rawText = interaction.output_text ?? "";
    if (!rawText.trim()) {
      res.status(502).json({ error: "Respons AI kosong. Silakan coba ulangi." });
      return;
    }
    const parsed = JSON.parse(sanitizeJsonText(rawText));
    res.json({ ...parsed, latencyMs: Date.now() - t0 });
  } catch (err) {
    const mapped = mapGeminiError(err);
    res.status(mapped.status).json({ error: mapped.message });
  }
});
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
