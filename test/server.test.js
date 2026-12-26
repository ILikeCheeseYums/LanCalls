import assert from 'node:assert/strict';
import fs from 'node:fs';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { ensureSelfSignedCert } from '../lib/certs.js';
import {
  buildIceServers,
  DEFAULT_STUN_URLS,
  extractSanEntries,
  normalizePublicUrl,
} from '../lib/network.js';
import { normalizeRoomId } from '../lib/signaling.js';
import { createLanCallsServer, parseArgs } from '../server.js';

function waitForMessage(ws, predicate) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('Timed out waiting for WebSocket message'));
    }, 3000);

    const onMessage = (event) => {
      const data = JSON.parse(event.data);
      if (predicate(data)) {
        cleanup();
        resolve(data);
      }
    };

    const onError = (err) => {
      cleanup();
      reject(err);
    };

    function cleanup() {
      clearTimeout(timer);
      ws.removeEventListener('message', onMessage);
      ws.removeEventListener('error', onError);
    }

    ws.addEventListener('message', onMessage);
    ws.addEventListener('error', onError);
  });
}

function connectWs(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const messages = [];
    ws.addEventListener('message', (event) => {
      messages.push(JSON.parse(event.data));
    });
    ws.addEventListener('open', () => resolve({ ws, messages }));
    ws.addEventListener('error', (err) => reject(err));
  });
}

describe('LanCalls server & signaling', () => {
  let app;
  let baseUrl;
  let wsUrl;

  it('parses CLI flags cleanly', () => {
    assert.deepEqual(parseArgs(['--http', '--port', '4000']), {
      port: 4000,
      httpOnly: true,
      host: '0.0.0.0',
      wan: false,
      publicUrl: null,
      certPath: null,
      keyPath: null,
    });
    assert.deepEqual(parseArgs(['--port=9443', '--host=127.0.0.1']), {
      port: 9443,
      httpOnly: false,
      host: '127.0.0.1',
      wan: false,
      publicUrl: null,
      certPath: null,
      keyPath: null,
    });
    assert.deepEqual(
      parseArgs([
        '--wan',
        '--public-url=https://calls.example.com:8443/',
        '--cert',
        '/tmp/cert.pem',
        '--key=/tmp/key.pem',
      ]),
      {
        port: 443,
        httpOnly: false,
        host: '0.0.0.0',
        wan: true,
        publicUrl: 'https://calls.example.com:8443',
        certPath: '/tmp/cert.pem',
        keyPath: '/tmp/key.pem',
      }
    );
    assert.deepEqual(parseArgs([]), {
      port: 443,
      httpOnly: false,
      host: '0.0.0.0',
      wan: false,
      publicUrl: null,
      certPath: null,
      keyPath: null,
    });
  });

  it('normalizes public URLs, extracts SAN entries, and builds ICE server lists', () => {
    assert.equal(normalizePublicUrl('  https://203.0.113.10:8443/// '), 'https://203.0.113.10:8443');
    assert.equal(normalizePublicUrl('ftp://invalid.example.com'), null);
    assert.equal(normalizePublicUrl('not a url'), null);

    assert.deepEqual(extractSanEntries('https://calls.example.com:8443'), {
      dns: ['calls.example.com'],
      ips: [],
    });
    assert.deepEqual(extractSanEntries('https://203.0.113.10:8443'), {
      dns: [],
      ips: ['203.0.113.10'],
    });

    assert.deepEqual(buildIceServers({ wanEnabled: false }), []);
    assert.deepEqual(buildIceServers({ wanEnabled: true }), [{ urls: DEFAULT_STUN_URLS }]);
    assert.deepEqual(
      buildIceServers({
        wanEnabled: true,
        stunUrls: 'none',
        turnUrl: 'turn:relay.example.com:3478',
        turnUser: 'alice',
        turnCredential: 'secret',
      }),
      [
        {
          urls: 'turn:relay.example.com:3478',
          username: 'alice',
          credential: 'secret',
        },
      ]
    );
  });

  it('normalizes room names into URL-safe slugs', () => {
    assert.equal(normalizeRoomId('  Team Standup! #1 '), 'team-standup-1');
    assert.equal(normalizeRoomId('alpha_beta-22'), 'alpha_beta-22');
  });

  it('generates a self-signed TLS certificate for localhost, LAN IPs, and extra SANs', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lancalls-cert-'));
    try {
      const result = ensureSelfSignedCert(tmpDir, {
        extraDns: ['calls.example.com'],
        extraIps: ['203.0.113.10'],
      });
      assert.ok(result.cert.toString('utf8').includes('BEGIN CERTIFICATE'));
      assert.ok(result.key.toString('utf8').includes('BEGIN PRIVATE KEY'));
      const meta = JSON.parse(fs.readFileSync(path.join(tmpDir, 'cert-meta.json'), 'utf8'));
      assert.ok(meta.dns.includes('calls.example.com'));
      assert.ok(meta.ips.includes('203.0.113.10'));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('exposes WAN publicUrl and iceServers via /api/info when configured', async () => {
    const wanApp = createLanCallsServer({
      httpOnly: true,
      wan: true,
      publicUrl: 'https://calls.example.com:8443/',
      turnUrl: 'turn:relay.example.com:3478',
      turnUser: 'u',
      turnCredential: 'p',
    });
    try {
      await new Promise((resolve) => wanApp.server.listen(0, '127.0.0.1', resolve));
      const { port } = wanApp.server.address();
      const res = await fetch(`http://127.0.0.1:${port}/api/info`);
      assert.equal(res.status, 200);
      const info = await res.json();
      assert.equal(info.wanEnabled, true);
      assert.equal(info.publicUrl, 'https://calls.example.com:8443');
      assert.equal(info.iceServers.length, 2);
      assert.equal(info.iceServers[1].urls, 'turn:relay.example.com:3478');
    } finally {
      await wanApp.close();
    }
  });

  it('starts HTTP test server and serves static HTML + /api/info', async () => {
    app = createLanCallsServer({ httpOnly: true });
    await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
    const { port } = app.server.address();
    baseUrl = `http://127.0.0.1:${port}`;
    wsUrl = `ws://127.0.0.1:${port}/ws`;

    const htmlRes = await fetch(`${baseUrl}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.ok(html.includes('<title>LanCalls'));

    const infoRes = await fetch(`${baseUrl}/api/info`);
    assert.equal(infoRes.status, 200);
    const info = await infoRes.json();
    assert.equal(info.protocol, 'http');
    assert.equal(info.port, port);
    assert.ok(Array.isArray(info.rooms));
  });

  it('blocks path traversal attempts', async () => {
    const res = await fetch(`${baseUrl}/..%2Fpackage.json`);
    assert.ok(res.status === 403 || res.status === 404);
  });

  it('relays room join, lobby discovery, WebRTC signals, chat, and departure over WebSocket', async () => {
    const clientA = await connectWs(wsUrl);
    const clientB = await connectWs(wsUrl);
    const lobbyObserver = await connectWs(wsUrl);

    lobbyObserver.ws.send(JSON.stringify({ type: 'subscribe-lobby' }));
    const initialLobby = await waitForMessage(lobbyObserver.ws, (m) => m.type === 'lobby-rooms');
    assert.deepEqual(initialLobby.rooms, []);

    const lobbyUpdatePromise = waitForMessage(
      lobbyObserver.ws,
      (m) => m.type === 'lobby-rooms' && m.rooms.length === 1
    );

    const joinedAPromise = waitForMessage(clientA.ws, (m) => m.type === 'room-joined');
    clientA.ws.send(
      JSON.stringify({
        type: 'join-room',
        roomId: 'Standup Room',
        displayName: 'Alice',
        listed: true,
        mediaState: { audioEnabled: true, videoEnabled: true },
      })
    );
    const joinedA = await joinedAPromise;
    assert.equal(joinedA.roomId, 'standup-room');
    assert.equal(joinedA.peers.length, 0);

    const lobbyUpdate = await lobbyUpdatePromise;
    assert.equal(lobbyUpdate.rooms[0].roomId, 'standup-room');
    assert.deepEqual(lobbyUpdate.rooms[0].participants, ['Alice']);

    const peerJoinedOnA = waitForMessage(clientA.ws, (m) => m.type === 'peer-joined');
    const joinedBPromise = waitForMessage(clientB.ws, (m) => m.type === 'room-joined');

    clientB.ws.send(
      JSON.stringify({
        type: 'join-room',
        roomId: 'standup-room',
        displayName: 'Bob',
        listed: true,
        mediaState: { audioEnabled: false, videoEnabled: true },
      })
    );

    const [joinedB, notifiedA] = await Promise.all([joinedBPromise, peerJoinedOnA]);
    assert.equal(joinedB.peers.length, 1);
    assert.equal(joinedB.peers[0].peerId, joinedA.peerId);
    assert.equal(notifiedA.peer.displayName, 'Bob');

    // Relay WebRTC offer from B -> A
    const signalOnA = waitForMessage(clientA.ws, (m) => m.type === 'signal');
    clientB.ws.send(
      JSON.stringify({
        type: 'signal',
        targetPeerId: joinedA.peerId,
        data: { type: 'description', description: { type: 'offer', sdp: 'v=0\r\n' } },
      })
    );
    const receivedSignal = await signalOnA;
    assert.equal(receivedSignal.fromPeerId, joinedB.peerId);
    assert.equal(receivedSignal.data.description.type, 'offer');

    // Broadcast chat message
    const chatOnA = waitForMessage(clientA.ws, (m) => m.type === 'chat-message');
    const chatOnB = waitForMessage(clientB.ws, (m) => m.type === 'chat-message');
    clientA.ws.send(JSON.stringify({ type: 'chat-message', text: 'Hello LAN!' }));
    const [msgA, msgB] = await Promise.all([chatOnA, chatOnB]);
    assert.equal(msgA.text, 'Hello LAN!');
    assert.equal(msgB.displayName, 'Alice');

    // Leave room triggers peer-left
    const peerLeftOnA = waitForMessage(clientA.ws, (m) => m.type === 'peer-left');
    clientB.ws.close();
    const leftNotice = await peerLeftOnA;
    assert.equal(leftNotice.peerId, joinedB.peerId);

    clientA.ws.close();
    lobbyObserver.ws.close();
  });

  it('starts HTTPS server with auto-generated cert and serves /api/info', async () => {
    const tmpCertDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lancalls-https-'));
    const httpsApp = createLanCallsServer({ httpOnly: false, certDir: tmpCertDir });
    try {
      await new Promise((resolve) => httpsApp.server.listen(0, '127.0.0.1', resolve));
      const { port } = httpsApp.server.address();

      const body = await new Promise((resolve, reject) => {
        const req = https.get(
          `https://127.0.0.1:${port}/api/info`,
          { rejectUnauthorized: false },
          (res) => {
            assert.equal(res.statusCode, 200);
            let data = '';
            res.on('data', (chunk) => {
              data += chunk;
            });
            res.on('end', () => resolve(JSON.parse(data)));
          }
        );
        req.on('error', reject);
      });

      assert.equal(body.protocol, 'https');
      assert.equal(body.port, port);
    } finally {
      await httpsApp.close();
      fs.rmSync(tmpCertDir, { recursive: true, force: true });
    }
  });

  after(async () => {
    if (app) {
      await app.close();
    }
  });
});
