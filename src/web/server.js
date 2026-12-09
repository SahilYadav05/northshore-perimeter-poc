// Serves the control-room view and pushes live updates over Server-Sent Events.
// Plain node:http and static files: nothing is fetched from the internet.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const publicDir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };

export function createWebServer({ getState, log = console }) {
  const clients = new Set();

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://local');

    if (url.pathname === '/api/state') return json(res, getState());
    if (url.pathname === '/healthz') return json(res, { ok: true });
    if (url.pathname === '/api/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
      res.write('retry: 1000\n\n');
      clients.add(res);
      req.on('close', () => clients.delete(res));
      return undefined;
    }

    const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    const full = path.normalize(path.join(publicDir, file));
    if (!full.startsWith(publicDir) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
      res.writeHead(404, { 'content-type': 'text/plain' });
      return res.end('not found');
    }
    res.writeHead(200, { 'content-type': TYPES[path.extname(full)] || 'application/octet-stream', 'cache-control': 'no-cache' });
    return fs.createReadStream(full).pipe(res);
  });

  // Keep idle SSE connections alive through proxies.
  const keepAlive = setInterval(() => { for (const c of clients) c.write(': ping\n\n'); }, 15000);
  server.on('close', () => clearInterval(keepAlive));

  return {
    listen(port) {
      return new Promise((resolve) => server.listen(port, '0.0.0.0', () => { log.info?.(`[web] control-room view on port ${port}`); resolve(); }));
    },
    broadcast(event, data) {
      const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
      for (const c of clients) c.write(payload);
    },
    close() { for (const c of clients) c.end(); server.close(); },
  };
}

function json(res, body) {
  res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-cache' });
  res.end(JSON.stringify(body));
}
