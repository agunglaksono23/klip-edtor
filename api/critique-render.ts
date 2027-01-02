import { jsonResponse, mapGeminiError } from './_lib/gemini.js';
import { handleCritiqueRender } from './_lib/handlers.js';

export async function POST(request: Request): Promise<Response> {
  try {
    const body = await request.json().catch(() => ({}));
    const result = await handleCritiqueRender(body);
    return jsonResponse(result.body, result.status);
  } catch (err) {
    const mapped = mapGeminiError(err, 'menginspeksi visual hasil render');
    return jsonResponse({ error: mapped.message }, mapped.status);
  }
}
