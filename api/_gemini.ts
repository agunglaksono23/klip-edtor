import { GoogleGenAI } from '@google/genai';

// Fast zero-thinking model for sub-second hooks, captions & brief parsing
export const FAST_MODEL = 'gemini-3.5-flash-lite';
// Light-reasoning model for audio & deeper transcript clipping
export const CLIP_MODEL = 'gemini-helium';

function readEnv(key: string): string | undefined {
  const proc = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process;
  return proc?.env?.[key];
}

export function isAiConfigured(): boolean {
  const apiKey = readEnv('GEMINI_API_KEY');
  return Boolean(apiKey && apiKey !== 'MY_GEMINI_API_KEY');
}

let cachedClient: GoogleGenAI | null = null;
export function getGeminiClient(): GoogleGenAI {
  const apiKey = readEnv('GEMINI_API_KEY');
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error('GEMINI_API_KEY_MISSING');
  }
  if (!cachedClient) {
    cachedClient = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
  }
  return cachedClient;
}

export function sanitizeJsonText(text: string): string {
  const trimmed = text.trim();
  if (trimmed.startsWith('```')) {
    return trimmed.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  }
  return trimmed;
}

export function mapGeminiError(err: unknown): { status: number; message: string } {
  const raw = err instanceof Error ? err.message : String(err);
  if (raw.includes('GEMINI_API_KEY_MISSING')) {
    return {
      status: 503,
      message:
        'Kunci Gemini API belum diatur. Tambahkan environment variable GEMINI_API_KEY di Vercel / Settings.',
    };
  }
  if (raw.includes('API_KEY_INVALID') || raw.includes('PERMISSION_DENIED') || raw.includes('403')) {
    return {
      status: 403,
      message:
        'Kunci Gemini API tidak valid atau tidak memiliki izin. Periksa kembali nilai GEMINI_API_KEY.',
    };
  }
  if (raw.includes('RESOURCE_EXHAUSTED') || raw.includes('429')) {
    return {
      status: 429,
      message: 'Kuota Gemini API sedang penuh (rate limit). Tunggu beberapa detik lalu coba lagi.',
    };
  }
  return {
    status: 500,
    message: `Gagal menghubungi Gemini API: ${raw.slice(0, 180)}`,
  };
}

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}
