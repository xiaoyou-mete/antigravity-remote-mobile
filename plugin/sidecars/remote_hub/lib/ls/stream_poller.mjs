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
import { RUNNING_STATUS } from './conversations.mjs';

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

    const send = (msg) => {
      if (isOpen()) client.sendJson(msg);
    };

    const cancelTimer = () => {
      if (pendingTimer !== null) clearTimeout(pendingTimer);
      pendingTimer = null;
    };

    const pushStatus = (running) => send({ type: 'status', running });

    const enterActive = (guard = true) => {
      if (destroyed) return;
      if (guard) {
        minActiveUntil = Date.now() + MIN_ACTIVE_MS;
        seenActive = false;
      } else if (pollState !== 'active') {
        minActiveUntil = 0;
        seenActive = true;
      }
      if (pollState === 'active') return;
      pollState = 'active';
      emptyCount = 0;
      pushStatus(true);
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
      cancelTimer();
      if (wasActive) pushStatus(false);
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

    const checkTrajectoryStatus = async () => {
      try {
        const status = (await trajectory())?.status ?? '';
        return { status, done: TERMINAL_STATUSES.has(status) };
      } catch {
        return { status: '', done: false };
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
        } else {
          emptyCount += 1;
        }

        if (emptyCount >= EMPTY_THRESHOLD) {
          const check = await checkTrajectoryStatus();
          if (check.status === RUNNING_STATUS) {
            seenActive = true;
            emptyCount = 0;
          } else if (check.done && (seenActive || Date.now() >= minActiveUntil)) {
            await fetchAndPush(true);
            enterIdle();
            return;
          } else {
            emptyCount = 0;
          }
        }

        if (!destroyed && pollState === 'active') scheduleNext(ACTIVE_INTERVAL);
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
          if (data?.status === RUNNING_STATUS || (data?.numTotalSteps ?? 0) > lastStepCount) {
            enterActive(false);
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
      const isRunning = status === RUNNING_STATUS;
      logger.debug?.(`[ls-ws:${shortId}] ready stepCount=${lastStepCount} status=${status}`);
      send({ type: 'ready', stepCount: lastStepCount, running: isRunning });
      if (isRunning) enterActive(false);
      else enterIdle();
    })();
  };
}
