import type { Request, Response } from 'express';
import { app } from '../server.js';

export default function handler(req: Request, res: Response) {
  try {
    const urlObj = new URL(req.url || '/', 'http://localhost');
    const vpath = urlObj.searchParams.get('__vpath');
    if (vpath !== null) {
      urlObj.searchParams.delete('__vpath');
      const cleanPath = vpath.replace(/^\/+/, '');
      const qs = urlObj.searchParams.toString();
      req.url = `/api/${cleanPath}${qs ? `?${qs}` : ''}`;
    } else if (req.url && !req.url.startsWith('/api')) {
      req.url = `/api${req.url.startsWith('/') ? '' : '/'}${req.url}`;
    }
    (req as unknown as { originalUrl?: string }).originalUrl = req.url;
  } catch {
    // Keep req.url as-is if URL parsing fails
  }
  return app(req, res);
}
