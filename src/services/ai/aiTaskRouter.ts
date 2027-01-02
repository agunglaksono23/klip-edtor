export type ClientAITaskType =
  | 'brief_parsing'
  | 'transcript_extraction'
  | 'vision_scene_analysis'
  | 'story_planning'
  | 'creative_direction'
  | 'copy_generation'
  | 'trend_research'
  | 'render_critique';

export type ClientAIAnalysisMethod =
  | 'text_reasoning'
  | 'storyboard_vision'
  | 'keyframe_vision'
  | 'audio_transcript'
  | 'web_grounded_search'
  | 'local_signal_analysis';

export interface AIUsageRecord {
  recordId: string;
  provider: string;
  task: ClientAITaskType;
  model: string;
  method: ClientAIAnalysisMethod;
  latencyMs: number;
  usedFallback: boolean;
  fallbackReason?: string;
  estimatedInputTokens?: number;
  estimatedOutputTokens?: number;
  stage?: string;
  note?: string;
  timestamp: number;
}

export interface ServerAIHealthSnapshot {
  ok: boolean;
  aiConfigured: boolean;
  runtime?: string;
  models?: {
    director?: string;
    fast?: string;
    transcribe?: string;
  };
  providers?: Array<{
    id: string;
    name: string;
    configured: boolean;
    role: 'primary' | 'fallback' | 'extensible';
    note?: string;
  }>;
  routes?: Record<
    string,
    {
      model: string;
      fallbackModel?: string;
      method: string;
      description: string;
    }
  >;
}

const ANALYSIS_METHOD_LABELS: Record<ClientAIAnalysisMethod, string> = {
  text_reasoning: 'AI Penalaran Teks',
  storyboard_vision: 'AI Vision (Storyboard Contact Sheet + Transkrip)',
  keyframe_vision: 'AI Vision (Sampel Keyframe Render)',
  audio_transcript: 'AI Speech-to-Text (Audio Asli)',
  web_grounded_search: 'AI + Pencarian Web Live (Opsional)',
  local_signal_analysis: 'Analisa Sinyal Lokal (Audio/Visual)',
};

export function getAnalysisMethodLabel(method: ClientAIAnalysisMethod): string {
  return ANALYSIS_METHOD_LABELS[method] ?? 'Analisa Lokal';
}

export function extractAIMetaFromResponse(
  raw: Record<string, unknown> | undefined | null,
  fallbackTask: ClientAITaskType,
  fallbackMethod: ClientAIAnalysisMethod,
  stage?: string
): AIUsageRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const meta = (raw.aiMeta ?? null) as Record<string, unknown> | null;
  const model = String(meta?.modelUsed ?? raw.modelUsed ?? '').trim();
  if (!model) return null;
  return {
    recordId: `ai-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    provider: String(meta?.provider ?? 'gemini'),
    task: (meta?.task as ClientAITaskType) ?? fallbackTask,
    model,
    method: (meta?.method as ClientAIAnalysisMethod) ?? fallbackMethod,
    latencyMs: Number(meta?.latencyMs ?? raw.latencyMs ?? 0) || 0,
    usedFallback: Boolean(meta?.usedFallback),
    ...(meta?.fallbackReason ? { fallbackReason: String(meta.fallbackReason) } : {}),
    estimatedInputTokens:
      typeof meta?.estimatedInputTokens === 'number' ? meta.estimatedInputTokens : undefined,
    estimatedOutputTokens:
      typeof meta?.estimatedOutputTokens === 'number' ? meta.estimatedOutputTokens : undefined,
    stage,
    timestamp: Date.now(),
  };
}

export function summarizeAIUsage(records: AIUsageRecord[]): {
  totalCalls: number;
  fallbackCalls: number;
  totalLatencyMs: number;
  totalEstimatedTokens: number;
  modelsUsed: string[];
  methodsUsed: string[];
} {
  const modelsSet = new Set<string>();
  const methodsSet = new Set<string>();
  let totalLatencyMs = 0;
  let totalEstimatedTokens = 0;
  let fallbackCalls = 0;

  for (const r of records) {
    if (r.model) modelsSet.add(r.model);
    if (r.method) methodsSet.add(getAnalysisMethodLabel(r.method));
    totalLatencyMs += r.latencyMs || 0;
    totalEstimatedTokens += (r.estimatedInputTokens ?? 0) + (r.estimatedOutputTokens ?? 0);
    if (r.usedFallback) fallbackCalls++;
  }

  return {
    totalCalls: records.length,
    fallbackCalls,
    totalLatencyMs,
    totalEstimatedTokens,
    modelsUsed: Array.from(modelsSet),
    methodsUsed: Array.from(methodsSet),
  };
}
