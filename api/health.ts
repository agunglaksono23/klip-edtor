import { isAiConfigured, jsonResponse } from './_gemini';

export async function GET(): Promise<Response> {
  return jsonResponse({
    ok: true,
    aiConfigured: isAiConfigured(),
  });
}
