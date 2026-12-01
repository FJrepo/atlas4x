import { pagesHeaders } from './pages-headers.mjs';
import { createReadStream, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Loopback server for testing the assembled artifact with its Pages response headers.
const site = fileURLToPath(new URL('../../data/site/', import.meta.url));
const port = Number(process.argv[2] || process.env.ATLAS_WEB_PORT);
if (!Number.isInteger(port) || port < 1024 || port > 65535) {
  throw new Error('Pass the worktree web port or set ATLAS_WEB_PORT.');
}

const headers = pagesHeaders(readFileSync(join(site, '_headers'), 'utf8'));
const redirects = new Map(
  readFileSync(join(site, '_redirects'), 'utf8')
    .trim()
    .split('\n')
    .map((line) => {
      const [path, location, status] = line.split(/\s+/);
      return [path, { location, status: Number(status) }];
    }),
);

const types = {
  '.css': 'text/css',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.js': 'text/javascript',
  '.json': 'application/json',
  '.opus': 'audio/ogg',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.sha256': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.webp': 'image/webp',
  '.zip': 'application/zip',
};

function serve(req, res) {
  let pathname;
  let path;
  try {
    pathname = new URL(req.url, 'http://127.0.0.1').pathname;
    path = decodeURIComponent(pathname);
  } catch {
    res.writeHead(400).end();
    return;
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' }).end();
    return;
  }
  const redirect = redirects.get(pathname);
  if (redirect) {
    res.writeHead(redirect.status, { Location: redirect.location }).end();
    return;
  }

  for (const { pattern, values } of headers) {
    if (pattern.test(path)) {
      for (const [name, value] of Object.entries(values)) res.setHeader(name, value);
    }
  }
  const segments = path.slice(1).replace(/\/$/, '').split('/');
  const valid = path === '/' || segments.every((part) => part && !/^[._]|[\\\x00]/.test(part));
  let file = join(site, path.slice(1), path.endsWith('/') ? 'index.html' : '');
  let stats;
  if (valid) {
    try {
      stats = statSync(file, { throwIfNoEntry: false });
    } catch (error) {
      if (error.code !== 'ENOTDIR') throw error;
    }
  }
  if (!stats?.isFile()) {
    res.statusCode = 404;
    file = join(site, '404.html');
    stats = statSync(file);
  }
  res.setHeader('Content-Type', types[extname(file)] ?? 'application/octet-stream');
  res.setHeader('Content-Length', stats.size);
  if (req.method === 'HEAD') res.end();
  else
    createReadStream(file)
      .on('error', () => res.destroy())
      .pipe(res);
}

createServer(serve).listen(port, '127.0.0.1', () => {
  console.log(`Serving data/site at http://127.0.0.1:${port}`);
});
