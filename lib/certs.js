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
function isCertCurrent(metaPath, certPath, keyPath, expectedIps, expectedDns) {
  if (!fs.existsSync(certPath) || !fs.existsSync(keyPath) || !fs.existsSync(metaPath)) {
    return false;
  }
  try {
    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    const ageMs = Date.now() - (meta.createdAt || 0);
    const maxAgeMs = 30 * 24 * 60 * 60 * 1000; // Refresh every 30 days
    if (ageMs > maxAgeMs) return false;

    const existingIps = new Set(meta.ips || []);
    const existingDns = new Set(meta.dns || []);
    return (
      expectedIps.every((ip) => existingIps.has(ip)) &&
      expectedDns.every((dns) => existingDns.has(dns))
    );
  } catch {
    return false;
  }
}

/**
 * Ensure a self-signed TLS certificate exists for localhost, LAN IPs, and optional external SANs.
 * Browsers require HTTPS (secure context) for getUserMedia on non-localhost origins.
 * @param {string} certDir
 * @param {{ extraDns?: string[], extraIps?: string[] }} [options]
 * @returns {{ key: Buffer, cert: Buffer, certPath: string, keyPath: string }}
 */
export function ensureSelfSignedCert(certDir, options = {}) {
  fs.mkdirSync(certDir, { recursive: true });

  const keyPath = path.join(certDir, 'server.key');
  const certPath = path.join(certDir, 'server.crt');
  const metaPath = path.join(certDir, 'cert-meta.json');
  const opensslConfigPath = path.join(certDir, 'openssl.cnf');

  const lanIps = getLanIPv4Addresses().map((item) => item.address);
  const allIps = Array.from(new Set(['127.0.0.1', ...lanIps, ...(options.extraIps || [])]));

  const hostname = os.hostname().replace(/[^a-zA-Z0-9.-]/g, '');
  const baseDns = ['localhost'];
  if (hostname) {
    baseDns.push(hostname);
    if (!hostname.endsWith('.local')) {
      baseDns.push(`${hostname}.local`);
    }
  }
  const dnsNames = Array.from(new Set([...baseDns, ...(options.extraDns || [])]));

  if (!isCertCurrent(metaPath, certPath, keyPath, allIps, dnsNames)) {
    const sanLines = [
      ...dnsNames.map((dns, idx) => `DNS.${idx + 1} = ${dns}`),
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
