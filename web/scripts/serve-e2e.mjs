import { createReadStream } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { renderLegal } from './legal.mjs';

const roots = {
  browser: fileURLToPath(new URL('../dist/e2e/browser/', import.meta.url)),
  releases: fileURLToPath(new URL('../../data/releases/', import.meta.url)),
  'voice-packs': fileURLToPath(new URL('../../data/voice-packs/', import.meta.url)),
};
const types = {
  '.css': 'text/css',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.js': 'text/javascript',
  '.json': 'application/json',
  '.map': 'application/json',
  '.opus': 'audio/ogg',
  '.png': 'image/png',
  '.sha256': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.webp': 'image/webp',
  '.zip': 'application/zip',
};

const port = Number(process.argv[2]);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid E2E port');
await stat(join(roots.browser, 'index.html'));
const legal = renderLegal();

createServer(async (req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' }).end();
    return;
  }
  try {
    const path = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    if (path === '/legal/' || path === '/legal/index.html') {
      res
        .writeHead(200, {
          'Cache-Control': 'no-cache',
          'Content-Type': types['.html'],
        })
        .end(req.method === 'HEAD' ? undefined : legal);
      return;
    }
    const parts = path === '/' ? ['index.html'] : path.slice(1).split('/');
    if (
      parts.some(
        (part) => !part || part.startsWith('.') || part.includes('\\') || part.includes('\0'),
      )
    ) {
      res.writeHead(404).end();
      return;
    }
    const mount = ['releases', 'voice-packs'].includes(parts[0]) ? parts.shift() : 'browser';
    const root = await realpath(roots[mount]);
    const file = await realpath(join(root, ...parts));
    const metadata = await stat(file);
    if (!file.startsWith(root + sep) || !metadata.isFile()) {
      res.writeHead(404).end();
      return;
    }
    res.setHeader('Content-Length', metadata.size);
    res.setHeader('Content-Type', types[extname(file)] ?? 'application/octet-stream');
    if (req.method === 'HEAD') res.end();
    else await pipeline(createReadStream(file), res);
  } catch (error) {
    if (res.destroyed) return;
    if (error instanceof URIError) res.writeHead(400).end();
    else if (['ENOENT', 'ENOTDIR'].includes(error.code)) res.writeHead(404).end();
    else {
      console.error(error);
      res.writeHead(500).end();
    }
  }
}).listen(port, '127.0.0.1', () => console.log(`Serving E2E at http://127.0.0.1:${port}`));
