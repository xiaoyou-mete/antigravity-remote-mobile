/**
 * Core unit tests: QR ISO/IEC 18004 encoder + macOS CoreImage scan, Network/TUN
 * private IP detection, AuthManager single-use QR & PIN rate limiting,
 * local media path safety, and Settings/LS discovery helpers.
 */
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { AuthManager, parseCookies, parseDeviceLabel } from '../plugin/sidecars/remote_hub/lib/auth.mjs';
import { normalizeHostLocale, readHostUiLocale } from '../plugin/sidecars/remote_hub/lib/host_locale.mjs';
import { createConversationHandlers } from '../plugin/sidecars/remote_hub/lib/ls/conversations.mjs';
import {
  extractProjectWorkspaceUris,
  findProjectForWorkspaceUri,
  normalizeProjectRecord,
} from '../plugin/sidecars/remote_hub/lib/ls/metadata.mjs';
import {
  parseCommandCandidate,
  parsePsCandidates,
  seedInstanceFromEnv,
} from '../plugin/sidecars/remote_hub/lib/ls/discovery.mjs';
import { createStreamAttacher } from '../plugin/sidecars/remote_hub/lib/ls/stream_poller.mjs';
import {
  isGitPluginCheckout,
  MANIFEST_TRANSLATIONS,
  syncPluginManifestLocale,
} from '../plugin/sidecars/remote_hub/lib/manifest_i18n.mjs';
import { readImageFile } from '../plugin/sidecars/remote_hub/lib/media.mjs';
import {
  discoverLanInterfaces,
  isFakeIpRange,
  isPrivateIp,
  SettingsStore,
} from '../plugin/sidecars/remote_hub/lib/network.mjs';
import { encodeQR, qrToSvg } from '../plugin/sidecars/remote_hub/lib/qrcode.mjs';
import { createRemoteHub } from '../plugin/sidecars/remote_hub/main.mjs';
import { test } from './helpers.mjs';

function writeQrBmp(filePath, qr, scale = 8, margin = 4) {
  const dim = (qr.size + margin * 2) * scale;
  const rowBytes = Math.ceil((dim * 3) / 4) * 4;
  const imgSize = rowBytes * dim;
  const fileSize = 54 + imgSize;
  const buf = Buffer.alloc(fileSize);

  buf.write('BM', 0);
  buf.writeUInt32LE(fileSize, 2);
  buf.writeUInt32LE(54, 10);
  buf.writeUInt32LE(40, 14);
  buf.writeInt32LE(dim, 18);
  buf.writeInt32LE(dim, 22);
  buf.writeUInt16LE(1, 26);
  buf.writeUInt16LE(24, 28);
  buf.writeUInt32LE(imgSize, 34);

  for (let y = 0; y < dim; y++) {
    const r = Math.floor(y / scale) - margin;
    const bmpRow = dim - 1 - y;
    const rowOff = 54 + bmpRow * rowBytes;
    for (let x = 0; x < dim; x++) {
      const c = Math.floor(x / scale) - margin;
      const dark = r >= 0 && r < qr.size && c >= 0 && c < qr.size && qr.modules[r][c] === 1;
      const val = dark ? 0 : 255;
      const off = rowOff + x * 3;
      buf[off] = val;
      buf[off + 1] = val;
      buf[off + 2] = val;
    }
  }
  writeFileSync(filePath, buf);
}

export async function runCoreTests() {
  await test('QR encoder produces valid ISO/IEC 18004 matrices & SVG across versions 1..7', () => {
    const samples = [
      'HELLO',
      'http://192.168.3.42:8787/pair#0123456789abcdef0123456789abcdef01234567',
      'http://192.168.100.200:8787/pair#' + 'a'.repeat(80),
    ];
    for (const s of samples) {
      const qr = encodeQR(s);
      assert.ok(qr.size === qr.version * 4 + 17);
      assert.equal(qr.modules[0][0], 1);
      assert.equal(qr.modules[3][3], 1);
      assert.equal(qr.modules[1][1], 0);
      assert.equal(qr.modules[qr.size - 8][8], 1);

      const svg = qrToSvg(s);
      assert.ok(svg.startsWith('<svg ') && svg.endsWith('</svg>'));
    }

    if (process.platform === 'darwin') {
      const tmp = mkdtempSync(join(tmpdir(), 'aglr-qr-'));
      try {
        for (const payload of samples) {
          const bmp = join(tmp, `qr_${payload.length}.bmp`);
          writeQrBmp(bmp, encodeQR(payload));
          const jxa = `
ObjC.import('Foundation');
ObjC.import('CoreImage');
function run(argv) {
  const url = $.NSURL.fileURLWithPath(argv[0]);
  const img = $.CIImage.imageWithContentsOfURL(url);
  if (!img || img.isNil()) throw new Error('Failed to load BMP');
  const opts = $.NSDictionary.dictionaryWithObjectForKey($.CIDetectorAccuracyHigh, $.CIDetectorAccuracy);
  const det = $.CIDetector.detectorOfTypeContextOptions($.CIDetectorTypeQRCode, $(), opts);
  const feats = det.featuresInImage(img);
  if (!feats || feats.count === 0) throw new Error('No QR code detected');
  return ObjC.unwrap(feats.objectAtIndex(0).messageString);
}`;
          const decoded = execFileSync('osascript', ['-l', 'JavaScript', '-e', jxa, bmp], {
            encoding: 'utf-8',
            timeout: 15000,
          }).trim();
          assert.equal(decoded, payload, `Real macOS QR scanner decoded mismatch for len=${payload.length}`);
        }
      } finally {
        rmSync(tmp, { recursive: true, force: true });
      }
    }
  });

  await test('Network private IP guard & Fake-IP TUN detection', () => {
    assert.equal(isPrivateIp('192.168.3.42'), true);
    assert.equal(isPrivateIp('::ffff:192.168.3.42'), true);
    assert.equal(isPrivateIp('10.0.0.5'), true);
    assert.equal(isPrivateIp('172.16.10.2'), true);
    assert.equal(isPrivateIp('100.64.0.10'), true);
    assert.equal(isPrivateIp('127.0.0.1'), true);
    assert.equal(isPrivateIp('8.8.8.8'), false);
    assert.equal(isPrivateIp('1.1.1.1'), false);

    assert.equal(isFakeIpRange('198.18.0.1'), true);
    assert.equal(isFakeIpRange('192.168.3.42'), false);

    const net = discoverLanInterfaces();
    assert.ok(Array.isArray(net.interfaces));
    assert.ok(typeof net.recommendedIp === 'string' && net.recommendedIp.length > 0);
  });

  await test('AuthManager: single-use QR token, PIN rate limiting, session verification & revocation', () => {
    const dir = mkdtempSync(join(tmpdir(), 'aglr-auth-'));
    const revokedEvents = [];
    try {
      const auth = new AuthManager(dir, { onRevoke: (ids) => revokedEvents.push(...ids) });
      const pair1 = auth.getPairingInfo();
      assert.equal(pair1.pin.length, 6);
      assert.equal(pair1.expiresAt - pair1.createdAt, 60 * 1000);
      assert.ok(pair1.remainingSec > 0 && pair1.remainingSec <= 60);

      const ex1 = auth.exchangePairing({
        token: pair1.token,
        ip: '192.168.3.50',
        userAgent: 'Mozilla/5.0 (Linux; Android 14; ALN-AL00) AppleWebKit/537.36 Chrome/120.0 Mobile',
      });
      assert.equal(ex1.ok, true);
      assert.ok(ex1.sessionToken.startsWith('aglr.'));
      assert.ok(ex1.cookieHeader.includes('HttpOnly'));
      assert.ok(ex1.cookieHeader.includes('SameSite=Lax'));
      assert.ok(ex1.cookieHeader.includes('Expires='));
      assert.ok(auth.buildClearCookie().includes('SameSite=Lax'));
      assert.ok(auth.buildClearCookie().includes('Expires=Thu, 01 Jan 1970 00:00:00 GMT'));

      // Malformed unrelated cookies must not break parseCookies
      const parsedCookies = parseCookies(`bad=%E0%A4%A; aglr_session=${encodeURIComponent(ex1.sessionToken)}`);
      assert.equal(parsedCookies.aglr_session, ex1.sessionToken);
      assert.equal(parsedCookies.bad, '%E0%A4%A');

      const replay = auth.exchangePairing({ token: pair1.token, ip: '192.168.3.50', userAgent: 'x' });
      assert.equal(replay.ok, false);

      const verified = auth.verifySessionToken(ex1.sessionToken);
      assert.ok(verified);
      assert.equal(verified.device.id, ex1.device.id);

      // Restart persistence: new AuthManager instance reading same dataDir preserves secret & devices
      const restartedAuth = new AuthManager(dir, { onRevoke: (ids) => revokedEvents.push(...ids) });
      const verifiedAfterRestart = restartedAuth.verifySessionToken(ex1.sessionToken);
      assert.ok(verifiedAfterRestart);
      assert.equal(verifiedAfterRestart.device.id, ex1.device.id);

      const cookieDetailed = restartedAuth.authenticateRequestDetailed(
        { headers: { cookie: `aglr_session=${encodeURIComponent(ex1.sessionToken)}` }, socket: { remoteAddress: '192.168.3.50' } },
        null,
        { cookieOnly: true }
      );
      assert.ok(cookieDetailed && cookieDetailed.via === 'cookie' && cookieDetailed.refreshedSession === null);

      const bearerOnlyBlockedByCookieOnly = restartedAuth.authenticateRequestDetailed(
        { headers: { authorization: `Bearer ${ex1.sessionToken}` }, socket: { remoteAddress: '192.168.3.50' } },
        null,
        { cookieOnly: true }
      );
      assert.equal(bearerOnlyBlockedByCookieOnly, null);

      const bearerDetailed = restartedAuth.authenticateRequestDetailed(
        { headers: { authorization: `Bearer ${ex1.sessionToken}` }, socket: { remoteAddress: '192.168.3.50' } },
        null
      );
      assert.ok(bearerDetailed && bearerDetailed.via === 'bearer' && bearerDetailed.refreshedSession);

      const restored = restartedAuth.restoreSession({ token: ex1.sessionToken, ip: '192.168.3.51' });
      assert.equal(restored.ok, true);
      assert.equal(restored.device.id, ex1.device.id);
      assert.ok(restored.cookieHeader.includes('SameSite=Lax'));

      for (let i = 0; i < 5; i++) {
        const bad = restartedAuth.exchangePairing({ pin: '000000', ip: '192.168.3.99', userAgent: 'x' });
        assert.equal(bad.ok, false);
        assert.equal(bad.status, 401);
      }
      const throttled = restartedAuth.exchangePairing({ pin: '000000', ip: '192.168.3.99', userAgent: 'x' });
      assert.equal(throttled.ok, false);
      assert.equal(throttled.status, 429);

      // parseDeviceLabel: filter reduced Android "K" placeholder, accept UA-CH model hint
      const reducedEdgeUa =
        'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36 EdgA/126.0.0.0';
      assert.equal(parseDeviceLabel(reducedEdgeUa), 'Android · Edge');
      assert.equal(parseDeviceLabel(reducedEdgeUa, { deviceModel: 'Pixel 8' }), 'Pixel 8 · Edge');
      assert.equal(parseDeviceLabel(reducedEdgeUa, { deviceModel: 'K' }), 'Android · Edge');
      assert.equal(
        parseDeviceLabel('Mozilla/5.0 (Linux; Android 14; ALN-AL00 Build/HUAWEIALN-AL00) AppleWebKit/537.36 Chrome/120.0 Mobile'),
        'ALN-AL00 · Chrome'
      );

      // Rename device & verify persistence across restart
      assert.equal(restartedAuth.renameDevice(ex1.device.id, '  主力手机 · Mate 60  '), true);
      assert.equal(restartedAuth.renameDevice(ex1.device.id, '   '), false);
      assert.equal(restartedAuth.renameDevice('non-existent-id', 'Test'), false);
      const afterRenameAuth = new AuthManager(dir);
      assert.equal(afterRenameAuth.listDevices().find((d) => d.id === ex1.device.id)?.name, '主力手机 · Mate 60');

      assert.equal(restartedAuth.revokeDevice(ex1.device.id), true);
      assert.deepEqual(revokedEvents, [ex1.device.id]);
      assert.equal(restartedAuth.verifySessionToken(ex1.sessionToken), null);
      assert.equal(restartedAuth.restoreSession({ token: restored.sessionToken, ip: '192.168.3.51' }).ok, false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  await test('media.readImageFile: brain images, file:// URIs, extraRoots & path safety', () => {
    const appData = mkdtempSync(join(tmpdir(), 'aglr-brain-'));
    const workspace = mkdtempSync(join(tmpdir(), 'aglr-ws-'));
    const convId = '11111111-2222-3333-4444-555555555555';
    const uploadDir = join(appData, 'brain', convId, '.user_uploaded');
    mkdirSync(uploadDir, { recursive: true });

    try {
      const uploadedPng = join(uploadDir, 'media_1.png');
      const pngBytes = Buffer.from('89504e470d0a1a0a', 'hex');
      writeFileSync(uploadedPng, pngBytes);
      const wsSvg = join(workspace, 'diagram.svg');
      writeFileSync(wsSvg, '<svg xmlns="http://www.w3.org/2000/svg"></svg>');
      const textFile = join(uploadDir, 'notes.txt');
      writeFileSync(textFile, 'not an image');

      const imgRead = readImageFile(appData, `file://${uploadedPng}`);
      assert.ok(imgRead && imgRead.mime === 'image/png');
      assert.deepEqual(imgRead.data, pngBytes);

      const svgRead = readImageFile(appData, wsSvg, { extraRoots: [workspace], homeDir: '' });
      assert.ok(svgRead && svgRead.mime === 'image/svg+xml' && svgRead.isSvg === true);
      assert.equal(readImageFile(appData, wsSvg, { extraRoots: [], homeDir: '' }), null);

      assert.equal(readImageFile(appData, textFile), null);
      assert.equal(readImageFile(appData, '/etc/passwd'), null);
    } finally {
      rmSync(appData, { recursive: true, force: true });
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  await test('Settings cleanup & Language Server discovery helpers', () => {
    const dir = mkdtempSync(join(tmpdir(), 'aglr-settings-'));
    try {
      writeFileSync(
        join(dir, 'settings.json'),
        JSON.stringify({ mode: 'builtin', allowDesktopSend: false, upstreamUrl: 'http://127.0.0.1:3070', port: 9000 })
      );
      const store = new SettingsStore(dir);
      assert.equal(store.get().mode, undefined);
      assert.equal(store.get().allowDesktopSend, undefined);
      assert.equal(store.get().upstreamUrl, undefined);
      assert.equal(store.get().port, 9000);
      const updated = store.update({ mode: 'proxy', allowDesktopSend: true, strictLanOnly: false });
      assert.equal(updated.mode, undefined);
      assert.equal(updated.allowDesktopSend, undefined);
      assert.equal(updated.strictLanOnly, false);
      assert.equal(new SettingsStore(dir).get().strictLanOnly, false);

      assert.deepEqual(seedInstanceFromEnv('127.0.0.1:45678', 'tok-1'), {
        pid: 0,
        httpsPort: 45678,
        httpPort: 45678,
        lspPort: 0,
        csrfToken: 'tok-1',
        source: 'env',
        preferHttp: true,
      });
      assert.equal(seedInstanceFromEnv('', 'tok'), null);
      assert.equal(seedInstanceFromEnv('127.0.0.1:45678', ''), null);

      const cand = parseCommandCandidate(
        4242,
        '/Applications/Antigravity.app/language_server_macos --server_port 50123 --csrf_token "csrf-abc" --workspace_id file_Users_demo --app_data_dir antigravity'
      );
      assert.equal(cand.pid, 4242);
      assert.equal(cand.httpsPort, 50123);
      assert.equal(cand.csrfToken, 'csrf-abc');
      assert.equal(cand.workspaceId, 'file_Users_demo');
      assert.equal(cand.appDataDir, 'antigravity');
      assert.equal(parseCommandCandidate(1, '/usr/bin/node server.js'), undefined);
      assert.equal(parsePsCandidates('  11 /x/language_server_macos --server_port 1 --csrf_token a\n  12 /bin/zsh\n').length, 1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  await test('Host locale detection & plugin manifest i18n sync on startup and language switch', async () => {
    assert.equal(normalizeHostLocale('zh-CN'), 'zh-CN');
    assert.equal(normalizeHostLocale('zh_TW'), 'zh-CN');
    assert.equal(normalizeHostLocale('en-US'), 'en');
    assert.equal(normalizeHostLocale('ja-JP'), 'en');
    assert.equal(normalizeHostLocale('auto'), '');
    assert.equal(normalizeHostLocale(''), '');

    const tmp = mkdtempSync(join(tmpdir(), 'aglr-i18n-'));
    try {
      const storageFile = join(tmp, 'app_storage.json');
      writeFileSync(storageFile, JSON.stringify({ 'agy.locale': 'zh-CN' }));
      assert.equal(readHostUiLocale({ storagePaths: [join(tmp, 'missing.json'), storageFile] }), 'zh-CN');

      // Installed plugin fixture (non-git)
      const installedDir = join(tmp, 'installed', 'lan-remote');
      mkdirSync(join(installedDir, 'sidecars', 'remote_hub'), { recursive: true });
      writeFileSync(
        join(installedDir, 'plugin.json'),
        JSON.stringify(
          {
            name: 'lan-remote',
            displayName: 'LAN Remote',
            version: '0.1.1',
            description: MANIFEST_TRANSLATIONS.en.plugin.description,
            homepage: 'https://github.com/xiaoyou-mete/antigravity-remote-mobile',
            logo: 'assets/logo.png',
            suggestedPrompts: MANIFEST_TRANSLATIONS.en.plugin.suggestedPrompts,
          },
          null,
          2
        )
      );
      writeFileSync(
        join(installedDir, 'sidecars', 'remote_hub', 'sidecar.json'),
        JSON.stringify(
          {
            command: 'node',
            args: ['main.mjs'],
            restart_policy: 'always',
            display_name: 'LAN Remote',
            description: MANIFEST_TRANSLATIONS.en.sidecar.description,
            has_web_ui: true,
            ui_config: {
              display_name: 'LAN Remote',
              views: [
                {
                  path: '/',
                  entrypoint: 'SIDECAR_UI_ENTRYPOINT_AUX_PANE',
                  title: 'LAN Remote',
                },
              ],
            },
          },
          null,
          2
        )
      );

      // Starting hub automatically syncs plugin.json & sidecar.json to zh-CN
      const hub = createRemoteHub({
        dataDir: join(installedDir, '.data'),
        pluginDir: installedDir,
        portOverride: 0,
        manifestLocaleOptions: { storagePaths: [storageFile] },
      });
      try {
        const zhPlugin = JSON.parse(readFileSync(join(installedDir, 'plugin.json'), 'utf-8'));
        assert.equal(zhPlugin.displayName, MANIFEST_TRANSLATIONS['zh-CN'].plugin.displayName);
        assert.equal(zhPlugin.description, MANIFEST_TRANSLATIONS['zh-CN'].plugin.description);
        assert.deepEqual(zhPlugin.suggestedPrompts, MANIFEST_TRANSLATIONS['zh-CN'].plugin.suggestedPrompts);
        assert.equal(zhPlugin.name, 'lan-remote');
        assert.equal(zhPlugin.version, '0.1.1');
        assert.equal(zhPlugin.logo, 'assets/logo.png');

        const zhSidecar = JSON.parse(
          readFileSync(join(installedDir, 'sidecars', 'remote_hub', 'sidecar.json'), 'utf-8')
        );
        assert.equal(zhSidecar.display_name, MANIFEST_TRANSLATIONS['zh-CN'].sidecar.display_name);
        assert.equal(zhSidecar.description, MANIFEST_TRANSLATIONS['zh-CN'].sidecar.description);
        assert.equal(zhSidecar.ui_config.display_name, MANIFEST_TRANSLATIONS['zh-CN'].sidecar.display_name);
        assert.equal(zhSidecar.ui_config.views[0].title, MANIFEST_TRANSLATIONS['zh-CN'].sidecar.viewTitle);
        assert.equal(zhSidecar.command, 'node');

        // Re-running with same locale is idempotent (no writes)
        const noop = syncPluginManifestLocale(installedDir, { storagePaths: [storageFile] });
        assert.equal(noop.ok, true);
        assert.equal(noop.changed, false);

        // Switching Antigravity language to English updates manifests on next getPanelState()
        writeFileSync(storageFile, JSON.stringify({ 'agy.locale': 'en-US' }));
        const st = hub.getPanelState();
        assert.equal(st.hostLocale, 'en');
        const enPlugin = JSON.parse(readFileSync(join(installedDir, 'plugin.json'), 'utf-8'));
        assert.equal(enPlugin.displayName, 'LAN Remote');
        assert.deepEqual(enPlugin.suggestedPrompts, MANIFEST_TRANSLATIONS.en.plugin.suggestedPrompts);
        const enSidecar = JSON.parse(
          readFileSync(join(installedDir, 'sidecars', 'remote_hub', 'sidecar.json'), 'utf-8')
        );
        assert.equal(enSidecar.display_name, 'LAN Remote');
        assert.equal(enSidecar.ui_config.views[0].title, 'LAN Remote');
      } finally {
        await hub.destroy();
      }

      // Git checkout protection: never overwrite source repo manifests
      const gitRepoPlugin = join(tmp, 'repo', 'plugin');
      mkdirSync(join(tmp, 'repo', '.git'), { recursive: true });
      mkdirSync(join(gitRepoPlugin, 'sidecars', 'remote_hub'), { recursive: true });
      writeFileSync(
        join(gitRepoPlugin, 'plugin.json'),
        JSON.stringify({ name: 'lan-remote', displayName: 'LAN Remote' }, null, 2)
      );
      assert.equal(isGitPluginCheckout(gitRepoPlugin), true);
      writeFileSync(storageFile, JSON.stringify({ 'agy.locale': 'zh-CN' }));
      const gitRes = syncPluginManifestLocale(gitRepoPlugin, { storagePaths: [storageFile] });
      assert.equal(gitRes.ok, true);
      assert.equal(gitRes.skipped, 'git_checkout');
      assert.equal(gitRes.changed, false);
      assert.equal(JSON.parse(readFileSync(join(gitRepoPlugin, 'plugin.json'), 'utf-8')).displayName, 'LAN Remote');
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  await test('Active child browser subagent keeps parent conversation running in listConversations & stream_poller', async () => {
    const parentId = 'parent-conv-1';
    const childId = 'browser-sub-1';
    const mockTrajectories = {
      [parentId]: {
        summary: 'Mobile Permission Dropdown Sync Issue',
        stepCount: 128,
        status: 'CASCADE_RUN_STATUS_IDLE',
        lastModifiedTime: '2026-12-30T16:14:00Z',
        trajectoryId: 'traj-parent',
      },
      [childId]: {
        summary: 'Buf Schema Proto Inspector',
        stepCount: 4,
        status: 'CASCADE_RUN_STATUS_RUNNING',
        lastModifiedTime: '2026-12-30T16:14:05Z',
        trajectoryId: 'traj-sub',
        trajectoryMetadata: {
          parentConversationId: parentId,
          rootConversationId: parentId,
          subagentType: 'browser',
          role: 'Buf Schema Proto Inspector',
        },
      },
    };

    const mockRouter = {
      discovery: { getInstances: async () => [{ pid: 1, workspaceId: '', appDataDir: '' }] },
      conversationAffinity: new Map(),
      conversationInstanceAffinity: new Map(),
      rpc: {
        call: async (method) => {
          if (method === 'GetAllCascadeTrajectories') return { trajectorySummaries: mockTrajectories };
          return {};
        },
      },
      rpcAny: async () => ({}),
      rpcForConversation: async (method, id) => {
        if (method === 'GetCascadeTrajectory') {
          const entry = mockTrajectories[id];
          return { cascadeId: id, status: entry?.status || 'CASCADE_RUN_STATUS_IDLE', numTotalSteps: entry?.stepCount || 0 };
        }
        if (method === 'GetAllCascadeTrajectories') {
          return { trajectorySummaries: mockTrajectories };
        }
        if (method === 'GetCascadeTrajectorySteps') {
          return { steps: [] };
        }
        return {};
      },
    };

    const handlers = createConversationHandlers({
      router: mockRouter,
      bridge: null,
      homeDir: tmpdir(),
      logger: { warn() {}, debug() {} },
      signals: new EventEmitter(),
      messageTracker: { annotateSteps: (_id, _off, s) => s },
    });
    const listed = await handlers.listConversations();
    const parentSummary = listed.trajectorySummaries[parentId];
    assert.ok(parentSummary);
    assert.equal(listed.trajectorySummaries[childId], undefined);
    assert.equal(parentSummary.status, 'CASCADE_RUN_STATUS_RUNNING');
    assert.equal(parentSummary.activeSubagents?.length, 1);
    assert.equal(parentSummary.activeSubagents[0].isBrowser, true);
    assert.equal(parentSummary.activeSubagents[0].role, 'Buf Schema Proto Inspector');

    // Stream poller reports running=true + activeSubagents even while parent status is IDLE
    const sent = [];
    const client = Object.assign(new EventEmitter(), {
      closed: false,
      sendJson: (msg) => sent.push(msg),
    });
    const attach = createStreamAttacher({
      router: mockRouter,
      signals: new EventEmitter(),
      messageTracker: { annotateSteps: (_id, _off, s) => s },
      logger: { debug() {} },
    });
    attach(client, parentId);
    await new Promise((r) => setTimeout(r, 30));
    client.closed = true;
    client.emit('close');

    const readyMsg = sent.find((m) => m.type === 'ready');
    assert.ok(readyMsg);
    assert.equal(readyMsg.running, true);
    assert.equal(readyMsg.activeSubagents?.length, 1);
    assert.equal(readyMsg.activeSubagents[0].isBrowser, true);
    assert.equal(readyMsg.activeSubagents[0].role, 'Buf Schema Proto Inspector');
  });

  await test('Project resolution disambiguates multi-folder projects and creates conversations via ConversationService with projectId', async () => {
    const codexProject = normalizeProjectRecord({
      id: 'proj-codex',
      name: 'codex-romete-mobile',
      projectResources: {
        resources: [
          { folderUri: 'file:///Volumes/dev/codex-romete-mobile' },
          { gitFolder: { folderUri: 'file:///Volumes/dev/antigravity-remote-mobile' } },
        ],
      },
    });
    const agProject = normalizeProjectRecord({
      id: 'proj-ag',
      name: 'antigravity-remote-mobile',
      projectResources: {
        resources: [{ folderUri: 'file:///Volumes/dev/antigravity-remote-mobile' }],
      },
    });
    const multiProject = normalizeProjectRecord({
      id: 'proj-hongguo',
      name: 'hongguo-desktop',
      projectResources: {
        resources: [
          { gitFolder: { folderUri: 'file:///Volumes/dev/hongguo-desktop' } },
          { gitFolder: { folderUri: 'file:///Volumes/dev/hongguo-drama' } },
        ],
      },
    });
    assert.equal(normalizeProjectRecord({ id: 'outside-of-project', name: 'Outside of Project' }), null);
    assert.equal(
      normalizeProjectRecord({ id: 'proj-sidecar', name: 'lan-remote/remote_hub', sidecar: { sidecarId: 'lan-remote/remote_hub' } }),
      null
    );
    assert.deepEqual(extractProjectWorkspaceUris({
      projectResources: {
        resources: [
          { folderUri: 'file:///Volumes/dev/codex-romete-mobile' },
          { gitFolder: { folderUri: 'file:///Volumes/dev/antigravity-remote-mobile' } },
        ],
      },
    }), ['file:///Volumes/dev/codex-romete-mobile', 'file:///Volumes/dev/antigravity-remote-mobile']);

    const projects = [codexProject, agProject, multiProject];
    // Primary match beats secondary gitFolder match
    assert.equal(findProjectForWorkspaceUri(projects, 'file:///Volumes/dev/codex-romete-mobile')?.id, 'proj-codex');
    assert.equal(findProjectForWorkspaceUri(projects, 'file:///Volumes/dev/antigravity-remote-mobile')?.id, 'proj-ag');
    // Secondary-only URI still resolves when unique
    assert.equal(findProjectForWorkspaceUri(projects, 'file:///Volumes/dev/hongguo-drama')?.id, 'proj-hongguo');
    assert.equal(findProjectForWorkspaceUri(projects, 'file:///Volumes/dev/unknown-dir'), null);

    const lsCalls = [];
    const csCalls = [];
    const fakeInst = { pid: 1001, httpsPort: 50001, csrfToken: 't', isHub: true, source: 'env' };
    const rpcProjects = [
      {
        id: 'proj-codex',
        name: 'codex-romete-mobile',
        projectResources: {
          resources: [
            { folderUri: 'file:///Volumes/dev/codex-romete-mobile' },
            { gitFolder: { folderUri: 'file:///Volumes/dev/antigravity-remote-mobile' } },
          ],
        },
      },
      {
        id: 'proj-ag',
        name: 'antigravity-remote-mobile',
        projectResources: {
          resources: [{ folderUri: 'file:///Volumes/dev/antigravity-remote-mobile' }],
        },
      },
      {
        id: 'proj-sidecar',
        name: 'lan-remote/remote_hub',
        sidecar: { sidecarId: 'lan-remote/remote_hub' },
      },
      { id: 'outside-of-project', name: 'Outside of Project' },
    ];

    const mockRouter = {
      discovery: { getInstances: async () => [fakeInst] },
      conversationAffinity: new Map(),
      conversationInstanceAffinity: new Map(),
      rpc: {
        call: async (method, body) => {
          lsCalls.push({ method, body });
          if (method === 'GetWorkspaceInfos') return { homeDirPath: '/Users/demo', workspaceInfos: [] };
          if (method === 'GetAllCascadeTrajectories') return { trajectorySummaries: {} };
          if (method === 'StartCascade') return { cascadeId: 'fallback-cascade-1' };
          if (method === 'UpdateConversationAnnotations') return {};
          return {};
        },
        callConversationService: async (method, body) => {
          csCalls.push({ method, body });
          return { conversation: { id: 'cs-rpc-conv', metadata: { projectId: body.projectId || 'outside-of-project' } } };
        },
      },
      rpcAny: async (method) => {
        if (method === 'ListProjects') return { projectIds: rpcProjects.map((p) => p.id) };
        if (method === 'ReadProjects') return { projects: rpcProjects };
        return {};
      },
    };

    let nextId = 1;
    const mockBridge = {
      hasConversationServiceConfig: () => true,
      callConversationService: async (method, body) => {
        csCalls.push({ via: 'bridge', method, body });
        if (method === 'CreateConversation' && body.model === 'invalid-model') {
          return { ok: false, status: 400, error: 'invalid model' };
        }
        return {
          ok: true,
          data: {
            conversation: {
              id: `cs-conv-${nextId++}`,
              metadata: { projectId: body.projectId || 'outside-of-project' },
            },
          },
        };
      },
    };

    const handlers = createConversationHandlers({
      router: mockRouter,
      bridge: mockBridge,
      homeDir: tmpdir(),
      logger: { warn() {}, debug() {} },
      signals: new EventEmitter(),
      messageTracker: { annotateSteps: (_id, _off, s) => s },
    });

    // 1. listWorkspaces exposes user projects with projectId & skips sidecar/outside-of-project
    const wsRes = await handlers.listWorkspaces();
    assert.equal(wsRes.workspaceInfos.length, 2);
    assert.equal(wsRes.workspaceInfos.find((w) => w.projectId === 'proj-codex')?.projectName, 'codex-romete-mobile');
    assert.equal(wsRes.workspaceInfos.find((w) => w.projectId === 'proj-ag')?.projectName, 'antigravity-remote-mobile');

    // 2. Creating with workspaceFolderAbsoluteUri alone resolves projectId and uses ConversationService/CreateConversation
    const createdCodex = await handlers.createConversation({
      workspaceFolderAbsoluteUri: 'file:///Volumes/dev/codex-romete-mobile',
      model: 'MODEL_PLACEHOLDER_M532',
      permissionMode: 'auto',
    });
    assert.equal(createdCodex.status, 201);
    assert.equal(createdCodex.data.cascadeId, 'cs-conv-1');
    assert.equal(createdCodex.data.projectId, 'proj-codex');
    assert.deepEqual(csCalls.at(-1).body, { projectId: 'proj-codex', model: 'MODEL_PLACEHOLDER_M532' });
    assert.equal(lsCalls.some((c) => c.method === 'StartCascade'), false);
    assert.equal(
      lsCalls.filter((c) => c.method === 'UpdateConversationAnnotations').at(-1)?.body?.cascadeId,
      'cs-conv-1'
    );

    // 3. Invalid model retries CreateConversation without model
    const createdRetry = await handlers.createConversation({
      projectId: 'proj-ag',
      model: 'invalid-model',
    });
    assert.equal(createdRetry.data.cascadeId, 'cs-conv-2');
    assert.equal(createdRetry.data.projectId, 'proj-ag');
    assert.deepEqual(csCalls.at(-2).body, { projectId: 'proj-ag', model: 'invalid-model' });
    assert.deepEqual(csCalls.at(-1).body, { projectId: 'proj-ag' });

    // 4. Explicit noProject uses ConversationService/CreateConversation without projectId
    const createdNoProj = await handlers.createConversation({ noProject: true });
    assert.equal(createdNoProj.data.cascadeId, 'cs-conv-3');
    assert.equal(createdNoProj.data.projectId, undefined);
    assert.deepEqual(csCalls.at(-1).body, {});

    // 5. Unregistered folder URI falls back to StartCascade
    const createdUnregistered = await handlers.createConversation({
      workspaceFolderAbsoluteUri: 'file:///Volumes/dev/unregistered-folder',
    });
    assert.equal(createdUnregistered.data.cascadeId, 'fallback-cascade-1');
    assert.equal(
      lsCalls.filter((c) => c.method === 'StartCascade').at(-1)?.body?.workspaceFolderAbsoluteUri,
      'file:///Volumes/dev/unregistered-folder'
    );
  });
}
