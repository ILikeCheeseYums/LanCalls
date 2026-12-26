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

## Shared Virtual Browser (Neko)

LanCalls integrates with [Neko](https://neko.m1k1o.net/) (a Dockerized Chromium browser) so everyone in a call can watch movies, YouTube, or listen to music together with synced video and stereo audio. Only the host server needs internet access; participants stream the browser over the LAN.

### Quick Start

```bash
./scripts/start-neko.sh
```

The script auto-detects the host's primary LAN IPv4 address for WebRTC ICE, starts `docker-compose.neko.yml`, and prints the Neko URL, default passwords, and stop command (`docker compose -f docker-compose.neko.yml down`).

### Environment Variables

- `NEKO_PORT` (default `8080`): Local TCP port exposed by Neko and targeted by the `/neko/` reverse proxy when `NEKO_PROXY_TARGET` is unset.
- `NEKO_PROXY_TARGET` (default `http://127.0.0.1:<NEKO_PORT>`): Upstream URL proxied by LanCalls at `/neko/` (same-origin HTTPS, so it embeds directly with no mixed-content errors).
- `NEKO_URL` (default `/neko/`): Full URL override returned by LanCalls `/api/info` if you host Neko elsewhere instead of using the built-in proxy.
- `NEKO_PASSWORD` (default `lancalls`): Viewer/user password for Neko.
- `NEKO_PASSWORD_ADMIN` (default `admin`): Admin password for Neko.
- `NEKO_SCREEN` (default `1280x720@30`): Virtual display resolution and frame rate.
- `NEKO_HOST_IP`: Explicit host LAN IPv4 address for `NEKO_WEBRTC_NAT1TO1` (auto-detected by `scripts/start-neko.sh` if unset).
- `NEKO_SESSION_IMPLICIT_HOSTING` (default `true`): Lets any participant click/type to immediately take control without passing a lock.
- `NEKO_SESSION_CONTROL_PROTECTION` (default `false`): Allows regular users to take control even without an admin in the room.
- `NEKO_SESSION_LOCKED_CONTROLS` (default `false`): Starts Neko with controls unlocked for all users.
- `NEKO_SESSION_INACTIVE_CURSORS` (default `true`): Displays other participants' cursors on screen.

### Firewall Ports

Allow inbound LAN traffic on:
- `8080/tcp` (or your custom `NEKO_PORT`) for the Neko web UI and signaling.
- `52000/udp` and `52001/tcp` for Neko WebRTC media (ICE-Lite UDP/TCP mux).

### Notes

- **Mixed content**: Modern browsers block embedding an `http://` iframe inside an `https://` LanCalls page. In that case, LanCalls opens Neko in a new tab unless you serve Neko over HTTPS and set `NEKO_URL=https://...` on the LanCalls server.
- **DRM limitations**: Paid DRM streaming services (e.g., Netflix, Disney+, Prime Video) may block playback or show a black screen inside virtualized Chromium.

## Running Tests

```bash
npm test
```
