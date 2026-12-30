/**
 * Antigravity Desktop Aux Pane host (`sidecar_sdk` SidecarApp) with standalone
 * HTTP fallback for local preview/debugging outside Antigravity App.
 */
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';

import { readJsonBody, sendJson, sendText } from './http_utils.mjs';

const PANEL_STATIC = {
  '/panel.css': ['panel/panel.css', 'text/css; charset=utf-8'],
  '/panel.js': ['panel/panel.js', 'application/javascript; charset=utf-8'],
};

export async function startPanelHost(hub, baseDir, { onHostReady = null } = {}) {
  let SidecarApp = null;
  let SidecarResponse = null;
  try {
    const sdk = await import('sidecar_sdk');
    SidecarApp = sdk.SidecarApp;
    SidecarResponse = sdk.Response;
  } catch {
    // Running outside Antigravity host (standalone dev mode)
  }

  if (SidecarApp && SidecarResponse) {
    const app = new SidecarApp();

    app.page('/', () => readFileSync(join(baseDir, 'panel', 'index.html'), 'utf-8'));

    for (const [route, [relFile, contentType]] of Object.entries(PANEL_STATIC)) {
      app.api(
        route,
        () => new SidecarResponse(readFileSync(join(baseDir, relFile), 'utf-8'), { contentType }),
        'GET'
      );
    }

    app.api('/api/panel/state', () => hub.getPanelState(), 'GET');
    app.api('/api/panel/rotate', () => hub.rotatePairing(), 'POST');
    app.api('/api/panel/settings', (data) => hub.applySettings(data || {}), 'POST');
    app.api('/api/panel/probe-ls', () => hub.probeLsNow(), 'POST');
    app.api('/api/panel/notifications/test', (data) => hub.testNotificationWebhook(data?.webhook || null), 'POST');
    app.api('/api/panel/update/check', () => hub.checkForUpdates(), 'POST');
    app.api('/api/panel/update/apply', () => hub.applyUpdate(), 'POST');
    app.api(
      '/api/panel/rename',
      (data) => {
        if (data?.deviceId && typeof data?.name === 'string') {
          return hub.renameDevice(String(data.deviceId), data.name);
        }
        return hub.getPanelState();
      },
      'POST'
    );
    app.api(
      '/api/panel/revoke',
      (data) => {
        if (data?.all) return hub.revokeAll();
        if (data?.deviceId) return hub.revokeDevice(String(data.deviceId));
        return hub.getPanelState();
      },
      'POST'
    );

    onHostReady?.({ isSidecarHost: true });
    app.run();
    return;
  }

  const panelPort = Number(process.env.LAN_REMOTE_PANEL_PORT || 8788);
  const panelServer = createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const m = (req.method || 'GET').toUpperCase();
    if (m === 'GET' && url.pathname === '/') {
      return sendText(res, 200, readFileSync(join(baseDir, 'panel', 'index.html'), 'utf-8'), 'text/html; charset=utf-8');
    }
    if (m === 'GET' && url.pathname === '/preload.js') {
      return sendText(res, 200, '/* standalone mode stub */', 'application/javascript; charset=utf-8');
    }
    if (m === 'GET' && PANEL_STATIC[url.pathname]) {
      const [relFile, mime] = PANEL_STATIC[url.pathname];
      return sendText(res, 200, readFileSync(join(baseDir, relFile), 'utf-8'), mime);
    }
    if (m === 'GET' && url.pathname === '/api/panel/state') {
      return sendJson(res, 200, hub.getPanelState());
    }
    if (m === 'POST') {
      const body = await readJsonBody(req).catch(() => ({}));
      if (url.pathname === '/api/panel/rotate') return sendJson(res, 200, hub.rotatePairing());
      if (url.pathname === '/api/panel/settings') return sendJson(res, 200, await hub.applySettings(body));
      if (url.pathname === '/api/panel/probe-ls') return sendJson(res, 200, await hub.probeLsNow());
      if (url.pathname === '/api/panel/notifications/test') {
        return sendJson(res, 200, await hub.testNotificationWebhook(body?.webhook || null));
      }
      if (url.pathname === '/api/panel/update/check') return sendJson(res, 200, await hub.checkForUpdates());
      if (url.pathname === '/api/panel/update/apply') return sendJson(res, 200, await hub.applyUpdate());
      if (url.pathname === '/api/panel/rename') {
        return sendJson(res, 200, hub.renameDevice(String(body.deviceId || ''), String(body.name || '')));
      }
      if (url.pathname === '/api/panel/revoke') {
        return sendJson(res, 200, body.all ? hub.revokeAll() : hub.revokeDevice(String(body.deviceId || '')));
      }
    }
    sendJson(res, 404, { error: 'Not found' });
  });

  panelServer.listen(panelPort, '127.0.0.1', () => {
    onHostReady?.({ isSidecarHost: false });
    const st = hub.getPanelState();
    console.log(`[LAN Remote] Standalone Panel : http://127.0.0.1:${panelPort}`);
    console.log(`[LAN Remote] Mobile LAN URL   : ${st.lan.baseUrl} (running=${st.lan.running})`);
    console.log(`[LAN Remote] Pairing PIN      : ${st.pairing.pin}`);
  });
}
