# LanCalls

A zero-dependency, peer-to-peer **LAN-based WebRTC video call** web application. Audio and video stream directly between devices on your local Wi-Fi or Ethernet network without external servers, accounts, or internet access.

## Features

- **Zero runtime dependencies**: Pure Node.js HTTPS + RFC 6455 WebSocket signaling server and vanilla ES Modules frontend.
- **Automatic LAN HTTPS**: Auto-generates a self-signed TLS certificate (`certs/`) covering `localhost` and all active LAN IPv4 addresses so browsers on phones and other laptops allow camera & microphone access.
- **Pure-LAN WebRTC**: Uses Perfect Negotiation with host ICE candidates (`iceServers: []`) for low-latency direct local-network streaming.
- **1-Click LAN Lobby**: Active rooms can be discovered automatically on the home screen by anyone on the same LAN, or kept unlisted.
- **In-Call Tools**: Mic/camera toggles, screen sharing, active speaker highlight, pin/spotlight layout, Picture-in-Picture, raise hand, emoji reactions, LAN chat, and live P2P RTT stats.

## Quick Start

```bash
npm start
```

The server prints your local and LAN URLs (for example, `https://192.168.1.42:8443`). Open that `https://` URL on any device connected to the same local network and accept the self-signed certificate prompt once.

### Options

- Custom port: `node server.js --port 9443` (or `PORT=9443 npm start`)
- HTTP mode (for `localhost` testing or behind your own HTTPS reverse proxy): `npm run start:http`

## Running Tests

```bash
npm test
```
