/**
 * Antigravity Language Server discovery.
 *
 * Ported from L1M80/porta `packages/proxy/src/discovery.ts` and
 * `packages/proxy/src/platform/*` (MIT, see LICENSE.porta).
 *
 * Finds running Language Server instances by:
 *   0. The host-provided seed (`ANTIGRAVITY_LS_ADDRESS` + CSRF token), when present
 *   1. Reading daemon discovery files (`~/.gemini/<app>/daemon/ls_*.json` and `hub_*.json`)
 *   2. Scanning OS processes for `language_server` / `agy` executables
 *   3. Merging the results, dropping instances that no longer answer
 *
 * Each window LS is workspace-scoped, so there may be several of them.
 */
import { execFile } from 'node:child_process';
import { readdir, readFile } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { SERVICE_PREFIX, getTransportOrder, rememberSuccessfulTransport } from './rpc.mjs';

const KNOWN_APP_DATA_DIRS = ['antigravity', 'antigravity-ide', 'antigravity-cli'];
const LANGUAGE_SERVER_EXECUTABLE = /(?:^|[\\/])(language_server(?:_[^/\\\s"']+)?|agy)(?:\.exe)?$/i;
const PROBE_TIMEOUT_MS = 3000;

function runCommand(command, args, timeout = 5000) {
  return new Promise((resolve, reject) => {
    execFile(command, args, { encoding: 'utf-8', timeout, windowsHide: true, maxBuffer: 1024 * 1024 }, (err, stdout) => {
      if (err) reject(err);
      else resolve(stdout);
    });
  });
}

function hasAliveSignal(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

// ---- Process command-line parsing (platform independent) ----

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function parseArgValue(args, flag) {
  const match = args.match(new RegExp(`${escapeRegExp(flag)}(?:=|\\s+)(?:"([^"]+)"|'([^']+)'|(\\S+))`));
  return match?.[1] ?? match?.[2] ?? match?.[3];
}

function parsePort(args, flag) {
  const value = parseArgValue(args, flag);
  if (!value) return 0;
  const port = parseInt(value, 10);
  return Number.isNaN(port) ? 0 : port;
}

function parseExecutable(args) {
  const match = args.match(/^(?:["']?([^"']+)["']?)/);
  const raw = match?.[1] ?? args;
  const lsMatch = raw.match(/^(.*?language_server[^\s]*)/i);
  return (lsMatch?.[1] ?? raw).trim();
}

export function parseCommandCandidate(pid, args) {
  const executable = parseExecutable(args);
  if (!executable || Number.isNaN(pid) || !/(?:^|[\\/])language_server(?:_[^/\\\s"']+)?(?:\.exe)?$/i.test(executable)) {
    return undefined;
  }

  let csrfToken = parseArgValue(args, '--csrf_token');
  if (!csrfToken) {
    const basename = executable.replace(/^.*[\\/]/, '').toLowerCase();
    if (basename === 'agy' || basename === 'agy.exe') csrfToken = 'agy_no_csrf';
    else return undefined;
  }
  const appDataDir = parseArgValue(args, '--app_data_dir');

  return {
    pid,
    csrfToken,
    workspaceId: parseArgValue(args, '--workspace_id'),
    ...(appDataDir ? { appDataDir } : {}),
    httpsPort: parsePort(args, '--server_port'),
    httpPort: parsePort(args, '--extension_server_port'),
    lspPort: parsePort(args, '--lsp_port'),
  };
}

export function parsePsCandidates(output) {
  const results = [];
  for (const rawLine of output.split('\n')) {
    const line = rawLine.trim();
    const match = line.match(/^(\d+)\s+(.*)$/);
    if (!match) continue;
    const candidate = parseCommandCandidate(parseInt(match[1], 10), match[2]);
    if (candidate) results.push(candidate);
  }
  return results;
}

export function parseWin32ProcessCandidates(output) {
  let parsed;
  try {
    parsed = JSON.parse(output.trim());
  } catch {
    return [];
  }
  const records = Array.isArray(parsed) ? parsed : parsed ? [parsed] : [];
  const results = [];
  for (const record of records) {
    const pid = typeof record.ProcessId === 'number' ? record.ProcessId : parseInt(String(record.ProcessId ?? ''), 10);
    const commandLine = typeof record.CommandLine === 'string' ? record.CommandLine.trim() : '';
    if (!commandLine) continue;
    const candidate = parseCommandCandidate(pid, commandLine);
    if (candidate) results.push(candidate);
  }
  return results;
}

export function parseLsofPorts(output) {
  const ports = new Set();
  for (const rawLine of output.split('\n')) {
    const match = rawLine.trim().match(/:(\d+)\s+\(LISTEN\)/);
    if (match) ports.add(parseInt(match[1], 10));
  }
  return [...ports];
}

export function parseSsPorts(output, pid) {
  const ports = new Set();
  for (const rawLine of output.split('\n')) {
    const line = rawLine.trim();
    if (!line.includes(`pid=${pid},`) || (!line.includes('language_server') && !line.includes('agy'))) continue;
    const match = line.match(/:(\d+)\s/);
    if (match) ports.add(parseInt(match[1], 10));
  }
  return [...ports];
}

export function parseNetstatPorts(output, pid) {
  const ports = new Set();
  for (const rawLine of output.split('\n')) {
    const columns = rawLine.trim().split(/\s+/);
    if (columns.length < 5) continue;
    if (parseInt(columns[columns.length - 1], 10) !== pid) continue;
    const remoteAddress = columns[2];
    if (!remoteAddress.endsWith(':0') && !remoteAddress.endsWith(':*')) continue;
    const match = columns[1].match(/:(\d+)$/);
    if (match) ports.add(parseInt(match[1], 10));
  }
  return [...ports];
}

// ---- Platform adapters ----
//
// `isPidAlive` only filters out instances whose process is gone, to save a network
// probe. When the OS refuses to answer (e.g. `ps` is unavailable inside a sandbox)
// it returns true and the reachability probe decides instead.

const POWERSHELL = 'powershell.exe';

export const platformAdapters = {
  darwin: {
    id: 'darwin',
    async isPidAlive(pid) {
      if (!hasAliveSignal(pid)) return false;
      try {
        const comm = await runCommand('ps', ['-p', String(pid), '-o', 'comm=']);
        return comm.includes('language_server') || LANGUAGE_SERVER_EXECUTABLE.test(comm);
      } catch {
        return true;
      }
    },
    async discoverFromProcess() {
      try {
        return parsePsCandidates(await runCommand('ps', ['-axo', 'pid=,args=']));
      } catch {
        return [];
      }
    },
    async discoverPortsForPid(pid) {
      try {
        return parseLsofPorts(
          await runCommand('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-a', '-p', String(pid)])
        );
      } catch {
        return [];
      }
    },
  },
  linux: {
    id: 'linux',
    async isPidAlive(pid) {
      if (!hasAliveSignal(pid)) return false;
      try {
        const comm = await readFile(join('/proc', String(pid), 'comm'), 'utf-8');
        return comm.includes('language_server') || comm.includes('agy');
      } catch {
        return true;
      }
    },
    async discoverFromProcess() {
      try {
        return parsePsCandidates(await runCommand('ps', ['-axo', 'pid=,args=']));
      } catch {
        return [];
      }
    },
    async discoverPortsForPid(pid) {
      try {
        return parseSsPorts(await runCommand('ss', ['-tlnp']), pid);
      } catch {
        return [];
      }
    },
  },
  win32: {
    id: 'win32',
    async isPidAlive(pid) {
      try {
        const output = await runCommand(POWERSHELL, [
          '-NoProfile',
          '-Command',
          `Get-CimInstance Win32_Process -Filter "ProcessId = ${pid}" | Select-Object Name | ConvertTo-Json -Compress`,
        ]);
        const parsed = JSON.parse(output.trim());
        const record = Array.isArray(parsed) ? parsed[0] : parsed;
        return typeof record?.Name === 'string' ? LANGUAGE_SERVER_EXECUTABLE.test(record.Name) : true;
      } catch {
        return true;
      }
    },
    async discoverFromProcess() {
      try {
        const output = await runCommand(POWERSHELL, [
          '-NoProfile',
          '-Command',
          "Get-CimInstance Win32_Process | Where-Object { $_.Name -like 'language_server*' } | Select-Object ProcessId,Name,CommandLine | ConvertTo-Json -Compress",
        ]);
        return parseWin32ProcessCandidates(output);
      } catch {
        return [];
      }
    },
    async discoverPortsForPid(pid) {
      try {
        return parseNetstatPorts(await runCommand('netstat', ['-ano']), pid);
      } catch {
        return [];
      }
    },
  },
};

// ---- Discovery ----

function defaultDaemonDirs(homeDir) {
  return KNOWN_APP_DATA_DIRS.map((appDataDir) => ({
    dir: join(homeDir, '.gemini', appDataDir, 'daemon'),
    appDataDir,
  }));
}

/** Build the host-provided seed instance from `ANTIGRAVITY_LS_ADDRESS`. */
export function seedInstanceFromEnv(lsAddress, csrfToken, env = process.env) {
  const address = String(lsAddress ?? env.ANTIGRAVITY_LS_ADDRESS ?? '').trim();
  const token = String(csrfToken ?? env.ANTIGRAVITY_CSRF_TOKEN ?? '').trim();
  const port = Number(address.replace(/^.*:/, ''));
  if (!address || !token || !Number.isInteger(port) || port <= 0) return null;
  return {
    pid: 0,
    httpsPort: port,
    httpPort: port,
    lspPort: 0,
    csrfToken: token,
    source: 'env',
    preferHttp: true,
  };
}

async function discoverFromDaemon(daemonDirs) {
  const instances = [];
  for (const { dir: daemonDir, appDataDir } of daemonDirs) {
    let files;
    try {
      files = await readdir(daemonDir);
    } catch {
      continue;
    }
    // Window LS instances write `ls_*.json`; the Antigravity 2.x hub writes `hub_<port>.json`
    // with the same pid / ports / csrfToken shape.
    for (const file of files.filter((f) => (f.startsWith('ls_') || f.startsWith('hub_')) && f.endsWith('.json'))) {
      try {
        const data = JSON.parse(await readFile(join(daemonDir, file), 'utf-8'));
        // Since Antigravity 2.43 a hub has no HTTPS port.
        const rpcPort = data.httpsPort || data.httpPort;
        if (!data.pid || !rpcPort || !data.csrfToken) continue;
        instances.push({
          pid: data.pid,
          httpsPort: rpcPort,
          httpPort: data.httpPort ?? 0,
          lspPort: data.lspPort ?? 0,
          csrfToken: data.csrfToken,
          isHub: file.startsWith('hub_'),
          // A hub without an HTTPS port only speaks plain HTTP.
          preferHttp: !data.httpsPort,
          appDataDir,
          source: 'daemon',
        });
      } catch {
        // Skip malformed files
      }
    }
  }
  return instances;
}

async function discoverFromProcess(adapter) {
  let candidates;
  try {
    candidates = await adapter.discoverFromProcess();
  } catch {
    return [];
  }

  const instances = [];
  await Promise.allSettled(
    candidates.map(async (candidate) => {
      if (!(await adapter.isPidAlive(candidate.pid))) return;
      if (candidate.httpsPort) {
        instances.push({ ...candidate, source: 'process' });
        return;
      }
      // Only the LSP / extension ports are known: find the Connect RPC port by probing.
      const allPorts = await adapter.discoverPortsForPid(candidate.pid);
      const known = new Set([candidate.httpPort, candidate.lspPort].filter(Boolean));
      const rpcPort = await probeConnectRpcPort(allPorts.filter((p) => !known.has(p)), candidate.csrfToken);
      if (rpcPort) instances.push({ ...candidate, httpsPort: rpcPort, source: 'process' });
    })
  );
  return instances;
}

function probeOnce(port, csrfToken, protocol) {
  return new Promise((resolve) => {
    const payload = '{}';
    const requestFn = protocol === 'https' ? httpsRequest : httpRequest;
    const opts = {
      hostname: '127.0.0.1',
      port,
      path: `/${SERVICE_PREFIX}/GetWorkspaceInfos`,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-codeium-csrf-token': csrfToken,
        'x-antigravity-csrf-token': csrfToken,
        'Content-Length': Buffer.byteLength(payload),
      },
      ...(protocol === 'https' ? { rejectUnauthorized: false } : {}),
    };
    // The Language Server uses a self-signed certificate on loopback only.
    const req = requestFn(opts, (res) => {
      res.on('data', () => {});
      res.on('end', () => resolve(res.statusCode === 200));
    });
    req.on('error', () => resolve(false));
    req.setTimeout(1500, () => {
      req.destroy();
      resolve(false);
    });
    req.end(payload);
  });
}

/** Probe candidate ports to find the one serving Connect RPC. */
export async function probeConnectRpcPort(candidates, csrfToken) {
  if (candidates.length === 0) return 0;
  if (candidates.length === 1) return candidates[0];

  const target = { httpsPort: 0, csrfToken };
  const results = await Promise.all(
    candidates.map(async (port) => {
      target.httpsPort = port;
      for (const protocol of getTransportOrder(target)) {
        if (await probeOnce(port, csrfToken, protocol)) {
          rememberSuccessfulTransport(target, protocol);
          return true;
        }
      }
      return false;
    })
  );
  return candidates[results.indexOf(true)] ?? candidates[0];
}

function uriToWorkspaceId(uri) {
  return uri.replace(/^file:\/\/\//, 'file_').replace(/\//g, '_');
}

/** Ask an instance for its workspace, which doubles as a reachability check. */
function queryWorkspaceInfo(inst) {
  return new Promise((resolve) => {
    const payload = '{}';
    const attempt = (protocol) =>
      new Promise((done) => {
        const requestFn = protocol === 'https' ? httpsRequest : httpRequest;
        const opts = {
          hostname: '127.0.0.1',
          port: inst.httpsPort,
          path: `/${SERVICE_PREFIX}/GetWorkspaceInfos`,
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-codeium-csrf-token': inst.csrfToken,
            'x-antigravity-csrf-token': inst.csrfToken,
            'Content-Length': Buffer.byteLength(payload),
          },
          ...(protocol === 'https' ? { rejectUnauthorized: false } : {}),
        };
        // The Language Server uses a self-signed certificate on loopback only.
        const req = requestFn(opts, (res) => {
          const chunks = [];
          res.on('data', (chunk) => chunks.push(chunk));
          res.on('end', () => {
            if (res.statusCode !== 200) return done(null);
            try {
              const data = JSON.parse(Buffer.concat(chunks).toString('utf-8'));
              const wsUri = data.workspaceInfos?.[0]?.workspaceUri;
              done({ workspaceId: wsUri ? uriToWorkspaceId(wsUri) : undefined });
            } catch {
              done(null);
            }
          });
        });
        req.on('error', () => done(null));
        req.setTimeout(PROBE_TIMEOUT_MS, () => {
          req.destroy();
          done(null);
        });
        req.end(payload);
      });

    (async () => {
      for (const protocol of getTransportOrder(inst)) {
        const result = await attempt(protocol);
        if (result !== null) {
          rememberSuccessfulTransport(inst, protocol);
          return resolve(result);
        }
      }
      resolve(null);
    })();
  });
}

async function enrichReachableInstances(instances) {
  const results = await Promise.all(
    instances.map(async (inst) => {
      const info = await queryWorkspaceInfo(inst);
      if (!info) return null;
      if (info.workspaceId && !inst.workspaceId) inst.workspaceId = info.workspaceId;
      return inst;
    })
  );
  return results.filter((inst) => inst !== null);
}

function mergeInstances(groups, seed) {
  const byKey = new Map();
  if (seed) byKey.set('env', seed);
  for (const instance of groups.flat()) {
    if (!instance.pid || Number.isNaN(instance.pid)) continue;
    const existing = byKey.get(instance.pid);
    if (existing) {
      existing.httpsPort = existing.httpsPort || instance.httpsPort;
      existing.httpPort = existing.httpPort || instance.httpPort;
      existing.lspPort = existing.lspPort || instance.lspPort;
      existing.csrfToken = existing.csrfToken || instance.csrfToken;
      existing.appDataDir = existing.appDataDir || instance.appDataDir;
      existing.isHub = existing.isHub || instance.isHub;
      if (!existing.workspaceId && instance.workspaceId) existing.workspaceId = instance.workspaceId;
    } else {
      byKey.set(instance.pid, instance);
    }
  }
  // The seed describes an LS that daemon/process discovery also found: prefer the richer record.
  if (seed && [...byKey.values()].some((i) => i !== seed && i.httpsPort === seed.httpsPort)) {
    byKey.delete('env');
  }
  return [...byKey.values()];
}

/** Cached discovery with auto-refresh on error. */
export class LSDiscovery {
  constructor({ seed = null, daemonDirs = defaultDaemonDirs(homedir()), processScan = true, ttlMs = 10_000, platform = process.platform } = {}) {
    this.seed = seed;
    this.daemonDirs = daemonDirs;
    this.processScan = processScan;
    this.adapter = platformAdapters[platform] ?? null;
    this.ttlMs = ttlMs;
    this.instances = [];
    this.lastDiscovery = 0;
    this.pendingDiscovery = null;
    this.generation = 0;
  }

  async discover() {
    const daemonPromise = discoverFromDaemon(this.daemonDirs);
    const processPromise =
      this.processScan && this.adapter && this.adapter.discoverFromProcess
        ? discoverFromProcess(this.adapter)
        : Promise.resolve([]);
    const [daemonInstances, processInstances] = await Promise.all([daemonPromise, processPromise]);
    const alive = [];
    // PID liveness can be checked synchronously-ish before paying for the network probe.
    for (const inst of mergeInstances([daemonInstances, processInstances], this.seed)) {
      if (inst.pid && !(await this.adapter?.isPidAlive?.(inst.pid))) continue;
      alive.push(inst);
    }
    return enrichReachableInstances(alive);
  }

  invalidateCache() {
    this.lastDiscovery = 0;
  }

  async getInstances(forceRefresh = false) {
    const now = Date.now();
    if (!forceRefresh && this.instances.length > 0 && now - this.lastDiscovery <= this.ttlMs) {
      return this.instances;
    }
    if (!forceRefresh && this.pendingDiscovery) return this.pendingDiscovery;

    const generation = ++this.generation;
    const pending = this.discover()
      .then((discovered) => {
        if (generation === this.generation) {
          this.instances = discovered;
          this.lastDiscovery = Date.now();
        }
        return discovered;
      })
      .finally(() => {
        if (this.pendingDiscovery === pending) this.pendingDiscovery = null;
      });
    this.pendingDiscovery = pending;
    return pending;
  }

  /** Get the first available instance (or the one owning a specific workspace). */
  async getInstance(workspaceId) {
    const instances = await this.getInstances(false);
    if (workspaceId) return instances.find((inst) => inst.workspaceId === workspaceId) ?? null;
    return instances[0] ?? null;
  }

  /** Force re-discovery (e.g. on connection error). */
  invalidate() {
    this.generation++;
    this.lastDiscovery = 0;
    this.pendingDiscovery = null;
  }
}
