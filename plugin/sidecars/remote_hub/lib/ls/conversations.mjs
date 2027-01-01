/**
 * Language Server conversation, workspace, quota, and paginated step queries.
 *
 * Bridges official `ConversationService/ListConversations` when available for
 * Desktop-identical conversation filtering & titles, and falls back to filtered
 * `GetAllCascadeTrajectories` + disk `.pb` warm-up.
 */
import {
  conversationDirsForAppDataDirs,
  extractConversationWorkspaces,
  findProjectForWorkspaceUri,
  getMetadata,
  getPrimaryWorkspaceUri,
  getProjectNameMap,
  isRealProjectId,
  normalizeProjectRecord,
  normalizeWorkspaceUriKey,
  readDiskProjects,
  scanDiskConversations,
  withNormalizedConversationWorkspaces,
} from './metadata.mjs';
import {
  buildUpdateConversationPermissionRequest,
  extractProjectPermissionMode,
  extractSummaryPermissionMode,
  normalizePermissionMode,
} from './permissions.mjs';
import { RPCError, MAX_SKIP, isRecoverableStepError, oversizedStepOffset, placeholderStep } from './rpc.mjs';
import { findNextValidOffset, normalizeWorkspaceId, servesAllProjects, uriToWorkspaceId } from './routing.mjs';

export const MAX_STEPS_LIMIT = 500;
export const MAX_TOTAL_CONVERSATIONS = 100;
export const RUNNING_STATUS = 'CASCADE_RUN_STATUS_RUNNING';
export const WAITING_STEP_STATUS = 'CORTEX_STEP_STATUS_WAITING';
const WAITING_PROBE_TAIL = 20;
const MAX_WAITING_PROBES = 10;

function isWaitingRunStatus(status) {
  return typeof status === 'string' && status.includes('WAITING');
}

export function isActiveRunStatus(status) {
  return status === RUNNING_STATUS || isWaitingRunStatus(status);
}

export function extractSubagentParentIds(id, summary) {
  if (!summary || typeof summary !== 'object') return [];
  const tm = summary.trajectoryMetadata && typeof summary.trajectoryMetadata === 'object' ? summary.trajectoryMetadata : {};
  const md = summary.metadata && typeof summary.metadata === 'object' ? summary.metadata : {};
  const ids = new Set();
  for (const candidate of [
    summary.parentConversationId,
    summary.parentCascadeId,
    summary.parentTrajectoryId,
    tm.parentConversationId,
    tm.parentCascadeId,
    tm.parentTrajectoryId,
    md.parentConversationId,
    md.parentCascadeId,
    md.parentTrajectoryId,
    summary.rootConversationId,
    tm.rootConversationId,
    md.rootConversationId,
  ]) {
    if (typeof candidate === 'string' && candidate.trim() && candidate.trim() !== id) {
      ids.add(candidate.trim());
    }
  }
  return [...ids];
}

export function summarizeActiveSubagent(id, summary) {
  const tm = summary?.trajectoryMetadata && typeof summary.trajectoryMetadata === 'object' ? summary.trajectoryMetadata : {};
  const title = String(summary?.summary || summary?.annotations?.title || '').trim();
  const typeName = String(
    summary?.subagentType ||
      tm.subagentType ||
      tm.typeName ||
      tm.agentType ||
      tm.subagentTypeName ||
      ''
  ).trim();
  const role = String(summary?.subagentRole || tm.subagentRole || tm.role || title || '').trim();
  const isBrowser = Boolean(
    summary?.isBrowserSubagent === true ||
      tm.isBrowserSubagent === true ||
      /browser/i.test(typeName) ||
      /browser|浏览器/i.test(role) ||
      /browser|浏览器/i.test(title)
  );
  return {
    id,
    role: role || title,
    title,
    typeName,
    isBrowser,
    status: summary?.status || RUNNING_STATUS,
  };
}

function collectActiveSubagentsByParent(summariesMap, csConversations = null) {
  const byParent = new Map();
  const record = (parentId, entry) => {
    if (!parentId || !entry?.id) return;
    let list = byParent.get(parentId);
    if (!list) {
      list = [];
      byParent.set(parentId, list);
    }
    if (!list.some((x) => x.id === entry.id)) list.push(entry);
  };

  for (const [id, summary] of Object.entries(summariesMap || {})) {
    if (!summary || typeof summary !== 'object') continue;
    if (!isActiveRunStatus(summary.status)) continue;
    const parentIds = extractSubagentParentIds(id, summary);
    if (parentIds.length === 0) continue;
    const info = summarizeActiveSubagent(id, summary);
    for (const pid of parentIds) record(pid, info);
  }

  if (Array.isArray(csConversations)) {
    for (const conv of csConversations) {
      const id = conv?.id;
      if (!id) continue;
      const st = conv.state || {};
      const status = st.runState === 'RUN_STATE_RUNNING' ? RUNNING_STATUS : '';
      if (!isActiveRunStatus(status)) continue;
      const md = conv.metadata || {};
      const ann = conv.annotations || {};
      const synthetic = {
        summary: (ann.title && ann.title.trim()) || (st.summary && st.summary.trim()) || '',
        status,
        metadata: md,
      };
      const parentIds = extractSubagentParentIds(id, synthetic);
      if (parentIds.length === 0) continue;
      const info = summarizeActiveSubagent(id, synthetic);
      for (const pid of parentIds) record(pid, info);
    }
  }

  return byParent;
}

function attachActiveSubagents(finalMerged, activeSubagentsByParent) {
  if (!activeSubagentsByParent || activeSubagentsByParent.size === 0) return;
  for (const [id, entry] of Object.entries(finalMerged || {})) {
    if (!entry || typeof entry !== 'object') continue;
    const active = activeSubagentsByParent.get(id);
    if (!active || active.length === 0) continue;
    const next = { ...entry, activeSubagents: active };
    if (next.status === 'CASCADE_RUN_STATUS_IDLE' || next.status === 'CASCADE_RUN_STATUS_UNLOADED') {
      next.status = RUNNING_STATUS;
    }
    if (active.some((s) => isWaitingRunStatus(s.status))) {
      next.waitingForUser = true;
    }
    finalMerged[id] = next;
  }
}

function hasWaitingStep(steps) {
  return Array.isArray(steps) && steps.some((step) => step && step.status === WAITING_STEP_STATUS);
}

function parseConversationTime(value) {
  if (typeof value === 'number') return value;
  if (typeof value !== 'string') return 0;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? 0 : parsed;
}

/**
 * Detect trajectories that Antigravity Desktop App hides from the sidebar:
 * agent-started subagent child conversations, archived conversations, and
 * idle internal trajectories that never received a title/summary.
 */
export function isHiddenTrajectorySummary(id, summary) {
  if (!summary || typeof summary !== 'object') return true;
  const tm = summary.trajectoryMetadata && typeof summary.trajectoryMetadata === 'object' ? summary.trajectoryMetadata : {};
  if (
    summary.isSubagent === true ||
    tm.isSubagent === true ||
    summary.archived === true ||
    tm.archived === true ||
    Boolean(summary.parentConversationId) ||
    Boolean(summary.parentCascadeId) ||
    Boolean(summary.parentTrajectoryId) ||
    Boolean(tm.parentConversationId) ||
    Boolean(tm.parentCascadeId) ||
    Boolean(tm.parentTrajectoryId)
  ) {
    return true;
  }
  const rootId = summary.rootConversationId || tm.rootConversationId || '';
  if (rootId && rootId !== id) return true;

  const title = typeof summary.summary === 'string' ? summary.summary.trim() : '';
  const running = summary.status === RUNNING_STATUS || isWaitingRunStatus(summary.status);
  if (!title && !running) return true;
  return false;
}

export function createConversationHandlers({
  router,
  bridge,
  homeDir,
  logger,
  signals,
  messageTracker,
  conversationPermissionCache = null,
}) {
  const warmedAt = new Map();
  const WARM_TTL_MS = 60_000;
  let listInFlight = null;
  const instances = async () => router.discovery.getInstances(false);

  /**
   * Touch disk-only conversations on every LS so they get loaded from their
   * `.pb` file via a cheap out-of-range `GetCascadeTrajectorySteps` call.
   */
  function warmUpDiskConversations(ids, lsInstances) {
    const now = Date.now();
    const pending = ids.filter((id) => {
      const t = warmedAt.get(id);
      return !t || now - t > WARM_TTL_MS;
    });
    if (pending.length === 0) return;
    for (const id of pending) warmedAt.set(id, now);

    const CONCURRENCY = 10;
    void (async () => {
      let failed = 0;
      for (let i = 0; i < pending.length; i += CONCURRENCY) {
        await Promise.allSettled(
          pending.slice(i, i + CONCURRENCY).map(async (cascadeId) => {
            for (const inst of lsInstances) {
              try {
                await router.rpc.call('GetCascadeTrajectorySteps', { cascadeId, stepOffset: 999999 }, inst);
                return;
              } catch {
                // Try the next LS instance
              }
            }
            failed++;
          })
        );
      }
      if (failed > 0) logger.warn?.(`[ls-api] warm-up: ${failed} conversation(s) could not be loaded`);
    })();
  }

  async function probeWaitingForUser(cascadeId, summary) {
    if (!summary || summary._diskOnly) return false;
    if (summary.waitingForUser === true || isWaitingRunStatus(summary.status)) return true;

    const total = typeof summary.stepCount === 'number' && summary.stepCount > 0 ? summary.stepCount : 0;
    let offset = total > 0 ? Math.max(0, total - WAITING_PROBE_TAIL) : 0;

    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const data = await router.rpcForConversation(
          'GetCascadeTrajectorySteps',
          cascadeId,
          { cascadeId, stepOffset: offset },
          undefined,
          true
        );
        return hasWaitingStep(data?.steps);
      } catch (err) {
        const badOffset = oversizedStepOffset(err);
        if (badOffset >= 0 && badOffset + 1 > offset && (total === 0 || badOffset + 1 < total)) {
          offset = badOffset + 1;
          continue;
        }
        return false;
      }
    }
    return false;
  }

  async function enrichWaitingStates(summariesMap) {
    const targets = Object.entries(summariesMap)
      .filter(
        ([, summary]) =>
          summary && !summary._diskOnly && (summary.status === RUNNING_STATUS || isWaitingRunStatus(summary.status))
      )
      .sort((a, b) => parseConversationTime(b[1].lastModifiedTime) - parseConversationTime(a[1].lastModifiedTime))
      .slice(0, MAX_WAITING_PROBES);

    if (targets.length === 0) return;

    await Promise.allSettled(
      targets.map(async ([id, summary]) => {
        summary.waitingForUser = await probeWaitingForUser(id, summary);
      })
    );
  }

  async function loadAllProjects() {
    const byId = new Map();
    const [diskProjects, rpcProjects] = await Promise.all([
      readDiskProjects(homeDir).catch(() => []),
      (async () => {
        try {
          const listRes = await router.rpcAny('ListProjects', {});
          const ids = Array.isArray(listRes?.projectIds)
            ? listRes.projectIds.filter((id) => isRealProjectId(id))
            : [];
          if (ids.length === 0) return [];
          const readRes = await router.rpcAny('ReadProjects', { ids });
          return (Array.isArray(readRes?.projects) ? readRes.projects : [])
            .map((p) => normalizeProjectRecord(p))
            .filter(Boolean);
        } catch {
          return [];
        }
      })(),
    ]);

    for (const proj of diskProjects) byId.set(proj.id, proj);
    for (const proj of rpcProjects) {
      const prev = byId.get(proj.id);
      byId.set(proj.id, {
        ...prev,
        ...proj,
        name: proj.name || prev?.name || '',
        workspaceUris: proj.workspaceUris.length > 0 ? proj.workspaceUris : prev?.workspaceUris || [],
        primaryWorkspaceUri: proj.primaryWorkspaceUri || prev?.primaryWorkspaceUri || '',
      });
    }
    return [...byId.values()];
  }

  async function fetchProjectDetailsMap(projectIds) {
    const permMap = new Map();
    const nameMap = new Map();
    const ids = [...new Set(projectIds.filter((id) => isRealProjectId(id)).map((id) => id.trim()))];
    if (ids.length === 0) return { permMap, nameMap };
    try {
      const res = await router.rpcAny('ReadProjects', { ids });
      for (const proj of Array.isArray(res?.projects) ? res.projects : []) {
        const id = isRealProjectId(proj?.id) ? proj.id.trim() : '';
        if (!id) continue;
        const mode = extractProjectPermissionMode(proj);
        if (mode) permMap.set(id, mode);
        const normalized = normalizeProjectRecord(proj);
        if (normalized?.name) nameMap.set(id, normalized.name);
      }
    } catch {
      // Older LS versions may not expose ReadProjects
    }
    return { permMap, nameMap };
  }

  async function listConversations() {
    if (listInFlight) return listInFlight;
    listInFlight = computeListConversations().finally(() => {
      listInFlight = null;
    });
    return listInFlight;
  }

  async function computeListConversations() {
    const csPromise = bridge?.hasConversationServiceConfig?.()
      ? bridge.callConversationService('ListConversations', {
          pageSize: MAX_TOTAL_CONVERSATIONS,
          includeArchived: false,
        })
      : Promise.resolve({ ok: false });

    const [projectNameMap, lsInstances, csRes] = await Promise.all([
      getProjectNameMap(homeDir),
      instances(),
      csPromise,
    ]);
    const merged = {};
    const knownWsIds = new Set(
      lsInstances.map((i) => i.workspaceId).filter(Boolean).map((id) => normalizeWorkspaceId(id))
    );

    await Promise.allSettled(
      lsInstances.map(async (inst) => {
        try {
          const data = await router.rpc.call('GetAllCascadeTrajectories', {}, inst);
          for (const [id, rawSummary] of Object.entries(data.trajectorySummaries ?? {})) {
            const summary = withNormalizedConversationWorkspaces(rawSummary);
            summary.permissionSynced = true;
            const permissionMode = extractSummaryPermissionMode(summary);
            if (permissionMode) {
              summary.permissionMode = permissionMode;
              conversationPermissionCache?.set(id, permissionMode);
            } else {
              const cachedMode = conversationPermissionCache?.get(id);
              if (cachedMode) summary.permissionMode = cachedMode;
            }
            const rawProjectId = summary.trajectoryMetadata?.projectId || summary.annotations?.projectId;
            const projectId = isRealProjectId(rawProjectId) ? rawProjectId.trim() : '';
            if (projectId) summary.projectId = projectId;
            const projectName = projectId ? projectNameMap.get(projectId) : undefined;
            if (projectName) summary.projectName = projectName;

            const wsUri = getPrimaryWorkspaceUri(summary);
            if (wsUri) router.conversationAffinity.set(id, uriToWorkspaceId(wsUri));

            if (!servesAllProjects(inst) && wsUri && !knownWsIds.has(normalizeWorkspaceId(uriToWorkspaceId(wsUri)))) {
              continue;
            }

            const existing = merged[id];
            if (!existing || (summary.stepCount ?? 0) > (existing.stepCount ?? -1)) merged[id] = summary;
          }
        } catch {
          // Skip unreachable instances
        }
      })
    );

    // Preferred path (exact Desktop App parity): official ConversationService/ListConversations
    if (csRes?.ok && Array.isArray(csRes.data?.conversations)) {
      const finalMerged = {};
      const diskOnlyIds = [];
      for (const conv of csRes.data.conversations.slice(0, MAX_TOTAL_CONVERSATIONS)) {
        const id = conv?.id;
        if (!id) continue;
        const md = conv.metadata || {};
        const ann = conv.annotations || {};
        const st = conv.state || {};
        if (ann.archived || md.parentConversationId || (md.rootConversationId && md.rootConversationId !== id)) {
          continue;
        }
        const existing = merged[id];
        const title = (ann.title && ann.title.trim()) || existing?.summary || (st.summary && st.summary.trim()) || '';
        const rawProjectId =
          md.projectId || existing?.projectId || existing?.trajectoryMetadata?.projectId || existing?.annotations?.projectId;
        const projectId = isRealProjectId(rawProjectId) ? rawProjectId.trim() : '';
        const projectName =
          existing?.projectName || (projectId ? projectNameMap.get(projectId) : undefined);

        if (existing) {
          finalMerged[id] = {
            ...existing,
            summary: title,
            ...(projectId ? { projectId } : {}),
            ...(projectName ? { projectName } : {}),
            ...(st.updateTime && !existing.lastModifiedTime ? { lastModifiedTime: st.updateTime } : {}),
            pinned: Boolean(ann.pinned),
            starred: Boolean(ann.starred),
          };
        } else {
          let workspaces = [];
          const wsId = router.conversationAffinity.get(id);
          if (wsId?.startsWith('file_')) {
            workspaces = [{ workspaceFolderAbsoluteUri: wsId.replace(/^file_/, 'file:///').replace(/_/g, '/') }];
          }
          finalMerged[id] = {
            summary: title,
            stepCount: 0,
            status: st.runState === 'RUN_STATE_RUNNING' ? RUNNING_STATUS : 'CASCADE_RUN_STATUS_UNLOADED',
            lastModifiedTime: st.updateTime || md.createTime || '',
            createdTime: md.createTime || '',
            trajectoryId: '',
            workspaces,
            ...(projectId ? { projectId } : {}),
            ...(projectName ? { projectName } : {}),
            pinned: Boolean(ann.pinned),
            starred: Boolean(ann.starred),
            _diskOnly: true,
          };
          diskOnlyIds.push(id);
        }
      }
      if (diskOnlyIds.length > 0 && lsInstances.length > 0) warmUpDiskConversations(diskOnlyIds, lsInstances);
      const projectIds = [];
      for (const conv of csRes.data.conversations.slice(0, MAX_TOTAL_CONVERSATIONS)) {
        const pid =
          finalMerged[conv?.id]?.projectId ||
          conv?.metadata?.projectId ||
          merged[conv?.id]?.trajectoryMetadata?.projectId ||
          merged[conv?.id]?.annotations?.projectId;
        if (isRealProjectId(pid)) projectIds.push(pid.trim());
      }
      const { permMap: projectPermMap, nameMap: rpcProjectNameMap } = await fetchProjectDetailsMap(projectIds);
      if (projectPermMap.size > 0 || rpcProjectNameMap.size > 0) {
        for (const conv of csRes.data.conversations.slice(0, MAX_TOTAL_CONVERSATIONS)) {
          const entry = finalMerged[conv?.id];
          if (!entry) continue;
          const rawPid =
            entry.projectId || conv?.metadata?.projectId || entry.trajectoryMetadata?.projectId || entry.annotations?.projectId;
          const pid = isRealProjectId(rawPid) ? rawPid.trim() : '';
          if (!pid) continue;
          const projectDefault = projectPermMap.get(pid);
          if (projectDefault) entry.defaultPermissionMode = projectDefault;
          if (!entry.projectName && rpcProjectNameMap.has(pid)) {
            entry.projectName = rpcProjectNameMap.get(pid);
          }
        }
      }
      await enrichWaitingStates(finalMerged);
      attachActiveSubagents(finalMerged, collectActiveSubagentsByParent(merged, csRes.data.conversations));
      return { trajectorySummaries: finalMerged, lsCount: lsInstances.length };
    }

    // Fallback path when ConversationService is unavailable
    const dirs = conversationDirsForAppDataDirs(lsInstances.map((inst) => inst.appDataDir), homeDir);
    const diskIds = dirs.length > 0 ? await scanDiskConversations(dirs, homeDir) : [];

    const candidates = Object.entries(merged)
      .filter(([id, summary]) => !isHiddenTrajectorySummary(id, summary))
      .map(([id, summary]) => ({
        id,
        modifiedAt: parseConversationTime(summary.lastModifiedTime),
        summary,
      }));
    for (const diskId of diskIds) {
      if (merged[diskId.id]) continue;
      let workspaces = [];
      const wsId = router.conversationAffinity.get(diskId.id);
      if (wsId?.startsWith('file_')) {
        workspaces = [{ workspaceFolderAbsoluteUri: wsId.replace(/^file_/, 'file:///').replace(/_/g, '/') }];
      }
      candidates.push({
        id: diskId.id,
        modifiedAt: parseConversationTime(diskId.mtime),
        summary: {
          summary: `${diskId.id.slice(0, 8)}…`,
          stepCount: 0,
          status: 'CASCADE_RUN_STATUS_UNLOADED',
          lastModifiedTime: diskId.mtime,
          createdTime: diskId.mtime,
          trajectoryId: '',
          workspaces,
          _diskOnly: true,
        },
      });
    }
    candidates.sort((a, b) => b.modifiedAt - a.modifiedAt || a.id.localeCompare(b.id));

    const finalMerged = {};
    const diskOnlyIds = [];
    for (const candidate of candidates.slice(0, MAX_TOTAL_CONVERSATIONS)) {
      finalMerged[candidate.id] = candidate.summary;
      if (candidate.summary._diskOnly) diskOnlyIds.push(candidate.id);
    }
    if (diskOnlyIds.length > 0 && lsInstances.length > 0) warmUpDiskConversations(diskOnlyIds, lsInstances);
    const projectIds = Object.values(finalMerged)
      .map((s) => s?.projectId || s?.trajectoryMetadata?.projectId || s?.annotations?.projectId)
      .filter((id) => isRealProjectId(id));
    const { permMap: projectPermMap, nameMap: rpcProjectNameMap } = await fetchProjectDetailsMap(projectIds);
    if (projectPermMap.size > 0 || rpcProjectNameMap.size > 0) {
      for (const entry of Object.values(finalMerged)) {
        const rawPid = entry?.projectId || entry?.trajectoryMetadata?.projectId || entry?.annotations?.projectId;
        const pid = isRealProjectId(rawPid) ? rawPid.trim() : '';
        if (!pid) continue;
        const projectDefault = projectPermMap.get(pid);
        if (projectDefault) entry.defaultPermissionMode = projectDefault;
        if (!entry.projectName && rpcProjectNameMap.has(pid)) {
          entry.projectName = rpcProjectNameMap.get(pid);
        }
      }
    }
    await enrichWaitingStates(finalMerged);
    attachActiveSubagents(finalMerged, collectActiveSubagentsByParent(merged));

    return { trajectorySummaries: finalMerged, lsCount: lsInstances.length };
  }

  /**
   * Per-account quota buckets (5-hour and weekly windows) for every model group
   * via `RetrieveUserQuotaSummary`.
   */
  async function getQuotaSummary() {
    const result = await router.rpcAny('RetrieveUserQuotaSummary');
    const response = result?.response ?? result ?? {};
    const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
    const str = (v) => (typeof v === 'string' ? v : '');

    const groups = (Array.isArray(response.groups) ? response.groups : []).map((g) => ({
      displayName: str(g?.displayName),
      description: str(g?.description),
      buckets: (Array.isArray(g?.buckets) ? g.buckets : []).map((b) => ({
        bucketId: str(b?.bucketId),
        displayName: str(b?.displayName),
        description: str(b?.description),
        window: str(b?.window),
        remainingFraction: num(b?.remainingFraction),
        resetTime: str(b?.resetTime),
        disabled: b?.disabled === true,
      })),
    }));

    return {
      groups,
      description: str(response.description),
      fetchedAt: new Date().toISOString(),
    };
  }

  async function listWorkspaces() {
    const [lsInstances, projects] = await Promise.all([instances(), loadAllProjects()]);
    const workspaceByKey = new Map();
    let homeDirPath = '';
    let homeDirUri = '';

    const upsertWorkspace = (info) => {
      const workspaceUri = typeof info?.workspaceUri === 'string' ? info.workspaceUri.trim() : '';
      const key = normalizeWorkspaceUriKey(workspaceUri);
      if (!workspaceUri || !key) return;
      const existing = workspaceByKey.get(key);
      if (!existing) {
        workspaceByKey.set(key, { ...info, workspaceUri });
        return;
      }
      workspaceByKey.set(key, {
        ...existing,
        ...info,
        workspaceUri: existing.workspaceUri || workspaceUri,
        ...(existing.gitRootUri || info.gitRootUri ? { gitRootUri: existing.gitRootUri || info.gitRootUri } : {}),
        ...(existing.projectId || info.projectId ? { projectId: existing.projectId || info.projectId } : {}),
        ...(existing.projectName || info.projectName ? { projectName: existing.projectName || info.projectName } : {}),
        ...(existing.workspaceUris || info.workspaceUris
          ? { workspaceUris: existing.workspaceUris || info.workspaceUris }
          : {}),
      });
    };

    await Promise.allSettled(
      lsInstances.map(async (inst) => {
        try {
          const data = await router.rpc.call('GetWorkspaceInfos', {}, inst);
          if (data.homeDirPath) homeDirPath = data.homeDirPath;
          if (data.homeDirUri) homeDirUri = data.homeDirUri;
          for (const info of data.workspaceInfos ?? []) upsertWorkspace(info);
        } catch {
          // Skip unreachable instances
        }
      })
    );

    for (const proj of projects) {
      if (!proj.primaryWorkspaceUri) continue;
      upsertWorkspace({
        workspaceUri: proj.primaryWorkspaceUri,
        projectId: proj.id,
        ...(proj.name ? { projectName: proj.name } : {}),
        ...(proj.workspaceUris.length > 1 ? { workspaceUris: proj.workspaceUris } : {}),
      });
    }

    await Promise.allSettled(
      lsInstances.map(async (inst) => {
        try {
          const data = await router.rpc.call('GetAllCascadeTrajectories', {}, inst);
          for (const summary of Object.values(data.trajectorySummaries ?? {})) {
            for (const workspace of extractConversationWorkspaces(summary)) {
              const workspaceUri = workspace.workspaceFolderAbsoluteUri;
              if (!workspaceUri) continue;
              const matchedProject = findProjectForWorkspaceUri(projects, workspaceUri);
              upsertWorkspace({
                workspaceUri,
                ...(workspace.gitRootAbsoluteUri ? { gitRootUri: workspace.gitRootAbsoluteUri } : {}),
                ...(matchedProject ? { projectId: matchedProject.id } : {}),
                ...(matchedProject?.name ? { projectName: matchedProject.name } : {}),
                ...(matchedProject?.workspaceUris?.length > 1 ? { workspaceUris: matchedProject.workspaceUris } : {}),
              });
            }
          }
        } catch {
          // Summaries unavailable
        }
      })
    );

    return { homeDirPath, homeDirUri, workspaceInfos: [...workspaceByKey.values()] };
  }

  async function tryCreateViaConversationService(csPayload, targetInstance) {
    const attempt = async (payload) => {
      if (bridge?.hasConversationServiceConfig?.()) {
        const res = await bridge.callConversationService('CreateConversation', payload);
        if (res?.ok && res.data?.conversation?.id) return res.data.conversation;
        if (res?.status === 400 && payload.model) return { _retryWithoutModel: true };
        return null;
      }
      if (targetInstance && typeof router.rpc.callConversationService === 'function') {
        try {
          const data = await router.rpc.callConversationService('CreateConversation', payload, targetInstance);
          if (data?.conversation?.id) return data.conversation;
        } catch (err) {
          if (err instanceof RPCError && err.code === 'invalid_argument' && payload.model) {
            return { _retryWithoutModel: true };
          }
          // Fall back to StartCascade on LS versions without ConversationService
        }
      }
      return null;
    };

    let conv = await attempt(csPayload);
    if (conv?._retryWithoutModel) {
      const { model: _ignored, ...withoutModel } = csPayload;
      conv = await attempt(withoutModel);
    }
    return conv && conv.id ? conv : null;
  }

  async function createConversation(body) {
    const safeBody = body && typeof body === 'object' ? body : {};
    const {
      noProject,
      projectId: rawProjectId,
      model: rawModel,
      permissionMode: rawPermissionMode,
      fileAccessGranted: rawFileAccessGranted,
      ...rpcBody
    } = safeBody;
    const explicitNoProject = noProject === true;
    const permissionMode = normalizePermissionMode(rawPermissionMode);
    const fileAccessGranted =
      typeof rawFileAccessGranted === 'boolean'
        ? rawFileAccessGranted
        : permissionMode === 'turbo';
    const metadata = getMetadata(fileAccessGranted);
    const csModel = typeof rawModel === 'string' && rawModel.trim() ? rawModel.trim() : '';
    const workspaceUris = explicitNoProject
      ? []
      : Array.isArray(rpcBody.workspaceUris)
        ? rpcBody.workspaceUris.filter((uri) => typeof uri === 'string' && uri.length > 0)
        : [];
    let workspaceUri = explicitNoProject
      ? undefined
      : typeof rpcBody.workspaceFolderAbsoluteUri === 'string' && rpcBody.workspaceFolderAbsoluteUri.trim()
        ? rpcBody.workspaceFolderAbsoluteUri.trim()
        : workspaceUris[0];
    const [lsInstances, projects] = await Promise.all([
      instances(),
      explicitNoProject ? Promise.resolve([]) : loadAllProjects(),
    ]);

    if (lsInstances.length === 0) {
      throw new RPCError('No running Language Server found.', 'unavailable');
    }

    let resolvedProjectId = !explicitNoProject && isRealProjectId(rawProjectId) ? rawProjectId.trim() : '';
    let resolvedProject = resolvedProjectId ? projects.find((p) => p.id === resolvedProjectId) || null : null;
    if (!explicitNoProject && !resolvedProject && workspaceUri) {
      resolvedProject = findProjectForWorkspaceUri(projects, workspaceUri);
      if (resolvedProject) resolvedProjectId = resolvedProject.id;
    }
    if (!explicitNoProject && !workspaceUri && resolvedProject?.primaryWorkspaceUri) {
      workspaceUri = resolvedProject.primaryWorkspaceUri;
    }

    const pickHubInstance = () =>
      lsInstances.find((i) => i.source === 'env' && servesAllProjects(i)) ??
      lsInstances.find(servesAllProjects) ??
      lsInstances[0];

    let targetInstance;
    if (explicitNoProject) {
      targetInstance = pickHubInstance();
    } else if (workspaceUri) {
      const wsId = normalizeWorkspaceId(uriToWorkspaceId(workspaceUri));
      targetInstance =
        lsInstances.find((i) => i.workspaceId && normalizeWorkspaceId(i.workspaceId) === wsId) ?? undefined;
      const hubs = lsInstances.filter(servesAllProjects);
      targetInstance ??=
        hubs.length === 1
          ? hubs[0]
          : resolvedProjectId && (bridge?.hasConversationServiceConfig?.() || hubs.length > 0)
            ? pickHubInstance()
            : undefined;
      if (!targetInstance) {
        throw new RPCError(
          'No Language Server found for this workspace. Open the project in Antigravity first.',
          'unavailable'
        );
      }
    } else if (resolvedProjectId) {
      targetInstance = pickHubInstance();
    } else {
      targetInstance = lsInstances[0];
      const urisById = new Map();
      await Promise.allSettled(
        lsInstances.map(async (inst) => {
          try {
            const data = await router.rpc.call('GetWorkspaceInfos', {}, inst);
            for (const info of data.workspaceInfos ?? []) {
              if (info.workspaceUri) {
                urisById.set(normalizeWorkspaceId(uriToWorkspaceId(info.workspaceUri)), info.workspaceUri);
              }
            }
          } catch {
            // Fall back to conversation summaries below
          }
        })
      );
      if (urisById.size !== 1) {
        await Promise.allSettled(
          lsInstances.map(async (inst) => {
            try {
              const data = await router.rpc.call('GetAllCascadeTrajectories', {}, inst);
              for (const summary of Object.values(data.trajectorySummaries ?? {})) {
                for (const workspace of extractConversationWorkspaces(summary)) {
                  urisById.set(
                    normalizeWorkspaceId(uriToWorkspaceId(workspace.workspaceFolderAbsoluteUri)),
                    workspace.workspaceFolderAbsoluteUri
                  );
                }
              }
            } catch {
              // Keep whatever GetWorkspaceInfos found
            }
          })
        );
      }
      workspaceUri = urisById.size === 1 ? [...urisById.values()][0] : undefined;
      if (workspaceUri && !resolvedProjectId) {
        resolvedProject = findProjectForWorkspaceUri(projects, workspaceUri);
        if (resolvedProject) resolvedProjectId = resolvedProject.id;
      }
    }

    const startWorkspaceUris =
      workspaceUris.length > 0
        ? workspaceUris
        : resolvedProject?.workspaceUris?.length > 0
          ? resolvedProject.workspaceUris
          : workspaceUri
            ? [workspaceUri]
            : [];

    let data = null;
    if (explicitNoProject || resolvedProjectId) {
      const csPayload = {
        ...(!explicitNoProject && resolvedProjectId ? { projectId: resolvedProjectId } : {}),
        ...(csModel ? { model: csModel } : {}),
      };
      const csTarget = servesAllProjects(targetInstance) ? targetInstance : pickHubInstance();
      const createdConv = await tryCreateViaConversationService(csPayload, csTarget);
      if (createdConv?.id) {
        targetInstance = csTarget;
        data = {
          cascadeId: createdConv.id,
          ...(isRealProjectId(createdConv.metadata?.projectId)
            ? { projectId: createdConv.metadata.projectId }
            : resolvedProjectId
              ? { projectId: resolvedProjectId }
              : {}),
          ...(!explicitNoProject && startWorkspaceUris.length > 0 ? { workspaceUris: startWorkspaceUris } : {}),
        };
      }
    }

    if (!data) {
      const startPayload = {
        ...rpcBody,
        metadata,
        source: typeof rpcBody.source === 'string' ? rpcBody.source : 'CORTEX_TRAJECTORY_SOURCE_CASCADE_CLIENT',
      };
      if (explicitNoProject) {
        delete startPayload.workspaceFolderAbsoluteUri;
        delete startPayload.workspaceUris;
      } else {
        if (workspaceUri) startPayload.workspaceFolderAbsoluteUri = workspaceUri;
        if (startWorkspaceUris.length > 0) startPayload.workspaceUris = startWorkspaceUris;
      }
      data = await router.rpc.call('StartCascade', startPayload, targetInstance);
    }

    const newId = data?.cascadeId;
    if (newId) {
      if (explicitNoProject) {
        router.conversationInstanceAffinity.set(newId, targetInstance);
      } else {
        if (workspaceUri) router.conversationAffinity.set(newId, uriToWorkspaceId(workspaceUri));
        else if (targetInstance.workspaceId) router.conversationAffinity.set(newId, targetInstance.workspaceId);
        if (servesAllProjects(targetInstance)) router.conversationInstanceAffinity.set(newId, targetInstance);
      }
      if (permissionMode) {
        conversationPermissionCache?.set(newId, permissionMode);
        const updatePayload = buildUpdateConversationPermissionRequest(newId, permissionMode);
        if (updatePayload) {
          try {
            await router.rpc.call('UpdateConversationAnnotations', updatePayload, targetInstance);
          } catch (err) {
            logger.warn?.(`[ls-api] UpdateConversationAnnotations after create failed: ${err?.message || err}`);
          }
        }
      }
      signals.emit('activate', newId);
      signals.emit('conversations_dirty', newId);
    }
    return { status: 201, data };
  }

  /** Read a page of steps, skipping steps the LS cannot serialize. */
  async function readSteps(cascadeId, query) {
    const offset = parseInt(query.get('offset') ?? '0', 10) || 0;
    const limitParam = query.get('limit');
    let limit = limitParam ? parseInt(limitParam, 10) : undefined;
    if (limitParam && (Number.isNaN(limit) || limit <= 0)) limit = 100;
    if (limit !== undefined) limit = Math.min(limit, MAX_STEPS_LIMIT);

    let resolvedOffset = offset;
    let stepCount;
    let pinnedInstance;
    const steps = [];

    if (query.get('tail')) {
      const sc = await router.getStepCount(cascadeId, undefined, true);
      pinnedInstance = sc.instance;
      if (sc.count > 0) {
        stepCount = sc.count;
        const tailSize = Math.min(parseInt(query.get('tail'), 10) || 100, MAX_STEPS_LIMIT);
        resolvedOffset = Math.max(0, stepCount - tailSize);
      } else {
        resolvedOffset = 0;
        if (sc.instance) stepCount = 0;
      }
    }

    let currentOffset = resolvedOffset;
    const targetCount = Math.min(limit ?? (stepCount ? stepCount - resolvedOffset : 100), MAX_STEPS_LIMIT);
    let consecutiveSkips = 0;

    const pushPlaceholders = (count, reason) => {
      const placeholderCount = Math.max(0, Math.min(count, targetCount - steps.length, MAX_SKIP - consecutiveSkips));
      for (let s = 0; s < placeholderCount; s++) steps.push(placeholderStep(reason));
    };

    while (steps.length < targetCount) {
      try {
        const data = await router.rpcForConversation(
          'GetCascadeTrajectorySteps',
          cascadeId,
          { cascadeId, stepOffset: currentOffset },
          pinnedInstance,
          true
        );
        const chunk = data.steps ?? [];
        if (chunk.length === 0) break;
        steps.push(...chunk);
        currentOffset += chunk.length;
        consecutiveSkips = 0;
      } catch (fetchErr) {
        const badOffset = oversizedStepOffset(fetchErr);
        if (badOffset >= 0) {
          const skipCount = badOffset - currentOffset + 1;
          pushPlaceholders(skipCount, 'Language Server: step exceeds 4MB protobuf limit');
          currentOffset = badOffset + 1;
          consecutiveSkips += skipCount;
        } else if (isRecoverableStepError(fetchErr)) {
          if (stepCount === undefined) {
            const sc = await router.getStepCount(cascadeId, undefined, true);
            stepCount = sc.count;
            pinnedInstance ??= sc.instance;
          }
          const nextValid = await findNextValidOffset(router, cascadeId, currentOffset + 1, stepCount, pinnedInstance);
          const skipCount = nextValid - currentOffset;
          pushPlaceholders(skipCount, 'Language Server: invalid UTF-8 in step data');
          currentOffset = nextValid;
          consecutiveSkips += skipCount;
        } else {
          throw fetchErr;
        }
        if (consecutiveSkips >= MAX_SKIP) break;
      }
    }

    return {
      steps: messageTracker.annotateSteps(cascadeId, resolvedOffset, steps.slice(0, targetCount)),
      offset: resolvedOffset,
      ...(stepCount !== undefined ? { stepCount } : {}),
    };
  }

  return {
    listConversations,
    getQuotaSummary,
    listWorkspaces,
    createConversation,
    readSteps,
  };
}
