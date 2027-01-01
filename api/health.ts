import { jsonResponse } from './_lib/gemini.js';
import { handleHealth } from './_lib/handlers.js';

export async function GET(): Promise<Response> {
  const result = handleHealth('vercel-web');
  return jsonResponse(result.body, result.status);
}
