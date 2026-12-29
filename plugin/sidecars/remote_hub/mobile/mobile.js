/**
 * Antigravity LAN Remote Mobile PWA Frontend.
 *
 * Features:
 *  - Instant QR #token exchange & 6-digit PIN login
 *  - Auto-reconnecting LAN WebSocket with live RTT measurement & delta catch-up
 *  - Smooth conversation list with live run-state indicators, search, and filters
 *  - Collapsible thoughts & grouped tool-call cards with lazy full-step loading
 *  - Artifacts browser (Markdown + images)
 *  - Dual official send modes: Desktop Aux Pane direct follow-up & CreateConversation
 */
(() => {
  const $ = (id) => document.getElementById(id);
  const esc = window.escHtml;
  const renderMd = window.renderMarkdown;
  const SESSION_KEY = 'aglr_session_fallback';
  const THEME_KEY = 'aglr_theme';

  const state = {
    authenticated: false,
    device: null,
    conversations: [],
    projects: [],
    filter: 'all',
    search: '',
    activeConvId: '',
    activeConv: null,
    stepsByIndex: new Map(),
    stepOrder: [],
    epoch: 0,
    artifacts: [],
    activeTab: 'chat', // 'chat' | 'artifacts'
    bridge: null,
    allowDesktopSend: true,
    ws: null,
    wsConnected: false,
    rttMs: null,
    reconnectDelay: 250,
    reconnectTimer: null,
    pingTimer: null,
    stickBottom: true,
    expandedDetails: new Set(),
    fullStepsCache: new Map(),
  };

  // ---- Theme management ----
  function applyTheme(theme) {
    const resolved =
      theme === 'light' || theme === 'dark'
        ? theme
        : window.matchMedia('(prefers-color-scheme: light)').matches
          ? 'light'
          : 'dark';
    document.documentElement.dataset.theme = resolved;
    const meta = $('meta-theme-color');
    if (meta) meta.setAttribute('content', resolved === 'light' ? '#f4f6fa' : '#0b0f17');
  }
  applyTheme(localStorage.getItem(THEME_KEY) || 'auto');

  // ---- Toast ----
  let toastTimer = null;
  function showToast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), 2400);
  }

  // ---- API helper ----
  function authHeaders(extra = {}) {
    const h = { ...extra };
    const fallbackToken = localStorage.getItem(SESSION_KEY);
    if (fallbackToken) h['Authorization'] = `Bearer ${fallbackToken}`;
    return h;
  }

  async function api(path, { method = 'GET', body } = {}) {
    const init = {
      method,
      credentials: 'same-origin',
      headers: authHeaders(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    };
    if (body !== undefined) init.body = JSON.stringify(body);
    const res = await fetch(path, init);
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && state.authenticated) {
      handleLoggedOut('配对已失效，请重新扫码连接');
    }
    return { ok: res.ok, status: res.status, data };
  }

  function formatRel(isoOrMs) {
    if (!isoOrMs) return '';
    const ts = typeof isoOrMs === 'number' ? isoOrMs : Date.parse(isoOrMs);
    if (!Number.isFinite(ts)) return '';
    const diff = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (diff < 15) return '刚刚';
    if (diff < 60) return `${diff}秒前`;
    if (diff < 3600) return `${Math.floor(diff / 60)}分钟前`;
    if (diff < 86400) return `${Math.floor(diff / 3600)}小时前`;
    return `${Math.floor(diff / 86400)}天前`;
  }

  function setRttUi(status, label) {
    for (const id of ['rtt-pill-list', 'rtt-pill-chat']) {
      const el = $(id);
      if (!el) continue;
      el.className = `rtt-pill${id === 'rtt-pill-chat' ? ' sm' : ''} ${status}`;
      const txt = el.querySelector('.rtt-text');
      if (txt) txt.textContent = label;
    }
  }

  // ---- Pairing & Auth ----
  function showPairScreen(message) {
    $('view-app').classList.add('hidden');
    $('view-pair').classList.remove('hidden');
    if (message) {
      $('pair-error').textContent = message;
      $('pair-error').classList.remove('hidden');
    } else {
      $('pair-error').classList.add('hidden');
    }
  }

  function showAppScreen() {
    $('view-pair').classList.add('hidden');
    $('view-app').classList.remove('hidden');
  }

  function handleLoggedOut(reason) {
    state.authenticated = false;
    state.device = null;
    localStorage.removeItem(SESSION_KEY);
    clearTimeout(state.reconnectTimer);
    clearInterval(state.pingTimer);
    if (state.ws) {
      try { state.ws.close(); } catch {}
      state.ws = null;
    }
    showPairScreen(reason);
  }

  async function exchangePairing(payload) {
    $('pair-error').classList.add('hidden');
    $('pair-submit-btn').disabled = true;
    try {
      const res = await fetch('/api/pair/exchange', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        $('pair-error').textContent = data.error || '配对失败，请重新扫码';
        $('pair-error').classList.remove('hidden');
        return false;
      }
      if (data.sessionToken) localStorage.setItem(SESSION_KEY, data.sessionToken);
      state.authenticated = true;
      state.device = data.device;
      showAppScreen();
      showToast('局域网配对成功');
      bootAuthenticatedApp();
      return true;
    } catch {
      $('pair-error').textContent = '无法连接电脑端服务，请确认手机与电脑在同一 Wi-Fi 下';
      $('pair-error').classList.remove('hidden');
      return false;
    } finally {
      $('pair-submit-btn').disabled = false;
    }
  }

  async function checkBootstrapAuth() {
    // 1. Check URL #fragment token from QR code scan
    const hashToken = (location.hash || '').replace(/^#/, '').trim();
    if (hashToken && /^[0-9a-f]{24,}$/i.test(hashToken)) {
      history.replaceState(null, '', '/');
      $('view-pair').classList.remove('hidden');
      $('pair-status-text').textContent = '正在完成扫码安全认证…';
      const ok = await exchangePairing({ token: hashToken });
      if (ok) return;
      $('pair-status-text').textContent = '请输入电脑端 LAN Remote 面板上的 6 位配对码，或重新扫码。';
      return;
    }

    // 2. Check existing HttpOnly cookie / fallback Bearer session
    const res = await api('/api/auth/me');
    if (res.ok && res.data.authenticated) {
      state.authenticated = true;
      state.device = res.data.device;
      showAppScreen();
      bootAuthenticatedApp();
    } else {
      showPairScreen();
    }
  }

  // ---- WebSocket with instant reconnect & delta catch-up ----
  function connectWs() {
    if (!state.authenticated) return;
    clearTimeout(state.reconnectTimer);
    if (state.ws && (state.ws.readyState === WebSocket.OPEN || state.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }

    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const fallback = localStorage.getItem(SESSION_KEY);
    const qs = fallback ? `?session=${encodeURIComponent(fallback)}` : '';
    const ws = new WebSocket(`${proto}//${location.host}/ws${qs}`);
    state.ws = ws;

    ws.onopen = () => {
      state.wsConnected = true;
      state.reconnectDelay = 250;
      $('ws-banner').classList.add('hidden');
      setRttUi('ok', state.rttMs !== null ? `LAN · ${state.rttMs}ms` : 'LAN 已直连');

      // Send immediate latency probe
      ws.send(JSON.stringify({ type: 'ping', ts: Date.now() }));

      // Re-subscribe to active conversation with delta catch-up!
      if (state.activeConvId) {
        const lastIdx = state.stepOrder.length ? state.stepOrder[state.stepOrder.length - 1] : -1;
        ws.send(JSON.stringify({
          type: 'subscribe',
          conversationId: state.activeConvId,
          afterStepIndex: lastIdx,
        }));
      }

      clearInterval(state.pingTimer);
      state.pingTimer = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'ping', ts: Date.now() }));
        }
      }, 10_000);
    };

    ws.onmessage = (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }

      if (msg.type === 'pong' && typeof msg.ts === 'number') {
        state.rttMs = Math.max(1, Date.now() - msg.ts);
        setRttUi('ok', `LAN · ${state.rttMs}ms`);
      } else if (msg.type === 'welcome' || msg.type === 'bridge_status') {
        if (msg.bridge) state.bridge = msg.bridge;
        if (typeof msg.allowDesktopSend === 'boolean') state.allowDesktopSend = msg.allowDesktopSend;
        renderConversationList();
        renderComposerMode();
      } else if (msg.type === 'steps_snapshot' && msg.conversationId === state.activeConvId) {
        state.stepsByIndex.clear();
        state.stepOrder = [];
        state.epoch = msg.epoch || 0;
        mergeSteps(msg.steps || []);
        if (Array.isArray(msg.artifacts)) {
          state.artifacts = msg.artifacts;
          updateArtifactBadge();
        }
        renderStream();
      } else if (msg.type === 'steps_delta' && msg.conversationId === state.activeConvId) {
        mergeSteps(msg.steps || []);
        if (Array.isArray(msg.artifacts)) {
          state.artifacts = msg.artifacts;
          updateArtifactBadge();
        }
        renderStream();
      } else if (msg.type === 'revoked') {
        handleLoggedOut(msg.reason || '此设备配对已被移除');
      }
    };

    ws.onclose = (ev) => {
      state.wsConnected = false;
      clearInterval(state.pingTimer);
      if (ev.code === 4401) {
        handleLoggedOut('此设备已被电脑端踢出，请重新扫码');
        return;
      }
      if (!state.authenticated) return;
      setRttUi('err', '重连中…');
      $('ws-banner').classList.remove('hidden');
      const delay = state.reconnectDelay;
      state.reconnectDelay = Math.min(3000, Math.round(state.reconnectDelay * 1.6));
      state.reconnectTimer = setTimeout(connectWs, delay);
    };

    ws.onerror = () => {
      try { ws.close(); } catch {}
    };
  }

  // Instant reconnect on phone unlock / returning to tab
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && state.authenticated) {
      if (!state.wsConnected) {
        state.reconnectDelay = 250;
        connectWs();
      } else if (state.ws?.readyState === WebSocket.OPEN) {
        state.ws.send(JSON.stringify({ type: 'ping', ts: Date.now() }));
      }
      loadConversations({ silent: true });
    }
  });
  window.addEventListener('online', () => {
    if (state.authenticated) {
      state.reconnectDelay = 250;
      connectWs();
    }
  });

  // ---- Conversations List ----
  async function loadConversations({ silent = false } = {}) {
    if (!state.authenticated) return;
    const includeArchived = state.filter === 'archived' ? '1' : '0';
    const res = await api(`/api/conversations?includeArchived=${includeArchived}&pageSize=60`);
    if (!res.ok) {
      if (!silent) showToast(res.data.error || '加载会话失败');
      return;
    }
    state.conversations = res.data.conversations || [];
    state.projects = res.data.projects || [];
    if (res.data.bridge) state.bridge = res.data.bridge;
    if (typeof res.data.allowDesktopSend === 'boolean') state.allowDesktopSend = res.data.allowDesktopSend;

    // Update active conversation metadata if open
    if (state.activeConvId) {
      const fresh = state.conversations.find((c) => c.id === state.activeConvId);
      if (fresh) {
        state.activeConv = fresh;
        renderChatHeader();
      }
    }
    renderConversationList();
    renderProjectOptions();
    renderComposerMode();
  }

  function filteredConversations() {
    const q = state.search.trim().toLowerCase();
    return state.conversations.filter((c) => {
      if (state.filter === 'running' && c.runState !== 'RUN_STATE_RUNNING') return false;
      if (state.filter === 'starred' && !c.starred && !c.pinned) return false;
      if (state.filter === 'archived' && !c.archived) return false;
      if (state.filter !== 'archived' && c.archived) return false;
      if (q) {
        const hay = `${c.title || ''} ${c.summary || ''} ${c.id}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  function renderConversationList() {
    const listEl = $('conv-list');
    const items = filteredConversations();
    const desktopConvId = state.bridge?.desktopPane?.conversationId || '';

    if (items.length === 0) {
      listEl.innerHTML = '<div class="list-empty">没有符合条件的会话</div>';
      return;
    }

    listEl.innerHTML = items
      .map((c) => {
        const isActive = c.id === state.activeConvId;
        const isDesktop = Boolean(desktopConvId && desktopConvId === c.id);
        const running = c.runState === 'RUN_STATE_RUNNING';
        const title = c.title || c.summary || '未命名会话';
        const badges = [];
        if (isDesktop) badges.push('<span class="mini-tag desktop">桌面当前</span>');
        if (c.pinned) badges.push('<span class="mini-tag">📌 置顶</span>');
        if (c.starred) badges.push('<span class="mini-tag">⭐ 星标</span>');
        if (c.archived) badges.push('<span class="mini-tag">已归档</span>');
        return `
          <div class="conv-item ${isActive ? 'active' : ''}" data-conv-id="${esc(c.id)}" role="listitem">
            <div class="conv-main">
              <div class="conv-top">
                ${running ? '<span class="run-dot" title="正在运行"></span>' : ''}
                <span class="conv-name">${esc(title)}</span>
              </div>
              ${c.title && c.summary ? `<div class="conv-summary">${esc(c.summary)}</div>` : ''}
              <div class="conv-foot">
                <span>${esc(formatRel(c.updateTime))}</span>
                ${badges.join('')}
              </div>
            </div>
            <button type="button" class="conv-more" data-conv-menu="${esc(c.id)}" aria-label="会话操作">⋮</button>
          </div>`;
      })
      .join('');
  }

  function renderProjectOptions() {
    const sel = $('new-conv-project');
    const prev = sel.value;
    const opts = ['<option value="">默认桌面工作区</option>'];
    for (const p of state.projects) {
      opts.push(`<option value="${esc(p.id)}">${esc(p.label)}</option>`);
    }
    sel.innerHTML = opts.join('');
    if (prev) sel.value = prev;
  }

  // ---- Active Conversation & Transcript Rendering ----
  function mergeSteps(steps) {
    for (const step of steps) {
      if (typeof step.stepIndex !== 'number') continue;
      const existed = state.stepsByIndex.has(step.stepIndex);
      state.stepsByIndex.set(step.stepIndex, step);
      if (!existed) state.stepOrder.push(step.stepIndex);
    }
    state.stepOrder.sort((a, b) => a - b);
  }

  async function openConversation(convId) {
    state.activeConvId = convId;
    state.activeConv = state.conversations.find((c) => c.id === convId) || { id: convId };
    state.stepsByIndex.clear();
    state.stepOrder = [];
    state.artifacts = [];
    state.activeTab = 'chat';
    state.stickBottom = true;
    state.expandedDetails.clear();

    $('view-app').classList.add('in-chat');
    $('artifacts-view').classList.add('hidden');
    $('chat-stream').classList.remove('hidden');
    $('btn-tab-toggle').classList.remove('active');
    $('chat-stream').innerHTML = '<div class="list-empty">正在读取会话流…</div>';

    renderConversationList();
    renderChatHeader();
    renderComposerMode();

    const res = await api(`/api/conversations/${encodeURIComponent(convId)}`);
    if (!res.ok) {
      $('chat-stream').innerHTML = `<div class="list-empty">${esc(res.data.error || '加载失败')}</div>`;
      return;
    }
    if (state.activeConvId !== convId) return; // switched away

    if (res.data.conversation) state.activeConv = res.data.conversation;
    if (res.data.bridge) state.bridge = res.data.bridge;
    state.artifacts = res.data.artifacts || [];
    state.epoch = res.data.epoch || 0;
    mergeSteps(res.data.steps || []);

    renderChatHeader();
    updateArtifactBadge();
    renderComposerMode();
    renderStream();

    if (state.ws && state.ws.readyState === WebSocket.OPEN) {
      const lastIdx = state.stepOrder.length ? state.stepOrder[state.stepOrder.length - 1] : -1;
      state.ws.send(JSON.stringify({ type: 'subscribe', conversationId: convId, afterStepIndex: lastIdx }));
    }
  }

  function inferIsRunning() {
    if (state.activeConv?.runState === 'RUN_STATE_RUNNING') return true;
    if (!state.stepOrder.length) return false;
    const last = state.stepsByIndex.get(state.stepOrder[state.stepOrder.length - 1]);
    if (!last) return false;
    return last.status === 'RUNNING' || last.kind === 'user' || (last.kind === 'assistant' && last.toolCalls?.length > 0);
  }

  function renderChatHeader() {
    const c = state.activeConv;
    if (!c) return;
    $('chat-title').textContent = c.title || c.summary || '未命名会话';
    const running = inferIsRunning();
    $('chat-run-dot').classList.toggle('hidden', !running);
    $('chat-meta').textContent = running ? '运行中' : formatRel(c.updateTime);

    const canToggleDesktop = Boolean(state.bridge?.desktopPane?.online && state.bridge?.desktopPane?.canToggleConversation);
    $('btn-open-desktop').classList.toggle('hidden', !canToggleDesktop || state.bridge?.desktopPane?.conversationId === c.id);
  }

  function updateArtifactBadge() {
    $('artifact-count').textContent = String(state.artifacts.length);
  }

  // Group contiguous tool_calls + tool_results cleanly so mobile scrolling stays crisp
  function buildTimelineBlocks() {
    const steps = state.stepOrder.map((idx) => state.stepsByIndex.get(idx)).filter(Boolean);
    const blocks = [];
    let i = 0;

    while (i < steps.length) {
      const s = steps[i];
      if (s.kind === 'user') {
        blocks.push({ type: 'user', step: s });
        i++;
        continue;
      }
      if (s.kind === 'error') {
        blocks.push({ type: 'error', step: s });
        i++;
        continue;
      }
      if (s.kind === 'assistant') {
        const hasTools = Array.isArray(s.toolCalls) && s.toolCalls.length > 0;
        if (hasTools) {
          // Pair subsequent tool_result steps with this assistant's toolCalls
          const pairedResults = [];
          let j = i + 1;
          while (j < steps.length && steps[j].kind === 'tool_result' && pairedResults.length < s.toolCalls.length) {
            pairedResults.push(steps[j]);
            j++;
          }
          // Merge into previous tool_group if consecutive and no visible reply text
          const prev = blocks[blocks.length - 1];
          if (!s.text && prev && prev.type === 'tool_group') {
            if (s.thinking) prev.thoughts.push({ stepIndex: s.stepIndex, text: s.thinking });
            s.toolCalls.forEach((tc, k) => {
              prev.calls.push({ call: tc, result: pairedResults[k] || null, stepIndex: s.stepIndex });
            });
          } else {
            blocks.push({
              type: 'tool_group',
              key: `tg-${s.stepIndex}`,
              model: s.model,
              createdAt: s.createdAt,
              thoughts: s.thinking ? [{ stepIndex: s.stepIndex, text: s.thinking }] : [],
              calls: s.toolCalls.map((tc, k) => ({ call: tc, result: pairedResults[k] || null, stepIndex: s.stepIndex })),
              text: s.text || '',
            });
          }
          i = j;
          continue;
        }
        // Final assistant reply
        blocks.push({ type: 'assistant', step: s });
        i++;
        continue;
      }
      // Standalone tool_result (rare)
      blocks.push({ type: 'orphan_result', step: s });
      i++;
    }
    return blocks;
  }

  function renderToolCallItem(entry, idx) {
    const { call, result } = entry;
    const key = `tool-${entry.stepIndex}-${idx}`;
    const openAttr = state.expandedDetails.has(key) ? ' open' : '';
    const statusCls = result
      ? result.exitCode && result.exitCode !== 0
        ? 'fail'
        : 'ok'
      : '';
    const statusText = result
      ? result.exitCode !== null
        ? `exit ${result.exitCode}`
        : result.status === 'DONE'
          ? '✓'
          : '…'
      : '运行中';

    const cachedFull = result && state.fullStepsCache.get(result.stepIndex);
    const outText = cachedFull ? cachedFull.content : result?.preview || '';

    return `
      <details class="tool-item" data-detail-key="${esc(key)}"${openAttr}>
        <summary>
          <span class="tool-name">${esc(call.name)}</span>
          <span class="tool-arg">${esc(call.summary || '')}</span>
          <span class="tool-status ${statusCls}">${esc(statusText)}</span>
        </summary>
        <div class="tool-detail">
          <div class="tool-pre">${esc(JSON.stringify(call.args, null, 2))}</div>
          ${result ? `<div class="tool-pre">${esc(outText || '(无输出)')}</div>` : ''}
          ${result && result.truncated && !cachedFull
            ? `<button type="button" class="inline-action" style="margin-top:6px" data-load-full="${result.stepIndex}">加载完整输出</button>`
            : ''}
        </div>
      </details>`;
  }

  function renderStream() {
    const container = $('chat-stream');
    if (!state.activeConvId) return;

    const blocks = buildTimelineBlocks();
    if (blocks.length === 0) {
      container.innerHTML = '<div class="list-empty">会话刚创建，等待首条输出…</div>';
      return;
    }

    const html = blocks.map((b) => {
      if (b.type === 'user') {
        const mediaHtml = b.step.media?.length
          ? `<div class="msg-media">${b.step.media
              .map((p) => `<img src="/api/media?path=${encodeURIComponent(p)}" loading="lazy" alt="附件图片" data-zoom-img="1">`)
              .join('')}</div>`
          : '';
        return `<div class="msg-user">${esc(b.step.text)}${mediaHtml}</div>`;
      }

      if (b.type === 'error') {
        return `<div class="msg-error">⚠ ${esc(b.step.text)}</div>`;
      }

      if (b.type === 'tool_group') {
        const gKey = b.key;
        const openAttr = state.expandedDetails.has(gKey) ? ' open' : '';
        const thoughtHtml = b.thoughts.length
          ? `<details class="thought-box" data-detail-key="th-${esc(gKey)}"${state.expandedDetails.has(`th-${gKey}`) ? ' open' : ''}>
              <summary><span>💭 思考过程（${b.thoughts.reduce((n, t) => n + t.text.length, 0)} 字）</span><span>展开</span></summary>
              <div class="thought-body">${esc(b.thoughts.map((t) => t.text).join('\n\n'))}</div>
            </details>`
          : '';
        const toolsHtml = `
          <details class="tools-box" data-detail-key="${esc(gKey)}"${openAttr}>
            <summary><span>⚡ 执行了 ${b.calls.length} 步工具调用</span><span>详情</span></summary>
            <div class="tool-list">${b.calls.map(renderToolCallItem).join('')}</div>
          </details>`;
        const textHtml = b.text ? `<div class="msg-bubble md">${renderMd(b.text)}</div>` : '';
        return `<div class="msg-assistant">${thoughtHtml}${toolsHtml}${textHtml}</div>`;
      }

      if (b.type === 'assistant') {
        const s = b.step;
        const thKey = `th-${s.stepIndex}`;
        const thoughtHtml = s.thinking
          ? `<details class="thought-box" data-detail-key="${esc(thKey)}"${state.expandedDetails.has(thKey) ? ' open' : ''}>
              <summary><span>💭 思考过程（${s.thinking.length} 字）</span><span>展开</span></summary>
              <div class="thought-body">${esc(s.thinking)}</div>
            </details>`
          : '';
        const fullCached = state.fullStepsCache.get(s.stepIndex);
        const bodyText = fullCached ? fullCached.content : s.text;
        const moreBtn = s.truncated && !fullCached
          ? `<button type="button" class="inline-action" style="margin-top:8px" data-load-full="${s.stepIndex}">展开完整回复（已截断）</button>`
          : '';
        return `
          <div class="msg-assistant">
            ${thoughtHtml}
            <div class="msg-bubble md">${renderMd(bodyText || '*(空回复)*')}${moreBtn}</div>
            <div class="msg-meta">
              ${s.model ? `<span>${esc(s.model)}</span>` : ''}
              <span>${esc(formatRel(s.createdAt))}</span>
            </div>
          </div>`;
      }

      return '';
    });

    if (inferIsRunning()) {
      html.push('<div class="working-card"><span class="run-dot"></span><span>电脑端 Antigravity 正在处理中…</span></div>');
    }

    container.innerHTML = html.join('\n');
    renderChatHeader();
    if (state.stickBottom) {
      container.scrollTop = container.scrollHeight;
    }
  }

  // ---- Artifacts View ----
  function renderArtifactsList() {
    const listEl = $('artifacts-list');
    $('artifact-preview').classList.add('hidden');
    listEl.classList.remove('hidden');

    if (!state.artifacts.length) {
      listEl.innerHTML = '<div class="list-empty">当前会话暂无文档或图片产物</div>';
      return;
    }
    listEl.innerHTML = state.artifacts
      .map((a) => `
        <div class="art-item" data-art-name="${esc(a.name)}" data-art-kind="${esc(a.kind)}">
          <div>
            <div class="art-name">${a.kind === 'image' ? '🖼' : '📄'} ${esc(a.name)}</div>
            <div class="art-meta">${(a.size / 1024).toFixed(1)} KB · ${esc(formatRel(a.updatedAt))}</div>
          </div>
          <span>›</span>
        </div>`)
      .join('');
  }

  async function openArtifact(name, kind) {
    const url = `/api/conversations/${encodeURIComponent(state.activeConvId)}/artifacts/${encodeURIComponent(name)}`;
    $('artifacts-list').classList.add('hidden');
    $('artifact-preview').classList.remove('hidden');
    $('artifact-preview-title').textContent = name;
    const body = $('artifact-preview-body');

    if (kind === 'image') {
      body.innerHTML = `<img src="${url}" alt="${esc(name)}" data-zoom-img="1">`;
      return;
    }
    body.innerHTML = '<div class="list-empty">加载中…</div>';
    const res = await api(url);
    if (!res.ok) {
      body.innerHTML = `<div class="list-empty">${esc(res.data.error || '读取失败')}</div>`;
      return;
    }
    body.innerHTML = renderMd(res.data.artifact?.data || '');
  }

  // ---- Smart Composer Mode ----
  function renderComposerMode() {
    const tag = $('send-mode-tag');
    const btnSwitch = $('btn-switch-and-chat');
    const btnNewProj = $('btn-new-in-project');
    const input = $('composer-input');
    const sendBtn = $('btn-send');

    btnSwitch.classList.add('hidden');
    btnNewProj.classList.add('hidden');

    if (!state.activeConvId) {
      tag.className = 'mode-tag';
      tag.textContent = '选择一个会话，或点「新建任务」发起桌面会话';
      input.disabled = true;
      sendBtn.disabled = true;
      return;
    }

    input.disabled = false;
    sendBtn.disabled = false;

    const dp = state.bridge?.desktopPane;
    const onThisConv = Boolean(dp?.online && dp?.canSendMessage && dp?.conversationId === state.activeConvId && state.allowDesktopSend);

    if (onThisConv) {
      tag.className = 'mode-tag live';
      tag.textContent = '● 桌面直发就绪 · 直接续聊当前会话';
      input.placeholder = '输入续聊消息，直接发送到电脑端当前会话…';
      return;
    }

    if (dp?.online && dp?.canToggleConversation && state.allowDesktopSend) {
      tag.className = 'mode-tag';
      tag.textContent = '桌面当前在其他会话';
      btnSwitch.classList.remove('hidden');
      btnNewProj.classList.remove('hidden');
      input.placeholder = '可直接点「切桌面到此会话」续聊，或输入消息新建同项目会话…';
      return;
    }

    tag.className = 'mode-tag';
    tag.textContent = '桌面面板未开在此会话 · 发送将新建同项目会话';
    btnNewProj.classList.remove('hidden');
    input.placeholder = '输入指令（在同项目新建桌面会话，或在电脑打开面板续聊）…';
  }

  async function handleSend() {
    const input = $('composer-input');
    const text = input.value.trim();
    if (!text || !state.activeConvId) return;

    const dp = state.bridge?.desktopPane;
    const directReady = Boolean(dp?.online && dp?.canSendMessage && dp?.conversationId === state.activeConvId && state.allowDesktopSend);

    $('btn-send').disabled = true;
    try {
      if (directReady) {
        const res = await api(`/api/conversations/${encodeURIComponent(state.activeConvId)}/send`, {
          method: 'POST',
          body: { text },
        });
        if (res.ok && res.data.ok) {
          input.value = '';
          input.style.height = 'auto';
          state.stickBottom = true;
          showToast('已发送到电脑端会话');
          return;
        }
        showToast(res.data.error || '发送失败');
        return;
      }

      // Try direct /send first in case agentapi supports it, otherwise create a new conversation in the same project
      const trySend = await api(`/api/conversations/${encodeURIComponent(state.activeConvId)}/send`, {
        method: 'POST',
        body: { text },
      });
      if (trySend.ok && trySend.data.ok) {
        input.value = '';
        input.style.height = 'auto';
        showToast('已发送跟进消息');
        return;
      }

      const created = await api('/api/conversations', {
        method: 'POST',
        body: {
          prompt: text,
          projectId: state.activeConv?.projectId || '',
          model: 'pro',
        },
      });
      if (created.ok && created.data.ok) {
        input.value = '';
        input.style.height = 'auto';
        showToast('已在同项目新建桌面会话');
        await loadConversations({ silent: true });
        if (created.data.conversation?.id) {
          openConversation(created.data.conversation.id);
        }
      } else {
        showToast(created.data.error || trySend.data.error || '发送失败');
      }
    } finally {
      $('btn-send').disabled = false;
    }
  }

  // ---- Modals ----
  function openModal(id) { $(id).classList.remove('hidden'); }
  function closeModal(id) { $(id).classList.add('hidden'); }

  function openConvActions(convId) {
    const c = state.conversations.find((x) => x.id === convId);
    if (!c) return;
    $('modal-actions-title').textContent = c.title || c.summary || '会话操作';
    const body = $('modal-actions-body');
    body.innerHTML = `
      <button type="button" class="action-sheet-btn" data-act="pin">${c.pinned ? '取消置顶' : '📌 置顶会话'}</button>
      <button type="button" class="action-sheet-btn" data-act="star">${c.starred ? '取消星标' : '⭐ 标星收藏'}</button>
      <button type="button" class="action-sheet-btn" data-act="rename">✏️ 重命名</button>
      <button type="button" class="action-sheet-btn" data-act="archive">${c.archived ? '取消归档' : '📦 归档会话'}</button>
      <button type="button" class="action-sheet-btn danger" data-act="delete">🗑 永久删除</button>
    `;
    body.dataset.convId = convId;
    openModal('modal-actions');
  }

  // ---- Event Listeners ----
  $('pair-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const pin = $('pair-pin-input').value.trim();
    if (!pin) return;
    await exchangePairing({ pin });
  });

  $('btn-theme').addEventListener('click', () => {
    const cur = document.documentElement.dataset.theme;
    const next = cur === 'dark' ? 'light' : 'dark';
    localStorage.setItem(THEME_KEY, next);
    applyTheme(next);
  });

  $('btn-refresh-list').addEventListener('click', () => {
    loadConversations();
    showToast('已刷新');
  });

  $('btn-logout').addEventListener('click', async () => {
    if (!confirm('确定断开当前手机配对吗？下次需要重新扫码。')) return;
    await api('/api/auth/logout', { method: 'POST' });
    handleLoggedOut('已断开配对');
  });

  $('conv-search').addEventListener('input', (e) => {
    state.search = e.target.value;
    renderConversationList();
  });

  document.querySelector('.filter-bar').addEventListener('click', (e) => {
    const chip = e.target.closest('.chip');
    if (!chip) return;
    document.querySelectorAll('.filter-bar .chip').forEach((c) => c.classList.remove('active'));
    chip.classList.add('active');
    state.filter = chip.dataset.filter;
    loadConversations({ silent: true });
  });

  $('conv-list').addEventListener('click', (e) => {
    const menuBtn = e.target.closest('[data-conv-menu]');
    if (menuBtn) {
      e.stopPropagation();
      openConvActions(menuBtn.dataset.convMenu);
      return;
    }
    const item = e.target.closest('[data-conv-id]');
    if (item) openConversation(item.dataset.convId);
  });

  $('btn-back').addEventListener('click', () => {
    $('view-app').classList.remove('in-chat');
  });

  $('btn-tab-toggle').addEventListener('click', () => {
    if (!state.activeConvId) return;
    if (state.activeTab === 'chat') {
      state.activeTab = 'artifacts';
      $('chat-stream').classList.add('hidden');
      $('artifacts-view').classList.remove('hidden');
      $('btn-tab-toggle').classList.add('active');
      renderArtifactsList();
    } else {
      state.activeTab = 'chat';
      $('artifacts-view').classList.add('hidden');
      $('chat-stream').classList.remove('hidden');
      $('btn-tab-toggle').classList.remove('active');
    }
  });

  $('artifacts-list').addEventListener('click', (e) => {
    const item = e.target.closest('[data-art-name]');
    if (item) openArtifact(item.dataset.artName, item.dataset.artKind);
  });

  $('btn-artifact-back').addEventListener('click', () => renderArtifactsList());

  $('btn-open-desktop').addEventListener('click', async () => {
    if (!state.activeConvId) return;
    const res = await api(`/api/conversations/${encodeURIComponent(state.activeConvId)}/open-desktop`, { method: 'POST' });
    showToast(res.ok ? '已在电脑端切换至此会话' : res.data.error || '切换失败');
  });

  $('btn-switch-and-chat').addEventListener('click', async () => {
    if (!state.activeConvId) return;
    const res = await api(`/api/conversations/${encodeURIComponent(state.activeConvId)}/open-desktop`, { method: 'POST' });
    showToast(res.ok ? '已切桌面到此会话，请稍候桥接就绪' : res.data.error || '切换失败');
  });

  $('btn-new-in-project').addEventListener('click', () => {
    if (state.activeConv?.projectId) {
      $('new-conv-project').value = state.activeConv.projectId;
    }
    openModal('modal-new');
    $('new-conv-prompt').focus();
  });

  $('btn-new-conv').addEventListener('click', () => {
    openModal('modal-new');
    $('new-conv-prompt').focus();
  });

  $('new-conv-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const prompt = $('new-conv-prompt').value.trim();
    if (!prompt) return;
    $('btn-create-submit').disabled = true;
    try {
      const res = await api('/api/conversations', {
        method: 'POST',
        body: {
          projectId: $('new-conv-project').value,
          model: $('new-conv-model').value,
          title: $('new-conv-title').value.trim(),
          prompt,
        },
      });
      if (!res.ok || !res.data.ok) {
        showToast(res.data.error || '创建会话失败');
        return;
      }
      $('new-conv-prompt').value = '';
      $('new-conv-title').value = '';
      closeModal('modal-new');
      showToast('已启动桌面任务');
      await loadConversations({ silent: true });
      if (res.data.conversation?.id) {
        openConversation(res.data.conversation.id);
      }
    } finally {
      $('btn-create-submit').disabled = false;
    }
  });

  $('modal-actions-body').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const convId = $('modal-actions-body').dataset.convId;
    const c = state.conversations.find((x) => x.id === convId);
    if (!c) return;
    const act = btn.dataset.act;
    closeModal('modal-actions');

    if (act === 'pin') {
      await api(`/api/conversations/${encodeURIComponent(convId)}`, { method: 'PATCH', body: { pinned: !c.pinned } });
    } else if (act === 'star') {
      await api(`/api/conversations/${encodeURIComponent(convId)}`, { method: 'PATCH', body: { starred: !c.starred } });
    } else if (act === 'archive') {
      await api(`/api/conversations/${encodeURIComponent(convId)}`, { method: 'PATCH', body: { archived: !c.archived } });
    } else if (act === 'rename') {
      const title = prompt('输入新的会话标题', c.title || c.summary || '');
      if (title && title.trim()) {
        await api(`/api/conversations/${encodeURIComponent(convId)}`, { method: 'PATCH', body: { title: title.trim() } });
      }
    } else if (act === 'delete') {
      if (!confirm('确定永久删除该会话及其全部历史记录？此操作不可撤销。')) return;
      await api(`/api/conversations/${encodeURIComponent(convId)}`, { method: 'DELETE' });
      if (state.activeConvId === convId) {
        state.activeConvId = '';
        $('view-app').classList.remove('in-chat');
      }
    }
    loadConversations({ silent: true });
  });

  document.addEventListener('click', (e) => {
    const closeBtn = e.target.closest('[data-close-modal]');
    if (closeBtn) closeModal(closeBtn.dataset.closeModal);

    const copyBtn = e.target.closest('[data-copy-code]');
    if (copyBtn) {
      const code = copyBtn.closest('.code-block')?.querySelector('pre code')?.textContent || '';
      navigator.clipboard?.writeText(code).then(() => showToast('代码已复制')).catch(() => showToast('复制失败'));
      return;
    }

    const zoomImg = e.target.closest('[data-zoom-img]');
    if (zoomImg) {
      $('lightbox-img').src = zoomImg.src;
      $('lightbox').classList.remove('hidden');
      return;
    }

    const fullBtn = e.target.closest('[data-load-full]');
    if (fullBtn && state.activeConvId) {
      const idx = Number(fullBtn.dataset.loadFull);
      fullBtn.textContent = '加载中…';
      api(`/api/conversations/${encodeURIComponent(state.activeConvId)}/steps/${idx}/full`).then((res) => {
        if (res.ok && res.data.step) {
          state.fullStepsCache.set(idx, res.data.step);
          renderStream();
        } else {
          showToast('加载完整步骤失败');
        }
      });
    }
  });

  $('lightbox').addEventListener('click', () => $('lightbox').classList.add('hidden'));

  // Preserve expanded <details> across live delta re-renders
  $('chat-stream').addEventListener('toggle', (e) => {
    const det = e.target;
    if (det && det.dataset?.detailKey) {
      if (det.open) state.expandedDetails.add(det.dataset.detailKey);
      else state.expandedDetails.delete(det.dataset.detailKey);
    }
  }, true);

  // Smart scroll sticking
  $('chat-stream').addEventListener('scroll', () => {
    const el = $('chat-stream');
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 90;
    state.stickBottom = nearBottom;
    $('btn-jump-bottom').classList.toggle('hidden', nearBottom);
  });

  $('btn-jump-bottom').addEventListener('click', () => {
    const el = $('chat-stream');
    state.stickBottom = true;
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    $('btn-jump-bottom').classList.add('hidden');
  });

  // Composer auto-resize & submit
  const compInput = $('composer-input');
  compInput.addEventListener('input', () => {
    compInput.style.height = 'auto';
    compInput.style.height = `${Math.min(140, compInput.scrollHeight)}px`;
  });
  compInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      handleSend();
    }
  });
  $('send-form').addEventListener('submit', (e) => {
    e.preventDefault();
    handleSend();
  });

  // ---- Boot ----
  function bootAuthenticatedApp() {
    connectWs();
    loadConversations();
    setInterval(() => {
      if (document.visibilityState === 'visible' && state.authenticated) {
        loadConversations({ silent: true });
      }
    }, 8000);
  }

  checkBootstrapAuth();
})();
