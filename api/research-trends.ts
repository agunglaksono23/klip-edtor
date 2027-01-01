import { jsonResponse, mapGeminiError } from './_lib/gemini.js';
import { handleResearchTrends } from './_lib/handlers.js';

export async function POST(request: Request): Promise<Response> {
  try {
    const body = await request.json().catch(() => ({}));
    const result = await handleResearchTrends(body);
    return jsonResponse(result.body, result.status);
  } catch (err) {
    const mapped = mapGeminiError(err, 'meriset tren live');
    return jsonResponse({ error: mapped.message }, mapped.status);
  }
}
