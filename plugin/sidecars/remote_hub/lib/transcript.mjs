/**
 * Incremental transcript reader, step normalizer, and artifact browser for
 * Antigravity Desktop App conversations stored under `<appData>/brain/<convId>/`.
 *
 * Follows the same read-only file contract and path-containment rules used by
 * the official built-in `swarm_board` sidecar.
 */
import { closeSync, existsSync, fstatSync, openSync, readdirSync, readFileSync, readSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, extname, isAbsolute, join, resolve as resolvePath, sep } from 'node:path';

const ID_RE = /^[0-9a-f-]{8,}$/i;
const ANCHOR_BYTES = 64;
const MAX_CACHE_ENTRIES = 64;
const MAX_MEDIA_BYTES = 20 * 1024 * 1024;
const ARTIFACT_IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg', '.bmp', '.ico', '.avif']);
const ARTIFACT_TEXT_EXTS = new Set(['.md', '.txt', '.json', '.yaml', '.yml', '.log']);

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
  '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
};

export function isValidConversationId(id) {
  return typeof id === 'string' && ID_RE.test(id) && !id.includes('..') && !id.includes('/') && !id.includes('\\');
}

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

export function getBrainRoot(appDataDir) {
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

export function conversationDir(appDataDir, convId) {
  if (!isValidConversationId(convId)) return null;
  const dir = resolvePath(appDataDir, 'brain', convId);
  const root = resolvePath(appDataDir, 'brain');
  const prefix = root.endsWith(sep) ? root : root + sep;
  return dir.startsWith(prefix) ? dir : null;
}

export function transcriptPath(appDataDir, convId, full = false) {
  const dir = conversationDir(appDataDir, convId);
  if (!dir) return null;
  return join(dir, '.system_generated', 'logs', full ? 'transcript_full.jsonl' : 'transcript.jsonl');
}

function readExact(fd, length, position) {
  if (length <= 0) return Buffer.alloc(0);
  const buf = Buffer.allocUnsafe(length);
  let total = 0;
  while (total < length) {
    const n = readSync(fd, buf, total, length - total, position + total);
    if (n <= 0) return null;
    total += n;
  }
  return buf;
}

function parseJsonLines(text) {
  const out = [];
  for (const line of String(text || '').split('\n')) {
    if (!line.trim()) continue;
    try {
      const obj = JSON.parse(line);
      if (obj && typeof obj === 'object') out.push(obj);
    } catch {
      // Torn trailing line while actively writing; next poll picks it up.
    }
  }
  return out;
}

export function extractUserRequestText(rawContent) {
  const text = String(rawContent || '');
  const m = /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/i.exec(text);
  if (m) return m[1].trim();
  return text.trim();
}

function extractUploadedImages(raw, appDataDir) {
  const images = [];
  const seen = new Set();
  const pushIfSafe = (rawPath) => {
    const localPath = decodeLocalFileRef(rawPath);
    if (!localPath || seen.has(localPath)) return;
    const ext = extname(localPath).toLowerCase();
    if (!ARTIFACT_IMAGE_EXTS.has(ext)) return;
    if (isWithinBrain(appDataDir, localPath, { fileOnly: true }) || isWithinRoot(homedir(), localPath, { fileOnly: true })) {
      seen.add(localPath);
      images.push(localPath);
    }
  };

  if (Array.isArray(raw?.media)) {
    for (const item of raw.media) {
      if (!item || typeof item !== 'object') continue;
      if (typeof item.uri === 'string' && item.uri.trim()) pushIfSafe(item.uri);
      else if (typeof item.path === 'string' && item.path.trim()) pushIfSafe(item.path);
    }
  }

  const text = String(raw?.content || '');
  const re = /-\s+((?:file:\/\/)?\/[^\n]+\.(?:png|jpe?g|webp|gif|bmp|avif|svg))/gi;
  for (const m of text.matchAll(re)) {
    pushIfSafe(m[1].trim());
  }
  return images;
}

function summarizeToolArg(name, args) {
  if (!args || typeof args !== 'object') return '';
  const clean = (v) => String(v ?? '').replace(/^"|"$/g, '').trim();
  const pick = (keys) => {
    for (const k of keys) {
      if (args[k] !== undefined && args[k] !== '') return clean(args[k]);
    }
    return '';
  };
  if (name === 'run_command') return pick(['toolSummary', 'CommandLine']);
  if (name === 'read_file' || name === 'write_file' || name === 'edit_file') {
    const p = pick(['Path']);
    return p ? basename(p) : '';
  }
  if (name === 'search_web') return pick(['query']);
  if (name === 'update_focus') return pick(['focus']);
  return pick(['title', 'query', 'Path', 'Description', 'Action', 'focus']).slice(0, 80);
}

export function normalizeStep(raw, appDataDir) {
  const stepIndex = Number.isInteger(raw.step_index) ? raw.step_index : -1;
  const type = String(raw.type || '');
  const source = String(raw.source || '');
  const status = String(raw.status || 'DONE');
  const createdAt = raw.created_at || '';
  const truncated = Array.isArray(raw.truncated_fields) && raw.truncated_fields.length > 0;

  if (type === 'USER_INPUT') {
    const media = extractUploadedImages(raw, appDataDir);
    return {
      stepIndex,
      kind: 'user',
      status,
      createdAt,
      text: extractUserRequestText(raw.content),
      media,
      truncated,
    };
  }

  if (type === 'PLANNER_RESPONSE') {
    const toolCalls = Array.isArray(raw.tool_calls)
      ? raw.tool_calls.map((tc) => ({
          name: String(tc.name || ''),
          summary: summarizeToolArg(tc.name, tc.args),
          args: tc.args || {},
        }))
      : [];
    return {
      stepIndex,
      kind: 'assistant',
      status,
      createdAt,
      model: raw.model || '',
      thinking: typeof raw.thinking === 'string' ? raw.thinking.trim() : '',
      text: typeof raw.content === 'string' ? raw.content : '',
      toolCalls,
      inputTokens: raw.input_tokens || 0,
      outputTokens: raw.output_tokens || 0,
      truncated,
    };
  }

  if (type === 'ERROR_MESSAGE') {
    return {
      stepIndex,
      kind: 'error',
      status,
      createdAt,
      text: String(raw.content || raw.error || 'Unknown error'),
      truncated,
    };
  }

  // Tool output / generic system step
  const contentStr = typeof raw.content === 'string' ? raw.content : '';
  const preview = contentStr.length > 500 ? `${contentStr.slice(0, 500)}…` : contentStr;
  return {
    stepIndex,
    kind: 'tool_result',
    source,
    type,
    status,
    createdAt,
    exitCode: typeof raw.exit_code === 'number' ? raw.exit_code : null,
    preview,
    fullLength: contentStr.length,
    truncated: truncated || contentStr.length > 500,
  };
}

export class TranscriptStore {
  constructor(appDataDir = resolveAppDataDir()) {
    this.appDataDir = appDataDir;
    this.cache = new Map(); // path -> incremental cache entry
  }

  _touch(key, entry) {
    this.cache.delete(key);
    this.cache.set(key, entry);
    if (this.cache.size > MAX_CACHE_ENTRIES) {
      this.cache.delete(this.cache.keys().next().value);
    }
  }

  readSteps(convId) {
    const file = transcriptPath(this.appDataDir, convId, false);
    if (!file || !existsSync(file)) {
      return { exists: false, steps: [], mtime: 0, size: 0, epoch: 0 };
    }

    let st;
    try {
      st = statSync(file);
    } catch {
      return { exists: false, steps: [], mtime: 0, size: 0, epoch: 0 };
    }

    const hit = this.cache.get(file);
    if (hit && hit.ino === st.ino && hit.size === st.size && hit.mtime === st.mtimeMs) {
      this._touch(file, hit);
      return { exists: true, steps: hit.steps, mtime: hit.mtime, size: hit.size, epoch: hit.epoch };
    }

    // Attempt incremental append read when file grew on the same inode
    if (hit && hit.ino === st.ino && st.size >= hit.size && hit.readOffset > 0) {
      const appended = this._tryReadAppend(file, hit);
      if (appended) {
        this._touch(file, appended);
        return { exists: true, steps: appended.steps, mtime: appended.mtime, size: appended.size, epoch: appended.epoch };
      }
    }

    // Full read fallback
    const full = this._readFull(file, hit ? hit.epoch + 1 : 1);
    if (!full) {
      this.cache.delete(file);
      return { exists: false, steps: [], mtime: 0, size: 0, epoch: 0 };
    }
    this._touch(file, full);
    return { exists: true, steps: full.steps, mtime: full.mtime, size: full.size, epoch: full.epoch };
  }

  _tryReadAppend(file, hit) {
    let fd = -1;
    try {
      fd = openSync(file, 'r');
      const fs = fstatSync(fd);
      if (fs.ino !== hit.ino || fs.size < hit.size || hit.readOffset > fs.size) return null;
      if (hit.headAnchor.length > 0) {
        const head = readExact(fd, hit.headAnchor.length, 0);
        if (!head || !head.equals(hit.headAnchor)) return null;
      }
      if (hit.tailAnchor.length > 0) {
        const tail = readExact(fd, hit.tailAnchor.length, hit.readOffset - hit.tailAnchor.length);
        if (!tail || !tail.equals(hit.tailAnchor)) return null;
      }
      const slice = readExact(fd, fs.size - hit.readOffset, hit.readOffset);
      if (!slice) return null;

      const lastNl = slice.lastIndexOf(0x0a);
      let readOffset = hit.readOffset;
      let tailAnchor = hit.tailAnchor;
      let headAnchor = hit.headAnchor;
      let addedSteps = [];
      if (lastNl >= 0) {
        const completeLen = lastNl + 1;
        const completeBuf = slice.subarray(0, completeLen);
        addedSteps = parseJsonLines(completeBuf.toString('utf-8')).map((r) => normalizeStep(r, this.appDataDir));
        readOffset = hit.readOffset + completeLen;
        if (completeLen >= ANCHOR_BYTES) {
          tailAnchor = Buffer.from(slice.subarray(completeLen - ANCHOR_BYTES, completeLen));
        } else {
          const merged = Buffer.concat([hit.tailAnchor, completeBuf]);
          tailAnchor = Buffer.from(merged.subarray(Math.max(0, merged.length - ANCHOR_BYTES)));
        }
        if (headAnchor.length < ANCHOR_BYTES) {
          const mergedHead = Buffer.concat([headAnchor, completeBuf]);
          headAnchor = Buffer.from(mergedHead.subarray(0, Math.min(ANCHOR_BYTES, mergedHead.length)));
        }
      }
      const remBuf = slice.subarray(lastNl + 1);
      const remSteps = remBuf.length ? parseJsonLines(remBuf.toString('utf-8')).map((r) => normalizeStep(r, this.appDataDir)) : [];
      const completeSteps = addedSteps.length ? hit.completeSteps.concat(addedSteps) : hit.completeSteps;
      const steps = remSteps.length ? completeSteps.concat(remSteps) : completeSteps;

      return {
        ino: fs.ino,
        size: fs.size,
        mtime: fs.mtimeMs,
        readOffset,
        headAnchor,
        tailAnchor,
        completeSteps,
        steps,
        epoch: hit.epoch,
      };
    } catch {
      return null;
    } finally {
      if (fd >= 0) try { closeSync(fd); } catch {}
    }
  }

  _readFull(file, epoch) {
    let fd = -1;
    try {
      fd = openSync(file, 'r');
      const fs = fstatSync(fd);
      const buf = readExact(fd, fs.size, 0);
      if (!buf) return null;
      const lastNl = buf.lastIndexOf(0x0a);
      const readOffset = lastNl >= 0 ? lastNl + 1 : 0;
      const completeBuf = lastNl >= 0 ? buf.subarray(0, lastNl + 1) : Buffer.alloc(0);
      const remBuf = buf.subarray(lastNl + 1);

      const completeSteps = completeBuf.length
        ? parseJsonLines(completeBuf.toString('utf-8')).map((r) => normalizeStep(r, this.appDataDir))
        : [];
      const remSteps = remBuf.length
        ? parseJsonLines(remBuf.toString('utf-8')).map((r) => normalizeStep(r, this.appDataDir))
        : [];
      const steps = remSteps.length ? completeSteps.concat(remSteps) : completeSteps;

      return {
        ino: fs.ino,
        size: fs.size,
        mtime: fs.mtimeMs,
        readOffset,
        headAnchor: Buffer.from(buf.subarray(0, Math.min(ANCHOR_BYTES, readOffset))),
        tailAnchor: Buffer.from(buf.subarray(Math.max(0, readOffset - ANCHOR_BYTES), readOffset)),
        completeSteps,
        steps,
        epoch,
      };
    } catch {
      return null;
    } finally {
      if (fd >= 0) try { closeSync(fd); } catch {}
    }
  }

  readFullStep(convId, stepIndex) {
    const idx = Number(stepIndex);
    if (!Number.isInteger(idx) || idx < 0) return null;
    const fullFile = transcriptPath(this.appDataDir, convId, true);
    const compactFile = transcriptPath(this.appDataDir, convId, false);
    const target = fullFile && existsSync(fullFile) ? fullFile : compactFile;
    if (!target || !existsSync(target)) return null;

    try {
      const lines = readFileSync(target, 'utf-8').split('\n');
      for (const line of lines) {
        if (!line.trim()) continue;
        // Fast string check before JSON.parse
        if (!line.includes(`"step_index":${idx}`)) continue;
        const parsed = JSON.parse(line);
        if (parsed.step_index === idx) {
          return {
            stepIndex: idx,
            type: parsed.type || '',
            status: parsed.status || '',
            createdAt: parsed.created_at || '',
            model: parsed.model || '',
            thinking: parsed.thinking || '',
            content: typeof parsed.content === 'string' ? parsed.content : '',
            toolCalls: parsed.tool_calls || [],
            exitCode: typeof parsed.exit_code === 'number' ? parsed.exit_code : null,
          };
        }
      }
    } catch {
      return null;
    }
    return null;
  }

  listArtifacts(convId) {
    const dir = conversationDir(this.appDataDir, convId);
    if (!dir || !existsSync(dir) || !isWithinBrain(this.appDataDir, dir)) return [];
    const results = [];
    let entries = [];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return [];
    }
    for (const ent of entries) {
      if (ent.name.startsWith('.') || ent.name.endsWith('.metadata.json') || ent.name.endsWith('.resolved')) continue;
      if (!ent.isFile()) continue;
      const fullPath = join(dir, ent.name);
      if (!isWithinBrain(this.appDataDir, fullPath, { fileOnly: true })) continue;
      const ext = extname(ent.name).toLowerCase();
      const isImage = ARTIFACT_IMAGE_EXTS.has(ext);
      const isText = ARTIFACT_TEXT_EXTS.has(ext);
      if (!isImage && !isText) continue;
      try {
        const st = statSync(fullPath);
        results.push({
          name: ent.name,
          kind: isImage ? 'image' : 'markdown',
          size: st.size,
          updatedAt: new Date(st.mtimeMs).toISOString(),
        });
      } catch {
        // skip
      }
    }
    results.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return results;
  }

  readArtifact(convId, fileName) {
    if (!fileName || fileName.includes('/') || fileName.includes('\\') || fileName.includes('..') || fileName.startsWith('.')) {
      return null;
    }
    const dir = conversationDir(this.appDataDir, convId);
    if (!dir) return null;
    const fullPath = join(dir, fileName);
    if (!isWithinBrain(this.appDataDir, fullPath, { fileOnly: true })) return null;
    try {
      const st = statSync(fullPath);
      if (st.size > 10 * 1024 * 1024) return null;
      const ext = extname(fileName).toLowerCase();
      const isImage = ARTIFACT_IMAGE_EXTS.has(ext);
      return {
        name: fileName,
        kind: isImage ? 'image' : 'markdown',
        mime: MIME_BY_EXT[ext] || 'application/octet-stream',
        data: isImage ? readFileSync(fullPath) : readFileSync(fullPath, 'utf-8'),
      };
    } catch {
      return null;
    }
  }

  readBrainMedia(targetPath) {
    const localPath = decodeLocalFileRef(targetPath);
    if (!localPath || !isWithinBrain(this.appDataDir, localPath, { fileOnly: true })) return null;
    const ext = extname(localPath).toLowerCase();
    if (!ARTIFACT_IMAGE_EXTS.has(ext)) return null;
    try {
      const st = statSync(localPath);
      if (st.size > MAX_MEDIA_BYTES) return null;
      return {
        mime: MIME_BY_EXT[ext] || 'application/octet-stream',
        data: readFileSync(localPath),
        isSvg: ext === '.svg',
      };
    } catch {
      return null;
    }
  }

  readImageFile(targetRef, { homeDir = homedir(), extraRoots = [] } = {}) {
    const localPath = decodeLocalFileRef(targetRef);
    if (!localPath || !isAbsolute(localPath)) return null;
    const ext = extname(localPath).toLowerCase();
    if (!ARTIFACT_IMAGE_EXTS.has(ext)) return null;

    const allowed =
      isWithinBrain(this.appDataDir, localPath, { fileOnly: true }) ||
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

  scanBrainConversations(limit = 50) {
    const brainDir = join(this.appDataDir, 'brain');
    if (!existsSync(brainDir)) return [];
    let entries = [];
    try {
      entries = readdirSync(brainDir, { withFileTypes: true });
    } catch {
      return [];
    }
    const found = [];
    for (const ent of entries) {
      if (!ent.isDirectory() || !isValidConversationId(ent.name)) continue;
      const tp = transcriptPath(this.appDataDir, ent.name, false);
      if (!tp || !existsSync(tp)) continue;
      try {
        const st = statSync(tp);
        found.push({ id: ent.name, mtime: st.mtimeMs });
      } catch {
        // skip
      }
    }
    found.sort((a, b) => b.mtime - a.mtime);

    return found.slice(0, limit).map((item) => {
      const { steps } = this.readSteps(item.id);
      const firstUser = steps.find((s) => s.kind === 'user');
      const lastStep = steps[steps.length - 1];
      const running = Boolean(
        lastStep &&
          (lastStep.status === 'RUNNING' ||
            lastStep.kind === 'user' ||
            (lastStep.kind === 'assistant' && lastStep.toolCalls && lastStep.toolCalls.length > 0))
      );
      const summary = firstUser ? firstUser.text.slice(0, 120) : 'Untitled conversation';
      return {
        id: item.id,
        title: '',
        summary,
        runState: running ? 'RUN_STATE_RUNNING' : 'RUN_STATE_IDLE',
        updateTime: new Date(item.mtime).toISOString(),
        createTime: steps[0]?.createdAt || new Date(item.mtime).toISOString(),
        projectId: '',
        pinned: false,
        starred: false,
        archived: false,
        tags: [],
        source: 'brain_disk',
      };
    });
  }
}
