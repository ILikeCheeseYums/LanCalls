import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';

/**
 * Forward an HTTP request to the upstream Neko server on the same origin.
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 * @param {string} targetBaseUrl
 * @param {'http'|'https'} clientProtocol
 */
export function proxyHttp(req, res, targetBaseUrl, clientProtocol) {
  const target = new URL(targetBaseUrl);
  const isTls = target.protocol === 'https:';
  const client = isTls ? https : http;

  const headers = { ...req.headers };
  headers.host = target.host;
  headers['x-forwarded-proto'] = clientProtocol;
  if (req.headers.host) {
    headers['x-forwarded-host'] = req.headers.host;
  }

  const upstreamReq = client.request(
    {
      protocol: target.protocol,
      hostname: target.hostname,
      port: target.port || (isTls ? 443 : 80),
      method: req.method,
      path: req.url,
      headers,
    },
    (upstreamRes) => {
      res.writeHead(upstreamRes.statusCode || 502, upstreamRes.headers);
      upstreamRes.pipe(res);
    }
  );

  upstreamReq.on('error', () => {
    if (!res.headersSent) {
      res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Neko virtual browser is not reachable. Start it with ./scripts/start-neko.sh');
    } else {
      res.end();
    }
  });

  req.pipe(upstreamReq);
}

/**
 * Tunnel a WebSocket HTTP upgrade connection to the upstream Neko server.
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:net').Socket} clientSocket
 * @param {Buffer} head
 * @param {string} targetBaseUrl
 * @param {'http'|'https'} clientProtocol
 */
export function proxyWebSocket(req, clientSocket, head, targetBaseUrl, clientProtocol) {
  const target = new URL(targetBaseUrl);
  const isTls = target.protocol === 'https:';
  const port = Number(target.port) || (isTls ? 443 : 80);

  const connect = isTls
    ? tls.connect({ host: target.hostname, port, servername: target.hostname })
    : net.connect(port, target.hostname);

  const cleanup = () => {
    if (!clientSocket.destroyed) clientSocket.destroy();
    if (!connect.destroyed) connect.destroy();
  };

  connect.on('error', cleanup);
  clientSocket.on('error', cleanup);
  clientSocket.on('close', () => {
    if (!connect.destroyed) connect.destroy();
  });
  connect.on('close', () => {
    if (!clientSocket.destroyed) clientSocket.destroy();
  });

  const onConnected = () => {
    const headerLines = [`${req.method || 'GET'} ${req.url || '/'} HTTP/1.1`];
    const hasForwardedProto = Object.keys(req.headers).some(
      (k) => k.toLowerCase() === 'x-forwarded-proto'
    );
    const hasForwardedHost = Object.keys(req.headers).some(
      (k) => k.toLowerCase() === 'x-forwarded-host'
    );

    for (const [key, value] of Object.entries(req.headers)) {
      if (value === undefined) continue;
      if (key.toLowerCase() === 'host') {
        headerLines.push(`Host: ${target.host}`);
      } else if (Array.isArray(value)) {
        for (const v of value) headerLines.push(`${key}: ${v}`);
      } else {
        headerLines.push(`${key}: ${value}`);
      }
    }

    if (!hasForwardedProto) {
      headerLines.push(`X-Forwarded-Proto: ${clientProtocol}`);
    }
    if (!hasForwardedHost && req.headers.host) {
      headerLines.push(`X-Forwarded-Host: ${req.headers.host}`);
    }

    connect.write(`${headerLines.join('\r\n')}\r\n\r\n`);
    if (head && head.length > 0) {
      connect.write(head);
    }

    connect.pipe(clientSocket);
    clientSocket.pipe(connect);
  };

  if (isTls) {
    connect.once('secureConnect', onConnected);
  } else {
    connect.once('connect', onConnected);
  }
}
