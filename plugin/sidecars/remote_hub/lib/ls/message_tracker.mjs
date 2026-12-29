/**
 * Optimistic clientMessageId -> USER_INPUT step tracker and per-conversation
 * mutation queue so Language Server writes stay serialized in send order.
 */

const PENDING_TTL_MS = 10 * 60 * 1000;
const CONFIRMED_TTL_MS = 2 * 60 * 1000;

function isTrackableUserStep(step) {
  return (
    Boolean(step) &&
    typeof step === 'object' &&
    step.type === 'CORTEX_STEP_TYPE_USER_INPUT' &&
    step._corrupted !== true
  );
}

export class ConversationMessageTracker {
  constructor() {
    this.conversations = new Map();
  }

  trackPendingMessage(cascadeId, clientMessageId, minStepOffset, now = Date.now()) {
    let state = this.conversations.get(cascadeId);
    if (!state) {
      state = { pending: [], confirmedByStepOffset: new Map() };
      this.conversations.set(cascadeId, state);
    }
    this.#prune(state, now);

    state.pending = state.pending.filter((entry) => entry.clientMessageId !== clientMessageId);
    for (const [stepOffset, confirmed] of state.confirmedByStepOffset) {
      if (confirmed.clientMessageId === clientMessageId) state.confirmedByStepOffset.delete(stepOffset);
    }
    state.pending.push({ clientMessageId, minStepOffset, expiresAt: now + PENDING_TTL_MS });
  }

  /** Tag USER_INPUT steps with the clientMessageId that produced them. */
  annotateSteps(cascadeId, offset, steps, now = Date.now()) {
    const state = this.conversations.get(cascadeId);
    if (!state || steps.length === 0) return steps;

    this.#prune(state, now);
    if (state.pending.length === 0 && state.confirmedByStepOffset.size === 0) {
      this.conversations.delete(cascadeId);
      return steps;
    }

    let annotated = steps;
    const annotate = (index, clientMessageId) => {
      const current = annotated[index];
      if (!isTrackableUserStep(current) || current.clientMessageId === clientMessageId) return;
      if (annotated === steps) annotated = steps.slice();
      annotated[index] = { ...current, clientMessageId };
    };

    for (const [stepOffset, confirmed] of state.confirmedByStepOffset) {
      const index = stepOffset - offset;
      if (index >= 0 && index < steps.length) annotate(index, confirmed.clientMessageId);
    }

    for (let index = 0; index < steps.length; index++) {
      const step = annotated[index];
      if (!isTrackableUserStep(step) || step.clientMessageId) continue;
      const pending = state.pending[0];
      if (!pending) break;
      const stepOffset = offset + index;
      if (stepOffset < pending.minStepOffset) continue;

      annotate(index, pending.clientMessageId);
      state.pending.shift();
      state.confirmedByStepOffset.set(stepOffset, {
        clientMessageId: pending.clientMessageId,
        expiresAt: now + CONFIRMED_TTL_MS,
      });
    }

    if (state.pending.length === 0 && state.confirmedByStepOffset.size === 0) {
      this.conversations.delete(cascadeId);
    }
    return annotated;
  }

  clearConversation(cascadeId) {
    this.conversations.delete(cascadeId);
  }

  #prune(state, now) {
    state.pending = state.pending.filter((entry) => entry.expiresAt > now);
    for (const [stepOffset, confirmed] of state.confirmedByStepOffset) {
      if (confirmed.expiresAt <= now) state.confirmedByStepOffset.delete(stepOffset);
    }
  }
}

export function createMutationQueue() {
  const mutationTails = new Map();

  return async function runConversationMutation(cascadeId, task) {
    const previous = mutationTails.get(cascadeId) ?? Promise.resolve();
    let release;
    const current = new Promise((resolve) => {
      release = resolve;
    });
    const tail = previous.catch(() => undefined).then(() => current);
    mutationTails.set(cascadeId, tail);

    await previous.catch(() => undefined);
    try {
      return await task();
    } finally {
      release();
      if (mutationTails.get(cascadeId) === tail) mutationTails.delete(cascadeId);
    }
  };
}
