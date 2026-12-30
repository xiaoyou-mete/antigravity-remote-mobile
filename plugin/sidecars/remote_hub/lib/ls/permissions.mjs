/**
 * Antigravity Language Server permission preset & toolConfig helpers.
 *
 * Maps mobile UI permission modes (`review` / `auto` / `turbo`) to:
 * - `exa.codeium_common_pb.AgentPermissionPreset` (used in `ConversationAnnotations`,
 *   `GetPermissionSettings`, `FetchUserInfo`, and `CascadeToolConfig.permissionConfig`)
 * - `CascadeToolConfig` (`permissionConfig`, `runCommand`, and legacy `notifyUser`)
 * - `UpdateConversationAnnotations` payloads for syncing with Antigravity Desktop.
 */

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
  if (!settings || typeof settings !== 'object') return { mode: '', field: '' };
  const candidates = [
    ['globalPreset', settings.globalPreset],
    ['permissionPreset', settings.permissionPreset],
    ['userSettings.permissionPreset', settings.userSettings?.permissionPreset],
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
    if (mode) return { mode, field };
  }
  return { mode: '', field: '' };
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
    permissionModeFromPreset(settings.autoExecutionPolicy) ||
    ''
  );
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

export async function fetchDefaultPermissionModeDetailed(router) {
  const methods = ['GetPermissionSettings', 'FetchUserInfo', 'GetUserSettings'];
  const fetched = [];

  // Pass 1: Permissions v2 AgentPermissionPreset only (never confuse deprecated ArtifactReviewMode)
  for (const method of methods) {
    try {
      const raw = await router.rpcAny(method);
      fetched.push({ method, raw });
      const hit = resolveV2PermissionPreset(raw);
      if (hit.mode) {
        return { defaultPermissionMode: hit.mode, source: `${method}.${hit.field}` };
      }
    } catch {
      // Try next RPC method for compatibility across LS versions
    }
  }

  // Pass 2: Legacy CascadeCommandsAutoExecution fallback (excluding deprecated ArtifactReviewMode)
  for (const { method, raw } of fetched) {
    const hit = resolveLegacyAutoExecutionPolicy(raw);
    if (hit.mode) {
      return { defaultPermissionMode: hit.mode, source: `${method}.${hit.field}` };
    }
  }

  return { defaultPermissionMode: 'auto', source: 'fallback' };
}

export async function fetchDefaultPermissionMode(router) {
  const { defaultPermissionMode } = await fetchDefaultPermissionModeDetailed(router);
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
export async function resolveConversationPermission(router, cascadeId) {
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

  // 2. Fallback to latest ExecutorMetadata (records the actual cascadeConfig used by Desktop/Mobile turns)
  if (!conversationMode) {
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
      const hit = extractPermissionModeFromExecutorMetadataList(list);
      if (hit.mode) {
        conversationMode = hit.mode;
        source = `executorMetadata.${hit.field}`;
      }
    } catch {
      // Non-fatal
    }
  }

  // 3. Fallback to latest GeneratorMetadata
  if (!conversationMode) {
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
      const hit = extractPermissionModeFromGeneratorMetadataList(list);
      if (hit.mode) {
        conversationMode = hit.mode;
        source = `generatorMetadata.${hit.field}`;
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

  const globalDefault = await fetchDefaultPermissionModeDetailed(router);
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
  };
}
