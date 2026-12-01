import { pagesHeaders } from './pages-headers.mjs';
import { createSecureServer } from 'node:http2';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join, extname } from 'node:path';
import { createHash, X509Certificate } from 'node:crypto';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';

// The benchmark runs against an assembled Pages directory. Prime encoded variants before timing.
export function firstMapServer(site) {
  const rules = pagesHeaders(readFileSync(join(site, '_headers'), 'utf8'));
  const entries = new Map();
  const types = {
    js: 'text/javascript',
    css: 'text/css',
    html: 'text/html',
    json: 'application/json',
    svg: 'image/svg+xml',
    png: 'image/png',
    ico: 'image/x-icon',
    webp: 'image/webp',
    webmanifest: 'application/manifest+json',
  };
  function asset(path) {
    if (entries.has(path)) return entries.get(path);
    if (
      !path.startsWith('/') ||
      path
        .slice(1)
        .split('/')
        .some((part) => part.startsWith('.') || /[\\\0]/.test(part))
    )
      throw new Error('Invalid path');
    const file = join(site, path === '/' ? 'index.html' : path);
    const found = statSync(file, { throwIfNoEntry: false })?.isFile();
    const raw = readFileSync(found ? file : join(site, '404.html'));
    const ext = found ? extname(file).slice(1) : 'html';
    const compress = ['css', 'html', 'js', 'json', 'svg', 'webmanifest'].includes(ext);
    const gzip = compress ? gzipSync(raw, { level: 6 }) : raw;
    const br = compress
      ? brotliCompressSync(raw, { params: { [constants.BROTLI_PARAM_QUALITY]: 6 } })
      : raw;
    const entry = {
      raw,
      br,
      gzip,
      compress,
      status: found ? 200 : 404,
      type: types[ext] ?? 'application/octet-stream',
      etag: '"' + createHash('sha256').update(raw).digest('hex') + '"',
    };
    entries.set(path, entry);
    return entry;
  }
  const dir = mkdtempSync(join(tmpdir(), 'atlas-first-map-'));
  const key = join(dir, 'key.pem'),
    cert = join(dir, 'cert.pem');
  let tls;
  try {
    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'ec',
        '-pkeyopt',
        'ec_paramgen_curve:P-256',
        '-nodes',
        '-days',
        '1',
        '-subj',
        '/CN=localhost',
        '-addext',
        'subjectAltName=IP:127.0.0.1',
        '-keyout',
        key,
        '-out',
        cert,
      ],
      { stdio: 'ignore' },
    );
    tls = { key: readFileSync(key), cert: readFileSync(cert) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  let served = [];
  const server = createSecureServer(tls, (req, res) => {
    try {
      const path = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
      const entry = asset(path);
      const accepted = (req.headers['accept-encoding'] ?? '').split(/,\s*/);
      const encoding = entry.compress && ['br', 'gzip'].find((e) => accepted.includes(e));
      const body = entry[encoding || 'raw'];
      res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
      for (const { pattern, values } of rules) {
        if (pattern.test(path)) {
          for (const [key, value] of Object.entries(values)) res.setHeader(key, value);
        }
      }
      res.setHeader('ETag', entry.etag);
      res.setHeader('Vary', 'Accept-Encoding');
      const status = req.headers['if-none-match'] === entry.etag ? 304 : entry.status;
      served.push({ path, status, encoding: encoding || 'identity' });
      if (status === 304) return res.writeHead(304).end();
      if (encoding) res.setHeader('Content-Encoding', encoding);
      res
        .writeHead(entry.status, { 'Content-Type': entry.type, 'Content-Length': body.length })
        .end(body);
    } catch {
      res.writeHead(400).end();
    }
  });
  return {
    server,
    beginTrace() {
      served = [];
      return served;
    },
    spki: createHash('sha256')
      .update(new X509Certificate(tls.cert).publicKey.export({ type: 'spki', format: 'der' }))
      .digest('base64'),
    sizes(path) {
      const { raw, gzip, br } = asset(path);
      return { raw: raw.length, gzip: gzip.length, br: br.length };
    },
  };
}
