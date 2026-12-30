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

export const WEBHOOK_PROVIDERS = new Set(['bark', 'feishu', 'wecom', 'dingtalk', 'ntfy', 'telegram', 'custom']);
export const NOTIFICATION_SCOPES = new Set(['all', 'mobile_only']);
export const DESKTOP_MUTE_MODES = new Set(['active', 'unlocked', 'off']);

export const DEFAULT_NOTIFICATION_SETTINGS = {
  enabled: true,
  inAppEnabled: true,
  soundEnabled: false,
  events: {
    approval: true,
    completed: true,
    error: true,
  },
  scope: 'all',
  graceSeconds: 5,
  completedGraceSeconds: 15,
  desktopMuteMode: 'active',
  desktopIdleSeconds: 60,
  webhook: {
    enabled: false,
    provider: 'bark',
    url: '',
    telegramChatId: '',
    customTemplate: '',
  },
};

export function sanitizeNotificationSettings(raw, base = DEFAULT_NOTIFICATION_SETTINGS) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const b = base && typeof base === 'object' ? base : DEFAULT_NOTIFICATION_SETTINGS;
  const srcEvents = src.events && typeof src.events === 'object' ? src.events : {};
  const baseEvents = b.events && typeof b.events === 'object' ? b.events : DEFAULT_NOTIFICATION_SETTINGS.events;
  const srcWebhook = src.webhook && typeof src.webhook === 'object' ? src.webhook : {};
  const baseWebhook = b.webhook && typeof b.webhook === 'object' ? b.webhook : DEFAULT_NOTIFICATION_SETTINGS.webhook;

  let graceSeconds = Number.isInteger(b.graceSeconds) ? b.graceSeconds : DEFAULT_NOTIFICATION_SETTINGS.graceSeconds;
  if (src.graceSeconds !== undefined) {
    const g = Math.round(Number(src.graceSeconds));
    if (Number.isFinite(g) && g >= 0 && g <= 60) graceSeconds = g;
  }

  let completedGraceSeconds = Number.isInteger(b.completedGraceSeconds)
    ? b.completedGraceSeconds
    : DEFAULT_NOTIFICATION_SETTINGS.completedGraceSeconds;
  if (src.completedGraceSeconds !== undefined) {
    const cg = Math.round(Number(src.completedGraceSeconds));
    if (Number.isFinite(cg) && cg >= 0 && cg <= 120) completedGraceSeconds = cg;
  }

  const desktopMuteMode =
    typeof src.desktopMuteMode === 'string' && DESKTOP_MUTE_MODES.has(src.desktopMuteMode)
      ? src.desktopMuteMode
      : DESKTOP_MUTE_MODES.has(b.desktopMuteMode)
        ? b.desktopMuteMode
        : 'active';

  let desktopIdleSeconds = Number.isInteger(b.desktopIdleSeconds)
    ? b.desktopIdleSeconds
    : DEFAULT_NOTIFICATION_SETTINGS.desktopIdleSeconds;
  if (src.desktopIdleSeconds !== undefined) {
    const di = Math.round(Number(src.desktopIdleSeconds));
    if (Number.isFinite(di) && di >= 10 && di <= 600) desktopIdleSeconds = di;
  }

  const provider =
    typeof srcWebhook.provider === 'string' && WEBHOOK_PROVIDERS.has(srcWebhook.provider)
      ? srcWebhook.provider
      : WEBHOOK_PROVIDERS.has(baseWebhook.provider)
        ? baseWebhook.provider
        : 'bark';

  const scope =
    typeof src.scope === 'string' && NOTIFICATION_SCOPES.has(src.scope)
      ? src.scope
      : NOTIFICATION_SCOPES.has(base.scope)
        ? base.scope
        : 'all';

  let url = typeof baseWebhook.url === 'string' ? baseWebhook.url : '';
  if (typeof srcWebhook.url === 'string') {
    const trimmed = srcWebhook.url.trim();
    if (!trimmed || /^https?:\/\//i.test(trimmed)) {
      url = trimmed.slice(0, 2048);
    }
  }

  const telegramChatId =
    typeof srcWebhook.telegramChatId === 'string'
      ? srcWebhook.telegramChatId.trim().slice(0, 128)
      : typeof baseWebhook.telegramChatId === 'string'
        ? baseWebhook.telegramChatId
        : '';

  const customTemplate =
    typeof srcWebhook.customTemplate === 'string'
      ? srcWebhook.customTemplate.slice(0, 4096)
      : typeof baseWebhook.customTemplate === 'string'
        ? baseWebhook.customTemplate
        : '';

  return {
    enabled: typeof src.enabled === 'boolean' ? src.enabled : Boolean(b.enabled),
    inAppEnabled: typeof src.inAppEnabled === 'boolean' ? src.inAppEnabled : Boolean(b.inAppEnabled),
    soundEnabled: typeof src.soundEnabled === 'boolean' ? src.soundEnabled : Boolean(b.soundEnabled),
    events: {
      approval: typeof srcEvents.approval === 'boolean' ? srcEvents.approval : Boolean(baseEvents.approval),
      completed: typeof srcEvents.completed === 'boolean' ? srcEvents.completed : Boolean(baseEvents.completed),
      error: typeof srcEvents.error === 'boolean' ? srcEvents.error : Boolean(baseEvents.error),
    },
    scope,
    graceSeconds,
    completedGraceSeconds,
    desktopMuteMode,
    desktopIdleSeconds,
    webhook: {
      enabled: typeof srcWebhook.enabled === 'boolean' ? srcWebhook.enabled : Boolean(baseWebhook.enabled),
      provider,
      url,
      telegramChatId,
      customTemplate,
    },
  };
}

export const DEFAULT_SETTINGS = {
  enabled: true,
  port: 8787,
  selectedIp: '',
  strictLanOnly: true,
  notifications: sanitizeNotificationSettings(),
};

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
      const data = { ...DEFAULT_SETTINGS };
      if (typeof saved.enabled === 'boolean') data.enabled = saved.enabled;
      if (typeof saved.strictLanOnly === 'boolean') data.strictLanOnly = saved.strictLanOnly;
      if (typeof saved.selectedIp === 'string') data.selectedIp = saved.selectedIp.trim();
      if (saved.port !== undefined) {
        const p = Number(saved.port);
        if (Number.isInteger(p) && p >= 1024 && p <= 65535) data.port = p;
      }
      data.notifications = sanitizeNotificationSettings(saved.notifications, DEFAULT_NOTIFICATION_SETTINGS);
      return data;
    } catch {
      return { ...DEFAULT_SETTINGS, notifications: sanitizeNotificationSettings() };
    }
  }

  get() {
    return {
      ...this.data,
      notifications: sanitizeNotificationSettings(this.data.notifications, DEFAULT_NOTIFICATION_SETTINGS),
    };
  }

  update(patch) {
    const next = this.get();
    if (typeof patch.enabled === 'boolean') next.enabled = patch.enabled;
    if (typeof patch.strictLanOnly === 'boolean') next.strictLanOnly = patch.strictLanOnly;
    if (typeof patch.selectedIp === 'string') next.selectedIp = patch.selectedIp.trim();
    if (patch.port !== undefined) {
      const p = Number(patch.port);
      if (Number.isInteger(p) && p >= 1024 && p <= 65535) next.port = p;
    }
    if (patch.notifications && typeof patch.notifications === 'object') {
      next.notifications = sanitizeNotificationSettings(patch.notifications, next.notifications);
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
