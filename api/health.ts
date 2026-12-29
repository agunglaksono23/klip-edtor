export async function GET(): Promise<Response> {
  const proc = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process;
  const apiKey = proc?.env?.GEMINI_API_KEY;
  return new Response(
    JSON.stringify({
      ok: true,
      aiConfigured: Boolean(apiKey && apiKey !== 'MY_GEMINI_API_KEY'),
      runtime: 'vercel-web',
    }),
    {
      status: 200,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
    }
  );
}
