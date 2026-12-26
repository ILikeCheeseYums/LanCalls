import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureSelfSignedCert } from './lib/certs.js';
import {
  buildIceServers,
  extractSanEntries,
  getServerUrls,
  normalizePublicUrl,
} from './lib/network.js';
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
 * Parse CLI arguments (`--port`, `--http`, `--host`, `--wan`, `--public-url`, `--cert`, `--key`).
 * @param {string[]} argv
 */
export function parseArgs(argv) {
  const args = {
    port: null,
    httpOnly: false,
    host: '0.0.0.0',
    wan: false,
    publicUrl: null,
    certPath: null,
    keyPath: null,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--http') {
      args.httpOnly = true;
    } else if (arg === '--wan') {
      args.wan = true;
    } else if (arg === '--port' && argv[i + 1]) {
      args.port = Number.parseInt(argv[++i], 10);
    } else if (arg.startsWith('--port=')) {
      args.port = Number.parseInt(arg.slice('--port='.length), 10);
    } else if (arg === '--host' && argv[i + 1]) {
      args.host = argv[++i];
    } else if (arg.startsWith('--host=')) {
      args.host = arg.slice('--host='.length);
    } else if (arg === '--public-url' && argv[i + 1]) {
      args.publicUrl = normalizePublicUrl(argv[++i]);
    } else if (arg.startsWith('--public-url=')) {
      args.publicUrl = normalizePublicUrl(arg.slice('--public-url='.length));
    } else if (arg === '--cert' && argv[i + 1]) {
      args.certPath = argv[++i];
    } else if (arg.startsWith('--cert=')) {
      args.certPath = arg.slice('--cert='.length);
    } else if (arg === '--key' && argv[i + 1]) {
      args.keyPath = argv[++i];
    } else if (arg.startsWith('--key=')) {
      args.keyPath = arg.slice('--key='.length);
    }
  }

  if (!Number.isFinite(args.port) || args.port === null) {
    const envPort = process.env.PORT ? Number.parseInt(process.env.PORT, 10) : NaN;
    args.port = Number.isFinite(envPort) ? envPort : args.httpOnly ? 3000 : 443;
  }

  if (!args.publicUrl && process.env.PUBLIC_URL) {
    args.publicUrl = normalizePublicUrl(process.env.PUBLIC_URL);
  }
  if (!args.certPath && process.env.TLS_CERT) {
    args.certPath = process.env.TLS_CERT.trim();
  }
  if (!args.keyPath && process.env.TLS_KEY) {
    args.keyPath = process.env.TLS_KEY.trim();
  }
  if (!args.wan && /^(1|true|yes)$/i.test(process.env.WAN_MODE || '')) {
    args.wan = true;
  }

  return args;
}

/**
 * Create the LanCalls HTTP/HTTPS + WebSocket signaling server.
 * @param {object} [options]
 * @param {boolean} [options.httpOnly=false]
 * @param {boolean} [options.wan=false]
 * @param {string|null} [options.publicUrl=null]
 * @param {string|null} [options.certPath=null]
 * @param {string|null} [options.keyPath=null]
 * @param {string} [options.certDir]
 * @param {string} [options.publicDir]
 */
export function createLanCallsServer(options = {}) {
  const httpOnly = Boolean(options.httpOnly);
  const certDir = options.certDir || CERT_DIR;
  const publicDir = options.publicDir || PUBLIC_DIR;
  const protocol = httpOnly ? 'http' : 'https';
  const publicUrl = normalizePublicUrl(options.publicUrl);
  const stunUrls = options.stunUrls ?? process.env.STUN_URLS ?? '';
  const turnUrl = options.turnUrl ?? process.env.TURN_URL ?? '';
  const turnUser = options.turnUser ?? process.env.TURN_USER ?? '';
  const turnCredential = options.turnCredential ?? process.env.TURN_CREDENTIAL ?? '';
  const wanEnabled = Boolean(options.wan || publicUrl || stunUrls.trim() || turnUrl.trim());
  const iceServers = buildIceServers({
    wanEnabled,
    stunUrls,
    turnUrl,
    turnUser,
    turnCredential,
  });
  const signalingHub = new SignalingHub();

  const requestHandler = (req, res) => {
    const method = req.method || 'GET';
    if (method !== 'GET' && method !== 'HEAD') {
      res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Method Not Allowed');
      return;
    }

    const reqUrl = new URL(req.url || '/', `${protocol}://${req.headers.host || 'localhost'}`);
    const pathname = decodeURIComponent(reqUrl.pathname);

    if (pathname === '/api/info') {
      const address = server.address();
      const activePort = typeof address === 'object' && address ? address.port : 0;
      const urls = getServerUrls({ protocol, port: activePort });
      const payload = JSON.stringify({
        protocol,
        port: activePort,
        localUrl: urls.localUrl,
        lanUrls: urls.lanUrls,
        publicUrl,
        wanEnabled,
        iceServers,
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
  } else if (options.certPath && options.keyPath) {
    server = https.createServer(
      {
        key: fs.readFileSync(options.keyPath),
        cert: fs.readFileSync(options.certPath),
      },
      requestHandler
    );
  } else {
    const extraSan = extractSanEntries(publicUrl);
    const tls = ensureSelfSignedCert(certDir, {
      extraDns: extraSan.dns,
      extraIps: extraSan.ips,
    });
    server = https.createServer({ key: tls.key, cert: tls.cert }, requestHandler);
  }

  const wss = attachWebSocketServer(server, {
    path: '/ws',
    onConnection: (ws) => signalingHub.handleConnection(ws),
  });

  return {
    server,
    protocol,
    wanEnabled,
    publicUrl,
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
  const app = createLanCallsServer({
    httpOnly: args.httpOnly,
    wan: args.wan,
    publicUrl: args.publicUrl,
    certPath: args.certPath,
    keyPath: args.keyPath,
  });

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

    console.log('\n  LanCalls — LAN & Port-Forward Video Call Server');
    console.log('  ------------------------------------------------');
    console.log(`  Local:    ${localUrl}`);
    if (lanUrls.length > 0) {
      for (const entry of lanUrls) {
        console.log(`  LAN (${entry.interfaceName}): ${entry.url}`);
      }
    } else {
      console.log('  LAN:      No active external IPv4 interface detected');
    }
    if (args.publicUrl) {
      console.log(`  External: ${args.publicUrl}`);
    }
    if (app.wanEnabled) {
      console.log('  WAN/ICE:  Enabled (STUN/TURN active for outside-LAN callers)');
    } else {
      console.log('  WAN/ICE:  LAN-only (pass --wan or --public-url <url> for outside-LAN callers)');
    }

    if (app.protocol === 'https') {
      if (args.certPath && args.keyPath) {
        console.log('\n  Note: Using custom TLS certificate.\n');
      } else {
        console.log('\n  Note: Using a self-signed TLS certificate so browsers allow camera/mic.');
        console.log('  Visitors will need to accept the browser security prompt once to join.\n');
      }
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
