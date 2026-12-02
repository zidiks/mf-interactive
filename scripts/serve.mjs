import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { networkInterfaces } from 'node:os';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const root = fileURLToPath(new URL('.', import.meta.url));
const portOption = process.argv.find(arg => arg.startsWith('--port='));
const port = Number(portOption?.slice(7) ?? 4173);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid port.');

const lan = process.argv.includes('--lan');
const host = lan ? '0.0.0.0' : '127.0.0.1';
const address = 'http://127.0.0.1:' + port;
const contentTypes = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.task': 'application/octet-stream',
  '.wasm': 'application/wasm',
};
const contentSecurityPolicy = [
  "default-src 'self'", "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "font-src 'self'", "connect-src 'self'", "worker-src 'self'",
  "object-src 'none'", "base-uri 'none'", "frame-ancestors 'none'",
].join('; ');

const server = createServer(async (request, response) => {
  const validHost = lan || request.headers.host === host + ':' + port;
  if (!validHost || !['GET', 'HEAD'].includes(request.method)) {
    response.writeHead(403).end();
    return;
  }
  const path = request.url === '/' ? '/index.html' : request.url;
  const allowed = path === '/index.html' || /^\/assets\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_.-]+$/.test(path);
  const type = contentTypes[extname(path)];
  if (!allowed || !type) {
    response.writeHead(404).end();
    return;
  }
  const file = join(root, path.slice(1));
  const info = await stat(file).catch(() => null);
  if (!info?.isFile()) {
    response.writeHead(404).end();
    return;
  }
  response.writeHead(200, {
    'Content-Type': type,
    'Content-Length': info.size,
    'Content-Security-Policy': contentSecurityPolicy,
    'Permissions-Policy': 'camera=(self), microphone=()',
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-cache',
  });
  if (request.method === 'HEAD') response.end();
  else createReadStream(file).on('error', () => response.destroy()).pipe(response);
});

server.on('error', error => {
  console.error(error.code === 'EADDRINUSE' ? 'The port is already in use: ' + address : error.message);
  process.exitCode = 1;
});
server.listen(port, host, () => {
  console.log('MF Interactive (local): ' + address);
  if (lan) {
    for (const entries of Object.values(networkInterfaces())) {
      for (const info of entries || []) {
        if (info.family === 'IPv4' && !info.internal) {
          console.log('MF Interactive (LAN):   http://' + info.address + ':' + port);
        }
      }
    }
  }
  if (!process.argv.includes('--open')) return;
  const command = process.platform === 'win32' ? 'rundll32.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open';
  const args = process.platform === 'win32' ? ['url.dll,FileProtocolHandler', address] : [address];
  const browser = spawn(command, args, { stdio: 'ignore', detached: true, windowsHide: true });
  browser.on('error', () => console.error('Open ' + address + ' in Chrome or Edge.'));
  browser.unref();
});
