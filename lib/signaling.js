import crypto from 'node:crypto';

const MAX_ROOM_NAME_LEN = 48;
const MAX_DISPLAY_NAME_LEN = 32;
const MAX_CHAT_LEN = 1000;

/**
 * Sanitize room identifiers to predictable URL-safe slugs.
 * @param {string} raw
 * @returns {string}
 */
export function normalizeRoomId(raw) {
  if (typeof raw !== 'string') return '';
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-_ ]+/g, '')
    .replace(/\s+/g, '-')
    .slice(0, MAX_ROOM_NAME_LEN);
}

/**
 * Create a signaling hub managing LAN lobby presence, rooms, and WebRTC signaling.
 */
export class SignalingHub {
  constructor() {
    /** @type {Map<string, { id: string, listed: boolean, createdAt: number, peers: Map<string, object> }>} */
    this.rooms = new Map();
    /** @type {Set<import('./websocket.js').WebSocketConnection>} */
    this.lobbySubscribers = new Set();
  }

  /**
   * Register a newly connected WebSocket client.
   * @param {import('./websocket.js').WebSocketConnection} ws
   */
  handleConnection(ws) {
    const peerId = crypto.randomUUID().slice(0, 12);
    let currentRoomId = null;

    this.#send(ws, { type: 'welcome', peerId });

    ws.on('message', (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw);
      } catch {
        this.#send(ws, { type: 'error', message: 'Invalid JSON payload' });
        return;
      }
      if (!msg || typeof msg.type !== 'string') return;

      switch (msg.type) {
        case 'subscribe-lobby': {
          this.lobbySubscribers.add(ws);
          this.#send(ws, { type: 'lobby-rooms', rooms: this.getPublicRooms() });
          break;
        }

        case 'unsubscribe-lobby': {
          this.lobbySubscribers.delete(ws);
          break;
        }

        case 'join-room': {
          const roomId = normalizeRoomId(msg.roomId);
          if (!roomId) {
            this.#send(ws, { type: 'error', message: 'Please provide a valid room name.' });
            return;
          }

          if (currentRoomId) {
            this.#leaveRoom(peerId, currentRoomId);
          }

          const displayName =
            typeof msg.displayName === 'string' && msg.displayName.trim()
              ? msg.displayName.trim().slice(0, MAX_DISPLAY_NAME_LEN)
              : `Guest-${peerId.slice(0, 4)}`;

          const listed = msg.listed !== false;
          const mediaState = this.#sanitizeMediaState(msg.mediaState);

          let room = this.rooms.get(roomId);
          if (!room) {
            room = {
              id: roomId,
              listed,
              createdAt: Date.now(),
              peers: new Map(),
            };
            this.rooms.set(roomId, room);
          }

          const existingPeers = Array.from(room.peers.values()).map((p) => ({
            peerId: p.peerId,
            displayName: p.displayName,
            mediaState: p.mediaState,
          }));

          const peerRecord = {
            peerId,
            displayName,
            mediaState,
            ws,
          };

          room.peers.set(peerId, peerRecord);
          currentRoomId = roomId;
          this.lobbySubscribers.delete(ws);

          this.#send(ws, {
            type: 'room-joined',
            roomId,
            peerId,
            listed: room.listed,
            peers: existingPeers,
          });

          this.#broadcastToRoom(
            roomId,
            {
              type: 'peer-joined',
              peer: {
                peerId,
                displayName,
                mediaState,
              },
            },
            peerId
          );

          this.#broadcastLobbyUpdate();
          break;
        }

        case 'leave-room': {
          if (currentRoomId) {
            this.#leaveRoom(peerId, currentRoomId);
            currentRoomId = null;
          }
          break;
        }

        case 'signal': {
          if (!currentRoomId) return;
          const room = this.rooms.get(currentRoomId);
          if (!room) return;
          const targetPeer = room.peers.get(msg.targetPeerId);
          if (!targetPeer) return;

          this.#send(targetPeer.ws, {
            type: 'signal',
            fromPeerId: peerId,
            data: msg.data,
          });
          break;
        }

        case 'media-state': {
          if (!currentRoomId) return;
          const room = this.rooms.get(currentRoomId);
          if (!room) return;
          const peer = room.peers.get(peerId);
          if (!peer) return;

          peer.mediaState = this.#sanitizeMediaState(msg.mediaState);
          this.#broadcastToRoom(
            currentRoomId,
            {
              type: 'peer-media-state',
              peerId,
              mediaState: peer.mediaState,
            },
            peerId
          );
          break;
        }

        case 'chat-message': {
          if (!currentRoomId) return;
          const room = this.rooms.get(currentRoomId);
          if (!room) return;
          const peer = room.peers.get(peerId);
          if (!peer) return;

          const text = typeof msg.text === 'string' ? msg.text.trim().slice(0, MAX_CHAT_LEN) : '';
          if (!text) return;

          this.#broadcastToRoom(currentRoomId, {
            type: 'chat-message',
            id: crypto.randomUUID().slice(0, 10),
            peerId,
            displayName: peer.displayName,
            text,
            timestamp: Date.now(),
          });
          break;
        }

        case 'reaction': {
          if (!currentRoomId) return;
          const room = this.rooms.get(currentRoomId);
          if (!room) return;
          const peer = room.peers.get(peerId);
          if (!peer) return;

          const emoji = typeof msg.emoji === 'string' ? msg.emoji.slice(0, 8) : '';
          if (!emoji) return;

          this.#broadcastToRoom(currentRoomId, {
            type: 'reaction',
            peerId,
            displayName: peer.displayName,
            emoji,
          });
          break;
        }

        default:
          break;
      }
    });

    ws.on('close', () => {
      this.lobbySubscribers.delete(ws);
      if (currentRoomId) {
        this.#leaveRoom(peerId, currentRoomId);
        currentRoomId = null;
      }
    });
  }

  /**
   * Return summary list of public LAN rooms for the lobby.
   */
  getPublicRooms() {
    const list = [];
    for (const room of this.rooms.values()) {
      if (!room.listed || room.peers.size === 0) continue;
      list.push({
        roomId: room.id,
        participantCount: room.peers.size,
        participants: Array.from(room.peers.values()).map((p) => p.displayName),
        createdAt: room.createdAt,
      });
    }
    list.sort((a, b) => b.createdAt - a.createdAt);
    return list;
  }

  #leaveRoom(peerId, roomId) {
    const room = this.rooms.get(roomId);
    if (!room) return;
    const existed = room.peers.delete(peerId);
    if (!existed) return;

    if (room.peers.size === 0) {
      this.rooms.delete(roomId);
    } else {
      this.#broadcastToRoom(roomId, {
        type: 'peer-left',
        peerId,
      });
    }
    this.#broadcastLobbyUpdate();
  }

  #sanitizeMediaState(raw) {
    const s = raw && typeof raw === 'object' ? raw : {};
    return {
      audioEnabled: Boolean(s.audioEnabled),
      videoEnabled: Boolean(s.videoEnabled),
      screenSharing: Boolean(s.screenSharing),
      handRaised: Boolean(s.handRaised),
    };
  }

  #broadcastToRoom(roomId, payload, excludePeerId = null) {
    const room = this.rooms.get(roomId);
    if (!room) return;
    const encoded = JSON.stringify(payload);
    for (const peer of room.peers.values()) {
      if (peer.peerId === excludePeerId) continue;
      peer.ws.send(encoded);
    }
  }

  #broadcastLobbyUpdate() {
    if (this.lobbySubscribers.size === 0) return;
    const encoded = JSON.stringify({
      type: 'lobby-rooms',
      rooms: this.getPublicRooms(),
    });
    for (const ws of this.lobbySubscribers) {
      ws.send(encoded);
    }
  }

  #send(ws, payload) {
    ws.send(JSON.stringify(payload));
  }
}
