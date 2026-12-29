/**
 * Detects the Antigravity desktop host UI language from its Electron
 * `app_storage.json` (`agy.locale`), so embedded sidecar UIs (the panel) can
 * follow the app language instead of the OS/iframe navigator language.
 */
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const APP_DIR_NAMES = ['Antigravity', 'Antigravity IDE', 'antigravity'];

function storagePathCandidates() {
  const home = homedir();
  let base;
  if (process.platform === 'darwin') {
    base = join(home, 'Library', 'Application Support');
  } else if (process.platform === 'win32') {
    base = process.env.APPDATA || join(home, 'AppData', 'Roaming');
  } else {
    base = process.env.XDG_CONFIG_HOME || join(home, '.config');
  }
  return APP_DIR_NAMES.map((name) => join(base, name, 'app_storage.json'));
}

export function normalizeHostLocale(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (s === 'en' || s.startsWith('en-') || s.startsWith('en_')) return 'en';
  if (s === 'zh' || s.startsWith('zh-') || s.startsWith('zh_')) return 'zh-CN';
  return '';
}

export function readHostUiLocale() {
  for (const file of storagePathCandidates()) {
    try {
      const data = JSON.parse(readFileSync(file, 'utf-8'));
      const locale = normalizeHostLocale(data?.['agy.locale']);
      if (locale) return locale;
    } catch {
      // ignore missing/malformed storage, try next candidate
    }
  }
  return '';
}
