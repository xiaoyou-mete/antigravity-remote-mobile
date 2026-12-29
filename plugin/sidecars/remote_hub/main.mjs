/**
 * Antigravity LAN Remote Hub Sidecar.
 *
 * Runs inside Antigravity Desktop App (via official `sidecar_sdk` SidecarApp)
 * and simultaneously hosts a zero-relay LAN HTTP + WebSocket server for mobile
 * browsers, featuring two-stage QR code authentication, direct Language Server
 * streaming with remote approvals, and official Desktop Aux Pane +
 * ConversationService bridging.
 */
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { AntigravityBridge } from './lib/antigravity.mjs';
import { AuthManager } from './lib/auth.mjs';
import { readJsonBody, sendJson, sendText } from './lib/http_utils.mjs';
import { createLsApi } from './lib/ls/api.mjs';
import { LSDiscovery, seedInstanceFromEnv } from './lib/ls/discovery.mjs';
import { ConversationRouter, defaultAffinityFile } from './lib/ls/routing.mjs';
import { RPCClient } from './lib/ls/rpc.mjs';
import { discoverLanInterfaces, isPrivateIp, normalizeIp, SettingsStore } from './lib/network.mjs';
import { startPanelHost } from './lib/panel_host.mjs';
import { qrToSvg } from './lib/qrcode.mjs';
import { resolveAppDataDir, TranscriptStore } from './lib/transcript.mjs';
import { createTranscriptSubsystem } from './lib/transcript_routes.mjs';
import { upgradeWebSocket } from './lib/ws.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const VERSION = '0.2.0';

const PORTA_UI_PUBLIC_STATIC = {
  '/manifest.json': ['mobile/manifest.json', 'application/manifest+json; charset=utf-8'],
  '/icon.svg': ['mobile/icon.svg', 'image/svg+xml'],
  '/mobile.css': ['mobile/mobile.css', 'text/css; charset=utf-8'],
  '/markdown.js': ['mobile/markdown.js', 'application/javascript; charset=utf-8'],
  '/porta_app.js': ['mobile/porta_app.js', 'application/javascript; charset=utf-8'],
};

const MODULAR_ASSET_RE = /^\/(css|js)\/([a-zA-Z0-9_-]+)\.(css|js)$/;

function resolvePortaStaticAsset(pathname) {
  if (PORTA_UI_PUBLIC_STATIC[pathname]) {
    return PORTA_UI_PUBLIC_STATIC[pathname];
  }
  const m = MODULAR_ASSET_RE.exec(pathname);
  if (!m) return null;
  const [, dir, base, ext] = m;
  if (dir !== ext) return null;
  const mime = ext === 'css' ? 'text/css; charset=utf-8' : 'application/javascript; charset=utf-8';
  return [`mobile/${dir}/${base}.${ext}`, mime];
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
  appDataDir = resolveAppDataDir(),
  lsAddress = process.env.ANTIGRAVITY_LS_ADDRESS || '',
  csrfToken = process.env.ANTIGRAVITY_CSRF_TOKEN || '',
  defaultProjectId = process.env.ANTIGRAVITY_PROJECT_ID || '',
  listenHost = '0.0.0.0',
  portOverride = null,
  lsOptions = {},
} = {}) {
  const settingsStore = new SettingsStore(dataDir);
  if (portOverride !== null) {
    settingsStore.data.port = portOverride;
  }

  const transcriptStore = new TranscriptStore(appDataDir);
  const bridge = new AntigravityBridge(transcriptStore, { lsAddress, csrfToken, defaultProjectId });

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
    homeDir: homedir(),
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

  const auth = new AuthManager(dataDir, {
    onRevoke: (revokedIds) => {
      const idSet = new Set(revokedIds);
      for (const client of [...wsClients]) {
        if (idSet.has(client.meta.deviceId)) {
          client.sendJson({ type: 'revoked', reason: '此设备已被电脑端移除配对' });
          client.close(4401, 'Revoked');
        }
      }
    },
  });

  let lanServer = null;
  let lanState = {
    running: false,
    listenPort: settingsStore.get().port,
    error: '',
  };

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

  const transcriptSubsystem = createTranscriptSubsystem({
    baseDir: __dirname,
    version: VERSION,
    appDataDir,
    auth,
    bridge,
    settingsStore,
    transcriptStore,
    handleExchangePairing,
  });

  function onlineDeviceIds() {
    const ids = new Set();
    for (const c of wsClients) {
      if (!c.closed && c.meta.deviceId) ids.add(c.meta.deviceId);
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
    const isDirectMode = settings.mode === 'porta_ui';
    const pairUrl = isDirectMode
      ? `${baseUrl}/__aglr/pair#${pairing.token}`
      : `${baseUrl}/pair#${pairing.token}`;

    if (isDirectMode && !lsProbeInFlight && Date.now() - lsStatus.checkedAt > 5000) {
      refreshLsStatus(false).catch(() => {});
    }

    return {
      version: VERSION,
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
      pairing: {
        pin: pairing.pin,
        remainingSec: pairing.remainingSec,
        expiresAt: pairing.expiresAt,
        qrSvg: qrToSvg(pairUrl, { margin: 3, dark: '#0f172a', light: '#ffffff' }),
      },
      devices: auth.listDevices(onlineDeviceIds()),
      bridge: bridge.getBridgeStatus(),
    };
  }

  bridge.on('bridge_changed', (status) => {
    const msg = { type: 'bridge_status', bridge: status };
    for (const client of wsClients) {
      if (!client.closed) client.sendJson(msg);
    }
  });

  const pollTimer = setInterval(() => transcriptSubsystem.pollAllWatchers(), 350);
  pollTimer.unref?.();

  const keepaliveTimer = setInterval(() => {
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
      const html = readFileSync(join(__dirname, 'mobile', 'gateway_pair.html'));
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
      return sendJson(res, 200, { ok: true, version: VERSION, mode: settings.mode, serverTime: Date.now() });
    }
    if (method === 'GET' && pathname === '/__aglr/pair') {
      return sendGatewayPairPage(res);
    }
    if (method === 'GET' && pathname === '/__aglr/auth/me') {
      const device = auth.authenticateRequest(req, url);
      return sendJson(res, 200, {
        authenticated: Boolean(device),
        mode: settings.mode,
        device: device ? { id: device.id, name: device.name, ip: device.ip } : null,
      });
    }
    if (method === 'POST' && pathname === '/__aglr/auth/exchange') {
      return handleExchangePairing(req, res, remoteIp);
    }
    if (method === 'POST' && pathname === '/__aglr/auth/logout') {
      const device = auth.authenticateRequest(req, url);
      if (device) auth.revokeDevice(device.id);
      return sendJson(res, 200, { ok: true }, { 'Set-Cookie': auth.buildClearCookie() });
    }

    // ---- Direct Language Server Mobile UI Mode (`porta_ui`) ----
    if (settings.mode === 'porta_ui') {
      if (method === 'GET') {
        const asset = resolvePortaStaticAsset(pathname);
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

      const device = auth.authenticateRequest(req, url);
      if (pathname === '/api' || pathname.startsWith('/api/')) {
        if (!device) {
          return sendJson(res, 401, { error: '未配对或登录已失效，请访问 /__aglr/pair 扫码配对' });
        }
        if (method === 'GET' && (pathname === '/api/media' || pathname === '/api/files')) {
          return transcriptSubsystem.serveBrainMedia(res, url, lsApi.getKnownWorkspacePaths());
        }
        const handled = await lsApi.handleRequest(req, res, url);
        if (!handled) sendJson(res, 404, { error: 'Not found' });
        return;
      }

      if (!device) {
        return sendGatewayPairPage(res);
      }

      try {
        const html = readFileSync(join(__dirname, 'mobile', 'porta_app.html'));
        return sendText(res, 200, html, 'text/html; charset=utf-8');
      } catch {
        return sendText(res, 500, 'Porta UI page missing', 'text/plain; charset=utf-8');
      }
    }

    // ---- Built-in Transcript PWA Mode ----
    return transcriptSubsystem.handleBuiltinHttp(req, res, url, remoteIp);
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

    if (settings.mode === 'porta_ui') {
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
        lsStream: true,
      });
      if (!client) return;

      wsClients.add(client);
      client.on('close', () => wsClients.delete(client));
      lsApi.attachStream(client, decodeURIComponent(streamMatch[1]));
      return;
    }

    if (url.pathname !== '/ws') {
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
      subscribedConvId: '',
    });
    if (!client) return;

    wsClients.add(client);
    client.sendJson({
      type: 'welcome',
      version: VERSION,
      device: { id: device.id, name: device.name },
      bridge: bridge.getBridgeStatus(),
      allowDesktopSend: settingsStore.get().allowDesktopSend,
      serverTime: Date.now(),
    });

    client.on('message', (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw);
      } catch {
        return;
      }
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'ping') {
        client.sendJson({ type: 'pong', ts: msg.ts, serverTs: Date.now() });
      } else if (msg.type === 'subscribe') {
        transcriptSubsystem.subscribeClient(client, msg.conversationId, msg.afterStepIndex);
      } else if (msg.type === 'unsubscribe') {
        transcriptSubsystem.unsubscribeClient(client);
      }
    });

    client.on('close', () => {
      transcriptSubsystem.unsubscribeClient(client);
      wsClients.delete(client);
    });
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
        resolve({ ok: true, port: actualPort });
      });
    });
  }

  function stopLanServer() {
    for (const client of [...wsClients]) {
      client.close(1001, 'LAN server stopped');
    }
    wsClients.clear();
    transcriptSubsystem.clearWatchers();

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
    const modeChanged = prev.mode !== next.mode;

    if (modeChanged) {
      for (const client of [...wsClients]) {
        if (client.meta.lsStream) client.close(1001, 'Mode changed');
      }
    }

    if (!next.enabled) {
      await stopLanServer();
    } else if (!lanServer || portChanged) {
      await stopLanServer();
      await startLanServer();
    }

    if (next.mode === 'porta_ui' && (modeChanged || !lsStatus.checkedAt)) {
      await refreshLsStatus(true);
    }

    const msg = {
      type: 'bridge_status',
      bridge: bridge.getBridgeStatus(),
      allowDesktopSend: next.allowDesktopSend,
    };
    for (const client of wsClients) {
      if (!client.closed) client.sendJson(msg);
    }
    return getPanelState();
  }

  async function destroy() {
    clearInterval(pollTimer);
    clearInterval(keepaliveTimer);
    await stopLanServer();
  }

  return {
    auth,
    bridge,
    settingsStore,
    transcriptStore,
    getPanelState,
    startLanServer,
    stopLanServer,
    applySettings,
    probeLsNow,
    destroy,
    rotatePairing: () => {
      auth.rotatePairingCode();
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
    heartbeatPane: (data) => bridge.heartbeatPane(data),
    ackPaneCommand: (data) => ({ ok: bridge.ackPaneCommand(data?.id, data?.result) }),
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

  await startPanelHost(hub, __dirname);
}
