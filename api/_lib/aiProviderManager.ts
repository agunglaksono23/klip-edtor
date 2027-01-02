import {
  FAST_MODEL,
  getGeminiClient,
  hasGeminiApiKey,
  PRO_MODEL,
  sanitizeJsonText,
  withTimeout,
} from './gemini.js';

export type AITaskType =
  | 'brief_parsing'
  | 'transcript_extraction'
  | 'vision_scene_analysis'
  | 'story_planning'
  | 'creative_direction'
  | 'copy_generation'
  | 'trend_research'
  | 'render_critique';

export type AIAnalysisMethod =
  | 'text_reasoning'
  | 'storyboard_vision'
  | 'keyframe_vision'
  | 'audio_transcript'
  | 'web_grounded_search';

export interface AIUsageTelemetry {
  provider: string;
  task: AITaskType;
  model: string;
  method: AIAnalysisMethod;
  latencyMs: number;
  usedFallback: boolean;
  attempts: number;
  inputApproxChars: number;
  outputApproxChars: number;
  estimatedInputTokens: number;
  estimatedOutputTokens: number;
  ok: boolean;
  errorKind?: 'timeout' | 'rate_limit' | 'auth' | 'invalid_json' | 'empty' | 'provider_error';
  timestamp: number;
}

export interface AITaskRouteSpec {
  task: AITaskType;
  primaryModel: string;
  fallbackModel?: string;
  method: AIAnalysisMethod;
  timeoutMs: number;
  fallbackTimeoutMs?: number;
  thinkingLevel: 'minimal' | 'low' | 'medium';
  description: string;
}

export interface AIProviderInfo {
  id: string;
  name: string;
  configured: boolean;
  role: 'primary' | 'fallback' | 'extensible';
  capabilities: AITaskType[];
  note?: string;
}

export const AI_TASK_ROUTES: Record<AITaskType, AITaskRouteSpec> = {
  brief_parsing: {
    task: 'brief_parsing',
    primaryModel: FAST_MODEL,
    fallbackModel: PRO_MODEL,
    method: 'text_reasoning',
    timeoutMs: 25_000,
    fallbackTimeoutMs: 55_000,
    thinkingLevel: 'low',
    description: 'Ekstraksi aturan, larangan, konsep, dan batasan dari brief pengguna.',
  },
  transcript_extraction: {
    task: 'transcript_extraction',
    primaryModel: PRO_MODEL,
    fallbackModel: FAST_MODEL,
    method: 'audio_transcript',
    timeoutMs: 65_000,
    fallbackTimeoutMs: 25_000,
    thinkingLevel: 'low',
    description: 'Transkripsi audio ucapan asli dengan timestamp per frasa.',
  },
  vision_scene_analysis: {
    task: 'vision_scene_analysis',
    primaryModel: PRO_MODEL,
    fallbackModel: FAST_MODEL,
    method: 'storyboard_vision',
    timeoutMs: 65_000,
    fallbackTimeoutMs: 30_000,
    thinkingLevel: 'low',
    description: 'Analisa storyboard contact sheet ber-timestamp dan konteks dialog untuk memilih momen.',
  },
  story_planning: {
    task: 'story_planning',
    primaryModel: PRO_MODEL,
    fallbackModel: FAST_MODEL,
    method: 'text_reasoning',
    timeoutMs: 60_000,
    fallbackTimeoutMs: 25_000,
    thinkingLevel: 'low',
    description: 'Penyusunan alur cerita dan urutan adegan sesuai karakter materi.',
  },
  creative_direction: {
    task: 'creative_direction',
    primaryModel: PRO_MODEL,
    fallbackModel: FAST_MODEL,
    method: 'text_reasoning',
    timeoutMs: 55_000,
    fallbackTimeoutMs: 25_000,
    thinkingLevel: 'low',
    description: 'Penentuan pacing, transisi, warna, subtitle, dan audio berdasarkan konteks konten.',
  },
  copy_generation: {
    task: 'copy_generation',
    primaryModel: PRO_MODEL,
    fallbackModel: FAST_MODEL,
    method: 'text_reasoning',
    timeoutMs: 50_000,
    fallbackTimeoutMs: 25_000,
    thinkingLevel: 'low',
    description: 'Pembuatan hook pembuka, judul, caption, dan hashtag sesuai brief.',
  },
  trend_research: {
    task: 'trend_research',
    primaryModel: PRO_MODEL,
    fallbackModel: FAST_MODEL,
    method: 'web_grounded_search',
    timeoutMs: 65_000,
    fallbackTimeoutMs: 25_000,
    thinkingLevel: 'minimal',
    description: 'Riset tren opsional berbasis pencarian web real-time (hanya saat diminta pengguna).',
  },
  render_critique: {
    task: 'render_critique',
    primaryModel: FAST_MODEL,
    fallbackModel: PRO_MODEL,
    method: 'keyframe_vision',
    timeoutMs: 35_000,
    fallbackTimeoutMs: 55_000,
    thinkingLevel: 'low',
    description: 'Inspeksi visual sampel keyframe hasil render akhir.',
  },
};

const MAX_TELEMETRY_HISTORY = 120;
const telemetryLog: AIUsageTelemetry[] = [];

export function recordAITelemetry(entry: AIUsageTelemetry): void {
  telemetryLog.push(entry);
  if (telemetryLog.length > MAX_TELEMETRY_HISTORY) {
    telemetryLog.splice(0, telemetryLog.length - MAX_TELEMETRY_HISTORY);
  }
}

export function getAITelemetrySummary(): {
  totalCalls: number;
  succeededCalls: number;
  fallbackCalls: number;
  failedCalls: number;
  avgLatencyMs: number;
  totalEstimatedTokens: number;
  recentCalls: AIUsageTelemetry[];
} {
  const totalCalls = telemetryLog.length;
  if (totalCalls === 0) {
    return {
      totalCalls: 0,
      succeededCalls: 0,
      fallbackCalls: 0,
      failedCalls: 0,
      avgLatencyMs: 0,
      totalEstimatedTokens: 0,
      recentCalls: [],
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
    recentCalls: telemetryLog.slice(-15),
  };
}

export function clearAITelemetry(): void {
  telemetryLog.length = 0;
}

const modelRateLimitUntil = new Map<string, number>();

export function markModelRateLimited(model: string, cooldownMs = 60_000): void {
  if (!model) return;
  const until = Date.now() + Math.max(5_000, cooldownMs);
  const prev = modelRateLimitUntil.get(model) ?? 0;
  if (until > prev) {
    modelRateLimitUntil.set(model, until);
  }
}

export function isModelRateLimited(model: string): boolean {
  const until = modelRateLimitUntil.get(model);
  if (!until) return false;
  if (Date.now() >= until) {
    modelRateLimitUntil.delete(model);
    return false;
  }
  return true;
}

export function clearModelRateLimitCooldowns(): void {
  modelRateLimitUntil.clear();
}

export function listConfiguredProviders(): AIProviderInfo[] {
  const geminiReady = hasGeminiApiKey();
  return [
    {
      id: 'gemini',
      name: 'Google Gemini (Server-Side)',
      configured: geminiReady,
      role: 'primary',
      capabilities: [
        'brief_parsing',
        'transcript_extraction',
        'vision_scene_analysis',
        'story_planning',
        'creative_direction',
        'copy_generation',
        'trend_research',
        'render_critique',
      ],
      note: geminiReady
        ? 'API key terpasang di server. Kunci tidak pernah dikirim ke browser.'
        : 'GEMINI_API_KEY belum terpasang di environment server — sistem akan menggunakan mode lokal deterministik.',
    },
    {
      id: 'local-deterministic',
      name: 'Engine Lokal Deterministik',
      configured: true,
      role: 'fallback',
      capabilities: ['brief_parsing', 'story_planning', 'creative_direction'],
      note: 'Aktif otomatis saat AI tidak tersedia atau gagal. Tidak mengklaim analisa semantik AI.',
    },
  ];
}

export function getPublicRoutingSnapshot(): {
  providers: AIProviderInfo[];
  routes: Record<AITaskType, { model: string; fallbackModel?: string; method: AIAnalysisMethod; description: string }>;
  usage: ReturnType<typeof getAITelemetrySummary>;
} {
  const routes = {} as Record<
    AITaskType,
    { model: string; fallbackModel?: string; method: AIAnalysisMethod; description: string }
  >;
  for (const key of Object.keys(AI_TASK_ROUTES) as AITaskType[]) {
    const r = AI_TASK_ROUTES[key];
    routes[key] = {
      model: r.primaryModel,
      fallbackModel: r.fallbackModel,
      method: r.method,
      description: r.description,
    };
  }
  return {
    providers: listConfiguredProviders(),
    routes,
    usage: getAITelemetrySummary(),
  };
}

export function classifyAIError(err: unknown): NonNullable<AIUsageTelemetry['errorKind']> {
  const raw = err instanceof Error ? err.message : String(err);
  const statusObj = err as { status?: unknown; code?: unknown } | null;
  const errStatus = Number(statusObj?.status ?? statusObj?.code);
  const lower = raw.toLowerCase();
  if (raw.includes('AI_TIMEOUT') || lower.includes('timeout') || lower.includes('deadline exceeded') || errStatus === 504) {
    return 'timeout';
  }
  if (raw.includes('429') || raw.includes('RESOURCE_EXHAUSTED') || lower.includes('rate limit') || errStatus === 429) {
    return 'rate_limit';
  }
  if (raw.includes('API_KEY') || raw.includes('PERMISSION_DENIED') || raw.includes('403') || errStatus === 401 || errStatus === 403) {
    return 'auth';
  }
  if (raw.includes('EMPTY')) return 'empty';
  if (raw.includes('INVALID_JSON') || raw.includes('JSON') || raw.includes('Unexpected token')) return 'invalid_json';
  return 'provider_error';
}

export function isFatalAIAuthOrQuotaError(err: unknown): boolean {
  const kind = classifyAIError(err);
  return kind === 'auth';
}

export function estimateApproxChars(input: unknown): number {
  if (typeof input === 'string') return input.length;
  if (Array.isArray(input)) {
    return input.reduce((sum, item) => {
      if (typeof item === 'string') return sum + item.length;
      if (item && typeof item === 'object') {
        const o = item as { text?: string; data?: string };
        if (typeof o.text === 'string') return sum + o.text.length;
        // Image/audio base64 payloads carry higher token cost; approximate conservatively
        if (typeof o.data === 'string') return sum + Math.min(2400, Math.round(o.data.length / 800));
      }
      return sum + 120;
    }, 0);
  }
  return 0;
}

export function tryParseJsonObject<T = Record<string, unknown>>(rawText: string): {
  ok: true;
  value: T;
} | {
  ok: false;
  error: string;
} {
  const cleaned = sanitizeJsonText(rawText);
  if (!cleaned.trim()) {
    return { ok: false, error: 'Respons JSON kosong.' };
  }
  try {
    const parsed = JSON.parse(cleaned) as T;
    if (parsed === null || typeof parsed !== 'object') {
      return { ok: false, error: 'Respons bukan objek JSON valid.' };
    }
    return { ok: true, value: parsed };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Gagal parsing JSON respons AI.',
    };
  }
}

export interface RoutedJsonCallOptions {
  task: AITaskType;
  systemInstruction: string;
  input: unknown;
  responseFormat: {
    type: 'text';
    mime_type: 'application/json';
    schema: Record<string, unknown>;
  };
  thinkingLevel?: 'minimal' | 'low' | 'medium';
  fallbackThinkingLevel?: 'minimal' | 'low' | 'medium';
  timeoutMs?: number;
  fallbackTimeoutMs?: number;
  /** Optional custom invoker for unit testing routing/fallback without hitting live Gemini. */
  invokeModel?: (args: {
    model: string;
    systemInstruction: string;
    input: unknown;
    thinkingLevel: 'minimal' | 'low' | 'medium';
    responseFormat: RoutedJsonCallOptions['responseFormat'];
    timeoutMs: number;
  }) => Promise<string>;
}

export interface RoutedJsonCallResult<T = Record<string, unknown>> {
  data: T;
  aiMeta: {
    provider: string;
    task: AITaskType;
    modelUsed: string;
    usedFallback: boolean;
    fallbackReason?: string;
    method: AIAnalysisMethod;
    latencyMs: number;
    attempts: number;
    estimatedInputTokens: number;
    estimatedOutputTokens: number;
  };
}

/**
 * Central AI Task Router for structured JSON calls.
 * Handles model selection, timeout, fallback model switching, invalid-JSON recovery,
 * auth error short-circuiting, and honest telemetry recording.
 */
export async function executeRoutedJsonTask<T = Record<string, unknown>>(
  opts: RoutedJsonCallOptions
): Promise<RoutedJsonCallResult<T>> {
  const route = AI_TASK_ROUTES[opts.task];
  const t0 = Date.now();
  const inputApproxChars = estimateApproxChars(opts.input);
  const estimatedInputTokens = Math.max(1, Math.round(inputApproxChars / 4));

  const callModel = async (
    model: string,
    thinkingLevel: 'minimal' | 'low' | 'medium',
    timeoutMs: number,
    isFallback: boolean
  ): Promise<string> => {
    if (opts.invokeModel) {
      return opts.invokeModel({
        model,
        systemInstruction: opts.systemInstruction,
        input: opts.input,
        thinkingLevel,
        responseFormat: opts.responseFormat,
        timeoutMs,
      });
    }
    const ai = getGeminiClient();
    const interaction = await withTimeout(
      ai.interactions.create(
        {
          model,
          system_instruction: opts.systemInstruction,
          input: opts.input as Parameters<typeof ai.interactions.create>[0]['input'],
          generation_config: { thinking_level: thinkingLevel },
          store: false,
          response_format: opts.responseFormat,
        },
        // Prevent SDK default 1-hour backoff loop on HTTP 429 so fallback triggers immediately
        { maxRetries: isFallback ? 1 : 0, timeout: timeoutMs }
      ),
      timeoutMs
    );
    return interaction.output_text ?? '';
  };

  const candidates: Array<{
    model: string;
    thinking: 'minimal' | 'low' | 'medium';
    timeout: number;
    isFallback: boolean;
  }> = [
    {
      model: route.primaryModel,
      thinking: opts.thinkingLevel ?? route.thinkingLevel,
      timeout: opts.timeoutMs ?? route.timeoutMs,
      isFallback: false,
    },
  ];

  if (route.fallbackModel && route.fallbackModel !== route.primaryModel) {
    candidates.push({
      model: route.fallbackModel,
      thinking: opts.fallbackThinkingLevel ?? 'minimal',
      timeout: opts.fallbackTimeoutMs ?? route.fallbackTimeoutMs ?? Math.round((opts.timeoutMs ?? route.timeoutMs) * 0.5),
      isFallback: true,
    });
  }

  let lastError: unknown = null;
  let fallbackReason: string | undefined;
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
        throw new Error('AI_RESPONSE_EMPTY');
      }
      const parsed = tryParseJsonObject<T>(rawText);
      if (!parsed.ok) {
        throw new Error(`INVALID_JSON: ${parsed.error}`);
      }
      const latencyMs = Date.now() - t0;
      const estimatedOutputTokens = Math.max(1, Math.round(rawText.length / 4));
      recordAITelemetry({
        provider: 'gemini',
        task: opts.task,
        model: cand.model,
        method: route.method,
        latencyMs,
        usedFallback: cand.isFallback,
        attempts,
        inputApproxChars,
        outputApproxChars: rawText.length,
        estimatedInputTokens,
        estimatedOutputTokens,
        ok: true,
        timestamp: Date.now(),
      });
      return {
        data: parsed.value,
        aiMeta: {
          provider: 'gemini',
          task: opts.task,
          modelUsed: cand.model,
          usedFallback: cand.isFallback,
          ...(cand.isFallback && fallbackReason ? { fallbackReason } : {}),
          method: route.method,
          latencyMs,
          attempts,
          estimatedInputTokens,
          estimatedOutputTokens,
        },
      };
    } catch (err) {
      lastError = err;
      const kind = classifyAIError(err);
      if (kind === 'rate_limit') {
        markModelRateLimited(cand.model, 60_000);
      }
      if (!cand.isFallback) {
        const msg = err instanceof Error ? err.message : String(err);
        fallbackReason =
          kind === 'provider_error' || kind === 'rate_limit'
            ? `${kind}: ${msg.replace(/\s+/g, ' ').slice(0, 60)}`
            : kind;
      }
      if (isFatalAIAuthOrQuotaError(err)) {
        break;
      }
      // Continue cleanly to fallback model if available
    }
  }

  const latencyMs = Date.now() - t0;
  recordAITelemetry({
    provider: 'gemini',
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
    timestamp: Date.now(),
  });
  throw lastError instanceof Error ? lastError : new Error(String(lastError || 'AI_TASK_FAILED'));
}
