/**
 * Antigravity LAN Remote Hub Sidecar.
 *
 * Runs inside Antigravity Desktop App (via official `sidecar_sdk` SidecarApp)
 * and simultaneously hosts a zero-relay LAN HTTP + WebSocket server for mobile
 * browsers, featuring two-stage QR code authentication and direct Language
 * Server streaming with remote approvals.
 */
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { AntigravityBridge } from './lib/antigravity.mjs';
import { AuthManager } from './lib/auth.mjs';
import { readHostUiLocale } from './lib/host_locale.mjs';
import { readJsonBody, sendJson, sendText } from './lib/http_utils.mjs';
import { createLsApi } from './lib/ls/api.mjs';
import { LSDiscovery, seedInstanceFromEnv } from './lib/ls/discovery.mjs';
import { ConversationRouter, defaultAffinityFile } from './lib/ls/routing.mjs';
import { RPCClient } from './lib/ls/rpc.mjs';
import { syncPluginManifestLocale } from './lib/manifest_i18n.mjs';
import { readImageFile, resolveAppDataDir } from './lib/media.mjs';
import { discoverLanInterfaces, isPrivateIp, normalizeIp, SettingsStore } from './lib/network.mjs';
import { NotificationManager } from './lib/notifications.mjs';
import { startPanelHost } from './lib/panel_host.mjs';
import { qrToSvg } from './lib/qrcode.mjs';
import { PluginUpdater, readPluginManifest } from './lib/updater.mjs';
import { upgradeWebSocket } from './lib/ws.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DEFAULT_PLUGIN_DIR = resolve(__dirname, '..', '..');

const APP_UI_PUBLIC_STATIC = {
  '/manifest.json': ['mobile/manifest.json', 'application/manifest+json; charset=utf-8'],
  '/icon.svg': ['mobile/icon.svg', 'image/svg+xml'],
  '/markdown.js': ['mobile/markdown.js', 'application/javascript; charset=utf-8'],
  '/app.js': ['mobile/app.js', 'application/javascript; charset=utf-8'],
};

const MODULAR_ASSET_RE = /^\/(css|js)\/([a-zA-Z0-9_-]+)\.(css|js)$/;

function resolveStaticAsset(pathname) {
  if (APP_UI_PUBLIC_STATIC[pathname]) {
    return APP_UI_PUBLIC_STATIC[pathname];
  }
  const m = MODULAR_ASSET_RE.exec(pathname);
  if (!m) return null;
  const [, dir, base, ext] = m;
  if (dir !== ext) return null;
  const mime = ext === 'css' ? 'text/css; charset=utf-8' : 'application/javascript; charset=utf-8';
  return [`mobile/${dir}/${base}.${ext}`, mime];
}

function injectHostLocaleHtml(html, hostLocale) {
  if (!hostLocale) return html;
  return html.replace(/<html\b([^>]*)>/i, (_match, attrs) => {
    const cleanAttrs = String(attrs || '')
      .replace(/\s+lang=(?:"[^"]*"|'[^']*'|[^\s>]+)/i, '')
      .replace(/\s+data-host-locale=(?:"[^"]*"|'[^']*'|[^\s>]+)/i, '');
    return `<html lang="${hostLocale}" data-host-locale="${hostLocale}"${cleanAttrs}>`;
  });
}

function resolveDataDir() {
  return (
    process.env.LAN_REMOTE_DATA_DIR ||
    process.env.ANTIGRAVITY_EXECUTABLE_DATA_DIR ||
    join(homedir(), '.gemini', 'config', 'plugins', 'lan-remote', '.data')
  );
}

export function createRemoteHub({
  dataDir = resolveDataDir(),
  pluginDir = DEFAULT_PLUGIN_DIR,
  appDataDir = resolveAppDataDir(),
  homeDir = homedir(),
  lsAddress = process.env.ANTIGRAVITY_LS_ADDRESS || '',
  csrfToken = process.env.ANTIGRAVITY_CSRF_TOKEN || '',
  listenHost = '0.0.0.0',
  portOverride = null,
  lsOptions = {},
  updaterOptions = {},
  notificationOptions = {},
  manifestLocaleOptions = {},
  syncManifestLocale = true,
} = {}) {
  let lastSyncedManifestLocale = '';

  function currentHostLocale() {
    return readHostUiLocale(manifestLocaleOptions);
  }

  function syncManifestIfNeeded(hostLocaleOverride = null, { force = false } = {}) {
    if (!syncManifestLocale) return null;
    const hostLocale = hostLocaleOverride !== null ? hostLocaleOverride : currentHostLocale();
    if (!hostLocale) return null;
    if (!force && hostLocale === lastSyncedManifestLocale) return null;
    const result = syncPluginManifestLocale(pluginDir, {
      ...manifestLocaleOptions,
      locale: hostLocale,
    });
    if (result.ok) {
      lastSyncedManifestLocale = hostLocale;
    }
    return result;
  }

  // Sync installed plugin.json & sidecar.json with Antigravity UI language on startup.
  syncManifestIfNeeded(null, { force: true });

  const version = readPluginManifest(pluginDir).version;
  const updater = new PluginUpdater({ pluginDir, manifestLocaleOptions, ...updaterOptions });
  const settingsStore = new SettingsStore(dataDir);
  if (portOverride !== null) {
    settingsStore.data.port = portOverride;
  }

  const bridge = new AntigravityBridge({ lsAddress, csrfToken });

  const lsDiscovery = new LSDiscovery({
    seed: seedInstanceFromEnv(lsAddress, csrfToken),
    ...lsOptions,
  });
  const lsRouter = new ConversationRouter({
    discovery: lsDiscovery,
    rpc: new RPCClient(lsDiscovery),
    affinityFile: defaultAffinityFile(dataDir),
  });
  const lsApi = createLsApi({
    router: lsRouter,
    bridge,
    homeDir,
    logger: { warn: console.warn, error: console.error },
  });

  const wsClients = new Set();

  let lsStatus = {
    ok: false,
    count: 0,
    instances: [],
    latencyMs: null,
    error: '',
    checkedAt: 0,
  };
  let lsProbeInFlight = null;

  let lanServer = null;
  let lanState = {
    running: false,
    listenPort: settingsStore.get().port,
    error: '',
  };

  function getCurrentBaseUrl() {
    const net = resolveActiveIp();
    const port = lanState.running ? lanState.listenPort : settingsStore.get().port;
    return `http://${net.activeIp}:${port}`;
  }

  const notifications = new NotificationManager({
    settingsStore,
    lsApi,
    router: lsRouter,
    getBaseUrl: getCurrentBaseUrl,
    logger: { warn: console.warn, error: console.error },
    ...notificationOptions,
  });

  lsApi.signals.on('mobile_activity', (id) => notifications.touchMobileConversation(id));
  lsApi.signals.on('user_cancel', (id) => notifications.markUserCanceled(id));

  const auth = new AuthManager(dataDir, {
    onRevoke: (revokedIds) => {
      const idSet = new Set(revokedIds);
      for (const id of idSet) notifications.revokeDevice(id);
      for (const client of [...wsClients]) {
        if (idSet.has(client.meta.deviceId)) {
          client.sendJson({ type: 'revoked', reason: '此设备已被电脑端移除配对' });
          client.close(4401, 'Revoked');
        }
      }
    },
  });

  async function handleExchangePairing(req, res, remoteIp) {
    let body;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      return sendJson(res, 400, { error: err.message });
    }
    const result = auth.exchangePairing({
      token: body.token,
      pin: body.pin,
      customName: body.deviceName,
      deviceModel: body.deviceModel,
      ip: remoteIp,
      userAgent: req.headers['user-agent'] || '',
    });
    if (!result.ok) {
      return sendJson(res, result.status || 401, { error: result.error });
    }
    return sendJson(
      res,
      200,
      {
        ok: true,
        device: { id: result.device.id, name: result.device.name, ip: result.device.ip },
        sessionToken: result.sessionToken,
      },
      { 'Set-Cookie': result.cookieHeader }
    );
  }

  async function handleRestoreSession(req, res, remoteIp) {
    let body = {};
    try {
      body = await readJsonBody(req);
    } catch (err) {
      return sendJson(res, 400, { error: err.message });
    }
    let token = typeof body?.sessionToken === 'string' ? body.sessionToken.trim() : '';
    if (!token && typeof body?.token === 'string') token = body.token.trim();
    if (!token) {
      const authHeader = String(req.headers.authorization || '');
      if (authHeader.toLowerCase().startsWith('bearer ')) token = authHeader.slice(7).trim();
    }
    if (!token) {
      const existing = auth.authenticateRequestDetailed(req, null, { cookieOnly: true });
      if (existing) {
        const refreshed = existing.refreshedSession || auth.issueSession(existing.device);
        return sendJson(
          res,
          200,
          {
            ok: true,
            device: { id: existing.device.id, name: existing.device.name, ip: existing.device.ip },
            sessionToken: refreshed.sessionToken,
          },
          { 'Set-Cookie': refreshed.cookieHeader }
        );
      }
      return sendJson(res, 401, { ok: false, error: '缺少会话凭证，请重新配对' }, { 'Set-Cookie': auth.buildClearCookie() });
    }

    const result = auth.restoreSession({ token, ip: remoteIp });
    if (!result.ok) {
      return sendJson(res, result.status || 401, { ok: false, error: result.error }, { 'Set-Cookie': auth.buildClearCookie() });
    }
    return sendJson(
      res,
      200,
      {
        ok: true,
        device: { id: result.device.id, name: result.device.name, ip: result.device.ip },
        sessionToken: result.sessionToken,
      },
      { 'Set-Cookie': result.cookieHeader }
    );
  }

  function serveBrainMedia(res, url, extraRoots = []) {
    const target = url.searchParams.get('path') || url.searchParams.get('uri') || '';
    const media = readImageFile(appDataDir, target, { extraRoots });
    if (!media) return sendJson(res, 404, { error: 'Media not found' });
    const headers = {
      'Content-Type': media.mime,
      'Cache-Control': 'private, max-age=3600',
      'X-Content-Type-Options': 'nosniff',
    };
    if (media.isSvg) {
      headers['Content-Security-Policy'] = "sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'";
    }
    res.writeHead(200, headers);
    res.end(media.data);
  }

  function onlineDeviceIds() {
    const ids = new Set();
    for (const c of wsClients) {
      if (!c.closed && c.meta.deviceId) ids.add(c.meta.deviceId);
    }
    for (const s of notifications.sseClients.values()) {
      if (s.deviceId) ids.add(s.deviceId);
    }
    return ids;
  }

  function refreshLsStatus(force = false) {
    if (lsProbeInFlight) return lsProbeInFlight;
    const startedAt = Date.now();
    lsProbeInFlight = lsDiscovery
      .getInstances(force)
      .then((list) => {
        lsStatus = {
          ok: list.length > 0,
          count: list.length,
          instances: list.map((i) => ({
            pid: i.pid,
            port: i.httpsPort,
            workspaceId: i.workspaceId || '',
            source: i.source,
          })),
          latencyMs: Date.now() - startedAt,
          error: list.length > 0 ? '' : '未发现运行中的 Antigravity Language Server，请确认桌面 App 已启动',
          checkedAt: Date.now(),
        };
        return lsStatus;
      })
      .catch((err) => {
        lsStatus = {
          ok: false,
          count: 0,
          instances: [],
          latencyMs: null,
          error: String(err?.message || err),
          checkedAt: Date.now(),
        };
        return lsStatus;
      })
      .finally(() => {
        lsProbeInFlight = null;
      });
    return lsProbeInFlight;
  }

  async function probeLsNow() {
    await refreshLsStatus(true);
    return getPanelState();
  }

  function resolveActiveIp() {
    const discovery = discoverLanInterfaces();
    const { selectedIp } = settingsStore.get();
    const validSelected = selectedIp && discovery.interfaces.some((i) => i.address === selectedIp);
    const activeIp = validSelected ? selectedIp : discovery.recommendedIp;
    return { ...discovery, activeIp };
  }

  function getPanelState() {
    const settings = settingsStore.get();
    const net = resolveActiveIp();
    const port = lanState.running ? lanState.listenPort : settings.port;
    const baseUrl = `http://${net.activeIp}:${port}`;
    const pairing = auth.getPairingInfo();
    const pairUrl = `${baseUrl}/__aglr/pair#${pairing.token}`;

    if (!lsProbeInFlight && Date.now() - lsStatus.checkedAt > 5000) {
      refreshLsStatus(false).catch(() => {});
    }

    const hostLocale = currentHostLocale();
    syncManifestIfNeeded(hostLocale);

    return {
      version,
      hostLocale,
      settings,
      lan: {
        running: lanState.running,
        listenPort: port,
        error: lanState.error,
        activeIp: net.activeIp,
        interfaces: net.interfaces,
        tunProxyDetected: net.tunProxyDetected,
        baseUrl,
        pairUrl,
      },
      ls: lsStatus,
      notifications: notifications.getPresenceSummary(),
      update: updater.getState(),
      pairing: {
        pin: pairing.pin,
        remainingSec: pairing.remainingSec,
        expiresAt: pairing.expiresAt,
        qrSvg: qrToSvg(pairUrl, { margin: 3, dark: '#0f172a', light: '#ffffff' }),
      },
      devices: auth.listDevices(onlineDeviceIds()),
      diagnostics: {
        conversationService: bridge.getStatus(),
        appDataDir,
      },
    };
  }

  const keepaliveTimer = setInterval(() => {
    syncManifestIfNeeded();
    const now = Date.now();
    for (const client of [...wsClients]) {
      if (client.closed) {
        wsClients.delete(client);
        continue;
      }
      if (now - client.lastPongAt > 45_000) {
        client.close(4000, 'Heartbeat timeout');
        continue;
      }
      client.ping('hb');
    }
  }, 15_000);
  keepaliveTimer.unref?.();

  function sendGatewayPairPage(res) {
    try {
      const rawHtml = readFileSync(join(__dirname, 'mobile', 'gateway_pair.html'), 'utf-8');
      const html = injectHostLocaleHtml(rawHtml, currentHostLocale());
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(html);
    } catch {
      sendText(res, 500, 'Gateway pairing page missing', 'text/plain; charset=utf-8');
    }
  }

  async function handleLanRequest(req, res) {
    const settings = settingsStore.get();
    const remoteIp = normalizeIp(req.socket?.remoteAddress);
    if (settings.strictLanOnly && !isPrivateIp(remoteIp)) {
      return sendJson(res, 403, { error: 'LAN access only' });
    }

    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = url.pathname;
    const method = (req.method || 'GET').toUpperCase();

    if (method === 'GET' && pathname === '/__aglr/ping') {
      return sendJson(res, 200, { ok: true, version, serverTime: Date.now() });
    }
    if (method === 'GET' && pathname === '/__aglr/pair') {
      return sendGatewayPairPage(res);
    }
    if (method === 'GET' && pathname === '/__aglr/auth/me') {
      const cookieOnly = url.searchParams.get('cookieOnly') === '1';
      const authResult = auth.authenticateRequestDetailed(req, url, { cookieOnly });
      const extraHeaders = {};
      const payload = {
        authenticated: Boolean(authResult),
        via: authResult?.via || null,
        device: authResult ? { id: authResult.device.id, name: authResult.device.name, ip: authResult.device.ip } : null,
      };
      if (authResult?.refreshedSession) {
        extraHeaders['Set-Cookie'] = authResult.refreshedSession.cookieHeader;
        payload.sessionToken = authResult.refreshedSession.sessionToken;
      }
      return sendJson(res, 200, payload, extraHeaders);
    }
    if (method === 'POST' && pathname === '/__aglr/auth/exchange') {
      return handleExchangePairing(req, res, remoteIp);
    }
    if (method === 'POST' && pathname === '/__aglr/auth/restore') {
      return handleRestoreSession(req, res, remoteIp);
    }
    if (method === 'POST' && pathname === '/__aglr/auth/logout') {
      const device = auth.authenticateRequest(req, url);
      if (device) auth.revokeDevice(device.id);
      return sendJson(res, 200, { ok: true }, { 'Set-Cookie': auth.buildClearCookie() });
    }

    if (method === 'GET') {
      const asset = resolveStaticAsset(pathname);
      if (asset) {
        const [relFile, mime] = asset;
        try {
          const content = readFileSync(join(__dirname, relFile));
          return sendText(res, 200, content, mime);
        } catch {
          return sendText(res, 404, 'Not found', 'text/plain; charset=utf-8');
        }
      }
    }

    const authResult = auth.authenticateRequestDetailed(req, url);
    const device = authResult?.device || null;
    if (pathname === '/api' || pathname.startsWith('/api/')) {
      if (!device) {
        return sendJson(res, 401, { error: '未配对或登录已失效，请访问 /__aglr/pair 扫码配对' });
      }
      if (method === 'GET' && (pathname === '/api/media' || pathname === '/api/files')) {
        return serveBrainMedia(res, url, lsApi.getKnownWorkspacePaths());
      }
      if (method === 'GET' && pathname === '/api/notifications/stream') {
        notifications.attachSseClient(req, res, {
          deviceId: device.id,
          clientId: url.searchParams.get('clientId') || '',
        });
        return;
      }
      if (method === 'POST' && pathname === '/api/notifications/presence') {
        let body = {};
        try {
          body = await readJsonBody(req);
        } catch (err) {
          return sendJson(res, 400, { error: err.message });
        }
        return sendJson(res, 200, notifications.updatePresence({ ...body, deviceId: device.id }));
      }
      if (method === 'POST' && pathname === '/api/notifications/read') {
        let body = {};
        try {
          body = await readJsonBody(req);
        } catch (err) {
          return sendJson(res, 400, { error: err.message });
        }
        return sendJson(
          res,
          200,
          notifications.markConversationRead(body?.conversationId, { stepCount: body?.stepCount })
        );
      }
      const handled = await lsApi.handleRequest(req, res, url);
      if (!handled) sendJson(res, 404, { error: 'Not found' });
      return;
    }

    if (!device) {
      return sendGatewayPairPage(res);
    }

    try {
      const rawHtml = readFileSync(join(__dirname, 'mobile', 'app.html'), 'utf-8');
      const html = injectHostLocaleHtml(rawHtml, currentHostLocale());
      const extraHeaders = { 'Cache-Control': 'no-store' };
      if (authResult.refreshedSession) {
        extraHeaders['Set-Cookie'] = authResult.refreshedSession.cookieHeader;
      }
      return sendText(res, 200, html, 'text/html; charset=utf-8', extraHeaders);
    } catch {
      return sendText(res, 500, 'Mobile UI page missing', 'text/plain; charset=utf-8');
    }
  }

  function handleLanUpgrade(req, socket, head) {
    const settings = settingsStore.get();
    const remoteIp = normalizeIp(socket.remoteAddress);
    if (settings.strictLanOnly && !isPrivateIp(remoteIp)) {
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const streamMatch = /^\/api\/conversations\/([^/]+)\/ws$/.exec(url.pathname);
    if (!streamMatch) {
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    const device = auth.authenticateRequest(req, url);
    if (!device) {
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    const client = upgradeWebSocket(req, socket, head, {
      deviceId: device.id,
      deviceName: device.name,
      ip: remoteIp,
    });
    if (!client) return;

    wsClients.add(client);
    client.on('close', () => wsClients.delete(client));
    lsApi.attachStream(client, decodeURIComponent(streamMatch[1]));
  }

  function startLanServer() {
    if (lanServer) return Promise.resolve({ ok: true, port: lanState.listenPort });
    const targetPort = settingsStore.get().port;
    return new Promise((resolve) => {
      const server = createServer((req, res) => {
        handleLanRequest(req, res).catch((err) => {
          if (!res.headersSent) {
            sendJson(res, 500, { error: String(err?.message || 'Internal server error') });
          }
        });
      });
      server.on('upgrade', handleLanUpgrade);
      server.on('error', (err) => {
        lanServer = null;
        lanState = { running: false, listenPort: targetPort, error: String(err?.message || err) };
        resolve({ ok: false, error: lanState.error });
      });
      server.listen(targetPort, listenHost, () => {
        const addr = server.address();
        const actualPort = typeof addr === 'object' && addr ? addr.port : targetPort;
        lanServer = server;
        lanState = { running: true, listenPort: actualPort, error: '' };
        notifications.start();
        resolve({ ok: true, port: actualPort });
      });
    });
  }

  function stopLanServer() {
    for (const client of [...wsClients]) {
      client.close(1001, 'LAN server stopped');
    }
    wsClients.clear();
    for (const entry of [...notifications.sseClients.values()]) {
      try {
        entry.res.end();
      } catch {}
    }
    notifications.sseClients.clear();

    if (!lanServer) {
      lanState.running = false;
      return Promise.resolve({ ok: true });
    }
    const s = lanServer;
    lanServer = null;
    return new Promise((resolve) => {
      s.closeAllConnections?.();
      s.close(() => {
        lanState.running = false;
        resolve({ ok: true });
      });
    });
  }

  async function applySettings(patch) {
    const prev = settingsStore.get();
    const next = settingsStore.update({ ...(patch || {}) });
    const portChanged = prev.port !== next.port;

    if (!next.enabled) {
      await stopLanServer();
    } else if (!lanServer || portChanged) {
      await stopLanServer();
      await startLanServer();
    }

    if (patch && patch.notifications) {
      notifications.onSettingsUpdated();
    }

    if (!lsStatus.checkedAt) {
      await refreshLsStatus(true);
    }

    return getPanelState();
  }

  async function destroy() {
    clearInterval(keepaliveTimer);
    notifications.destroy();
    await stopLanServer();
  }

  return {
    auth,
    bridge,
    settingsStore,
    updater,
    notifications,
    getPanelState,
    startLanServer,
    stopLanServer,
    applySettings,
    probeLsNow,
    testNotificationWebhook: async (overrideWebhook = null) => {
      const result = await notifications.sendTestWebhook(overrideWebhook);
      return { ok: result.ok, result, state: getPanelState() };
    },
    checkForUpdates: async () => {
      await updater.checkForUpdates();
      return getPanelState();
    },
    applyUpdate: async () => {
      await updater.applyUpdate();
      return getPanelState();
    },
    syncManifestLocale: () => syncManifestIfNeeded(null, { force: true }),
    destroy,
    rotatePairing: () => {
      auth.rotatePairingCode();
      return getPanelState();
    },
    renameDevice: (deviceId, name) => {
      auth.renameDevice(deviceId, name);
      return getPanelState();
    },
    revokeDevice: (deviceId) => {
      auth.revokeDevice(deviceId);
      return getPanelState();
    },
    revokeAll: () => {
      auth.revokeAll();
      return getPanelState();
    },
  };
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];

if (isMain) {
  const hub = createRemoteHub();
  if (hub.settingsStore.get().enabled) {
    await hub.startLanServer();
  }

  const shutdown = async () => {
    await hub.destroy();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  await startPanelHost(hub, __dirname, {
    onHostReady: ({ isSidecarHost }) => {
      if (isSidecarHost) {
        // Antigravity restarts sidecars automatically (`restart_policy: always`).
        hub.updater.setRestartHandler(shutdown);
      }
    },
  });
}
