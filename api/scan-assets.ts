import { jsonResponse, mapGeminiError } from './_lib/gemini.js';
import { handleScanAssets } from './_lib/handlers.js';

export async function POST(request: Request): Promise<Response> {
  try {
    const body = await request.json().catch(() => ({}));
    const result = await handleScanAssets(body);
    return jsonResponse(result.body, result.status);
  } catch (err) {
    const mapped = mapGeminiError(err, 'menganalisa storyboard video');
    return jsonResponse({ error: mapped.message }, mapped.status);
  }
}
