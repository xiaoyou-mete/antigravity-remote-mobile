/**
 * Official Antigravity Desktop App bridge combining:
 *  1. Official Connect HTTP+JSON `product.v1.ConversationService`
 *     (CreateConversation, ListConversations, GetConversation, UpdateConversation, DeleteConversation)
 *  2. Official sidecar `agentapi` CLI (get-conversation-metadata, send-message, new-conversation)
 *  3. Official Aux Pane frontend bridge (`window.sidecar.agent.sendMessage` & `window.sidecar.ui.toggleConversation`)
 *  4. Read-only `<appData>/brain/` transcript & artifact fallback via TranscriptStore.
 */
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';

const BRIDGE_TTL_MS = 12_000;
const COMMAND_TIMEOUT_MS = 15_000;

export class AntigravityBridge extends EventEmitter {
  constructor(transcriptStore, { lsAddress, csrfToken, defaultProjectId } = {}) {
    super();
    this.transcriptStore = transcriptStore;
    this.lsAddress = lsAddress ?? process.env.ANTIGRAVITY_LS_ADDRESS ?? '';
    this.csrfToken = csrfToken ?? process.env.ANTIGRAVITY_CSRF_TOKEN ?? '';
    this.defaultProjectId = defaultProjectId ?? process.env.ANTIGRAVITY_PROJECT_ID ?? '';
    this.lsStatus = {
      available: false,
      lastCheckedAt: 0,
      lastError: '',
    };
    this.titleCache = new Map();

    // Desktop Aux Pane live bridge state
    this.pane = {
      online: false,
      lastHeartbeatAt: 0,
      conversationId: '',
      workspaceUris: [],
      canSendMessage: false,
      canToggleConversation: false,
    };
    this.pendingCommands = []; // [{ id, type, payload, createdAt }]
    this.commandWaiters = new Map(); // id -> { resolve, timer }
  }

  hasConversationServiceConfig() {
    return Boolean(this.lsAddress && this.csrfToken);
  }

  async callConversationService(method, body = {}) {
    if (!this.hasConversationServiceConfig()) {
      this.lsStatus = {
        available: false,
        lastCheckedAt: Date.now(),
        lastError: 'ANTIGRAVITY_LS_ADDRESS or ANTIGRAVITY_CSRF_TOKEN not provided to process',
      };
      return { ok: false, error: this.lsStatus.lastError };
    }

    const url = `http://${this.lsAddress}/product.v1.ConversationService/${method}`;
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8000);
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Connect-Protocol-Version': '1',
          'x-antigravity-csrf-token': this.csrfToken,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      clearTimeout(timer);

      const text = await res.text();
      let json = {};
      try {
        json = text ? JSON.parse(text) : {};
      } catch {
        json = { raw: text };
      }

      if (!res.ok) {
        const msg = json.message || json.error || `HTTP ${res.status}`;
        this.lsStatus = { available: false, lastCheckedAt: Date.now(), lastError: msg };
        return { ok: false, status: res.status, error: msg };
      }

      this.lsStatus = { available: true, lastCheckedAt: Date.now(), lastError: '' };
      return { ok: true, data: json };
    } catch (err) {
      const msg = err?.name === 'AbortError' ? 'ConversationService timeout' : String(err?.message || err);
      this.lsStatus = { available: false, lastCheckedAt: Date.now(), lastError: msg };
      return { ok: false, error: msg };
    }
  }

  _normalizeApiConversation(c) {
    const md = c.metadata || {};
    const ann = c.annotations || {};
    const st = c.state || {};
    return {
      id: c.id,
      title: ann.title || '',
      summary: st.summary || '',
      runState: st.runState || 'RUN_STATE_IDLE',
      updateTime: st.updateTime || md.createTime || '',
      createTime: md.createTime || '',
      projectId: md.projectId || '',
      environmentId: md.environmentId || '',
      parentConversationId: md.parentConversationId || '',
      pinned: Boolean(ann.pinned),
      starred: Boolean(ann.starred),
      archived: Boolean(ann.archived),
      tags: Array.isArray(ann.tags) && ann.tags.length ? ann.tags : Array.isArray(md.tags) ? md.tags : [],
      source: 'conversation_service',
    };
  }

  async listConversations({ pageSize = 50, includeArchived = false } = {}) {
    const res = await this.callConversationService('ListConversations', {
      pageSize: Math.min(100, Math.max(1, Number(pageSize) || 50)),
      includeArchived: Boolean(includeArchived),
    });

    if (res.ok && Array.isArray(res.data?.conversations)) {
      const items = res.data.conversations.map((c) => this._normalizeApiConversation(c));
      return {
        ok: true,
        source: 'conversation_service',
        conversations: items,
        projects: this._extractProjects(items),
      };
    }

    // Fallback: scan local brain/ directory (read-only) + enrich titles via agentapi
    const diskItems = this.transcriptStore.scanBrainConversations(pageSize);
    await Promise.all(
      diskItems.slice(0, 15).map(async (item) => {
        const metaTitle = await this.fetchAgentApiTitle(item.id);
        if (metaTitle) item.title = metaTitle;
      })
    );
    return {
      ok: true,
      source: 'brain_disk',
      conversations: diskItems,
      projects: this._extractProjects(diskItems),
      warning: res.error || '',
    };
  }

  _extractProjects(conversations) {
    const map = new Map();
    if (this.defaultProjectId) {
      map.set(this.defaultProjectId, { id: this.defaultProjectId, label: '当前桌面项目', count: 0 });
    }
    for (const c of conversations) {
      if (!c.projectId) continue;
      const existing = map.get(c.projectId);
      if (existing) {
        existing.count += 1;
      } else {
        const hint = (c.title || c.summary || '').slice(0, 22);
        map.set(c.projectId, {
          id: c.projectId,
          label: hint ? `项目 (${c.projectId.slice(0, 6)} · ${hint})` : `项目 ${c.projectId.slice(0, 8)}`,
          count: 1,
        });
      }
    }
    return [...map.values()].sort((a, b) => b.count - a.count);
  }

  async getConversation(conversationId) {
    const res = await this.callConversationService('GetConversation', { conversationId });
    if (res.ok && res.data?.id) {
      return { ok: true, conversation: this._normalizeApiConversation(res.data) };
    }
    if (res.ok && res.data?.conversation?.id) {
      return { ok: true, conversation: this._normalizeApiConversation(res.data.conversation) };
    }
    const disk = this.transcriptStore.scanBrainConversations(100).find((c) => c.id === conversationId);
    if (disk) return { ok: true, conversation: disk };
    return { ok: false, error: res.error || 'Conversation not found' };
  }

  async createConversation({ prompt, title, model, projectId, tags } = {}) {
    const text = String(prompt || '').trim();
    const body = {};
    if (projectId || this.defaultProjectId) body.projectId = projectId || this.defaultProjectId;
    if (title && String(title).trim()) body.title = String(title).trim();
    if (model && String(model).trim()) body.model = String(model).trim();
    if (Array.isArray(tags) && tags.length) body.tags = tags;
    if (text) body.prompt = [{ text }];

    const res = await this.callConversationService('CreateConversation', body);
    if (res.ok && res.data?.conversation) {
      return {
        ok: true,
        channel: 'conversation_service',
        conversation: this._normalizeApiConversation(res.data.conversation),
      };
    }

    // Fallback to official sidecar agentapi if ConversationService env isn't present
    if (text) {
      const apiRes = await this.runAgentApi(['new-conversation', '--', text]);
      if (apiRes.ok) {
        return {
          ok: true,
          channel: 'agentapi',
          output: apiRes.stdout,
          conversation: null,
        };
      }
    }
    return { ok: false, error: res.error || 'Failed to create conversation' };
  }

  async updateConversation(conversationId, annotations) {
    const clean = {};
    if (typeof annotations.title === 'string') clean.title = annotations.title;
    if (typeof annotations.archived === 'boolean') clean.archived = annotations.archived;
    if (typeof annotations.pinned === 'boolean') clean.pinned = annotations.pinned;
    if (typeof annotations.starred === 'boolean') clean.starred = annotations.starred;
    if (Array.isArray(annotations.tags)) clean.tags = annotations.tags;

    const res = await this.callConversationService('UpdateConversation', {
      conversationId,
      annotations: clean,
    });
    if (res.ok) {
      const raw = res.data?.conversation || res.data;
      return { ok: true, conversation: raw?.id ? this._normalizeApiConversation(raw) : null };
    }
    return { ok: false, error: res.error || 'UpdateConversation failed' };
  }

  async deleteConversation(conversationId) {
    const res = await this.callConversationService('DeleteConversation', { conversationId });
    return res.ok ? { ok: true } : { ok: false, error: res.error || 'DeleteConversation failed' };
  }

  // ---- Official sidecar `agentapi` CLI wrapper ----

  runAgentApi(subArgs, timeoutMs = 8000) {
    const exe = process.env.ANTIGRAVITY_AGENTAPI_EXE;
    const file = exe || 'agentapi';
    const args = [...(exe ? ['agentapi'] : []), ...subArgs];
    return new Promise((resolve) => {
      execFile(file, args, { encoding: 'utf-8', timeout: timeoutMs }, (err, stdout, stderr) => {
        if (err) {
          resolve({ ok: false, error: (stderr || err.message || '').trim() });
        } else {
          resolve({ ok: true, stdout: String(stdout || '').trim() });
        }
      });
    });
  }

  async fetchAgentApiTitle(convId) {
    if (this.titleCache.has(convId)) return this.titleCache.get(convId);
    const res = await this.runAgentApi(['get-conversation-metadata', convId], 3500);
    let title = '';
    if (res.ok && res.stdout) {
      try {
        const md = JSON.parse(res.stdout);
        title = md.title || md.summary || md.name || md.metadata?.title || md.conversation?.title || '';
      } catch {
        // ignore
      }
    }
    this.titleCache.set(convId, title);
    return title;
  }

  // ---- Desktop Aux Pane Official Bridge (`window.sidecar.agent.sendMessage` / `ui.toggleConversation`) ----

  heartbeatPane({ conversationId, workspaceUris, canSendMessage, canToggleConversation } = {}) {
    const now = Date.now();
    const changed =
      !this.isPaneOnline() ||
      this.pane.conversationId !== (conversationId || '') ||
      this.pane.canSendMessage !== Boolean(canSendMessage);

    this.pane = {
      online: true,
      lastHeartbeatAt: now,
      conversationId: String(conversationId || ''),
      workspaceUris: Array.isArray(workspaceUris) ? workspaceUris : [],
      canSendMessage: Boolean(canSendMessage),
      canToggleConversation: Boolean(canToggleConversation),
    };

    if (changed) this.emit('bridge_changed', this.getBridgeStatus());

    // Deliver any queued commands waiting for the desktop pane
    const commands = this.pendingCommands.splice(0, this.pendingCommands.length);
    return { ok: true, commands };
  }

  isPaneOnline() {
    return this.pane.online && Date.now() - this.pane.lastHeartbeatAt < BRIDGE_TTL_MS;
  }

  ackPaneCommand(id, result) {
    const waiter = this.commandWaiters.get(id);
    if (!waiter) return false;
    clearTimeout(waiter.timer);
    this.commandWaiters.delete(id);
    waiter.resolve(result || { ok: true });
    return true;
  }

  _dispatchPaneCommand(type, payload) {
    if (!this.isPaneOnline()) {
      return Promise.resolve({ ok: false, error: '桌面端 LAN Remote 面板未打开，无法使用桌面直发桥接' });
    }
    const id = randomBytes(8).toString('hex');
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.commandWaiters.delete(id);
        this.pendingCommands = this.pendingCommands.filter((c) => c.id !== id);
        resolve({ ok: false, error: '等待桌面面板响应超时，请确认 Antigravity 窗口处于运行状态' });
      }, COMMAND_TIMEOUT_MS);

      this.commandWaiters.set(id, { resolve, timer });
      this.pendingCommands.push({ id, type, payload, createdAt: Date.now() });
    });
  }

  async sendFollowUpMessage({ conversationId, text, allowDesktopSend = true }) {
    const cleanText = String(text || '').trim();
    if (!cleanText) return { ok: false, error: '消息不能为空' };

    // Priority 1: Official Desktop Aux Pane bridge (`window.sidecar.agent.sendMessage`)
    // when the pane is open on the exact target conversation.
    if (allowDesktopSend && this.isPaneOnline() && this.pane.canSendMessage) {
      if (!conversationId || this.pane.conversationId === conversationId) {
        const res = await this._dispatchPaneCommand('send_message', {
          conversationId: this.pane.conversationId,
          text: cleanText,
        });
        if (res.ok) return { ok: true, channel: 'desktop_sidecar_bridge', conversationId: this.pane.conversationId };
        return res;
      }
    }

    // Priority 2: Official sidecar `agentapi send-message` (works for sidecar-project conversations)
    if (conversationId) {
      const apiRes = await this.runAgentApi(['send-message', conversationId, '--', cleanText]);
      if (apiRes.ok) return { ok: true, channel: 'agentapi', conversationId };
    }

    // Clear actionable guidance for the mobile UI
    if (!allowDesktopSend) {
      return {
        ok: false,
        code: 'DESKTOP_SEND_DISABLED',
        error: '电脑端面板当前关闭了「允许手机续发消息」开关',
      };
    }
    if (this.isPaneOnline() && this.pane.conversationId && this.pane.conversationId !== conversationId) {
      return {
        ok: false,
        code: 'PANE_ON_OTHER_CONVERSATION',
        activeDesktopConversationId: this.pane.conversationId,
        error: '电脑端当前打开的是另一个会话。可先点「在电脑端切到此会话」，或直接在同项目新建会话。',
      };
    }
    return {
      ok: false,
      code: 'PANE_OFFLINE',
      error: '在电脑端打开本会话的 LAN Remote 面板后即可直接续聊；或者直接点击「在同项目新建会话」。',
    };
  }

  async openConversationOnDesktop(conversationId) {
    if (!this.isPaneOnline() || !this.pane.canToggleConversation) {
      return { ok: false, error: '桌面端 LAN Remote 面板未在线，无法切换桌面会话' };
    }
    return this._dispatchPaneCommand('toggle_conversation', { conversationId });
  }

  getBridgeStatus() {
    const paneOnline = this.isPaneOnline();
    return {
      conversationService: {
        configured: this.hasConversationServiceConfig(),
        available: this.lsStatus.available,
        lastError: this.lsStatus.lastError,
      },
      agentapiAvailable: Boolean(process.env.ANTIGRAVITY_AGENTAPI_EXE),
      desktopPane: {
        online: paneOnline,
        conversationId: paneOnline ? this.pane.conversationId : '',
        canSendMessage: paneOnline && this.pane.canSendMessage,
        canToggleConversation: paneOnline && this.pane.canToggleConversation,
        workspaceUris: paneOnline ? this.pane.workspaceUris : [],
      },
      appDataDir: this.transcriptStore.appDataDir,
    };
  }
}
