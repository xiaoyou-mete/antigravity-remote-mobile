(() => {
  const $ = (id) => document.getElementById(id);

  // Sync light/dark color-scheme with host CSS variable injected by preload.js
  function syncTheme() {
    const probe = document.createElement('span');
    probe.style.cssText = 'position:absolute;visibility:hidden;color:var(--background, #f6f7f9)';
    document.documentElement.appendChild(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    const nums = (color.match(/[\d.]+/g) || []).map(Number);
    if (nums.length < 3) return;
    const scale = color.startsWith('color(') ? 1 : 255;
    const [r, g, b] = nums.slice(0, 3).map((v) => v / scale);
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    document.documentElement.dataset.theme = lum < 0.5 ? 'dark' : 'light';
  }
  syncTheme();
  new MutationObserver(syncTheme).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['style'],
  });

  function sidecarFetch(path, init) {
    const fn = window.sidecar?.fetch ? window.sidecar.fetch.bind(window.sidecar) : fetch;
    return fn(path, init);
  }

  async function apiGet(path) {
    const res = await sidecarFetch(path, { method: 'GET' });
    if (!res.ok) throw new Error(`GET ${path}: ${res.status}`);
    return res.json();
  }

  async function apiPost(path, body = {}) {
    const res = await sidecarFetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`POST ${path}: ${res.status}`);
    return res.json();
  }

  let latestState = null;
  let toastTimer = null;

  function showToast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), 2200);
  }

  function formatRelative(ts) {
    if (!ts) return '';
    const diff = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (diff < 10) return '刚刚';
    if (diff < 60) return `${diff} 秒前`;
    if (diff < 3600) return `${Math.floor(diff / 60)} 分钟前`;
    if (diff < 86400) return `${Math.floor(diff / 3600)} 小时前`;
    return `${Math.floor(diff / 86400)} 天前`;
  }

  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));
  }

  function render(st) {
    latestState = st;
    const dot = $('status-dot');
    const sub = $('status-sub');
    const alertBox = $('alert-box');

    dot.className = 'status-dot ' + (st.lan.error ? 'error' : st.lan.running ? 'live' : '');
    if (st.lan.error) {
      sub.textContent = `启动失败：${st.lan.error}`;
    } else if (st.lan.running) {
      sub.textContent = `局域网直连运行中 · ${st.lan.activeIp}:${st.lan.listenPort}`;
    } else {
      sub.textContent = '局域网服务已暂停';
    }

    if (st.lan.error) {
      alertBox.className = 'alert error';
      alertBox.textContent = `监听端口 ${st.settings.port} 失败（${st.lan.error}），可在下方「网络设置」更换端口。`;
    } else if (st.lan.tunProxyDetected) {
      alertBox.className = 'alert';
      alertBox.textContent = `检测到本机存在代理 TUN 虚拟网卡 (198.18.x.x)，已自动跳过并优先使用真实局域网 IP (${st.lan.activeIp})。`;
    } else {
      alertBox.className = 'alert hidden';
    }

    $('toggle-enabled').checked = Boolean(st.settings.enabled);
    $('toggle-desktop-send').checked = Boolean(st.settings.allowDesktopSend);
    $('toggle-strict-lan').checked = Boolean(st.settings.strictLanOnly);

    const qrSection = $('qr-section');
    qrSection.classList.toggle('paused', !st.lan.running);
    $('qr-box').innerHTML = st.pairing.qrSvg;
    $('pin-code').textContent = st.pairing.pin.replace(/(\d{3})(\d{3})/, '$1 $2');
    $('lan-url').textContent = st.lan.baseUrl;
    $('qr-ttl').textContent = `${st.pairing.remainingSec}s 后自动刷新`;

    const mode = st.settings.mode || 'builtin';
    const isDirect = mode === 'porta_ui';
    $('mode-btn-porta_ui').classList.toggle('active', isDirect);
    $('mode-btn-builtin').classList.toggle('active', mode === 'builtin');
    $('mode-badge').className = isDirect ? 'badge ok' : 'badge';
    $('mode-badge').textContent = isDirect ? '实时直连' : '内置官方';
    $('mode-desc').textContent = isDirect
      ? '手机访问本插件自研轻量实时 UI（原生气泡 / 逐字流 / 远程审批），由插件内置直连 Antigravity Language Server，无需外部服务。'
      : '使用官方 ConversationService 与本地只读日志同步，无需额外服务。';
    $('card-bridge').classList.toggle('hidden', isDirect);
    $('card-ls').classList.toggle('hidden', !isDirect);

    // Language Server card
    const ls = st.ls || {};
    const lsBadge = $('ls-badge');
    const lsDesc = $('ls-desc');
    if (ls.ok) {
      lsBadge.className = 'badge ok';
      lsBadge.textContent = `已连接 · ${ls.count} 个实例 · ${ls.latencyMs ?? 0}ms`;
      const detail = (ls.instances || [])
        .map((i) => (i.workspaceId ? `工作区 ${i.workspaceId}` : `端口 ${i.port}`))
        .join('；');
      lsDesc.textContent = `已发现 Antigravity Language Server${detail ? `：${detail}` : ''}`;
    } else if (ls.checkedAt) {
      lsBadge.className = 'badge warn';
      lsBadge.textContent = '未发现 Language Server';
      lsDesc.textContent = ls.error || '未发现运行中的 Antigravity Language Server，请确认桌面 App 已启动';
    } else {
      lsBadge.className = 'badge';
      lsBadge.textContent = '待检测';
      lsDesc.textContent = '尚未检测 Language Server 状态';
    }

    // Desktop bridge card
    const dp = st.bridge.desktopPane;
    const badge = $('bridge-badge');
    const desc = $('bridge-desc');
    if (dp.online && dp.canSendMessage) {
      badge.className = 'badge ok';
      badge.textContent = '已就绪';
      desc.textContent = dp.conversationId
        ? `已绑定当前会话 (${dp.conversationId.slice(0, 8)}…)，手机可直接续发消息`
        : '面板在线，切换到任意会话后手机即可直接续聊';
    } else if (dp.online) {
      badge.className = 'badge';
      badge.textContent = '只读模式';
      desc.textContent = '当前环境未提供 agent.sendMessage 桥接，手机仍可实时查看和新建会话';
    } else {
      badge.className = 'badge';
      badge.textContent = '等待面板';
      desc.textContent = '在 Antigravity 桌面 App 中打开本面板即可激活双向续聊';
    }

    // Devices
    const devices = st.devices || [];
    $('device-count').textContent = String(devices.length);
    $('btn-revoke-all').classList.toggle('hidden', devices.length === 0);
    const listEl = $('device-list');
    if (devices.length === 0) {
      listEl.innerHTML = '<div class="empty">暂无已配对手机，用手机相机或浏览器扫描上方二维码即可连接。</div>';
    } else {
      listEl.innerHTML = devices
        .map((d) => `
          <div class="device-item">
            <div class="device-main">
              <span class="dev-dot ${d.online ? 'online' : ''}" title="${d.online ? '在线' : '离线'}"></span>
              <div style="min-width:0">
                <div class="device-name">${esc(d.name)}</div>
                <div class="device-meta">${esc(d.ip)} · ${d.online ? '在线' : formatRelative(d.lastSeenAt)}</div>
              </div>
            </div>
            <button type="button" class="link-btn danger" data-revoke="${esc(d.id)}">踢出</button>
          </div>`)
        .join('');
    }

    // Network interfaces dropdown (only rebuild when options change to avoid closing open select)
    const selectIp = $('select-ip');
    const ifaceKey = st.lan.interfaces.map((i) => `${i.name}:${i.address}`).join('|');
    if (selectIp.dataset.key !== ifaceKey) {
      selectIp.dataset.key = ifaceKey;
      selectIp.innerHTML = st.lan.interfaces
        .map((i) => {
          const tag = i.recommended ? '（推荐）' : i.fakeIp ? '（代理 TUN）' : i.virtual ? '（虚拟网卡）' : '';
          return `<option value="${esc(i.address)}">${esc(i.address)} — ${esc(i.name)}${tag}</option>`;
        })
        .join('');
    }
    selectIp.value = st.lan.activeIp;

    const portInput = $('input-port');
    if (document.activeElement !== portInput) {
      portInput.value = String(st.settings.port);
    }

    // Diagnostics
    const cs = st.bridge.conversationService;
    $('diag-grid').innerHTML = `
      <div class="diag-item">
        <div class="diag-key">ConversationService</div>
        <div class="diag-val">${cs.available ? '✅ 已直连' : cs.configured ? '⏳ 待首调' : '📂 磁盘回退'}</div>
      </div>
      <div class="diag-item">
        <div class="diag-key">Aux Pane 桥接</div>
        <div class="diag-val">${dp.online ? '✅ 在线' : '⚪ 离线'}</div>
      </div>
      <div class="diag-item">
        <div class="diag-key">会话目录 (brain)</div>
        <div class="diag-val">${esc(st.bridge.appDataDir)}</div>
      </div>
      <div class="diag-item">
        <div class="diag-key">在线移动连接</div>
        <div class="diag-val">${devices.filter((d) => d.online).length} 台</div>
      </div>
    `;
  }

  async function refreshState() {
    try {
      const st = await apiGet('/api/panel/state');
      render(st);
    } catch {
      // retry on next tick
    }
  }

  // ---- Official Antigravity Aux Pane Bridge Heartbeat ----
  // Keeps the backend aware of the currently open desktop conversation and executes
  // authenticated mobile commands through official `window.sidecar` host methods.
  async function getWorkspaceUrisSafe() {
    try {
      if (typeof window.sidecar?.getWorkspaceUris === 'function') {
        const uris = await window.sidecar.getWorkspaceUris();
        return Array.isArray(uris) ? uris : [];
      }
    } catch {
      // ignore
    }
    return [];
  }

  function currentConversationId() {
    const rawSearch =
      (typeof window.__ANTIGRAVITY_SIDECAR_SEARCH__ === 'string' && window.__ANTIGRAVITY_SIDECAR_SEARCH__) ||
      location.search;
    const params = new URLSearchParams(rawSearch);
    return window.sidecar?.conversationId || params.get('conversationId') || '';
  }

  async function executeBridgeCommand(cmd) {
    try {
      if (cmd.type === 'send_message') {
        const sendFn = window.sidecar?.agent?.sendMessage;
        if (typeof sendFn !== 'function') {
          return { ok: false, error: '当前桌面端版本未暴露 window.sidecar.agent.sendMessage' };
        }
        await sendFn.call(window.sidecar.agent, cmd.payload.text);
        showToast('已接收手机续发消息');
        return { ok: true };
      }
      if (cmd.type === 'toggle_conversation') {
        const toggleFn = window.sidecar?.ui?.toggleConversation;
        if (typeof toggleFn !== 'function') {
          return { ok: false, error: '当前桌面端未暴露 toggleConversation' };
        }
        await toggleFn.call(window.sidecar.ui, cmd.payload.conversationId);
        return { ok: true };
      }
      return { ok: false, error: `Unknown command: ${cmd.type}` };
    } catch (err) {
      return { ok: false, error: String(err?.message || err) };
    }
  }

  let heartbeatBusy = false;
  async function runHeartbeat() {
    if (heartbeatBusy) return;
    heartbeatBusy = true;
    try {
      const payload = {
        conversationId: currentConversationId(),
        workspaceUris: await getWorkspaceUrisSafe(),
        canSendMessage: typeof window.sidecar?.agent?.sendMessage === 'function',
        canToggleConversation: typeof window.sidecar?.ui?.toggleConversation === 'function',
      };
      const res = await apiPost('/api/panel/heartbeat', payload);
      if (Array.isArray(res?.commands) && res.commands.length) {
        for (const cmd of res.commands) {
          const result = await executeBridgeCommand(cmd);
          await apiPost('/api/panel/command-ack', { id: cmd.id, result });
        }
      }
    } catch {
      // retry next interval
    } finally {
      heartbeatBusy = false;
    }
  }

  // ---- UI Event Handlers ----
  $('btn-rotate').addEventListener('click', async () => {
    const st = await apiPost('/api/panel/rotate');
    render(st);
    showToast('二维码和配对码已刷新');
  });

  $('btn-copy').addEventListener('click', async () => {
    if (!latestState) return;
    const url = latestState.lan.baseUrl;
    try {
      await navigator.clipboard.writeText(url);
      showToast(`已复制 ${url}`);
    } catch {
      showToast(url);
    }
  });

  $('toggle-enabled').addEventListener('change', async (e) => {
    const st = await apiPost('/api/panel/settings', { enabled: e.target.checked });
    render(st);
    showToast(e.target.checked ? '局域网服务已开启' : '局域网服务已暂停');
  });

  $('toggle-desktop-send').addEventListener('change', async (e) => {
    const st = await apiPost('/api/panel/settings', { allowDesktopSend: e.target.checked });
    render(st);
  });

  $('toggle-strict-lan').addEventListener('change', async (e) => {
    const st = await apiPost('/api/panel/settings', { strictLanOnly: e.target.checked });
    render(st);
  });

  $('select-ip').addEventListener('change', async (e) => {
    const st = await apiPost('/api/panel/settings', { selectedIp: e.target.value });
    render(st);
    showToast(`已切换局域网 IP 为 ${e.target.value}`);
  });

  // Mode switcher
  for (const mode of ['porta_ui', 'builtin']) {
    $(`mode-btn-${mode}`).addEventListener('click', async () => {
      if (latestState?.settings?.mode === mode) return;
      const st = await apiPost('/api/panel/settings', { mode });
      render(st);
      showToast(mode === 'porta_ui' ? '已切换到「实时直连」模式' : '已切换回「内置官方只读」模式');
    });
  }

  $('btn-probe-ls').addEventListener('click', async () => {
    const st = await apiPost('/api/panel/probe-ls', {});
    render(st);
    showToast(st.ls?.ok ? `连通成功 (${st.ls.latencyMs}ms)` : (st.ls?.error || '未发现 Language Server'));
  });

  $('btn-apply-port').addEventListener('click', async () => {
    const port = Number($('input-port').value);
    if (!Number.isInteger(port) || port < 1024 || port > 65535) {
      showToast('请输入 1024-65535 之间的端口');
      return;
    }
    const st = await apiPost('/api/panel/settings', { port });
    render(st);
    showToast(st.lan.error ? `端口变更失败：${st.lan.error}` : `已监听端口 ${port}`);
  });

  $('btn-revoke-all').addEventListener('click', async () => {
    const st = await apiPost('/api/panel/revoke', { all: true });
    render(st);
    showToast('已吊销全部设备连接');
  });

  $('device-list').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-revoke]');
    if (!btn) return;
    const st = await apiPost('/api/panel/revoke', { deviceId: btn.dataset.revoke });
    render(st);
    showToast('已踢出设备');
  });

  // Boot loops
  runHeartbeat();
  refreshState();
  setInterval(runHeartbeat, 800);
  setInterval(refreshState, 2000);
})();
