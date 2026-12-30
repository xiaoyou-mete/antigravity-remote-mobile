/**
 * Two-stage LAN authentication and device session manager:
 *  1. Short-lived single-use QR pairing token (60s TTL) + 6-digit manual PIN
 *     with brute-force rate limiting.
 *  2. Exchange for an HMAC-SHA256 signed revocable device session stored in an
 *     HttpOnly cookie (and accepted via Bearer header / WS query fallback).
 */
import { createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { atomicWriteJson, normalizeIp } from './network.mjs';

const COOKIE_NAME = 'aglr_session';
const PAIR_TTL_MS = 60 * 1000;
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const SESSION_REFRESH_INTERVAL_MS = 24 * 60 * 60 * 1000; // 1 day rolling cookie renewal
const MAX_PIN_ATTEMPTS = 5;
const PIN_WINDOW_MS = 60 * 1000;

function b64urlEncode(buf) {
  return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function b64urlDecode(str) {
  const pad = str.length % 4 ? '='.repeat(4 - (str.length % 4)) : '';
  return Buffer.from(str.replace(/-/g, '+').replace(/_/g, '/') + pad, 'base64');
}

const INVALID_MODEL_RE = /^(?:k|u|wv|mobile|android|linux(?:\s+\w+)?|[a-z]{2}[-_][a-z]{2})$/i;

function sanitizeDeviceModel(raw) {
  const cleaned = String(raw || '')
    .replace(/\s*Build\/.*$/i, '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
  if (cleaned.length < 2 || cleaned.length > 36) return '';
  if (INVALID_MODEL_RE.test(cleaned)) return '';
  return cleaned;
}

function sanitizeDeviceName(raw) {
  return String(raw || '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .slice(0, 48);
}

export function parseDeviceLabel(userAgent, { deviceModel = '' } = {}) {
  const ua = String(userAgent || '');
  const hintModel = sanitizeDeviceModel(deviceModel);
  let os = hintModel || 'Mobile Device';
  if (!hintModel) {
    if (/HarmonyOS|OpenHarmony/i.test(ua)) os = 'HarmonyOS';
    else if (/iPhone/i.test(ua)) os = 'iPhone';
    else if (/iPad/i.test(ua)) os = 'iPad';
    else if (/Android/i.test(ua)) {
      const m = /Android [^;)]*;\s*([^;)]+)/i.exec(ua);
      const model = m ? sanitizeDeviceModel(m[1]) : '';
      os = model || 'Android';
    } else if (/Macintosh|Mac OS X/i.test(ua)) os = 'macOS';
    else if (/Windows/i.test(ua)) os = 'Windows';
    else if (/Linux/i.test(ua)) os = 'Linux';
  }

  let browser = 'Browser';
  if (/EdgA?|EdgiOS/i.test(ua)) browser = 'Edge';
  else if (/MicroMessenger/i.test(ua)) browser = 'WeChat';
  else if (/HuaweiBrowser/i.test(ua)) browser = 'Huawei Browser';
  else if (/CriOS|Chrome/i.test(ua)) browser = 'Chrome';
  else if (/Firefox|FxiOS/i.test(ua)) browser = 'Firefox';
  else if (/Safari/i.test(ua)) browser = 'Safari';

  return `${os} · ${browser}`;
}

export function parseCookies(cookieHeader) {
  const out = {};
  for (const part of String(cookieHeader || '').split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    if (!k) continue;
    try {
      out[k] = decodeURIComponent(v);
    } catch {
      out[k] = v;
    }
  }
  return out;
}

export class AuthManager {
  constructor(dataDir, { onRevoke } = {}) {
    this.filePath = join(dataDir, 'auth.json');
    this.onRevoke = onRevoke || (() => {});
    this.state = this._load();
    this.activePair = null; // { token, pin, createdAt, expiresAt }
    this.pinAttempts = new Map(); // ip -> { count, resetAt }
    this.rotatePairingCode();
  }

  _load() {
    try {
      if (existsSync(this.filePath)) {
        const parsed = JSON.parse(readFileSync(this.filePath, 'utf-8'));
        if (parsed && typeof parsed.secret === 'string' && parsed.secret.length >= 32) {
          const devices = parsed.devices && typeof parsed.devices === 'object' ? parsed.devices : {};
          return { secret: parsed.secret, devices };
        }
      }
    } catch {
      // Regenerate below
    }
    const fresh = {
      secret: randomBytes(32).toString('hex'),
      devices: {},
    };
    this._save(fresh);
    return fresh;
  }

  _save(state = this.state) {
    try {
      atomicWriteJson(this.filePath, state, 0o600);
    } catch {
      // Non-fatal if disk is temporarily unwritable
    }
  }

  rotatePairingCode() {
    const now = Date.now();
    this.activePair = {
      token: randomBytes(20).toString('hex'),
      pin: String(randomInt(100000, 1000000)),
      createdAt: now,
      expiresAt: now + PAIR_TTL_MS,
    };
    return this.getPairingInfo();
  }

  getPairingInfo() {
    const now = Date.now();
    if (!this.activePair || now >= this.activePair.expiresAt) {
      return this.rotatePairingCode();
    }
    return {
      token: this.activePair.token,
      pin: this.activePair.pin,
      createdAt: this.activePair.createdAt,
      expiresAt: this.activePair.expiresAt,
      remainingSec: Math.max(0, Math.ceil((this.activePair.expiresAt - now) / 1000)),
    };
  }

  _checkRateLimit(ip) {
    const now = Date.now();
    const rec = this.pinAttempts.get(ip);
    if (!rec || now >= rec.resetAt) {
      this.pinAttempts.set(ip, { count: 1, resetAt: now + PIN_WINDOW_MS });
      return true;
    }
    if (rec.count >= MAX_PIN_ATTEMPTS) return false;
    rec.count += 1;
    return true;
  }

  _safeEqualStr(a, b) {
    const ba = Buffer.from(String(a || ''), 'utf-8');
    const bb = Buffer.from(String(b || ''), 'utf-8');
    if (ba.length !== bb.length || ba.length === 0) return false;
    return timingSafeEqual(ba, bb);
  }

  exchangePairing({ token, pin, ip, userAgent, customName, deviceModel }) {
    const cleanIp = normalizeIp(ip);
    const now = Date.now();

    if (!this.activePair || now >= this.activePair.expiresAt) {
      return { ok: false, status: 401, error: '配对码已过期，请在电脑端刷新二维码重试' };
    }

    let matched = false;
    if (typeof token === 'string' && token.trim()) {
      matched = this._safeEqualStr(token.trim(), this.activePair.token);
    } else if (typeof pin === 'string' && pin.trim()) {
      if (!this._checkRateLimit(cleanIp)) {
        return { ok: false, status: 429, error: '尝试次数过多，请 1 分钟后再试' };
      }
      matched = this._safeEqualStr(pin.trim().replace(/\s+/g, ''), this.activePair.pin);
    } else {
      return { ok: false, status: 400, error: '缺少配对令牌或 6 位配对码' };
    }

    if (!matched) {
      return { ok: false, status: 401, error: '配对码无效或已被使用，请重新扫码' };
    }

    // Consume immediately and rotate a fresh code for any subsequent device
    this.rotatePairingCode();

    const deviceId = randomBytes(12).toString('hex');
    const label = sanitizeDeviceName(customName) || parseDeviceLabel(userAgent, { deviceModel });
    const device = {
      id: deviceId,
      name: label,
      ip: cleanIp,
      userAgent: String(userAgent || '').slice(0, 200),
      pairedAt: now,
      lastSeenAt: now,
    };
    this.state.devices[deviceId] = device;
    this._save();

    const { sessionToken, cookieHeader } = this.issueSession(device, now);

    return {
      ok: true,
      device,
      sessionToken,
      cookieHeader,
    };
  }

  issueSession(device, now = Date.now()) {
    const sessionToken = this._signSession({
      did: device.id,
      iat: now,
      exp: now + SESSION_TTL_MS,
    });
    return {
      sessionToken,
      cookieHeader: this.buildSessionCookie(sessionToken, now),
    };
  }

  restoreSession({ token, ip } = {}) {
    const verified = this.verifySessionToken(token);
    if (!verified) {
      return { ok: false, status: 401, error: '配对状态已失效或已被电脑端移除，请重新配对' };
    }
    const now = Date.now();
    const cleanIp = normalizeIp(ip);
    verified.device.lastSeenAt = now;
    if (cleanIp) verified.device.ip = cleanIp;
    this._save();

    const { sessionToken, cookieHeader } = this.issueSession(verified.device, now);
    return {
      ok: true,
      device: verified.device,
      sessionToken,
      cookieHeader,
    };
  }

  _signSession(payload) {
    const body = b64urlEncode(JSON.stringify(payload));
    const sig = b64urlEncode(createHmac('sha256', this.state.secret).update(body).digest());
    return `aglr.${body}.${sig}`;
  }

  verifySessionToken(token) {
    if (typeof token !== 'string' || !token.startsWith('aglr.')) return null;
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const [, body, sig] = parts;
    const expected = b64urlEncode(createHmac('sha256', this.state.secret).update(body).digest());
    if (!this._safeEqualStr(sig, expected)) return null;

    let payload;
    try {
      payload = JSON.parse(b64urlDecode(body).toString('utf-8'));
    } catch {
      return null;
    }
    if (!payload || typeof payload.did !== 'string' || !Number.isFinite(payload.exp)) return null;
    if (Date.now() >= payload.exp) return null;

    const device = this.state.devices[payload.did];
    if (!device) return null;
    return { device, payload };
  }

  authenticateRequestDetailed(req, urlObj, { cookieOnly = false } = {}) {
    const cookies = parseCookies(req.headers.cookie);
    let token = cookies[COOKIE_NAME] || '';
    let via = token ? 'cookie' : '';

    if (!token && !cookieOnly) {
      const auth = String(req.headers.authorization || '');
      if (auth.toLowerCase().startsWith('bearer ')) {
        token = auth.slice(7).trim();
        if (token) via = 'bearer';
      }
    }
    if (!token && !cookieOnly && urlObj) {
      token = urlObj.searchParams.get('session') || '';
      if (token) via = 'query';
    }

    const verified = this.verifySessionToken(token);
    if (!verified) return null;

    const now = Date.now();
    const ip = normalizeIp(req.socket?.remoteAddress);
    if (now - verified.device.lastSeenAt > 15_000 || (ip && verified.device.ip !== ip)) {
      verified.device.lastSeenAt = now;
      if (ip) verified.device.ip = ip;
      this._save();
    }

    const iat = Number(verified.payload.iat);
    const shouldRefreshCookie =
      via !== 'cookie' || !Number.isFinite(iat) || now - iat >= SESSION_REFRESH_INTERVAL_MS;
    const refreshedSession = shouldRefreshCookie ? this.issueSession(verified.device, now) : null;

    return {
      device: verified.device,
      payload: verified.payload,
      via,
      refreshedSession,
    };
  }

  authenticateRequest(req, urlObj) {
    const res = this.authenticateRequestDetailed(req, urlObj);
    return res ? res.device : null;
  }

  buildSessionCookie(sessionToken, now = Date.now()) {
    const maxAgeSec = Math.floor(SESSION_TTL_MS / 1000);
    const expires = new Date(now + SESSION_TTL_MS).toUTCString();
    return `${COOKIE_NAME}=${encodeURIComponent(sessionToken)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}; Expires=${expires}`;
  }

  buildClearCookie() {
    return `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT`;
  }

  listDevices(onlineDeviceIds = new Set()) {
    return Object.values(this.state.devices)
      .map((d) => ({
        id: d.id,
        name: d.name,
        ip: d.ip,
        pairedAt: d.pairedAt,
        lastSeenAt: d.lastSeenAt,
        online: onlineDeviceIds.has(d.id),
      }))
      .sort((a, b) => Number(b.online) - Number(a.online) || b.lastSeenAt - a.lastSeenAt);
  }

  renameDevice(deviceId, newName) {
    const device = this.state.devices[deviceId];
    if (!device) return false;
    const clean = sanitizeDeviceName(newName);
    if (!clean) return false;
    device.name = clean;
    this._save();
    return true;
  }

  revokeDevice(deviceId) {
    if (!this.state.devices[deviceId]) return false;
    delete this.state.devices[deviceId];
    this._save();
    this.onRevoke([deviceId]);
    return true;
  }

  revokeAll() {
    const ids = Object.keys(this.state.devices);
    this.state.devices = {};
    this.state.secret = randomBytes(32).toString('hex');
    this._save();
    this.rotatePairingCode();
    this.onRevoke(ids);
    return ids.length;
  }
}
