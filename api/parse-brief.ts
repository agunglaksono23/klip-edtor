import { jsonResponse, mapGeminiError } from './_lib/gemini';
import { handleParseBrief } from './_lib/handlers';

export async function POST(request: Request): Promise<Response> {
  try {
    const body = await request.json().catch(() => ({}));
    const result = await handleParseBrief(body);
    return jsonResponse(result.body, result.status);
  } catch (err) {
    const mapped = mapGeminiError(err, 'membaca brief');
    return jsonResponse({ error: mapped.message }, mapped.status);
  }
}
