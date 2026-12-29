/**
 * Desktop-parity conversation visibility filtering, workspace/project folder
 * grouping, collapsible sections, and per-group / global `Show more` rendering.
 */
(() => {
  const AGLR = (window.AGLR = window.AGLR || {});
  const { SVG_ICONS } = AGLR;
  const { baseName, shortDirPath, formatRel } = AGLR.utils;
  const t = (key, vars) => {
    if (AGLR.i18n) return AGLR.i18n.t(key, vars);
    if (!vars) return key;
    return String(key).replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
  };

  const GROUP_PREVIEW_COUNT = 3;
  const GROUP_EXPAND_STEP = 10;
  const INITIAL_VISIBLE_GROUPS = 6;
  const OTHER_GROUP_NAME = '其他会话';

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
    const running = summary.status === 'CASCADE_RUN_STATUS_RUNNING';
    if (!title && !running && id !== activeId) return false;
    return true;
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

  function groupConversations(entries) {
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
      groups.push({
        name,
        workspaceUri,
        items: list,
        hasRunning: list.some((c) => c.summary?.status === 'CASCADE_RUN_STATUS_RUNNING'),
        latestTs,
      });
    }

    groups.sort((a, b) => {
      if (a.name === OTHER_GROUP_NAME && b.name !== OTHER_GROUP_NAME) return 1;
      if (a.name !== OTHER_GROUP_NAME && b.name === OTHER_GROUP_NAME) return -1;
      if (a.hasRunning !== b.hasRunning) return a.hasRunning ? -1 : 1;
      return b.latestTs - a.latestTs || a.name.localeCompare(b.name);
    });
    return groups;
  }

  function createSidebarRenderer({ state, $, esc }) {
    function renderConversationCard({ id, summary }) {
      const active = id === state.activeId;
      const running = summary.status === 'CASCADE_RUN_STATUS_RUNNING';
      const rawTitle = summary.summary || '';
      const title = !rawTitle || rawTitle === '新会话' || rawTitle === 'New chat' ? t('新会话') : rawTitle;
      const rel = formatRel(summary.lastModifiedTime);
      return `
        <div class="conv-item${active ? ' active' : ''}" data-conv-id="${esc(id)}" role="listitem">
          <div class="conv-main">
            <div class="conv-top">
              ${running ? '<span class="run-dot"></span>' : ''}
              ${summary.pinned ? `<span class="pin-ic" title="${esc(t('已置顶'))}">${SVG_ICONS.pin}</span>` : ''}
              <span class="conv-name">${esc(title)}</span>
            </div>
            <div class="conv-foot">
              ${running ? '<span class="conv-run-label">Working</span>' : rel ? `<span>${esc(rel)}</span>` : ''}
              ${typeof summary.stepCount === 'number' && summary.stepCount > 0 ? `<span class="conv-meta-sep">·</span><span>${esc(t('{count} 步', { count: summary.stepCount }))}</span>` : ''}
            </div>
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
        if (state.filter === 'running' && summary.status !== 'CASCADE_RUN_STATUS_RUNNING') return false;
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

      const allGroups = groupConversations(items);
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
                  ${isCollapsed && grp.hasRunning ? '<span class="run-dot"></span>' : ''}
                  <span class="ws-group-count">${total}</span>
                </button>
                ${
                  canQuickNew
                    ? `<button type="button" class="ws-group-new" data-group-new-uri="${esc(grp.workspaceUri || '')}" data-group-new-name="${esc(grp.name)}" title="${esc(newTitle)}" aria-label="${esc(newTitle)}">${SVG_ICONS.plus}</button>`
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
      const dedupeKey = fsPath.toLowerCase();
      if (seen.has(dedupeKey)) continue;

      const isPlayground = fsPath.replace(/\\/g, '/').toLowerCase().includes('/.gemini/antigravity/playground/');
      const name = isPlayground ? 'Antigravity Playground' : baseName(fsPath) || fsPath;
      const dirHint = isPlayground ? '~/.gemini/antigravity/playground' : formatWorkspaceParentHint(fsPath) || shortDirPath(uri);
      seen.set(dedupeKey, {
        uri,
        fsPath,
        name,
        dirHint,
        isCurrent: Boolean(activeUri && dedupeKey === activeUri.toLowerCase()),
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
      if (hiddenInput) hiddenInput.value = uri;

      const opts = getOptions();
      const hit = uri ? opts.find((o) => o.uri === uri) : null;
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
      const defaultRow =
        !q || 'no project 无项目 不绑定工作区 unbound'.includes(q)
          ? `<button type="button" class="ws-pick-row${selectedUri === '' ? ' active' : ''}" data-pick-ws="" role="option" aria-selected="${selectedUri === ''}">
               <span class="ws-pick-ic">${SVG_ICONS.spark}</span>
               <span class="ws-pick-text">
                 <span class="ws-pick-name">No project</span>
                 <span class="ws-pick-path">${esc(t('不绑定工作区，直接开始对话'))}</span>
               </span>
               ${selectedUri === '' ? '<span class="model-check">✓</span>' : ''}
             </button>`
          : '';

      const rows = filtered
        .map((o) => {
          const isSel = o.uri === selectedUri;
          return `
            <button type="button" class="ws-pick-row${isSel ? ' active' : ''}" data-pick-ws="${esc(o.uri)}" role="option" aria-selected="${isSel}">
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

    function select(uri) {
      state.selectedWorkspaceUri = uri || '';
      syncTrigger();
      close();
    }

    function selectByUriOrName(uri, name) {
      const opts = getOptions();
      if (uri) {
        const want = decodeWorkspacePath(uri).toLowerCase();
        const exact = opts.find((o) => o.fsPath.toLowerCase() === want);
        select(exact ? exact.uri : uri);
        return;
      }
      if (name) {
        const byName = opts.find((o) => o.name.toLowerCase() === String(name).toLowerCase());
        if (byName) {
          select(byName.uri);
          return;
        }
      }
      select('');
    }

    return { syncTrigger, renderPopover, open, close, toggle, select, selectByUriOrName };
  }

  AGLR.sidebar = {
    GROUP_PREVIEW_COUNT,
    GROUP_EXPAND_STEP,
    INITIAL_VISIBLE_GROUPS,
    isVisibleConversation,
    extractWorkspaceGroupName,
    groupConversations,
    normalizeWorkspaceOptions,
    createWorkspacePickerController,
    createSidebarRenderer,
  };
})();
