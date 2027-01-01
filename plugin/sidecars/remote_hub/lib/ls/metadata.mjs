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

export const OUTSIDE_OF_PROJECT_ID = 'outside-of-project';

export function isRealProjectId(id) {
  return typeof id === 'string' && Boolean(id.trim()) && id.trim() !== OUTSIDE_OF_PROJECT_ID;
}

export function normalizeWorkspaceUriKey(uri) {
  if (typeof uri !== 'string') return '';
  let raw = uri.trim();
  if (!raw) return '';
  try {
    raw = decodeURIComponent(raw);
  } catch {
    // Keep raw string when URI contains malformed percent sequences
  }
  raw = raw.replace(/^file:\/\//i, '').replace(/\\/g, '/').replace(/\/+$/, '');
  if (/^\/[A-Za-z]:/.test(raw)) raw = raw.slice(1);
  return raw.toLowerCase();
}

function toFileUri(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed) return '';
  if (/^file:\/\//i.test(trimmed)) return trimmed;
  if (trimmed.startsWith('/') && !trimmed.includes('\n')) return `file://${encodeURI(trimmed)}`;
  return '';
}

function collectOrderedProjectUris(value, out, seen, depth = 0) {
  if (!value || depth > 5) return;
  if (typeof value === 'string') {
    const uri = toFileUri(value);
    const key = normalizeWorkspaceUriKey(uri);
    if (uri && key && !seen.has(key)) {
      seen.add(key);
      out.push(uri);
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectOrderedProjectUris(item, out, seen, depth + 1);
    return;
  }
  if (isRecord(value)) {
    // Prefer primary folderUri / gitFolder.folderUri ordering used by Antigravity 2.x ProjectResources
    for (const key of ['folderUri', 'folder_uri', 'workspaceUri', 'workspace_uri', 'rootUri', 'rootPath']) {
      if (key in value) collectOrderedProjectUris(value[key], out, seen, depth + 1);
    }
    if ('gitFolder' in value) collectOrderedProjectUris(value.gitFolder, out, seen, depth + 1);
    if ('git_folder' in value) collectOrderedProjectUris(value.git_folder, out, seen, depth + 1);
    if ('resources' in value) collectOrderedProjectUris(value.resources, out, seen, depth + 1);
    if ('workspaceUris' in value) collectOrderedProjectUris(value.workspaceUris, out, seen, depth + 1);
    if ('workspace_uris' in value) collectOrderedProjectUris(value.workspace_uris, out, seen, depth + 1);
  }
}

export function extractProjectWorkspaceUris(project) {
  if (!isRecord(project)) return [];
  const out = [];
  const seen = new Set();
  collectOrderedProjectUris(project.projectResources ?? project.project_resources, out, seen);
  collectOrderedProjectUris(
    project.workspaceUri ?? project.workspace_uri ?? project.rootUri ?? project.rootPath,
    out,
    seen
  );
  collectOrderedProjectUris(project.environments, out, seen);
  return out;
}

export function normalizeProjectRecord(raw) {
  if (!isRecord(raw) || !isRealProjectId(raw.id)) return null;
  // Sidecar projects (e.g. lan-remote/remote_hub, swarm/swarm_board) are internal plugin containers
  if (isRecord(raw.sidecar) && (raw.sidecar.sidecarId || raw.sidecar.sidecar_id || Object.keys(raw.sidecar).length > 0)) {
    return null;
  }
  const id = raw.id.trim();
  let name = typeof raw.name === 'string' ? raw.name.trim() : '';
  if (name) {
    try {
      name = decodeURIComponent(name);
    } catch {
      // Keep the raw name
    }
  }
  const workspaceUris = extractProjectWorkspaceUris(raw);
  return {
    id,
    name,
    workspaceUris,
    primaryWorkspaceUri: workspaceUris[0] || '',
  };
}

export function findProjectForWorkspaceUri(projects, workspaceUri) {
  const want = normalizeWorkspaceUriKey(workspaceUri);
  if (!want || !Array.isArray(projects) || projects.length === 0) return null;

  const bySpecificity = (a, b) => (a.workspaceUris?.length || 999) - (b.workspaceUris?.length || 999);

  // Pass 1: exact primary folder match (disambiguates projects sharing secondary gitFolders)
  const primaryMatches = projects.filter(
    (p) => p && isRealProjectId(p.id) && normalizeWorkspaceUriKey(p.primaryWorkspaceUri) === want
  );
  if (primaryMatches.length > 0) {
    primaryMatches.sort(bySpecificity);
    return primaryMatches[0];
  }

  // Pass 2: secondary resource match
  const secondaryMatches = projects.filter(
    (p) =>
      p &&
      isRealProjectId(p.id) &&
      Array.isArray(p.workspaceUris) &&
      p.workspaceUris.some((u) => normalizeWorkspaceUriKey(u) === want)
  );
  if (secondaryMatches.length > 0) {
    secondaryMatches.sort(bySpecificity);
    return secondaryMatches[0];
  }

  return null;
}

const PROJECT_CACHE_TTL_MS = 30_000;
const diskProjectsCache = new Map();

export async function readDiskProjects(homeDir = homedir()) {
  const now = Date.now();
  const cached = diskProjectsCache.get(homeDir);
  if (cached && now - cached.at <= PROJECT_CACHE_TTL_MS) {
    return cached.projects;
  }

  const projects = [];
  const projectsDir = join(homeDir, '.gemini', 'config', 'projects');
  let files;
  try {
    files = await readdir(projectsDir);
  } catch {
    diskProjectsCache.set(homeDir, { at: now, projects });
    return projects;
  }
  for (const file of files) {
    if (!file.endsWith('.json')) continue;
    try {
      const data = JSON.parse(await readFile(join(projectsDir, file), 'utf8'));
      const normalized = normalizeProjectRecord(data);
      if (normalized) projects.push(normalized);
    } catch {
      // Ignore invalid json
    }
  }
  diskProjectsCache.set(homeDir, { at: now, projects });
  return projects;
}

export async function getProjectNameMap(homeDir = homedir()) {
  const projects = await readDiskProjects(homeDir);
  const map = new Map();
  for (const proj of projects) {
    if (proj.id && proj.name) map.set(proj.id, proj.name);
  }
  return map;
}
