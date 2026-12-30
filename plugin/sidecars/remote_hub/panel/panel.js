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
    '通知推送': 'Notifications',
    '仅站内': 'In-app only',
    '已关闭': 'Disabled',
    '当前会话页内静默；切到列表/其他会话弹站内横幅；锁屏或离线时走第三方 Webhook 推送。':
      'Silent while viewing the active chat; in-app banner when on the list or another chat; external webhook when locked or offline.',
    '启用通知推送': 'Enable notifications',
    '触发事件': 'Trigger events',
    '等待审批': 'Awaiting approval',
    '任务完成': 'Task completed',
    '任务报错': 'Task error',
    '手机端站内悬浮提醒（切列表/其他会话时）': 'Mobile in-app banner (on list / other chat)',
    '站内提醒播放轻提示音': 'Play subtle chime for in-app banner',
    '通知范围': 'Scope',
    '全部会话': 'All chats',
    '仅手机参与会话': 'Mobile chats only',
    '离线防打扰延迟': 'Offline grace delay',
    '审批离线延迟': 'Approval delay',
    '完成离线延迟（未读才推）': 'Completion delay (unread only)',
    '立即 (0s)': 'Immediate (0s)',
    '5 秒': '5s',
    '5 秒（推荐）': '5s (recommended)',
    '10 秒': '10s',
    '15 秒': '15s',
    '15 秒（推荐）': '15s (recommended)',
    '30 秒': '30s',
    '60 秒': '60s',
    '60 秒（推荐）': '60s (recommended)',
    '2 分钟': '2 min',
    '5 分钟': '5 min',
    '电脑端免打扰（仅对手机离线 Webhook 生效）': 'Desktop quiet mode (offline webhook only)',
    '键鼠活跃时静默（延迟后检查）': 'Mute while active (checked after delay)',
    '仅电脑锁屏 / 息屏时推送': 'Push only when screen locked / asleep',
    '关闭电脑端检测（仅看手机状态）': 'Disable desktop check (mobile presence only)',
    '离开电脑判定时长（键鼠无操作超此时长才推）': 'Desktop away threshold (idle time)',
    '电脑使用中（键鼠空闲 {detail}，已静默）': 'desktop active (idle {detail}, muted)',
    '电脑使用中（已静默）': 'desktop active (muted)',
    '电脑亮屏未锁屏（已静默）': 'desktop screen unlocked (muted)',
    '离线/锁屏 Webhook 推送': 'Offline / lock-screen webhook',
    '推送渠道': 'Provider',
    '飞书机器人': 'Feishu Bot',
    '企业微信机器人': 'WeCom Bot',
    '钉钉机器人': 'DingTalk Bot',
    '自定义 JSON Webhook': 'Custom JSON Webhook',
    'Webhook 地址': 'Webhook URL',
    '自定义 JSON 模板（留空使用默认结构）': 'Custom JSON template (leave blank for default)',
    '保存推送配置': 'Save settings',
    '发送测试通知': 'Send test',
    '发送中…': 'Sending…',
    '已保存推送配置': 'Notification settings saved',
    '测试通知发送成功': 'Test notification sent',
    '测试失败：{error}': 'Test failed: {error}',
    '请先填写有效的 http:// 或 https:// Webhook 地址': 'Enter a valid http:// or https:// webhook URL first',
    '最近推送成功（{provider} · {time}）': 'Last push succeeded ({provider} · {time})',
    '最近推送失败（{provider}）：{error}': 'Last push failed ({provider}): {error}',
    '最近事件（{time}）：{event} → {result}': 'Last event ({time}): {event} → {result}',
    '手机正查看当前会话（已静默）': 'phone viewing this chat (silent)',
    '手机在前台，已发站内提醒': 'phone in foreground (in-app banner sent)',
    '已触发 {provider} 推送': '{provider} webhook sent',
    '等待防打扰延迟后推送…': 'waiting grace delay before webhook…',
    '延迟期间已处理或已切回前台（已取消推送）': 'resolved or resumed during grace delay (canceled)',
    '会话已读或已继续对话（已取消推送）': 'already read or continued (canceled)',
    '未开启 Webhook 开关或未填地址': 'webhook disabled or URL empty',
    '仅限手机参与的会话（已忽略）': 'ignored (mobile chats only)',
    '已保存，但「离线/锁屏 Webhook 推送」开关尚未开启': 'Saved, but the offline webhook switch is still off',
    'Webhook 配置已变更，请先点击「发送测试通知」验证通过后再保存':
      'Webhook settings changed — click "Send test" and pass verification before saving',
    '请先填写有效的 Webhook 地址并点击「发送测试通知」验证':
      'Enter a valid webhook URL and click "Send test" to verify first',
    '已通过测试验证，点击「保存推送配置」即可生效':
      'Test passed — click "Save settings" to apply',
    '填入 Bark 推送地址，如 https://api.day.app/你的Key；点击通知将直达手机端对应会话。':
      'Enter your Bark URL, e.g. https://api.day.app/YOUR_KEY; tapping opens the target chat.',
    '填入飞书群自定义机器人的 Webhook URL（若开启关键词校验，可填“Antigravity”）。':
      'Enter your Feishu custom bot webhook URL (keyword filter: "Antigravity").',
    '填入企业微信群机器人的 Webhook URL。': 'Enter your WeCom group bot webhook URL.',
    '填入钉钉群自定义机器人的 Webhook URL（安全设置可加关键词“Antigravity”或“任务”）。':
      'Enter your DingTalk bot webhook URL (keyword filter: "Antigravity").',
    '填入 ntfy 主题地址，如 https://ntfy.sh/my-aglr-topic（支持自建）。':
      'Enter your ntfy topic URL, e.g. https://ntfy.sh/my-aglr-topic.',
    '填入 https://api.telegram.org/bot<TOKEN>/sendMessage 并填写下方 Chat ID。':
      'Enter https://api.telegram.org/bot<TOKEN>/sendMessage and set Chat ID below.',
    '支持占位符：{{title}}、{{body}}、{{url}}、{{event}}、{{conversationTitle}}。':
      'Placeholders: {{title}}, {{body}}, {{url}}, {{event}}, {{conversationTitle}}.',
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
    syncAllCustomSelects();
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
  let notifyFormDirty = false;
  let notifyTesting = false;
  let testedWebhookSig = '';
  const customSelects = new Map();

  function closeAllCustomSelects(exceptId = '') {
    for (const [id, ctrl] of customSelects.entries()) {
      if (id !== exceptId) ctrl.close();
    }
  }

  function enhanceSelect(selectId) {
    const sel = $(selectId);
    if (!sel || customSelects.has(selectId)) return customSelects.get(selectId) || null;

    const wrap = document.createElement('div');
    wrap.className = 'cselect';
    wrap.dataset.forSelect = selectId;

    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = 'cselect-trigger';
    trigger.setAttribute('aria-haspopup', 'listbox');
    trigger.setAttribute('aria-expanded', 'false');
    trigger.innerHTML =
      '<span class="cselect-label"></span>' +
      '<span class="cselect-caret" aria-hidden="true">' +
      '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">' +
      '<path d="M4.2 6.2L8 10l3.8-3.8"/>' +
      '</svg></span>';

    const menu = document.createElement('div');
    menu.className = 'cselect-menu hidden';
    menu.setAttribute('role', 'listbox');

    sel.classList.add('cselect-native');
    sel.tabIndex = -1;
    sel.parentNode.insertBefore(wrap, sel);
    wrap.appendChild(sel);
    wrap.appendChild(trigger);
    wrap.appendChild(menu);

    let isOpen = false;

    function sync() {
      const opts = Array.from(sel.options || []);
      const cur = opts.find((o) => o.value === sel.value) || opts[0];
      const labelEl = trigger.querySelector('.cselect-label');
      if (labelEl) labelEl.textContent = cur ? cur.textContent : '';

      menu.innerHTML = opts
        .map((o) => {
          const active = o.value === sel.value;
          return (
            `<button type="button" class="cselect-opt${active ? ' selected' : ''}" role="option" aria-selected="${active}" data-val="${esc(o.value)}">` +
            `<span class="cselect-opt-text">${esc(o.textContent)}</span>` +
            `${active ? '<span class="cselect-check" aria-hidden="true">✓</span>' : ''}` +
            '</button>'
          );
        })
        .join('');
    }

    function open() {
      closeAllCustomSelects(selectId);
      sync();
      isOpen = true;
      wrap.classList.add('open');
      menu.classList.remove('hidden');
      trigger.setAttribute('aria-expanded', 'true');
      const rect = trigger.getBoundingClientRect();
      const spaceBelow = window.innerHeight - rect.bottom;
      wrap.classList.toggle('drop-up', spaceBelow < 180 && rect.top > spaceBelow);
    }

    function close() {
      if (!isOpen) return;
      isOpen = false;
      wrap.classList.remove('open', 'drop-up');
      menu.classList.add('hidden');
      trigger.setAttribute('aria-expanded', 'false');
    }

    trigger.addEventListener('click', (e) => {
      e.stopPropagation();
      if (isOpen) close();
      else open();
    });

    menu.addEventListener('click', (e) => {
      const optBtn = e.target.closest('.cselect-opt');
      if (!optBtn) return;
      e.stopPropagation();
      const nextVal = optBtn.dataset.val;
      const changed = sel.value !== nextVal;
      sel.value = nextVal;
      sync();
      close();
      if (changed) {
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      }
      trigger.focus();
    });

    trigger.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') close();
      else if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
        if (!isOpen) {
          e.preventDefault();
          open();
        }
      }
    });

    const ctrl = { sync, open, close };
    customSelects.set(selectId, ctrl);
    sync();
    return ctrl;
  }

  function syncAllCustomSelects() {
    for (const ctrl of customSelects.values()) ctrl.sync();
  }

  document.addEventListener('click', (e) => {
    if (!e.target.closest('.cselect')) closeAllCustomSelects();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeAllCustomSelects();
  });

  function webhookSignature(wh) {
    const w = wh && typeof wh === 'object' ? wh : {};
    return JSON.stringify({
      provider: String(w.provider || 'bark'),
      url: String(w.url || '').trim(),
      telegramChatId: String(w.telegramChatId || '').trim(),
      customTemplate: String(w.customTemplate || ''),
    });
  }

  function normalizeNotificationForm(cfg) {
    const c = cfg && typeof cfg === 'object' ? cfg : {};
    const ev = c.events && typeof c.events === 'object' ? c.events : {};
    const w = c.webhook && typeof c.webhook === 'object' ? c.webhook : {};
    return {
      enabled: Boolean(c.enabled),
      inAppEnabled: Boolean(c.inAppEnabled),
      soundEnabled: Boolean(c.soundEnabled),
      events: {
        approval: ev.approval !== false,
        completed: ev.completed !== false,
        error: ev.error !== false,
      },
      scope: String(c.scope || 'all'),
      graceSeconds: Number(c.graceSeconds ?? 5),
      completedGraceSeconds: Number(c.completedGraceSeconds ?? 15),
      desktopMuteMode: String(c.desktopMuteMode || 'active'),
      desktopIdleSeconds: Number(c.desktopIdleSeconds ?? 60),
      webhook: {
        enabled: Boolean(w.enabled),
        provider: String(w.provider || 'bark'),
        url: String(w.url || '').trim(),
        telegramChatId: String(w.telegramChatId || '').trim(),
        customTemplate: String(w.customTemplate || ''),
      },
    };
  }

  function notificationsEqual(a, b) {
    return JSON.stringify(normalizeNotificationForm(a)) === JSON.stringify(normalizeNotificationForm(b));
  }

  function syncNotifyActionButtons() {
    const saveBtn = $('btn-save-notify');
    const testBtn = $('btn-test-notify');
    const hintEl = $('notify-save-hint');
    if (!saveBtn || !testBtn) return;

    const current = normalizeNotificationForm(readNotificationForm());
    const saved = normalizeNotificationForm(latestState?.settings?.notifications || {});
    const isDirty = !notificationsEqual(current, saved);
    notifyFormDirty = isDirty;

    const hasValidUrl = Boolean(current.webhook.url && /^https?:\/\//i.test(current.webhook.url));
    const currentWhSig = webhookSignature(current.webhook);
    const savedWhSig = webhookSignature(saved.webhook);
    const webhookChangedOrNewlyEnabled =
      current.enabled &&
      current.webhook.enabled &&
      (currentWhSig !== savedWhSig || !saved.webhook.enabled || !saved.enabled);

    const webhookPassedTest = Boolean(hasValidUrl && testedWebhookSig && testedWebhookSig === currentWhSig);
    const needsTestBeforeSave = Boolean(
      current.enabled && current.webhook.enabled && (!hasValidUrl || (webhookChangedOrNewlyEnabled && !webhookPassedTest))
    );

    const canSave = Boolean(isDirty && !needsTestBeforeSave && !notifyTesting);
    saveBtn.disabled = !canSave;
    saveBtn.classList.toggle('primary', canSave);

    const highlightTest = Boolean(needsTestBeforeSave && hasValidUrl && !notifyTesting);
    testBtn.classList.toggle('primary', highlightTest);
    testBtn.disabled = Boolean(notifyTesting || !hasValidUrl);

    if (hintEl) {
      if (!isDirty) {
        hintEl.classList.add('hidden');
        hintEl.classList.remove('warn');
      } else if (needsTestBeforeSave) {
        hintEl.classList.remove('hidden');
        hintEl.classList.add('warn');
        hintEl.textContent = hasValidUrl
          ? t('Webhook 配置已变更，请先点击「发送测试通知」验证通过后再保存')
          : t('请先填写有效的 Webhook 地址并点击「发送测试通知」验证');
      } else if (webhookChangedOrNewlyEnabled && webhookPassedTest) {
        hintEl.classList.remove('hidden');
        hintEl.classList.remove('warn');
        hintEl.textContent = t('已通过测试验证，点击「保存推送配置」即可生效');
      } else {
        hintEl.classList.add('hidden');
        hintEl.classList.remove('warn');
      }
    }
  }

  const WEBHOOK_META = {
    bark: {
      label: 'Bark',
      placeholder: 'https://api.day.app/YourBarkKey',
      hint: '填入 Bark 推送地址，如 https://api.day.app/你的Key；点击通知将直达手机端对应会话。',
    },
    feishu: {
      label: '飞书',
      placeholder: 'https://open.feishu.cn/open-apis/bot/v2/hook/...',
      hint: '填入飞书群自定义机器人的 Webhook URL（若开启关键词校验，可填“Antigravity”）。',
    },
    wecom: {
      label: '企微',
      placeholder: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=...',
      hint: '填入企业微信群机器人的 Webhook URL。',
    },
    dingtalk: {
      label: '钉钉',
      placeholder: 'https://oapi.dingtalk.com/robot/send?access_token=...',
      hint: '填入钉钉群自定义机器人的 Webhook URL（安全设置可加关键词“Antigravity”或“任务”）。',
    },
    ntfy: {
      label: 'ntfy',
      placeholder: 'https://ntfy.sh/my-aglr-topic',
      hint: '填入 ntfy 主题地址，如 https://ntfy.sh/my-aglr-topic（支持自建）。',
    },
    telegram: {
      label: 'Telegram',
      placeholder: 'https://api.telegram.org/bot<TOKEN>/sendMessage',
      hint: '填入 https://api.telegram.org/bot<TOKEN>/sendMessage 并填写下方 Chat ID。',
    },
    custom: {
      label: 'Webhook',
      placeholder: 'https://example.com/webhook',
      hint: '支持占位符：{{title}}、{{body}}、{{url}}、{{event}}、{{conversationTitle}}。',
    },
  };

  function syncWebhookProviderFields() {
    const provider = $('select-webhook-provider')?.value || 'bark';
    const meta = WEBHOOK_META[provider] || WEBHOOK_META.bark;
    const urlInput = $('input-webhook-url');
    if (urlInput) urlInput.placeholder = meta.placeholder;
    const hintEl = $('webhook-url-hint');
    if (hintEl) hintEl.textContent = t(meta.hint);
    $('field-telegram-chat-id')?.classList.toggle('hidden', provider !== 'telegram');
    $('field-custom-template')?.classList.toggle('hidden', provider !== 'custom');
    const desktopMode = $('select-desktop-mute-mode')?.value || 'active';
    $('field-desktop-idle-sec')?.classList.toggle('hidden', desktopMode !== 'active');
  }

  function readNotificationForm() {
    return {
      enabled: Boolean($('toggle-notify-enabled')?.checked),
      inAppEnabled: Boolean($('toggle-notify-inapp')?.checked),
      soundEnabled: Boolean($('toggle-notify-sound')?.checked),
      events: {
        approval: Boolean($('chk-notify-approval')?.checked),
        completed: Boolean($('chk-notify-completed')?.checked),
        error: Boolean($('chk-notify-error')?.checked),
      },
      scope: $('select-notify-scope')?.value || 'all',
      graceSeconds: Number($('select-notify-grace')?.value || 0),
      completedGraceSeconds: Number($('select-notify-completed-grace')?.value || 0),
      desktopMuteMode: $('select-desktop-mute-mode')?.value || 'active',
      desktopIdleSeconds: Number($('select-desktop-idle-sec')?.value || 60),
      webhook: {
        enabled: Boolean($('toggle-webhook-enabled')?.checked),
        provider: $('select-webhook-provider')?.value || 'bark',
        url: String($('input-webhook-url')?.value || '').trim(),
        telegramChatId: String($('input-telegram-chat-id')?.value || '').trim(),
        customTemplate: String($('input-custom-template')?.value || ''),
      },
    };
  }

  function renderNotificationsCard(st) {
    const cfg = st.settings?.notifications || {};
    const wh = cfg.webhook || {};
    const badge = $('notify-badge');
    const body = $('notify-config-body');
    const lastEl = $('notify-last-result');

    if (badge) {
      if (!cfg.enabled) {
        badge.className = 'badge';
        badge.textContent = t('已关闭');
      } else if (wh.enabled && wh.url) {
        const meta = WEBHOOK_META[wh.provider] || WEBHOOK_META.custom;
        badge.className = 'badge ok';
        badge.textContent = meta.label;
      } else {
        badge.className = 'badge info';
        badge.textContent = t('仅站内');
      }
    }

    if (!notifyFormDirty) {
      if ($('toggle-notify-enabled')) $('toggle-notify-enabled').checked = Boolean(cfg.enabled);
      if ($('toggle-notify-inapp')) $('toggle-notify-inapp').checked = Boolean(cfg.inAppEnabled);
      if ($('toggle-notify-sound')) $('toggle-notify-sound').checked = Boolean(cfg.soundEnabled);
      if ($('chk-notify-approval')) $('chk-notify-approval').checked = cfg.events?.approval !== false;
      if ($('chk-notify-completed')) $('chk-notify-completed').checked = cfg.events?.completed !== false;
      if ($('chk-notify-error')) $('chk-notify-error').checked = cfg.events?.error !== false;
      if ($('select-notify-scope')) $('select-notify-scope').value = cfg.scope || 'all';
      if ($('select-notify-grace')) $('select-notify-grace').value = String(cfg.graceSeconds ?? 5);
      if ($('select-notify-completed-grace')) $('select-notify-completed-grace').value = String(cfg.completedGraceSeconds ?? 15);
      if ($('select-desktop-mute-mode')) $('select-desktop-mute-mode').value = cfg.desktopMuteMode || 'active';
      if ($('select-desktop-idle-sec')) $('select-desktop-idle-sec').value = String(cfg.desktopIdleSeconds ?? 60);
      if ($('toggle-webhook-enabled')) $('toggle-webhook-enabled').checked = Boolean(wh.enabled);
      if ($('select-webhook-provider')) $('select-webhook-provider').value = wh.provider || 'bark';
      if ($('input-webhook-url') && document.activeElement !== $('input-webhook-url')) {
        $('input-webhook-url').value = wh.url || '';
      }
      if ($('input-telegram-chat-id') && document.activeElement !== $('input-telegram-chat-id')) {
        $('input-telegram-chat-id').value = wh.telegramChatId || '';
      }
      if ($('input-custom-template') && document.activeElement !== $('input-custom-template')) {
        $('input-custom-template').value = wh.customTemplate || '';
      }
      syncWebhookProviderFields();
      syncAllCustomSelects();
    }

    if (body) {
      body.classList.toggle('disabled', !$('toggle-notify-enabled')?.checked);
    }
    syncNotifyActionButtons();

    const last = st.notifications?.lastWebhookResult;
    const trace = st.notifications?.lastEventTrace;
    if (lastEl) {
      const lines = [];
      if (trace && trace.at) {
        const evName =
          trace.type === 'approval_required'
            ? t('等待审批')
            : trace.type === 'task_error'
              ? t('任务报错')
              : t('任务完成');
        const pLabel = (WEBHOOK_META[trace.provider || wh.provider] || WEBHOOK_META.custom).label;
        let resText = trace.delivered;
        if (trace.delivered === 'skipped_viewing' || trace.delivered === 'skipped_viewing_after_grace') {
          resText = t('手机正查看当前会话（已静默）');
        } else if (trace.delivered === 'in_app' || trace.delivered === 'skipped_foreground_after_grace') {
          resText = t('手机在前台，已发站内提醒');
        } else if (trace.delivered === 'webhook') {
          resText = t('已触发 {provider} 推送', { provider: pLabel });
        } else if (trace.delivered === 'webhook_scheduled') {
          resText = t('等待防打扰延迟后推送…');
        } else if (trace.delivered === 'webhook_error') {
          resText = t('测试失败：{error}', { error: trace.detail || 'Error' });
        } else if (trace.delivered === 'canceled_read') {
          resText = t('会话已读或已继续对话（已取消推送）');
        } else if (trace.delivered === 'canceled_desktop_active') {
          resText = trace.detail
            ? t('电脑使用中（键鼠空闲 {detail}，已静默）', { detail: trace.detail })
            : t('电脑使用中（已静默）');
        } else if (trace.delivered === 'canceled_desktop_unlocked') {
          resText = t('电脑亮屏未锁屏（已静默）');
        } else if (trace.delivered === 'canceled_stale') {
          resText = t('延迟期间已处理或已切回前台（已取消推送）');
        } else if (trace.delivered === 'webhook_unconfigured' || trace.delivered === 'webhook_disabled') {
          resText = t('未开启 Webhook 开关或未填地址');
        } else if (trace.delivered === 'scope_filtered') {
          resText = t('仅限手机参与的会话（已忽略）');
        }
        lines.push(t('最近事件（{time}）：{event} → {result}', { time: formatRelative(trace.at), event: evName, result: resText }));
      }
      if (last && last.at && (!trace || last.at > trace.at || !last.ok)) {
        const pLabel = (WEBHOOK_META[last.provider] || WEBHOOK_META.custom).label;
        lines.push(
          last.ok
            ? t('最近推送成功（{provider} · {time}）', { provider: pLabel, time: formatRelative(last.at) })
            : t('最近推送失败（{provider}）：{error}', { provider: pLabel, error: last.error || 'Error' })
        );
      }
      if (lines.length > 0) {
        lastEl.classList.remove('hidden');
        lastEl.textContent = lines.join(' · ');
      } else {
        lastEl.classList.add('hidden');
      }
    }
  }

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

    // Notification settings card
    renderNotificationsCard(st);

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
    customSelects.get('select-ip')?.sync();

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

  // ---- Notification Settings Handlers ----
  const notifyCard = $('card-notifications');
  if (notifyCard) {
    const onFormMutated = () => {
      $('notify-config-body')?.classList.toggle('disabled', !$('toggle-notify-enabled')?.checked);
      syncWebhookProviderFields();
      syncNotifyActionButtons();
    };
    [
      'toggle-notify-enabled',
      'toggle-notify-inapp',
      'toggle-notify-sound',
      'chk-notify-approval',
      'chk-notify-completed',
      'chk-notify-error',
      'select-notify-scope',
      'select-notify-grace',
      'select-notify-completed-grace',
      'select-desktop-mute-mode',
      'select-desktop-idle-sec',
      'toggle-webhook-enabled',
      'select-webhook-provider',
    ].forEach((id) => $(id)?.addEventListener('change', onFormMutated));
    ['input-webhook-url', 'input-telegram-chat-id', 'input-custom-template'].forEach((id) =>
      $(id)?.addEventListener('input', () => {
        if (id === 'input-webhook-url') {
          const val = String($('input-webhook-url')?.value || '').trim();
          const savedUrl = String(latestState?.settings?.notifications?.webhook?.url || '').trim();
          const whToggle = $('toggle-webhook-enabled');
          if (val && /^https?:\/\//i.test(val) && !savedUrl && whToggle && !whToggle.checked) {
            whToggle.checked = true;
          }
        }
        onFormMutated();
      })
    );
  }

  $('btn-save-notify')?.addEventListener('click', async () => {
    if ($('btn-save-notify')?.disabled) return;
    const form = normalizeNotificationForm(readNotificationForm());
    if (form.webhook.url && !/^https?:\/\//i.test(form.webhook.url)) {
      showToast(t('请先填写有效的 http:// 或 https:// Webhook 地址'));
      $('input-webhook-url')?.focus();
      return;
    }
    try {
      const st = await apiPost('/api/panel/settings', { notifications: form });
      notifyFormDirty = false;
      if (form.webhook.enabled && form.webhook.url) {
        testedWebhookSig = webhookSignature(form.webhook);
      }
      render(st);
      if (form.webhook.url && !form.webhook.enabled) {
        showToast(t('已保存，但「离线/锁屏 Webhook 推送」开关尚未开启'));
      } else {
        showToast(t('已保存推送配置'));
      }
    } catch (err) {
      showToast(String(err?.message || err));
    }
  });

  $('btn-test-notify')?.addEventListener('click', async () => {
    if (notifyTesting) return;
    const form = normalizeNotificationForm(readNotificationForm());
    if (!form.webhook.url || !/^https?:\/\//i.test(form.webhook.url)) {
      showToast(t('请先填写有效的 http:// 或 https:// Webhook 地址'));
      $('input-webhook-url')?.focus();
      return;
    }
    const testingSig = webhookSignature(form.webhook);
    notifyTesting = true;
    const btn = $('btn-test-notify');
    btn.disabled = true;
    btn.textContent = t('发送中…');
    syncNotifyActionButtons();
    try {
      const res = await apiPost('/api/panel/notifications/test', { webhook: form.webhook });
      if (res?.ok) {
        testedWebhookSig = testingSig;
        showToast(t('测试通知发送成功'));
      } else {
        if (testedWebhookSig === testingSig) testedWebhookSig = '';
        showToast(t('测试失败：{error}', { error: res?.result?.error || 'Error' }));
      }
      if (res?.state) render(res.state);
    } catch (err) {
      if (testedWebhookSig === testingSig) testedWebhookSig = '';
      showToast(t('测试失败：{error}', { error: String(err?.message || err) }));
    } finally {
      notifyTesting = false;
      btn.textContent = t('发送测试通知');
      syncNotifyActionButtons();
    }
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
  [
    'select-notify-scope',
    'select-notify-grace',
    'select-notify-completed-grace',
    'select-desktop-mute-mode',
    'select-desktop-idle-sec',
    'select-webhook-provider',
    'select-ip',
  ].forEach(enhanceSelect);
  applyI18n();
  refreshState();
  setInterval(refreshState, 2000);
})();
