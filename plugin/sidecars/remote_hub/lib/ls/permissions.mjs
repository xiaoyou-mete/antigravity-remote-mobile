/**
 * Antigravity Language Server permission preset & toolConfig helpers.
 *
 * Maps mobile UI permission modes (`review` / `auto` / `turbo`) to:
 * - `exa.codeium_common_pb.AgentPermissionPreset` (used in `ConversationAnnotations`,
 *   `GetPermissionSettings`, `FetchUserInfo`, and `CascadeToolConfig.permissionConfig`)
 * - `CascadeToolConfig` (`permissionConfig`, `runCommand`, and legacy `notifyUser`)
 * - `UpdateConversationAnnotations` payloads for syncing with Antigravity Desktop.
 */

import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

export const PERMISSION_PRESETS = {
  review: 'AGENT_PERMISSION_PRESET_REQUEST_REVIEW',
  auto: 'AGENT_PERMISSION_PRESET_AUTO',
  turbo: 'AGENT_PERMISSION_PRESET_TURBO',
};

export const PERMISSION_TOOL_CONFIGS = {
  review: {
    permissionConfig: {
      permissionsV2: true,
      effectivePermissionPreset: PERMISSION_PRESETS.review,
    },
    runCommand: {
      enableTerminalSandbox: true,
      autoCommandConfig: { autoExecutionPolicy: 'CASCADE_COMMANDS_AUTO_EXECUTION_PROCEED_IN_SANDBOX' },
    },
    notifyUser: { artifactReviewMode: 'ARTIFACT_REVIEW_MODE_ALWAYS' },
  },
  auto: {
    permissionConfig: {
      permissionsV2: true,
      effectivePermissionPreset: PERMISSION_PRESETS.auto,
    },
    runCommand: {
      enableTerminalSandbox: true,
      autoCommandConfig: { autoExecutionPolicy: 'CASCADE_COMMANDS_AUTO_EXECUTION_AUTO' },
    },
    notifyUser: { artifactReviewMode: 'ARTIFACT_REVIEW_MODE_AUTO' },
  },
  turbo: {
    permissionConfig: {
      permissionsV2: true,
      effectivePermissionPreset: PERMISSION_PRESETS.turbo,
    },
    runCommand: {
      enableTerminalSandbox: false,
      autoCommandConfig: { autoExecutionPolicy: 'CASCADE_COMMANDS_AUTO_EXECUTION_EAGER' },
    },
    notifyUser: { artifactReviewMode: 'ARTIFACT_REVIEW_MODE_TURBO' },
  },
};

export function normalizePermissionMode(raw) {
  const v = String(raw || '').trim().toLowerCase();
  return v === 'review' || v === 'auto' || v === 'turbo' ? v : '';
}

export function permissionPresetForMode(mode) {
  const norm = normalizePermissionMode(mode);
  return norm ? PERMISSION_PRESETS[norm] : '';
}

/**
 * Convert an `AgentPermissionPreset` (enum name or proto number) or legacy
 * `CascadeCommandsAutoExecution` / `ArtifactReviewMode` value into a UI mode.
 */
export function permissionModeFromPreset(raw) {
  if (typeof raw === 'number' && Number.isInteger(raw)) {
    if (raw === 3) return 'turbo';
    if (raw === 6) return 'auto';
    if (raw === 1 || raw === 2 || raw === 4) return 'review';
    return '';
  }
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';

  const direct = normalizePermissionMode(trimmed);
  if (direct) return direct;

  const upper = trimmed.toUpperCase();
  if (upper.includes('UNSPECIFIED') || upper === 'NONE' || upper.endsWith('_NONE')) return '';
  if (upper.includes('TURBO') || upper.includes('EAGER')) return 'turbo';
  if (
    upper.includes('REQUEST_REVIEW') ||
    upper.includes('PRESET_DEFAULT') ||
    upper.includes('VETTED') ||
    upper.includes('PROCEED_IN_SANDBOX') ||
    upper.includes('OFF') ||
    upper.includes('REVIEW') ||
    upper.includes('ASK') ||
    upper.includes('ALWAYS')
  ) {
    return 'review';
  }
  if (upper.includes('AUTO')) return 'auto';
  return '';
}

export function buildUpdateConversationPermissionRequest(cascadeId, permissionMode) {
  const id = typeof cascadeId === 'string' ? cascadeId.trim() : '';
  const preset = permissionPresetForMode(permissionMode);
  if (!id || !preset) return null;
  return {
    cascadeId: id,
    cascadeIds: [id],
    mergeAnnotations: true,
    annotations: {
      permissionPreset: preset,
    },
  };
}

export function resolveV2PermissionPreset(settings) {
  if (!settings || typeof settings !== 'object') return { mode: '', field: '', raw: '' };
  const candidates = [
    ['userSettings.permissionPreset', settings.userSettings?.permissionPreset],
    ['user_settings.permission_preset', settings.user_settings?.permission_preset],
    ['globalPreset', settings.globalPreset],
    ['global_preset', settings.global_preset],
    ['permissionPreset', settings.permissionPreset],
    ['permission_preset', settings.permission_preset],
    ['userSettings.globalPreset', settings.userSettings?.globalPreset],
    [
      'userSettings.cascadeConfig.plannerConfig.toolConfig.permissionConfig.effectivePermissionPreset',
      settings.userSettings?.cascadeConfig?.plannerConfig?.toolConfig?.permissionConfig?.effectivePermissionPreset,
    ],
    [
      'cascadeConfig.plannerConfig.toolConfig.permissionConfig.effectivePermissionPreset',
      settings.cascadeConfig?.plannerConfig?.toolConfig?.permissionConfig?.effectivePermissionPreset,
    ],
  ];
  for (const [field, raw] of candidates) {
    const mode = permissionModeFromPreset(raw);
    if (mode) return { mode, field, raw };
  }
  return { mode: '', field: '', raw: '' };
}

export function resolveLegacyAutoExecutionPolicy(settings) {
  if (!settings || typeof settings !== 'object') return { mode: '', field: '' };
  const candidates = [
    ['autoExecutionPolicy', settings.autoExecutionPolicy],
    ['terminalAutoExecutionPolicy', settings.terminalAutoExecutionPolicy],
    ['cascadeAutoExecutionPolicy', settings.cascadeAutoExecutionPolicy],
    ['userSettings.autoExecutionPolicy', settings.userSettings?.autoExecutionPolicy],
    ['userSettings.terminalAutoExecutionPolicy', settings.userSettings?.terminalAutoExecutionPolicy],
    ['userSettings.cascadeAutoExecutionPolicy', settings.userSettings?.cascadeAutoExecutionPolicy],
    [
      'userSettings.cascadeConfig.plannerConfig.toolConfig.runCommand.autoCommandConfig.autoExecutionPolicy',
      settings.userSettings?.cascadeConfig?.plannerConfig?.toolConfig?.runCommand?.autoCommandConfig
        ?.autoExecutionPolicy,
    ],
    [
      'cascadeConfig.plannerConfig.toolConfig.runCommand.autoCommandConfig.autoExecutionPolicy',
      settings.cascadeConfig?.plannerConfig?.toolConfig?.runCommand?.autoCommandConfig?.autoExecutionPolicy,
    ],
  ];
  for (const [field, raw] of candidates) {
    const mode = permissionModeFromPreset(raw);
    if (mode) return { mode, field };
  }
  return { mode: '', field: '' };
}

export function resolvePermissionModeFromSettings(settings) {
  return resolveV2PermissionPreset(settings).mode || resolveLegacyAutoExecutionPolicy(settings).mode || '';
}

export function extractSummaryPermissionMode(summary) {
  if (!summary || typeof summary !== 'object') return '';
  const candidates = [
    summary.permissionMode,
    summary.annotations?.permissionPreset,
    summary.trajectoryMetadata?.annotations?.permissionPreset,
    summary.trajectoryMetadata?.permissionPreset,
  ];
  for (const raw of candidates) {
    const mode = permissionModeFromPreset(raw);
    if (mode) return mode;
  }
  return '';
}

export function extractProjectPermissionMode(project) {
  if (!project || typeof project !== 'object') return '';
  const settings = project.settings && typeof project.settings === 'object' ? project.settings : project;
  return (
    permissionModeFromPreset(settings.permissionPreset) ||
    permissionModeFromPreset(settings.permission_preset) ||
    permissionModeFromPreset(settings.autoExecutionPolicy) ||
    permissionModeFromPreset(settings.auto_execution_policy) ||
    ''
  );
}

function collectFileUris(value, out, depth = 0) {
  if (!value || depth > 5) return;
  if (typeof value === 'string') {
    const s = value.trim();
    if (/^file:\/\//i.test(s)) out.add(s);
    else if (s.startsWith('/') && !s.includes('\n')) out.add(`file://${encodeURI(s)}`);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectFileUris(item, out, depth + 1);
    return;
  }
  if (typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      if (k === 'settings' || k === 'permissionGrants' || k === 'permission_grants') continue;
      collectFileUris(v, out, depth + 1);
    }
  }
}

async function readUserConfigFile(homeDir) {
  if (!homeDir) return null;
  try {
    const text = await readFile(join(homeDir, '.gemini', 'config', 'config.json'), 'utf8');
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

export async function fetchWorkspacePermissionModes(router, homeDir = '') {
  const map = {};
  const addProject = (proj) => {
    const mode = extractProjectPermissionMode(proj);
    if (!mode) return;
    const uris = new Set();
    collectFileUris(proj?.projectResources ?? proj?.project_resources, uris);
    collectFileUris(proj?.environments, uris);
    collectFileUris(proj?.workspaceUri ?? proj?.workspace_uri ?? proj?.rootUri ?? proj?.rootPath, uris);
    for (const uri of uris) map[uri] = mode;
  };

  if (homeDir) {
    try {
      const projectsDir = join(homeDir, '.gemini', 'config', 'projects');
      const files = await readdir(projectsDir);
      for (const file of files) {
        if (!file.endsWith('.json')) continue;
        try {
          const data = JSON.parse(await readFile(join(projectsDir, file), 'utf8'));
          addProject(data);
        } catch {
          // ignore invalid project json
        }
      }
    } catch {
      // projects dir missing
    }
  }

  try {
    const listRes = await router.rpcAny('ListProjects', {});
    const ids = Array.isArray(listRes?.projectIds) ? listRes.projectIds.filter(Boolean) : [];
    if (ids.length > 0) {
      const readRes = await router.rpcAny('ReadProjects', { ids });
      for (const proj of Array.isArray(readRes?.projects) ? readRes.projects : []) {
        addProject(proj);
      }
    }
  } catch {
    // Non-fatal on older LS versions
  }

  return map;
}

export function extractPermissionModeFromPlannerConfig(plannerConfig) {
  if (!plannerConfig || typeof plannerConfig !== 'object') return '';
  const toolConfig = plannerConfig.toolConfig;
  if (!toolConfig || typeof toolConfig !== 'object') return '';
  return (
    permissionModeFromPreset(toolConfig.permissionConfig?.effectivePermissionPreset) ||
    permissionModeFromPreset(toolConfig.runCommand?.autoCommandConfig?.autoExecutionPolicy) ||
    ''
  );
}

export function extractPermissionModeFromCascadeConfig(cascadeConfig) {
  if (!cascadeConfig || typeof cascadeConfig !== 'object') return '';
  return extractPermissionModeFromPlannerConfig(cascadeConfig.plannerConfig);
}

export function extractPermissionModeFromExecutorMetadataList(list) {
  if (!Array.isArray(list) || list.length === 0) return { mode: '', field: '' };
  for (let i = list.length - 1; i >= 0; i--) {
    const entry = list[i];
    if (!entry || typeof entry !== 'object') continue;
    const overrideMode = extractPermissionModeFromCascadeConfig(entry.requestOverrideConfig);
    if (overrideMode) return { mode: overrideMode, field: 'requestOverrideConfig' };
    const cfgMode = extractPermissionModeFromCascadeConfig(entry.cascadeConfig);
    if (cfgMode) return { mode: cfgMode, field: 'cascadeConfig' };
  }
  return { mode: '', field: '' };
}

export function extractPermissionModeFromGeneratorMetadataList(list) {
  if (!Array.isArray(list) || list.length === 0) return { mode: '', field: '' };
  for (let i = list.length - 1; i >= 0; i--) {
    const entry = list[i];
    if (!entry || typeof entry !== 'object') continue;
    const mode = extractPermissionModeFromPlannerConfig(entry.plannerConfig);
    if (mode) return { mode, field: 'plannerConfig' };
  }
  return { mode: '', field: '' };
}

export function extractModelFromPlannerConfig(plannerConfig) {
  if (!plannerConfig || typeof plannerConfig !== 'object') return '';
  const planModel =
    typeof plannerConfig.planModel === 'string' && plannerConfig.planModel.trim()
      ? plannerConfig.planModel.trim()
      : '';
  const executionModel =
    typeof plannerConfig.planExecuteConfig?.executionModel === 'string' &&
    plannerConfig.planExecuteConfig.executionModel.trim()
      ? plannerConfig.planExecuteConfig.executionModel.trim()
      : '';
  const requested =
    typeof plannerConfig.requestedModel?.model === 'string' && plannerConfig.requestedModel.model.trim()
      ? plannerConfig.requestedModel.model.trim()
      : '';
  if (executionModel && (planModel || requested)) {
    return `orchestrator:${planModel || requested}`;
  }
  return requested || planModel;
}

export function extractModelFromExecutorMetadataList(list) {
  if (!Array.isArray(list) || list.length === 0) return { model: '', field: '' };
  for (let i = list.length - 1; i >= 0; i--) {
    const entry = list[i];
    if (!entry || typeof entry !== 'object') continue;
    const overrideModel = extractModelFromPlannerConfig(entry.requestOverrideConfig?.plannerConfig);
    if (overrideModel) return { model: overrideModel, field: 'requestOverrideConfig' };
    const cfgModel = extractModelFromPlannerConfig(entry.cascadeConfig?.plannerConfig);
    if (cfgModel) return { model: cfgModel, field: 'cascadeConfig' };
  }
  return { model: '', field: '' };
}

export function extractModelFromGeneratorMetadataList(list) {
  if (!Array.isArray(list) || list.length === 0) return { model: '', field: '' };
  for (let i = list.length - 1; i >= 0; i--) {
    const entry = list[i];
    if (!entry || typeof entry !== 'object') continue;
    const plannerModel = extractModelFromPlannerConfig(entry.plannerConfig);
    if (plannerModel) return { model: plannerModel, field: 'plannerConfig' };
    const chatModel =
      (typeof entry.chatModel?.model === 'string' && entry.chatModel.model.trim()) ||
      (typeof entry.chatModel?.modelOrAlias?.model === 'string' && entry.chatModel.modelOrAlias.model.trim()) ||
      (typeof entry.model === 'string' && entry.model.trim()) ||
      '';
    if (chatModel) return { model: chatModel, field: 'chatModel' };
  }
  return { model: '', field: '' };
}

function extractSummaryModel(summary) {
  if (!summary || typeof summary !== 'object') return '';
  const candidates = [
    summary.annotations?.model,
    summary.annotations?.requestedModel?.model,
    summary.trajectoryMetadata?.model,
    summary.trajectoryMetadata?.requestedModel?.model,
    summary.requestedModel?.model,
  ];
  for (const raw of candidates) {
    if (typeof raw === 'string' && raw.trim()) return raw.trim();
  }
  return '';
}

export async function fetchDefaultPermissionModeDetailed(router, homeDir = '') {
  const sources = {};
  const fetched = [];

  // Query Desktop UserSettings (`FetchUserInfo`) first, then disk `UserConfig`, then `GetPermissionSettings`.
  // Querying all primary sources (instead of short-circuiting before FetchUserInfo) avoids stale CLI/global
  // overrides masking Desktop App's `jetbox_state_pb.UserSettings.permission_preset`.
  const tryRpc = async (method, key) => {
    try {
      const raw = await router.rpcAny(method);
      fetched.push({ method, raw });
      const hit = resolveV2PermissionPreset(raw);
      if (hit.mode) sources[key] = { mode: hit.mode, field: hit.field, raw: hit.raw };
      return { raw, hit };
    } catch {
      return { raw: null, hit: { mode: '', field: '', raw: '' } };
    }
  };

  const [userInfoRes, permSettingsRes, configFile] = await Promise.all([
    tryRpc('FetchUserInfo', 'fetchUserInfo'),
    tryRpc('GetPermissionSettings', 'getPermissionSettings'),
    readUserConfigFile(homeDir),
  ]);

  const configHit = resolveV2PermissionPreset(configFile);
  if (configHit.mode) {
    sources.userConfigFile = { mode: configHit.mode, field: configHit.field, raw: configHit.raw };
  }

  // Pass 1: Permissions v2 AgentPermissionPreset priority:
  //   FetchUserInfo (Desktop App live UserSettings) > config.json (Desktop UserConfig) > GetPermissionSettings
  if (userInfoRes.hit.mode) {
    return {
      defaultPermissionMode: userInfoRes.hit.mode,
      source: `FetchUserInfo.${userInfoRes.hit.field}`,
      sources,
    };
  }
  if (configHit.mode) {
    return {
      defaultPermissionMode: configHit.mode,
      source: `userConfigFile.${configHit.field}`,
      sources,
    };
  }
  if (permSettingsRes.hit.mode) {
    return {
      defaultPermissionMode: permSettingsRes.hit.mode,
      source: `GetPermissionSettings.${permSettingsRes.hit.field}`,
      sources,
    };
  }

  // Pass 2: Legacy GetUserSettings / CascadeCommandsAutoExecution fallback (excluding deprecated ArtifactReviewMode)
  const legacyRes = await tryRpc('GetUserSettings', 'getUserSettings');
  if (legacyRes.hit.mode) {
    return {
      defaultPermissionMode: legacyRes.hit.mode,
      source: `GetUserSettings.${legacyRes.hit.field}`,
      sources,
    };
  }
  for (const { method, raw } of fetched) {
    const hit = resolveLegacyAutoExecutionPolicy(raw);
    if (hit.mode) {
      return {
        defaultPermissionMode: hit.mode,
        source: `${method}.${hit.field}`,
        sources,
      };
    }
  }
  if (configFile) {
    const legacyConfigHit = resolveLegacyAutoExecutionPolicy(configFile);
    if (legacyConfigHit.mode) {
      return {
        defaultPermissionMode: legacyConfigHit.mode,
        source: `userConfigFile.${legacyConfigHit.field}`,
        sources,
      };
    }
  }

  return { defaultPermissionMode: 'auto', source: 'fallback', sources };
}

export async function fetchDefaultPermissionMode(router, homeDir = '') {
  const { defaultPermissionMode } = await fetchDefaultPermissionModeDetailed(router, homeDir);
  return defaultPermissionMode;
}

/**
 * Resolve a single conversation's permission state from the Language Server:
 *   1. `GetAllCascadeTrajectories` -> `annotations.permissionPreset` (explicit per-conversation annotation)
 *   2. `GetCascadeTrajectoryExecutorMetadatas` (tail) -> `requestOverrideConfig` / `cascadeConfig`
 *   3. `GetCascadeTrajectoryGeneratorMetadata` (tail) -> `plannerConfig`
 *   4. Project default (`ReadProject`) -> `project.settings.permissionPreset`
 *   5. Global default (`GetPermissionSettings` / `FetchUserInfo` / `GetUserSettings`)
 */
export async function resolveConversationPermission(router, cascadeId, homeDir = '') {
  let summary = null;
  let ownerInstance;
  let projectId = '';
  let numExecutorMeta = 0;
  let numGeneratorMeta = 0;

  try {
    const trajRes = await router.resolveAndCall(
      'GetCascadeTrajectory',
      cascadeId,
      { cascadeId },
      undefined,
      true
    );
    ownerInstance = trajRes.instance;
    const traj = trajRes.data;
    numExecutorMeta = Number(traj?.numTotalExecutorMetadata || 0);
    numGeneratorMeta = Number(traj?.numTotalGeneratorMetadata || 0);
    projectId = traj?.trajectory?.metadata?.projectId || '';
  } catch {
    // Continue with summary lookup across instances
  }

  // 1. Check trajectory summary annotations (primary UI state for per-conversation permission)
  try {
    const summaryData = ownerInstance
      ? await router.rpc.call('GetAllCascadeTrajectories', {}, ownerInstance)
      : await router.rpcAny('GetAllCascadeTrajectories', {});
    summary = summaryData?.trajectorySummaries?.[cascadeId] || null;
    if (!projectId) {
      projectId = summary?.trajectoryMetadata?.projectId || summary?.annotations?.projectId || '';
    }
  } catch {
    // Non-fatal
  }

  let conversationMode = extractSummaryPermissionMode(summary);
  let source = conversationMode ? 'annotations.permissionPreset' : '';
  let conversationModel = extractSummaryModel(summary);
  let modelSource = conversationModel ? 'summary' : '';

  // 2. Tail ExecutorMetadata (records the actual cascadeConfig permission & model used by Desktop/Mobile turns)
  if (!conversationMode || !conversationModel) {
    try {
      const offset = numExecutorMeta > 0 ? Math.max(0, numExecutorMeta - 1) : 0;
      const execData = await router.rpcForConversation(
        'GetCascadeTrajectoryExecutorMetadatas',
        cascadeId,
        { cascadeId, executorMetadataOffset: offset },
        ownerInstance,
        true
      );
      const list = Array.isArray(execData?.executorMetadata)
        ? execData.executorMetadata
        : Array.isArray(execData?.executorMetadatas)
          ? execData.executorMetadatas
          : [];
      if (!conversationMode) {
        const hit = extractPermissionModeFromExecutorMetadataList(list);
        if (hit.mode) {
          conversationMode = hit.mode;
          source = `executorMetadata.${hit.field}`;
        }
      }
      if (!conversationModel) {
        const mHit = extractModelFromExecutorMetadataList(list);
        if (mHit.model) {
          conversationModel = mHit.model;
          modelSource = `executorMetadata.${mHit.field}`;
        }
      }
    } catch {
      // Non-fatal
    }
  }

  // 3. Fallback to latest GeneratorMetadata
  if (!conversationMode || !conversationModel) {
    try {
      const offset = numGeneratorMeta > 0 ? Math.max(0, numGeneratorMeta - 1) : 0;
      const genData = await router.rpcForConversation(
        'GetCascadeTrajectoryGeneratorMetadata',
        cascadeId,
        { cascadeId, generatorMetadataOffset: offset, includeMessages: false },
        ownerInstance,
        true
      );
      const list = Array.isArray(genData?.generatorMetadata) ? genData.generatorMetadata : [];
      if (!conversationMode) {
        const hit = extractPermissionModeFromGeneratorMetadataList(list);
        if (hit.mode) {
          conversationMode = hit.mode;
          source = `generatorMetadata.${hit.field}`;
        }
      }
      if (!conversationModel) {
        const mHit = extractModelFromGeneratorMetadataList(list);
        if (mHit.model) {
          conversationModel = mHit.model;
          modelSource = `generatorMetadata.${mHit.field}`;
        }
      }
    } catch {
      // Non-fatal
    }
  }

  // 4. Resolve effective default (project override > global default)
  let projectDefault = '';
  if (projectId) {
    try {
      const projRes = ownerInstance
        ? await router.rpc.call('ReadProject', { id: projectId }, ownerInstance)
        : await router.rpcAny('ReadProject', { id: projectId });
      projectDefault = extractProjectPermissionMode(projRes?.project);
    } catch {
      // Non-fatal
    }
  }

  const globalDefault = await fetchDefaultPermissionModeDetailed(router, homeDir);
  const defaultPermissionMode = projectDefault || globalDefault.defaultPermissionMode;
  const defaultSource = projectDefault ? 'project.settings.permissionPreset' : globalDefault.source;
  const effectivePermissionMode = conversationMode || defaultPermissionMode;

  return {
    permissionMode: conversationMode,
    effectivePermissionMode,
    defaultPermissionMode,
    source: source || defaultSource,
    defaultSource,
    ...(projectId ? { projectId } : {}),
    ...(conversationModel ? { model: conversationModel, modelSource } : {}),
  };
}
