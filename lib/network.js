import os from 'node:os';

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
