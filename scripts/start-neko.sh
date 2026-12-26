#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
COMPOSE_FILE="${REPO_ROOT}/docker-compose.neko.yml"

detect_lan_ip() {
  node -e '
    const os = require("node:os");
    const nets = os.networkInterfaces();
    const candidates = [];
    for (const addrs of Object.values(nets)) {
      for (const addr of addrs || []) {
        const isV4 = addr.family === "IPv4" || addr.family === 4;
        if (!isV4 || addr.internal) continue;
        candidates.push(addr.address);
      }
    }
    const isPrivate = (ip) =>
      /^10\./.test(ip) ||
      /^192\.168\./.test(ip) ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(ip);
    const chosen = candidates.find(isPrivate) || candidates[0] || "";
    if (chosen) process.stdout.write(chosen);
  '
}

if [[ -z "${NEKO_HOST_IP:-}" ]]; then
  if ! command -v node >/dev/null 2>&1; then
    echo "Error: NEKO_HOST_IP is not set and Node.js is unavailable to auto-detect a LAN IPv4 address." >&2
    echo "Set NEKO_HOST_IP=<your-lan-ip> and re-run this script." >&2
    exit 1
  fi
  NEKO_HOST_IP="$(detect_lan_ip)"
fi

if [[ -z "${NEKO_HOST_IP}" ]]; then
  echo "Error: Could not detect a non-internal LAN IPv4 address." >&2
  echo "Connect to a local network or set NEKO_HOST_IP=<your-lan-ip> manually." >&2
  exit 1
fi

export NEKO_HOST_IP
export NEKO_PORT="${NEKO_PORT:-8080}"

USER_PASSWORD="${NEKO_PASSWORD:-lancalls}"
ADMIN_PASSWORD="${NEKO_PASSWORD_ADMIN:-admin}"
NEKO_SCREEN="${NEKO_SCREEN:-1280x720@30}"
CONTAINER_NAME="lancalls-neko"

if ! command -v docker >/dev/null 2>&1; then
  echo "Error: Docker is not installed or not on PATH." >&2
  exit 1
fi

if ! docker info >/dev/null 2>&1; then
  echo "Error: Docker daemon is not running (cannot connect to docker.sock)." >&2
  echo "On macOS, install and start a container runtime first:" >&2
  echo "  • Lightweight CLI:  brew install colima && colima start" >&2
  echo "  • Docker Desktop:   brew install --cask docker  (then open Docker.app)" >&2
  exit 1
fi

if docker compose version >/dev/null 2>&1; then
  docker compose -f "${COMPOSE_FILE}" up -d
  STOP_CMD="docker compose -f docker-compose.neko.yml down"
elif command -v docker-compose >/dev/null 2>&1; then
  docker-compose -f "${COMPOSE_FILE}" up -d
  STOP_CMD="docker-compose -f docker-compose.neko.yml down"
else
  docker rm -f "${CONTAINER_NAME}" >/dev/null 2>&1 || true
  docker run -d \
    --name "${CONTAINER_NAME}" \
    --restart unless-stopped \
    --shm-size=2g \
    -p "${NEKO_PORT}:8080" \
    -p "52000:52000/udp" \
    -p "52001:52001/tcp" \
    -e "NEKO_DESKTOP_SCREEN=${NEKO_SCREEN}" \
    -e "NEKO_MEMBER_PROVIDER=multiuser" \
    -e "NEKO_MEMBER_MULTIUSER_USER_PASSWORD=${USER_PASSWORD}" \
    -e "NEKO_MEMBER_MULTIUSER_ADMIN_PASSWORD=${ADMIN_PASSWORD}" \
    -e "NEKO_WEBRTC_ICELITE=true" \
    -e "NEKO_WEBRTC_UDPMUX=52000" \
    -e "NEKO_WEBRTC_TCPMUX=52001" \
    -e "NEKO_WEBRTC_NAT1TO1=${NEKO_HOST_IP}" \
    -e "NEKO_WEBRTC_ICESERVERS_BACKEND=[]" \
    -e "NEKO_WEBRTC_ICESERVERS_FRONTEND=[]" \
    -e "NEKO_SESSION_IMPLICIT_HOSTING=${NEKO_SESSION_IMPLICIT_HOSTING:-true}" \
    -e "NEKO_SESSION_CONTROL_PROTECTION=${NEKO_SESSION_CONTROL_PROTECTION:-false}" \
    -e "NEKO_SESSION_LOCKED_CONTROLS=${NEKO_SESSION_LOCKED_CONTROLS:-false}" \
    -e "NEKO_SESSION_INACTIVE_CURSORS=${NEKO_SESSION_INACTIVE_CURSORS:-true}" \
    -e "NEKO_SERVER_PATH_PREFIX=${NEKO_SERVER_PATH_PREFIX:-/neko/}" \
    -e "NEKO_SERVER_PROXY=true" \
    ghcr.io/m1k1o/neko/chromium:latest
  STOP_CMD="docker rm -f ${CONTAINER_NAME}"
fi

echo ""
echo "Neko shared virtual browser is starting:"
echo "  Embedded URL:   https://${NEKO_HOST_IP}/neko/ (via LanCalls)"
echo "  Direct URL:     http://${NEKO_HOST_IP}:${NEKO_PORT}/neko/"
echo "  User password:  ${USER_PASSWORD}"
echo "  Admin password: ${ADMIN_PASSWORD}"
echo "  Host IP (ICE):  ${NEKO_HOST_IP}"
echo ""
echo "To stop:"
echo "  ${STOP_CMD}"
