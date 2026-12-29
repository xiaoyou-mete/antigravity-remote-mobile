/**
 * Conversation-aware RPC routing.
 *
 * Ported from L1M80/porta `packages/proxy/src/routing.ts` (MIT, see LICENSE.porta).
 *
 * Routes RPC calls to the Language Server that owns a conversation. The
 * affinity cache maps cascadeId → workspaceId, and is persisted so it survives
 * sidecar restarts.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { atomicWriteJson } from '../network.mjs';
import { getPrimaryWorkspaceUri } from './metadata.mjs';
import { RPCError } from './rpc.mjs';

/** Cascade id → owning workspace id, persisted to disk. */
class PersistentMap extends Map {
  constructor(filePath, { persist = true } = {}) {
    super();
    this.filePath = filePath;
    this.persistEnabled = persist;
    this.load();
  }

  set(key, value) {
    super.set(key, value);
    this.persist();
    return this;
  }

  delete(key) {
    const deleted = super.delete(key);
    if (deleted) this.persist();
    return deleted;
  }

  load() {
    if (!this.persistEnabled || !existsSync(this.filePath)) return;
    try {
      const parsed = JSON.parse(readFileSync(this.filePath, 'utf-8'));
      const entries = Array.isArray(parsed)
        ? parsed
        : Object.entries(parsed && typeof parsed === 'object' ? parsed : {});
      for (const entry of entries) {
        if (Array.isArray(entry) && typeof entry[0] === 'string' && typeof entry[1] === 'string') {
          super.set(entry[0], entry[1]);
        }
      }
    } catch {
      // Ignore unreadable affinity file
    }
  }

  persist() {
    if (!this.persistEnabled) return;
    try {
      atomicWriteJson(this.filePath, Object.fromEntries(this), 0o600);
    } catch {
      // Keep in-memory state if disk is temporarily read-only
    }
  }
}

/** Convert a workspace URI to the LS workspaceId format. */
export function uriToWorkspaceId(uri) {
  return uri.replace(/^file:\/\/\//, 'file_').replace(/\//g, '_');
}

/**
 * Normalize a workspace ID for comparison. A CLI `--workspace_id` and a
 * URI-derived ID differ in encoding and case for the same folder:
 *   file_e_3A_Work_novels  vs  file_E:_Work_novels
 * Both normalize to `file_e_3a_work_novels`.
 */
export function normalizeWorkspaceId(id) {
  return id.replace(/:/g, '_3a').toLowerCase();
}

/** A window serves its own project. A hub, or an LS without one, serves all. */
export function servesAllProjects(instance) {
  return Boolean(instance.isHub) || !instance.workspaceId;
}

const RUNNING_STATUS = 'CASCADE_RUN_STATUS_RUNNING';

export class ConversationRouter {
  constructor({ discovery, rpc, affinityFile, persistAffinity = true, homeDir }) {
    this.discovery = discovery;
    this.rpc = rpc;
    this.homeDir = homeDir;
    this.conversationAffinity = new PersistentMap(affinityFile, { persist: persistAffinity }); // cascadeId → workspaceId
    this.conversationInstanceAffinity = new Map(); // cascadeId → LS instance
  }

  /**
   * Discover which LS instance owns a conversation by asking every instance
   * for its trajectory summaries.
   *
   * Resolution priority:
   *   1. Workspace ownership: pick the LS whose workspaceId matches the
   *      conversation's workspace metadata (stepCount as tiebreaker).
   *   2. (readOnly only) Status heuristic: pick the LS that is RUNNING.
   *
   * Returns the owning instance or null when ownership cannot be determined.
   * Writes require definitive ownership, so they never use the heuristic.
   */
  async discoverOwnerInstance(cascadeId, instances, readOnly = false) {
    const candidates = [];

    await Promise.allSettled(
      instances.map(async (inst) => {
        try {
          const data = await this.rpc.call('GetAllCascadeTrajectories', {}, inst);
          const summary = data.trajectorySummaries?.[cascadeId];
          if (!summary) return;
          candidates.push({
            inst,
            stepCount: summary.stepCount ?? 0,
            status: summary.status ?? '',
            wsUri: getPrimaryWorkspaceUri(summary),
          });
        } catch {
          // Skip unreachable instances
        }
      })
    );

    if (candidates.length === 0) return null;

    const wsUri = candidates.find((c) => c.wsUri)?.wsUri;
    if (wsUri) this.conversationAffinity.set(cascadeId, uriToWorkspaceId(wsUri));

    // Exactly one LS knows this trajectory: it is the owner.
    if (candidates.length === 1) {
      this.conversationInstanceAffinity.set(cascadeId, candidates[0].inst);
      return candidates[0].inst;
    }

    const byRunningThenSteps = (a, b) => {
      const aRunning = a.status === RUNNING_STATUS ? 1 : 0;
      const bRunning = b.status === RUNNING_STATUS ? 1 : 0;
      if (aRunning !== bRunning) return bRunning - aRunning;
      return b.stepCount - a.stepCount;
    };

    if (wsUri) {
      // Only route to the LS that owns this workspace — never misroute.
      const normalWsId = normalizeWorkspaceId(uriToWorkspaceId(wsUri));
      const wsOwners = candidates.filter(
        (c) => c.inst.workspaceId && normalizeWorkspaceId(c.inst.workspaceId) === normalWsId
      );
      if (wsOwners.length > 0) {
        wsOwners.sort((a, b) => b.stepCount - a.stepCount);
        this.conversationInstanceAffinity.set(cascadeId, wsOwners[0].inst);
        return wsOwners[0].inst;
      }

      // A standalone hub serves all projects. A single unscoped LS reporting this
      // workspace-backed conversation is a concrete owner; several are only usable
      // for reads.
      const unscopedOwners = candidates.filter((c) => servesAllProjects(c.inst));
      if (unscopedOwners.length === 1) {
        this.conversationInstanceAffinity.set(cascadeId, unscopedOwners[0].inst);
        return unscopedOwners[0].inst;
      }
      if (readOnly && unscopedOwners.length > 1) {
        unscopedOwners.sort(byRunningThenSteps);
        this.conversationInstanceAffinity.set(cascadeId, unscopedOwners[0].inst);
        return unscopedOwners[0].inst;
      }
      return null;
    }

    // No workspace metadata: writes need definitive ownership.
    if (!readOnly) return null;

    candidates.sort(byRunningThenSteps);
    this.conversationInstanceAffinity.set(cascadeId, candidates[0].inst);
    return candidates[0].inst;
  }

  /**
   * Call an RPC on the LS that owns `cascadeId`, also returning the instance used.
   *
   *   1. Pinned instance (caller override) → use directly.
   *   2. Cached instance / workspace affinity → use that LS.
   *   3. Otherwise discover the owner. `readOnly` additionally allows trying
   *      every instance, which covers conversations that no LS has in memory.
   */
  async resolveAndCall(method, cascadeId, body = {}, pinnedInstance, readOnly = false) {
    if (pinnedInstance) {
      return { data: await this.rpc.call(method, body, pinnedInstance), instance: pinnedInstance };
    }

    const instances = await this.discovery.getInstances(false);
    if (instances.length === 0) {
      throw new RPCError('No LS instances available', 'unavailable');
    }

    const isStaleError = (err) =>
      err instanceof RPCError && (err.code === 'unavailable' || err.code === 'not_found');

    const cachedInstance = this.conversationInstanceAffinity.get(cascadeId);
    if (cachedInstance) {
      const current = instances.find(
        (i) => i.pid === cachedInstance.pid && i.httpsPort === cachedInstance.httpsPort
      );
      if (!current) {
        this.conversationInstanceAffinity.delete(cascadeId);
      } else {
        try {
          return { data: await this.rpc.call(method, body, current), instance: current };
        } catch (err) {
          if (!isStaleError(err)) throw err;
          this.conversationInstanceAffinity.delete(cascadeId);
          this.discovery.invalidateCache();
          return this.resolveAndCall(method, cascadeId, body, undefined, readOnly);
        }
      }
    }

    const wsId = this.conversationAffinity.get(cascadeId);
    if (wsId) {
      const preferred = instances.find(
        (i) => i.workspaceId && normalizeWorkspaceId(i.workspaceId) === normalizeWorkspaceId(wsId)
      );
      if (preferred) {
        try {
          return { data: await this.rpc.call(method, body, preferred), instance: preferred };
        } catch (err) {
          if (!isStaleError(err)) throw err;
          this.conversationAffinity.delete(cascadeId);
          this.discovery.invalidateCache();
          return this.resolveAndCall(method, cascadeId, body, undefined, readOnly);
        }
      }
    }

    const owner = await this.discoverOwnerInstance(cascadeId, instances, readOnly);
    if (owner) {
      return { data: await this.rpc.call(method, body, owner), instance: owner };
    }

    // Read-only fallback: the conversation lives only in an on-disk .pb file.
    // Ask every LS; one of them will load it from disk.
    if (readOnly) {
      const results = [];
      const errors = [];
      await Promise.allSettled(
        instances.map(async (inst) => {
          try {
            const data = await this.rpc.call(method, body, inst);
            results.push({
              data,
              instance: inst,
              isRunning: data?.status === RUNNING_STATUS,
              stepCount: data?.numTotalSteps ?? (Array.isArray(data?.steps) ? data.steps.length : 0),
            });
          } catch (err) {
            errors.push(err);
          }
        })
      );
      if (results.length > 0) {
        results.sort((a, b) => {
          if (a.isRunning !== b.isRunning) return a.isRunning ? -1 : 1;
          return b.stepCount - a.stepCount;
        });
        return { data: results[0].data, instance: results[0].instance };
      }
      if (errors.length > 0) throw errors[0];
    }

    throw new RPCError(`Conversation ${cascadeId.slice(0, 8)}… not found on any Language Server`, 'not_found');
  }

  async rpcForConversation(method, cascadeId, body, pinnedInstance, readOnly = false) {
    const result = await this.resolveAndCall(method, cascadeId, body, pinnedInstance, readOnly);
    return result.data;
  }

  /** Try an RPC against all LS instances, returning the first successful result. */
  async rpcAny(method, body = {}) {
    const instances = await this.discovery.getInstances(false);
    let lastError;
    for (const inst of instances) {
      try {
        return await this.rpc.call(method, body, inst);
      } catch (err) {
        lastError = err;
      }
    }
    throw lastError ?? new RPCError('No LS instances available', 'unavailable');
  }

  /** Fetch the step count of a conversation. Returns 0 when it cannot be read. */
  async getStepCount(cascadeId, pinnedInstance, readOnly = false) {
    try {
      const { data, instance } = await this.resolveAndCall(
        'GetCascadeTrajectory',
        cascadeId,
        { cascadeId },
        pinnedInstance,
        readOnly
      );
      return { count: data.numTotalSteps ?? 0, instance };
    } catch {
      return { count: 0, instance: undefined };
    }
  }
}

/** Binary-search for the smallest offset in [lo, hi) where step fetching succeeds. */
export async function findNextValidOffset(router, cascadeId, lo, hi, instance) {
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    try {
      await router.rpcForConversation(
        'GetCascadeTrajectorySteps',
        cascadeId,
        { cascadeId, stepOffset: mid },
        instance,
        true
      );
      hi = mid;
    } catch {
      lo = mid + 1;
    }
  }
  return lo;
}

export function defaultAffinityFile(dataDir) {
  return join(dataDir, 'ls_affinity.json');
}
