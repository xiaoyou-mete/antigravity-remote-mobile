/**
 * WebSocket delta polling loop against the Antigravity Language Server.
 *
 * Two states:
 *   IDLE   — no active run. A 1s heartbeat notices runs started elsewhere.
 *   ACTIVE — the agent is running. 200ms serial polling with 20-step overlap
 *            for near-streaming token & step status updates.
 */
import { isRecoverableStepError, oversizedStepOffset, placeholderStep } from './rpc.mjs';
import { findNextValidOffset } from './routing.mjs';
import {
  RUNNING_STATUS,
  extractSubagentParentIds,
  isActiveRunStatus,
  summarizeActiveSubagent,
} from './conversations.mjs';

const ACTIVE_INTERVAL = 200;
const HEARTBEAT_INTERVAL = 1000;
const ACTIVE_OVERLAP = 20;
const EMPTY_THRESHOLD = 3;
const MIN_ACTIVE_MS = 5000;

const TERMINAL_STATUSES = new Set([
  'CASCADE_RUN_STATUS_IDLE',
  'CASCADE_RUN_STATUS_ERROR',
  'CASCADE_RUN_STATUS_UNLOADED',
]);

export function createStreamAttacher({ router, signals, messageTracker, logger }) {
  return function attachStream(client, cascadeId) {
    const shortId = cascadeId.slice(0, 8);
    const isOpen = () => !client.closed;

    let lastStepCount = 0;
    let minFetchOffset = 0;
    let destroyed = false;
    let pollState = 'idle';
    let pendingTimer = null;
    let emptyCount = 0;
    let minActiveUntil = 0;
    let seenActive = false;
    let lastActiveSubagents = [];
    let lastSubagentsSig = '';

    const send = (msg) => {
      if (isOpen()) client.sendJson(msg);
    };

    const subagentsSig = (list) =>
      (Array.isArray(list) ? list : [])
        .map((s) => `${s.id}:${s.status}:${s.role || ''}:${s.isBrowser ? 1 : 0}`)
        .join('|');

    const cancelTimer = () => {
      if (pendingTimer !== null) clearTimeout(pendingTimer);
      pendingTimer = null;
    };

    const pushStatus = (running, activeSubagents = []) => {
      const list = Array.isArray(activeSubagents) ? activeSubagents : [];
      lastActiveSubagents = list;
      lastSubagentsSig = subagentsSig(list);
      send({
        type: 'status',
        running: Boolean(running),
        ...(list.length > 0 ? { activeSubagents: list } : { activeSubagents: [] }),
      });
    };

    const enterActive = (guard = true, activeSubagents = []) => {
      if (destroyed) return;
      if (guard) {
        minActiveUntil = Date.now() + MIN_ACTIVE_MS;
        seenActive = false;
      } else if (pollState !== 'active') {
        minActiveUntil = 0;
        seenActive = true;
      }
      const nextSig = subagentsSig(activeSubagents);
      if (pollState === 'active') {
        if (nextSig !== lastSubagentsSig) pushStatus(true, activeSubagents);
        return;
      }
      pollState = 'active';
      emptyCount = 0;
      pushStatus(true, activeSubagents);
      cancelTimer();
      scheduleNext(0);
    };

    const enterIdle = () => {
      if (destroyed) return;
      const wasActive = pollState === 'active';
      pollState = 'idle';
      emptyCount = 0;
      minActiveUntil = 0;
      seenActive = false;
      lastActiveSubagents = [];
      lastSubagentsSig = '';
      cancelTimer();
      if (wasActive) pushStatus(false, []);
      scheduleHeartbeat();
    };

    const pushRecoverable = (nextValidOffset, reason) => {
      const offset = Math.max(lastStepCount, minFetchOffset);
      const count = Math.max(0, nextValidOffset - offset);
      minFetchOffset = Math.max(minFetchOffset, nextValidOffset);
      const grew = nextValidOffset > lastStepCount;
      lastStepCount = Math.max(lastStepCount, nextValidOffset);
      if (count > 0) {
        send({
          type: 'steps',
          offset,
          steps: Array.from({ length: count }, () => placeholderStep(reason)),
        });
      }
      return grew;
    };

    const fetchAndPush = async (withOverlap = false) => {
      if (destroyed) return false;
      try {
        const fetchOffset =
          withOverlap && lastStepCount > 0
            ? Math.max(minFetchOffset, lastStepCount - ACTIVE_OVERLAP)
            : Math.max(lastStepCount, minFetchOffset);

        const data = await router.rpcForConversation(
          'GetCascadeTrajectorySteps',
          cascadeId,
          { cascadeId, stepOffset: fetchOffset },
          undefined,
          true
        );
        const newSteps = data.steps ?? [];
        if (newSteps.length === 0) return false;

        send({
          type: 'steps',
          offset: fetchOffset,
          steps: messageTracker.annotateSteps(cascadeId, fetchOffset, newSteps),
        });
        const newEnd = fetchOffset + newSteps.length;
        const grew = newEnd > lastStepCount;
        lastStepCount = newEnd;
        return grew;
      } catch (err) {
        const badOffset = oversizedStepOffset(err);
        if (badOffset >= 0) {
          return pushRecoverable(badOffset + 1, 'Language Server: step exceeds 4MB protobuf limit');
        }
        if (isRecoverableStepError(err)) {
          try {
            const { count: total } = await router.getStepCount(cascadeId, undefined, true);
            const nextValid = await findNextValidOffset(
              router,
              cascadeId,
              Math.max(lastStepCount, minFetchOffset),
              total
            );
            return pushRecoverable(nextValid, 'Language Server: invalid UTF-8 in step data');
          } catch {
            return pushRecoverable(lastStepCount + 1, 'Language Server: invalid UTF-8 in step data');
          }
        }
        return false;
      }
    };

    const trajectory = () =>
      router.rpcForConversation('GetCascadeTrajectory', cascadeId, { cascadeId }, undefined, true);

    const findActiveSubagents = async () => {
      try {
        const data = await router.rpcForConversation('GetAllCascadeTrajectories', cascadeId, {}, undefined, true);
        const summaries = data?.trajectorySummaries;
        if (!summaries || typeof summaries !== 'object') return [];
        const active = [];
        for (const [id, summary] of Object.entries(summaries)) {
          if (!summary || typeof summary !== 'object') continue;
          if (!isActiveRunStatus(summary.status)) continue;
          const parentIds = extractSubagentParentIds(id, summary);
          if (parentIds.includes(cascadeId)) {
            active.push(summarizeActiveSubagent(id, summary));
          }
        }
        return active;
      } catch {
        return [];
      }
    };

    const checkTrajectoryStatus = async () => {
      try {
        const status = (await trajectory())?.status ?? '';
        if (status === RUNNING_STATUS || status === 'CASCADE_RUN_STATUS_IDLE') {
          const activeSubagents = await findActiveSubagents();
          if (status === RUNNING_STATUS || activeSubagents.length > 0) {
            return { status: RUNNING_STATUS, done: false, activeSubagents };
          }
        }
        return { status, done: TERMINAL_STATUSES.has(status), activeSubagents: [] };
      } catch {
        return { status: '', done: false, activeSubagents: [] };
      }
    };

    const scheduleNext = (delay) => {
      if (destroyed) return;
      pendingTimer = setTimeout(async () => {
        pendingTimer = null;
        if (destroyed || pollState !== 'active') return;

        const grew = await fetchAndPush(true);
        if (grew) {
          seenActive = true;
          emptyCount = 0;
          if (lastActiveSubagents.length > 0) {
            pushStatus(true, []);
          }
        } else {
          emptyCount += 1;
        }

        if (emptyCount >= EMPTY_THRESHOLD || (lastActiveSubagents.length > 0 && !grew)) {
          const check = await checkTrajectoryStatus();
          if (check.status === RUNNING_STATUS) {
            seenActive = true;
            emptyCount = 0;
            if (subagentsSig(check.activeSubagents) !== lastSubagentsSig) {
              pushStatus(true, check.activeSubagents);
            }
          } else if (check.done && (seenActive || Date.now() >= minActiveUntil)) {
            await fetchAndPush(true);
            enterIdle();
            return;
          } else {
            emptyCount = 0;
          }
        }

        if (!destroyed && pollState === 'active') {
          const nextDelay = lastActiveSubagents.length > 0 && !grew ? HEARTBEAT_INTERVAL : ACTIVE_INTERVAL;
          scheduleNext(nextDelay);
        }
      }, delay);
      pendingTimer.unref?.();
    };

    const scheduleHeartbeat = () => {
      if (destroyed || pollState !== 'idle' || pendingTimer !== null) return;
      pendingTimer = setTimeout(async () => {
        pendingTimer = null;
        if (destroyed || pollState !== 'idle') return;

        try {
          const data = await trajectory();
          const activeSubagents =
            data?.status === 'CASCADE_RUN_STATUS_IDLE' ? await findActiveSubagents() : [];
          if (
            data?.status === RUNNING_STATUS ||
            activeSubagents.length > 0 ||
            (data?.numTotalSteps ?? 0) > lastStepCount
          ) {
            enterActive(false, activeSubagents);
            return;
          }
        } catch {
          // LS unreachable — stay idle and retry later
        }
        if (!destroyed && pollState === 'idle') scheduleHeartbeat();
      }, HEARTBEAT_INTERVAL);
      pendingTimer.unref?.();
    };

    const onActivate = (id) => {
      if (id === cascadeId && !destroyed) enterActive();
    };
    signals.on('activate', onActivate);

    client.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw);
        if (msg.type === 'sync' && typeof msg.fromOffset === 'number') {
          lastStepCount = msg.fromOffset;
          fetchAndPush(msg.fromOffset > 0);
        } else if (msg.type === 'refresh') {
          lastStepCount = 0;
          minFetchOffset = 0;
          enterActive();
        }
      } catch {
        // Ignore malformed frames
      }
    });

    const cleanup = () => {
      destroyed = true;
      cancelTimer();
      signals.off('activate', onActivate);
    };
    client.on('close', cleanup);
    client.on('error', cleanup);

    (async () => {
      let status = '';
      try {
        const data = await trajectory();
        lastStepCount = data?.numTotalSteps ?? 0;
        status = data?.status ?? '';
      } catch {
        // Report ready with an empty cursor; the UI reloads steps over REST
      }
      if (destroyed) return;
      const activeSubagents =
        status === RUNNING_STATUS || status === 'CASCADE_RUN_STATUS_IDLE' ? await findActiveSubagents() : [];
      if (destroyed) return;
      const isRunning = status === RUNNING_STATUS || activeSubagents.length > 0;
      logger.debug?.(
        `[ls-ws:${shortId}] ready stepCount=${lastStepCount} status=${status} activeSubagents=${activeSubagents.length}`
      );
      send({
        type: 'ready',
        stepCount: lastStepCount,
        running: isRunning,
        ...(activeSubagents.length > 0 ? { activeSubagents } : {}),
      });
      if (isRunning) enterActive(false, activeSubagents);
      else enterIdle();
    })();
  };
}
