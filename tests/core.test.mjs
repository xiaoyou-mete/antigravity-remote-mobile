/**
 * Core unit tests: QR ISO/IEC 18004 encoder + macOS CoreImage scan, Network/TUN
 * private IP detection, AuthManager single-use QR & PIN rate limiting,
 * TranscriptStore incremental tailing, and Settings/LS discovery helpers.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { AuthManager } from '../plugin/sidecars/remote_hub/lib/auth.mjs';
import {
  parseCommandCandidate,
  parsePsCandidates,
  seedInstanceFromEnv,
} from '../plugin/sidecars/remote_hub/lib/ls/discovery.mjs';
import {
  discoverLanInterfaces,
  isFakeIpRange,
  isPrivateIp,
  SettingsStore,
} from '../plugin/sidecars/remote_hub/lib/network.mjs';
import { encodeQR, qrToSvg } from '../plugin/sidecars/remote_hub/lib/qrcode.mjs';
import { extractUserRequestText, TranscriptStore } from '../plugin/sidecars/remote_hub/lib/transcript.mjs';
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

      const ex1 = auth.exchangePairing({
        token: pair1.token,
        ip: '192.168.3.50',
        userAgent: 'Mozilla/5.0 (Linux; Android 14; ALN-AL00) AppleWebKit/537.36 Chrome/120.0 Mobile',
      });
      assert.equal(ex1.ok, true);
      assert.ok(ex1.sessionToken.startsWith('aglr.'));
      assert.ok(ex1.cookieHeader.includes('HttpOnly'));

      const replay = auth.exchangePairing({ token: pair1.token, ip: '192.168.3.50', userAgent: 'x' });
      assert.equal(replay.ok, false);

      const verified = auth.verifySessionToken(ex1.sessionToken);
      assert.ok(verified);
      assert.equal(verified.device.id, ex1.device.id);

      for (let i = 0; i < 5; i++) {
        const bad = auth.exchangePairing({ pin: '000000', ip: '192.168.3.99', userAgent: 'x' });
        assert.equal(bad.ok, false);
        assert.equal(bad.status, 401);
      }
      const throttled = auth.exchangePairing({ pin: '000000', ip: '192.168.3.99', userAgent: 'x' });
      assert.equal(throttled.ok, false);
      assert.equal(throttled.status, 429);

      assert.equal(auth.revokeDevice(ex1.device.id), true);
      assert.deepEqual(revokedEvents, [ex1.device.id]);
      assert.equal(auth.verifySessionToken(ex1.sessionToken), null);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  await test('TranscriptStore: incremental tailing, USER_REQUEST extraction, full step & path safety', () => {
    const appData = mkdtempSync(join(tmpdir(), 'aglr-brain-'));
    const convId = '11111111-2222-3333-4444-555555555555';
    const logsDir = join(appData, 'brain', convId, '.system_generated', 'logs');
    mkdirSync(logsDir, { recursive: true });
    const compactFile = join(logsDir, 'transcript.jsonl');
    const fullFile = join(logsDir, 'transcript_full.jsonl');

    try {
      const step0 = {
        step_index: 0,
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        status: 'DONE',
        created_at: '2026-12-28T06:00:00Z',
        content: '<USER_REQUEST>\n帮我跑一下单测\n</USER_REQUEST>\n<ADDITIONAL_METADATA>ignored</ADDITIONAL_METADATA>',
      };
      const step1 = {
        step_index: 1,
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        created_at: '2026-12-28T06:00:02Z',
        model: 'gemini-4-neon-high',
        thinking: 'Checking test runner...',
        tool_calls: [{ name: 'run_command', args: { CommandLine: '"npm test"', toolSummary: '"Run tests"' } }],
      };
      writeFileSync(compactFile, JSON.stringify(step0) + '\n' + JSON.stringify(step1) + '\n');
      writeFileSync(
        fullFile,
        JSON.stringify(step0) + '\n' + JSON.stringify({ ...step1, content: 'FULL_UNTRUNCATED_CONTENT' }) + '\n'
      );
      writeFileSync(join(appData, 'brain', convId, 'report.md'), '# Test Report\nAll green.\n');

      const store = new TranscriptStore(appData);
      const r1 = store.readSteps(convId);
      assert.equal(r1.exists, true);
      assert.equal(r1.steps.length, 2);
      assert.equal(r1.steps[0].kind, 'user');
      assert.equal(r1.steps[0].text, '帮我跑一下单测');
      assert.equal(r1.steps[1].kind, 'assistant');
      assert.equal(r1.steps[1].toolCalls[0].name, 'run_command');

      const step2 = {
        step_index: 2,
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        created_at: '2026-12-28T06:00:05Z',
        content: '全部测试通过！',
      };
      appendFileSync(compactFile, JSON.stringify(step2) + '\n');
      const r2 = store.readSteps(convId);
      assert.equal(r2.steps.length, 3);
      assert.equal(r2.steps[2].text, '全部测试通过！');
      assert.equal(r2.epoch, r1.epoch);

      const full1 = store.readFullStep(convId, 1);
      assert.equal(full1.content, 'FULL_UNTRUNCATED_CONTENT');

      const arts = store.listArtifacts(convId);
      assert.equal(arts.length, 1);
      assert.equal(arts[0].name, 'report.md');
      assert.equal(store.readArtifact(convId, '../secret.txt'), null);
      assert.equal(store.readBrainMedia('/etc/passwd'), null);
      assert.equal(store.readImageFile('/etc/passwd'), null);

      const uploadDir = join(appData, 'brain', convId, '.user_uploaded');
      mkdirSync(uploadDir, { recursive: true });
      const uploadedPng = join(uploadDir, 'media_1.png');
      writeFileSync(uploadedPng, Buffer.from('89504e470d0a1a0a', 'hex'));
      const step3 = {
        step_index: 3,
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        status: 'DONE',
        created_at: '2026-12-28T06:00:10Z',
        content: '<USER_REQUEST>\n看这张图\n</USER_REQUEST>',
        media: [{ mime_type: 'image/png', uri: uploadedPng }],
      };
      appendFileSync(compactFile, JSON.stringify(step3) + '\n');
      const r3 = store.readSteps(convId);
      assert.deepEqual(r3.steps[3].media, [uploadedPng]);
      const imgRead = store.readImageFile(`file://${uploadedPng}`);
      assert.ok(imgRead && imgRead.mime === 'image/png');

      assert.equal(extractUserRequestText('<USER_REQUEST>hi</USER_REQUEST>'), 'hi');
    } finally {
      rmSync(appData, { recursive: true, force: true });
    }
  });

  await test('Settings migration & Language Server discovery helpers', () => {
    const dir = mkdtempSync(join(tmpdir(), 'aglr-settings-'));
    try {
      writeFileSync(
        join(dir, 'settings.json'),
        JSON.stringify({ mode: 'proxy', upstreamUrl: 'http://127.0.0.1:3070', port: 9000 })
      );
      const store = new SettingsStore(dir);
      assert.equal(store.get().mode, 'porta_ui');
      assert.equal(store.get().upstreamUrl, undefined);
      assert.equal(store.get().port, 9000);
      assert.equal(store.update({ mode: 'builtin' }).mode, 'builtin');
      assert.equal(store.update({ mode: 'proxy' }).mode, 'porta_ui');
      assert.equal(new SettingsStore(dir).get().mode, 'porta_ui');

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
}
