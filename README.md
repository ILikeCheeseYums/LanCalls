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

The server prints your local and LAN URLs (for example, `https://192.168.1.42`). Open that `https://` URL on any device connected to the same local network and accept the self-signed certificate prompt once.

### Options

- Custom port: `node server.js --port 9443` (or `PORT=9443 npm start`)
- HTTP mode (for `localhost` testing or behind your own HTTPS reverse proxy): `npm run start:http`

## Joining From Outside the LAN (Port Forwarding)

To let friends outside your local network join via a port-forwarded link:

1. Forward the server TCP port (default `443`, or a custom port like `8443`) on your router to your host machine's LAN IP.
2. Start the server in WAN mode with your public IP or DDNS domain:

```bash
node server.js --wan --public-url https://your-public-ip-or-domain:8443 --port 8443
```

Or use the quick preset (uses Google STUN by default):

```bash
npm run start:wan
```

3. Open **Invite** in the top bar to copy the port-forwarded room link (`?room=...`) and share it.

### Environment Variables & Flags

- `--wan` / `WAN_MODE=1`: Enables STUN/TURN ICE servers so WebRTC traverses NATs across the internet (LAN-only mode keeps `iceServers: []`).
- `--public-url <url>` / `PUBLIC_URL`: Port-forwarded external URL shown in the **Invite** dialog and automatically added to the self-signed TLS certificate SANs.
- `STUN_URLS`: Comma-separated STUN server override (set to `none` to disable default STUN servers).
- `TURN_URL`, `TURN_USER`, `TURN_CREDENTIAL`: Optional TURN relay for strict symmetric/carrier NATs.
- `--cert <path> --key <path>` / `TLS_CERT`, `TLS_KEY`: Optional custom TLS certificate (e.g. Let's Encrypt) for a trusted browser connection without warnings.

> Note: On mobile/strict networks where direct P2P hole-punching (`NAT Direct`) fails, configure a TURN relay server (`TURN_URL`).

## Running Tests

```bash
npm test
```
