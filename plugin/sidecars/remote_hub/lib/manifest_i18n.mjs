/**
 * Synchronizes plugin manifest display fields (`plugin.json` and `sidecar.json`)
 * with Antigravity Desktop App's configured UI language (`agy.locale`).
 *
 * Antigravity's plugin detail page currently renders static strings directly
 * from `plugin.json` and `sidecar.json` without a native `nls.json` / locale
 * map mechanism. Updating the installed manifests on sidecar startup (and when
 * host locale changes) keeps the plugin page aligned with the host language,
 * while strictly refusing to mutate git source checkouts.
 */
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { normalizeHostLocale, readHostUiLocale } from './host_locale.mjs';

export const MANIFEST_TRANSLATIONS = {
  en: {
    plugin: {
      displayName: 'LAN Remote',
      description:
        'Zero-relay LAN mobile web remote control for Antigravity Desktop App with QR code pairing and direct Language Server streaming.',
      suggestedPrompts: [
        'Open the LAN Remote panel to pair my phone over local Wi-Fi',
        'Check which mobile devices are connected to LAN Remote',
        'Start a new task and monitor progress from my phone over LAN',
      ],
    },
    sidecar: {
      display_name: 'LAN Remote',
      description:
        'Zero-relay LAN mobile web remote control for Antigravity Desktop App with QR pairing and direct Language Server WebSocket streaming.',
      viewTitle: 'LAN Remote',
    },
  },
  'zh-CN': {
    plugin: {
      displayName: '局域网远控',
      description:
        'Antigravity 桌面端纯局域网手机网页远控插件，无需外网中转，支持扫码配对与 Language Server 直连流式同步。',
      suggestedPrompts: [
        '打开局域网远控面板，通过本地 Wi-Fi 配对我的手机',
        '查看当前有哪些手机设备已连接到局域网远控',
        '新建一个任务并在手机上通过局域网实时查看进度',
      ],
    },
    sidecar: {
      display_name: '局域网远控',
      description:
        'Antigravity 桌面端纯局域网手机网页远控插件，无需外网中转，支持扫码配对与 Language Server WebSocket 直连流式同步。',
      viewTitle: '局域网远控',
    },
  },
};

export function isGitPluginCheckout(pluginDir) {
  const dir = resolve(pluginDir);
  return existsSync(join(dir, '.git')) || existsSync(join(dir, '..', '.git'));
}

function writeFileAtomic(filePath, content) {
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.i18n`;
  try {
    writeFileSync(tmpPath, content, 'utf-8');
    renameSync(tmpPath, filePath);
  } catch {
    try {
      rmSync(tmpPath, { force: true });
    } catch {
      // ignore temp cleanup failure
    }
    writeFileSync(filePath, content, 'utf-8');
  }
}

function updateJsonManifest(filePath, mutator) {
  if (!existsSync(filePath)) return false;
  const raw = readFileSync(filePath, 'utf-8');
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;

  const changed = mutator(parsed);
  if (!changed) return false;

  const next = `${JSON.stringify(parsed, null, 2)}\n`;
  if (next === raw) return false;
  writeFileAtomic(filePath, next);
  return true;
}

function arraysEqual(a, b) {
  return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => v === b[i]);
}

export function syncPluginManifestLocale(
  pluginDir,
  {
    locale = '',
    storagePaths = null,
    allowOverwriteGit = false,
    sidecarRelPath = join('sidecars', 'remote_hub', 'sidecar.json'),
  } = {}
) {
  const targetLocale = locale ? normalizeHostLocale(locale) : readHostUiLocale({ storagePaths });
  if (!targetLocale || !MANIFEST_TRANSLATIONS[targetLocale]) {
    return { ok: true, skipped: 'no_locale', locale: '', changed: false, files: [] };
  }

  const resolvedPluginDir = resolve(pluginDir);
  if (!allowOverwriteGit && isGitPluginCheckout(resolvedPluginDir)) {
    return { ok: true, skipped: 'git_checkout', locale: targetLocale, changed: false, files: [] };
  }

  const dict = MANIFEST_TRANSLATIONS[targetLocale];
  const changedFiles = [];

  try {
    const pluginJsonPath = join(resolvedPluginDir, 'plugin.json');
    const pluginChanged = updateJsonManifest(pluginJsonPath, (doc) => {
      let dirty = false;
      if (doc.displayName !== dict.plugin.displayName) {
        doc.displayName = dict.plugin.displayName;
        dirty = true;
      }
      if (doc.description !== dict.plugin.description) {
        doc.description = dict.plugin.description;
        dirty = true;
      }
      if (!arraysEqual(doc.suggestedPrompts, dict.plugin.suggestedPrompts)) {
        doc.suggestedPrompts = [...dict.plugin.suggestedPrompts];
        dirty = true;
      }
      return dirty;
    });
    if (pluginChanged) changedFiles.push('plugin.json');

    const sidecarJsonPath = join(resolvedPluginDir, sidecarRelPath);
    const sidecarChanged = updateJsonManifest(sidecarJsonPath, (doc) => {
      let dirty = false;
      if (doc.display_name !== dict.sidecar.display_name) {
        doc.display_name = dict.sidecar.display_name;
        dirty = true;
      }
      if (doc.description !== dict.sidecar.description) {
        doc.description = dict.sidecar.description;
        dirty = true;
      }
      if (doc.ui_config && typeof doc.ui_config === 'object') {
        if (doc.ui_config.display_name !== dict.sidecar.display_name) {
          doc.ui_config.display_name = dict.sidecar.display_name;
          dirty = true;
        }
        if (Array.isArray(doc.ui_config.views) && doc.ui_config.views.length > 0) {
          const targetView =
            doc.ui_config.views.find((v) => v?.entrypoint === 'SIDECAR_UI_ENTRYPOINT_AUX_PANE') ||
            doc.ui_config.views[0];
          if (targetView && typeof targetView === 'object' && targetView.title !== dict.sidecar.viewTitle) {
            targetView.title = dict.sidecar.viewTitle;
            dirty = true;
          }
        }
      }
      return dirty;
    });
    if (sidecarChanged) changedFiles.push(sidecarRelPath);

    return {
      ok: true,
      skipped: '',
      locale: targetLocale,
      changed: changedFiles.length > 0,
      files: changedFiles,
    };
  } catch (err) {
    return {
      ok: false,
      skipped: '',
      locale: targetLocale,
      changed: changedFiles.length > 0,
      files: changedFiles,
      error: String(err?.message || err),
    };
  }
}
