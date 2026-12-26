import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureSelfSignedCert } from './lib/certs.js';
import { getServerUrls } from './lib/network.js';
import { proxyHttp, proxyWebSocket } from './lib/proxy.js';
import { SignalingHub } from './lib/signaling.js';
import { attachWebSocketServer } from './lib/websocket.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const CERT_DIR = path.join(__dirname, 'certs');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
};

/**
 * Parse CLI arguments (`--port`, `--http`, `--host`).
 * @param {string[]} argv
 */
export function parseArgs(argv) {
  const args = {
    port: null,
    httpOnly: false,
    host: '0.0.0.0',
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--http') {
      args.httpOnly = true;
    } else if (arg === '--port' && argv[i + 1]) {
      args.port = Number.parseInt(argv[++i], 10);
    } else if (arg.startsWith('--port=')) {
      args.port = Number.parseInt(arg.split('=')[1], 10);
    } else if (arg === '--host' && argv[i + 1]) {
      args.host = argv[++i];
    } else if (arg.startsWith('--host=')) {
      args.host = arg.split('=')[1];
    }
  }

  if (!Number.isFinite(args.port) || args.port === null) {
    const envPort = process.env.PORT ? Number.parseInt(process.env.PORT, 10) : NaN;
    args.port = Number.isFinite(envPort) ? envPort : args.httpOnly ? 3000 : 443;
  }

  return args;
}

/**
 * Resolve the upstream HTTP/HTTPS target for the same-origin `/neko/` reverse proxy.
 * @returns {string}
 */
export function getNekoProxyTarget() {
  const configured = process.env.NEKO_PROXY_TARGET?.trim();
  if (configured) {
    return configured.replace(/\/+$/, '');
  }
  const nekoPort = process.env.NEKO_PORT?.trim() || '8080';
  return `http://127.0.0.1:${nekoPort}`;
}

/**
 * Resolve the shared Neko virtual browser URL for LAN clients.
 * Defaults to the same-origin `/neko/` proxy path so HTTPS pages can embed it without mixed content.
 * @returns {string}
 */
export function getNekoUrl() {
  const configuredUrl = process.env.NEKO_URL?.trim();
  if (configuredUrl) {
    return configuredUrl.replace(/\/+$/, '');
  }
  return '/neko/';
}

/**
 * Create the LanCalls HTTP/HTTPS + WebSocket signaling server.
 * @param {object} [options]
 * @param {boolean} [options.httpOnly=false]
 * @param {string} [options.certDir]
 * @param {string} [options.publicDir]
 */
export function createLanCallsServer(options = {}) {
  const httpOnly = Boolean(options.httpOnly);
  const certDir = options.certDir || CERT_DIR;
  const publicDir = options.publicDir || PUBLIC_DIR;
  const protocol = httpOnly ? 'http' : 'https';
  const signalingHub = new SignalingHub();

  const requestHandler = (req, res) => {
    const method = req.method || 'GET';
    const reqUrl = new URL(req.url || '/', `${protocol}://${req.headers.host || 'localhost'}`);
    const pathname = decodeURIComponent(reqUrl.pathname);

    if (pathname === '/neko') {
      res.writeHead(302, { Location: `/neko/${reqUrl.search}` });
      res.end();
      return;
    }

    if (pathname.startsWith('/neko/')) {
      proxyHttp(req, res, getNekoProxyTarget(), protocol);
      return;
    }

    if (method !== 'GET' && method !== 'HEAD') {
      res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Method Not Allowed');
      return;
    }

    if (pathname === '/api/info') {
      const address = server.address();
      const activePort = typeof address === 'object' && address ? address.port : 0;
      const urls = getServerUrls({ protocol, port: activePort });
      const payload = JSON.stringify({
        protocol,
        port: activePort,
        localUrl: urls.localUrl,
        lanUrls: urls.lanUrls,
        nekoUrl: getNekoUrl(),
        rooms: signalingHub.getPublicRooms(),
      });
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      if (method === 'HEAD') {
        res.end();
      } else {
        res.end(payload);
      }
      return;
    }

    let relativePath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    const resolvedPath = path.resolve(publicDir, relativePath);

    // Prevent directory traversal outside public/
    if (!resolvedPath.startsWith(publicDir + path.sep) && resolvedPath !== publicDir) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden');
      return;
    }

    let filePath = resolvedPath;
    if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      // SPA fallback for clean room links or unknown paths without extensions
      if (!path.extname(relativePath)) {
        filePath = path.join(publicDir, 'index.html');
      } else {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not Found');
        return;
      }
    }

    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';

    res.writeHead(200, {
      'Content-Type': contentType,
      'Cache-Control': ext === '.html' ? 'no-store' : 'public, max-age=300',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    });

    if (method === 'HEAD') {
      res.end();
      return;
    }

    fs.createReadStream(filePath).pipe(res);
  };

  let server;
  if (httpOnly) {
    server = http.createServer(requestHandler);
  } else {
    const tls = ensureSelfSignedCert(certDir);
    server = https.createServer({ key: tls.key, cert: tls.cert }, requestHandler);
  }

  server.on('upgrade', (req, socket, head) => {
    const reqUrl = new URL(req.url || '/', `${protocol}://${req.headers.host || 'localhost'}`);
    if (reqUrl.pathname.startsWith('/neko/')) {
      proxyWebSocket(req, socket, head, getNekoProxyTarget(), protocol);
    }
  });

  const wss = attachWebSocketServer(server, {
    path: '/ws',
    ignorePrefixes: ['/neko/'],
    onConnection: (ws) => signalingHub.handleConnection(ws),
  });

  return {
    server,
    protocol,
    signalingHub,
    close() {
      wss.closeAll();
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const args = parseArgs(process.argv.slice(2));
  const app = createLanCallsServer({ httpOnly: args.httpOnly });

  app.server.on('error', (err) => {
    if (err.code === 'EACCES') {
      console.error(`\n  Permission denied binding port ${args.port}.`);
      console.error(`  Run with elevated privileges (e.g. sudo node server.js) or use --port 8443.\n`);
      process.exit(1);
    }
    throw err;
  });

  app.server.listen(args.port, args.host, () => {
    const address = app.server.address();
    const activePort = typeof address === 'object' && address ? address.port : args.port;
    const { localUrl, lanUrls } = getServerUrls({
      protocol: app.protocol,
      port: activePort,
    });

    console.log('\n  LanCalls — LAN Video Call Server');
    console.log('  ---------------------------------');
    console.log(`  Local:   ${localUrl}`);
    if (lanUrls.length > 0) {
      for (const entry of lanUrls) {
        console.log(`  LAN (${entry.interfaceName}): ${entry.url}`);
      }
    } else {
      console.log('  LAN:     No active external IPv4 interface detected');
    }

    if (app.protocol === 'https') {
      console.log('\n  Note: Using a self-signed TLS certificate so browsers allow camera/mic on LAN.');
      console.log('  On other LAN devices, accept the browser security prompt once to join.\n');
    } else {
      console.log('\n  Note: Running in HTTP mode. Browsers only allow camera/mic on localhost over HTTP.\n');
    }
  });

  const shutdown = async () => {
    await app.close();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
