/**
 * Local network interface discovery, private-LAN IP validation,
 * and atomic settings persistence for the LAN Remote sidecar.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { dirname, join } from 'node:path';

const VIRTUAL_IFACE_RE = /^(?:utun|tun|tap|wg|awdl|llw|bridge|docker|veth|br-|virbr|vmnet|vboxnet|lo)/i;

function ipv4ToInt(ip) {
  const parts = String(ip || '').split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0;
}

export function normalizeIp(raw) {
  const ip = String(raw || '').trim();
  if (ip.startsWith('::ffff:')) return ip.slice(7);
  return ip;
}

export function isFakeIpRange(ip) {
  const n = ipv4ToInt(normalizeIp(ip));
  if (n === null) return false;
  // 198.18.0.0/15 (RFC 2544 benchmark range commonly used by Clash/Surge TUN Fake-IP)
  return (n & 0xfffe0000) >>> 0 === 0xc6120000;
}

export function isPrivateIp(rawIp) {
  const ip = normalizeIp(rawIp);
  if (!ip) return false;
  if (ip === '::1' || ip === 'localhost') return true;
  if (ip.toLowerCase().startsWith('fe80:') || ip.toLowerCase().startsWith('fc') || ip.toLowerCase().startsWith('fd')) {
    return true;
  }
  const n = ipv4ToInt(ip);
  if (n === null) return false;
  // 127.0.0.0/8 (loopback)
  if ((n & 0xff000000) >>> 0 === 0x7f000000) return true;
  // 10.0.0.0/8 (RFC 1918)
  if ((n & 0xff000000) >>> 0 === 0x0a000000) return true;
  // 172.16.0.0/12 (RFC 1918)
  if ((n & 0xfff00000) >>> 0 === 0xac100000) return true;
  // 192.168.0.0/16 (RFC 1918)
  if ((n & 0xffff0000) >>> 0 === 0xc0a80000) return true;
  // 100.64.0.0/10 (RFC 6598 CGNAT / Tailscale / ZeroTier private mesh)
  if ((n & 0xffc00000) >>> 0 === 0x64400000) return true;
  // 169.254.0.0/16 (link-local)
  if ((n & 0xffff0000) >>> 0 === 0xa9fe0000) return true;
  return false;
}

export function discoverLanInterfaces() {
  const raw = networkInterfaces();
  const list = [];
  let tunProxyDetected = false;

  for (const [name, addrs] of Object.entries(raw)) {
    if (!Array.isArray(addrs)) continue;
    for (const info of addrs) {
      if (info.family !== 'IPv4' || info.internal) continue;
      const address = info.address;
      const fakeIp = isFakeIpRange(address);
      const isVirtual = VIRTUAL_IFACE_RE.test(name) || fakeIp;
      if (fakeIp) tunProxyDetected = true;

      let score = 0;
      if (!isVirtual) score += 100;
      if (/^en0$/i.test(name)) score += 30;
      else if (/^(?:en\d+|wlan\d+|eth\d+|wi-?fi)/i.test(name)) score += 20;
      if (address.startsWith('192.168.')) score += 15;
      else if (address.startsWith('10.')) score += 12;
      else if (/^172\.(1[6-9]|2\d|3[01])\./.test(address)) score += 10;
      else if (address.startsWith('100.')) score += 5; // Tailscale
      if (fakeIp) score -= 200;

      list.push({
        name,
        address,
        netmask: info.netmask || '',
        virtual: isVirtual,
        fakeIp,
        recommended: false,
        score,
      });
    }
  }

  list.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
  const best = list.find((i) => !i.virtual) || list[0] || null;
  if (best) best.recommended = true;

  return {
    interfaces: list,
    recommendedIp: best ? best.address : '127.0.0.1',
    tunProxyDetected,
  };
}

export const DEFAULT_SETTINGS = {
  enabled: true,
  port: 8787,
  selectedIp: '',
  allowDesktopSend: true,
  strictLanOnly: true,
  mode: 'builtin', // 'builtin' (read-only) | 'porta_ui' (real-time, direct Language Server access)
};

/** The reverse-proxy mode was removed; its saved setting now means direct mode. */
function normalizeMode(mode) {
  return mode === 'porta_ui' || mode === 'proxy' ? 'porta_ui' : 'builtin';
}

export function atomicWriteJson(filePath, data, mode = 0o600) {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { mode });
  renameSync(tmp, filePath);
}

export class SettingsStore {
  constructor(dataDir) {
    this.filePath = join(dataDir, 'settings.json');
    this.data = this._load();
  }

  _load() {
    try {
      if (!existsSync(this.filePath)) return { ...DEFAULT_SETTINGS };
      const parsed = JSON.parse(readFileSync(this.filePath, 'utf-8'));
      const saved = parsed && typeof parsed === 'object' ? parsed : {};
      const data = { ...DEFAULT_SETTINGS, ...saved, mode: normalizeMode(saved.mode) };
      delete data.upstreamUrl; // Setting of the removed reverse-proxy mode
      return data;
    } catch {
      return { ...DEFAULT_SETTINGS };
    }
  }

  get() {
    return { ...this.data };
  }

  update(patch) {
    const next = { ...this.data };
    if (typeof patch.enabled === 'boolean') next.enabled = patch.enabled;
    if (typeof patch.allowDesktopSend === 'boolean') next.allowDesktopSend = patch.allowDesktopSend;
    if (typeof patch.strictLanOnly === 'boolean') next.strictLanOnly = patch.strictLanOnly;
    if (typeof patch.selectedIp === 'string') next.selectedIp = patch.selectedIp.trim();
    if (patch.mode === 'builtin' || patch.mode === 'proxy' || patch.mode === 'porta_ui') next.mode = normalizeMode(patch.mode);
    if (patch.port !== undefined) {
      const p = Number(patch.port);
      if (Number.isInteger(p) && p >= 1024 && p <= 65535) next.port = p;
    }
    this.data = next;
    try {
      atomicWriteJson(this.filePath, this.data, 0o600);
    } catch {
      // Keep in-memory state if disk is temporarily read-only
    }
    return this.get();
  }
}
