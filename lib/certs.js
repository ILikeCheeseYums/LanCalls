import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getLanIPv4Addresses } from './network.js';

/**
 * Check whether an existing cert still covers the current LAN IPs and is valid.
 * @param {string} metaPath
 * @param {string[]} expectedIps
 * @returns {boolean}
 */
function isCertCurrent(metaPath, certPath, keyPath, expectedIps) {
  if (!fs.existsSync(certPath) || !fs.existsSync(keyPath) || !fs.existsSync(metaPath)) {
    return false;
  }
  try {
    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    const ageMs = Date.now() - (meta.createdAt || 0);
    const maxAgeMs = 30 * 24 * 60 * 60 * 1000; // Refresh every 30 days
    if (ageMs > maxAgeMs) return false;

    const existingSet = new Set(meta.ips || []);
    return expectedIps.every((ip) => existingSet.has(ip));
  } catch {
    return false;
  }
}

/**
 * Ensure a self-signed TLS certificate exists for localhost and all current LAN IPs.
 * Browsers require HTTPS (secure context) for getUserMedia on non-localhost LAN origins.
 * @param {string} certDir
 * @returns {{ key: Buffer, cert: Buffer, certPath: string, keyPath: string }}
 */
export function ensureSelfSignedCert(certDir) {
  fs.mkdirSync(certDir, { recursive: true });

  const keyPath = path.join(certDir, 'server.key');
  const certPath = path.join(certDir, 'server.crt');
  const metaPath = path.join(certDir, 'cert-meta.json');
  const opensslConfigPath = path.join(certDir, 'openssl.cnf');

  const lanIps = getLanIPv4Addresses().map((item) => item.address);
  const allIps = Array.from(new Set(['127.0.0.1', ...lanIps]));

  if (!isCertCurrent(metaPath, certPath, keyPath, allIps)) {
    const hostname = os.hostname().replace(/[^a-zA-Z0-9.-]/g, '');
    const dnsNames = ['localhost'];
    if (hostname) {
      dnsNames.push(hostname);
      if (!hostname.endsWith('.local')) {
        dnsNames.push(`${hostname}.local`);
      }
    }

    const sanLines = [
      ...Array.from(new Set(dnsNames)).map((dns, idx) => `DNS.${idx + 1} = ${dns}`),
      ...allIps.map((ip, idx) => `IP.${idx + 1} = ${ip}`),
    ];

    const opensslConfig = `[req]
default_bits = 2048
prompt = no
default_md = sha256
x509_extensions = v3_req
distinguished_name = dn

[dn]
CN = LanCalls Local Server

[v3_req]
subjectAltName = @alt_names
keyUsage = digitalSignature, keyEncipherment
extendedKeyUsage = serverAuth

[alt_names]
${sanLines.join('\n')}
`;

    fs.writeFileSync(opensslConfigPath, opensslConfig, 'utf8');

    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-nodes',
        '-days',
        '365',
        '-newkey',
        'rsa:2048',
        '-keyout',
        keyPath,
        '-out',
        certPath,
        '-config',
        opensslConfigPath,
      ],
      { stdio: 'pipe' }
    );

    fs.writeFileSync(
      metaPath,
      JSON.stringify({ createdAt: Date.now(), ips: allIps, dns: dnsNames }, null, 2),
      'utf8'
    );
  }

  return {
    key: fs.readFileSync(keyPath),
    cert: fs.readFileSync(certPath),
    certPath,
    keyPath,
  };
}
