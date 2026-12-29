/**
 * Local media file lookup and path-containment helpers for serving images
 * referenced in Antigravity conversations (`/api/media` and `/api/files`).
 */
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, extname, isAbsolute, join, resolve as resolvePath, sep } from 'node:path';

const MAX_MEDIA_BYTES = 20 * 1024 * 1024;
const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg', '.bmp', '.ico', '.avif']);

const MIME_BY_EXT = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.avif': 'image/avif',
};

export function resolveAppDataDir() {
  const override = process.env.ANTIGRAVITY_SIDECAR_APP_DATA_DIR;
  if (override && isAbsolute(override) && existsSync(join(override, 'brain'))) {
    return resolvePath(override);
  }
  const execData = process.env.ANTIGRAVITY_EXECUTABLE_DATA_DIR;
  if (execData) {
    for (let d = resolvePath(execData); d !== dirname(d); d = dirname(d)) {
      if (basename(d) === 'sidecar_data') {
        const candidate = dirname(d);
        if (existsSync(join(candidate, 'brain'))) return candidate;
      }
    }
  }
  const defaultDir = join(homedir(), '.gemini', 'antigravity');
  if (existsSync(join(defaultDir, 'brain'))) return defaultDir;
  return defaultDir;
}

function getBrainRoot(appDataDir) {
  try {
    const real = realpathSync(join(appDataDir, 'brain'));
    return real.endsWith(sep) ? real : real + sep;
  } catch {
    return '';
  }
}

export function decodeLocalFileRef(rawRef) {
  const s = String(rawRef || '').trim();
  if (!s) return null;
  if (/^file:\/\//i.test(s)) {
    try {
      const url = new URL(s);
      if (url.protocol !== 'file:') return null;
      let pathname = decodeURIComponent(url.pathname);
      if (process.platform === 'win32' && /^\/[A-Za-z]:/.test(pathname)) {
        pathname = pathname.slice(1).replace(/\//g, '\\');
      }
      return pathname;
    } catch {
      return null;
    }
  }
  return s;
}

export function isWithinRoot(rootDir, targetPath, { fileOnly = false } = {}) {
  if (!rootDir || !targetPath) return false;
  try {
    const realRoot = realpathSync(rootDir);
    const prefix = realRoot.endsWith(sep) ? realRoot : realRoot + sep;
    const st = statSync(targetPath);
    if (fileOnly && !st.isFile()) return false;
    const realTarget = realpathSync(targetPath);
    return realTarget === realRoot || realTarget.startsWith(prefix);
  } catch {
    return false;
  }
}

export function isWithinBrain(appDataDir, targetPath, { fileOnly = false } = {}) {
  if (!appDataDir || !targetPath) return false;
  const root = getBrainRoot(appDataDir);
  if (!root) return false;
  try {
    const st = statSync(targetPath);
    if (fileOnly && !st.isFile()) return false;
    const real = realpathSync(targetPath);
    return real.startsWith(root);
  } catch {
    return false;
  }
}

export function readImageFile(appDataDir, targetRef, { homeDir = homedir(), extraRoots = [] } = {}) {
  const localPath = decodeLocalFileRef(targetRef);
  if (!localPath || !isAbsolute(localPath)) return null;
  const ext = extname(localPath).toLowerCase();
  if (!IMAGE_EXTS.has(ext)) return null;

  const allowed =
    isWithinBrain(appDataDir, localPath, { fileOnly: true }) ||
    (homeDir && isWithinRoot(homeDir, localPath, { fileOnly: true })) ||
    extraRoots.some((root) => root && isWithinRoot(root, localPath, { fileOnly: true }));
  if (!allowed) return null;

  try {
    const st = statSync(localPath);
    if (!st.isFile() || st.size > MAX_MEDIA_BYTES) return null;
    return {
      mime: MIME_BY_EXT[ext] || 'application/octet-stream',
      data: readFileSync(localPath),
      isSvg: ext === '.svg',
    };
  } catch {
    return null;
  }
}
