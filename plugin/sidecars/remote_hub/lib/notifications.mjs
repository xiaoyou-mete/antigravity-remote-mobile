/**
 * Multi-level notification hub for Antigravity LAN Remote:
 *   - Level 1: User is actively viewing the triggering conversation -> silent (no notification)
 *   - Level 2: Mobile page is foreground (on list or another conversation) -> In-App Banner via SSE
 *   - Level 3: Mobile page is hidden/locked/offline -> External Webhook (Bark/Feishu/WeCom/DingTalk/ntfy/Telegram/Custom)
 *
 * Zero external npm dependencies (uses Node built-in `fetch` and timers).
 */
import { getDesktopActivity, shouldMuteForDesktop } from './desktop_activity.mjs';
import { isRecoverableStepError, oversizedStepOffset } from './ls/rpc.mjs';
import { RUNNING_STATUS, WAITING_STEP_STATUS } from './ls/conversations.mjs';

const ACTIVE_POLL_MS = 1500;
const IDLE_POLL_MS = 4000;
const PRESENCE_STALE_MS = 35_000;
const VISIBLE_STALE_MS = 22_000;
const CANCEL_SUPPRESS_MS = 15_000;
const MAX_SEEN_KEYS = 500;
const TAIL_PROBE_WINDOW = 20;
const MAX_WATCH_PROBES = 10;
const WEBHOOK_TIMEOUT_MS = 10_000;

function trimSnippet(raw, maxLen = 100) {
  const s = String(raw || '')
    .replace(/```[\s\S]*?```/g, ' [代码] ')
    .replace(/[`*_#>]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!s) return '';
  return s.length > maxLen ? `${s.slice(0, maxLen - 1)}…` : s;
}

function isWaitingStatus(status) {
  return typeof status === 'string' && status.includes('WAITING');
}

function isTerminalStatus(status) {
  return status === 'CASCADE_RUN_STATUS_IDLE' || status === 'CASCADE_RUN_STATUS_ERROR';
}

export function extractApprovalSummary(step) {
  if (!step || typeof step !== 'object') return '需要你的确认';
  if (step.runCommand) {
    const cmd = trimSnippet(
      step.runCommand.proposedCommandLine || step.runCommand.commandLine || step.runCommand.command || '',
      90
    );
    return cmd ? `请求执行命令：${cmd}` : '请求执行终端命令';
  }
  const ri = step.requestedInteraction || {};
  const fpr = ri.filePermission || step.filePermission || null;
  if (fpr && typeof fpr === 'object') {
    const target = trimSnippet(fpr.absolutePathUri || fpr.path || '', 80);
    return target ? `请求文件权限：${target}` : '请求文件访问权限';
  }
  const ask = ri.askQuestion || step.askQuestion || null;
  if (ask && typeof ask === 'object') {
    const q = Array.isArray(ask.questions) && ask.questions[0]?.question ? trimSnippet(ask.questions[0].question, 90) : '';
    return q ? `需要回答：${q}` : '需要你的确认回答';
  }
  const perm = ri.permission || step.permission || null;
  if (perm && typeof perm === 'object') {
    const target = trimSnippet(perm.resource?.target || step.metadata?.toolCall?.name || perm.resource?.action || '', 80);
    return target ? `请求工具权限：${target}` : '请求工具执行权限';
  }
  const toolName = trimSnippet(step.metadata?.toolCall?.name || '', 60);
  return toolName ? `等待审批：${toolName}` : '需要你的权限审批';
}

export function extractErrorSummary(step) {
  if (!step || typeof step !== 'object') return '';
  const em = step.errorMessage;
  if (!em || typeof em !== 'object') return '';
  if (em.shouldShowUser === false || em.hidden === true) return '';
  const errObj = em.error && typeof em.error === 'object' ? em.error : {};
  if (errObj.shouldShowUser === false) return '';
  return trimSnippet(
    errObj.userErrorMessage || errObj.message || errObj.shortError || errObj.fullError || em.message || '',
    110
  );
}

export function extractOutcomeFromSteps(steps, runStatus = '') {
  const list = Array.isArray(steps) ? steps : [];
  if (runStatus === 'CASCADE_RUN_STATUS_ERROR') {
    for (let i = list.length - 1; i >= 0; i--) {
      const errText = extractErrorSummary(list[i]);
      if (errText) return { kind: 'task_error', body: errText };
    }
    return { kind: 'task_error', body: '任务执行异常中断，请前往查看详情' };
  }

  for (let i = list.length - 1; i >= 0; i--) {
    const s = list[i];
    if (!s || typeof s !== 'object') continue;
    if (s.type === 'CORTEX_STEP_TYPE_USER_INPUT') break;
    if (s.type === 'CORTEX_STEP_TYPE_ERROR_MESSAGE') {
      const errText = extractErrorSummary(s);
      if (errText) return { kind: 'task_error', body: errText };
      continue;
    }
    if (
      s.type === 'CORTEX_STEP_TYPE_INVOKE_SUBAGENT' ||
      s.type === 'CORTEX_STEP_TYPE_SUBAGENT' ||
      s.type === 'CORTEX_STEP_TYPE_BROWSER_SUBAGENT'
    ) {
      break;
    }
    if (s.type === 'CORTEX_STEP_TYPE_PLANNER_RESPONSE' && s.plannerResponse) {
      const text = trimSnippet(s.plannerResponse.modifiedResponse || s.plannerResponse.response || '', 110);
      if (text) return { kind: 'task_completed', body: text };
    }
  }
  return { kind: 'task_completed', body: '任务已完成，点击前往查看结果' };
}

function renderCustomTemplate(template, vars) {
  const trimmed = String(template || '').trim();
  if (!trimmed) {
    return JSON.stringify(vars);
  }
  return trimmed.replace(/\{\{(\w+)\}\}/g, (match, key) => {
    if (!Object.prototype.hasOwnProperty.call(vars, key)) return match;
    const val = String(vars[key] ?? '');
    // Escape safely for JSON string context
    return JSON.stringify(val).slice(1, -1);
  });
}

export function buildWebhookRequest(webhookCfg, event, { clickUrl = '' } = {}) {
  const provider = String(webhookCfg?.provider || 'bark');
  const rawUrl = String(webhookCfg?.url || '').trim();
  if (!rawUrl || !/^https?:\/\//i.test(rawUrl)) {
    throw new Error('Webhook URL 必须以 http:// 或 https:// 开头');
  }

  const rawTitle = String(event?.title || 'Antigravity 通知');
  const title = /antigravity/i.test(rawTitle) ? rawTitle : `[Antigravity] ${rawTitle}`;
  const body = String(event?.body || '');
  const eventType = String(event?.type || 'test');
  const isUrgent = eventType === 'approval_required' || eventType === 'task_error';
  const conversationId = String(event?.conversationId || '');
  const conversationTitle = String(event?.conversationTitle || '');

  const headers = { 'Content-Type': 'application/json; charset=utf-8' };

  if (provider === 'bark') {
    const cleanUrl = rawUrl.replace(/\/+$/, '');
    const payload = {
      title,
      body,
      group: 'Antigravity',
      level: isUrgent ? 'timeSensitive' : 'active',
      ...(clickUrl ? { url: clickUrl } : {}),
    };
    return { url: cleanUrl, method: 'POST', headers, body: JSON.stringify(payload) };
  }

  if (provider === 'feishu') {
    const headerTemplate =
      eventType === 'approval_required'
        ? 'orange'
        : eventType === 'task_error'
          ? 'red'
          : eventType === 'task_completed'
            ? 'green'
            : 'blue';
    const btnLabel =
      eventType === 'approval_required'
        ? '立即前往审批'
        : eventType === 'task_error'
          ? '查看错误详情'
          : eventType === 'task_completed'
            ? '查看任务结果'
            : '打开手机端';
    const btnType =
      eventType === 'task_error' ? 'danger' : eventType === 'test' ? 'default' : 'primary';

    const mdLines = [];
    if (conversationTitle) mdLines.push(`**会话**：${conversationTitle}`);
    if (body) mdLines.push(conversationTitle ? `**详情**：${body}` : body);
    if (mdLines.length === 0) mdLines.push(title);

    const elements = [
      {
        tag: 'div',
        text: {
          tag: 'lark_md',
          content: mdLines.join('\n'),
        },
      },
    ];
    if (clickUrl) {
      elements.push({ tag: 'hr' });
      elements.push({
        tag: 'action',
        actions: [
          {
            tag: 'button',
            text: { tag: 'plain_text', content: btnLabel },
            type: btnType,
            url: clickUrl,
          },
        ],
      });
    }
    elements.push({
      tag: 'note',
      elements: [
        {
          tag: 'plain_text',
          content: 'Antigravity LAN Remote · 局域网实时远控',
        },
      ],
    });

    const payload = {
      msg_type: 'interactive',
      card: {
        config: {
          wide_screen_mode: true,
          enable_forward: true,
        },
        header: {
          template: headerTemplate,
          title: {
            tag: 'plain_text',
            content: title,
          },
        },
        elements,
      },
    };
    return { url: rawUrl, method: 'POST', headers, body: JSON.stringify(payload) };
  }

  if (provider === 'wecom') {
    const mdLines = [`**${title}**`, body];
    if (clickUrl) mdLines.push(`[在手机端打开](${clickUrl})`);
    const payload = {
      msgtype: 'markdown',
      markdown: { content: mdLines.filter(Boolean).join('\n') },
    };
    return { url: rawUrl, method: 'POST', headers, body: JSON.stringify(payload) };
  }

  if (provider === 'dingtalk') {
    const mdLines = [`### ${title}`, '', body];
    if (clickUrl) mdLines.push('', `[在手机端打开](${clickUrl})`);
    const payload = {
      msgtype: 'markdown',
      markdown: {
        title,
        text: mdLines.join('\n'),
      },
    };
    return { url: rawUrl, method: 'POST', headers, body: JSON.stringify(payload) };
  }

  if (provider === 'ntfy') {
    const parsed = new URL(rawUrl);
    const topic = parsed.pathname.replace(/^\/+|\/+$/g, '').split('/').pop() || '';
    if (!topic) {
      throw new Error('ntfy URL 需要包含主题路径，例如 https://ntfy.sh/my-topic');
    }
    const payload = {
      topic,
      title,
      message: body || title,
      priority: isUrgent ? 4 : 3,
      tags: [eventType === 'approval_required' ? 'question' : eventType === 'task_error' ? 'warning' : 'white_check_mark'],
      ...(clickUrl ? { click: clickUrl } : {}),
    };
    return { url: parsed.origin, method: 'POST', headers, body: JSON.stringify(payload) };
  }

  if (provider === 'telegram') {
    const parsed = new URL(rawUrl);
    const chatId = String(webhookCfg?.telegramChatId || parsed.searchParams.get('chat_id') || '').trim();
    if (!chatId) {
      throw new Error('Telegram 推送需要填写 Chat ID');
    }
    const lines = [title, body, clickUrl].filter(Boolean);
    const payload = {
      chat_id: chatId,
      text: lines.join('\n'),
      disable_web_page_preview: true,
    };
    return { url: rawUrl, method: 'POST', headers, body: JSON.stringify(payload) };
  }

  // custom
  const templateVars = {
    event: eventType,
    title,
    body,
    url: clickUrl,
    conversationId,
    conversationTitle,
    timestamp: new Date().toISOString(),
  };
  return {
    url: rawUrl,
    method: 'POST',
    headers,
    body: renderCustomTemplate(webhookCfg?.customTemplate, templateVars),
  };
}

export async function sendWebhook(
  webhookCfg,
  event,
  { clickUrl = '', fetchImpl = fetch, timeoutMs = WEBHOOK_TIMEOUT_MS } = {}
) {
  const provider = String(webhookCfg?.provider || 'bark');
  const at = Date.now();
  let reqSpec;
  try {
    reqSpec = buildWebhookRequest(webhookCfg, event, { clickUrl });
  } catch (err) {
    return { ok: false, status: 0, error: String(err?.message || err), provider, at, event: event?.type || '' };
  }

  try {
    const res = await fetchImpl(reqSpec.url, {
      method: reqSpec.method,
      headers: reqSpec.headers,
      body: reqSpec.body,
      signal: typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(timeoutMs) : undefined,
    });
    const text = await res.text().catch(() => '');
    if (!res.ok) {
      const detail = trimSnippet(text, 120);
      return {
        ok: false,
        status: res.status,
        error: detail ? `HTTP ${res.status}: ${detail}` : `HTTP ${res.status}`,
        provider,
        at,
        event: event?.type || '',
      };
    }
    // Check common domestic webhook JSON error codes (e.g. Feishu/WeCom/DingTalk return HTTP 200 with errcode != 0)
    if (text && text.trim().startsWith('{')) {
      try {
        const json = JSON.parse(text);
        if (typeof json.errcode === 'number' && json.errcode !== 0) {
          return {
            ok: false,
            status: res.status,
            error: json.errmsg || `errcode ${json.errcode}`,
            provider,
            at,
            event: event?.type || '',
          };
        }
        if (typeof json.code === 'number' && json.code !== 0 && json.code !== 200) {
          return {
            ok: false,
            status: res.status,
            error: json.msg || json.message || `code ${json.code}`,
            provider,
            at,
            event: event?.type || '',
          };
        }
      } catch {
        // Non-JSON 200 response is fine
      }
    }
    return { ok: true, status: res.status, error: '', provider, at, event: event?.type || '' };
  } catch (err) {
    const msg = err?.name === 'TimeoutError' || err?.name === 'AbortError' ? '请求 Webhook 超时' : String(err?.message || err);
    return { ok: false, status: 0, error: msg, provider, at, event: event?.type || '' };
  }
}

export class NotificationManager {
  constructor({
    settingsStore,
    lsApi,
    router,
    getBaseUrl,
    fetchImpl = fetch,
    desktopActivityFn = getDesktopActivity,
    logger = console,
    watchEnabled = true,
    activePollMs = ACTIVE_POLL_MS,
    idlePollMs = IDLE_POLL_MS,
  }) {
    this.settingsStore = settingsStore;
    this.lsApi = lsApi;
    this.router = router;
    this.getBaseUrl = getBaseUrl;
    this.fetchImpl = fetchImpl;
    this.desktopActivityFn = desktopActivityFn;
    this.logger = logger;
    this.watchEnabled = watchEnabled;
    this.activePollMs = activePollMs;
    this.idlePollMs = idlePollMs;

    /** @type {Map<string, { clientId: string, deviceId: string, res: any, visible: boolean, activeId: string, viewingActive: boolean, updatedAt: number }>} */
    this.sseClients = new Map();
    /** @type {Map<string, { clientId: string, deviceId: string, visible: boolean, activeId: string, viewingActive: boolean, updatedAt: number }>} */
    this.presenceMap = new Map();
    this.mobileConversations = new Set();
    this.canceledAt = new Map();
    this.readByConversation = new Map(); // id -> { at: number, stepCount: number }
    this.seenEventKeys = new Set();
    this.pendingTimers = new Map(); // key -> { timer, conversationId, eventType, event }
    this.lastWebhookResult = null;
    this.lastEventTrace = null;

    // Background watcher state
    this._initialized = false;
    this._destroyed = false;
    this._pollTimer = null;
    this._polling = false;
    this._wakeRequested = false;
    this._convStates = new Map(); // id -> { active: boolean, waitingKeys: Set<string>, stepCount: number, lastModifiedTime: string }
    this._lastConversationsJson = '';
    this._lastConversationsAt = 0;
    this._lastHealthLsCount = null;
    this._sseHeartbeatTimer = setInterval(() => this._sendSseHeartbeats(), 20_000);
    this._sseHeartbeatTimer.unref?.();
  }

  start() {
    if (!this.watchEnabled || this._destroyed || this._pollTimer) return;
    this._schedulePoll(200);
  }

  destroy() {
    this._destroyed = true;
    clearTimeout(this._pollTimer);
    this._pollTimer = null;
    clearInterval(this._sseHeartbeatTimer);
    for (const pending of this.pendingTimers.values()) clearTimeout(pending.timer);
    this.pendingTimers.clear();
    for (const entry of [...this.sseClients.values()]) {
      try {
        entry.res.end();
      } catch {
        // ignore
      }
    }
    this.sseClients.clear();
    this.presenceMap.clear();
  }

  touchMobileConversation(cascadeId) {
    if (!cascadeId) return;
    const id = String(cascadeId);
    this.mobileConversations.add(id);
    if (this.mobileConversations.size > 200) {
      const first = this.mobileConversations.values().next().value;
      if (first) this.mobileConversations.delete(first);
    }
    this.markConversationRead(id);
    this.wake();
  }

  markConversationRead(cascadeId, { stepCount = 0 } = {}) {
    const id = String(cascadeId || '').trim();
    if (!id) return { ok: false };
    const now = Date.now();
    const prev = this.readByConversation.get(id) || { at: 0, stepCount: 0 };
    const nextStep = Math.max(prev.stepCount, Number(stepCount || 0) || 0);
    this.readByConversation.set(id, { at: Math.max(prev.at, now), stepCount: nextStep });
    if (this.readByConversation.size > 300) {
      const oldestKey = this.readByConversation.keys().next().value;
      if (oldestKey) this.readByConversation.delete(oldestKey);
    }

    // Cancel any pending completion/error webhook timers for this conversation immediately
    for (const [key, pending] of [...this.pendingTimers.entries()]) {
      if (
        pending.conversationId === id &&
        (pending.eventType === 'task_completed' || pending.eventType === 'task_error')
      ) {
        clearTimeout(pending.timer);
        this.pendingTimers.delete(key);
        this._recordTrace(pending.event, { level: 3, delivered: 'canceled_read' });
      }
    }
    return { ok: true };
  }

  _wasReadSince(cascadeId, detectedAt, completedStepCount = 0) {
    const rec = this.readByConversation.get(cascadeId);
    if (!rec) return false;
    if (rec.at > detectedAt) return true;
    if (completedStepCount > 0 && rec.stepCount >= completedStepCount) return true;
    return false;
  }

  markUserCanceled(cascadeId) {
    if (!cascadeId) return;
    this.canceledAt.set(String(cascadeId), Date.now());
  }

  onSettingsUpdated() {
    if (!this.watchEnabled || this._destroyed) return;
    const settings = this.settingsStore.get().notifications;
    const needWatch =
      settings?.enabled &&
      (this.sseClients.size > 0 || Boolean(settings.webhook?.enabled && settings.webhook?.url));
    if (needWatch) {
      if (!this._initialized) {
        void this.pollOnce().catch(() => {});
      }
      this.wake();
    }
  }

  wake() {
    if (!this.watchEnabled || this._destroyed) return;
    if (this._pollTimer) {
      clearTimeout(this._pollTimer);
      this._pollTimer = null;
      this._schedulePoll(300);
    } else if (this._polling) {
      this._wakeRequested = true;
    }
  }

  revokeDevice(deviceId) {
    const id = String(deviceId || '');
    for (const [clientId, entry] of [...this.sseClients.entries()]) {
      if (entry.deviceId === id) {
        try {
          entry.res.write(`event: revoked\ndata: ${JSON.stringify({ reason: 'Revoked' })}\n\n`);
          entry.res.end();
        } catch {
          // ignore
        }
        this.sseClients.delete(clientId);
      }
    }
    for (const [clientId, p] of [...this.presenceMap.entries()]) {
      if (p.deviceId === id) this.presenceMap.delete(clientId);
    }
  }

  attachSseClient(req, res, { deviceId, clientId }) {
    const cid = String(clientId || `sse-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`).slice(0, 80);
    const existing = this.sseClients.get(cid);
    if (existing) {
      try {
        existing.res.end();
      } catch {
        // ignore
      }
      this.sseClients.delete(cid);
    }

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-store, must-revalidate',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders?.();

    const prev = this.presenceMap.get(cid);
    const now = Date.now();
    const entry = {
      clientId: cid,
      deviceId: String(deviceId || ''),
      res,
      visible: prev ? prev.visible : true,
      activeId: prev ? prev.activeId : '',
      viewingActive: prev ? prev.viewingActive : false,
      updatedAt: now,
      lastPresenceAt: prev ? prev.lastPresenceAt : now,
      synced: false,
    };
    this.sseClients.set(cid, entry);
    this.presenceMap.set(cid, {
      clientId: cid,
      deviceId: entry.deviceId,
      visible: entry.visible,
      activeId: entry.activeId,
      viewingActive: entry.viewingActive,
      updatedAt: now,
      lastPresenceAt: entry.lastPresenceAt,
    });

    const settings = this.settingsStore.get().notifications;
    res.write(
      `event: hello\ndata: ${JSON.stringify({
        clientId: cid,
        inAppEnabled: Boolean(settings.enabled && settings.inAppEnabled),
        soundEnabled: Boolean(settings.soundEnabled),
      })}\n\n`
    );
    if (this._lastConversationsJson && now - this._lastConversationsAt <= 10_000) {
      try {
        res.write(`event: conversations\ndata: ${this._lastConversationsJson}\n\n`);
        entry.synced = true;
      } catch {
        // ignore
      }
    } else {
      this.wake();
    }

    const cleanup = () => {
      if (this.sseClients.get(cid) === entry) {
        this.sseClients.delete(cid);
      }
      const p = this.presenceMap.get(cid);
      if (p) {
        p.visible = false;
        p.viewingActive = false;
        p.updatedAt = Date.now();
      }
    };
    req.on('close', cleanup);
    res.on('close', cleanup);
    res.on('error', cleanup);
  }

  updatePresence({ clientId, deviceId, visible, activeId, viewingActive, stepCount = 0 }) {
    const cid = String(clientId || '').trim().slice(0, 80);
    if (!cid) return { ok: false };
    const now = Date.now();
    const record = {
      clientId: cid,
      deviceId: String(deviceId || ''),
      visible: Boolean(visible),
      activeId: typeof activeId === 'string' ? activeId : '',
      viewingActive: Boolean(visible && viewingActive && activeId),
      updatedAt: now,
      lastPresenceAt: now,
    };
    this.presenceMap.set(cid, record);
    const sse = this.sseClients.get(cid);
    if (sse) {
      sse.visible = record.visible;
      sse.activeId = record.activeId;
      sse.viewingActive = record.viewingActive;
      sse.updatedAt = now;
      sse.lastPresenceAt = now;
    }
    if (record.viewingActive && record.activeId) {
      this.markConversationRead(record.activeId, { stepCount });
    }
    return { ok: true };
  }

  _broadcastSse(eventName, payloadJson) {
    const frame = `event: ${eventName}\ndata: ${payloadJson}\n\n`;
    for (const [cid, entry] of [...this.sseClients.entries()]) {
      try {
        entry.res.write(frame);
      } catch {
        this.sseClients.delete(cid);
      }
    }
  }

  _sendSseHeartbeats() {
    const now = Date.now();
    for (const [cid, entry] of [...this.sseClients.entries()]) {
      try {
        entry.res.write(': hb\n\n');
        entry.updatedAt = now;
        // Intentionally do NOT refresh `lastPresenceAt` here: TCP writes into
        // the kernel buffer succeed even after a mobile device locks its screen.
      } catch {
        this.sseClients.delete(cid);
      }
    }
    for (const [cid, p] of [...this.presenceMap.entries()]) {
      if (!this.sseClients.has(cid) && now - p.updatedAt > PRESENCE_STALE_MS) {
        this.presenceMap.delete(cid);
      }
    }
  }

  _isEntryVisible(entry, now = Date.now()) {
    if (!entry || !entry.visible) return false;
    const lastAt = entry.lastPresenceAt || entry.updatedAt || 0;
    return now - lastAt <= VISIBLE_STALE_MS;
  }

  _activePresenceEntries() {
    const now = Date.now();
    const out = [];
    for (const [cid, p] of this.presenceMap.entries()) {
      const hasSse = this.sseClients.has(cid);
      if (hasSse || now - p.updatedAt <= PRESENCE_STALE_MS) {
        out.push(p);
      }
    }
    return out;
  }

  getPresenceSummary() {
    const now = Date.now();
    const entries = this._activePresenceEntries();
    return {
      connectedClients: this.sseClients.size,
      visibleClients: entries.filter((e) => this._isEntryVisible(e, now)).length,
      lastWebhookResult: this.lastWebhookResult,
      lastEventTrace: this.lastEventTrace,
    };
  }

  _recordTrace(event, outcome) {
    this.lastEventTrace = {
      at: Date.now(),
      type: String(event?.type || ''),
      conversationTitle: String(event?.conversationTitle || ''),
      level: outcome.level ?? 0,
      delivered: String(outcome.delivered || ''),
      detail: String(outcome.detail || outcome.result?.error || ''),
      provider: String(outcome.result?.provider || ''),
    };
    return outcome;
  }

  _isAnyoneViewing(conversationId) {
    if (!conversationId) return false;
    const now = Date.now();
    return this._activePresenceEntries().some(
      (p) => this._isEntryVisible(p, now) && p.viewingActive && p.activeId === conversationId
    );
  }

  _getVisibleSseTargets(conversationId) {
    const now = Date.now();
    const targets = [];
    for (const entry of this.sseClients.values()) {
      if (!this._isEntryVisible(entry, now)) continue;
      if (entry.viewingActive && entry.activeId === conversationId) continue;
      targets.push(entry);
    }
    return targets;
  }

  _hasAnyVisibleClient() {
    const now = Date.now();
    return this._activePresenceEntries().some((p) => this._isEntryVisible(p, now));
  }

  _recordSeenKey(key) {
    if (!key) return true;
    if (this.seenEventKeys.has(key)) return false;
    this.seenEventKeys.add(key);
    if (this.seenEventKeys.size > MAX_SEEN_KEYS) {
      const oldest = this.seenEventKeys.values().next().value;
      if (oldest) this.seenEventKeys.delete(oldest);
    }
    return true;
  }

  _buildClickUrl(conversationId) {
    const base = typeof this.getBaseUrl === 'function' ? String(this.getBaseUrl() || '').replace(/\/+$/, '') : '';
    if (!base) return '';
    return conversationId ? `${base}/?c=${encodeURIComponent(conversationId)}` : base;
  }

  async dispatchEvent(event, { isStillRelevant = null } = {}) {
    const settings = this.settingsStore.get().notifications;
    if (!settings?.enabled) return { level: 0, delivered: 'disabled' };

    const category =
      event.type === 'approval_required'
        ? 'approval'
        : event.type === 'task_error'
          ? 'error'
          : 'completed';
    if (!settings.events?.[category]) {
      return { level: 0, delivered: 'event_filtered' };
    }

    if (settings.scope === 'mobile_only' && event.conversationId && !this.mobileConversations.has(event.conversationId)) {
      return this._recordTrace(event, { level: 0, delivered: 'scope_filtered' });
    }

    if (event.dedupeKey && !this._recordSeenKey(event.dedupeKey)) {
      return { level: 0, delivered: 'duplicate' };
    }

    // Level 1: User is actively viewing this exact conversation -> silent
    if (this._isAnyoneViewing(event.conversationId)) {
      return this._recordTrace(event, { level: 1, delivered: 'skipped_viewing' });
    }

    // Level 2: User has mobile page open in foreground (on sidebar list or another conversation)
    if (this._hasAnyVisibleClient()) {
      if (!settings.inAppEnabled) {
        return this._recordTrace(event, { level: 2, delivered: 'in_app_disabled' });
      }
      const targets = this._getVisibleSseTargets(event.conversationId);
      const payload = JSON.stringify({
        type: event.type,
        title: event.title,
        body: event.body,
        conversationId: event.conversationId,
        conversationTitle: event.conversationTitle,
        soundEnabled: Boolean(settings.soundEnabled),
        timestamp: Date.now(),
      });
      let sent = 0;
      for (const client of targets) {
        try {
          client.res.write(`event: notify\ndata: ${payload}\n\n`);
          sent += 1;
        } catch {
          this.sseClients.delete(client.clientId);
        }
      }
      return this._recordTrace(event, { level: 2, delivered: 'in_app', count: sent });
    }

    // Level 3: Mobile clients are hidden/locked/offline -> External Webhook
    if (!settings.webhook?.enabled || !settings.webhook?.url) {
      return this._recordTrace(event, { level: 3, delivered: 'webhook_unconfigured' });
    }

    const executeWebhook = async () => {
      if (this._destroyed) return { level: 3, delivered: 'destroyed' };
      const latestSettings = this.settingsStore.get().notifications;
      if (!latestSettings?.enabled || !latestSettings.webhook?.enabled || !latestSettings.webhook?.url) {
        return this._recordTrace(event, { level: 3, delivered: 'webhook_disabled' });
      }
      // Re-check Level 1/2 in case user picked up their phone during the grace window
      if (this._isAnyoneViewing(event.conversationId)) {
        return this._recordTrace(event, { level: 1, delivered: 'skipped_viewing_after_grace' });
      }
      if (this._hasAnyVisibleClient()) {
        return this._recordTrace(event, { level: 2, delivered: 'skipped_foreground_after_grace' });
      }
      if (typeof isStillRelevant === 'function') {
        try {
          const check = await isStillRelevant();
          const stillValid = typeof check === 'object' && check !== null ? Boolean(check.relevant) : Boolean(check);
          if (!stillValid) {
            const reason =
              typeof check === 'object' && check !== null && typeof check.reason === 'string'
                ? check.reason
                : 'canceled_stale';
            return this._recordTrace(event, { level: 3, delivered: reason });
          }
        } catch {
          // If re-check fails, proceed with delivery
        }
      }
      // Desktop quiet-mode check (only on Level 3 after grace delay, never affects Level 1/2 mobile foreground)
      const desktopMode = latestSettings.desktopMuteMode || 'active';
      if (desktopMode !== 'off' && typeof this.desktopActivityFn === 'function') {
        try {
          const activity = await this.desktopActivityFn();
          const decision = shouldMuteForDesktop(activity, {
            desktopMuteMode: desktopMode,
            desktopIdleSeconds: latestSettings.desktopIdleSeconds ?? 60,
          });
          if (decision.muted) {
            const detail =
              typeof decision.idleSeconds === 'number' ? `${decision.idleSeconds}s` : '';
            return this._recordTrace(event, { level: 3, delivered: decision.reason, detail });
          }
        } catch {
          // Fail open if OS check errors
        }
      }
      const clickUrl = this._buildClickUrl(event.conversationId);
      const result = await sendWebhook(latestSettings.webhook, event, {
        clickUrl,
        fetchImpl: this.fetchImpl,
      });
      this.lastWebhookResult = result;
      if (!result.ok) {
        this.logger.warn?.(`[notify] webhook(${result.provider}) failed: ${result.error}`);
      }
      return this._recordTrace(event, { level: 3, delivered: result.ok ? 'webhook' : 'webhook_error', result });
    };

    const rawDelaySec =
      event.type === 'approval_required'
        ? settings.graceSeconds
        : settings.completedGraceSeconds !== undefined
          ? settings.completedGraceSeconds
          : settings.graceSeconds;
    const graceMs = Math.max(0, Number(rawDelaySec || 0) * 1000);
    if (graceMs <= 0) {
      return executeWebhook();
    }

    const timerKey = event.dedupeKey || `${event.type}:${event.conversationId}:${Date.now()}`;
    const prevPending = this.pendingTimers.get(timerKey);
    if (prevPending) clearTimeout(prevPending.timer);
    const timer = setTimeout(() => {
      this.pendingTimers.delete(timerKey);
      void executeWebhook();
    }, graceMs);
    timer.unref?.();
    this.pendingTimers.set(timerKey, {
      timer,
      conversationId: String(event.conversationId || ''),
      eventType: String(event.type || ''),
      event,
    });
    return this._recordTrace(event, { level: 3, delivered: 'webhook_scheduled', graceMs });
  }

  async sendTestWebhook(overrideWebhook = null) {
    const saved = this.settingsStore.get().notifications.webhook;
    const cfg = overrideWebhook && typeof overrideWebhook === 'object' ? { ...saved, ...overrideWebhook } : saved;
    const event = {
      type: 'test',
      title: 'Antigravity LAN Remote 测试通知',
      body: '通知通道连接正常！任务完成或需要审批时将及时推送到你的手机。',
      conversationId: '',
      conversationTitle: '',
    };
    const result = await sendWebhook(cfg, event, {
      clickUrl: this._buildClickUrl(''),
      fetchImpl: this.fetchImpl,
    });
    this.lastWebhookResult = result;
    return result;
  }

  // ---- Background Event Watcher ----

  _schedulePoll(delay) {
    if (this._destroyed || !this.watchEnabled) return;
    clearTimeout(this._pollTimer);
    this._pollTimer = setTimeout(async () => {
      this._pollTimer = null;
      if (this._destroyed) return;
      const hasActive = await this.pollOnce().catch(() => false);
      if (!this._destroyed) {
        if (this._wakeRequested) {
          this._wakeRequested = false;
          this._schedulePoll(300);
        } else {
          this._schedulePoll(hasActive ? this.activePollMs : this.idlePollMs);
        }
      }
    }, delay);
    this._pollTimer.unref?.();
  }

  async _fetchTailSteps(cascadeId, totalSteps) {
    let offset = totalSteps > 0 ? Math.max(0, totalSteps - TAIL_PROBE_WINDOW) : 0;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const data = await this.router.rpcForConversation(
          'GetCascadeTrajectorySteps',
          cascadeId,
          { cascadeId, stepOffset: offset },
          undefined,
          true
        );
        return { offset, steps: Array.isArray(data?.steps) ? data.steps : [] };
      } catch (err) {
        const badOffset = oversizedStepOffset(err);
        if (badOffset >= 0 && badOffset + 1 > offset && (totalSteps === 0 || badOffset + 1 < totalSteps)) {
          offset = badOffset + 1;
          continue;
        }
        if (isRecoverableStepError(err) && totalSteps > offset + 1) {
          offset += 1;
          continue;
        }
        return { offset, steps: [] };
      }
    }
    return { offset, steps: [] };
  }

  async _checkStepStillWaiting(cascadeId, totalSteps, targetAbsIdx) {
    const { offset, steps } = await this._fetchTailSteps(cascadeId, Math.max(totalSteps, targetAbsIdx + 1));
    const localIdx = targetAbsIdx - offset;
    if (localIdx < 0 || localIdx >= steps.length) {
      return steps.some((s) => s?.status === WAITING_STEP_STATUS);
    }
    return steps[localIdx]?.status === WAITING_STEP_STATUS;
  }

  async _checkCompletionStillUnread(cascadeId, detectedAt, completedStepCount) {
    if (this._isAnyoneViewing(cascadeId)) {
      return { relevant: false, reason: 'skipped_viewing_after_grace' };
    }
    if (this._wasReadSince(cascadeId, detectedAt, completedStepCount)) {
      return { relevant: false, reason: 'canceled_read' };
    }
    try {
      const traj = await this.router.rpcForConversation(
        'GetCascadeTrajectory',
        cascadeId,
        { cascadeId },
        undefined,
        true
      );
      if (traj && typeof traj === 'object') {
        if (traj.status === RUNNING_STATUS || isWaitingStatus(traj.status)) {
          return { relevant: false, reason: 'canceled_read' };
        }
        if (completedStepCount > 0 && Number(traj.numTotalSteps || 0) > completedStepCount) {
          return { relevant: false, reason: 'canceled_read' };
        }
      }
    } catch {
      // If trajectory re-check fails, fall back to read tracking
    }
    return { relevant: true };
  }

  async pollOnce() {
    if (this._polling || this._destroyed) return false;
    this._polling = true;
    try {
      const settings = this.settingsStore.get().notifications;
      const hasSseClients = this.sseClients.size > 0;
      const needNotifyWatch = Boolean(
        settings?.enabled &&
          (hasSseClients || Boolean(settings.webhook?.enabled && settings.webhook?.url))
      );

      if (!hasSseClients && !needNotifyWatch) {
        // Keep baseline fresh only when someone actually cares
        return false;
      }

      let data;
      try {
        data = await this.lsApi.listConversations();
      } catch {
        if (hasSseClients && this._lastHealthLsCount !== -1) {
          this._lastHealthLsCount = -1;
          this._broadcastSse('health', JSON.stringify({ lsCount: -1 }));
        }
        return false;
      }

      const summaries = data?.trajectorySummaries || {};
      const lsCount = typeof data?.lsCount === 'number' ? data.lsCount : null;
      const snapshot = {
        trajectorySummaries: summaries,
        ...(lsCount !== null ? { lsCount } : {}),
      };
      const snapshotJson = JSON.stringify(snapshot);
      const snapshotChanged = snapshotJson !== this._lastConversationsJson;
      this._lastConversationsJson = snapshotJson;
      this._lastConversationsAt = Date.now();
      if (lsCount !== null) this._lastHealthLsCount = lsCount;
      if (hasSseClients) {
        const frame = `event: conversations\ndata: ${snapshotJson}\n\n`;
        for (const [cid, entry] of [...this.sseClients.entries()]) {
          if (!snapshotChanged && entry.synced) continue;
          try {
            entry.res.write(frame);
            entry.synced = true;
          } catch {
            this.sseClients.delete(cid);
          }
        }
      }

      const entries = Object.entries(summaries);

      let anyActive = false;
      const activeEntries = [];
      for (const [id, summary] of entries) {
        if (!summary || summary._diskOnly) continue;
        const active = summary.status === RUNNING_STATUS || isWaitingStatus(summary.status) || summary.waitingForUser === true;
        if (active) {
          anyActive = true;
          activeEntries.push([id, summary]);
        }
      }

      if (!needNotifyWatch) {
        return anyActive;
      }

      // First scan establishes baseline without spamming pre-existing states
      if (!this._initialized) {
        for (const [id, summary] of entries) {
          if (!summary || summary._diskOnly) continue;
          const active = summary.status === RUNNING_STATUS || isWaitingStatus(summary.status) || summary.waitingForUser === true;
          const waitingKeys = new Set();
          if (active && summary.waitingForUser) {
            const { offset, steps } = await this._fetchTailSteps(id, summary.stepCount || 0);
            steps.forEach((s, idx) => {
              if (s?.status === WAITING_STEP_STATUS) {
                waitingKeys.add(`${id}:${offset + idx}:${s.type || ''}`);
              }
            });
          }
          this._convStates.set(id, {
            active,
            waitingKeys,
            stepCount: Number(summary.stepCount || 0),
            lastModifiedTime: String(summary.lastModifiedTime || ''),
          });
        }
        this._initialized = true;
        return anyActive;
      }

      // 1. Inspect active/waiting conversations for newly raised approvals
      const probeList = activeEntries.slice(0, MAX_WATCH_PROBES);
      await Promise.allSettled(
        probeList.map(async ([id, summary]) => {
          const prev = this._convStates.get(id) || {
            active: false,
            waitingKeys: new Set(),
            stepCount: 0,
            lastModifiedTime: '',
          };
          const { offset, steps } = await this._fetchTailSteps(id, summary.stepCount || 0);
          const currentWaitingKeys = new Set();

          for (let i = 0; i < steps.length; i++) {
            const step = steps[i];
            if (step?.status !== WAITING_STEP_STATUS) continue;
            const absIdx = offset + i;
            const wKey = `${id}:${absIdx}:${step.type || ''}`;
            currentWaitingKeys.add(wKey);
            if (!prev.waitingKeys.has(wKey)) {
              const convTitle = summary.summary || '新会话';
              const body = extractApprovalSummary(step);
              await this.dispatchEvent(
                {
                  type: 'approval_required',
                  dedupeKey: `approval:${wKey}`,
                  title: `等待审批 · ${convTitle}`,
                  body,
                  conversationId: id,
                  conversationTitle: convTitle,
                },
                {
                  isStillRelevant: () => this._checkStepStillWaiting(id, summary.stepCount || absIdx + 1, absIdx),
                }
              );
            }
          }

          this._convStates.set(id, {
            active: true,
            waitingKeys: currentWaitingKeys,
            stepCount: Number(summary.stepCount || 0),
            lastModifiedTime: String(summary.lastModifiedTime || ''),
          });
        })
      );

      // 2. Inspect conversations that transitioned from active -> terminal (IDLE / ERROR)
      const now = Date.now();
      for (const [id, summary] of entries) {
        if (!summary || summary._diskOnly) continue;
        const active = summary.status === RUNNING_STATUS || isWaitingStatus(summary.status) || summary.waitingForUser === true;
        if (active) continue;

        const prev = this._convStates.get(id);
        const stepCount = Number(summary.stepCount || 0);
        const lastModifiedTime = String(summary.lastModifiedTime || '');

        if (prev?.active && isTerminalStatus(summary.status)) {
          const canceledTs = this.canceledAt.get(id) || 0;
          const wasUserCanceled = canceledTs > 0 && now - canceledTs < CANCEL_SUPPRESS_MS;
          if (wasUserCanceled) {
            this.canceledAt.delete(id);
          } else {
            const { steps } = await this._fetchTailSteps(id, stepCount);
            const stillWaiting = steps.some((s) => s?.status === WAITING_STEP_STATUS);
            if (!stillWaiting) {
              const outcome = extractOutcomeFromSteps(steps, summary.status);
              const convTitle = summary.summary || '新会话';
              const isErr = outcome.kind === 'task_error';
              const detectedAt = Date.now();
              await this.dispatchEvent(
                {
                  type: outcome.kind,
                  dedupeKey: `${outcome.kind}:${id}:${stepCount}:${lastModifiedTime}`,
                  title: isErr ? `任务出错 · ${convTitle}` : `任务完成 · ${convTitle}`,
                  body: outcome.body,
                  conversationId: id,
                  conversationTitle: convTitle,
                },
                {
                  isStillRelevant: () => this._checkCompletionStillUnread(id, detectedAt, stepCount),
                }
              );
            }
          }
        }

        this._convStates.set(id, {
          active: false,
          waitingKeys: new Set(),
          stepCount,
          lastModifiedTime,
        });
      }

      return anyActive;
    } finally {
      this._polling = false;
    }
  }
}
