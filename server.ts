import 'dotenv/config';
import express, { type Request, type Response } from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { mapGeminiError } from './api/_lib/gemini';
import {
  handleAnalyzeBrief,
  handleCritiqueRender,
  handleHealth,
  handleParseBrief,
  handleResearchTrends,
  handleRewriteHook,
  handleScanAssets,
} from './api/_lib/handlers';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const isProd = process.env.NODE_ENV === 'production';

const app = express();
app.use(express.json({ limit: '16mb' }));
app.use((err: { type?: string; status?: number }, _req: Request, res: Response, next: express.NextFunction) => {
  if (err?.type === 'entity.too.large' || err?.status === 413) {
    res.status(413).json({
      error: 'Ukuran audio/data terlalu besar untuk server. Potong durasi klip terlebih dahulu.',
    });
    return;
  }
  next(err);
});

app.get('/api/health', (_req: Request, res: Response) => {
  const result = handleHealth('express-node');
  res.status(result.status).json(result.body);
});

function mountHandler(
  route: string,
  handler: (body: unknown) => Promise<{ status: number; body: Record<string, unknown> }>,
  context: string
) {
  app.post(route, async (req: Request, res: Response) => {
    try {
      const result = await handler(req.body);
      res.status(result.status).json(result.body);
    } catch (err) {
      const mapped = mapGeminiError(err, context);
      res.status(mapped.status).json({ error: mapped.message });
    }
  });
}

mountHandler('/api/parse-brief', handleParseBrief, 'membaca brief');
mountHandler('/api/rewrite-hook', handleRewriteHook, 'membuat variasi hook');
mountHandler('/api/analyze-brief', handleAnalyzeBrief, 'menganalisis audio/transkrip');
mountHandler('/api/scan-assets', handleScanAssets, 'menganalisa storyboard video');
mountHandler('/api/critique-render', handleCritiqueRender, 'menginspeksi visual hasil render');
mountHandler('/api/research-trends', handleResearchTrends, 'meriset tren live');

async function startServer() {
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req: Request, res: Response) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`KlipSiap server running at http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
