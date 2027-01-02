import type { ProductionErrorInfo, ProductionStageKey } from '../types';

export function throwIfAborted(signal?: AbortSignal, stage: ProductionStageKey = 'ingesting'): void {
  if (signal?.aborted) {
    const err = new Error('Produksi dibatalkan oleh pengguna.');
    err.name = 'AbortError';
    (err as Error & { stage?: ProductionStageKey }).stage = stage;
    throw err;
  }
}

export function classifyProductionError(
  err: unknown,
  stage: ProductionStageKey | 'unknown' = 'unknown'
): ProductionErrorInfo {
  const raw = err instanceof Error ? err.message : String(err ?? 'Unknown error');
  const lower = raw.toLowerCase();

  if (
    (err instanceof Error && err.name === 'AbortError') ||
    lower.includes('dibatalkan') ||
    lower.includes('aborted')
  ) {
    return { code: 'cancelled', message: 'Produksi dibatalkan.', stage, recoverable: true, raw };
  }
  if (lower.includes('429') || lower.includes('quota') || lower.includes('resource_exhausted') || lower.includes('rate limit')) {
    return {
      code: 'quota',
      message: 'Kuota API Gemini sedang penuh (rate limit). Tunggu sebentar lalu coba ulangi.',
      stage,
      recoverable: true,
      raw,
    };
  }
  if (lower.includes('403') || lower.includes('api_key') || lower.includes('permission_denied') || lower.includes('unauthorized')) {
    return {
      code: 'auth',
      message: 'Kunci GEMINI_API_KEY tidak valid atau belum aktif di server.',
      stage,
      recoverable: false,
      raw,
    };
  }
  if (lower.includes('timeout') || lower.includes('504') || lower.includes('waktu proses')) {
    return {
      code: 'timeout',
      message: 'Waktu tunggu respons server/AI habis.',
      stage,
      recoverable: true,
      raw,
    };
  }
  if (lower.includes('fetch') || lower.includes('network') || lower.includes('failed to fetch') || lower.includes('econnreset')) {
    return {
      code: 'network',
      message: 'Koneksi jaringan ke server terputus.',
      stage,
      recoverable: true,
      raw,
    };
  }
  if (lower.includes('json') || lower.includes('unexpected token') || lower.includes('respons')) {
    return {
      code: 'invalid_response',
      message: 'Format respons AI tidak valid.',
      stage,
      recoverable: true,
      raw,
    };
  }
  if (stage === 'rendering' || lower.includes('render') || lower.includes('codec') || lower.includes('encode')) {
    return {
      code: 'render',
      message: raw.slice(0, 220),
      stage,
      recoverable: true,
      raw,
    };
  }
  return {
    code: 'unknown',
    message: raw.slice(0, 220),
    stage,
    recoverable: true,
    raw,
  };
}

/**
 * Executes an async operation with exponential backoff retries ONLY for transient failures.
 * Immediately aborts on AbortError or authentication errors.
 */
export async function withRetryBackoff<T>(
  fn: (attempt: number) => Promise<T>,
  opts: {
    maxRetries?: number;
    baseDelayMs?: number;
    signal?: AbortSignal;
    stage?: ProductionStageKey;
    onRetry?: (attempt: number, info: ProductionErrorInfo) => void;
  } = {}
): Promise<{ value: T; retriesUsed: number }> {
  const maxRetries = Math.max(0, opts.maxRetries ?? 2);
  const baseDelayMs = Math.max(100, opts.baseDelayMs ?? 700);
  let lastError: unknown;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    throwIfAborted(opts.signal, opts.stage ?? 'ingesting');
    try {
      const value = await fn(attempt);
      return { value, retriesUsed: attempt };
    } catch (err) {
      lastError = err;
      const info = classifyProductionError(err, opts.stage ?? 'unknown');
      if (info.code === 'cancelled' || !info.recoverable || info.code === 'auth') {
        throw err;
      }
      if (attempt < maxRetries) {
        opts.onRetry?.(attempt + 1, info);
        const jitter = Math.random() * 180;
        const delayMs = baseDelayMs * Math.pow(2, attempt) + jitter;
        await sleepAbortable(delayMs, opts.signal);
      }
    }
  }
  throw lastError;
}

export function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      const err = new Error('Aborted');
      err.name = 'AbortError';
      reject(err);
      return;
    }
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      cleanup();
      const err = new Error('Aborted');
      err.name = 'AbortError';
      reject(err);
    };
    const cleanup = () => {
      signal?.removeEventListener('abort', onAbort);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Bounded concurrency runner (avoids unbounded Promise.all on large media collections).
 */
export async function runBoundedConcurrency<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
  signal?: AbortSignal
): Promise<R[]> {
  if (items.length === 0) return [];
  const limit = Math.max(1, Math.min(concurrency, items.length));
  const results = new Array<R>(items.length);
  let cursor = 0;

  const runners = Array.from({ length: limit }, async () => {
    while (true) {
      throwIfAborted(signal, 'analyzing_assets');
      const idx = cursor++;
      if (idx >= items.length) break;
      results[idx] = await worker(items[idx], idx);
    }
  });

  await Promise.all(runners);
  return results;
}
