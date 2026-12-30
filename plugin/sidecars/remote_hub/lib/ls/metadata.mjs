/**
 * Shared conversation metadata and disk-scanning utilities.
 *
 * Ported from L1M80/porta `packages/proxy/src/metadata.ts` (MIT, see LICENSE.porta).
 */
import { readdir, readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const KNOWN_APP_DATA_DIRS = ['antigravity', 'antigravity-ide', 'antigravity-cli'];
const CONVERSATION_EXTENSIONS = ['.pb', '.db'];

function conversationDirForAppDataDir(homeDir, appDataDir) {
  return join(homeDir, '.gemini', appDataDir, 'conversations');
}

function conversationIdFromFilename(file) {
  const extension = CONVERSATION_EXTENSIONS.find((ext) => file.endsWith(ext));
  return extension ? file.slice(0, -extension.length) : undefined;
}

function isRecord(value) {
  return typeof value === 'object' && value !== null;
}

/**
 * Metadata the LS requires on write RPCs. Mirrors what the VS Code extension
 * sends via MetadataProvider.
 */
export function getMetadata(fileAccessGranted = false) {
  const meta = {
    ideName: 'porta',
    ideVersion: '0.1.0',
    extensionVersion: '0.1.0',
  };
  if (fileAccessGranted) {
    meta.allowFileAccess = true;
    meta.allWorkspaceTrustGranted = true;
  }
  return meta;
}

/** Scan disk for conversation files that are not loaded in the LS memory. */
export async function scanDiskConversations(conversationsDirs, homeDir = homedir()) {
  const dirs = conversationsDirs ?? KNOWN_APP_DATA_DIRS.map((d) => conversationDirForAppDataDir(homeDir, d));
  const results = new Map();

  for (const conversationsDir of dirs) {
    let files;
    try {
      files = await readdir(conversationsDir);
    } catch {
      continue;
    }
    for (const file of files) {
      const id = conversationIdFromFilename(file);
      if (!id) continue;
      try {
        const mtime = (await stat(join(conversationsDir, file))).mtime.toISOString();
        const existing = results.get(id);
        if (!existing || existing.mtime < mtime) results.set(id, { id, mtime });
      } catch {
        results.set(id, { id, mtime: new Date().toISOString() });
      }
    }
  }
  return [...results.values()];
}

export function conversationDirsForAppDataDirs(appDataDirs, homeDir = homedir()) {
  const known = new Set(KNOWN_APP_DATA_DIRS);
  const dirs = new Set();
  for (const appDataDir of appDataDirs) {
    if (appDataDir && known.has(appDataDir)) dirs.add(conversationDirForAppDataDir(homeDir, appDataDir));
  }
  return [...dirs];
}

function workspaceArray(value) {
  if (!Array.isArray(value)) return [];
  return value.filter(isRecord).map((workspace) => ({
    ...(typeof workspace.workspaceFolderAbsoluteUri === 'string'
      ? { workspaceFolderAbsoluteUri: workspace.workspaceFolderAbsoluteUri }
      : {}),
    ...(typeof workspace.gitRootAbsoluteUri === 'string' ? { gitRootAbsoluteUri: workspace.gitRootAbsoluteUri } : {}),
    ...(isRecord(workspace.repository)
      ? {
          repository: {
            ...(typeof workspace.repository.computedName === 'string'
              ? { computedName: workspace.repository.computedName }
              : {}),
            ...(typeof workspace.repository.gitOriginUrl === 'string'
              ? { gitOriginUrl: workspace.repository.gitOriginUrl }
              : {}),
          },
        }
      : {}),
    ...(typeof workspace.branchName === 'string' ? { branchName: workspace.branchName } : {}),
  }));
}

/**
 * Workspace metadata of a conversation summary. Antigravity 1.x exposes it at
 * `summary.workspaces`; 2.x also mirrors it under `summary.trajectoryMetadata`.
 */
export function extractConversationWorkspaces(summary) {
  if (!isRecord(summary)) return [];

  const topLevel = workspaceArray(summary.workspaces);
  if (topLevel.length > 0) return topLevel;

  const trajectoryMetadata = summary.trajectoryMetadata;
  if (!isRecord(trajectoryMetadata)) return [];

  const metadataWorkspaces = workspaceArray(trajectoryMetadata.workspaces);
  if (metadataWorkspaces.length > 0) return metadataWorkspaces;

  if (!Array.isArray(trajectoryMetadata.workspaceUris)) return [];
  return trajectoryMetadata.workspaceUris
    .filter((uri) => typeof uri === 'string')
    .map((uri) => ({ workspaceFolderAbsoluteUri: uri }));
}

export function getPrimaryWorkspaceUri(summary) {
  return extractConversationWorkspaces(summary)[0]?.workspaceFolderAbsoluteUri;
}

export function withNormalizedConversationWorkspaces(summary) {
  if (Array.isArray(summary.workspaces) && summary.workspaces.length > 0) return summary;
  const workspaces = extractConversationWorkspaces(summary);
  if (workspaces.length === 0) return summary;
  return { ...summary, workspaces };
}

const PROJECT_NAME_CACHE_TTL_MS = 30_000;
const projectNameCache = new Map();

export async function getProjectNameMap(homeDir = homedir()) {
  const now = Date.now();
  const cached = projectNameCache.get(homeDir);
  if (cached && now - cached.at <= PROJECT_NAME_CACHE_TTL_MS) {
    return cached.map;
  }

  const map = new Map();
  const projectsDir = join(homeDir, '.gemini', 'config', 'projects');
  let files;
  try {
    files = await readdir(projectsDir);
  } catch {
    projectNameCache.set(homeDir, { at: now, map });
    return map;
  }
  for (const file of files) {
    if (!file.endsWith('.json')) continue;
    try {
      const data = JSON.parse(await readFile(join(projectsDir, file), 'utf8'));
      if (data.id && data.name) {
        let name = data.name;
        try {
          name = decodeURIComponent(name);
        } catch {
          // Keep the raw name
        }
        map.set(data.id, name);
      }
    } catch {
      // Ignore invalid json
    }
  }
  projectNameCache.set(homeDir, { at: now, map });
  return map;
}
