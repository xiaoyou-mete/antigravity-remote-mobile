/**
 * Desktop-parity conversation visibility filtering, workspace/project folder
 * grouping, collapsible sections, and per-group / global `Show more` rendering.
 */
(() => {
  const AGLR = (window.AGLR = window.AGLR || {});
  const { SVG_ICONS } = AGLR;
  const { baseName, shortDirPath, formatRel, formatCompactRel } = AGLR.utils;
  const t = (key, vars) => {
    if (AGLR.i18n) return AGLR.i18n.t(key, vars);
    if (!vars) return key;
    return String(key).replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
  };

  const GROUP_PREVIEW_COUNT = 3;
  const GROUP_EXPAND_STEP = 10;
  const INITIAL_VISIBLE_GROUPS = 6;
  const OTHER_GROUP_NAME = '其他会话';

  function isWaitingSummary(summary) {
    return Boolean(
      summary?.waitingForUser === true ||
        (typeof summary?.status === 'string' && summary.status.includes('WAITING'))
    );
  }

  function getConversationIndicator(id, summary, unreadIds = null) {
    if (isWaitingSummary(summary)) return 'waiting';
    if (
      summary?.status === 'CASCADE_RUN_STATUS_RUNNING' ||
      (Array.isArray(summary?.activeSubagents) && summary.activeSubagents.length > 0)
    ) {
      return 'running';
    }
    if (unreadIds && typeof unreadIds.has === 'function' && unreadIds.has(id)) return 'unread';
    return 'idle';
  }

  function isVisibleConversation(id, summary, activeId = '') {
    if (!summary || typeof summary !== 'object') return false;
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
      return false;
    }
    const rootId = summary.rootConversationId || tm.rootConversationId || '';
    if (rootId && rootId !== id) return false;

    const title = typeof summary.summary === 'string' ? summary.summary.trim() : '';
    const running = summary.status === 'CASCADE_RUN_STATUS_RUNNING' || isWaitingSummary(summary);
    if (!title && !running && id !== activeId) return false;
    return true;
  }

  function extractSummaryProjectId(summary) {
    const raw =
      summary?.projectId ||
      summary?.trajectoryMetadata?.projectId ||
      summary?.annotations?.projectId ||
      '';
    const trimmed = typeof raw === 'string' ? raw.trim() : '';
    return trimmed && trimmed !== 'outside-of-project' ? trimmed : '';
  }

  function extractWorkspaceGroupName(summary) {
    if (summary?.projectName && String(summary.projectName).trim()) {
      return String(summary.projectName).trim();
    }
    const ws = Array.isArray(summary?.workspaces) ? summary.workspaces[0] : null;
    const uri = typeof ws?.workspaceFolderAbsoluteUri === 'string' ? ws.workspaceFolderAbsoluteUri : '';
    if (uri) {
      let decoded = uri;
      try {
        decoded = decodeURIComponent(uri);
      } catch {
        // keep raw
      }
      if (decoded.replace(/\\/g, '/').toLowerCase().includes('/.gemini/antigravity/playground/')) {
        return 'Antigravity Playground';
      }
    }
    const repo = typeof ws?.repository?.computedName === 'string' ? ws.repository.computedName.split('/').pop() : '';
    if (repo) return repo;
    if (uri) {
      const name = baseName(uri);
      if (name) return name;
    }
    return OTHER_GROUP_NAME;
  }

  function groupConversations(entries, unreadIds = null) {
    const map = new Map();
    for (const entry of Array.isArray(entries) ? entries : []) {
      const name = extractWorkspaceGroupName(entry.summary);
      let list = map.get(name);
      if (!list) {
        list = [];
        map.set(name, list);
      }
      list.push(entry);
    }

    const groups = [];
    for (const [name, list] of map.entries()) {
      list.sort((a, b) => {
        const aWait = isWaitingSummary(a.summary) ? 1 : 0;
        const bWait = isWaitingSummary(b.summary) ? 1 : 0;
        if (aWait !== bWait) return bWait - aWait;
        const aRun = a.summary?.status === 'CASCADE_RUN_STATUS_RUNNING' ? 1 : 0;
        const bRun = b.summary?.status === 'CASCADE_RUN_STATUS_RUNNING' ? 1 : 0;
        if (aRun !== bRun) return bRun - aRun;
        const aPin = a.summary?.pinned ? 1 : 0;
        const bPin = b.summary?.pinned ? 1 : 0;
        if (aPin !== bPin) return bPin - aPin;
        return Date.parse(b.summary?.lastModifiedTime || 0) - Date.parse(a.summary?.lastModifiedTime || 0);
      });
      const latestTs = list.reduce(
        (max, c) => Math.max(max, Date.parse(c.summary?.lastModifiedTime || 0) || 0),
        0
      );
      const workspaceUri =
        list.find((c) => typeof c.summary?.workspaces?.[0]?.workspaceFolderAbsoluteUri === 'string')?.summary
          ?.workspaces?.[0]?.workspaceFolderAbsoluteUri || '';
      const projectId = list.map((c) => extractSummaryProjectId(c.summary)).find(Boolean) || '';
      const hasWaiting = list.some((c) => isWaitingSummary(c.summary));
      const hasRunning = list.some((c) => c.summary?.status === 'CASCADE_RUN_STATUS_RUNNING' || isWaitingSummary(c.summary));
      const hasUnread = list.some((c) => getConversationIndicator(c.id, c.summary, unreadIds) === 'unread');
      groups.push({
        name,
        workspaceUri,
        projectId,
        items: list,
        hasWaiting,
        hasRunning,
        hasUnread,
        latestTs,
      });
    }

    groups.sort((a, b) => {
      if (a.name === OTHER_GROUP_NAME && b.name !== OTHER_GROUP_NAME) return 1;
      if (a.name !== OTHER_GROUP_NAME && b.name === OTHER_GROUP_NAME) return -1;
      if (a.hasWaiting !== b.hasWaiting) return a.hasWaiting ? -1 : 1;
      if (a.hasRunning !== b.hasRunning) return a.hasRunning ? -1 : 1;
      return b.latestTs - a.latestTs || a.name.localeCompare(b.name);
    });
    return groups;
  }

  function createSidebarRenderer({ state, $, esc }) {
    function renderStatusSlot(indicator, summary) {
      if (indicator === 'waiting') {
        return `<span class="conv-status-slot is-waiting" title="${esc(t('等待审批'))}" aria-label="${esc(t('等待审批'))}">${SVG_ICONS.waitingApproval}</span>`;
      }
      if (indicator === 'unread') {
        return `<span class="conv-status-slot is-unread" title="${esc(t('有新回复'))}" aria-label="${esc(t('有新回复'))}"><span class="conv-unread-dot"></span></span>`;
      }
      if (indicator === 'running') {
        return `<span class="conv-status-slot is-running" title="${esc(t('运行中'))}" aria-label="${esc(t('运行中'))}"><span class="conv-spinner"></span></span>`;
      }
      const compactTime = formatCompactRel ? formatCompactRel(summary.lastModifiedTime) : formatRel(summary.lastModifiedTime);
      return compactTime ? `<span class="conv-status-slot is-time"><span class="conv-time">${esc(compactTime)}</span></span>` : '';
    }

    function renderGroupCollapsedStatus(grp) {
      if (grp.hasWaiting) {
        return `<span class="ws-group-status is-waiting" title="${esc(t('等待审批'))}" aria-label="${esc(t('等待审批'))}">${SVG_ICONS.waitingApproval}</span>`;
      }
      if (grp.hasRunning) {
        return `<span class="ws-group-status is-running" title="${esc(t('运行中'))}" aria-label="${esc(t('运行中'))}"><span class="conv-spinner sm"></span></span>`;
      }
      if (grp.hasUnread) {
        return `<span class="ws-group-status is-unread" title="${esc(t('有新回复'))}" aria-label="${esc(t('有新回复'))}"><span class="conv-unread-dot sm"></span></span>`;
      }
      return '';
    }

    function renderConversationCard({ id, summary }) {
      const active = id === state.activeId;
      const indicator = getConversationIndicator(id, summary, state.unreadIds);
      const rawTitle = summary.summary || '';
      const title = !rawTitle || rawTitle === '新会话' || rawTitle === 'New chat' ? t('新会话') : rawTitle;
      const statusHtml = renderStatusSlot(indicator, summary);
      const stepCount = typeof summary.stepCount === 'number' && summary.stepCount > 0 ? summary.stepCount : 0;
      const rel = formatRel(summary.lastModifiedTime);

      const footParts = [];
      if (indicator === 'waiting') {
        footParts.push(`<span class="conv-wait-label">${esc(t('等待审批'))}</span>`);
      } else if (indicator === 'running') {
        footParts.push('<span class="conv-run-label">Working</span>');
      } else if (indicator === 'unread' && rel) {
        footParts.push(`<span>${esc(rel)}</span>`);
      }
      if (stepCount > 0) {
        if (footParts.length > 0) footParts.push('<span class="conv-meta-sep">·</span>');
        footParts.push(`<span>${esc(t('{count} 步', { count: stepCount }))}</span>`);
      }

      return `
        <div class="conv-item${active ? ' active' : ''}" data-conv-id="${esc(id)}" data-conv-status="${indicator}" role="listitem">
          <div class="conv-main">
            <div class="conv-top">
              ${summary.pinned ? `<span class="pin-ic" title="${esc(t('已置顶'))}">${SVG_ICONS.pin}</span>` : ''}
              <span class="conv-name">${esc(title)}</span>
              ${statusHtml}
            </div>
            ${footParts.length ? `<div class="conv-foot">${footParts.join('')}</div>` : ''}
          </div>
          <button type="button" class="conv-more" data-del-id="${esc(id)}" title="${esc(t('删除会话'))}" aria-label="${esc(t('删除会话'))}">${SVG_ICONS.trash}</button>
        </div>`;
    }

    function renderConversationList() {
      const listEl = $('conv-list');
      if (!listEl) return;
      const q = state.search.trim().toLowerCase();
      const isFiltering = Boolean(q || state.filter === 'running');
      const items = state.conversations.filter(({ id, summary }) => {
        if (state.filter === 'running' && summary.status !== 'CASCADE_RUN_STATUS_RUNNING' && !isWaitingSummary(summary)) {
          return false;
        }
        if (q) {
          const ws = extractWorkspaceGroupName(summary);
          const hay = `${summary.summary || ''} ${summary.projectName || ''} ${ws} ${id}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });

      if (!items.length) {
        listEl.innerHTML = `<div class="list-empty">${esc(t('暂无符合条件的会话'))}</div>`;
        return;
      }

      const allGroups = groupConversations(items, state.unreadIds);
      const visibleGroups =
        isFiltering || state.showAllGroups || allGroups.length <= INITIAL_VISIBLE_GROUPS
          ? allGroups
          : allGroups.slice(0, INITIAL_VISIBLE_GROUPS);
      const hiddenGroupsCount = allGroups.length - visibleGroups.length;

      const groupsHtml = visibleGroups
        .map((grp) => {
          const total = grp.items.length;
          const isCollapsed = !isFiltering && state.collapsedGroups.has(grp.name);
          let limit = isFiltering ? total : state.groupLimits.get(grp.name) || GROUP_PREVIEW_COUNT;
          if (!isCollapsed && state.activeId) {
            const activeIdx = grp.items.findIndex((c) => c.id === state.activeId);
            if (activeIdx >= limit) limit = activeIdx + 1;
          }
          const shownItems = isCollapsed ? [] : grp.items.slice(0, limit);
          const remaining = total - shownItems.length;
          const canCollapseBack = !isFiltering && total > GROUP_PREVIEW_COUNT && limit > GROUP_PREVIEW_COUNT;

          let moreHtml = '';
          if (!isCollapsed && !isFiltering && total > GROUP_PREVIEW_COUNT) {
            if (remaining > 0) {
              const nextStep = Math.min(remaining, GROUP_EXPAND_STEP);
              const label =
                remaining <= GROUP_EXPAND_STEP
                  ? `Show more (${remaining})`
                  : `Show more (+${nextStep} / ${total})`;
              moreHtml = `<button type="button" class="ws-show-more" data-group-more="${esc(grp.name)}">${esc(label)}</button>`;
            } else if (canCollapseBack) {
              moreHtml = `<button type="button" class="ws-show-more less" data-group-less="${esc(grp.name)}">Show less</button>`;
            }
          }

          const canQuickNew = grp.name !== OTHER_GROUP_NAME;
          const displayName = grp.name === OTHER_GROUP_NAME ? t('其他会话') : grp.name;
          const newTitle = t('在 {name} 新建会话', { name: displayName });
          return `
            <section class="ws-group${isCollapsed ? ' collapsed' : ''}" data-group-name="${esc(grp.name)}">
              <div class="ws-group-head-row">
                <button type="button" class="ws-group-head" data-group-toggle="${esc(grp.name)}" aria-expanded="${!isCollapsed}">
                  <span class="ws-group-chevron" aria-hidden="true">${SVG_ICONS.chevron}</span>
                  <span class="ws-group-ic" aria-hidden="true">${SVG_ICONS.folder}</span>
                  <span class="ws-group-name">${esc(displayName)}</span>
                  ${isCollapsed ? renderGroupCollapsedStatus(grp) : ''}
                  <span class="ws-group-count">${total}</span>
                </button>
                ${
                  canQuickNew
                    ? `<button type="button" class="ws-group-new" data-group-new-uri="${esc(grp.workspaceUri || '')}" data-group-new-name="${esc(grp.name)}" data-group-new-project-id="${esc(grp.projectId || '')}" title="${esc(newTitle)}" aria-label="${esc(newTitle)}">${SVG_ICONS.plus}</button>`
                    : ''
                }
              </div>
              ${
                !isCollapsed
                  ? `<div class="ws-group-items">${shownItems.map(renderConversationCard).join('')}${moreHtml}</div>`
                  : ''
              }
            </section>`;
        })
        .join('');

      let globalMoreHtml = '';
      if (!isFiltering && allGroups.length > INITIAL_VISIBLE_GROUPS) {
        if (hiddenGroupsCount > 0) {
          globalMoreHtml = `<button type="button" class="ws-groups-more" data-groups-more="1">Show more projects (${hiddenGroupsCount})</button>`;
        } else {
          globalMoreHtml = `<button type="button" class="ws-groups-more less" data-groups-more="0">Show less projects</button>`;
        }
      }

      listEl.innerHTML = `${groupsHtml}${globalMoreHtml}`;
    }

    return { renderConversationList };
  }

  function decodeWorkspacePath(uri) {
    const raw = String(uri || '').trim();
    if (!raw) return '';
    let decoded = raw;
    try {
      decoded = decodeURIComponent(raw);
    } catch {
      // keep raw
    }
    return decoded.replace(/^file:\/\//i, '').replace(/\/+$/, '');
  }

  function formatWorkspaceParentHint(fsPath) {
    const norm = String(fsPath || '').replace(/\\/g, '/').replace(/\/+$/, '');
    const idx = norm.lastIndexOf('/');
    if (idx <= 0) return '';
    const parent = norm.slice(0, idx).replace(/^\/Users\/[^/]+(?=\/|$)/, '~');
    const parts = parent.split('/').filter(Boolean);
    if (parts.length <= 3) return parent;
    return `…/${parts.slice(-2).join('/')}`;
  }

  function normalizeWorkspaceOptions(workspaceInfos, activeSummary = null) {
    const list = Array.isArray(workspaceInfos) ? workspaceInfos : [];
    const activeProjectId = extractSummaryProjectId(activeSummary);
    const activeUri =
      Array.isArray(activeSummary?.workspaces) && activeSummary.workspaces[0]?.workspaceFolderAbsoluteUri
        ? decodeWorkspacePath(activeSummary.workspaces[0].workspaceFolderAbsoluteUri)
        : '';

    const seen = new Map();
    for (const w of list) {
      const uri = typeof w === 'string' ? w : w?.workspaceUri;
      if (!uri || typeof uri !== 'string') continue;
      const fsPath = decodeWorkspacePath(uri);
      if (!fsPath) continue;
      const rawProjectId = typeof w === 'object' && typeof w?.projectId === 'string' ? w.projectId.trim() : '';
      const projectId = rawProjectId && rawProjectId !== 'outside-of-project' ? rawProjectId : '';
      const projectName = typeof w === 'object' && typeof w?.projectName === 'string' ? w.projectName.trim() : '';
      const dedupeKey = fsPath.toLowerCase();
      const existing = seen.get(dedupeKey);
      if (existing) {
        if (!existing.projectId && projectId) {
          existing.projectId = projectId;
          if (projectName && !existing.isPlayground) existing.name = projectName;
          if (activeProjectId && projectId === activeProjectId) existing.isCurrent = true;
        }
        continue;
      }

      const isPlayground = fsPath.replace(/\\/g, '/').toLowerCase().includes('/.gemini/antigravity/playground/');
      const name = isPlayground ? 'Antigravity Playground' : projectName || baseName(fsPath) || fsPath;
      const dirHint = isPlayground ? '~/.gemini/antigravity/playground' : formatWorkspaceParentHint(fsPath) || shortDirPath(uri);
      const isCurrent = Boolean(
        (activeProjectId && projectId && activeProjectId === projectId) ||
          (activeUri && dedupeKey === activeUri.toLowerCase())
      );
      seen.set(dedupeKey, {
        uri,
        fsPath,
        name,
        projectId,
        dirHint,
        isCurrent,
        isPlayground,
      });
    }

    const items = [...seen.values()];
    items.sort((a, b) => {
      if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1;
      if (a.isPlayground !== b.isPlayground) return a.isPlayground ? 1 : -1;
      return 0;
    });
    return items;
  }

  function createWorkspacePickerController({ state, $, esc }) {
    function getOptions() {
      return normalizeWorkspaceOptions(state.workspaces, state.activeSummary);
    }

    function syncTrigger() {
      const hiddenInput = $('new-conv-workspace');
      const labelEl = $('ws-trigger-label');
      const pathEl = $('ws-trigger-path');
      const uri = state.selectedWorkspaceUri || '';
      const projectId = state.selectedProjectId || '';
      if (hiddenInput) hiddenInput.value = uri;

      const opts = getOptions();
      const hit =
        (projectId ? opts.find((o) => o.projectId === projectId) : null) ||
        (uri ? opts.find((o) => o.uri === uri || o.fsPath.toLowerCase() === decodeWorkspacePath(uri).toLowerCase()) : null);
      if (hit && !state.selectedProjectId && hit.projectId) {
        state.selectedProjectId = hit.projectId;
      }
      if (labelEl) labelEl.textContent = hit ? hit.name : 'No project';
      if (pathEl) {
        const sub = hit ? hit.dirHint : '';
        pathEl.textContent = sub;
        pathEl.classList.toggle('hidden', !sub);
      }
    }

    function renderPopover() {
      const listEl = $('workspace-popover-list');
      const searchWrap = $('ws-picker-search-wrap');
      if (!listEl) return;

      const opts = getOptions();
      if (searchWrap) searchWrap.classList.toggle('hidden', opts.length < 6);

      const q = (state.workspaceSearch || '').trim().toLowerCase();
      const filtered = q
        ? opts.filter((o) => `${o.name} ${o.dirHint} ${o.fsPath}`.toLowerCase().includes(q))
        : opts;

      const selectedUri = state.selectedWorkspaceUri || '';
      const selectedProjectId = state.selectedProjectId || '';
      const isNoProjectSelected = selectedUri === '' && selectedProjectId === '';
      const defaultRow =
        !q || 'no project 无项目 不绑定工作区 unbound'.includes(q)
          ? `<button type="button" class="ws-pick-row${isNoProjectSelected ? ' active' : ''}" data-pick-ws="" data-pick-project-id="" role="option" aria-selected="${isNoProjectSelected}">
               <span class="ws-pick-ic">${SVG_ICONS.spark}</span>
               <span class="ws-pick-text">
                 <span class="ws-pick-name">No project</span>
                 <span class="ws-pick-path">${esc(t('不绑定工作区，直接开始对话'))}</span>
               </span>
               ${isNoProjectSelected ? '<span class="model-check">✓</span>' : ''}
             </button>`
          : '';

      const rows = filtered
        .map((o) => {
          const isSel =
            selectedProjectId && o.projectId ? o.projectId === selectedProjectId : Boolean(selectedUri && o.uri === selectedUri);
          return `
            <button type="button" class="ws-pick-row${isSel ? ' active' : ''}" data-pick-ws="${esc(o.uri)}" data-pick-project-id="${esc(o.projectId || '')}" role="option" aria-selected="${isSel}">
              <span class="ws-pick-ic">${SVG_ICONS.folder}</span>
              <span class="ws-pick-text">
                <span class="ws-pick-title-row">
                  <span class="ws-pick-name">${esc(o.name)}</span>
                  ${o.isCurrent ? `<span class="model-rec-badge">${esc(t('当前'))}</span>` : ''}
                </span>
                ${o.dirHint ? `<span class="ws-pick-path">${esc(o.dirHint)}</span>` : ''}
              </span>
              ${isSel ? '<span class="model-check">✓</span>' : ''}
            </button>`;
        })
        .join('');

      listEl.innerHTML = defaultRow + rows || `<div class="list-empty" style="padding:16px 8px">${esc(t('无匹配工作区'))}</div>`;
    }

    function close() {
      state.workspaceMenuOpen = false;
      state.workspaceSearch = '';
      const inp = $('ws-picker-search');
      if (inp) inp.value = '';
      $('workspace-popover')?.classList.add('hidden');
      $('btn-workspace-picker')?.setAttribute('aria-expanded', 'false');
    }

    function open() {
      state.workspaceMenuOpen = true;
      renderPopover();
      $('workspace-popover')?.classList.remove('hidden');
      $('btn-workspace-picker')?.setAttribute('aria-expanded', 'true');
    }

    function toggle() {
      if (state.workspaceMenuOpen) close();
      else open();
    }

    function select(uri, projectId = '') {
      state.selectedWorkspaceUri = uri || '';
      if (!uri && !projectId) {
        state.selectedProjectId = '';
      } else if (projectId) {
        state.selectedProjectId = projectId;
      } else {
        const opts = getOptions();
        const want = decodeWorkspacePath(uri).toLowerCase();
        const hit = opts.find((o) => o.uri === uri || o.fsPath.toLowerCase() === want);
        state.selectedProjectId = hit?.projectId || '';
      }
      syncTrigger();
      close();
    }

    function selectByUriOrName(uri, name, projectId = '') {
      const opts = getOptions();
      if (projectId) {
        const byProject = opts.find((o) => o.projectId === projectId);
        if (byProject) {
          select(byProject.uri, byProject.projectId);
          return;
        }
      }
      if (uri) {
        const want = decodeWorkspacePath(uri).toLowerCase();
        const exact = opts.find((o) => o.fsPath.toLowerCase() === want);
        select(exact ? exact.uri : uri, projectId || exact?.projectId || '');
        return;
      }
      if (name) {
        const byName = opts.find((o) => o.name.toLowerCase() === String(name).toLowerCase());
        if (byName) {
          select(byName.uri, projectId || byName.projectId || '');
          return;
        }
      }
      select('', '');
    }

    return { syncTrigger, renderPopover, open, close, toggle, select, selectByUriOrName };
  }

  AGLR.sidebar = {
    GROUP_PREVIEW_COUNT,
    GROUP_EXPAND_STEP,
    INITIAL_VISIBLE_GROUPS,
    isWaitingSummary,
    getConversationIndicator,
    isVisibleConversation,
    extractWorkspaceGroupName,
    groupConversations,
    normalizeWorkspaceOptions,
    createWorkspacePickerController,
    createSidebarRenderer,
  };
})();
