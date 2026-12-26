import net from 'node:net';
import os from 'node:os';

export const DEFAULT_STUN_URLS = [
  'stun:stun.l.google.com:19302',
  'stun:stun1.l.google.com:19302',
];

/**
 * Return non-internal IPv4 addresses bound to active network interfaces.
 * @returns {Array<{ interfaceName: string, address: string }>}
 */
export function getLanIPv4Addresses() {
  const interfaces = os.networkInterfaces();
  const results = [];

  for (const [interfaceName, entries] of Object.entries(interfaces)) {
    if (!entries) continue;
    for (const entry of entries) {
      const isIPv4 = entry.family === 'IPv4' || entry.family === 4;
      if (isIPv4 && !entry.internal) {
        results.push({ interfaceName, address: entry.address });
      }
    }
  }

  return results;
}

/**
 * Build shareable URLs for local and LAN clients.
 * @param {object} options
 * @param {'http'|'https'} options.protocol
 * @param {number} options.port
 * @returns {{ localUrl: string, lanUrls: Array<{ interfaceName: string, address: string, url: string }> }}
 */
export function getServerUrls({ protocol, port }) {
  const isDefaultPort =
    (protocol === 'https' && port === 443) ||
    (protocol === 'http' && port === 80);
  const portSuffix = isDefaultPort ? '' : `:${port}`;

  const localUrl = `${protocol}://localhost${portSuffix}`;
  const lanUrls = getLanIPv4Addresses().map(({ interfaceName, address }) => ({
    interfaceName,
    address,
    url: `${protocol}://${address}${portSuffix}`,
  }));

  return { localUrl, lanUrls };
}

/**
 * Validate and normalize an external port-forwarded URL (http/https only).
 * @param {string|undefined|null} raw
 * @returns {string|null}
 */
export function normalizePublicUrl(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.origin + parsed.pathname.replace(/\/+$/, '');
  } catch {
    return null;
  }
}

/**
 * Extract SAN DNS names and IP addresses from a public URL for TLS certs.
 * @param {string|null|undefined} urlString
 * @returns {{ dns: string[], ips: string[] }}
 */
export function extractSanEntries(urlString) {
  const normalized = normalizePublicUrl(urlString);
  if (!normalized) return { dns: [], ips: [] };
  const hostname = new URL(normalized).hostname.replace(/^\[|\]$/g, '');
  if (!hostname) return { dns: [], ips: [] };
  if (net.isIP(hostname) !== 0) {
    return { dns: [], ips: [hostname] };
  }
  return { dns: [hostname], ips: [] };
}

/**
 * Build WebRTC iceServers configuration for LAN-only or WAN/port-forwarded calls.
 * @param {object} options
 * @param {boolean} [options.wanEnabled=false]
 * @param {string} [options.stunUrls]
 * @param {string} [options.turnUrl]
 * @param {string} [options.turnUser]
 * @param {string} [options.turnCredential]
 * @returns {Array<{ urls: string | string[], username?: string, credential?: string }>}
 */
export function buildIceServers({
  wanEnabled = false,
  stunUrls = '',
  turnUrl = '',
  turnUser = '',
  turnCredential = '',
} = {}) {
  const servers = [];
  const rawStun = typeof stunUrls === 'string' ? stunUrls.trim() : '';
  const rawTurn = typeof turnUrl === 'string' ? turnUrl.trim() : '';

  if (wanEnabled) {
    if (rawStun.toLowerCase() !== 'none') {
      const parsedStun = rawStun
        ? rawStun
            .split(',')
            .map((u) => u.trim())
            .filter(Boolean)
        : DEFAULT_STUN_URLS;
      if (parsedStun.length > 0) {
        servers.push({ urls: parsedStun });
      }
    }
  }

  if (rawTurn) {
    const entry = { urls: rawTurn };
    if (turnUser) entry.username = turnUser;
    if (turnCredential) entry.credential = turnCredential;
    servers.push(entry);
  }

  return servers;
}
