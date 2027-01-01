/**
 * Language Server HTTP & WebSocket API router for the real-time mobile UI.
 *
 * Ported from L1M80/porta (MIT, see LICENSE.porta) and extended with official
 * `ConversationService` Desktop filtering, `RetrieveUserQuotaSummary` 5h/weekly
 * dual-pool quotas, and Orchestrator `planExecuteConfig` support.
 */
import { EventEmitter } from 'node:events';

import { readJsonBody, sendJson } from '../http_utils.mjs';
import { createConversationHandlers } from './conversations.mjs';
import { ConversationMessageTracker, createMutationQueue } from './message_tracker.mjs';
import { getMetadata } from './metadata.mjs';
import {
  PERMISSION_TOOL_CONFIGS,
  buildUpdateConversationPermissionRequest,
  fetchDefaultPermissionModeDetailed,
  fetchWorkspacePermissionModes,
  normalizePermissionMode,
  permissionPresetForMode,
  resolveConversationPermission,
} from './permissions.mjs';
import { uriToWorkspaceId } from './routing.mjs';
import { RPCError } from './rpc.mjs';
import { createStreamAttacher } from './stream_poller.mjs';

const MAX_BODY_BYTES = 8 * 1024 * 1024;
const MAX_MEDIA_ITEMS = 10;
const CONV_RE = /^\/api\/conversations\/([^/]+)(?:\/(.*))?$/;

const PERMISSION_SCOPE_BY_NUM = {
  0: 'PERMISSION_SCOPE_UNSPECIFIED',
  1: 'PERMISSION_SCOPE_ONCE',
  2: 'PERMISSION_SCOPE_CONVERSATION',
  3: 'PERMISSION_SCOPE_WORKSPACE',
  4: 'PERMISSION_SCOPE_GLOBAL',
  5: 'PERMISSION_SCOPE_PROJECT',
};

const PERMISSION_SCOPE_TO_NUM = {
  PERMISSION_SCOPE_UNSPECIFIED: 0,
  PERMISSION_SCOPE_ONCE: 1,
  PERMISSION_SCOPE_CONVERSATION: 2,
  PERMISSION_SCOPE_WORKSPACE: 3,
  PERMISSION_SCOPE_GLOBAL: 4,
  PERMISSION_SCOPE_PROJECT: 5,
};

function normalizeInteractionScope(raw) {
  if (typeof raw === 'number' && Number.isInteger(raw) && raw > 0 && PERMISSION_SCOPE_BY_NUM[raw]) {
    return PERMISSION_SCOPE_BY_NUM[raw];
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim().toUpperCase();
    if (trimmed && trimmed !== 'PERMISSION_SCOPE_UNSPECIFIED' && Object.prototype.hasOwnProperty.call(PERMISSION_SCOPE_TO_NUM, trimmed)) {
      return trimmed;
    }
  }
  return '';
}

function normalizeFilePermissionScopeNum(raw) {
  if (typeof raw === 'string') {
    const trimmed = raw.trim().toUpperCase();
    if (Object.prototype.hasOwnProperty.call(PERMISSION_SCOPE_TO_NUM, trimmed)) {
      return PERMISSION_SCOPE_TO_NUM[trimmed];
    }
  }
  const n = Number(raw);
  return Number.isInteger(n) && n >= 0 && n <= 5 ? n : 0;
}

function sanitizePersistGrants(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const cleanList = (arr) =>
    Array.isArray(arr)
      ? arr
          .filter((item) => typeof item === 'string' && item.trim().length > 0)
          .map((item) => item.trim().slice(0, 4096))
          .slice(0, 50)
      : [];
  const allow = cleanList(raw.allow);
  const deny = cleanList(raw.deny);
  const ask = cleanList(raw.ask);
  if (!allow.length && !deny.length && !ask.length) return null;
  return {
    ...(allow.length ? { allow } : {}),
    ...(deny.length ? { deny } : {}),
    ...(ask.length ? { ask } : {}),
  };
}

function trimQuotaSubObject(src) {
  if (!src || typeof src !== 'object') return undefined;
  const out = {};
  if (typeof src.remainingFraction === 'number') out.remainingFraction = src.remainingFraction;
  if (typeof src.resetTime === 'string' && src.resetTime) out.resetTime = src.resetTime;
  return Object.keys(out).length ? out : undefined;
}

function trimModelConfigData(raw) {
  if (!raw || typeof raw !== 'object') return { clientModelConfigs: [] };
  const clientModelConfigs = (Array.isArray(raw.clientModelConfigs) ? raw.clientModelConfigs : []).map((cfg) => {
    const out = {};
    if (typeof cfg?.label === 'string') out.label = cfg.label;
    if (typeof cfg?.modelId === 'string' && cfg.modelId) out.modelId = cfg.modelId;
    if (typeof cfg?.modelOrAlias?.model === 'string') {
      out.modelOrAlias = { model: cfg.modelOrAlias.model };
    }
    if (cfg?.isRecommended) out.isRecommended = true;
    if (cfg?.supportsImages) out.supportsImages = true;
    if (typeof cfg?.tagTitle === 'string' && cfg.tagTitle) out.tagTitle = cfg.tagTitle;
    if (typeof cfg?.tagDescription === 'string' && cfg.tagDescription) out.tagDescription = cfg.tagDescription;
    if (cfg?.quotaInfo && typeof cfg.quotaInfo === 'object') {
      const qi = {};
      if (typeof cfg.quotaInfo.remainingFraction === 'number') qi.remainingFraction = cfg.quotaInfo.remainingFraction;
      if (typeof cfg.quotaInfo.resetTime === 'string' && cfg.quotaInfo.resetTime) qi.resetTime = cfg.quotaInfo.resetTime;
      if (typeof cfg.quotaInfo.weeklyRemainingFraction === 'number') {
        qi.weeklyRemainingFraction = cfg.quotaInfo.weeklyRemainingFraction;
      }
      if (typeof cfg.quotaInfo.weeklyResetTime === 'string' && cfg.quotaInfo.weeklyResetTime) {
        qi.weeklyResetTime = cfg.quotaInfo.weeklyResetTime;
      }
      const wqi = trimQuotaSubObject(cfg.quotaInfo.weeklyQuotaInfo);
      if (wqi) qi.weeklyQuotaInfo = wqi;
      const wq = trimQuotaSubObject(cfg.quotaInfo.weeklyQuota);
      if (wq) qi.weeklyQuota = wq;
      if (Object.keys(qi).length) out.quotaInfo = qi;
    }
    const topWeekly = trimQuotaSubObject(cfg?.weeklyQuotaInfo);
    if (topWeekly) out.weeklyQuotaInfo = topWeekly;
    return out;
  });

  const result = { clientModelConfigs };
  if (Array.isArray(raw.clientModelSorts) && raw.clientModelSorts.length) {
    result.clientModelSorts = raw.clientModelSorts.map((sort) => ({
      groups: (Array.isArray(sort?.groups) ? sort.groups : []).map((g) => ({
        modelLabels: Array.isArray(g?.modelLabels) ? g.modelLabels : [],
      })),
    }));
  }
  if (raw.groupedModels && typeof raw.groupedModels === 'object') {
    const grouped = {};
    for (const [key, def] of Object.entries(raw.groupedModels)) {
      if (!def || typeof def !== 'object') continue;
      const entry = {};
      if (typeof def.displayName === 'string') entry.displayName = def.displayName;
      if (Array.isArray(def.supportedThinkingLevels) && def.supportedThinkingLevels.length) {
        entry.supportedThinkingLevels = def.supportedThinkingLevels.map((lvl) => ({
          ...(typeof lvl?.thinkingSuffix === 'string' ? { thinkingSuffix: lvl.thinkingSuffix } : {}),
          ...(typeof lvl?.thinkingDisplayName === 'string' ? { thinkingDisplayName: lvl.thinkingDisplayName } : {}),
        }));
      }
      grouped[key] = entry;
    }
    if (Object.keys(grouped).length) result.groupedModels = grouped;
  }
  if (typeof raw.defaultOverrideModelConfig?.modelOrAlias?.model === 'string') {
    result.defaultOverrideModelConfig = {
      modelOrAlias: { model: raw.defaultOverrideModelConfig.modelOrAlias.model },
    };
  }
  return result;
}

function sanitizeMediaList(rawMedia) {
  if (rawMedia === undefined || rawMedia === null) return [];
  if (!Array.isArray(rawMedia)) {
    throw new RPCError('media must be an array', 'invalid_argument');
  }
  if (rawMedia.length > MAX_MEDIA_ITEMS) {
    throw new RPCError(`Too many media attachments (max ${MAX_MEDIA_ITEMS})`, 'invalid_argument');
  }
  const out = [];
  for (const item of rawMedia) {
    if (!item || typeof item !== 'object') {
      throw new RPCError('Invalid media attachment entry', 'invalid_argument');
    }
    const rawMime = typeof item.mimeType === 'string' ? item.mimeType.trim() : '';
    let rawData = typeof item.inlineData === 'string' ? item.inlineData.trim() : '';
    let mimeType = rawMime;
    const dataUrlMatch = /^data:(image\/[a-z0-9.+-]+);base64,([\s\S]+)$/i.exec(rawData);
    if (dataUrlMatch) {
      if (!mimeType) mimeType = dataUrlMatch[1].toLowerCase();
      rawData = dataUrlMatch[2].replace(/\s+/g, '');
    } else {
      rawData = rawData.replace(/\s+/g, '');
    }
    if (!mimeType || !/^image\/[a-z0-9.+-]+$/i.test(mimeType)) {
      throw new RPCError(`Unsupported media mimeType: ${mimeType || '(empty)'}`, 'invalid_argument');
    }
    if (!rawData) {
      throw new RPCError('Media attachment inlineData is required', 'invalid_argument');
    }
    const description =
      typeof item.description === 'string' && item.description.trim()
        ? item.description.trim().slice(0, 200)
        : '';
    out.push({
      mimeType,
      inlineData: rawData,
      ...(description ? { description } : {}),
    });
  }
  return out;
}

function fileUriToLocalPath(uri) {
  if (typeof uri !== 'string' || !uri.trim()) return '';
  const trimmed = uri.trim();
  if (/^file:\/\//i.test(trimmed)) {
    try {
      const u = new URL(trimmed);
      let p = decodeURIComponent(u.pathname);
      if (process.platform === 'win32' && /^\/[A-Za-z]:/.test(p)) {
        p = p.slice(1).replace(/\//g, '\\');
      }
      return p;
    } catch {
      return '';
    }
  }
  return trimmed.startsWith('/') ? trimmed : '';
}

function sendError(res, err) {
  if (err instanceof RPCError) {
    const status =
      err.code === 'unauthenticated'
        ? 401
        : err.code === 'unavailable'
          ? 503
          : err.code === 'invalid_argument'
            ? 400
            : 502;
    const message =
      err.code === 'unauthenticated'
        ? 'Language Server authentication failed'
        : err.code === 'unavailable'
          ? 'Language Server unavailable'
          : err.code === 'invalid_argument'
            ? err.message
            : 'Upstream request failed';
    sendJson(res, status, { error: message, code: err.code });
    return;
  }
  sendJson(res, 500, { error: 'Internal Server Error' });
}

function requireFields(body, fields) {
  const missing = fields.filter((field) => body[field] === undefined || body[field] === '');
  if (missing.length > 0) {
    throw new RPCError(`Missing required fields: ${missing.join(', ')}`, 'invalid_argument');
  }
}

export function createLsApi({ router, bridge = null, homeDir, logger = console }) {
  const signals = new EventEmitter();
  signals.setMaxListeners(100);
  const messageTracker = new ConversationMessageTracker();
  const runConversationMutation = createMutationQueue();
  const knownWorkspacePaths = new Set();
  const conversationPermissionCache = new Map();

  function rememberWorkspaceUri(uri) {
    const p = fileUriToLocalPath(uri);
    if (p) knownWorkspacePaths.add(p);
  }

  function rememberFromWorkspacesResponse(resData) {
    for (const info of resData?.workspaceInfos || []) {
      if (info?.workspaceUri) rememberWorkspaceUri(info.workspaceUri);
      if (info?.gitRootUri) rememberWorkspaceUri(info.gitRootUri);
    }
  }

  function rememberFromConversationsResponse(resData) {
    for (const summary of Object.values(resData?.trajectorySummaries || {})) {
      for (const ws of summary?.workspaces || []) {
        if (ws?.workspaceFolderAbsoluteUri) rememberWorkspaceUri(ws.workspaceFolderAbsoluteUri);
        if (ws?.gitRootAbsoluteUri) rememberWorkspaceUri(ws.gitRootAbsoluteUri);
      }
    }
  }

  function getKnownWorkspacePaths() {
    return [...knownWorkspacePaths];
  }

  const {
    listConversations,
    getQuotaSummary,
    listWorkspaces,
    createConversation,
    readSteps,
  } = createConversationHandlers({
    router,
    bridge,
    homeDir,
    logger,
    signals,
    messageTracker,
    conversationPermissionCache,
  });

  const attachStream = createStreamAttacher({
    router,
    signals,
    messageTracker,
    logger,
  });

  async function userInteraction(cascadeId, interaction) {
    const data = await router.rpcForConversation('HandleCascadeUserInteraction', cascadeId, {
      cascadeId,
      interaction,
    });
    signals.emit('activate', cascadeId);
    signals.emit('mobile_activity', cascadeId);
    return data;
  }

  /** Handles `/api/*` requests. Returns false when the path is unknown. */
  async function handleRequest(req, res, url) {
    const method = (req.method || 'GET').toUpperCase();
    const pathname = url.pathname;
    const body = async () => {
      try {
        return await readJsonBody(req, {
          maxBytes: MAX_BODY_BYTES,
          tooLargeMessage: 'Request body too large',
        });
      } catch (err) {
        throw new RPCError(err.message, 'invalid_argument');
      }
    };

    try {
      if (method === 'GET' && pathname === '/api/health') {
        const t0 = Date.now();
        const forceRefresh = url.searchParams.get('refresh') === '1';
        const lsInstances = await router.discovery.getInstances(forceRefresh);
        return sendJson(res, 200, {
          status: 'ok',
          ls: { latencyMs: Date.now() - t0, uptime: process.uptime() },
          languageServers: lsInstances.map((i) => ({
            pid: i.pid,
            httpsPort: i.httpsPort,
            workspaceId: i.workspaceId,
            appDataDir: i.appDataDir,
            source: i.source,
          })),
        });
      }

      if (method === 'GET' && pathname === '/api/models') {
        return sendJson(res, 200, trimModelConfigData(await router.rpcAny('GetCascadeModelConfigData')));
      }

      if (method === 'GET' && pathname === '/api/quota') {
        return sendJson(res, 200, await getQuotaSummary());
      }

      if (method === 'GET' && pathname === '/api/workspaces') {
        const wsData = await listWorkspaces();
        rememberFromWorkspacesResponse(wsData);
        return sendJson(res, 200, wsData);
      }

      if (method === 'GET' && pathname === '/api/settings') {
        const [result, workspacePermissionModes] = await Promise.all([
          fetchDefaultPermissionModeDetailed(router, homeDir),
          fetchWorkspacePermissionModes(router, homeDir),
        ]);
        return sendJson(res, 200, {
          ...result,
          workspacePermissionModes,
        });
      }

      if (pathname === '/api/conversations') {
        if (method === 'GET') {
          const convData = await listConversations();
          rememberFromConversationsResponse(convData);
          return sendJson(res, 200, convData);
        }
        if (method === 'POST') {
          const reqBody = await body();
          if (reqBody?.workspaceFolderAbsoluteUri) rememberWorkspaceUri(reqBody.workspaceFolderAbsoluteUri);
          const { status, data } = await createConversation(reqBody);
          for (const uri of Array.isArray(data?.workspaceUris) ? data.workspaceUris : []) {
            rememberWorkspaceUri(uri);
          }
          if (data?.cascadeId) signals.emit('mobile_activity', data.cascadeId);
          return sendJson(res, status, data);
        }
      }

      const match = CONV_RE.exec(pathname);
      if (match) {
        const id = decodeURIComponent(match[1]);
        const rest = match[2] || '';

        if (!rest && method === 'GET') {
          return sendJson(
            res,
            200,
            await router.rpcForConversation('GetCascadeTrajectory', id, { cascadeId: id }, undefined, true)
          );
        }

        if (rest === 'steps' && method === 'GET') {
          return sendJson(res, 200, await readSteps(id, url.searchParams));
        }

        if (rest === 'permission' && method === 'GET') {
          const perm = await resolveConversationPermission(router, id, homeDir);
          if (perm.permissionMode) conversationPermissionCache.set(id, perm.permissionMode);
          else conversationPermissionCache.delete(id);
          return sendJson(res, 200, perm);
        }

        if (rest === 'permission' && (method === 'PATCH' || method === 'POST' || method === 'PUT')) {
          const data = await runConversationMutation(id, async () => {
            const b = await body();
            const permissionMode = normalizePermissionMode(b.permissionMode);
            if (!permissionMode) {
              throw new RPCError('permissionMode must be "review", "auto", or "turbo"', 'invalid_argument');
            }
            const updatePayload = buildUpdateConversationPermissionRequest(id, permissionMode);
            await router.rpcForConversation('UpdateConversationAnnotations', id, updatePayload, undefined, false);
            conversationPermissionCache.set(id, permissionMode);
            signals.emit('mobile_activity', id);
            return {
              ok: true,
              permissionMode,
              permissionPreset: permissionPresetForMode(permissionMode),
            };
          });
          return sendJson(res, 200, data);
        }

        if (rest === 'messages' && method === 'POST') {
          const data = await runConversationMutation(id, async () => {
            const b = await body();
            const media = sanitizeMediaList(b.media);
            const items =
              Array.isArray(b.items) && b.items.length > 0
                ? b.items
                : media.length > 0
                  ? [{ type: 'text', text: ' ' }]
                  : [];
            if (items.length === 0 && media.length === 0) {
              throw new RPCError('Message requires text items or media attachments', 'invalid_argument');
            }
            const permissionMode = normalizePermissionMode(b.permissionMode);
            const fileAccessGranted =
              typeof b.fileAccessGranted === 'boolean'
                ? b.fileAccessGranted
                : permissionMode === 'turbo';
            const metadata = getMetadata(fileAccessGranted);
            const { count: preSendStepCount, instance } = await router.getStepCount(id, undefined, false);

            if (permissionMode) {
              conversationPermissionCache.set(id, permissionMode);
              const updatePayload = buildUpdateConversationPermissionRequest(id, permissionMode);
              if (updatePayload) {
                try {
                  await router.rpcForConversation(
                    'UpdateConversationAnnotations',
                    id,
                    updatePayload,
                    instance,
                    false
                  );
                } catch (err) {
                  logger.warn?.(`[ls-api] UpdateConversationAnnotations before send failed: ${err?.message || err}`);
                }
              }
            }

            const request = { metadata, cascadeId: id, items };
            if (media.length > 0) request.media = media;
            if (b.model || b.plannerType || permissionMode) {
              const executionModel =
                typeof b.executionModel === 'string' && /^[A-Za-z0-9_.:-]{1,128}$/.test(b.executionModel)
                  ? b.executionModel
                  : '';
              const toolConfig = permissionMode ? PERMISSION_TOOL_CONFIGS[permissionMode] : null;
              request.cascadeConfig = {
                plannerConfig: {
                  plannerTypeConfig: b.plannerType === 'planning' ? { planning: {} } : { conversational: {} },
                  ...(b.model ? { requestedModel: { model: b.model } } : {}),
                  ...(b.model && executionModel ? { planModel: b.model, planExecuteConfig: { executionModel } } : {}),
                  ...(toolConfig ? { toolConfig } : {}),
                },
              };
            }

            signals.emit('activate', id);
            signals.emit('mobile_activity', id);
            const result = await router.rpcForConversation('SendUserCascadeMessage', id, request, instance, false);
            if (typeof b.clientMessageId === 'string' && b.clientMessageId.length > 0) {
              messageTracker.trackPendingMessage(id, b.clientMessageId, preSendStepCount);
            }
            return result;
          });
          return sendJson(res, 200, data);
        }

        if (rest === 'stop' && method === 'POST') {
          signals.emit('user_cancel', id);
          signals.emit('conversations_dirty', id);
          return sendJson(res, 200, await router.rpcForConversation('CancelCascadeInvocation', id, { cascadeId: id }));
        }

        if (!rest && method === 'DELETE') {
          const data = await runConversationMutation(id, async () => {
            const result = await router.rpcForConversation('DeleteCascadeTrajectory', id, {
              metadata: getMetadata(true),
              cascadeId: id,
            });
            messageTracker.clearConversation(id);
            conversationPermissionCache.delete(id);
            return result;
          });
          signals.emit('conversations_dirty', id);
          return sendJson(res, 200, data);
        }

        if (rest === 'file-permission' && method === 'POST') {
          const b = await body();
          requireFields(b, ['trajectoryId', 'stepIndex', 'absolutePathUri']);
          return sendJson(
            res,
            200,
            await userInteraction(id, {
              trajectoryId: b.trajectoryId,
              stepIndex: Number(b.stepIndex),
              filePermission: {
                allow: Boolean(b.allow),
                scope: normalizeFilePermissionScopeNum(b.scope),
                absolutePathUri: b.absolutePathUri,
              },
            })
          );
        }

        if (rest === 'command-action' && method === 'POST') {
          const b = await body();
          requireFields(b, ['trajectoryId', 'stepIndex']);
          const allow = typeof b.allow === 'boolean' ? b.allow : Boolean(b.approved);
          const permission = { allow };
          const scope = normalizeInteractionScope(b.scope);
          if (scope) permission.scope = scope;
          const persistGrants = sanitizePersistGrants(b.persistGrants);
          if (persistGrants) permission.persistGrants = persistGrants;
          if (!allow && typeof b.userDenyInstruction === 'string') {
            const instr = b.userDenyInstruction.trim().slice(0, 4000);
            if (instr) permission.userDenyInstruction = instr;
          }
          if (typeof b.editedTarget === 'string' && b.editedTarget.trim()) {
            permission.editedTarget = b.editedTarget.trim();
          }
          if (typeof b.sandboxOverride === 'boolean') {
            permission.sandboxOverride = b.sandboxOverride;
          }
          if (b.bypassReviewForDuration === true) {
            permission.bypassReviewForDuration = true;
          }
          return sendJson(
            res,
            200,
            await userInteraction(id, {
              trajectoryId: b.trajectoryId,
              stepIndex: Number(b.stepIndex),
              permission,
            })
          );
        }

        if (rest === 'ask-question' && method === 'POST') {
          const b = await body();
          requireFields(b, ['trajectoryId', 'stepIndex']);
          return sendJson(
            res,
            200,
            await userInteraction(id, {
              trajectoryId: b.trajectoryId,
              stepIndex: Number(b.stepIndex),
              askQuestion: {
                responses: Array.isArray(b.responses) ? b.responses : [],
                cancelled: Boolean(b.cancelled),
              },
            })
          );
        }

        if (rest === 'fork' && method === 'POST') {
          const b = await body();
          const stepIndex = Number(b.stepIndex);
          if (!Number.isInteger(stepIndex) || stepIndex < 0) {
            throw new RPCError('stepIndex must be a non-negative integer', 'invalid_argument');
          }
          const allowedTargets = new Set([
            'FORK_TARGET_CURRENT_WORKSPACE',
            'FORK_TARGET_NEW_WORKTREE',
            'FORK_TARGET_NEW_WORKSPACE',
          ]);
          const targetForkWorkspace = allowedTargets.has(b.targetForkWorkspace)
            ? b.targetForkWorkspace
            : 'FORK_TARGET_CURRENT_WORKSPACE';
          const sourceWorkspaceUris = Array.isArray(b.sourceWorkspaceUris)
            ? b.sourceWorkspaceUris.filter((u) => typeof u === 'string' && u.trim())
            : [];
          const request = {
            sourceCascadeId: id,
            forkAtStepIndex: stepIndex,
            targetForkWorkspace,
            referenceType: 'CORTEX_TRAJECTORY_REFERENCE_TYPE_FORK',
            ...(sourceWorkspaceUris.length > 0 ? { sourceWorkspaceUris } : {}),
          };
          const { data, instance } = await router.resolveAndCall('ForkConversation', id, request, undefined, false);
          const newCascadeId = data?.newCascadeId || data?.cascadeId || '';
          if (newCascadeId) {
            if (instance) router.conversationInstanceAffinity.set(newCascadeId, instance);
            const wsUri = data?.newWorkspaceUri || sourceWorkspaceUris[0] || '';
            if (wsUri) {
              rememberWorkspaceUri(wsUri);
              router.conversationAffinity.set(newCascadeId, uriToWorkspaceId(wsUri));
            }
            signals.emit('activate', newCascadeId);
            signals.emit('conversations_dirty', newCascadeId);
          }
          return sendJson(res, 200, { ...data, newCascadeId, cascadeId: newCascadeId });
        }

        if (rest === 'feedback' && method === 'POST') {
          const b = await body();
          const stepIndex = Number(b.stepIndex);
          if (!Number.isInteger(stepIndex) || stepIndex < 0) {
            throw new RPCError('stepIndex must be a non-negative integer', 'invalid_argument');
          }
          const rating = b.rating;
          if (rating !== 'up' && rating !== 'down' && rating !== 'clear') {
            throw new RPCError('rating must be "up", "down", or "clear"', 'invalid_argument');
          }
          const messageId = typeof b.messageId === 'string' ? b.messageId.trim() : '';
          const reason = typeof b.reason === 'string' ? b.reason.trim().slice(0, 500) : '';
          const ackType =
            rating === 'up'
              ? 'ACKNOWLEDGEMENT_TYPE_ACCEPT'
              : rating === 'down'
                ? 'ACKNOWLEDGEMENT_TYPE_REJECT'
                : 'ACKNOWLEDGEMENT_TYPE_CLEARED';

          const metadata = getMetadata(true);
          let rpcUsed = '';
          let lastErr = null;
          let pinnedInst;

          try {
            const resInteractive = await router.resolveAndCall(
              'RecordInteractiveCascadeFeedback',
              id,
              {
                metadata,
                cascadeId: id,
                stepIndex,
                chunkIndex: 0,
                acknowledgementType: ackType,
              },
              undefined,
              false
            );
            pinnedInst = resInteractive.instance;
            rpcUsed = 'RecordInteractiveCascadeFeedback';
          } catch (err) {
            lastErr = err;
          }

          if (messageId && (rating === 'up' || rating === 'down')) {
            try {
              await router.rpcForConversation(
                'RecordChatFeedback',
                id,
                {
                  metadata,
                  messageId,
                  feedback: rating === 'up' ? 'FEEDBACK_TYPE_ACCEPT' : 'FEEDBACK_TYPE_REJECT',
                  ...(reason ? { reason } : {}),
                  timestamp: new Date().toISOString(),
                },
                pinnedInst,
                false
              );
              rpcUsed = rpcUsed ? `${rpcUsed}+RecordChatFeedback` : 'RecordChatFeedback';
            } catch (err) {
              if (!rpcUsed) lastErr = err;
            }
          }

          if (!rpcUsed) {
            try {
              await router.rpcForConversation(
                'RecordAnalyticsEvent',
                id,
                {
                  eventName: 'cascade_response_feedback',
                  metadata,
                  extra: {
                    cascade_id: id,
                    step_index: String(stepIndex),
                    rating,
                    ...(messageId ? { message_id: messageId } : {}),
                    ...(reason ? { reason } : {}),
                  },
                },
                undefined,
                false
              );
              rpcUsed = 'RecordAnalyticsEvent';
            } catch (err) {
              throw lastErr || err;
            }
          }

          return sendJson(res, 200, { ok: true, rating, stepIndex, rpcUsed });
        }

        if (rest === 'revert-preview' && method === 'POST') {
          const b = await body();
          const stepIndex = Number(b.stepIndex);
          if (!Number.isInteger(stepIndex) || stepIndex < -1) {
            throw new RPCError('stepIndex must be an integer >= -1', 'invalid_argument');
          }
          const data = await router.rpcForConversation(
            'GetRevertPreview',
            id,
            {
              cascadeId: id,
              stepIndex,
              metadata: getMetadata(true),
            },
            undefined,
            true
          );
          return sendJson(res, 200, data);
        }

        if (rest === 'revert' && method === 'POST') {
          const b = await body();
          const stepIndex = Number(b.stepIndex);
          if (!Number.isInteger(stepIndex) || stepIndex < 0) {
            throw new RPCError('stepIndex must be a non-negative integer', 'invalid_argument');
          }
          const data = await runConversationMutation(id, async () => {
            const result = await router.rpcForConversation('RevertToCascadeStep', id, {
              cascadeId: id,
              stepIndex,
              metadata: getMetadata(true),
              ...(typeof b.conversationOnly === 'boolean' ? { conversationOnly: b.conversationOnly } : {}),
            });
            messageTracker.clearConversation(id);
            return result;
          });
          signals.emit('activate', id);
          signals.emit('conversations_dirty', id);
          return sendJson(res, 200, data);
        }
      }

      return false;
    } catch (err) {
      if (!(err instanceof RPCError)) logger.error?.('[ls-api] request failed:', err);
      sendError(res, err);
      return true;
    }
  }

  return { handleRequest, attachStream, getKnownWorkspacePaths, listConversations, signals };
}
