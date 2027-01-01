/**
 * Antigravity LAN Remote Mobile Controller.
 *
 * Orchestrates modular components (`icons.js`, `models.js`,
 * `diff.js`, `sidebar.js`, `stream.js`), WebSocket delta
 * sync, Official Remote Control smart composer controls, and remote approvals.
 */
(() => {
  const $ = (id) => document.getElementById(id);
  const esc = window.escHtml;
  const renderMd = window.renderMarkdown;
  const AGLR = window.AGLR;
  const t = (key, vars) => {
    if (AGLR.i18n) return AGLR.i18n.t(key, vars);
    if (!vars) return key;
    return String(key).replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
  };
  const { SVG_ICONS } = AGLR;
  const { baseName } = AGLR.utils;
  const { createModelController } = AGLR.models;
  const {
    GROUP_PREVIEW_COUNT,
    GROUP_EXPAND_STEP,
    isWaitingSummary,
    getConversationIndicator,
    isVisibleConversation,
    createWorkspacePickerController,
    createSidebarRenderer,
  } = AGLR.sidebar;
  const {
    getFilePermissionRequest,
    getAskQuestionRequest,
    buildApprovalModel,
    stepSource,
    approvalKey,
    mergeWsStepsDelta,
    createStreamController,
  } = AGLR.stream;
  const { composeOutgoingPayload, createContextController } = AGLR.context;

  const PAGE_SIZE = 100;
  const THEME_KEY = 'aglr_theme';
  const MODEL_KEY = 'aglr_model';
  const MODEL_MAP_KEY = 'aglr_model_by_conv';
  const PERM_MODE_MAP_KEY = 'aglr_perm_mode_by_conv';
  const COMPOSER_DRAFT_MAP_KEY = 'aglr_composer_drafts';
  const MAX_PERM_MODE_ENTRIES = 200;
  const MAX_COMPOSER_DRAFT_ENTRIES = 100;
  const PERMISSION_OPTIONS = [
    {
      id: 'review',
      icon: 'permReview',
      titleKey: '请求审查',
      descKey: '在沙箱中运行命令；执行敏感操作前先询问。',
    },
    {
      id: 'auto',
      icon: 'permAuto',
      titleKey: '自动',
      descKey: '自动决定是否运行命令。',
    },
    {
      id: 'turbo',
      icon: 'permTurbo',
      titleKey: '极速',
      descKey: '无限制运行所有命令。',
    },
  ];
  const COLLAPSED_GROUPS_KEY = 'aglr_collapsed_groups';
  const FEEDBACK_KEY = 'aglr_msg_feedback';
  const SEEN_CONV_KEY = 'aglr_conv_seen';
  const UNREAD_CONV_KEY = 'aglr_conv_unread';
  const SESSION_STORAGE_KEY = 'aglr_session_token';
  const MAX_FEEDBACK_ENTRIES = 200;
  const MAX_SEEN_ENTRIES = 200;
  const MAX_UNREAD_ENTRIES = 100;

  function getSavedSession() {
    try {
      return String(localStorage.getItem(SESSION_STORAGE_KEY) || '').trim();
    } catch {
      return '';
    }
  }

  function saveSession(token) {
    if (!token) return;
    try {
      localStorage.setItem(SESSION_STORAGE_KEY, token);
    } catch {
      // ignore storage errors
    }
  }

  function clearSavedSession() {
    try {
      if (typeof localStorage.removeItem === 'function') {
        localStorage.removeItem(SESSION_STORAGE_KEY);
      } else {
        localStorage.setItem(SESSION_STORAGE_KEY, '');
      }
    } catch {
      // ignore storage errors
    }
  }

  // Absorb ?session=... fallback and ?c=<cascadeId> deep-link, then clean URL bar
  let initialDeepLinkConvId = '';
  try {
    if (typeof location !== 'undefined' && location?.search) {
      const sp = new URLSearchParams(location.search);
      let urlChanged = false;
      const urlSession = (sp.get('session') || '').trim();
      if (urlSession) {
        saveSession(urlSession);
        sp.delete('session');
        urlChanged = true;
      }
      const deepConv = (sp.get('c') || '').trim();
      if (deepConv) {
        initialDeepLinkConvId = deepConv;
        sp.delete('c');
        urlChanged = true;
      }
      if (urlChanged) {
        const nextSearch = sp.toString();
        const nextUrl = (location.pathname || '/') + (nextSearch ? `?${nextSearch}` : '') + (location.hash || '');
        if (typeof history !== 'undefined' && typeof history.replaceState === 'function') {
          history.replaceState(null, '', nextUrl);
        }
      }
    }
  } catch {
    // ignore URL cleanup errors
  }

  function loadFeedbackMap() {
    try {
      const raw = JSON.parse(localStorage.getItem(FEEDBACK_KEY) || '{}');
      const map = new Map();
      if (raw && typeof raw === 'object') {
        for (const [k, v] of Object.entries(raw)) {
          if (v === 'up' || v === 'down') map.set(k, v);
        }
      }
      return map;
    } catch {
      return new Map();
    }
  }

  function saveFeedbackMap(map) {
    try {
      const entries = [...map.entries()].slice(-MAX_FEEDBACK_ENTRIES);
      localStorage.setItem(FEEDBACK_KEY, JSON.stringify(Object.fromEntries(entries)));
    } catch {
      // ignore storage quota errors
    }
  }

  function loadCollapsedGroups() {
    try {
      const raw = JSON.parse(localStorage.getItem(COLLAPSED_GROUPS_KEY) || '[]');
      return new Set(Array.isArray(raw) ? raw.filter((x) => typeof x === 'string') : []);
    } catch {
      return new Set();
    }
  }

  function saveCollapsedGroups(set) {
    try {
      localStorage.setItem(COLLAPSED_GROUPS_KEY, JSON.stringify([...set]));
    } catch {
      // ignore storage quota errors
    }
  }

  function loadSeenMap() {
    try {
      const raw = JSON.parse(localStorage.getItem(SEEN_CONV_KEY) || '{}');
      const map = new Map();
      if (raw && typeof raw === 'object') {
        for (const [id, entry] of Object.entries(raw)) {
          if (!id || !entry || typeof entry !== 'object') continue;
          const ts = Number(entry.ts || 0);
          const steps = Number(entry.steps || 0);
          if (Number.isFinite(ts) && Number.isFinite(steps)) {
            map.set(id, { ts, steps });
          }
        }
      }
      return map;
    } catch {
      return new Map();
    }
  }

  function saveSeenMap(map) {
    try {
      const entries = [...map.entries()].slice(-MAX_SEEN_ENTRIES);
      localStorage.setItem(SEEN_CONV_KEY, JSON.stringify(Object.fromEntries(entries)));
    } catch {
      // ignore storage quota errors
    }
  }

  function loadUnreadSet() {
    try {
      const raw = JSON.parse(localStorage.getItem(UNREAD_CONV_KEY) || '[]');
      return new Set(Array.isArray(raw) ? raw.filter((x) => typeof x === 'string' && x) : []);
    } catch {
      return new Set();
    }
  }

  function saveUnreadSet(set) {
    try {
      const items = [...set].slice(-MAX_UNREAD_ENTRIES);
      localStorage.setItem(UNREAD_CONV_KEY, JSON.stringify(items));
    } catch {
      // ignore storage quota errors
    }
  }

  function normalizePermissionMode(raw) {
    const v = String(raw || '').trim().toLowerCase();
    return v === 'review' || v === 'auto' || v === 'turbo' ? v : '';
  }

  function permissionModeFromPreset(raw) {
    if (typeof raw === 'number' && Number.isInteger(raw)) {
      if (raw === 3) return 'turbo';
      if (raw === 6) return 'auto';
      if (raw === 1 || raw === 2 || raw === 4) return 'review';
      return '';
    }
    if (typeof raw !== 'string') return '';
    const direct = normalizePermissionMode(raw);
    if (direct) return direct;
    const upper = raw.trim().toUpperCase();
    if (!upper || upper.includes('UNSPECIFIED') || upper === 'NONE' || upper.endsWith('_NONE')) return '';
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

  function extractSummaryPermissionMode(summary) {
    if (!summary || typeof summary !== 'object') return '';
    return (
      permissionModeFromPreset(summary.permissionMode) ||
      permissionModeFromPreset(summary.annotations?.permissionPreset) ||
      permissionModeFromPreset(summary.trajectoryMetadata?.annotations?.permissionPreset) ||
      ''
    );
  }

  function loadModelByConvMap() {
    try {
      const parsed = JSON.parse(localStorage.getItem(MODEL_MAP_KEY) || '{}');
      const map = new Map();
      if (parsed && typeof parsed === 'object') {
        for (const [id, model] of Object.entries(parsed)) {
          if (id && typeof model === 'string' && model.trim()) {
            map.set(id, model.trim());
          }
        }
      }
      return map;
    } catch {
      return new Map();
    }
  }

  function saveModelByConvMap(map) {
    try {
      const entries = [...map.entries()].slice(-200);
      localStorage.setItem(MODEL_MAP_KEY, JSON.stringify(Object.fromEntries(entries)));
    } catch {
      // ignore storage errors
    }
  }

  function loadPermissionModeMap() {
    try {
      const raw = JSON.parse(localStorage.getItem(PERM_MODE_MAP_KEY) || '{}');
      const map = new Map();
      if (raw && typeof raw === 'object') {
        for (const [k, v] of Object.entries(raw)) {
          const mode = normalizePermissionMode(v);
          if (k && mode) map.set(k, mode);
        }
      }
      return map;
    } catch {
      return new Map();
    }
  }

  function savePermissionModeMap(map) {
    try {
      const entries = [...map.entries()].slice(-MAX_PERM_MODE_ENTRIES);
      localStorage.setItem(PERM_MODE_MAP_KEY, JSON.stringify(Object.fromEntries(entries)));
    } catch {
      // ignore storage errors
    }
  }

  function loadComposerDraftMap() {
    try {
      const raw = JSON.parse(localStorage.getItem(COMPOSER_DRAFT_MAP_KEY) || '{}');
      const map = new Map();
      if (raw && typeof raw === 'object') {
        for (const [k, v] of Object.entries(raw)) {
          if (k && typeof v === 'string' && v.length > 0) {
            map.set(k, { text: v, attachments: [] });
          }
        }
      }
      return map;
    } catch {
      return new Map();
    }
  }

  function saveComposerDraftMap(map) {
    try {
      const textEntries = [];
      for (const [k, v] of map.entries()) {
        if (k && v && typeof v.text === 'string' && v.text.length > 0) {
          textEntries.push([k, v.text]);
        }
      }
      const trimmed = textEntries.slice(-MAX_COMPOSER_DRAFT_ENTRIES);
      localStorage.setItem(COMPOSER_DRAFT_MAP_KEY, JSON.stringify(Object.fromEntries(trimmed)));
    } catch {
      // ignore storage errors
    }
  }

  const state = {
    conversations: [],
    workspaces: [],
    models: [],
    modelSorts: [],
    groupedModels: {},
    quota: [],
    quotaError: '',
    selectedModel: localStorage.getItem(MODEL_KEY) || '',
    defaultSelectedModel: localStorage.getItem(MODEL_KEY) || '',
    serverDefaultModel: '',
    modelByConv: loadModelByConvMap(),
    modelDirtyByConv: new Set(),
    defaultPermissionMode: 'auto',
    workspacePermissionModes: {},
    permissionModeByConv: loadPermissionModeMap(),
    permissionSyncGenByConv: new Map(),
    permissionPendingByConv: new Set(),
    permissionMetaByConv: new Set(),
    permissionLoadingConvId: '',
    permissionMenuOpen: false,
    modelMenuOpen: false,
    modelMenuPath: [],
    modelMenuView: 'models',
    selectedWorkspaceUri: '',
    selectedProjectId: '',
    workspaceMenuOpen: false,
    workspaceSearch: '',
    contextMenuOpen: false,
    contextMenuView: 'root',
    pendingAttachments: [],
    processingAttachments: false,
    draftByConv: loadComposerDraftMap(),
    restoringDraft: false,
    filter: 'all',
    search: '',
    collapsedGroups: loadCollapsedGroups(),
    groupLimits: new Map(),
    showAllGroups: false,
    activeId: '',
    activeSummary: null,
    steps: [],
    baseOffset: 0,
    endOffset: 0,
    hasMore: false,
    loadingOlder: false,
    optimisticMsgs: [],
    ws: null,
    wsConnected: false,
    wsRunning: false,
    wsActiveSubagents: [],
    wsStatusKnown: false,
    wsUseQueryAuth: false,
    reconnectTimer: null,
    reconnectDelay: 400,
    stickBottom: true,
    expandedKeys: new Set(),
    manualClosedKeys: new Set(),
    respondedKeys: new Set(),
    askDrafts: new Map(),
    approvalDrafts: new Map(),
    rawTextByKey: new Map(),
    feedbackByKey: loadFeedbackMap(),
    seenById: loadSeenMap(),
    unreadIds: loadUnreadSet(),
    prevStatusById: new Map(),
    lsCount: null,
    sseConnected: false,
    fallbackPollTimer: null,
    presenceTimer: null,
    lastPresenceSig: '',
    lastPresenceAt: 0,
    clientId: `c-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    notifySource: null,
    notifyBannerTimer: null,
    notifyBannerConvId: '',
    notifyBannerType: '',
    renderScheduled: false,
    streamObserver: null,
    gen: 0,
  };

  function applyTheme(theme) {
    const resolved =
      theme === 'light' || theme === 'dark'
        ? theme
        : window.matchMedia('(prefers-color-scheme: light)').matches
          ? 'light'
          : 'dark';
    document.documentElement.dataset.theme = resolved;
    const meta = $('meta-theme-color');
    if (meta) meta.setAttribute('content', resolved === 'light' ? '#ffffff' : '#131314');
  }
  applyTheme(localStorage.getItem(THEME_KEY) || 'auto');

  let toastTimer = null;
  function showToast(msg) {
    const el = $('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), 2400);
  }

  let confirmResolver = null;
  let confirmPrevFocus = null;

  function closeConfirmDialog(accepted) {
    const dialog = $('confirm-dialog');
    dialog?.classList.add('hidden');
    const resolve = confirmResolver;
    confirmResolver = null;
    const prev = confirmPrevFocus;
    confirmPrevFocus = null;
    if (prev && typeof prev.focus === 'function') {
      try {
        prev.focus();
      } catch {
        // ignore focus errors
      }
    }
    if (resolve) resolve(Boolean(accepted));
  }

  function openConfirmDialog({
    title = t('确认操作'),
    message = '',
    confirmText = t('确定'),
    cancelText = t('取消'),
    danger = false,
  } = {}) {
    const dialog = $('confirm-dialog');
    if (!dialog) return Promise.resolve(false);
    if (confirmResolver) closeConfirmDialog(false);

    const titleEl = $('confirm-dialog-title');
    const msgEl = $('confirm-dialog-message');
    const cancelBtn = $('confirm-btn-cancel');
    const okBtn = $('confirm-btn-ok');

    if (titleEl) titleEl.textContent = title;
    if (msgEl) msgEl.textContent = message;
    if (cancelBtn) cancelBtn.textContent = cancelText;
    if (okBtn) {
      okBtn.textContent = confirmText;
      okBtn.classList.toggle('danger', Boolean(danger));
      okBtn.classList.toggle('primary', !danger);
    }

    confirmPrevFocus = document.activeElement || null;
    dialog.classList.remove('hidden');
    (danger ? cancelBtn : okBtn)?.focus?.();

    return new Promise((resolve) => {
      confirmResolver = resolve;
    });
  }

  async function api(path, options = {}) {
    const headers = {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    };
    const savedSession = getSavedSession();
    if (savedSession && !headers.Authorization && !headers.authorization) {
      headers.Authorization = `Bearer ${savedSession}`;
    }
    const res = await fetch(path, {
      cache: 'no-store',
      credentials: 'same-origin',
      ...options,
      headers,
    });
    if (res.status === 401) {
      clearSavedSession();
      location.replace('/__aglr/pair');
      throw new Error('Unauthorized');
    }
    const text = await res.text();
    let data = {};
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = { raw: text };
    }
    if (!res.ok) {
      throw new Error(data.error || `HTTP ${res.status}`);
    }
    return data;
  }

  function setStatusDot(id, tone, titleText) {
    const el = $(id);
    if (!el) return;
    el.className = `status-dot-wrap ${tone}`;
    if (titleText) el.setAttribute('title', titleText);
    const txt = el.querySelector('.rtt-text');
    if (txt && titleText) txt.textContent = titleText;
  }

  function isNarrowViewport() {
    try {
      return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(max-width: 820px)').matches
        : false;
    } catch {
      return false;
    }
  }

  function isViewingConversation(id) {
    if (!id || state.activeId !== id) return false;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return false;
    if (isNarrowViewport() && !$('view-app')?.classList?.contains('in-chat')) return false;
    return true;
  }

  function markConversationSeen(id, summary, { stepsOverride = 0, nowFallback = false } = {}) {
    if (!id) return false;
    let changed = false;
    if (state.unreadIds.delete(id)) {
      changed = true;
      saveUnreadSet(state.unreadIds);
    }
    const prev = state.seenById.get(id) || { ts: 0, steps: 0 };
    const parsedTs = Date.parse(summary?.lastModifiedTime || '') || 0;
    const nextTs = Math.max(prev.ts, parsedTs, nowFallback ? Date.now() : 0);
    const nextSteps = Math.max(prev.steps, Number(summary?.stepCount || 0), Number(stepsOverride || 0));
    if (nextTs !== prev.ts || nextSteps !== prev.steps || !state.seenById.has(id)) {
      state.seenById.set(id, { ts: nextTs, steps: nextSteps });
      saveSeenMap(state.seenById);
      changed = true;
    }
    return changed;
  }

  function updateBackButtonBadge() {
    const badge = $('back-badge');
    const backBtn = $('btn-back');
    if (!badge) return;
    let hasWaiting = false;
    let hasUnread = false;
    for (const { id, summary } of state.conversations) {
      if (isViewingConversation(id)) continue;
      const ind = getConversationIndicator(id, summary, state.unreadIds);
      if (ind === 'waiting') {
        hasWaiting = true;
        break;
      }
      if (ind === 'unread') {
        hasUnread = true;
      }
    }
    const show = hasWaiting || hasUnread;
    badge.classList.toggle('hidden', !show);
    if (backBtn) {
      const label = hasWaiting
        ? t('有后台会话等待审批')
        : hasUnread
          ? t('有未读完成会话')
          : t('返回会话列表');
      backBtn.setAttribute('aria-label', label);
    }
  }

  function reconcileConversationStatuses(list) {
    let seenDirty = false;
    let unreadDirty = false;

    for (const { id, summary } of list) {
      const waiting = isWaitingSummary(summary);
      const running = summary.status === 'CASCADE_RUN_STATUS_RUNNING' || waiting;
      const terminal = summary.status === 'CASCADE_RUN_STATUS_IDLE' || summary.status === 'CASCADE_RUN_STATUS_ERROR';
      const ts = Date.parse(summary.lastModifiedTime || '') || 0;
      const steps = Number(summary.stepCount || 0);
      const prevStatus = state.prevStatusById.get(id);
      const wasActive = prevStatus === 'running' || prevStatus === 'waiting';

      if (isViewingConversation(id)) {
        if (state.unreadIds.delete(id)) unreadDirty = true;
        const prevSeen = state.seenById.get(id) || { ts: 0, steps: 0 };
        const nextTs = Math.max(prevSeen.ts, ts);
        const nextSteps = Math.max(prevSeen.steps, steps);
        if (nextTs !== prevSeen.ts || nextSteps !== prevSeen.steps || !state.seenById.has(id)) {
          state.seenById.set(id, { ts: nextTs, steps: nextSteps });
          seenDirty = true;
        }
      } else if (running) {
        if (state.unreadIds.delete(id)) unreadDirty = true;
      } else if (terminal) {
        const seen = state.seenById.get(id);
        const grewSinceSeen = Boolean(
          seen && ((ts > 0 && seen.ts > 0 && ts > seen.ts) || (steps > 0 && seen.steps > 0 && steps > seen.steps))
        );
        if ((wasActive || grewSinceSeen) && !state.unreadIds.has(id)) {
          state.unreadIds.add(id);
          unreadDirty = true;
        }
      }

      state.prevStatusById.set(id, waiting ? 'waiting' : running ? 'running' : 'idle');
    }

    if (seenDirty) saveSeenMap(state.seenById);
    if (unreadDirty) saveUnreadSet(state.unreadIds);
  }

  function isConversationRunning() {
    if (state.wsConnected && state.wsStatusKnown) {
      return Boolean(state.wsRunning || (Array.isArray(state.wsActiveSubagents) && state.wsActiveSubagents.length > 0));
    }
    return Boolean(
      state.wsRunning ||
        state.activeSummary?.status === 'CASCADE_RUN_STATUS_RUNNING' ||
        (Array.isArray(state.activeSummary?.activeSubagents) && state.activeSummary.activeSubagents.length > 0)
    );
  }

  function applyWsRunningState(running, { refreshOnIdle = false, activeSubagents = undefined } = {}) {
    const subList = Array.isArray(activeSubagents)
      ? activeSubagents
      : running
        ? state.wsActiveSubagents
        : [];
    const next = Boolean(running || subList.length > 0);
    const prev = isConversationRunning();
    state.wsStatusKnown = true;
    state.wsRunning = next;
    state.wsActiveSubagents = subList;
    const nextStatus = next ? 'CASCADE_RUN_STATUS_RUNNING' : 'CASCADE_RUN_STATUS_IDLE';
    if (state.activeSummary) {
      state.activeSummary.status = nextStatus;
      state.activeSummary.activeSubagents = subList;
      if (!next) state.activeSummary.waitingForUser = false;
    }
    const hit = state.activeId ? state.conversations.find((c) => c.id === state.activeId) : null;
    if (hit?.summary) {
      hit.summary.status = nextStatus;
      hit.summary.activeSubagents = subList;
      if (!next) hit.summary.waitingForUser = false;
    }
    if (state.activeId) {
      if (next) {
        if (state.unreadIds.delete(state.activeId)) saveUnreadSet(state.unreadIds);
        state.prevStatusById.set(state.activeId, 'running');
      } else if (prev) {
        if (isViewingConversation(state.activeId)) {
          markConversationSeen(state.activeId, hit?.summary || state.activeSummary, {
            stepsOverride: state.endOffset,
            nowFallback: true,
          });
          reportPresence({ force: true });
        } else if (!state.unreadIds.has(state.activeId)) {
          state.unreadIds.add(state.activeId);
          saveUnreadSet(state.unreadIds);
        }
        state.prevStatusById.set(state.activeId, 'idle');
      }
    }
    if (next !== prev) {
      renderConversationList();
      updateBackButtonBadge();
    }
    renderChatHeader();
    streamCtrl.scheduleRenderStream();
    if (!next && refreshOnIdle && !state.sseConnected) {
      loadConversations({ silent: true });
    }
  }

  function syncComposerActionState() {
    const input = $('composer-input');
    const hasText = Boolean(input && input.value && input.value.trim().length > 0);
    const hasAttachments = Boolean(state.pendingAttachments && state.pendingAttachments.length > 0);
    const hasPayload = hasText || hasAttachments;
    const running = isConversationRunning();
    const sendBtn = $('btn-send');
    const composerStopBtn = $('btn-composer-stop');

    const showStop = Boolean(running && state.activeId);
    const showSend = !showStop || hasPayload;
    if (composerStopBtn) composerStopBtn.classList.toggle('hidden', !showStop);
    if (sendBtn) {
      sendBtn.classList.toggle('hidden', !showSend);
      sendBtn.classList.toggle('has-text', hasPayload);
    }
  }

  function getComposerDraftKey(convId = state.activeId) {
    return convId || '__draft__';
  }

  function resizeComposerInput(input) {
    if (!input || !input.style) return;
    input.style.height = 'auto';
    if (input.value) {
      input.style.height = `${Math.min(140, input.scrollHeight || 0)}px`;
    }
  }

  function saveCurrentComposerDraft(convId = state.activeId) {
    if (state.restoringDraft) return;
    const key = getComposerDraftKey(convId);
    const input = $('composer-input');
    const text = input ? String(input.value || '') : '';
    const attachments = Array.isArray(state.pendingAttachments) ? state.pendingAttachments.slice() : [];
    const prev = state.draftByConv.get(key);
    const prevText = prev?.text || '';
    if (text.length > 0 || attachments.length > 0) {
      state.draftByConv.set(key, { text, attachments });
    } else {
      state.draftByConv.delete(key);
    }
    if (text !== prevText) {
      saveComposerDraftMap(state.draftByConv);
    }
  }

  function clearComposerDraft(convId = state.activeId) {
    const key = getComposerDraftKey(convId);
    const prev = state.draftByConv.get(key);
    state.draftByConv.delete(key);
    if (prev?.text) {
      saveComposerDraftMap(state.draftByConv);
    }
  }

  function restoreComposerDraft(convId = state.activeId) {
    const key = getComposerDraftKey(convId);
    const saved = state.draftByConv.get(key);
    const nextText = typeof saved?.text === 'string' ? saved.text : '';
    const nextAttachments = Array.isArray(saved?.attachments) ? saved.attachments.slice() : [];

    state.restoringDraft = true;
    try {
      const input = $('composer-input');
      if (input) {
        input.value = nextText;
        resizeComposerInput(input);
      }
      state.pendingAttachments = nextAttachments;
      ctxCtrl.renderAttachments();
      syncComposerActionState();
    } finally {
      state.restoringDraft = false;
    }
  }

  function getPermissionConvKey() {
    return state.activeId || '__draft__';
  }

  function getWorkspaceDefaultPermissionMode(uri) {
    if (!uri || !state.workspacePermissionModes || typeof state.workspacePermissionModes !== 'object') return '';
    const direct = normalizePermissionMode(state.workspacePermissionModes[uri]);
    if (direct) return direct;
    const norm = String(uri).replace(/\/+$/, '');
    for (const [k, v] of Object.entries(state.workspacePermissionModes)) {
      if (String(k).replace(/\/+$/, '') === norm) {
        const mode = normalizePermissionMode(v);
        if (mode) return mode;
      }
    }
    return '';
  }

  function getEffectiveDefaultPermissionMode() {
    if (state.activeId) {
      const convDefault = normalizePermissionMode(state.activeSummary?.defaultPermissionMode);
      return convDefault || state.defaultPermissionMode || 'auto';
    }
    const wsDefault = getWorkspaceDefaultPermissionMode(state.selectedWorkspaceUri);
    return wsDefault || state.defaultPermissionMode || 'auto';
  }

  function getActivePermissionMode() {
    const saved = state.permissionModeByConv.get(getPermissionConvKey());
    return saved || getEffectiveDefaultPermissionMode();
  }

  function getPermissionOption(mode) {
    return PERMISSION_OPTIONS.find((o) => o.id === mode) || PERMISSION_OPTIONS[1];
  }

  function syncPermissionTrigger() {
    const btn = $('btn-permission-picker');
    if (!btn) return;
    const isLoading = Boolean(state.activeId && state.permissionLoadingConvId === state.activeId);
    btn.classList.toggle('is-loading', isLoading);
    btn.setAttribute('aria-busy', isLoading ? 'true' : 'false');
    if (isLoading) {
      btn.classList.remove('is-review', 'is-auto', 'is-turbo');
      btn.setAttribute('aria-expanded', state.permissionMenuOpen ? 'true' : 'false');
      const tip = t('权限模式');
      btn.setAttribute('title', tip);
      btn.setAttribute('aria-label', tip);
      const iconEl = $('perm-trigger-icon');
      if (iconEl) iconEl.innerHTML = SVG_ICONS.permAuto;
      const labelEl = $('perm-trigger-label');
      if (labelEl) labelEl.textContent = '···';
      return;
    }
    const mode = getActivePermissionMode();
    const opt = getPermissionOption(mode);
    btn.classList.toggle('is-review', mode === 'review');
    btn.classList.toggle('is-auto', mode === 'auto');
    btn.classList.toggle('is-turbo', mode === 'turbo');
    btn.setAttribute('aria-expanded', state.permissionMenuOpen ? 'true' : 'false');
    const tip = `${t('权限模式')}: ${t(opt.titleKey)}`;
    btn.setAttribute('title', tip);
    btn.setAttribute('aria-label', tip);
    const iconEl = $('perm-trigger-icon');
    if (iconEl) iconEl.innerHTML = SVG_ICONS[opt.icon] || SVG_ICONS.permAuto;
    const labelEl = $('perm-trigger-label');
    if (labelEl) labelEl.textContent = t(opt.titleKey);
  }

  function renderPermissionPopover() {
    const body = $('permission-popover-body');
    if (!body) return;
    const activeMode = getActivePermissionMode();
    const defMode = getEffectiveDefaultPermissionMode();
    const rowsHtml = PERMISSION_OPTIONS.map((opt) => {
      const isActive = opt.id === activeMode;
      const isDefault = opt.id === defMode;
      const badgeHtml = isDefault
        ? `<span class="perm-row-badge">${esc(t('来自设置'))}${SVG_ICONS.infoCircle}</span>`
        : '';
      return (
        `<button type="button" class="perm-row${isActive ? ' active' : ''}" role="menuitemradio" aria-checked="${isActive ? 'true' : 'false'}" data-pick-permission="${opt.id}">` +
        `<span class="perm-row-ic">${SVG_ICONS[opt.icon] || SVG_ICONS.permAuto}</span>` +
        '<span class="perm-row-stack">' +
        `<span class="perm-row-head"><span class="perm-row-title">${esc(t(opt.titleKey))}</span>${badgeHtml}</span>` +
        `<span class="perm-row-desc">${esc(t(opt.descKey))}</span>` +
        '</span>' +
        `<span class="perm-row-check">${isActive ? SVG_ICONS.check : ''}</span>` +
        '</button>'
      );
    }).join('');
    body.innerHTML =
      `<div class="perm-menu-head"><span>${esc(t('此对话'))}</span>${SVG_ICONS.infoCircle}</div>` +
      rowsHtml;
  }

  function openPermissionPopover() {
    modelCtrl.closeModelPopover();
    ctxCtrl.close();
    state.permissionMenuOpen = true;
    renderPermissionPopover();
    $('permission-popover')?.classList.remove('hidden');
    syncPermissionTrigger();
    void loadSettings();
    if (state.activeId) void loadConversationPermission(state.activeId);
  }

  function closePermissionPopover() {
    if (!state.permissionMenuOpen && $('permission-popover')?.classList.contains('hidden')) return;
    state.permissionMenuOpen = false;
    $('permission-popover')?.classList.add('hidden');
    syncPermissionTrigger();
  }

  function applyLocalPermissionMode(convId, mode) {
    if (!convId) return;
    if (mode) state.permissionModeByConv.set(convId, mode);
    else state.permissionModeByConv.delete(convId);
    savePermissionModeMap(state.permissionModeByConv);
    if (state.activeId === convId && state.activeSummary) {
      if (mode) state.activeSummary.permissionMode = mode;
      else delete state.activeSummary.permissionMode;
    }
    const hit = state.conversations.find((c) => c.id === convId);
    if (hit?.summary) {
      if (mode) hit.summary.permissionMode = mode;
      else delete hit.summary.permissionMode;
    }
  }

  function selectPermissionMode(mode) {
    const norm = normalizePermissionMode(mode);
    if (!norm) return;
    const convId = state.activeId;
    const key = convId || '__draft__';
    const prevMode = state.permissionModeByConv.get(key) || '';
    if (convId && state.permissionLoadingConvId === convId) {
      state.permissionLoadingConvId = '';
    }
    if (convId) {
      state.permissionMetaByConv.delete(convId);
      applyLocalPermissionMode(convId, norm);
    } else {
      state.permissionModeByConv.set(key, norm);
      savePermissionModeMap(state.permissionModeByConv);
    }
    closePermissionPopover();
    syncPermissionTrigger();
    const opt = getPermissionOption(norm);
    showToast(t('已切换为「{mode}」模式', { mode: t(opt.titleKey) }));

    if (!convId) return;

    const syncGen = (state.permissionSyncGenByConv.get(convId) || 0) + 1;
    state.permissionSyncGenByConv.set(convId, syncGen);
    state.permissionPendingByConv.add(convId);

    void api(`/api/conversations/${encodeURIComponent(convId)}/permission`, {
      method: 'PATCH',
      body: JSON.stringify({ permissionMode: norm }),
    })
      .catch((err) => {
        if (state.permissionSyncGenByConv.get(convId) !== syncGen) return;
        applyLocalPermissionMode(convId, prevMode);
        if (state.activeId === convId) {
          syncPermissionTrigger();
          if (state.permissionMenuOpen) renderPermissionPopover();
        }
        showToast(err?.message || t('同步权限模式失败'));
      })
      .finally(() => {
        if (state.permissionSyncGenByConv.get(convId) === syncGen) {
          state.permissionPendingByConv.delete(convId);
        }
      });
  }

  async function loadConversationPermission(cascadeId) {
    if (!cascadeId || state.permissionPendingByConv.has(cascadeId)) return;
    const syncGenAtStart = state.permissionSyncGenByConv.get(cascadeId) || 0;
    try {
      const res = await api(`/api/conversations/${encodeURIComponent(cascadeId)}/permission`);
      if (state.permissionPendingByConv.has(cascadeId)) return;
      if ((state.permissionSyncGenByConv.get(cascadeId) || 0) !== syncGenAtStart) return;

      const convMode = normalizePermissionMode(res?.permissionMode);
      const convDefault = normalizePermissionMode(res?.defaultPermissionMode);
      if (convDefault && state.activeId === cascadeId && state.activeSummary) {
        state.activeSummary.defaultPermissionMode = convDefault;
      }
      const hit = state.conversations.find((c) => c.id === cascadeId);
      if (convDefault && hit?.summary) {
        hit.summary.defaultPermissionMode = convDefault;
      }
      if (convMode) {
        if (res?.source && res.source !== 'annotations.permissionPreset') {
          state.permissionMetaByConv.add(cascadeId);
        } else {
          state.permissionMetaByConv.delete(cascadeId);
        }
        applyLocalPermissionMode(cascadeId, convMode);
      } else if (res && 'permissionMode' in res) {
        state.permissionMetaByConv.delete(cascadeId);
        applyLocalPermissionMode(cascadeId, '');
      }
      if (typeof res?.model === 'string' && res.model.trim()) {
        applyServerConversationModel(cascadeId, res.model);
      }
    } catch {
      // non-fatal
    } finally {
      if (state.permissionLoadingConvId === cascadeId) {
        state.permissionLoadingConvId = '';
      }
      if (state.activeId === cascadeId) {
        syncPermissionTrigger();
        if (state.permissionMenuOpen) renderPermissionPopover();
      }
    }
  }

  async function loadSettings() {
    try {
      const res = await api('/api/settings');
      const def = normalizePermissionMode(res?.defaultPermissionMode);
      let changed = false;
      if (def && def !== state.defaultPermissionMode) {
        state.defaultPermissionMode = def;
        changed = true;
      }
      if (res?.workspacePermissionModes && typeof res.workspacePermissionModes === 'object') {
        state.workspacePermissionModes = res.workspacePermissionModes;
        changed = true;
      }
      if (changed) {
        syncPermissionTrigger();
        if (state.permissionMenuOpen) renderPermissionPopover();
      }
    } catch {
      // non-fatal
    }
  }

  function renderChatHeader() {
    if (!state.activeId) {
      const titleEl = $('chat-title');
      if (titleEl) titleEl.textContent = t('新会话');
      $('chat-run-dot')?.classList.add('hidden');
      $('btn-jump-approval')?.classList.add('hidden');
      syncComposerActionState();
      return;
    }
    const rawTitle = state.activeSummary?.summary || '';
    $('chat-title').textContent =
      !rawTitle || rawTitle === '新会话' || rawTitle === 'New chat' ? t('新会话') : rawTitle;
    const running = isConversationRunning();
    $('chat-run-dot')?.classList.toggle('hidden', !running);

    const trajId = state.activeSummary?.trajectoryId || state.activeId;
    const hasWaiting = state.steps.some(
      (s, i) =>
        s.status === 'CORTEX_STEP_STATUS_WAITING' &&
        !state.respondedKeys.has(approvalKey(s, state.baseOffset + i, trajId))
    );
    $('btn-jump-approval')?.classList.toggle('hidden', !hasWaiting);

    const hit = state.conversations.find((c) => c.id === state.activeId);
    const prevWaiting = Boolean(hit?.summary?.waitingForUser);
    if (state.activeSummary) state.activeSummary.waitingForUser = hasWaiting;
    if (hit?.summary && prevWaiting !== hasWaiting) {
      hit.summary.waitingForUser = hasWaiting;
      state.prevStatusById.set(state.activeId, hasWaiting ? 'waiting' : running ? 'running' : 'idle');
      renderConversationList();
      updateBackButtonBadge();
    }

    syncComposerActionState();
  }

  function getDefaultModelForDraft() {
    return state.defaultSelectedModel || state.serverDefaultModel || '';
  }

  function extractModelFromSteps(steps) {
    if (!Array.isArray(steps) || !steps.length) return '';
    for (let i = steps.length - 1; i >= 0; i--) {
      const md = steps[i]?.metadata;
      if (!md || typeof md !== 'object') continue;
      const raw =
        (typeof md.requestedModel?.model === 'string' && md.requestedModel.model.trim()) ||
        (typeof md.generatorModel === 'string' && md.generatorModel.trim()) ||
        '';
      if (raw) return raw;
    }
    return '';
  }

  function syncModelForConversation(cascadeId) {
    const saved = cascadeId ? state.modelByConv.get(cascadeId) || '' : '';
    const candidate = saved || getDefaultModelForDraft();
    const resolved = candidate ? modelCtrl.resolveKnownModelId(candidate) || candidate : '';
    state.selectedModel = resolved || getDefaultModelForDraft();
    modelCtrl.renderModelTrigger();
    if (state.modelMenuOpen) modelCtrl.renderModelPicker();
  }

  function applyServerConversationModel(cascadeId, rawModel) {
    if (!cascadeId || state.modelDirtyByConv.has(cascadeId)) return;
    const resolved = modelCtrl.resolveKnownModelId(rawModel);
    if (!resolved) return;
    if (state.modelByConv.get(cascadeId) !== resolved) {
      state.modelByConv.set(cascadeId, resolved);
      saveModelByConvMap(state.modelByConv);
    }
    if (state.activeId === cascadeId && state.selectedModel !== resolved) {
      state.selectedModel = resolved;
      modelCtrl.renderModelTrigger();
      if (state.modelMenuOpen) modelCtrl.renderModelPicker();
    }
  }

  const modelCtrl = createModelController({
    state,
    $,
    esc,
    api,
    modelKey: MODEL_KEY,
    onSelectModel: (modelId) => {
      if (state.activeId) {
        state.modelByConv.set(state.activeId, modelId);
        state.modelDirtyByConv.add(state.activeId);
        saveModelByConvMap(state.modelByConv);
      } else {
        state.defaultSelectedModel = modelId;
        localStorage.setItem(MODEL_KEY, modelId);
      }
    },
  });

  const { renderConversationList } = createSidebarRenderer({ state, $, esc });
  const wsPickerCtrl = createWorkspacePickerController({ state, $, esc });
  const ctxCtrl = createContextController({
    state,
    $,
    esc,
    showToast,
    onAttachmentsChanged: () => {
      syncComposerActionState();
      if (!state.restoringDraft) saveCurrentComposerDraft();
    },
    closeOtherPopovers: () => {
      modelCtrl.closeModelPopover();
      closePermissionPopover();
    },
  });

  const streamCtrl = createStreamController({
    state,
    $,
    esc,
    renderMd,
    isConversationRunning,
    onRendered: renderChatHeader,
  });

  function renderHealthPill() {
    if (state.lsCount === null) {
      setStatusDot('health-pill', 'connecting', t('连接中'));
    } else if (state.lsCount > 0) {
      setStatusDot('health-pill', 'ok', t('已连接 {count} 个 Language Server', { count: state.lsCount }));
    } else if (state.lsCount === 0) {
      setStatusDot('health-pill', 'err', t('未发现 Language Server'));
    } else {
      setStatusDot('health-pill', 'err', t('Language Server 离线'));
    }
  }

  async function loadWorkspaces() {
    try {
      const res = await api('/api/workspaces');
      state.workspaces = Array.isArray(res.workspaceInfos) ? res.workspaceInfos : [];
      wsPickerCtrl.syncTrigger();
      if (state.workspaceMenuOpen) wsPickerCtrl.renderPopover();
    } catch {
      // non-fatal
    }
  }

  function applyConversationsPayload(res) {
    if (!res || typeof res !== 'object') return;
    if (typeof res.lsCount === 'number') {
      state.lsCount = res.lsCount;
      renderHealthPill();
    }
    const summaries = res.trajectorySummaries || {};
    state.conversations = Object.entries(summaries)
      .filter(([id, summary]) => isVisibleConversation(id, summary, state.activeId))
      .map(([id, summary]) => ({ id, summary }))
      .sort((a, b) => Date.parse(b.summary.lastModifiedTime || 0) - Date.parse(a.summary.lastModifiedTime || 0));

    let permMapDirty = false;
    for (const { id, summary } of state.conversations) {
      if (state.permissionPendingByConv.has(id)) continue;
      const serverMode = extractSummaryPermissionMode(summary);
      if (serverMode) {
        state.permissionMetaByConv.delete(id);
        if (state.permissionModeByConv.get(id) !== serverMode) {
          state.permissionModeByConv.set(id, serverMode);
          permMapDirty = true;
        }
      }
    }
    if (permMapDirty) savePermissionModeMap(state.permissionModeByConv);

    if (state.activeId) {
      const hit = state.conversations.find((c) => c.id === state.activeId);
      if (hit) {
        const prevRunning = isConversationRunning();
        const summary = { ...hit.summary };
        if (state.wsConnected && state.wsStatusKnown) {
          summary.status = state.wsRunning ? 'CASCADE_RUN_STATUS_RUNNING' : 'CASCADE_RUN_STATUS_IDLE';
          summary.activeSubagents = state.wsActiveSubagents;
          const trajId = summary.trajectoryId || state.activeId;
          summary.waitingForUser = state.steps.some(
            (s, i) =>
              s.status === 'CORTEX_STEP_STATUS_WAITING' &&
              !state.respondedKeys.has(approvalKey(s, state.baseOffset + i, trajId))
          );
          hit.summary = summary;
        }
        state.activeSummary = summary;
        renderChatHeader();
        syncPermissionTrigger();
        if (state.permissionMenuOpen) renderPermissionPopover();
        if (isConversationRunning() !== prevRunning) {
          streamCtrl.scheduleRenderStream();
        }
      }
    }
    reconcileConversationStatuses(state.conversations);
    renderConversationList();
    updateBackButtonBadge();
  }

  async function loadConversations({ silent = false } = {}) {
    try {
      const res = await api('/api/conversations');
      applyConversationsPayload(res);
    } catch (err) {
      state.lsCount = -1;
      renderHealthPill();
      if (!silent) showToast(err.message || t('加载会话列表失败'));
      if (!state.conversations.length && $('conv-list')) {
        $('conv-list').innerHTML = `<div class="list-empty">${esc(err.message || t('无法连接 Antigravity Language Server'))}</div>`;
      }
    }
  }

  function closeWs() {
    clearTimeout(state.reconnectTimer);
    state.reconnectTimer = null;
    if (state.ws) {
      const old = state.ws;
      state.ws = null;
      try {
        old.close();
      } catch {}
    }
    state.wsConnected = false;
    state.wsStatusKnown = false;
  }

  async function openConversation(cascadeId, { scrollToApproval = false, forceTail = false } = {}) {
    saveCurrentComposerDraft();
    state.gen += 1;
    const gen = state.gen;
    closeWs();
    wsPickerCtrl.close();
    closePermissionPopover();

    state.activeId = cascadeId;
    restoreComposerDraft(cascadeId);
    const hit = state.conversations.find((c) => c.id === cascadeId);
    state.activeSummary = hit?.summary || null;
    if (!state.permissionPendingByConv.has(cascadeId)) {
      const serverMode = extractSummaryPermissionMode(state.activeSummary);
      if (serverMode && state.permissionModeByConv.get(cascadeId) !== serverMode) {
        state.permissionModeByConv.set(cascadeId, serverMode);
        savePermissionModeMap(state.permissionModeByConv);
      }
    }
    const hasKnownMode = Boolean(
      state.permissionModeByConv.has(cascadeId) || extractSummaryPermissionMode(state.activeSummary)
    );
    state.permissionLoadingConvId = hasKnownMode ? '' : cascadeId;
    state.steps = [];
    state.baseOffset = 0;
    state.endOffset = 0;
    state.hasMore = false;
    state.wsRunning = Boolean(
      state.activeSummary?.status === 'CASCADE_RUN_STATUS_RUNNING' ||
        (Array.isArray(state.activeSummary?.activeSubagents) && state.activeSummary.activeSubagents.length > 0)
    );
    state.wsActiveSubagents = Array.isArray(state.activeSummary?.activeSubagents)
      ? state.activeSummary.activeSubagents
      : [];
    state.wsStatusKnown = false;
    state.optimisticMsgs = [];
    state.expandedKeys.clear();
    state.manualClosedKeys.clear();
    state.rawTextByKey.clear();
    state.stickBottom = true;

    $('view-app').classList.add('in-chat');
    $('draft-canvas')?.classList.add('hidden');
    $('chat-stream')?.classList.remove('hidden');
    $('ws-banner')?.classList.add('hidden');
    $('chat-stream').innerHTML = `<div class="list-empty">${esc(t('正在加载会话流…'))}</div>`;
    markConversationSeen(cascadeId, hit?.summary);
    if (state.notifyBannerConvId && state.notifyBannerConvId === cascadeId) {
      hideInAppBanner();
    }
    renderConversationList();
    updateBackButtonBadge();
    renderChatHeader();
    syncModelForConversation(cascadeId);
    syncPermissionTrigger();
    void loadConversationPermission(cascadeId);
    reportPresence();

    try {
      const total = forceTail ? 0 : state.activeSummary?.stepCount || 0;
      const startOffset = total > 0 ? Math.max(0, total - PAGE_SIZE) : 0;
      const qs = new URLSearchParams({ offset: String(startOffset) });
      if (total === 0) qs.set('tail', String(PAGE_SIZE));
      const res = await api(`/api/conversations/${encodeURIComponent(cascadeId)}/steps?${qs}`);
      if (gen !== state.gen) return;

      const fetched = Array.isArray(res.steps) ? res.steps : [];
      const offset = typeof res.offset === 'number' ? res.offset : startOffset;
      state.steps = fetched;
      state.baseOffset = offset;
      state.endOffset = offset + fetched.length;
      state.hasMore = offset > 0;
      if (typeof res.stepCount === 'number') {
        if (state.activeSummary) state.activeSummary.stepCount = res.stepCount;
        const convEntry = state.conversations.find((c) => c.id === cascadeId);
        if (convEntry?.summary) convEntry.summary.stepCount = res.stepCount;
      }
      if (!state.modelByConv.has(cascadeId) && !state.modelDirtyByConv.has(cascadeId)) {
        const stepModel = extractModelFromSteps(fetched);
        if (stepModel) applyServerConversationModel(cascadeId, stepModel);
      }

      streamCtrl.renderStream();
      if (scrollToApproval) {
        const target = $('chat-stream')?.querySelector?.('[data-approval-waiting="1"]');
        if (target && typeof target.scrollIntoView === 'function') {
          target.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      }
      connectWs(cascadeId, state.endOffset, gen);
    } catch (err) {
      if (gen !== state.gen) return;
      $('chat-stream').innerHTML = `<div class="list-empty">${esc(err.message || t('加载失败'))}</div>`;
    }
  }

  async function loadOlderSteps() {
    if (!state.activeId || state.loadingOlder || state.baseOffset <= 0) return;
    state.loadingOlder = true;
    const gen = state.gen;
    const container = $('chat-stream');
    const prevScrollHeight = container.scrollHeight;
    const prevScrollTop = container.scrollTop;

    const newOffset = Math.max(0, state.baseOffset - PAGE_SIZE);
    const limit = state.baseOffset - newOffset;
    try {
      const res = await api(
        `/api/conversations/${encodeURIComponent(state.activeId)}/steps?offset=${newOffset}&limit=${limit}`
      );
      if (gen !== state.gen) return;
      const older = Array.isArray(res.steps) ? res.steps : [];
      if (older.length > 0) {
        state.steps = older.concat(state.steps);
        state.baseOffset = typeof res.offset === 'number' ? res.offset : newOffset;
        state.hasMore = state.baseOffset > 0;
        const wasStick = state.stickBottom;
        state.stickBottom = false;
        streamCtrl.renderStream();
        container.scrollTop = container.scrollHeight - prevScrollHeight + prevScrollTop;
        state.stickBottom = wasStick;
      } else {
        state.hasMore = false;
      }
    } catch (err) {
      showToast(err.message || t('加载更早消息失败'));
    } finally {
      state.loadingOlder = false;
    }
  }

  function connectWs(cascadeId, fromOffset, gen) {
    if (gen !== state.gen) return;
    clearTimeout(state.reconnectTimer);
    setStatusDot('ws-pill', 'connecting', t('连接中'));

    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const savedSession = state.wsUseQueryAuth ? getSavedSession() : '';
    const qs = savedSession ? `?session=${encodeURIComponent(savedSession)}` : '';
    const ws = new WebSocket(`${proto}//${location.host}/api/conversations/${encodeURIComponent(cascadeId)}/ws${qs}`);
    state.ws = ws;
    let opened = false;

    ws.onopen = () => {
      if (gen !== state.gen || state.ws !== ws) {
        try {
          ws.close();
        } catch {}
        return;
      }
      opened = true;
      state.wsConnected = true;
      state.reconnectDelay = 400;
      $('ws-banner')?.classList.add('hidden');
      setStatusDot('ws-pill', 'ok', t('实时流已连接'));
      ws.send(JSON.stringify({ type: 'sync', fromOffset }));
      reportPresence({ force: true });
    };

    ws.onmessage = (ev) => {
      if (gen !== state.gen || state.ws !== ws) return;
      let msg;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }

      if (msg.type === 'revoked') {
        clearSavedSession();
        closeWs();
        location.replace('/__aglr/pair');
        return;
      }
      if (msg.type === 'ready') {
        if (typeof msg.running === 'boolean' || Array.isArray(msg.activeSubagents)) {
          applyWsRunningState(Boolean(msg.running), {
            activeSubagents: Array.isArray(msg.activeSubagents) ? msg.activeSubagents : [],
          });
        }
        return;
      }
      if (msg.type === 'status') {
        applyWsRunningState(Boolean(msg.running), {
          refreshOnIdle: true,
          activeSubagents: Array.isArray(msg.activeSubagents) ? msg.activeSubagents : [],
        });
        return;
      }
      if (msg.type === 'steps') {
        const deltaOffset = typeof msg.offset === 'number' ? msg.offset : state.endOffset;
        const newSteps = Array.isArray(msg.steps) ? msg.steps : [];
        if (!newSteps.length) return;

        const merged = mergeWsStepsDelta(
          state.steps,
          state.baseOffset,
          state.endOffset,
          deltaOffset,
          newSteps
        );
        if (merged.applied) {
          state.steps = merged.steps;
          state.baseOffset = merged.baseOffset;
          state.endOffset = merged.endOffset;
          state.hasMore = state.baseOffset > 0;
          const seenClientIds = new Set(newSteps.map((s) => s.clientMessageId).filter(Boolean));
          if (seenClientIds.size > 0) {
            state.optimisticMsgs = state.optimisticMsgs.filter((m) => !seenClientIds.has(m.optimisticId));
          }
          streamCtrl.scheduleRenderStream();
        }
      }
    };

    ws.onclose = (ev) => {
      if (gen !== state.gen) return;
      if (state.ws === ws) state.ws = null;
      state.wsConnected = false;
      state.wsStatusKnown = false;
      if (ev && ev.code === 4401) {
        clearSavedSession();
        location.replace('/__aglr/pair');
        return;
      }
      if (!opened && !state.wsUseQueryAuth && getSavedSession()) {
        state.wsUseQueryAuth = true;
      }
      setStatusDot('ws-pill', 'err', t('重连中'));
      $('ws-banner')?.classList.remove('hidden');
      const delay = state.reconnectDelay;
      state.reconnectDelay = Math.min(2500, Math.round(delay * 1.5));
      state.reconnectTimer = setTimeout(() => {
        if (gen === state.gen && state.activeId === cascadeId) {
          connectWs(cascadeId, state.endOffset, gen);
        }
      }, delay);
    };

    ws.onerror = () => {
      try {
        ws.close();
      } catch {}
    };
  }

  async function handleSend() {
    if (state.processingAttachments) {
      showToast(t('图片处理中，请稍候…'));
      return;
    }
    const input = $('composer-input');
    const text = input.value.trim();
    const staged = (state.pendingAttachments || []).slice();
    if (!text && !staged.length) return;

    const payload = composeOutgoingPayload(text, staged);
    if (!payload.items.length) return;

    const optimisticId = globalThis.crypto?.randomUUID?.() || `opt-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const wasDraft = !state.activeId;
    const draftKey = getComposerDraftKey();
    const permMode = getActivePermissionMode();
    const fileAccessGranted = permMode === 'turbo';
    const wsUri = state.selectedWorkspaceUri || $('new-conv-workspace')?.value || undefined;
    const projectId = wsUri || state.selectedProjectId ? state.selectedProjectId || undefined : undefined;
    const modelPayload = modelCtrl.modelPayload();
    input.value = '';
    input.style.height = 'auto';
    clearComposerDraft(draftKey);
    ctxCtrl.clearAttachments();
    wsPickerCtrl.close();
    closePermissionPopover();
    syncComposerActionState();

    if (wasDraft) {
      $('view-app').classList.add('in-chat');
      $('draft-canvas')?.classList.add('hidden');
      $('chat-stream')?.classList.remove('hidden');
      $('chat-stream').innerHTML = '';
      state.steps = [];
      state.baseOffset = 0;
      state.endOffset = 0;
      state.hasMore = false;
    }

    state.optimisticMsgs.push({
      optimisticId,
      text: payload.displayText,
      media: payload.previewMedia,
      status: 'sending',
    });
    state.stickBottom = true;
    streamCtrl.renderStream();

    try {
      let targetId = state.activeId;
      if (!targetId) {
        const created = await api('/api/conversations', {
          method: 'POST',
          body: JSON.stringify({
            ...(wsUri ? { workspaceFolderAbsoluteUri: wsUri } : projectId ? {} : { noProject: true }),
            ...(projectId ? { projectId } : {}),
            ...(modelPayload.model && !modelPayload.executionModel ? { model: modelPayload.model } : {}),
            permissionMode: permMode,
            fileAccessGranted,
          }),
        });
        targetId = created.cascadeId;
        state.activeId = targetId;
        state.permissionModeByConv.set(targetId, permMode);
        state.permissionModeByConv.delete('__draft__');
        savePermissionModeMap(state.permissionModeByConv);
        const createdProjectId = created.projectId || projectId || '';
        state.activeSummary = {
          summary: t('新会话'),
          status: 'CASCADE_RUN_STATUS_RUNNING',
          permissionMode: permMode,
          ...(createdProjectId ? { projectId: createdProjectId } : {}),
          workspaces: wsUri ? [{ workspaceFolderAbsoluteUri: wsUri }] : [],
        };
        state.wsRunning = true;
        state.wsStatusKnown = false;
        renderChatHeader();
        syncPermissionTrigger();
      }

      await api(`/api/conversations/${encodeURIComponent(targetId)}/messages`, {
        method: 'POST',
        body: JSON.stringify({
          items: payload.items,
          ...(payload.media.length ? { media: payload.media } : {}),
          clientMessageId: optimisticId,
          ...modelPayload,
          permissionMode: permMode,
          fileAccessGranted,
        }),
      });
      if (state.selectedModel) {
        state.modelByConv.set(targetId, state.selectedModel);
        saveModelByConvMap(state.modelByConv);
      }
      state.modelDirtyByConv.delete(targetId);
      if (wasDraft) {
        connectWs(targetId, 0, state.gen);
      } else if (!state.wsConnected) {
        openConversation(targetId);
      }
      if (!state.sseConnected) loadConversations({ silent: true });
    } catch (err) {
      const hit = state.optimisticMsgs.find((m) => m.optimisticId === optimisticId);
      if (hit) hit.status = 'failed';
      streamCtrl.renderStream();
      showToast(err.message || t('发送失败'));
    }
  }

  async function stopActiveConversation() {
    if (!state.activeId) return;
    try {
      await api(`/api/conversations/${encodeURIComponent(state.activeId)}/stop`, { method: 'POST' });
      showToast(t('已发送停止指令'));
    } catch (err) {
      showToast(err.message || t('停止失败'));
    }
  }

  async function handleForkConversation(absIdx) {
    const activeId = state.activeId;
    if (!activeId || !Number.isInteger(absIdx) || absIdx < 0) return;
    const ok = await openConfirmDialog({
      title: t('分叉会话'),
      message: t('将从此条回复处创建一个新的独立会话分支，原会话内容保持不变。'),
      confirmText: t('创建分支'),
      cancelText: t('取消'),
      danger: false,
    });
    if (!ok || state.activeId !== activeId) return;

    const sourceWorkspaceUris = Array.isArray(state.activeSummary?.workspaces)
      ? state.activeSummary.workspaces
          .map((w) => w?.workspaceFolderAbsoluteUri)
          .filter((u) => typeof u === 'string' && u.trim())
      : [];

    try {
      const res = await api(`/api/conversations/${encodeURIComponent(activeId)}/fork`, {
        method: 'POST',
        body: JSON.stringify({
          stepIndex: absIdx,
          targetForkWorkspace: 'FORK_TARGET_CURRENT_WORKSPACE',
          ...(sourceWorkspaceUris.length ? { sourceWorkspaceUris } : {}),
        }),
      });
      const newId = res?.newCascadeId || res?.cascadeId || '';
      if (newId && state.selectedModel) {
        state.modelByConv.set(newId, state.selectedModel);
        saveModelByConvMap(state.modelByConv);
      }
      await loadConversations({ silent: true });
      if (newId) {
        showToast(t('已创建分支会话'));
        await openConversation(newId);
      } else {
        showToast(t('已创建分支会话'));
      }
    } catch (err) {
      showToast(err.message || t('Fork 会话失败'));
    }
  }

  async function handleMessageFeedback(absIdx, dir, messageId) {
    const activeId = state.activeId;
    if (!activeId || !Number.isInteger(absIdx) || absIdx < 0) return;
    if (dir !== 'up' && dir !== 'down') return;

    const fbKey = `${activeId}:${absIdx}`;
    const prev = state.feedbackByKey.get(fbKey) || '';
    const next = prev === dir ? '' : dir;

    if (next) state.feedbackByKey.set(fbKey, next);
    else state.feedbackByKey.delete(fbKey);
    saveFeedbackMap(state.feedbackByKey);
    streamCtrl.renderStream();

    try {
      await api(`/api/conversations/${encodeURIComponent(activeId)}/feedback`, {
        method: 'POST',
        body: JSON.stringify({
          stepIndex: absIdx,
          rating: next || 'clear',
          ...(messageId ? { messageId } : {}),
        }),
      });
      if (next === 'up') showToast(t('感谢点赞反馈'));
      else if (next === 'down') showToast(t('已记录点踩反馈'));
      else showToast(t('已取消反馈'));
    } catch (err) {
      if (prev) state.feedbackByKey.set(fbKey, prev);
      else state.feedbackByKey.delete(fbKey);
      saveFeedbackMap(state.feedbackByKey);
      streamCtrl.renderStream();
      showToast(err.message || t('提交反馈失败'));
    }
  }

  async function handleUndoMessage(absIdx, draftText) {
    const activeId = state.activeId;
    if (!activeId || !Number.isInteger(absIdx) || absIdx < 0) return;
    if (isConversationRunning()) {
      showToast(t('任务运行中，请先停止再撤回'));
      return;
    }

    const targetStep = absIdx - 1;
    let previewFiles = [];
    try {
      const preview = await api(`/api/conversations/${encodeURIComponent(activeId)}/revert-preview`, {
        method: 'POST',
        body: JSON.stringify({ stepIndex: targetStep }),
      });
      if (Array.isArray(preview?.codeEditPreviews)) {
        previewFiles = preview.codeEditPreviews
          .map((p) => baseName(p?.fileUri || ''))
          .filter(Boolean);
      }
    } catch {
      // Best-effort preview; continue with confirmation even if unsupported
    }

    let message = t('确定回退到此条消息之前吗？将撤回此条消息及之后的全部回复');
    if (previewFiles.length > 0) {
      const sep = AGLR.i18n?.lang === 'en' ? ', ' : '、';
      const sample = previewFiles.slice(0, 3).join(sep);
      const more = previewFiles.length > 3 ? t(' 等 {count} 个文件', { count: previewFiles.length }) : '';
      message += t('，并还原 {count} 个文件的代码修改（{sample}{more}）', {
        count: previewFiles.length,
        sample,
        more,
      });
    }
    message += draftText ? t('，原消息文本会保留在输入框中。') : t('。');

    const ok = await openConfirmDialog({
      title: t('撤回消息'),
      message,
      confirmText: t('撤回'),
      cancelText: t('取消'),
      danger: true,
    });
    if (!ok || state.activeId !== activeId) return;

    try {
      const res = await api(`/api/conversations/${encodeURIComponent(activeId)}/revert`, {
        method: 'POST',
        body: JSON.stringify({ stepIndex: targetStep }),
      });
      await openConversation(activeId, { forceTail: true });
      if (!state.sseConnected) loadConversations({ silent: true });
      if (draftText) {
        const input = $('composer-input');
        if (input) {
          input.value = draftText;
          resizeComposerInput(input);
          saveCurrentComposerDraft(activeId);
          syncComposerActionState();
          input.focus?.();
        }
      }
      const revertedCount = Array.isArray(res?.metadata?.revertedUris) ? res.metadata.revertedUris.length : 0;
      showToast(
        revertedCount > 0
          ? t('已撤回并还原 {count} 个文件', { count: revertedCount })
          : t('已撤回该条消息')
      );
    } catch (err) {
      showToast(err.message || t('撤回失败'));
    }
  }

  function selectApprovalOptionInDom(cardEl, key, optId, { focusDenyInput = false } = {}) {
    if (!key || !optId) return;
    if (!state.approvalDrafts) state.approvalDrafts = new Map();
    const prev = state.approvalDrafts.get(key) || { selectedId: optId, denyText: '' };
    prev.selectedId = optId;
    state.approvalDrafts.set(key, prev);

    if (cardEl && typeof cardEl.querySelectorAll === 'function') {
      const optEls = Array.from(cardEl.querySelectorAll('[data-appr-opt]') || []);
      for (const el of optEls) {
        if (el.tagName === 'INPUT') continue;
        const isSel = el.dataset?.apprOpt === optId;
        el.classList?.toggle?.('selected', isSel);
        if (typeof el.setAttribute === 'function') {
          el.setAttribute('aria-checked', isSel ? 'true' : 'false');
        }
      }
      if (focusDenyInput) {
        const denyInput = cardEl.querySelector?.('[data-appr-deny-input]');
        denyInput?.focus?.();
      }
    } else {
      streamCtrl.renderStream();
    }
  }

  async function submitPermissionApproval(absIdx, submitAction = 'submit') {
    const step = state.steps[absIdx - state.baseOffset];
    if (!step) return;
    const model = buildApprovalModel(step, absIdx);
    if (!model) return;

    const trajId = state.activeSummary?.trajectoryId || state.activeId;
    const src = stepSource(step, absIdx, trajId);
    const key = approvalKey(step, absIdx, trajId);
    const draft = streamCtrl.ensureApprovalDraft(key, model.options);
    const isSkip = submitAction === 'skip';
    const chosen = isSkip
      ? { id: 'skip', kind: 'deny', payload: { allow: false, scope: 0 } }
      : model.options.find((o) => o.id === draft.selectedId) || model.options[0];
    if (!chosen) return;

    state.respondedKeys.add(key);
    streamCtrl.renderStream();

    try {
      if (model.responseKind === 'filePermission') {
        const allow = !isSkip && Boolean(chosen.payload?.allow);
        const scope = allow ? Number(chosen.payload?.scope) || 1 : 0;
        await api(`/api/conversations/${encodeURIComponent(state.activeId)}/file-permission`, {
          method: 'POST',
          body: JSON.stringify({
            trajectoryId: src.trajectoryId,
            stepIndex: src.stepIndex,
            allow,
            scope,
            absolutePathUri: model.absolutePathUri,
          }),
        });
      } else {
        const allow = !isSkip && Boolean(chosen.payload?.allow);
        const reqBody = {
          trajectoryId: src.trajectoryId,
          stepIndex: src.stepIndex,
          approved: allow,
          allow,
        };
        if (allow && chosen.payload?.scope) reqBody.scope = chosen.payload.scope;
        if (allow && chosen.payload?.persistGrants) reqBody.persistGrants = chosen.payload.persistGrants;
        if (allow && chosen.payload?.bypassReviewForDuration) reqBody.bypassReviewForDuration = true;
        if (!allow && !isSkip && draft.denyText && draft.denyText.trim()) {
          reqBody.userDenyInstruction = draft.denyText.trim();
        }
        await api(`/api/conversations/${encodeURIComponent(state.activeId)}/command-action`, {
          method: 'POST',
          body: JSON.stringify(reqBody),
        });
      }

      state.approvalDrafts?.delete?.(key);
      if (isSkip) {
        showToast(t('已跳过审批'));
      } else if (!chosen.payload?.allow) {
        showToast(model.isCommand ? t('已拒绝命令') : t('已拒绝操作'));
      } else if (chosen.id === 'conversation') {
        showToast(t('已在此对话中始终允许'));
      } else if (chosen.id === 'project') {
        showToast(t('已在此项目中始终允许'));
      } else if (chosen.id === 'workspace') {
        showToast(t('已在此工作区中始终允许'));
      } else if (chosen.id === 'global') {
        showToast(t('已始终允许'));
      } else {
        showToast(model.isCommand ? t('已批准执行') : t('已允许文件访问'));
      }
    } catch (err) {
      state.respondedKeys.delete(key);
      streamCtrl.renderStream();
      showToast(err.message || t('提交审批失败'));
    }
  }

  async function submitCommandAction(absIdx, approved) {
    const step = state.steps[absIdx - state.baseOffset];
    if (!step) return;
    const trajId = state.activeSummary?.trajectoryId || state.activeId;
    const src = stepSource(step, absIdx, trajId);
    const key = approvalKey(step, absIdx, trajId);
    state.respondedKeys.add(key);
    streamCtrl.renderStream();
    try {
      await api(`/api/conversations/${encodeURIComponent(state.activeId)}/command-action`, {
        method: 'POST',
        body: JSON.stringify({
          trajectoryId: src.trajectoryId,
          stepIndex: src.stepIndex,
          approved,
        }),
      });
      showToast(approved ? t('已批准执行') : t('已拒绝命令'));
    } catch (err) {
      state.respondedKeys.delete(key);
      streamCtrl.renderStream();
      showToast(err.message || t('提交审批失败'));
    }
  }

  async function submitFilePermission(absIdx, mode, isGeneric) {
    const step = state.steps[absIdx - state.baseOffset];
    if (!step) return;
    const fpr = getFilePermissionRequest(step);
    if (!fpr) return;
    const trajId = state.activeSummary?.trajectoryId || state.activeId;
    const src = stepSource(step, absIdx, trajId);
    const key = approvalKey(step, absIdx, trajId);
    state.respondedKeys.add(key);
    streamCtrl.renderStream();
    try {
      if (isGeneric) {
        await api(`/api/conversations/${encodeURIComponent(state.activeId)}/command-action`, {
          method: 'POST',
          body: JSON.stringify({
            trajectoryId: src.trajectoryId,
            stepIndex: src.stepIndex,
            approved: mode !== 'deny',
          }),
        });
      } else {
        const allow = mode !== 'deny';
        const scope = mode === 'conv' ? 2 : mode === 'once' ? 1 : 0;
        await api(`/api/conversations/${encodeURIComponent(state.activeId)}/file-permission`, {
          method: 'POST',
          body: JSON.stringify({
            trajectoryId: src.trajectoryId,
            stepIndex: src.stepIndex,
            allow,
            scope,
            absolutePathUri: fpr.absolutePathUri,
          }),
        });
      }
      showToast(mode === 'deny' ? t('已拒绝访问') : t('已允许文件访问'));
    } catch (err) {
      state.respondedKeys.delete(key);
      streamCtrl.renderStream();
      showToast(err.message || t('提交文件权限失败'));
    }
  }

  async function submitAskQuestion(absIdx, cancelled) {
    const step = state.steps[absIdx - state.baseOffset];
    if (!step) return;
    const ask = getAskQuestionRequest(step);
    if (!ask) return;
    const trajId = state.activeSummary?.trajectoryId || state.activeId;
    const src = stepSource(step, absIdx, trajId);
    const key = approvalKey(step, absIdx, trajId);
    const drafts = streamCtrl.ensureAskDraft(key, ask.questions || []);
    const responses = (ask.questions || []).map((q, qi) => ({
      question: q.question,
      options: q.options,
      isMultiSelect: q.isMultiSelect,
      selectedOptionIds: cancelled ? [] : [...drafts[qi].selected],
      writeInResponse: cancelled ? '' : drafts[qi].writeIn.trim(),
      skipped: cancelled,
    }));

    state.respondedKeys.add(key);
    streamCtrl.renderStream();
    try {
      await api(`/api/conversations/${encodeURIComponent(state.activeId)}/ask-question`, {
        method: 'POST',
        body: JSON.stringify({
          trajectoryId: src.trajectoryId,
          stepIndex: src.stepIndex,
          responses,
          cancelled,
        }),
      });
      showToast(cancelled ? t('已跳过提问') : t('已提交回答'));
    } catch (err) {
      state.respondedKeys.delete(key);
      streamCtrl.renderStream();
      showToast(err.message || t('提交回答失败'));
    }
  }

  function flashCopyFeedback(btn) {
    if (!btn) return;
    const prev = btn.innerHTML;
    btn.classList.add('copied');
    btn.innerHTML = SVG_ICONS.check;
    setTimeout(() => {
      btn.classList.remove('copied');
      btn.innerHTML = prev;
    }, 1500);
  }

  function startNewDraftConversation(workspaceUri = '', workspaceName = '', projectId = '') {
    saveCurrentComposerDraft();
    state.gen += 1;
    closeWs();
    modelCtrl.closeModelPopover();
    ctxCtrl.close();
    closePermissionPopover();

    state.activeId = '';
    state.activeSummary = null;
    restoreComposerDraft('__draft__');
    state.permissionLoadingConvId = '';
    if (state.permissionModeByConv.delete('__draft__')) {
      savePermissionModeMap(state.permissionModeByConv);
    }
    void loadSettings();
    state.steps = [];
    state.baseOffset = 0;
    state.endOffset = 0;
    state.hasMore = false;
    state.wsRunning = false;
    state.wsActiveSubagents = [];
    state.wsStatusKnown = false;
    state.optimisticMsgs = [];
    state.expandedKeys.clear();
    state.manualClosedKeys.clear();
    state.rawTextByKey.clear();
    state.stickBottom = true;

    if (workspaceUri || workspaceName || projectId) {
      wsPickerCtrl.selectByUriOrName(workspaceUri, workspaceName, projectId);
    } else {
      wsPickerCtrl.select('', '');
    }

    $('view-app').classList.add('in-chat');
    $('ws-banner')?.classList.add('hidden');
    $('btn-jump-bottom')?.classList.add('hidden');
    $('chat-stream')?.classList.add('hidden');
    $('draft-canvas')?.classList.remove('hidden');
    setStatusDot('ws-pill', 'ok', t('就绪'));
    renderConversationList();
    renderChatHeader();
    syncModelForConversation('');
    syncPermissionTrigger();
    reportPresence();
    $('composer-input')?.focus();
  }

  function refreshUiLanguage() {
    if (AGLR.i18n) AGLR.i18n.applyDom();
    renderConversationList();
    renderChatHeader();
    modelCtrl.renderModelTrigger();
    if (state.modelMenuOpen) modelCtrl.renderModelPicker();
    ctxCtrl.renderAttachments();
    if (state.contextMenuOpen) ctxCtrl.renderPopover();
    wsPickerCtrl.syncTrigger();
    if (state.workspaceMenuOpen) wsPickerCtrl.renderPopover();
    streamCtrl.renderStream();
    renderHealthPill();
    if (state.activeId) {
      const rawTitle = state.activeSummary?.summary || '';
      const titleEl = $('chat-title');
      if (titleEl) {
        titleEl.textContent =
          !rawTitle || rawTitle === '新会话' || rawTitle === 'New chat' ? t('新会话') : rawTitle;
      }
      setStatusDot('ws-pill', state.wsConnected ? 'ok' : 'err', t(state.wsConnected ? '实时流已连接' : '重连中'));
    } else {
      setStatusDot('ws-pill', 'ok', t('就绪'));
    }
    syncComposerActionState();
    syncPermissionTrigger();
    if (state.permissionMenuOpen) renderPermissionPopover();
  }

  // ---- DOM Events ----
  const toggleTheme = () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    localStorage.setItem(THEME_KEY, next);
    applyTheme(next);
  };
  $('btn-theme')?.addEventListener('click', toggleTheme);

  if (typeof document.querySelectorAll === 'function') {
    for (const btn of Array.from(document.querySelectorAll('[data-lang-toggle]'))) {
      btn.addEventListener('click', () => {
        if (!AGLR.i18n) return;
        AGLR.i18n.toggleLang();
        refreshUiLanguage();
      });
    }
  }

  $('btn-refresh-list')?.addEventListener('click', () => {
    loadConversations();
    showToast(t('已刷新'));
  });

  $('btn-logout')?.addEventListener('click', async () => {
    const ok = await openConfirmDialog({
      title: t('断开配对'),
      message: t('确定断开当前手机配对吗？下次需要重新扫码或输入配对码。'),
      confirmText: t('断开'),
      cancelText: t('取消'),
      danger: true,
    });
    if (!ok) return;
    const savedSession = getSavedSession();
    const headers = savedSession ? { Authorization: `Bearer ${savedSession}` } : {};
    await fetch('/__aglr/auth/logout', { method: 'POST', credentials: 'same-origin', headers }).catch(() => {});
    clearSavedSession();
    location.replace('/__aglr/pair');
  });

  $('conv-search')?.addEventListener('input', (e) => {
    state.search = e.target.value;
    renderConversationList();
  });

  document.querySelector('.filter-bar')?.addEventListener('click', (e) => {
    const chip = e.target.closest('.chip');
    if (!chip) return;
    document.querySelectorAll('.filter-bar .chip').forEach((c) => c.classList.remove('active'));
    chip.classList.add('active');
    state.filter = chip.dataset.filter;
    renderConversationList();
  });

  $('conv-list')?.addEventListener('click', async (e) => {
    const grpNew = e.target.closest('[data-group-new-uri]');
    if (grpNew) {
      e.stopPropagation();
      startNewDraftConversation(
        grpNew.dataset.groupNewUri || '',
        grpNew.dataset.groupNewName || '',
        grpNew.dataset.groupNewProjectId || ''
      );
      return;
    }
    const grpToggle = e.target.closest('[data-group-toggle]');
    if (grpToggle) {
      const name = grpToggle.dataset.groupToggle;
      if (state.collapsedGroups.has(name)) state.collapsedGroups.delete(name);
      else state.collapsedGroups.add(name);
      saveCollapsedGroups(state.collapsedGroups);
      renderConversationList();
      return;
    }
    const grpMore = e.target.closest('[data-group-more]');
    if (grpMore) {
      const name = grpMore.dataset.groupMore;
      const cur = state.groupLimits.get(name) || GROUP_PREVIEW_COUNT;
      state.groupLimits.set(name, cur + GROUP_EXPAND_STEP);
      renderConversationList();
      return;
    }
    const grpLess = e.target.closest('[data-group-less]');
    if (grpLess) {
      state.groupLimits.delete(grpLess.dataset.groupLess);
      renderConversationList();
      return;
    }
    const groupsMore = e.target.closest('[data-groups-more]');
    if (groupsMore) {
      state.showAllGroups = groupsMore.dataset.groupsMore === '1';
      renderConversationList();
      return;
    }
    const delBtn = e.target.closest('[data-del-id]');
    if (delBtn) {
      e.stopPropagation();
      const id = delBtn.dataset.delId;
      const conv = state.conversations.find((c) => c.id === id);
      const convTitle = (conv?.summary?.summary || '').trim();
      const message = convTitle
        ? t('确定删除会话「{title}」吗？删除后无法恢复。', { title: convTitle })
        : t('确定删除该会话吗？删除后无法恢复。');
      const ok = await openConfirmDialog({
        title: t('删除会话'),
        message,
        confirmText: t('删除'),
        cancelText: t('取消'),
        danger: true,
      });
      if (!ok) return;
      try {
        await api(`/api/conversations/${encodeURIComponent(id)}`, { method: 'DELETE' });
        if (state.unreadIds.delete(id)) saveUnreadSet(state.unreadIds);
        if (state.seenById.delete(id)) saveSeenMap(state.seenById);
        if (state.modelByConv.delete(id)) saveModelByConvMap(state.modelByConv);
        state.modelDirtyByConv.delete(id);
        clearComposerDraft(id);
        state.prevStatusById.delete(id);
        if (state.activeId === id) {
          closeWs();
          state.activeId = '';
          state.activeSummary = null;
          restoreComposerDraft('__draft__');
          $('chat-stream')?.classList.add('hidden');
          $('draft-canvas')?.classList.remove('hidden');
          $('view-app').classList.remove('in-chat');
          renderChatHeader();
        }
        if (!state.sseConnected) loadConversations({ silent: true });
        showToast(t('已删除会话'));
      } catch (err) {
        showToast(err.message || t('删除失败'));
      }
      return;
    }
    const item = e.target.closest('[data-conv-id]');
    if (item) openConversation(item.dataset.convId);
  });

  $('btn-back')?.addEventListener('click', () => {
    saveCurrentComposerDraft();
    $('view-app').classList.remove('in-chat');
    renderConversationList();
    updateBackButtonBadge();
    reportPresence({ force: true });
    if (!state.sseConnected) loadConversations({ silent: true });
  });

  $('btn-composer-stop')?.addEventListener('click', stopActiveConversation);
  $('btn-permission-picker')?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (state.permissionMenuOpen) closePermissionPopover();
    else openPermissionPopover();
  });
  $('permission-popover')?.addEventListener('click', (e) => {
    e.stopPropagation();
    const pick = e.target.closest('[data-pick-permission]');
    if (pick) selectPermissionMode(pick.dataset.pickPermission);
  });

  $('btn-jump-approval')?.addEventListener('click', () => {
    const target = $('chat-stream').querySelector('[data-approval-waiting="1"]');
    if (target) target.scrollIntoView({ behavior: 'smooth', block: 'center' });
  });

  $('btn-jump-bottom')?.addEventListener('click', () => {
    const el = $('chat-stream');
    state.stickBottom = true;
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    $('btn-jump-bottom').classList.add('hidden');
  });

  $('chat-stream')?.addEventListener('scroll', () => {
    const el = $('chat-stream');
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 90;
    state.stickBottom = nearBottom;
    $('btn-jump-bottom').classList.toggle('hidden', nearBottom);
  });

  $('chat-stream')?.addEventListener('input', (e) => {
    const denyInp = e.target.closest?.('[data-appr-deny-input]');
    if (denyInp) {
      const key = denyInp.dataset.apprDenyInput;
      const optId = denyInp.dataset.apprOpt || 'deny';
      if (!state.approvalDrafts) state.approvalDrafts = new Map();
      const d = state.approvalDrafts.get(key) || { selectedId: optId, denyText: '' };
      d.denyText = denyInp.value;
      d.selectedId = optId;
      state.approvalDrafts.set(key, d);
      selectApprovalOptionInDom(denyInp.closest?.('.approval-card'), key, optId, { focusDenyInput: false });
      return;
    }
    const wi = e.target.closest('[data-ask-writein]');
    if (!wi) return;
    const key = wi.dataset.askWritein;
    const qi = Number(wi.dataset.qIdx);
    const d = state.askDrafts.get(key);
    if (d && d[qi]) d[qi].writeIn = wi.value;
  });

  $('chat-stream')?.addEventListener('focusin', (e) => {
    const denyInp = e.target.closest?.('[data-appr-deny-input]');
    if (!denyInp) return;
    const key = denyInp.dataset.apprDenyInput;
    const optId = denyInp.dataset.apprOpt || 'deny';
    selectApprovalOptionInDom(denyInp.closest?.('.approval-card'), key, optId, { focusDenyInput: false });
  });

  $('chat-stream')?.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
    const denyInp = e.target.closest?.('[data-appr-deny-input]');
    if (!denyInp) return;
    e.preventDefault();
    const key = denyInp.dataset.apprDenyInput;
    const optId = denyInp.dataset.apprOpt || 'deny';
    selectApprovalOptionInDom(denyInp.closest?.('.approval-card'), key, optId, { focusDenyInput: false });
    submitPermissionApproval(Number(denyInp.dataset.absIdx), 'submit');
  });

  function openLightbox(src) {
    if (!src) return;
    const lb = $('lightbox');
    const lbImg = $('lightbox-img');
    if (lb && lbImg) {
      lbImg.setAttribute('src', src);
      lb.classList.remove('hidden');
    }
  }

  function closeLightbox() {
    $('lightbox')?.classList.add('hidden');
  }

  // Fallback to inline LS thumbnail if a local /api/media file fails to load
  $('chat-stream')?.addEventListener(
    'error',
    (e) => {
      const target = e.target;
      if (!target || target.tagName !== 'IMG') return;
      const fallback = target.dataset?.fallbackSrc;
      if (fallback && target.getAttribute('src') !== fallback) {
        delete target.dataset.fallbackSrc;
        target.dataset.fullSrc = fallback;
        target.setAttribute('src', fallback);
        return;
      }
      target.classList?.add('img-broken');
    },
    true
  );

  $('chat-stream')?.addEventListener('click', (e) => {
    if (e.target.closest('#btn-load-older')) {
      loadOlderSteps();
      return;
    }
    const summaryEl = e.target.closest('summary');
    if (summaryEl && !e.target.closest('button, a, input')) {
      const det = summaryEl.parentElement;
      const dKey = det?.dataset?.detailKey;
      if (dKey) {
        if (!det.open) {
          state.expandedKeys.add(dKey);
          state.manualClosedKeys.delete(dKey);
        } else {
          state.expandedKeys.delete(dKey);
          state.manualClosedKeys.add(dKey);
        }
      }
      return;
    }
    const tog = e.target.closest('[data-toggle-key]');
    if (tog) {
      const k = tog.dataset.toggleKey;
      if (state.expandedKeys.has(k)) state.expandedKeys.delete(k);
      else state.expandedKeys.add(k);
      streamCtrl.renderStream();
      return;
    }
    const apprSub = e.target.closest('[data-appr-submit]');
    if (apprSub) {
      submitPermissionApproval(Number(apprSub.dataset.absIdx), apprSub.dataset.apprSubmit || 'submit');
      return;
    }
    const apprOpt = e.target.closest('[data-appr-opt]');
    if (apprOpt) {
      const cardEl = apprOpt.closest?.('.approval-card');
      const key = apprOpt.dataset.apprKey || cardEl?.dataset?.apprKey || '';
      const optId = apprOpt.dataset.apprOpt;
      const isInput = e.target?.tagName === 'INPUT';
      const isDenyRow = apprOpt.classList?.contains?.('appr-opt-deny');
      selectApprovalOptionInDom(cardEl, key, optId, { focusDenyInput: Boolean(isDenyRow && !isInput) });
      return;
    }
    const cmdBtn = e.target.closest('[data-cmd-action]');
    if (cmdBtn) {
      submitCommandAction(Number(cmdBtn.dataset.absIdx), cmdBtn.dataset.cmdAction === '1');
      return;
    }
    const fpBtn = e.target.closest('[data-file-perm]');
    if (fpBtn) {
      submitFilePermission(Number(fpBtn.dataset.absIdx), fpBtn.dataset.filePerm, fpBtn.dataset.generic === '1');
      return;
    }
    const gpBtn = e.target.closest('[data-gen-perm]');
    if (gpBtn) {
      submitCommandAction(Number(gpBtn.dataset.absIdx), gpBtn.dataset.genPerm === '1');
      return;
    }
    const askOpt = e.target.closest('[data-ask-key]');
    if (askOpt) {
      const key = askOpt.dataset.askKey;
      const qi = Number(askOpt.dataset.qIdx);
      const oid = askOpt.dataset.optId;
      const multi = askOpt.dataset.multi === '1';
      const d = state.askDrafts.get(key);
      if (d && d[qi]) {
        if (multi) {
          if (d[qi].selected.has(oid)) d[qi].selected.delete(oid);
          else d[qi].selected.add(oid);
        } else {
          d[qi].selected.clear();
          d[qi].selected.add(oid);
        }
        streamCtrl.renderStream();
      }
      return;
    }
    const askSub = e.target.closest('[data-ask-submit]');
    if (askSub) {
      submitAskQuestion(Number(askSub.dataset.absIdx), askSub.dataset.askSubmit === 'cancel');
      return;
    }
    const forkBtn = e.target.closest('[data-fork-step]');
    if (forkBtn) {
      handleForkConversation(Number(forkBtn.dataset.forkStep));
      return;
    }
    const fbBtn = e.target.closest('[data-feedback-dir]');
    if (fbBtn) {
      handleMessageFeedback(Number(fbBtn.dataset.absIdx), fbBtn.dataset.feedbackDir, fbBtn.dataset.messageId || '');
      return;
    }
    const undoBtn = e.target.closest('[data-undo-step]');
    if (undoBtn) {
      if (undoBtn.disabled) {
        showToast(t('任务运行中，请先停止再撤回'));
        return;
      }
      const copyKey = undoBtn.dataset.undoCopyKey || '';
      const draftText = copyKey ? state.rawTextByKey.get(copyKey) || '' : '';
      handleUndoMessage(Number(undoBtn.dataset.undoStep), draftText);
      return;
    }
    const img = e.target.closest('.msg-media img, .md-img');
    if (img) {
      const src = img.dataset?.fullSrc || img.getAttribute('src');
      if (src) openLightbox(src);
    }
  });

  $('confirm-dialog')?.addEventListener('click', (e) => {
    const act = e.target.closest('[data-confirm-action]');
    if (!act) return;
    closeConfirmDialog(act.dataset.confirmAction === 'confirm');
  });

  $('lightbox')?.addEventListener('click', (e) => {
    if (e.target === $('lightbox') || e.target.closest('#btn-lightbox-close')) {
      closeLightbox();
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (confirmResolver) {
      closeConfirmDialog(false);
      return;
    }
    if (!$('lightbox')?.classList.contains('hidden')) {
      closeLightbox();
      return;
    }
    if (state.permissionMenuOpen) {
      closePermissionPopover();
    }
  });

  document.addEventListener('click', (e) => {
    const closeBtn = e.target.closest('[data-close-modal]');
    if (closeBtn) {
      if (closeBtn.dataset.closeModal === 'modal-new') wsPickerCtrl.close();
      $(closeBtn.dataset.closeModal)?.classList.add('hidden');
    }

    const copyBtn = e.target.closest('[data-copy-code]');
    if (copyBtn) {
      const code = copyBtn.closest('.code-block')?.querySelector('pre code')?.textContent || '';
      navigator.clipboard
        ?.writeText(code)
        .then(() => {
          flashCopyFeedback(copyBtn);
          showToast(t('代码已复制'));
        })
        .catch(() => showToast(t('复制失败')));
      return;
    }

    const copyRawBtn = e.target.closest('[data-copy-raw]');
    if (copyRawBtn) {
      const raw = state.rawTextByKey.get(copyRawBtn.dataset.copyRaw) || '';
      navigator.clipboard
        ?.writeText(raw)
        .then(() => {
          flashCopyFeedback(copyRawBtn);
          showToast(t('已复制到剪贴板'));
        })
        .catch(() => showToast(t('复制失败')));
    }

    if (state.modelMenuOpen && !e.target.closest('#model-popover') && !e.target.closest('#btn-model-picker')) {
      modelCtrl.closeModelPopover();
    }
    if (state.workspaceMenuOpen && !e.target.closest('#ws-picker')) {
      wsPickerCtrl.close();
    }
    if (state.contextMenuOpen && !e.target.closest('#context-popover') && !e.target.closest('#btn-add-context')) {
      ctxCtrl.close();
    }
    if (state.permissionMenuOpen && !e.target.closest('#permission-popover') && !e.target.closest('#btn-permission-picker')) {
      closePermissionPopover();
    }
  });

  $('btn-add-context')?.addEventListener('click', (e) => {
    e.stopPropagation();
    ctxCtrl.toggle();
  });

  $('context-popover')?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (e.target.closest('[data-ctx-close]')) {
      // Allow native <label for="..."> to trigger file input, then close menu
      setTimeout(() => ctxCtrl.close(), 0);
      return;
    }
    if (e.target.closest('[data-ctx-back]')) {
      state.contextMenuView = 'root';
      ctxCtrl.renderPopover();
      return;
    }
    const ins = e.target.closest('[data-ctx-insert]');
    if (ins) {
      ctxCtrl.close();
      ctxCtrl.insertTextAtCursor(ins.dataset.ctxInsert);
      return;
    }
    const act = e.target.closest('[data-ctx-action]');
    if (act) ctxCtrl.handlePopoverAction(act.dataset.ctxAction);
  });

  $('btn-add-image')?.addEventListener('click', () => {
    ctxCtrl.close();
    modelCtrl.closeModelPopover();
    closePermissionPopover();
  });

  $('context-image-input')?.addEventListener('change', (e) => {
    ctxCtrl.addFiles(e.target.files);
    e.target.value = '';
  });

  $('context-file-input')?.addEventListener('change', (e) => {
    ctxCtrl.addFiles(e.target.files);
    e.target.value = '';
  });

  $('composer-attachments')?.addEventListener('click', (e) => {
    const rm = e.target.closest('[data-remove-att]');
    if (rm) {
      ctxCtrl.removeAttachment(rm.dataset.removeAtt);
      return;
    }
    const previewImg = e.target.closest('.att-thumb img');
    if (previewImg) {
      const src = previewImg.dataset?.previewSrc || previewImg.getAttribute('src');
      if (src) openLightbox(src);
    }
  });

  const sendFormEl = $('send-form');
  sendFormEl?.addEventListener('dragover', (e) => {
    if (e.dataTransfer?.types && Array.from(e.dataTransfer.types).includes('Files')) {
      e.preventDefault();
      sendFormEl.classList.add('drag-over');
    }
  });
  sendFormEl?.addEventListener('dragleave', (e) => {
    if (!sendFormEl.contains?.(e.relatedTarget)) {
      sendFormEl.classList.remove('drag-over');
    }
  });
  sendFormEl?.addEventListener('drop', (e) => {
    sendFormEl.classList.remove('drag-over');
    if (e.dataTransfer?.files?.length) {
      e.preventDefault();
      ctxCtrl.addFiles(e.dataTransfer.files);
    }
  });

  $('btn-workspace-picker')?.addEventListener('click', (e) => {
    e.stopPropagation();
    wsPickerCtrl.toggle();
  });

  $('ws-picker-search')?.addEventListener('input', (e) => {
    state.workspaceSearch = e.target.value;
    wsPickerCtrl.renderPopover();
  });

  $('workspace-popover')?.addEventListener('click', (e) => {
    e.stopPropagation();
    const row = e.target.closest('[data-pick-ws]');
    if (row) {
      wsPickerCtrl.select(row.dataset.pickWs, row.dataset.pickProjectId || '');
      syncPermissionTrigger();
      if (state.permissionMenuOpen) renderPermissionPopover();
    }
  });

  $('btn-new-conv')?.addEventListener('click', () => startNewDraftConversation());

  $('btn-model-picker')?.addEventListener('click', (e) => {
    e.stopPropagation();
    ctxCtrl.close();
    closePermissionPopover();
    if (state.modelMenuOpen) {
      modelCtrl.closeModelPopover();
    } else {
      modelCtrl.openModelPopover([]);
    }
  });

  $('model-popover')?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (e.target.closest('[data-qp-refresh]')) {
      modelCtrl.loadModels();
      modelCtrl.loadQuota();
      showToast(t('正在刷新额度…'));
      return;
    }
    if (e.target.closest('[data-mp-open-usage]')) {
      modelCtrl.openUsageView();
      return;
    }
    if (e.target.closest('[data-mp-back]')) {
      if (state.modelMenuView === 'usage') {
        state.modelMenuView = 'models';
      } else {
        state.modelMenuPath = state.modelMenuPath.slice(0, -1);
      }
      modelCtrl.renderModelPicker();
      return;
    }
    const openSeg = e.target.closest('[data-open-segment]');
    if (openSeg) {
      state.modelMenuPath = state.modelMenuPath.concat(openSeg.dataset.openSegment);
      modelCtrl.renderModelPicker();
      return;
    }
    const pick = e.target.closest('[data-pick-model]');
    if (pick) modelCtrl.selectModel(pick.dataset.pickModel);
  });

  const compInput = $('composer-input');
  compInput?.addEventListener('input', () => {
    resizeComposerInput(compInput);
    saveCurrentComposerDraft();
    syncComposerActionState();
  });
  compInput?.addEventListener('paste', (e) => {
    const items = Array.from(e.clipboardData?.items || []);
    const imgFiles = items
      .filter((it) => it.kind === 'file' && it.type.startsWith('image/'))
      .map((it) => it.getAsFile())
      .filter(Boolean);
    if (imgFiles.length) {
      e.preventDefault();
      ctxCtrl.addFiles(imgFiles);
    }
  });
  compInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      handleSend();
    }
  });
  $('send-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    handleSend();
  });

  function playNotifyChime() {
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (typeof Ctx !== 'function') return;
      const ctx = new Ctx();
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(660, now);
      osc.frequency.exponentialRampToValueAtTime(880, now + 0.09);
      gain.gain.setValueAtTime(0.06, now);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.22);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.23);
      osc.onended = () => {
        try {
          ctx.close();
        } catch {}
      };
    } catch {
      // Ignore autoplay restrictions
    }
  }

  function hideInAppBanner() {
    clearTimeout(state.notifyBannerTimer);
    state.notifyBannerTimer = null;
    state.notifyBannerConvId = '';
    state.notifyBannerType = '';
    $('notify-banner')?.classList.add('hidden');
  }

  function showInAppBanner(ev) {
    const banner = $('notify-banner');
    const icEl = $('notify-banner-ic');
    const titleEl = $('notify-banner-title');
    const bodyEl = $('notify-banner-body');
    if (!banner || !titleEl || !bodyEl) return;

    const type = String(ev?.type || 'task_completed');
    state.notifyBannerConvId = String(ev?.conversationId || '');
    state.notifyBannerType = type;

    banner.classList.remove('is-approval', 'is-completed', 'is-error', 'hidden');
    if (type === 'approval_required') {
      banner.classList.add('is-approval');
      if (icEl) icEl.innerHTML = SVG_ICONS.waitingApproval;
    } else if (type === 'task_error') {
      banner.classList.add('is-error');
      if (icEl) icEl.innerHTML = SVG_ICONS.warnTriangle;
    } else {
      banner.classList.add('is-completed');
      if (icEl) icEl.innerHTML = '<span class="conv-unread-dot"></span>';
    }

    titleEl.textContent = ev?.title || (type === 'approval_required' ? t('等待审批') : type === 'task_error' ? t('任务出错') : t('任务完成'));
    bodyEl.textContent = ev?.body || '';

    if (ev?.soundEnabled) playNotifyChime();

    clearTimeout(state.notifyBannerTimer);
    const ttl = type === 'approval_required' ? 10_000 : 6000;
    state.notifyBannerTimer = setTimeout(hideInAppBanner, ttl);
  }

  $('notify-banner-open')?.addEventListener('click', () => {
    const targetId = state.notifyBannerConvId;
    const isApproval = state.notifyBannerType === 'approval_required';
    hideInAppBanner();
    if (targetId) {
      openConversation(targetId, { scrollToApproval: isApproval });
    }
  });

  $('notify-banner-close')?.addEventListener('click', () => {
    hideInAppBanner();
  });

  const PRESENCE_HEARTBEAT_MS = 15_000;
  const PRESENCE_DEDUPE_MS = 2_000;
  const FALLBACK_POLL_MS = 15_000;

  function reportPresence({ beacon = false, forceHidden = false, force = false } = {}) {
    try {
      const visible = forceHidden ? false : document.visibilityState === 'visible';
      const activeId = state.activeId || '';
      const viewingActive = Boolean(visible && activeId && isViewingConversation(activeId));
      const stepCount = viewingActive ? Math.max(state.endOffset || 0, Number(state.activeSummary?.stepCount || 0)) : 0;
      const msg = {
        clientId: state.clientId,
        visible,
        activeId,
        viewingActive,
        stepCount,
      };
      const payload = JSON.stringify(msg);
      const now = Date.now();
      if (!force && !beacon && payload === state.lastPresenceSig && now - state.lastPresenceAt < PRESENCE_DEDUPE_MS) {
        return;
      }
      state.lastPresenceSig = payload;
      state.lastPresenceAt = now;

      const savedSession = getSavedSession();
      if (beacon && typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
        const qs = savedSession ? `?session=${encodeURIComponent(savedSession)}` : '';
        const body = typeof Blob === 'function' ? new Blob([payload], { type: 'application/json' }) : payload;
        navigator.sendBeacon(`/api/notifications/presence${qs}`, body);
        return;
      }
      if (
        !beacon &&
        state.wsConnected &&
        state.ws &&
        typeof state.ws.send === 'function' &&
        (state.ws.readyState === undefined || state.ws.readyState === 1)
      ) {
        try {
          state.ws.send(JSON.stringify({ type: 'presence', ...msg }));
          return;
        } catch {
          // Fall back to HTTP below if the socket just closed
        }
      }
      const headers = { 'Content-Type': 'application/json' };
      if (savedSession) headers['X-AGLR-Session'] = savedSession;
      fetch('/api/notifications/presence', {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers,
        body: payload,
      }).catch(() => {});
    } catch {
      // non-fatal
    }
  }

  function syncFallbackPoll() {
    if (state.sseConnected) {
      clearTimeout(state.fallbackPollTimer);
      state.fallbackPollTimer = null;
      return;
    }
    if (state.fallbackPollTimer) return;
    state.fallbackPollTimer = setTimeout(() => {
      state.fallbackPollTimer = null;
      if (state.sseConnected) return;
      if (document.visibilityState === 'visible') {
        loadConversations({ silent: true }).finally(syncFallbackPoll);
      } else {
        syncFallbackPoll();
      }
    }, FALLBACK_POLL_MS);
  }

  function schedulePresenceHeartbeat() {
    clearTimeout(state.presenceTimer);
    state.presenceTimer = setTimeout(() => {
      state.presenceTimer = null;
      if (document.visibilityState === 'visible') {
        reportPresence({ force: true });
      }
      schedulePresenceHeartbeat();
    }, PRESENCE_HEARTBEAT_MS);
  }

  function connectNotificationStream() {
    if (typeof EventSource !== 'function') {
      state.sseConnected = false;
      syncFallbackPoll();
      return;
    }
    if (state.notifySource) {
      try {
        state.notifySource.close();
      } catch {}
      state.notifySource = null;
    }
    const qs = new URLSearchParams({ clientId: state.clientId });
    const savedSession = getSavedSession();
    if (savedSession) qs.set('session', savedSession);
    const es = new EventSource(`/api/notifications/stream?${qs.toString()}`);
    state.notifySource = es;

    es.addEventListener('hello', () => {
      state.sseConnected = true;
      syncFallbackPoll();
      reportPresence();
    });
    es.addEventListener('conversations', (e) => {
      let data;
      try {
        data = JSON.parse(e.data || '{}');
      } catch {
        return;
      }
      state.sseConnected = true;
      syncFallbackPoll();
      applyConversationsPayload(data);
    });
    es.addEventListener('health', (e) => {
      let data;
      try {
        data = JSON.parse(e.data || '{}');
      } catch {
        return;
      }
      if (typeof data?.lsCount === 'number') {
        state.lsCount = data.lsCount;
        renderHealthPill();
      }
    });
    es.addEventListener('revoked', () => {
      try {
        es.close();
      } catch {}
      clearSavedSession();
      location.replace('/__aglr/pair');
    });
    es.addEventListener('notify', (e) => {
      let ev;
      try {
        ev = JSON.parse(e.data || '{}');
      } catch {
        return;
      }
      if (!state.sseConnected) loadConversations({ silent: true });
      if (!ev?.conversationId || !isViewingConversation(ev.conversationId)) {
        showInAppBanner(ev);
      }
    });
    es.onerror = () => {
      state.sseConnected = false;
      syncFallbackPoll();
    };
  }

  document.addEventListener('visibilitychange', () => {
    const isVisible = document.visibilityState === 'visible';
    if (isVisible && state.activeId && isViewingConversation(state.activeId)) {
      if (markConversationSeen(state.activeId, state.activeSummary, { stepsOverride: state.endOffset })) {
        renderConversationList();
        updateBackButtonBadge();
      }
    }
    reportPresence({ beacon: !isVisible, force: true });
    if (isVisible) {
      if (!state.models.length) modelCtrl.loadModels();
      if (!state.sseConnected) loadConversations({ silent: true });
      if (state.activeId && !state.permissionModeByConv.has(state.activeId)) {
        void loadConversationPermission(state.activeId);
      }
      if (state.activeId && !state.wsConnected) {
        state.reconnectDelay = 300;
        connectWs(state.activeId, state.endOffset, state.gen);
      }
    }
  });
  window.addEventListener('pagehide', () => {
    reportPresence({ beacon: true, forceHidden: true, force: true });
  });
  window.addEventListener('online', () => {
    reportPresence({ force: true });
    if (!state.sseConnected) loadConversations({ silent: true });
    if (state.activeId && !state.wsConnected) {
      state.reconnectDelay = 300;
      connectWs(state.activeId, state.endOffset, state.gen);
    }
  });

  async function ensureSessionBackup() {
    if (getSavedSession()) return;
    try {
      const res = await fetch('/__aglr/auth/restore', {
        method: 'POST',
        cache: 'no-store',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      if (!res || !res.ok) return;
      const data = typeof res.json === 'function' ? await res.json().catch(() => ({})) : {};
      if (data?.ok && data.sessionToken) {
        saveSession(data.sessionToken);
      }
    } catch {
      // non-fatal
    }
  }

  // Boot
  restoreComposerDraft('__draft__');
  syncComposerActionState();
  syncPermissionTrigger();
  ensureSessionBackup();
  renderHealthPill();
  loadSettings();
  modelCtrl.loadModels();
  loadWorkspaces();
  connectNotificationStream();
  reportPresence();
  loadConversations()
    .then(() => {
      if (initialDeepLinkConvId) {
        const targetId = initialDeepLinkConvId;
        initialDeepLinkConvId = '';
        openConversation(targetId, { scrollToApproval: true });
      }
    })
    .finally(() => {
      syncFallbackPoll();
      schedulePresenceHeartbeat();
    });
})();
