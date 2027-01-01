import { jsonResponse } from './_lib/gemini';
import { handleHealth } from './_lib/handlers';

export async function GET(): Promise<Response> {
  const result = handleHealth('vercel-web');
  return jsonResponse(result.body, result.status);
}
