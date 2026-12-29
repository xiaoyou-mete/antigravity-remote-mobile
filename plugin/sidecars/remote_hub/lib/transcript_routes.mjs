/**
 * Built-in transcript PWA HTTP routes and FSEvents/polling WebSocket delta
 * broadcaster (`mode === 'builtin'`).
 */
import { existsSync, readFileSync, watch } from 'node:fs';
import { dirname, join } from 'node:path';

import { readJsonBody, sendJson, sendText } from './http_utils.mjs';
import { isValidConversationId, transcriptPath } from './transcript.mjs';

const MOBILE_STATIC = {
  '/': ['mobile/index.html', 'text/html; charset=utf-8'],
  '/pair': ['mobile/index.html', 'text/html; charset=utf-8'],
  '/manifest.json': ['mobile/manifest.json', 'application/manifest+json; charset=utf-8'],
  '/icon.svg': ['mobile/icon.svg', 'image/svg+xml'],
  '/mobile.css': ['mobile/mobile.css', 'text/css; charset=utf-8'],
  '/markdown.js': ['mobile/markdown.js', 'application/javascript; charset=utf-8'],
  '/mobile.js': ['mobile/mobile.js', 'application/javascript; charset=utf-8'],
};

export function createTranscriptSubsystem({
  baseDir,
  version,
  appDataDir,
  auth,
  bridge,
  settingsStore,
  transcriptStore,
  handleExchangePairing,
}) {
  const convWatchers = new Map();

  function unsubscribeClient(client) {
    const prevId = client.meta.subscribedConvId;
    if (!prevId) return;
    client.meta.subscribedConvId = '';
    const watcher = convWatchers.get(prevId);
    if (!watcher) return;
    watcher.clients.delete(client);
    if (watcher.clients.size === 0) {
      try {
        watcher.fsWatcher?.close();
      } catch {}
      convWatchers.delete(prevId);
    }
  }

  function pushTranscriptDelta(convId) {
    const watcher = convWatchers.get(convId);
    if (!watcher || watcher.clients.size === 0) return;

    const read = transcriptStore.readSteps(convId);
    if (!read.exists) return;

    const changed =
      read.mtime !== watcher.lastMtime ||
      read.size !== watcher.lastSize ||
      read.epoch !== watcher.lastEpoch;
    if (!changed) return;

    const fullReset = read.epoch !== watcher.lastEpoch;
    const prevMax = watcher.lastMaxStep;
    watcher.lastMtime = read.mtime;
    watcher.lastSize = read.size;
    watcher.lastEpoch = read.epoch;
    watcher.lastMaxStep = read.steps.length ? read.steps[read.steps.length - 1].stepIndex : -1;

    const deltaSteps = fullReset
      ? read.steps
      : read.steps.filter((s) => s.stepIndex >= prevMax);

    const artifacts = transcriptStore.listArtifacts(convId);
    const payload = {
      type: fullReset ? 'steps_snapshot' : 'steps_delta',
      conversationId: convId,
      epoch: read.epoch,
      steps: deltaSteps,
      artifacts,
      updatedAt: read.mtime,
    };
    for (const client of watcher.clients) {
      if (!client.closed) client.sendJson(payload);
    }
  }

  function subscribeClient(client, convId, afterStepIndex = -1) {
    if (!isValidConversationId(convId)) return;
    unsubscribeClient(client);
    client.meta.subscribedConvId = convId;

    let watcher = convWatchers.get(convId);
    const read = transcriptStore.readSteps(convId);

    if (!watcher) {
      let fsWatcher = null;
      const tp = transcriptPath(appDataDir, convId, false);
      if (tp && existsSync(dirname(tp))) {
        try {
          fsWatcher = watch(dirname(tp), () => pushTranscriptDelta(convId));
          fsWatcher.on('error', () => {});
        } catch {
          fsWatcher = null;
        }
      }
      watcher = {
        clients: new Set(),
        fsWatcher,
        lastMtime: read.mtime,
        lastSize: read.size,
        lastEpoch: read.epoch,
        lastMaxStep: read.steps.length ? read.steps[read.steps.length - 1].stepIndex : -1,
      };
      convWatchers.set(convId, watcher);
    }
    watcher.clients.add(client);

    const artifacts = transcriptStore.listArtifacts(convId);
    const isDelta = Number.isInteger(afterStepIndex) && afterStepIndex >= 0;
    const steps = isDelta
      ? read.steps.filter((s) => s.stepIndex >= afterStepIndex)
      : read.steps;

    client.sendJson({
      type: isDelta ? 'steps_delta' : 'steps_snapshot',
      conversationId: convId,
      epoch: read.epoch,
      steps,
      artifacts,
      updatedAt: read.mtime,
    });
  }

  function pollAllWatchers() {
    for (const convId of convWatchers.keys()) {
      pushTranscriptDelta(convId);
    }
  }

  function clearWatchers() {
    for (const watcher of convWatchers.values()) {
      try {
        watcher.fsWatcher?.close();
      } catch {}
    }
    convWatchers.clear();
  }

  function serveBrainMedia(res, url, extraRoots = []) {
    const target = url.searchParams.get('path') || url.searchParams.get('uri') || '';
    const media = transcriptStore.readImageFile(target, { extraRoots });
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

  async function handleBuiltinHttp(req, res, url, remoteIp) {
    const pathname = url.pathname;
    const method = (req.method || 'GET').toUpperCase();
    const settings = settingsStore.get();

    if (method === 'GET' && MOBILE_STATIC[pathname]) {
      const [relFile, mime] = MOBILE_STATIC[pathname];
      try {
        const content = readFileSync(join(baseDir, relFile));
        return sendText(res, 200, content, mime);
      } catch {
        return sendText(res, 404, 'Not found', 'text/plain; charset=utf-8');
      }
    }

    if (method === 'GET' && pathname === '/api/ping') {
      return sendJson(res, 200, { ok: true, version, mode: settings.mode, serverTime: Date.now() });
    }

    if (method === 'GET' && pathname === '/api/auth/me') {
      const device = auth.authenticateRequest(req, url);
      return sendJson(res, 200, {
        authenticated: Boolean(device),
        device: device ? { id: device.id, name: device.name, ip: device.ip } : null,
      });
    }

    if (method === 'POST' && pathname === '/api/pair/exchange') {
      return handleExchangePairing(req, res, remoteIp);
    }

    if (method === 'POST' && pathname === '/api/auth/logout') {
      const device = auth.authenticateRequest(req, url);
      if (device) auth.revokeDevice(device.id);
      return sendJson(res, 200, { ok: true }, { 'Set-Cookie': auth.buildClearCookie() });
    }

    const device = auth.authenticateRequest(req, url);
    if (!device) {
      return sendJson(res, 401, { error: '未配对或登录已失效，请重新扫码配对' });
    }

    if (method === 'GET' && pathname === '/api/status') {
      return sendJson(res, 200, {
        ok: true,
        version,
        serverTime: Date.now(),
        device: { id: device.id, name: device.name, ip: device.ip },
        allowDesktopSend: settings.allowDesktopSend,
        bridge: bridge.getBridgeStatus(),
      });
    }

    if (method === 'GET' && pathname === '/api/conversations') {
      const includeArchived =
        url.searchParams.get('includeArchived') === '1' ||
        url.searchParams.get('includeArchived') === 'true';
      const pageSize = Number(url.searchParams.get('pageSize') || 50);
      const list = await bridge.listConversations({ pageSize, includeArchived });
      return sendJson(res, 200, {
        ...list,
        bridge: bridge.getBridgeStatus(),
        allowDesktopSend: settings.allowDesktopSend,
      });
    }

    if (method === 'POST' && pathname === '/api/conversations') {
      let body;
      try {
        body = await readJsonBody(req);
      } catch (err) {
        return sendJson(res, 400, { error: err.message });
      }
      const created = await bridge.createConversation({
        prompt: body.prompt,
        title: body.title,
        model: body.model,
        projectId: body.projectId,
        tags: body.tags,
      });
      return sendJson(res, created.ok ? 200 : 502, created);
    }

    if (method === 'GET' && pathname === '/api/media') {
      return serveBrainMedia(res, url);
    }

    const convMatch = /^\/api\/conversations\/([^/]+)(?:\/(.*))?$/.exec(pathname);
    if (convMatch) {
      const convId = decodeURIComponent(convMatch[1]);
      const rest = convMatch[2] || '';
      if (!isValidConversationId(convId)) {
        return sendJson(res, 400, { error: 'Invalid conversation ID' });
      }

      if (!rest && method === 'GET') {
        const meta = await bridge.getConversation(convId);
        const read = transcriptStore.readSteps(convId);
        const artifacts = transcriptStore.listArtifacts(convId);
        return sendJson(res, 200, {
          ok: true,
          conversation: meta.ok ? meta.conversation : { id: convId },
          steps: read.steps,
          epoch: read.epoch,
          artifacts,
          bridge: bridge.getBridgeStatus(),
          allowDesktopSend: settings.allowDesktopSend,
        });
      }

      if (!rest && method === 'PATCH') {
        let body;
        try {
          body = await readJsonBody(req);
        } catch (err) {
          return sendJson(res, 400, { error: err.message });
        }
        const updated = await bridge.updateConversation(convId, body);
        return sendJson(res, updated.ok ? 200 : 502, updated);
      }

      if (!rest && method === 'DELETE') {
        const deleted = await bridge.deleteConversation(convId);
        return sendJson(res, deleted.ok ? 200 : 502, deleted);
      }

      if (rest === 'send' && method === 'POST') {
        let body;
        try {
          body = await readJsonBody(req);
        } catch (err) {
          return sendJson(res, 400, { error: err.message });
        }
        const sent = await bridge.sendFollowUpMessage({
          conversationId: convId,
          text: body.text,
          allowDesktopSend: settings.allowDesktopSend,
        });
        return sendJson(res, sent.ok ? 200 : 409, sent);
      }

      if (rest === 'open-desktop' && method === 'POST') {
        const opened = await bridge.openConversationOnDesktop(convId);
        return sendJson(res, opened.ok ? 200 : 409, opened);
      }

      const fullStepMatch = /^steps\/(\d+)\/full$/.exec(rest);
      if (fullStepMatch && method === 'GET') {
        const step = transcriptStore.readFullStep(convId, Number(fullStepMatch[1]));
        if (!step) return sendJson(res, 404, { error: 'Step not found' });
        return sendJson(res, 200, { ok: true, step });
      }

      const artMatch = /^artifacts\/([^/]+)$/.exec(rest);
      if (artMatch && method === 'GET') {
        const artName = decodeURIComponent(artMatch[1]);
        const art = transcriptStore.readArtifact(convId, artName);
        if (!art) return sendJson(res, 404, { error: 'Artifact not found' });
        if (art.kind === 'image') {
          res.writeHead(200, {
            'Content-Type': art.mime,
            'Cache-Control': 'private, max-age=300',
            'X-Content-Type-Options': 'nosniff',
          });
          res.end(art.data);
          return;
        }
        return sendJson(res, 200, { ok: true, artifact: art });
      }
    }

    return sendJson(res, 404, { error: 'Not found' });
  }

  return {
    subscribeClient,
    unsubscribeClient,
    pollAllWatchers,
    clearWatchers,
    serveBrainMedia,
    handleBuiltinHttp,
  };
}
