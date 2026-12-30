/**
 * Self-contained manual plugin updater for Antigravity LAN Remote.
 *
 * Checks GitHub Releases for newer plugin zip bundles, verifies SHA-256
 * checksums, extracts safely with Zip-Slip & symlink protection, syncs files
 * into the installed plugin directory while preserving `.data/`, and triggers
 * a clean sidecar restart (re-spawned by Antigravity `restart_policy: always`).
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { promisify } from 'node:util';

import { syncPluginManifestLocale } from './manifest_i18n.mjs';

const execFileAsync = promisify(execFile);

export const DEFAULT_REPO = 'xiaoyou-mete/antigravity-remote-mobile';
const MAX_DOWNLOAD_BYTES = 50 * 1024 * 1024; // 50 MB safety cap
const API_TIMEOUT_MS = 15_000;
const DOWNLOAD_TIMEOUT_MS = 60_000;

const ALLOWED_GITHUB_HOSTS = new Set([
  'github.com',
  'api.github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'codeload.github.com',
  'uploads.github.com',
]);

const SKIP_ENTRIES = new Set(['.data', '.DS_Store']);

function shouldSkipEntry(name) {
  return SKIP_ENTRIES.has(name) || name.startsWith('._');
}

export function extractRepoSlug(raw) {
  const value = typeof raw === 'string' ? raw : raw && typeof raw === 'object' ? raw.url : '';
  const text = String(value || '').trim();
  if (!text) return '';
  if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(text)) {
    return text.replace(/\.git$/i, '');
  }
  try {
    const u = new URL(text);
    if (u.hostname.toLowerCase() !== 'github.com') return '';
    const parts = u.pathname.replace(/^\/+|\/+$/g, '').split('/');
    if (parts.length < 2) return '';
    return `${parts[0]}/${parts[1].replace(/\.git$/i, '')}`;
  } catch {
    return '';
  }
}

export function readPluginManifest(pluginDir) {
  const manifestPath = join(pluginDir, 'plugin.json');
  try {
    const parsed = JSON.parse(readFileSync(manifestPath, 'utf-8'));
    if (parsed && typeof parsed === 'object') {
      return {
        name: String(parsed.name || 'lan-remote').trim() || 'lan-remote',
        version: String(parsed.version || '0.1.0').trim() || '0.1.0',
        repository: extractRepoSlug(parsed.repository) || extractRepoSlug(parsed.homepage) || '',
      };
    }
  } catch {
    // Fallback to defaults if manifest cannot be read
  }
  return { name: 'lan-remote', version: '0.1.0', repository: '' };
}

export function parseSemver(raw) {
  const cleaned = String(raw || '')
    .trim()
    .replace(/^[vV]/, '');
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(cleaned);
  if (!m) return null;
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    prerelease: m[4] ? m[4].split('.') : [],
    raw: `${Number(m[1])}.${Number(m[2])}.${Number(m[3])}${m[4] ? `-${m[4]}` : ''}`,
  };
}

export function compareSemver(aRaw, bRaw) {
  const a = parseSemver(aRaw);
  const b = parseSemver(bRaw);
  if (!a || !b) return 0;
  if (a.major !== b.major) return a.major > b.major ? 1 : -1;
  if (a.minor !== b.minor) return a.minor > b.minor ? 1 : -1;
  if (a.patch !== b.patch) return a.patch > b.patch ? 1 : -1;

  const aPre = a.prerelease;
  const bPre = b.prerelease;
  if (aPre.length === 0 && bPre.length === 0) return 0;
  if (aPre.length === 0) return 1; // release > prerelease
  if (bPre.length === 0) return -1;

  const len = Math.max(aPre.length, bPre.length);
  for (let i = 0; i < len; i++) {
    if (i >= aPre.length) return -1;
    if (i >= bPre.length) return 1;
    const ai = aPre[i];
    const bi = bPre[i];
    if (ai === bi) continue;
    const aNum = /^\d+$/.test(ai);
    const bNum = /^\d+$/.test(bi);
    if (aNum && bNum) return Number(ai) > Number(bi) ? 1 : -1;
    if (aNum !== bNum) return aNum ? -1 : 1;
    return ai > bi ? 1 : -1;
  }
  return 0;
}

export function isAllowedDownloadUrl(rawUrl, { allowUnsafeUrls = false } = {}) {
  try {
    const u = new URL(String(rawUrl || ''));
    if (allowUnsafeUrls) {
      return u.protocol === 'http:' || u.protocol === 'https:';
    }
    if (u.protocol !== 'https:') return false;
    const host = u.hostname.toLowerCase();
    return ALLOWED_GITHUB_HOSTS.has(host) || host.endsWith('.githubusercontent.com');
  } catch {
    return false;
  }
}

export function parseSha256Sums(text) {
  const map = new Map();
  for (const line of String(text || '').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const m = /^([a-fA-F0-9]{64})\s+\*?(.+)$/.exec(trimmed);
    if (!m) continue;
    const hash = m[1].toLowerCase();
    const filename = m[2].trim().replace(/^\.\//, '');
    map.set(filename, hash);
    const base = filename.split('/').pop();
    if (base) map.set(base, hash);
  }
  return map;
}

function sha256Buffer(buf) {
  return createHash('sha256').update(buf).digest('hex').toLowerCase();
}

async function readResponseBuffer(res, maxBytes) {
  const contentLength = Number(res.headers?.get?.('content-length') || 0);
  if (contentLength > maxBytes) {
    throw new Error(`下载文件过大（${Math.round(contentLength / 1024 / 1024)}MB），已中止`);
  }
  if (!res.body || typeof res.body.getReader !== 'function') {
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > maxBytes) {
      throw new Error('下载文件超过大小限制，已中止');
    }
    return buf;
  }
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    const chunk = Buffer.from(value);
    total += chunk.length;
    if (total > maxBytes) {
      try {
        await reader.cancel();
      } catch {
        // ignore cancel error
      }
      throw new Error('下载文件超过大小限制，已中止');
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, total);
}

async function defaultExtractZip(zipPath, destDir) {
  mkdirSync(destDir, { recursive: true });
  const candidates =
    process.platform === 'win32'
      ? [
          ['tar', ['-xf', zipPath, '-C', destDir]],
          [
            'powershell.exe',
            [
              '-NoProfile',
              '-NonInteractive',
              '-Command',
              `Expand-Archive -LiteralPath '${zipPath.replace(/'/g, "''")}' -DestinationPath '${destDir.replace(/'/g, "''")}' -Force`,
            ],
          ],
        ]
      : process.platform === 'darwin'
        ? [
            ['unzip', ['-q', '-o', zipPath, '-d', destDir]],
            ['tar', ['-xf', zipPath, '-C', destDir]],
          ]
        : [
            ['unzip', ['-q', '-o', zipPath, '-d', destDir]],
            ['python3', ['-m', 'zipfile', '-e', zipPath, destDir]],
            ['bsdtar', ['-xf', zipPath, '-C', destDir]],
          ];

  let lastErr = null;
  for (const [cmd, args] of candidates) {
    try {
      await execFileAsync(cmd, args, { timeout: 30_000, maxBuffer: 10 * 1024 * 1024 });
      return;
    } catch (err) {
      lastErr = err;
    }
  }
  throw new Error(`解压更新包失败：${lastErr?.message || '未找到可用解压工具'}`);
}

function assertSafeTree(rootDir) {
  const resolvedRoot = resolve(rootDir);
  const stack = [resolvedRoot];
  while (stack.length > 0) {
    const dir = stack.pop();
    for (const entry of readdirSync(dir)) {
      const full = resolve(dir, entry);
      const rel = relative(resolvedRoot, full);
      if (rel.startsWith('..') || rel === '') {
        throw new Error(`更新包包含非法路径：${entry}`);
      }
      const st = lstatSync(full);
      if (st.isSymbolicLink()) {
        throw new Error(`更新包包含不安全的符号链接：${rel}`);
      }
      if (st.isDirectory()) {
        stack.push(full);
      }
    }
  }
}

function locateExtractedPluginDir(extractDir) {
  const directPluginSubdir = join(extractDir, 'plugin');
  if (existsSync(join(directPluginSubdir, 'plugin.json'))) {
    return directPluginSubdir;
  }
  if (existsSync(join(extractDir, 'plugin.json'))) {
    return extractDir;
  }
  const topEntries = readdirSync(extractDir).filter((name) => !shouldSkipEntry(name) && name !== '__MACOSX');
  if (topEntries.length === 1) {
    const single = join(extractDir, topEntries[0]);
    if (lstatSync(single).isDirectory()) {
      if (existsSync(join(single, 'plugin', 'plugin.json'))) {
        return join(single, 'plugin');
      }
      if (existsSync(join(single, 'plugin.json'))) {
        return single;
      }
    }
  }
  throw new Error('更新包结构无效：未找到 plugin.json');
}

function copyTreeFiltered(srcDir, dstDir) {
  mkdirSync(dstDir, { recursive: true });
  for (const name of readdirSync(srcDir)) {
    if (shouldSkipEntry(name)) continue;
    const src = join(srcDir, name);
    const dst = join(dstDir, name);
    const st = lstatSync(src);
    if (existsSync(dst) && lstatSync(dst).isDirectory() !== st.isDirectory()) {
      rmSync(dst, { recursive: true, force: true });
    }
    if (st.isDirectory()) {
      copyTreeFiltered(src, dst);
    } else if (st.isFile()) {
      copyFileSafe(src, dst);
    }
  }
}

function copyFileSafe(src, dst) {
  mkdirSync(dirname(dst), { recursive: true });
  const tmp = `${dst}.${process.pid}.${Date.now()}.upd`;
  try {
    copyFileSync(src, tmp);
    renameSync(tmp, dst);
  } catch {
    try {
      rmSync(tmp, { force: true });
    } catch {
      // ignore
    }
    copyFileSync(src, dst);
  }
}

function pruneRemovedFiles(srcDir, dstDir) {
  if (!existsSync(dstDir)) return;
  const srcNames = new Set(readdirSync(srcDir).filter((n) => !shouldSkipEntry(n)));
  for (const name of readdirSync(dstDir)) {
    if (shouldSkipEntry(name)) continue;
    const dst = join(dstDir, name);
    const src = join(srcDir, name);
    if (!srcNames.has(name)) {
      rmSync(dst, { recursive: true, force: true });
      continue;
    }
    const dstStat = lstatSync(dst);
    const srcStat = lstatSync(src);
    if (dstStat.isDirectory() && srcStat.isDirectory()) {
      pruneRemovedFiles(src, dst);
    } else if (dstStat.isDirectory() !== srcStat.isDirectory()) {
      rmSync(dst, { recursive: true, force: true });
    }
  }
}

function filesDiffer(pathA, pathB) {
  const hasA = existsSync(pathA);
  const hasB = existsSync(pathB);
  if (hasA !== hasB) return true;
  if (!hasA) return false;
  return !readFileSync(pathA).equals(readFileSync(pathB));
}

function truncateNotes(body, maxLen = 600) {
  const text = String(body || '').trim();
  if (!text) return '';
  if (text.length <= maxLen) return text;
  return `${text.slice(0, maxLen).trimEnd()}…`;
}

export class PluginUpdater {
  constructor({
    pluginDir,
    repo = '',
    apiBaseUrl = 'https://api.github.com',
    fetchImpl = globalThis.fetch,
    extractZipImpl = defaultExtractZip,
    onRestart = null,
    restartDelayMs = 600,
    allowOverwriteGit = false,
    allowUnsafeUrls = false,
    manifestLocaleOptions = {},
  }) {
    this.pluginDir = resolve(pluginDir);
    this.manifestLocaleOptions = manifestLocaleOptions;
    this.manifest = readPluginManifest(this.pluginDir);
    this.repo =
      extractRepoSlug(repo) ||
      extractRepoSlug(process.env.LAN_REMOTE_UPDATE_REPO) ||
      this.manifest.repository ||
      DEFAULT_REPO;
    this.apiBaseUrl = String(apiBaseUrl || 'https://api.github.com').replace(/\/+$/, '');
    this.fetchImpl = fetchImpl;
    this.extractZipImpl = extractZipImpl;
    this.onRestart = typeof onRestart === 'function' ? onRestart : null;
    this.restartDelayMs = restartDelayMs;
    this.allowOverwriteGit = Boolean(allowOverwriteGit);
    this.allowUnsafeUrls = Boolean(allowUnsafeUrls);
    this.isGitCheckout = !this.allowOverwriteGit && existsSync(join(this.pluginDir, '..', '.git'));

    this._checkInFlight = null;
    this._applyInFlight = null;

    this.state = {
      status: 'idle',
      repo: this.repo,
      currentVersion: this.manifest.version,
      latestVersion: '',
      hasUpdate: false,
      releaseUrl: `https://github.com/${this.repo}/releases`,
      releaseName: '',
      releaseNotes: '',
      publishedAt: '',
      assetName: '',
      assetSize: 0,
      assetUrl: '',
      checksumUrl: '',
      checkedAt: 0,
      updatedToVersion: '',
      needsAppRestart: false,
      canApply: !this.isGitCheckout,
      isGitCheckout: this.isGitCheckout,
      error: '',
    };
  }

  setRestartHandler(fn) {
    this.onRestart = typeof fn === 'function' ? fn : null;
  }

  getState() {
    return { ...this.state };
  }

  _isBusy() {
    return ['checking', 'downloading', 'installing', 'restarting'].includes(this.state.status);
  }

  async checkForUpdates() {
    if (this._applyInFlight) return this.getState();
    if (this._checkInFlight) return this._checkInFlight;

    this._checkInFlight = (async () => {
      this.state = {
        ...this.state,
        status: 'checking',
        error: '',
      };

      try {
        if (typeof this.fetchImpl !== 'function') {
          throw new Error('当前 Node 运行环境不支持 fetch');
        }
        const url = `${this.apiBaseUrl}/repos/${this.repo}/releases/latest`;
        const res = await this.fetchImpl(url, {
          method: 'GET',
          headers: {
            Accept: 'application/vnd.github+json',
            'User-Agent': `antigravity-lan-remote/${this.manifest.version}`,
          },
          signal: AbortSignal.timeout(API_TIMEOUT_MS),
        });

        if (res.status === 404) {
          this.state = {
            ...this.state,
            status: 'no_release',
            hasUpdate: false,
            latestVersion: '',
            assetName: '',
            assetSize: 0,
            assetUrl: '',
            checksumUrl: '',
            checkedAt: Date.now(),
            error: '',
          };
          return this.getState();
        }

        if (res.status === 403 && res.headers?.get?.('x-ratelimit-remaining') === '0') {
          throw new Error('GitHub API 请求频率受限，请稍后再试');
        }

        if (!res.ok) {
          throw new Error(`检查更新失败 (HTTP ${res.status})`);
        }

        const release = await res.json();
        const rawTag = String(release.tag_name || release.name || '').trim();
        const parsedLatest = parseSemver(rawTag);
        if (!parsedLatest) {
          throw new Error(`无法解析远程版本号：${rawTag || '空'}`);
        }

        const assets = Array.isArray(release.assets) ? release.assets : [];
        const zipAsset =
          assets.find((a) => /^lan-remote-.*\.zip$/i.test(String(a?.name || ''))) ||
          assets.find((a) => /\.zip$/i.test(String(a?.name || ''))) ||
          null;
        const checksumAsset =
          assets.find((a) => /^sha256sums?\.txt$/i.test(String(a?.name || ''))) ||
          assets.find((a) => /\.sha256$/i.test(String(a?.name || ''))) ||
          null;

        const assetUrl = zipAsset ? String(zipAsset.browser_download_url || '') : '';
        const checksumUrl = checksumAsset ? String(checksumAsset.browser_download_url || '') : '';

        if (assetUrl && !isAllowedDownloadUrl(assetUrl, { allowUnsafeUrls: this.allowUnsafeUrls })) {
          throw new Error('远程安装包下载地址不受信任');
        }
        if (checksumUrl && !isAllowedDownloadUrl(checksumUrl, { allowUnsafeUrls: this.allowUnsafeUrls })) {
          throw new Error('远程校验文件地址不受信任');
        }

        const hasUpdate = compareSemver(parsedLatest.raw, this.manifest.version) > 0;

        this.state = {
          ...this.state,
          status: hasUpdate ? 'available' : 'up_to_date',
          latestVersion: parsedLatest.raw,
          hasUpdate,
          releaseUrl: String(release.html_url || `https://github.com/${this.repo}/releases`),
          releaseName: String(release.name || rawTag),
          releaseNotes: truncateNotes(release.body),
          publishedAt: String(release.published_at || ''),
          assetName: zipAsset ? String(zipAsset.name || '') : '',
          assetSize: zipAsset ? Number(zipAsset.size || 0) : 0,
          assetUrl,
          checksumUrl,
          checkedAt: Date.now(),
          error: '',
        };

        return this.getState();
      } catch (err) {
        const isTimeout = err?.name === 'TimeoutError' || err?.name === 'AbortError';
        this.state = {
          ...this.state,
          status: 'error',
          checkedAt: Date.now(),
          error: isTimeout ? '连接 GitHub 超时，请检查网络后重试' : String(err?.message || err),
        };
        return this.getState();
      } finally {
        this._checkInFlight = null;
      }
    })();

    return this._checkInFlight;
  }

  async applyUpdate() {
    if (this._applyInFlight) return this._applyInFlight;

    this._applyInFlight = (async () => {
      if (this.isGitCheckout) {
        this.state = {
          ...this.state,
          status: 'error',
          error: '当前运行在源码开发目录，请使用 git pull 更新，避免覆盖本地开发代码',
        };
        return this.getState();
      }

      if (!this.state.checkedAt || !this.state.assetUrl) {
        await this.checkForUpdates();
      }

      if (!this.state.hasUpdate) {
        return this.getState();
      }

      if (!this.state.assetUrl) {
        this.state = {
          ...this.state,
          status: 'error',
          error: '该 Release 未包含可安装的 .zip 更新包，请前往 GitHub Release 页面手动下载',
        };
        return this.getState();
      }

      if (!isAllowedDownloadUrl(this.state.assetUrl, { allowUnsafeUrls: this.allowUnsafeUrls })) {
        this.state = {
          ...this.state,
          status: 'error',
          error: '安装包下载地址校验未通过',
        };
        return this.getState();
      }

      const workDir = mkdtempSync(join(tmpdir(), 'aglr-update-'));
      const zipPath = join(workDir, 'release.zip');
      const extractDir = join(workDir, 'extracted');
      const backupDir = join(workDir, 'backup');

      try {
        this.state = { ...this.state, status: 'downloading', error: '' };

        const zipRes = await this.fetchImpl(this.state.assetUrl, {
          method: 'GET',
          redirect: 'follow',
          headers: { 'User-Agent': `antigravity-lan-remote/${this.manifest.version}` },
          signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
        });
        if (!zipRes.ok) {
          throw new Error(`下载更新包失败 (HTTP ${zipRes.status})`);
        }
        if (zipRes.url && !isAllowedDownloadUrl(zipRes.url, { allowUnsafeUrls: this.allowUnsafeUrls })) {
          throw new Error('更新包重定向到了不受信任的域名');
        }
        const zipBuf = await readResponseBuffer(zipRes, MAX_DOWNLOAD_BYTES);
        if (zipBuf.length < 22) {
          throw new Error('下载的更新包为空或已损坏');
        }

        if (this.state.checksumUrl) {
          const sumRes = await this.fetchImpl(this.state.checksumUrl, {
            method: 'GET',
            redirect: 'follow',
            headers: { 'User-Agent': `antigravity-lan-remote/${this.manifest.version}` },
            signal: AbortSignal.timeout(API_TIMEOUT_MS),
          });
          if (!sumRes.ok) {
            throw new Error(`下载 SHA256 校验文件失败 (HTTP ${sumRes.status})`);
          }
          const sums = parseSha256Sums(await sumRes.text());
          const expected = sums.get(this.state.assetName);
          if (!expected) {
            throw new Error(`校验文件中缺少 ${this.state.assetName} 的摘要`);
          }
          const actual = sha256Buffer(zipBuf);
          if (actual !== expected) {
            throw new Error('更新包 SHA-256 校验不匹配，已中止安装');
          }
        }

        writeFileSync(zipPath, zipBuf);

        this.state = { ...this.state, status: 'installing', error: '' };

        await this.extractZipImpl(zipPath, extractDir);
        assertSafeTree(extractDir);
        const stagedPluginDir = locateExtractedPluginDir(extractDir);

        const newManifest = readPluginManifest(stagedPluginDir);
        if (newManifest.name !== this.manifest.name) {
          throw new Error(`更新包插件名不匹配：期望 ${this.manifest.name}，实际 ${newManifest.name}`);
        }
        if (!parseSemver(newManifest.version)) {
          throw new Error(`更新包版本号无效：${newManifest.version}`);
        }
        if (!existsSync(join(stagedPluginDir, 'sidecars', 'remote_hub', 'main.mjs'))) {
          throw new Error('更新包缺少核心入口 sidecars/remote_hub/main.mjs');
        }

        const needsAppRestart =
          filesDiffer(join(this.pluginDir, 'plugin.json'), join(stagedPluginDir, 'plugin.json')) ||
          filesDiffer(
            join(this.pluginDir, 'sidecars', 'remote_hub', 'sidecar.json'),
            join(stagedPluginDir, 'sidecars', 'remote_hub', 'sidecar.json')
          );

        copyTreeFiltered(this.pluginDir, backupDir);

        try {
          copyTreeFiltered(stagedPluginDir, this.pluginDir);
          pruneRemovedFiles(stagedPluginDir, this.pluginDir);
        } catch (syncErr) {
          try {
            copyTreeFiltered(backupDir, this.pluginDir);
            pruneRemovedFiles(backupDir, this.pluginDir);
          } catch {
            // Best-effort rollback
          }
          throw new Error(`写入更新文件失败，已回滚：${syncErr?.message || syncErr}`);
        }

        // Re-apply localized manifest display strings so the freshly updated
        // plugin.json / sidecar.json stay aligned with Antigravity's UI language.
        syncPluginManifestLocale(this.pluginDir, {
          ...this.manifestLocaleOptions,
          allowOverwriteGit: this.allowOverwriteGit,
        });

        this.state = {
          ...this.state,
          status: this.onRestart ? 'restarting' : 'updated',
          hasUpdate: false,
          updatedToVersion: newManifest.version,
          needsAppRestart,
          error: '',
        };

        if (this.onRestart) {
          const triggerRestart = this.onRestart;
          const timer = setTimeout(() => {
            Promise.resolve(triggerRestart()).catch(() => {});
          }, this.restartDelayMs);
          timer.unref?.();
        }

        return this.getState();
      } catch (err) {
        const isTimeout = err?.name === 'TimeoutError' || err?.name === 'AbortError';
        this.state = {
          ...this.state,
          status: 'error',
          error: isTimeout ? '下载更新包超时，请检查网络后重试' : String(err?.message || err),
        };
        return this.getState();
      } finally {
        try {
          rmSync(workDir, { recursive: true, force: true });
        } catch {
          // ignore cleanup failure
        }
        this._applyInFlight = null;
      }
    })();

    return this._applyInFlight;
  }
}
