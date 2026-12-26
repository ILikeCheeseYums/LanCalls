import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';

const WS_MAGIC_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const OPCODE_CONTINUATION = 0x0;
const OPCODE_TEXT = 0x1;
const OPCODE_BINARY = 0x2;
const OPCODE_CLOSE = 0x8;
const OPCODE_PING = 0x9;
const OPCODE_PONG = 0xa;
const MAX_PAYLOAD_BYTES = 1024 * 1024; // 1 MiB signaling message cap

/**
 * Encode an outbound unmasked WebSocket frame (server -> client).
 * @param {number} opcode
 * @param {Buffer|string} payload
 * @returns {Buffer}
 */
export function encodeFrame(opcode, payload = Buffer.alloc(0)) {
  const data = typeof payload === 'string' ? Buffer.from(payload, 'utf8') : payload;
  const len = data.length;

  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | opcode;
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }

  return Buffer.concat([header, data]);
}

/**
 * Minimal, RFC 6455 compliant WebSocket connection wrapper.
 */
export class WebSocketConnection extends EventEmitter {
  /**
   * @param {import('node:net').Socket} socket
   */
  constructor(socket) {
    super();
    this.socket = socket;
    this.buffer = Buffer.alloc(0);
    this.fragmentedChunks = [];
    this.fragmentedOpcode = null;
    this.closed = false;
    this.isAlive = true;

    socket.setNoDelay(true);
    socket.on('data', (chunk) => this.#onData(chunk));
    socket.on('error', (err) => {
      if (!this.closed) {
        this.closed = true;
        this.emit('close', 1006, err.message);
      }
    });
    socket.on('close', () => {
      if (!this.closed) {
        this.closed = true;
        this.emit('close', 1000, '');
      }
    });
  }

  /**
   * Send UTF-8 text data to the client.
   * @param {string} text
   */
  send(text) {
    if (this.closed || this.socket.destroyed) return;
    this.socket.write(encodeFrame(OPCODE_TEXT, text));
  }

  /**
   * Send a WebSocket ping control frame.
   */
  ping() {
    if (this.closed || this.socket.destroyed) return;
    this.socket.write(encodeFrame(OPCODE_PING));
  }

  /**
   * Gracefully close the WebSocket connection.
   * @param {number} [code=1000]
   * @param {string} [reason='']
   */
  close(code = 1000, reason = '') {
    if (this.closed) return;
    this.closed = true;
    if (!this.socket.destroyed) {
      const reasonBuf = Buffer.from(reason, 'utf8');
      const payload = Buffer.alloc(2 + reasonBuf.length);
      payload.writeUInt16BE(code, 0);
      reasonBuf.copy(payload, 2);
      this.socket.end(encodeFrame(OPCODE_CLOSE, payload));
    }
    this.emit('close', code, reason);
  }

  #onData(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk]);

    while (this.buffer.length >= 2) {
      const firstByte = this.buffer[0];
      const secondByte = this.buffer[1];
      const fin = (firstByte & 0x80) !== 0;
      const opcode = firstByte & 0x0f;
      const masked = (secondByte & 0x80) !== 0;
      let payloadLen = secondByte & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (this.buffer.length < 4) return;
        payloadLen = this.buffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (this.buffer.length < 10) return;
        const bigLen = this.buffer.readBigUInt64BE(2);
        if (bigLen > BigInt(MAX_PAYLOAD_BYTES)) {
          this.close(1009, 'Message too large');
          return;
        }
        payloadLen = Number(bigLen);
        offset = 10;
      }

      if (payloadLen > MAX_PAYLOAD_BYTES) {
        this.close(1009, 'Message too large');
        return;
      }

      if (!masked) {
        // RFC 6455 requires all client-to-server frames to be masked
        this.close(1002, 'Unmasked client frame');
        return;
      }

      const totalFrameLen = offset + 4 + payloadLen;
      if (this.buffer.length < totalFrameLen) return;

      const maskKey = this.buffer.subarray(offset, offset + 4);
      const maskedPayload = this.buffer.subarray(offset + 4, totalFrameLen);
      const payload = Buffer.allocUnsafe(payloadLen);
      for (let i = 0; i < payloadLen; i++) {
        payload[i] = maskedPayload[i] ^ maskKey[i % 4];
      }

      this.buffer = this.buffer.subarray(totalFrameLen);
      this.#handleFrame(fin, opcode, payload);
      if (this.closed) return;
    }
  }

  #handleFrame(fin, opcode, payload) {
    if (opcode === OPCODE_PING) {
      if (!this.closed && !this.socket.destroyed) {
        this.socket.write(encodeFrame(OPCODE_PONG, payload));
      }
      return;
    }

    if (opcode === OPCODE_PONG) {
      this.isAlive = true;
      return;
    }

    if (opcode === OPCODE_CLOSE) {
      const code = payload.length >= 2 ? payload.readUInt16BE(0) : 1000;
      const reason = payload.length > 2 ? payload.subarray(2).toString('utf8') : '';
      this.close(code, reason);
      return;
    }

    if (opcode === OPCODE_TEXT || opcode === OPCODE_BINARY) {
      if (fin) {
        if (opcode === OPCODE_TEXT) {
          this.emit('message', payload.toString('utf8'));
        }
      } else {
        this.fragmentedOpcode = opcode;
        this.fragmentedChunks = [payload];
      }
      return;
    }

    if (opcode === OPCODE_CONTINUATION && this.fragmentedOpcode !== null) {
      this.fragmentedChunks.push(payload);
      const total = this.fragmentedChunks.reduce((sum, b) => sum + b.length, 0);
      if (total > MAX_PAYLOAD_BYTES) {
        this.close(1009, 'Message too large');
        return;
      }
      if (fin) {
        const combined = Buffer.concat(this.fragmentedChunks);
        const origOpcode = this.fragmentedOpcode;
        this.fragmentedChunks = [];
        this.fragmentedOpcode = null;
        if (origOpcode === OPCODE_TEXT) {
          this.emit('message', combined.toString('utf8'));
        }
      }
    }
  }
}

/**
 * Attach a WebSocket upgrade handler to an HTTP or HTTPS server.
 * @param {import('node:http').Server|import('node:https').Server} server
 * @param {object} options
 * @param {string} [options.path='/ws']
 * @param {string[]} [options.ignorePrefixes=[]]
 * @param {(ws: WebSocketConnection, req: import('node:http').IncomingMessage) => void} options.onConnection
 * @returns {{ closeAll: () => void }}
 */
export function attachWebSocketServer(
  server,
  { path = '/ws', ignorePrefixes = [], onConnection }
) {
  const clients = new Set();

  const heartbeat = setInterval(() => {
    for (const ws of clients) {
      if (!ws.isAlive) {
        ws.close(1001, 'Heartbeat timeout');
        clients.delete(ws);
        continue;
      }
      ws.isAlive = false;
      ws.ping();
    }
  }, 25000);
  heartbeat.unref();

  server.on('upgrade', (req, socket, head) => {
    const reqUrl = new URL(req.url || '/', 'http://localhost');
    if (ignorePrefixes.some((prefix) => reqUrl.pathname.startsWith(prefix))) {
      return;
    }
    if (reqUrl.pathname !== path) {
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    const key = req.headers['sec-websocket-key'];
    const upgradeHeader = (req.headers.upgrade || '').toLowerCase();
    if (!key || upgradeHeader !== 'websocket') {
      socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    const acceptKey = crypto
      .createHash('sha1')
      .update(`${key}${WS_MAGIC_GUID}`)
      .digest('base64');

    const responseHeaders = [
      'HTTP/1.1 101 Switching Protocols',
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Accept: ${acceptKey}`,
      '\r\n',
    ].join('\r\n');

    socket.write(responseHeaders);

    const ws = new WebSocketConnection(socket);
    if (head && head.length > 0) {
      socket.emit('data', head);
    }

    clients.add(ws);
    ws.on('close', () => clients.delete(ws));
    onConnection(ws, req);
  });

  return {
    closeAll() {
      clearInterval(heartbeat);
      for (const ws of clients) {
        ws.close(1001, 'Server shutting down');
      }
      clients.clear();
    },
  };
}
