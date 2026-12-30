(() => {
  const $ = (id) => document.getElementById(id);

  const LANG_KEY = 'aglr_lang';
  const LANG_MANUAL_KEY = 'aglr_lang_manual';
  const EN_DICT = {
    '切换语言': 'Switch language',
    '正在启动局域网服务…': 'Starting LAN service…',
    '开启或暂停局域网监听': 'Enable or pause LAN listening',
    '手机扫码直连': 'Scan to connect',
    '局域网扫码配对二维码': 'LAN pairing QR code',
    '一次性配对码': 'One-time pairing code',
    '刷新二维码': 'Refresh QR code',
    '复制配对链接': 'Copy pairing link',
    '扫码或打开配对链接后自动签发加密设备会话；配对码 1 分钟过期且使用一次即失效。':
      'Scanning or opening the pairing link issues an encrypted device session automatically; the code expires in 1 minute and becomes invalid after one use.',
    '未检测 Language Server 状态': 'Language Server status not checked',
    '待检测': 'Pending check',
    '插件内置直连桌面 App 的 Language Server，无需启动任何外部服务。':
      'The plugin connects directly to the desktop app Language Server; no external service is required.',
    '测试连通': 'Test connection',
    '已配对设备': 'Paired devices',
    '全部吊销': 'Revoke all',
    '暂无已配对手机，用手机相机或浏览器扫描上方二维码即可连接。':
      'No paired phones yet. Scan the QR code above with a phone camera or browser to connect.',
    '网络设置与诊断': 'Network & diagnostics',
    '局域网网卡 IP': 'LAN interface IP',
    '监听端口': 'Listen port',
    '应用': 'Apply',
    '仅放行私有局域网 IP（安全推荐）': 'Allow private LAN IPs only (recommended)',
    '刚刚': 'Just now',
    '{n} 秒前': '{n}s ago',
    '{n} 分钟前': '{n}m ago',
    '{n} 小时前': '{n}h ago',
    '{n} 天前': '{n}d ago',
    '启动失败：{error}': 'Failed to start: {error}',
    '局域网直连运行中 · {ip}:{port}': 'LAN direct link running · {ip}:{port}',
    '局域网服务已暂停': 'LAN service paused',
    '监听端口 {port} 失败（{error}），可在下方「网络设置」更换端口。':
      'Failed to listen on port {port} ({error}). Change the port in Network settings below.',
    '检测到本机存在代理 TUN 虚拟网卡 (198.18.x.x)，已自动跳过并优先使用真实局域网 IP ({ip})。':
      'Proxy TUN virtual interface (198.18.x.x) detected; skipped automatically in favor of the real LAN IP ({ip}).',
    '{sec}s 后自动刷新': 'Auto-refresh in {sec}s',
    '工作区 {id}': 'workspace {id}',
    '端口 {port}': 'port {port}',
    '已连接 · {count} 个实例 · {latency}ms': 'Connected · {count} instance(s) · {latency}ms',
    '已发现 Antigravity Language Server{detail}': 'Antigravity Language Server discovered{detail}',
    '未发现 Language Server': 'No Language Server found',
    '未发现运行中的 Antigravity Language Server，请确认桌面 App 已启动':
      'No running Antigravity Language Server found; make sure the desktop app is running',
    '尚未检测 Language Server 状态': 'Language Server status not checked yet',
    '在线': 'Online',
    '离线': 'Offline',
    '改名': 'Rename',
    '保存': 'Save',
    '取消': 'Cancel',
    '踢出': 'Remove',
    '设备名称不能为空': 'Device name cannot be empty',
    '已更新设备名称': 'Device renamed',
    '输入设备名称': 'Enter device name',
    '（推荐）': ' (recommended)',
    '（代理 TUN）': ' (proxy TUN)',
    '（虚拟网卡）': ' (virtual adapter)',
    '✅ 已直连': '✅ Connected',
    '⏳ 待首调': '⏳ Awaiting first call',
    '⚪ 未配置': '⚪ Not configured',
    '✅ {count} 个实例': '✅ {count} instance(s)',
    '⚠️ 未发现': '⚠️ Not found',
    '⏳ 检测中': '⏳ Checking',
    '会话目录 (brain)': 'Session directory (brain)',
    '在线移动连接': 'Online mobile connections',
    '{count} 台': '{count} device(s)',
    '二维码和配对码已刷新': 'QR code and pairing code refreshed',
    '已复制配对链接（1 分钟内有效）': 'Copied pairing link (valid for 1 min)',
    '局域网服务已开启': 'LAN service enabled',
    '已切换局域网 IP 为 {ip}': 'Switched LAN IP to {ip}',
    '连通成功 ({latency}ms)': 'Connected ({latency}ms)',
    '请输入 1024-65535 之间的端口': 'Enter a port between 1024 and 65535',
    '端口变更失败：{error}': 'Failed to change port: {error}',
    '已监听端口 {port}': 'Listening on port {port}',
    '已吊销全部设备连接': 'Revoked all device connections',
    '已踢出设备': 'Device removed',
    '插件更新': 'Plugin updates',
    '手动检查 GitHub Releases 获取新版本更新包。': 'Manually check GitHub Releases for new plugin packages.',
    '检查更新': 'Check for updates',
    '检查中…': 'Checking…',
    '下载并更新': 'Download & update',
    '更新中…': 'Updating…',
    '下载中…': 'Downloading…',
    '安装中…': 'Installing…',
    '重启中…': 'Restarting…',
    '查看 Release': 'View release',
    '已是最新': 'Up to date',
    '暂无发布': 'No releases',
    '更新失败': 'Update failed',
    '有新版本 v{version}': 'v{version} available',
    '已更新至 v{version}': 'Updated to v{version}',
    '当前已是最新版本 (v{version})': 'Already on the latest version (v{version})',
    '仓库暂未发布任何 Release 版本': 'No GitHub Releases published yet',
    '发现新版本 v{version}（当前 v{current}）{size}': 'New version v{version} available (current v{current}){size}',
    '发现新版本 v{version}，当前运行在源码开发目录，请使用 git pull 更新。':
      'v{version} is available. Running from a source checkout — update with git pull.',
    '发现新版本 v{version}，但该 Release 未附带 .zip 安装包，请点击右侧查看 Release。':
      'v{version} is available without a .zip package. Open the release link to inspect.',
    '正在从 GitHub 下载更新包…': 'Downloading update package from GitHub…',
    '正在校验并安装更新文件（保留配对与设置数据）…': 'Verifying and installing update (preserving paired devices & settings)…',
    '更新已写入，正在重启插件服务以加载 v{version}…': 'Update installed; restarting plugin service to load v{version}…',
    '已更新至 v{version}。如需在插件列表刷新版本号，可重启一次桌面 App。':
      'Updated to v{version}. Restart the desktop app if you want the plugin list version badge refreshed.',
    '已更新文件至 v{version}，请重启服务进程以生效。':
      'Files updated to v{version}. Restart the process to load the new version.',
    '发现新版本 v{version}': 'New version v{version} available',
    '当前已是最新版本': 'Already up to date',
    '正在重启以应用 v{version}…': 'Restarting to apply v{version}…',
    '当前运行在源码开发目录，请使用 git pull 更新，避免覆盖本地开发代码':
      'Running from a source checkout; use git pull instead of overwriting local files',
    '连接 GitHub 超时，请检查网络后重试': 'Timed out connecting to GitHub; check your network and retry',
    '下载更新包超时，请检查网络后重试': 'Timed out downloading update package; check your network and retry',
    'GitHub API 请求频率受限，请稍后再试': 'GitHub API rate limit reached; please try again later',
    '更新包 SHA-256 校验不匹配，已中止安装': 'Package SHA-256 checksum mismatch; installation aborted',
  };

  function normalizeLang(lang) {
    const s = String(lang || '').trim().toLowerCase();
    if (s === 'en' || s.startsWith('en-')) return 'en';
    if (s === 'zh' || s.startsWith('zh-')) return 'zh';
    return '';
  }

  let langPinned = false;
  let lang = (() => {
    try {
      const manual = localStorage.getItem(LANG_MANUAL_KEY) === '1';
      const saved = manual ? normalizeLang(localStorage.getItem(LANG_KEY)) : '';
      if (saved) {
        langPinned = true;
        return saved;
      }
    } catch {
      // ignore
    }
    try {
      const nav = (typeof navigator !== 'undefined' && navigator && navigator.language) || '';
      if (nav) return normalizeLang(nav) || 'zh';
    } catch {
      // ignore
    }
    return 'zh';
  })();

  function t(key, vars) {
    let out = lang === 'en' && Object.prototype.hasOwnProperty.call(EN_DICT, key) ? EN_DICT[key] : key;
    if (vars && typeof vars === 'object') {
      out = out.replace(/\{(\w+)\}/g, (m, name) =>
        Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : m
      );
    }
    return out;
  }

  function applyI18n() {
    if (document.documentElement) document.documentElement.lang = lang === 'en' ? 'en' : 'zh-CN';
    document.querySelectorAll('[data-i18n]').forEach((el) => {
      el.textContent = t(el.getAttribute('data-i18n'));
    });
    document.querySelectorAll('[data-i18n-title]').forEach((el) => {
      el.setAttribute('title', t(el.getAttribute('data-i18n-title')));
    });
    document.querySelectorAll('[data-i18n-aria-label]').forEach((el) => {
      el.setAttribute('aria-label', t(el.getAttribute('data-i18n-aria-label')));
    });
    const langBtn = $('btn-lang');
    if (langBtn) {
      langBtn.textContent = lang === 'en' ? '中' : 'EN';
      langBtn.setAttribute('title', t('切换语言'));
      langBtn.setAttribute('aria-label', t('切换语言'));
    }
  }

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
  let pendingRestart = null;
  let justUpdated = null;
  let updateActionBusy = false;
  let editingDeviceId = null;
  let renameSaving = false;

  function formatBytes(bytes) {
    const n = Number(bytes || 0);
    if (!n || n < 0) return '';
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / 1024 / 1024).toFixed(2)} MB`;
  }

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
    if (diff < 10) return t('刚刚');
    if (diff < 60) return t('{n} 秒前', { n: diff });
    if (diff < 3600) return t('{n} 分钟前', { n: Math.floor(diff / 60) });
    if (diff < 86400) return t('{n} 小时前', { n: Math.floor(diff / 3600) });
    return t('{n} 天前', { n: Math.floor(diff / 86400) });
  }

  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));
  }

  function render(st) {
    latestState = st;
    // Inside Antigravity the iframe navigator.language may reflect the OS while
    // the app UI uses its own locale; prefer the host locale until the user
    // explicitly chooses a language in this panel.
    if (!langPinned) {
      const hostLang = normalizeLang(st?.hostLocale);
      if (hostLang && hostLang !== lang) {
        lang = hostLang;
        applyI18n();
      }
    }
    const dot = $('status-dot');
    const sub = $('status-sub');
    const alertBox = $('alert-box');

    if (st.version) {
      $('version-pill').textContent = `v${st.version}`;
    }

    if (pendingRestart && st.version && st.version === pendingRestart.version && st.update?.status !== 'restarting') {
      justUpdated = { version: st.version, needsAppRestart: pendingRestart.needsAppRestart };
      pendingRestart = null;
      showToast(t('已更新至 v{version}', { version: st.version }));
    }

    dot.className = 'status-dot ' + (st.lan.error ? 'error' : st.lan.running ? 'live' : '');
    if (st.lan.error) {
      sub.textContent = t('启动失败：{error}', { error: st.lan.error });
    } else if (st.lan.running) {
      sub.textContent = t('局域网直连运行中 · {ip}:{port}', {
        ip: st.lan.activeIp,
        port: st.lan.listenPort,
      });
    } else {
      sub.textContent = t('局域网服务已暂停');
    }

    if (st.lan.error) {
      alertBox.className = 'alert error';
      alertBox.textContent = t('监听端口 {port} 失败（{error}），可在下方「网络设置」更换端口。', {
        port: st.settings.port,
        error: st.lan.error,
      });
    } else if (st.lan.tunProxyDetected) {
      alertBox.className = 'alert';
      alertBox.textContent = t('检测到本机存在代理 TUN 虚拟网卡 (198.18.x.x)，已自动跳过并优先使用真实局域网 IP ({ip})。', {
        ip: st.lan.activeIp,
      });
    } else {
      alertBox.className = 'alert hidden';
    }

    $('toggle-enabled').checked = Boolean(st.settings.enabled);
    $('toggle-strict-lan').checked = Boolean(st.settings.strictLanOnly);

    const qrSection = $('qr-section');
    qrSection.classList.toggle('paused', !st.lan.running);
    $('qr-box').innerHTML = st.pairing.qrSvg;
    $('pin-code').textContent = st.pairing.pin.replace(/(\d{3})(\d{3})/, '$1 $2');
    $('lan-url').textContent = st.lan.baseUrl;
    $('qr-ttl').textContent = t('{sec}s 后自动刷新', { sec: st.pairing.remainingSec });

    // Language Server card
    const ls = st.ls || {};
    const lsBadge = $('ls-badge');
    const lsDesc = $('ls-desc');
    if (ls.ok) {
      lsBadge.className = 'badge ok';
      lsBadge.textContent = t('已连接 · {count} 个实例 · {latency}ms', { count: ls.count, latency: ls.latencyMs ?? 0 });
      const sep = lang === 'en' ? '; ' : '；';
      const detail = (ls.instances || [])
        .map((i) => (i.workspaceId ? t('工作区 {id}', { id: i.workspaceId }) : t('端口 {port}', { port: i.port })))
        .join(sep);
      lsDesc.textContent = t('已发现 Antigravity Language Server{detail}', { detail: detail ? `: ${detail}` : '' });
    } else if (ls.checkedAt) {
      lsBadge.className = 'badge warn';
      lsBadge.textContent = t('未发现 Language Server');
      lsDesc.textContent =
        ls.error || t('未发现运行中的 Antigravity Language Server，请确认桌面 App 已启动');
    } else {
      lsBadge.className = 'badge';
      lsBadge.textContent = t('待检测');
      lsDesc.textContent = t('尚未检测 Language Server 状态');
    }

    // Devices
    const devices = st.devices || [];
    $('device-count').textContent = String(devices.length);
    $('btn-revoke-all').classList.toggle('hidden', devices.length === 0);
    if (editingDeviceId && !devices.some((d) => d.id === editingDeviceId)) {
      editingDeviceId = null;
    }
    if (!editingDeviceId) {
      renderDeviceList(devices);
    }

    // Plugin updates card
    renderUpdateCard(st);

    // Network interfaces dropdown (only rebuild when options change to avoid closing open select)
    const selectIp = $('select-ip');
    const ifaceKey = st.lan.interfaces.map((i) => `${i.name}:${i.address}`).join('|');
    if (selectIp.dataset.key !== ifaceKey) {
      selectIp.dataset.key = ifaceKey;
      selectIp.innerHTML = st.lan.interfaces
        .map((i) => {
          const tag = i.recommended ? t('（推荐）') : i.fakeIp ? t('（代理 TUN）') : i.virtual ? t('（虚拟网卡）') : '';
          return `<option value="${esc(i.address)}">${esc(i.address)} — ${esc(i.name)}${esc(tag)}</option>`;
        })
        .join('');
    }
    selectIp.value = st.lan.activeIp;

    const portInput = $('input-port');
    if (document.activeElement !== portInput) {
      portInput.value = String(st.settings.port);
    }

    // Diagnostics
    const diag = st.diagnostics || {};
    const cs = diag.conversationService || {};
    $('diag-grid').innerHTML = `
      <div class="diag-item">
        <div class="diag-key">ConversationService</div>
        <div class="diag-val">${cs.available ? t('✅ 已直连') : cs.configured ? t('⏳ 待首调') : t('⚪ 未配置')}</div>
      </div>
      <div class="diag-item">
        <div class="diag-key">Language Server</div>
        <div class="diag-val">${ls.ok ? t('✅ {count} 个实例', { count: ls.count }) : ls.checkedAt ? t('⚠️ 未发现') : t('⏳ 检测中')}</div>
      </div>
      <div class="diag-item">
        <div class="diag-key">${esc(t('会话目录 (brain)'))}</div>
        <div class="diag-val">${esc(diag.appDataDir || '')}</div>
      </div>
      <div class="diag-item">
        <div class="diag-key">${esc(t('在线移动连接'))}</div>
        <div class="diag-val">${esc(t('{count} 台', { count: devices.filter((d) => d.online).length }))}</div>
      </div>
    `;
  }

  function renderDeviceList(devices = latestState?.devices || []) {
    const listEl = $('device-list');
    if (devices.length === 0) {
      listEl.innerHTML = `<div class="empty">${esc(t('暂无已配对手机，用手机相机或浏览器扫描上方二维码即可连接。'))}</div>`;
      return;
    }
    listEl.innerHTML = devices
      .map((d) => {
        const isEditing = editingDeviceId === d.id;
        if (isEditing) {
          return `
            <div class="device-item is-editing" data-device-id="${esc(d.id)}">
              <div class="device-main">
                <span class="dev-dot ${d.online ? 'online' : ''}" title="${d.online ? t('在线') : t('离线')}"></span>
                <div class="device-edit-wrap">
                  <input
                    type="text"
                    class="device-rename-input"
                    data-rename-input="${esc(d.id)}"
                    value="${esc(d.name)}"
                    maxlength="48"
                    placeholder="${esc(t('输入设备名称'))}"
                    aria-label="${esc(t('输入设备名称'))}"
                  >
                  <div class="device-meta">${esc(d.ip)} · ${d.online ? t('在线') : formatRelative(d.lastSeenAt)}</div>
                </div>
              </div>
              <div class="device-actions">
                <button type="button" class="link-btn" data-rename-save="${esc(d.id)}">${esc(t('保存'))}</button>
                <button type="button" class="link-btn muted" data-rename-cancel="1">${esc(t('取消'))}</button>
              </div>
            </div>`;
        }
        return `
          <div class="device-item" data-device-id="${esc(d.id)}">
            <div class="device-main">
              <span class="dev-dot ${d.online ? 'online' : ''}" title="${d.online ? t('在线') : t('离线')}"></span>
              <div style="min-width:0">
                <div class="device-name">${esc(d.name)}</div>
                <div class="device-meta">${esc(d.ip)} · ${d.online ? t('在线') : formatRelative(d.lastSeenAt)}</div>
              </div>
            </div>
            <div class="device-actions">
              <button type="button" class="link-btn muted" data-rename-start="${esc(d.id)}">${esc(t('改名'))}</button>
              <button type="button" class="link-btn danger" data-revoke="${esc(d.id)}">${esc(t('踢出'))}</button>
            </div>
          </div>`;
      })
      .join('');
    if (editingDeviceId) {
      const input = listEl.querySelector(`[data-rename-input="${CSS.escape(editingDeviceId)}"]`);
      if (input) {
        input.focus();
        input.select();
      }
    }
  }

  async function saveDeviceRename(deviceId) {
    if (renameSaving) return;
    const input = $('device-list').querySelector(`[data-rename-input="${CSS.escape(deviceId)}"]`);
    const nextName = String(input?.value || '').trim();
    if (!nextName) {
      showToast(t('设备名称不能为空'));
      input?.focus();
      return;
    }
    renameSaving = true;
    try {
      const st = await apiPost('/api/panel/rename', { deviceId, name: nextName });
      editingDeviceId = null;
      render(st);
      showToast(t('已更新设备名称'));
    } catch (err) {
      showToast(String(err?.message || err));
    } finally {
      renameSaving = false;
    }
  }

  function renderUpdateCard(st) {
    const u = st.update || {};
    const curVer = st.version || u.currentVersion || '0.1.0';
    const badge = $('update-badge');
    const desc = $('update-desc');
    const notes = $('update-notes');
    const btnCheck = $('btn-check-update');
    const btnApply = $('btn-apply-update');
    const linkRelease = $('link-release');

    const status = pendingRestart ? 'restarting' : u.status || 'idle';
    const busy = updateActionBusy || ['checking', 'downloading', 'installing', 'restarting'].includes(status);

    btnCheck.disabled = busy;
    btnApply.disabled = busy;
    btnCheck.textContent = status === 'checking' ? t('检查中…') : t('检查更新');
    btnApply.textContent =
      status === 'downloading'
        ? t('下载中…')
        : status === 'installing'
          ? t('安装中…')
          : status === 'restarting'
            ? t('重启中…')
            : t('下载并更新');

    const showApply = Boolean(u.hasUpdate && u.canApply && u.assetUrl) && status !== 'restarting';
    btnApply.classList.toggle('hidden', !showApply);

    const showReleaseLink = Boolean(u.releaseUrl) && (u.checkedAt > 0 || status === 'error');
    linkRelease.classList.toggle('hidden', !showReleaseLink);
    if (showReleaseLink) {
      linkRelease.href = u.releaseUrl;
    }

    const showNotes = Boolean(u.hasUpdate && u.releaseNotes) && status !== 'restarting';
    notes.classList.toggle('hidden', !showNotes);
    if (showNotes) {
      notes.textContent = u.releaseNotes;
    }

    if (justUpdated && status === 'idle') {
      badge.className = 'badge ok';
      badge.textContent = t('已更新至 v{version}', { version: justUpdated.version });
      desc.textContent = justUpdated.needsAppRestart
        ? t('已更新至 v{version}。如需在插件列表刷新版本号，可重启一次桌面 App。', { version: justUpdated.version })
        : t('当前已是最新版本 (v{version})', { version: justUpdated.version });
      return;
    }

    if (status === 'checking') {
      badge.className = 'badge';
      badge.textContent = t('检查中…');
      desc.textContent = t('手动检查 GitHub Releases 获取新版本更新包。');
    } else if (status === 'downloading') {
      badge.className = 'badge info';
      badge.textContent = t('下载中…');
      desc.textContent = t('正在从 GitHub 下载更新包…');
    } else if (status === 'installing') {
      badge.className = 'badge info';
      badge.textContent = t('安装中…');
      desc.textContent = t('正在校验并安装更新文件（保留配对与设置数据）…');
    } else if (status === 'restarting') {
      const targetVer = pendingRestart?.version || u.updatedToVersion || u.latestVersion || curVer;
      badge.className = 'badge info';
      badge.textContent = t('重启中…');
      desc.textContent = t('更新已写入，正在重启插件服务以加载 v{version}…', { version: targetVer });
    } else if (status === 'updated') {
      const targetVer = u.updatedToVersion || u.latestVersion || curVer;
      badge.className = 'badge ok';
      badge.textContent = t('已更新至 v{version}', { version: targetVer });
      desc.textContent = t('已更新文件至 v{version}，请重启服务进程以生效。', { version: targetVer });
    } else if (status === 'available') {
      badge.className = 'badge info';
      badge.textContent = t('有新版本 v{version}', { version: u.latestVersion });
      if (!u.canApply) {
        desc.textContent = t('发现新版本 v{version}，当前运行在源码开发目录，请使用 git pull 更新。', {
          version: u.latestVersion,
        });
      } else if (!u.assetUrl) {
        desc.textContent = t('发现新版本 v{version}，但该 Release 未附带 .zip 安装包，请点击右侧查看 Release。', {
          version: u.latestVersion,
        });
      } else {
        const sizeLabel = u.assetSize ? ` · ${formatBytes(u.assetSize)}` : '';
        desc.textContent = t('发现新版本 v{version}（当前 v{current}）{size}', {
          version: u.latestVersion,
          current: curVer,
          size: sizeLabel,
        });
      }
    } else if (status === 'up_to_date') {
      badge.className = 'badge ok';
      badge.textContent = t('已是最新');
      desc.textContent = t('当前已是最新版本 (v{version})', { version: curVer });
    } else if (status === 'no_release') {
      badge.className = 'badge';
      badge.textContent = t('暂无发布');
      desc.textContent = t('仓库暂未发布任何 Release 版本');
    } else if (status === 'error') {
      badge.className = 'badge warn';
      badge.textContent = t('更新失败');
      desc.textContent = t(u.error || '更新失败');
    } else {
      badge.className = 'badge';
      badge.textContent = `v${curVer}`;
      desc.textContent = t('手动检查 GitHub Releases 获取新版本更新包。');
    }
  }

  async function refreshState() {
    try {
      const st = await apiGet('/api/panel/state');
      render(st);
    } catch {
      // retry on next tick
    }
  }

  // ---- UI Event Handlers ----
  $('btn-lang').addEventListener('click', () => {
    lang = lang === 'en' ? 'zh' : 'en';
    const hostLang = normalizeLang(latestState?.hostLocale);
    if (hostLang && lang === hostLang) {
      langPinned = false;
      try {
        localStorage.removeItem(LANG_KEY);
        localStorage.removeItem(LANG_MANUAL_KEY);
      } catch {
        // ignore
      }
    } else {
      langPinned = true;
      try {
        localStorage.setItem(LANG_KEY, lang);
        localStorage.setItem(LANG_MANUAL_KEY, '1');
      } catch {
        // ignore
      }
    }
    applyI18n();
    if (latestState) render(latestState);
  });

  $('btn-rotate').addEventListener('click', async () => {
    const st = await apiPost('/api/panel/rotate');
    render(st);
    showToast(t('二维码和配对码已刷新'));
  });

  $('btn-copy').addEventListener('click', async () => {
    if (!latestState) {
      await refreshState();
    } else if (latestState.pairing?.expiresAt && latestState.pairing.expiresAt <= Date.now() + 10_000) {
      try {
        const st = await apiPost('/api/panel/rotate');
        render(st);
      } catch {
        await refreshState();
      }
    }
    if (!latestState) return;
    const url = latestState.lan.pairUrl || latestState.lan.baseUrl;
    try {
      await navigator.clipboard.writeText(url);
      showToast(t('已复制配对链接（1 分钟内有效）'));
    } catch {
      showToast(url);
    }
  });

  $('toggle-enabled').addEventListener('change', async (e) => {
    const st = await apiPost('/api/panel/settings', { enabled: e.target.checked });
    render(st);
    showToast(e.target.checked ? t('局域网服务已开启') : t('局域网服务已暂停'));
  });

  $('toggle-strict-lan').addEventListener('change', async (e) => {
    const st = await apiPost('/api/panel/settings', { strictLanOnly: e.target.checked });
    render(st);
  });

  $('select-ip').addEventListener('change', async (e) => {
    const st = await apiPost('/api/panel/settings', { selectedIp: e.target.value });
    render(st);
    showToast(t('已切换局域网 IP 为 {ip}', { ip: e.target.value }));
  });

  $('btn-check-update').addEventListener('click', async () => {
    if (updateActionBusy) return;
    justUpdated = null;
    updateActionBusy = true;
    $('btn-check-update').disabled = true;
    $('btn-check-update').textContent = t('检查中…');
    try {
      const st = await apiPost('/api/panel/update/check', {});
      render(st);
      const u = st.update || {};
      if (u.status === 'available') {
        showToast(t('发现新版本 v{version}', { version: u.latestVersion }));
      } else if (u.status === 'up_to_date') {
        showToast(t('当前已是最新版本'));
      } else if (u.status === 'no_release') {
        showToast(t('仓库暂未发布任何 Release 版本'));
      } else if (u.status === 'error') {
        showToast(t(u.error || '更新失败'));
      }
    } catch (err) {
      showToast(String(err?.message || err));
    } finally {
      updateActionBusy = false;
      if (latestState) renderUpdateCard(latestState);
    }
  });

  $('btn-apply-update').addEventListener('click', async () => {
    if (updateActionBusy) return;
    justUpdated = null;
    updateActionBusy = true;
    $('btn-apply-update').disabled = true;
    $('btn-check-update').disabled = true;
    $('btn-apply-update').textContent = t('更新中…');
    try {
      const st = await apiPost('/api/panel/update/apply', {});
      const u = st.update || {};
      if (u.status === 'restarting') {
        pendingRestart = {
          version: u.updatedToVersion || u.latestVersion,
          needsAppRestart: Boolean(u.needsAppRestart),
        };
        showToast(t('正在重启以应用 v{version}…', { version: pendingRestart.version }));
        setTimeout(refreshState, 1200);
      } else if (u.status === 'updated') {
        showToast(t('已更新至 v{version}', { version: u.updatedToVersion || u.latestVersion }));
      } else if (u.status === 'error') {
        showToast(t(u.error || '更新失败'));
      }
      render(st);
    } catch (err) {
      showToast(String(err?.message || err));
    } finally {
      updateActionBusy = false;
      if (latestState) renderUpdateCard(latestState);
    }
  });

  $('btn-probe-ls').addEventListener('click', async () => {
    const st = await apiPost('/api/panel/probe-ls', {});
    render(st);
    showToast(
      st.ls?.ok
        ? t('连通成功 ({latency}ms)', { latency: st.ls.latencyMs })
        : st.ls?.error || t('未发现 Language Server')
    );
  });

  $('btn-apply-port').addEventListener('click', async () => {
    const port = Number($('input-port').value);
    if (!Number.isInteger(port) || port < 1024 || port > 65535) {
      showToast(t('请输入 1024-65535 之间的端口'));
      return;
    }
    const st = await apiPost('/api/panel/settings', { port });
    render(st);
    showToast(
      st.lan.error
        ? t('端口变更失败：{error}', { error: st.lan.error })
        : t('已监听端口 {port}', { port })
    );
  });

  $('btn-revoke-all').addEventListener('click', async () => {
    const st = await apiPost('/api/panel/revoke', { all: true });
    render(st);
    showToast(t('已吊销全部设备连接'));
  });

  $('device-list').addEventListener('click', async (e) => {
    const startBtn = e.target.closest('[data-rename-start]');
    if (startBtn) {
      editingDeviceId = startBtn.dataset.renameStart;
      renderDeviceList();
      return;
    }
    const saveBtn = e.target.closest('[data-rename-save]');
    if (saveBtn) {
      await saveDeviceRename(saveBtn.dataset.renameSave);
      return;
    }
    if (e.target.closest('[data-rename-cancel]')) {
      editingDeviceId = null;
      renderDeviceList();
      return;
    }
    const btn = e.target.closest('[data-revoke]');
    if (!btn) return;
    editingDeviceId = null;
    const st = await apiPost('/api/panel/revoke', { deviceId: btn.dataset.revoke });
    render(st);
    showToast(t('已踢出设备'));
  });

  $('device-list').addEventListener('keydown', async (e) => {
    const input = e.target.closest('[data-rename-input]');
    if (!input) return;
    if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault();
      await saveDeviceRename(input.dataset.renameInput);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      editingDeviceId = null;
      renderDeviceList();
    }
  });

  // Boot loop
  applyI18n();
  refreshState();
  setInterval(refreshState, 2000);
})();
