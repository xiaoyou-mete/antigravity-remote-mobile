/**
 * Unit & integration tests for the in-panel manual PluginUpdater.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  compareSemver,
  extractRepoSlug,
  isAllowedDownloadUrl,
  parseSemver,
  parseSha256Sums,
  PluginUpdater,
} from '../plugin/sidecars/remote_hub/lib/updater.mjs';
import { createRemoteHub } from '../plugin/sidecars/remote_hub/main.mjs';
import { test } from './helpers.mjs';

function makePluginFixture(dir, { version = '0.1.0', name = 'lan-remote', extraFile = '' } = {}) {
  mkdirSync(join(dir, 'sidecars', 'remote_hub'), { recursive: true });
  mkdirSync(join(dir, 'assets'), { recursive: true });
  writeFileSync(
    join(dir, 'plugin.json'),
    JSON.stringify({
      name,
      displayName: 'LAN Remote',
      version,
      repository: 'https://github.com/xiaoyou-mete/antigravity-remote-mobile',
    }, null, 2)
  );
  writeFileSync(join(dir, 'sidecars', 'remote_hub', 'sidecar.json'), JSON.stringify({ command: 'node', args: ['main.mjs'] }));
  writeFileSync(join(dir, 'sidecars', 'remote_hub', 'main.mjs'), `export const v = '${version}';\n`);
  writeFileSync(join(dir, 'assets', 'logo.svg'), `<svg data-v="${version}"/>`);
  if (extraFile) {
    writeFileSync(join(dir, extraFile), 'legacy-file');
  }
}

function createRealZip(stageDir, outZipPath) {
  execFileSync('zip', ['-qr', outZipPath, '.'], { cwd: stageDir });
  return readFileSync(outZipPath);
}

function mockJsonResponse(status, body, headers = {}) {
  const hdrs = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v)]));
  return {
    ok: status >= 200 && status < 300,
    status,
    url: 'https://api.github.com/repos/xiaoyou-mete/antigravity-remote-mobile/releases/latest',
    headers: { get: (k) => hdrs.get(String(k).toLowerCase()) ?? null },
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

function mockBinaryResponse(status, buf, url) {
  return {
    ok: status >= 200 && status < 300,
    status,
    url,
    headers: { get: (k) => (String(k).toLowerCase() === 'content-length' ? String(buf.length) : null) },
    arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
    text: async () => buf.toString('utf-8'),
  };
}

export async function runUpdaterTests() {
  await test('Semver parsing and comparison handles v-prefix and prereleases', () => {
    assert.deepEqual(parseSemver('v1.2.3')?.raw, '1.2.3');
    assert.equal(parseSemver('not-a-version'), null);
    assert.equal(compareSemver('0.2.0', '0.1.0'), 1);
    assert.equal(compareSemver('v0.1.0', '0.1.0'), 0);
    assert.equal(compareSemver('0.1.0', '0.2.0'), -1);
    assert.equal(compareSemver('0.2.0', '0.2.0-beta.1'), 1);
    assert.equal(compareSemver('0.2.0-beta.2', '0.2.0-beta.1'), 1);
    assert.equal(compareSemver('0.2.0-beta.10', '0.2.0-beta.2'), 1);
  });

  await test('Repo slug extraction, SHA256SUMS parser, and GitHub URL allowlist', () => {
    assert.equal(extractRepoSlug('https://github.com/foo/bar.git'), 'foo/bar');
    assert.equal(extractRepoSlug({ type: 'git', url: 'https://github.com/foo/bar/' }), 'foo/bar');
    assert.equal(extractRepoSlug('foo/bar'), 'foo/bar');
    assert.equal(extractRepoSlug('https://evil.example.com/foo/bar'), '');

    assert.equal(isAllowedDownloadUrl('https://github.com/foo/bar/releases/download/v0.2.0/a.zip'), true);
    assert.equal(isAllowedDownloadUrl('https://objects.githubusercontent.com/some/asset'), true);
    assert.equal(isAllowedDownloadUrl('http://github.com/foo/bar/a.zip'), false);
    assert.equal(isAllowedDownloadUrl('https://evil.example.com/a.zip'), false);

    const hash = 'a'.repeat(64);
    const sums = parseSha256Sums(`${hash}  lan-remote-0.2.0.zip\n# comment\n${'b'.repeat(64)} *./dir/other.zip\n`);
    assert.equal(sums.get('lan-remote-0.2.0.zip'), hash);
    assert.equal(sums.get('other.zip'), 'b'.repeat(64));
  });

  await test('PluginUpdater checks GitHub release, verifies SHA-256, preserves .data, prunes stale files, and triggers restart', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'aglr-upd-test-'));
    try {
      const installedDir = join(tmp, 'installed', 'lan-remote');
      makePluginFixture(installedDir, { version: '0.1.0', extraFile: 'obsolete.txt' });
      mkdirSync(join(installedDir, '.data'), { recursive: true });
      writeFileSync(join(installedDir, '.data', 'auth.json'), JSON.stringify({ devices: [{ id: 'dev-1' }] }));

      const stageDir = join(tmp, 'release-stage');
      makePluginFixture(join(stageDir, 'plugin'), { version: '0.2.0' });
      writeFileSync(join(stageDir, 'install.sh'), '#!/usr/bin/env bash\n');
      const zipPath = join(tmp, 'lan-remote-0.2.0.zip');
      const zipBuf = createRealZip(stageDir, zipPath);
      const zipHash = createHash('sha256').update(zipBuf).digest('hex');
      const sumsBuf = Buffer.from(`${zipHash}  lan-remote-0.2.0.zip\n`, 'utf-8');

      const zipUrl = 'https://github.com/xiaoyou-mete/antigravity-remote-mobile/releases/download/v0.2.0/lan-remote-0.2.0.zip';
      const sumUrl = 'https://github.com/xiaoyou-mete/antigravity-remote-mobile/releases/download/v0.2.0/SHA256SUMS.txt';

      const fetchImpl = async (url) => {
        if (url.endsWith('/releases/latest')) {
          return mockJsonResponse(200, {
            tag_name: 'v0.2.0',
            name: 'LAN Remote v0.2.0',
            body: '- Added in-panel updater',
            html_url: 'https://github.com/xiaoyou-mete/antigravity-remote-mobile/releases/tag/v0.2.0',
            published_at: '2026-12-29T12:00:00Z',
            assets: [
              { name: 'lan-remote-0.2.0.zip', size: zipBuf.length, browser_download_url: zipUrl },
              { name: 'SHA256SUMS.txt', size: sumsBuf.length, browser_download_url: sumUrl },
            ],
          });
        }
        if (url === zipUrl) return mockBinaryResponse(200, zipBuf, zipUrl);
        if (url === sumUrl) return mockBinaryResponse(200, sumsBuf, sumUrl);
        return mockJsonResponse(404, { message: 'Not Found' });
      };

      let restarted = false;
      const updater = new PluginUpdater({
        pluginDir: installedDir,
        fetchImpl,
        onRestart: () => {
          restarted = true;
        },
        restartDelayMs: 20,
      });

      const checkSt = await updater.checkForUpdates();
      assert.equal(checkSt.status, 'available');
      assert.equal(checkSt.hasUpdate, true);
      assert.equal(checkSt.latestVersion, '0.2.0');
      assert.equal(checkSt.assetName, 'lan-remote-0.2.0.zip');

      const applySt = await updater.applyUpdate();
      assert.equal(applySt.status, 'restarting');
      assert.equal(applySt.updatedToVersion, '0.2.0');
      assert.equal(applySt.needsAppRestart, true);

      // Verify updated files, pruned stale file, and preserved .data
      const updatedManifest = JSON.parse(readFileSync(join(installedDir, 'plugin.json'), 'utf-8'));
      assert.equal(updatedManifest.version, '0.2.0');
      assert.ok(readFileSync(join(installedDir, 'sidecars', 'remote_hub', 'main.mjs'), 'utf-8').includes('0.2.0'));
      assert.equal(existsSync(join(installedDir, 'obsolete.txt')), false);
      const preservedAuth = JSON.parse(readFileSync(join(installedDir, '.data', 'auth.json'), 'utf-8'));
      assert.equal(preservedAuth.devices[0].id, 'dev-1');

      await new Promise((r) => setTimeout(r, 60));
      assert.equal(restarted, true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  await test('PluginUpdater rejects SHA-256 mismatch, symlinks, and git checkout overwrites', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'aglr-upd-sec-'));
    try {
      const installedDir = join(tmp, 'installed', 'lan-remote');
      makePluginFixture(installedDir, { version: '0.1.0' });

      const stageDir = join(tmp, 'stage');
      makePluginFixture(join(stageDir, 'plugin'), { version: '0.2.0' });
      const zipBuf = createRealZip(stageDir, join(tmp, 'lan-remote-0.2.0.zip'));
      const badSums = Buffer.from(`${'0'.repeat(64)}  lan-remote-0.2.0.zip\n`, 'utf-8');
      const zipUrl = 'https://github.com/xiaoyou-mete/antigravity-remote-mobile/releases/download/v0.2.0/lan-remote-0.2.0.zip';
      const sumUrl = 'https://github.com/xiaoyou-mete/antigravity-remote-mobile/releases/download/v0.2.0/SHA256SUMS.txt';

      const fetchMismatch = async (url) => {
        if (url.endsWith('/releases/latest')) {
          return mockJsonResponse(200, {
            tag_name: 'v0.2.0',
            assets: [
              { name: 'lan-remote-0.2.0.zip', size: zipBuf.length, browser_download_url: zipUrl },
              { name: 'SHA256SUMS.txt', size: badSums.length, browser_download_url: sumUrl },
            ],
          });
        }
        if (url === zipUrl) return mockBinaryResponse(200, zipBuf, zipUrl);
        if (url === sumUrl) return mockBinaryResponse(200, badSums, sumUrl);
        return mockJsonResponse(404, {});
      };

      const updater = new PluginUpdater({ pluginDir: installedDir, fetchImpl: fetchMismatch });
      await updater.checkForUpdates();
      const mismatchSt = await updater.applyUpdate();
      assert.equal(mismatchSt.status, 'error');
      assert.ok(mismatchSt.error.includes('SHA-256'));
      assert.equal(JSON.parse(readFileSync(join(installedDir, 'plugin.json'), 'utf-8')).version, '0.1.0');

      // Symlink inside extracted archive must be rejected
      const goodHash = createHash('sha256').update(zipBuf).digest('hex');
      const goodSums = Buffer.from(`${goodHash}  lan-remote-0.2.0.zip\n`, 'utf-8');
      const updaterSymlink = new PluginUpdater({
        pluginDir: installedDir,
        fetchImpl: async (url) => {
          if (url === sumUrl) return mockBinaryResponse(200, goodSums, sumUrl);
          return fetchMismatch(url);
        },
        extractZipImpl: async (_zipPath, destDir) => {
          makePluginFixture(join(destDir, 'plugin'), { version: '0.2.0' });
          symlinkSync('/etc/hosts', join(destDir, 'plugin', 'evil-link'));
        },
      });
      await updaterSymlink.checkForUpdates();
      const symSt = await updaterSymlink.applyUpdate();
      assert.equal(symSt.status, 'error');
      assert.ok(symSt.error.includes('符号链接'));

      // Git checkout guard
      const repoPluginDir = join(tmp, 'git-repo', 'plugin');
      mkdirSync(join(tmp, 'git-repo', '.git'), { recursive: true });
      makePluginFixture(repoPluginDir, { version: '0.1.0' });
      const gitUpdater = new PluginUpdater({ pluginDir: repoPluginDir, fetchImpl: fetchMismatch });
      assert.equal(gitUpdater.getState().canApply, false);
      const gitApply = await gitUpdater.applyUpdate();
      assert.equal(gitApply.status, 'error');
      assert.ok(gitApply.error.includes('git pull'));
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  await test('createRemoteHub exposes update state and handles 404 no_release cleanly', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'aglr-hub-upd-'));
    try {
      const pluginDir = join(tmp, 'lan-remote');
      makePluginFixture(pluginDir, { version: '0.1.0' });
      const hub = createRemoteHub({
        dataDir: join(pluginDir, '.data'),
        pluginDir,
        portOverride: 0,
        updaterOptions: {
          fetchImpl: async () => mockJsonResponse(404, { message: 'Not Found' }),
        },
      });
      try {
        const init = hub.getPanelState();
        assert.equal(init.version, '0.1.0');
        assert.equal(init.update.status, 'idle');
        const checked = await hub.checkForUpdates();
        assert.equal(checked.update.status, 'no_release');
      } finally {
        await hub.destroy();
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
}
