/**
 * Lightweight zero-dependency i18n for the mobile web client.
 *
 * Chinese source strings act as translation keys (so the default zh-CN locale
 * renders the original copy unchanged), while the English dictionary maps them
 * to English translations. By default, language follows the desktop host UI
 * locale (`data-host-locale` injected into HTML on page load/refresh), falling
 * back to browser language detection and then zh-CN. Manual toggles persist in
 * localStorage (`aglr_lang` + `aglr_lang_manual=1`) and toggling back to the
 * desktop locale resumes following the desktop setting.
 */
(() => {
  const AGLR = (window.AGLR = window.AGLR || {});
  const STORAGE_KEY = 'aglr_lang';
  const MANUAL_KEY = 'aglr_lang_manual';
  const LANG_ZH = 'zh-CN';
  const LANG_EN = 'en';

  const EN = {
    '切换语言': 'Switch language',
    '确认操作': 'Confirm',
    '确定': 'Confirm',
    '取消': 'Cancel',
    '删除': 'Delete',
    '撤回': 'Revert',
    '断开': 'Disconnect',
    '刷新': 'Refresh',
    '关闭': 'Close',
    '刚刚': 'Just now',
    '{n}秒前': '{n}s ago',
    '{n}分钟前': '{n}m ago',
    '{n}小时前': '{n}h ago',
    '{n}天前': '{n}d ago',
    '{count} 步': '{count} steps',
    '新会话': 'New chat',
    '已置顶': 'Pinned',
    '删除会话': 'Delete chat',
    '暂无符合条件的会话': 'No matching chats',
    '在 {name} 新建会话': 'New chat in {name}',
    '不绑定工作区，直接开始对话': 'No workspace bound; start chatting directly',
    '当前': 'Current',
    '无匹配工作区': 'No matching workspaces',
    '其他会话': 'Other chats',
    '默认模型': 'Default model',
    'Gemini 额度': 'Gemini quota',
    'Claude 额度': 'Claude quota',
    '请求 /api/quota 失败': 'Failed to fetch /api/quota',
    '周额度获取失败：{error}': 'Failed to fetch weekly quota: {error}',
    '未获取到周额度。': 'No weekly quota available.',
    '未获取到该类模型的额度': 'No quota available for this model family',
    '周额度': 'Weekly quota',
    '5小时额度': '5-hour quota',
    '‹ 返回': '‹ Back',
    '↻ 刷新': '↻ Refresh',
    '剩余额度': 'Remaining quota',
    '查看额度': 'View usage',
    '剩余额度详情': 'Remaining quota details',
    '模型选择器': 'Model picker',
    '暂未获取到模型列表': 'No models available yet',
    '推荐': 'Recommended',
    '切换思考强度': 'Switch thinking effort',
    '切换子模型 / 预设': 'Switch sub-model / preset',
    '该 Orchestrator 预设未提供可选思考强度，强度由服务端内置。':
      'This Orchestrator preset has no selectable thinking effort; it is controlled by the server.',
    '即将重置': 'Resetting soon',
    '{n}分钟后重置': 'Resets in {n} min',
    '{h}小时{m}分后重置': 'Resets in {h}h {m}m',
    '{h}小时后重置': 'Resets in {h}h',
    '{d}天{h}小时后重置': 'Resets in {d}d {h}h',
    '{d}天后重置': 'Resets in {d}d',
    '不启用思考': 'Thinking off',
    '标准': 'Standard',
    '标准模式': 'Standard mode',
    '极速轻量': 'Minimal & fast',
    '更快响应': 'Faster responses',
    '均衡速度与推理': 'Balanced speed & reasoning',
    '深度推理': 'Deep reasoning',
    '极致思考': 'Maximum thinking',
    '开启深度思考': 'Enable deep thinking',
    '{label} 规划器 · 内置思考强度': '{label} planner · built-in thinking effort',
    '先制定分步执行计划': 'Draft a step-by-step execution plan first',
    '压缩当前对话上下文': 'Compact the current conversation context',
    '持续执行直至彻底完成目标': 'Keep executing until the goal is fully completed',
    '通过提问对齐方案与细节': 'Align on approach and details through questions',
    '深度思考与严格验证模式': 'Deep thinking with strict verification mode',
    '读取文件失败': 'Failed to read file',
    '无法解析图片：{name}': 'Unable to parse image: {name}',
    '图片压缩失败': 'Image compression failed',
    '浏览器不支持图片压缩': 'Browser does not support image compression',
    '图片 {name} 超过 {size}，请换一张较小的图片': 'Image {name} exceeds {size}; please choose a smaller image',
    '{name} 超过 {size}': '{name} exceeds {size}',
    '文本文件 {name} 超过 {size} 限制': 'Text file {name} exceeds the {size} limit',
    '暂不支持该文件格式：{name}（支持图片及常见代码/文本文件）':
      'Unsupported file format: {name} (images and common code/text files are supported)',
    '未知类型': 'unknown type',
    '请查看附加的图片。': 'Please see the attached image.',
    '移除图片': 'Remove image',
    '移除文件': 'Remove file',
    '正在处理图片…': 'Processing images…',
    '添加上下文': 'Add context',
    '图片 / 相册': 'Image / Photo library',
    '文件': 'Files',
    '单条消息最多附加 {count} 张图片': 'Up to {count} images can be attached per message',
    '图片总大小不能超过 {size}': 'Total image size cannot exceed {size}',
    '添加附件失败': 'Failed to add attachment',
    '调用 {count} 个子代理': 'Invoke {count} subagents',
    '子代理 · {role}': 'Subagent · {role}',
    '浏览器 · {role}': 'Browser · {role}',
    '浏览器任务': 'Browser task',
    '已启动 {role}': 'Started {role}',
    '正在使用浏览器': 'Using browser',
    '子代理运行中': 'Subagent working',
    '临时错误（已重试）': 'Transient error (retried)',
    '消息 · {role}': 'Message · {role}',
    '定义子代理 · {role}': 'Define subagent · {role}',
    '管理子代理': 'Manage subagents',
    '该步骤数据超出限制，已跳过': 'Step data exceeded the limit and was skipped',
    '权限已处理': 'Permission handled',
    '工具授权': 'Tool authorization',
    '提问已确认': 'Question answered',
    '修改 #{n}': 'Edit #{n}',
    '── 后续修改 ──': '── Later edits ──',
    '── 下一处修改 ──': '── Next edit ──',
    '── 修改 #{n} ──': '── Edit #{n} ──',
    '文件修改': 'File edit',
    '··· 省略 {count} 行未改动 ···': '··· {count} unchanged lines omitted ···',
    '正在思考…': 'Thinking…',
    '思考了 {duration}': 'Thought for {duration}',
    '思考过程': 'Thought process',
    '正在执行步骤…': 'Running steps…',
    '思考了 {count} 次': 'Thought {count} times',
    '已思考并执行 {count} 个步骤': 'Thought and ran {count} steps',
    '已执行 {count} 个步骤': 'Ran {count} steps',
    '附件图片': 'Attached image',
    '读取': 'Read',
    '大纲': 'Outline',
    '分析': 'Analyze',
    '搜索': 'Search',
    '目录': 'Directory',
    '查找': 'Find',
    '终止命令': 'Stop command',
    '网页搜索': 'Web search',
    '工具': 'Tool',
    '{scope} · {count} 条': '{scope} · {count} results',
    '{count} 条': '{count} results',
    '{count} 项': '{count} items',
    '等待审批': 'Awaiting approval',
    '有新回复': 'New reply',
    '有后台会话等待审批': 'Background chat awaiting approval',
    '有未读完成会话': 'Unread completed chat',
    '关闭通知': 'Dismiss notification',
    '任务完成': 'Task completed',
    '任务出错': 'Task failed',
    '运行中': 'Running',
    '(命令)': '(command)',
    '复制命令': 'Copy command',
    '复制命令与输出': 'Copy command and output',
    '拒绝': 'Deny',
    '批准执行': 'Approve',
    '复制内容': 'Copy',
    '允许 {action}?': 'Allow {action}?',
    '允许运行此命令?': 'Allow running this command?',
    '允许在沙箱外运行此命令?': 'Allow running this command outside the sandbox?',
    '允许写入此路径?': 'Allow writing to this path?',
    '允许读取此路径?': 'Allow reading this path?',
    '允许访问此路径?': 'Allow accessing this path?',
    '允许访问此网页?': 'Allow reading this URL?',
    '允许在此网站执行操作?': 'Allow acting on this website?',
    '允许从此链接下载?': 'Allow downloading from this URL?',
    '允许调用此 MCP 工具?': 'Allow calling this MCP tool?',
    '允许执行此操作?': 'Allow this action?',
    '是，仅允许这一次': 'Yes, allow once',
    '是，仅允许本次任务': 'Yes, allow for this task',
    '是，并在此对话中始终允许': 'Yes, and always allow in this conversation',
    '是，并在此对话中始终允许“{pattern}”': 'Yes, and always allow "{pattern}" in this conversation',
    '是，并在此项目中始终允许': 'Yes, and always allow in this project',
    '是，并在此项目中始终允许“{pattern}”': 'Yes, and always allow "{pattern}" in this project',
    '是，并在此工作区中始终允许': 'Yes, and always allow in this workspace',
    '是，并在此工作区中始终允许“{pattern}”': 'Yes, and always allow "{pattern}" in this workspace',
    '是，并始终允许': 'Yes, and always allow',
    '是，并始终允许“{pattern}”': 'Yes, and always allow "{pattern}"',
    '是，并在接下来的 {duration} 内跳过审查': 'Yes, bypass review for the next {duration}',
    '是，并暂时跳过审查': 'Yes, bypass review temporarily',
    '{h}小时': '{h}h',
    '{n}分钟': '{n}m',
    '否': 'No',
    '（告诉智能体接下来该做什么）': '(tell the agent what to do next)',
    '提交': 'Submit',
    '位于工作区外': 'Outside workspace',
    '被 .gitignore 忽略': 'Gitignored',
    '已在此对话中始终允许': 'Always allowed in this conversation',
    '已在此项目中始终允许': 'Always allowed in this project',
    '已在此工作区中始终允许': 'Always allowed in this workspace',
    '已始终允许': 'Always allowed',
    '已拒绝操作': 'Action denied',
    '已跳过审批': 'Approval skipped',
    '请求写入路径': 'Request write access',
    '请求读取路径': 'Request read access',
    '请求访问路径': 'Request path access',
    '已处理': 'Handled',
    '(目录)': '(directory)',
    '仅本次': 'Once',
    '本会话允许': 'Allow for chat',
    '允许': 'Allow',
    '工具调用': 'Tool call',
    '请求访问网页': 'Request web access',
    '请求工具权限': 'Request tool permission',
    '或输入自定义回答…': 'Or type a custom answer…',
    '需要你的确认': 'Your confirmation is needed',
    '等待回复': 'Awaiting reply',
    '已提交': 'Submitted',
    '跳过': 'Skip',
    '提交回答': 'Submit answer',
    '无控制台输出': 'No console output',
    '执行计划': 'Execution plan',
    '思考 {duration}': 'Thought for {duration}',
    '思考': 'Thought',
    '修改': 'Edit',
    '··· 已省略剩余 {count} 行 ···': '··· {count} more lines omitted ···',
    '暂无可预览的 Diff 行': 'No diff lines to preview',
    '查看': 'View',
    '{count} 个文件改动': '{count} file changes',
    '复制回复内容': 'Copy reply',
    '从此处 Fork 新会话': 'Fork a new chat from here',
    '点赞': 'Like',
    '点踩': 'Dislike',
    '复制消息': 'Copy message',
    '撤回此条消息': 'Revert this message',
    '任务运行中，请先停止再撤回': 'Task is running; stop it before reverting',
    '加载中…': 'Loading…',
    '加载更早消息': 'Load older messages',
    '发送失败': 'Failed to send',
    '发送中…': 'Sending…',
    '等待首条消息…': 'Waiting for the first message…',
    '复制代码': 'Copy code',
    '已连接 {count} 个 Language Server': 'Connected to {count} Language Server(s)',
    '未发现 Language Server': 'No Language Server found',
    'Language Server 离线': 'Language Server offline',
    '加载会话列表失败': 'Failed to load chat list',
    '无法连接 Antigravity Language Server': 'Unable to connect to Antigravity Language Server',
    '正在加载会话流…': 'Loading conversation…',
    '加载失败': 'Failed to load',
    '加载更早消息失败': 'Failed to load older messages',
    '连接中': 'Connecting',
    '实时流已连接': 'Live stream connected',
    '重连中': 'Reconnecting',
    '图片处理中，请稍候…': 'Processing images, please wait…',
    '已发送停止指令': 'Stop command sent',
    '停止失败': 'Failed to stop',
    '分叉会话': 'Fork chat',
    '将从此条回复处创建一个新的独立会话分支，原会话内容保持不变。':
      'A new independent chat branch will be created from this reply; the original chat stays unchanged.',
    '创建分支': 'Create branch',
    '已创建分支会话': 'Branch chat created',
    'Fork 会话失败': 'Failed to fork conversation',
    '感谢点赞反馈': 'Thanks for your feedback',
    '已记录点踩反馈': 'Negative feedback recorded',
    '已取消反馈': 'Feedback cleared',
    '提交反馈失败': 'Failed to submit feedback',
    '确定回退到此条消息之前吗？将撤回此条消息及之后的全部回复':
      'Revert to before this message? This withdraws this message and all replies after it.',
    ' 等 {count} 个文件': ' and {count} more files',
    '，并还原 {count} 个文件的代码修改（{sample}{more}）':
      ', and restores code changes in {count} file(s) ({sample}{more})',
    '，原消息文本会保留在输入框中。': ', and keeps the original message text in the input box.',
    '。': '.',
    '撤回消息': 'Revert message',
    '已撤回并还原 {count} 个文件': 'Reverted and restored {count} file(s)',
    '已撤回该条消息': 'Message reverted',
    '撤回失败': 'Failed to revert',
    '已批准执行': 'Approved',
    '已拒绝命令': 'Command denied',
    '提交审批失败': 'Failed to submit approval',
    '已拒绝访问': 'Access denied',
    '已允许文件访问': 'File access allowed',
    '提交文件权限失败': 'Failed to submit file permission',
    '已跳过提问': 'Question skipped',
    '已提交回答': 'Answer submitted',
    '提交回答失败': 'Failed to submit answer',
    '就绪': 'Ready',
    '已刷新': 'Refreshed',
    '断开配对': 'Disconnect pairing',
    '确定断开当前手机配对吗？下次需要重新扫码或输入配对码。':
      'Disconnect this phone? You will need to scan the QR code or enter the pairing code again next time.',
    '确定删除会话「{title}」吗？删除后无法恢复。':
      'Delete chat "{title}"? This cannot be undone.',
    '确定删除该会话吗？删除后无法恢复。': 'Delete this chat? This cannot be undone.',
    '已删除会话': 'Chat deleted',
    '删除失败': 'Delete failed',
    '代码已复制': 'Code copied',
    '复制失败': 'Copy failed',
    '已复制到剪贴板': 'Copied to clipboard',
    '正在刷新额度…': 'Refreshing quota…',
    'Antigravity LAN · 实时远控': 'Antigravity LAN · Live Remote',
    '切换深浅色主题': 'Toggle light/dark theme',
    '切换主题': 'Toggle theme',
    '刷新会话列表': 'Refresh chat list',
    '搜索会话或项目…': 'Search chats or projects…',
    '筛选会话': 'Filter chats',
    '全部': 'All',
    '正在加载会话…': 'Loading chats…',
    '新建会话': 'New chat',
    '返回会话列表': 'Back to chat list',
    '未连接': 'Disconnected',
    '待审批': 'Approval',
    '停止生成': 'Stop generating',
    '停止': 'Stop',
    '开始新会话': 'Start a new chat',
    '选择目标工作区': 'Select target workspace',
    '搜索工作区…': 'Search workspaces…',
    '工作区可选（默认 No project），在下方选择模型或附加文件，发送首条消息即开始执行。':
      'Workspace is optional (defaults to No project). Pick a model or attach files below, then send the first message to start.',
    '回到底部': 'Back to bottom',
    '↓ 回到底部': '↓ Back to bottom',
    '与桌面实例连接已断开，正在自动重连或请刷新页面。':
      'Disconnected from the desktop instance. Reconnecting automatically or please refresh the page.',
    '添加图片': 'Add image',
    '发送': 'Send',
    '图片预览': 'Image preview',
    '关闭预览': 'Close preview',
    '预览图片': 'Preview image',
    'No project': 'No project',
    '此对话': 'This conversation',
    '来自设置': 'From settings',
    '权限模式': 'Permission mode',
    '此对话权限设置': 'Conversation permission policy',
    '请求审查': 'Request Review',
    '在沙箱中运行命令；执行敏感操作前先询问。': 'Run commands in sandbox; ask before sensitive actions.',
    '自动': 'Auto',
    '自动决定是否运行命令。': 'Automatically decide whether to run commands.',
    '极速': 'Turbo',
    '无限制运行所有命令。': 'Run all commands without restrictions.',
    '已切换为「{mode}」模式': 'Switched to {mode} mode',
    '同步权限模式失败': 'Failed to sync permission mode',
  };

  function normalizeLang(lang) {
    const s = String(lang || '').trim().toLowerCase();
    if (s === 'en' || s.startsWith('en-') || s.startsWith('en_')) return LANG_EN;
    if (s === 'zh' || s.startsWith('zh-') || s.startsWith('zh_')) return LANG_ZH;
    return '';
  }

  function readInjectedHostLocale() {
    try {
      const root = typeof document !== 'undefined' && document ? document.documentElement : null;
      const raw =
        (root && root.dataset && root.dataset.hostLocale) ||
        (root && typeof root.getAttribute === 'function' && root.getAttribute('data-host-locale')) ||
        '';
      return normalizeLang(raw);
    } catch {
      return '';
    }
  }

  function readManualLang() {
    try {
      if (localStorage.getItem(MANUAL_KEY) !== '1') return '';
      return normalizeLang(localStorage.getItem(STORAGE_KEY));
    } catch {
      return '';
    }
  }

  function clearManualStorage() {
    try {
      if (typeof localStorage.removeItem === 'function') {
        localStorage.removeItem(MANUAL_KEY);
        localStorage.removeItem(STORAGE_KEY);
      } else {
        localStorage.setItem(MANUAL_KEY, '');
        localStorage.setItem(STORAGE_KEY, '');
      }
    } catch {
      // ignore storage failures
    }
  }

  function detectBrowserLang() {
    try {
      const nav =
        (typeof navigator !== 'undefined' && navigator && navigator.language) ||
        (window.navigator && window.navigator.language) ||
        '';
      if (nav) return normalizeLang(nav) || LANG_ZH;
    } catch {
      // ignore navigator failures
    }
    return LANG_ZH;
  }

  let hostLocale = readInjectedHostLocale();
  let manualPinned = false;

  function detectLang(hostLocaleOverride = '') {
    const manual = readManualLang();
    if (manual) return manual;
    const host = normalizeLang(hostLocaleOverride) || hostLocale || readInjectedHostLocale();
    if (host) return host;
    return detectBrowserLang();
  }

  let current = (() => {
    const manual = readManualLang();
    if (manual) {
      manualPinned = true;
      return manual;
    }
    if (hostLocale) return hostLocale;
    return detectBrowserLang();
  })();

  function translate(lang, key, vars) {
    const src = String(key ?? '');
    let out = src;
    if (lang === LANG_EN && Object.prototype.hasOwnProperty.call(EN, src)) {
      out = EN[src];
    }
    if (vars && typeof vars === 'object') {
      out = out.replace(/\{(\w+)\}/g, (m, name) =>
        Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : m
      );
    }
    return out;
  }

  function t(key, vars) {
    return translate(current, key, vars);
  }

  function applyStaticDom() {
    if (typeof document === 'undefined' || !document || !document.documentElement) return;
    try {
      document.documentElement.lang = current === LANG_EN ? 'en' : 'zh-CN';
    } catch {
      // ignore
    }
    const hasQuery = typeof document.querySelectorAll === 'function';
    if (!hasQuery) return;
    const each = (selector, fn) => {
      try {
        for (const el of Array.from(document.querySelectorAll(selector) || [])) fn(el);
      } catch {
        // ignore DOM query failures in headless environments
      }
    };

    each('[data-i18n]', (el) => {
      el.textContent = t(el.getAttribute('data-i18n'));
    });
    each('[data-i18n-placeholder]', (el) => {
      el.setAttribute('placeholder', t(el.getAttribute('data-i18n-placeholder')));
    });
    each('[data-i18n-title]', (el) => {
      el.setAttribute('title', t(el.getAttribute('data-i18n-title')));
    });
    each('[data-i18n-aria-label]', (el) => {
      el.setAttribute('aria-label', t(el.getAttribute('data-i18n-aria-label')));
    });
    each('[data-i18n-alt]', (el) => {
      el.setAttribute('alt', t(el.getAttribute('data-i18n-alt')));
    });
    each('[data-lang-toggle]', (el) => {
      const label = t('切换语言');
      el.setAttribute('title', label);
      el.setAttribute('aria-label', label);
      const badge = typeof el.querySelector === 'function' ? el.querySelector('.lang-toggle-label') : null;
      if (badge) badge.textContent = current === LANG_EN ? '中' : 'EN';
    });
  }

  function setLang(lang, { manual = true, followHostIfMatch = false } = {}) {
    const next = normalizeLang(lang) || LANG_ZH;
    const changed = next !== current;
    current = next;
    if (manual) {
      if (followHostIfMatch && hostLocale && current === hostLocale) {
        manualPinned = false;
        clearManualStorage();
      } else {
        manualPinned = true;
        try {
          localStorage.setItem(STORAGE_KEY, current);
          localStorage.setItem(MANUAL_KEY, '1');
        } catch {
          // ignore storage failures
        }
      }
    }
    applyStaticDom();
    if (changed) {
      try {
        if (typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
          window.dispatchEvent(new CustomEvent('aglr:languagechange', { detail: { lang: current } }));
        }
      } catch {
        // ignore event dispatch failures
      }
    }
    return current;
  }

  function toggleLang() {
    return setLang(current === LANG_EN ? LANG_ZH : LANG_EN, {
      manual: true,
      followHostIfMatch: true,
    });
  }

  AGLR.i18n = {
    STORAGE_KEY,
    MANUAL_KEY,
    SUPPORTED: [LANG_ZH, LANG_EN],
    get lang() {
      return current;
    },
    get isEnglish() {
      return current === LANG_EN;
    },
    get hostLocale() {
      return hostLocale;
    },
    get isManual() {
      return manualPinned;
    },
    t,
    translate,
    setLang,
    toggleLang,
    applyDom: applyStaticDom,
    detectLang,
    dictionary: EN,
  };

  applyStaticDom();
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    try {
      document.addEventListener('DOMContentLoaded', applyStaticDom);
    } catch {
      // ignore
    }
  }
})();
