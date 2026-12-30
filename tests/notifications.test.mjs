/**
 * Unit & integration tests for multi-level notification delivery:
 *   - Webhook payload formatting & error detection across Bark/Feishu/WeCom/DingTalk/ntfy/Telegram/Custom
 *   - Level 1 (silent when viewing active chat), Level 2 (SSE in-app banner), Level 3 (offline webhook + grace delay)
 *   - EventWatcher approval/completion/error detection, deduplication, cancel suppression & scope filtering
 *   - Mobile frontend SSE banner, click-to-jump deep link (?c=...), and visibilitychange sendBeacon presence
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import vm from 'node:vm';

import {
  getDesktopActivity,
  parseMacConsoleLockState,
  parseMacDisplayPowerState,
  parseMacHidIdleSeconds,
  shouldMuteForDesktop,
} from '../plugin/sidecars/remote_hub/lib/desktop_activity.mjs';
import { SettingsStore } from '../plugin/sidecars/remote_hub/lib/network.mjs';
import {
  NotificationManager,
  buildWebhookRequest,
  extractApprovalSummary,
  extractOutcomeFromSteps,
  sendWebhook,
} from '../plugin/sidecars/remote_hub/lib/notifications.mjs';
import { test } from './helpers.mjs';

export async function runNotificationTests() {
  await test('Webhook request builders format Bark, Feishu, WeCom, DingTalk, ntfy, Telegram, and Custom payloads safely', async () => {
    const evApproval = {
      type: 'approval_required',
      title: '等待审批 · Demo',
      body: '请求执行命令：npm test',
      conversationId: 'conv-1',
      conversationTitle: 'Demo',
    };
    const clickUrl = 'http://192.168.3.42:8787/?c=conv-1';

    const bark = buildWebhookRequest({ provider: 'bark', url: 'https://api.day.app/MyKey/' }, evApproval, { clickUrl });
    assert.equal(bark.url, 'https://api.day.app/MyKey');
    const barkBody = JSON.parse(bark.body);
    assert.equal(barkBody.level, 'timeSensitive');
    assert.equal(barkBody.url, clickUrl);
    assert.equal(barkBody.group, 'Antigravity');

    const feishu = buildWebhookRequest({ provider: 'feishu', url: 'https://open.feishu.cn/hook/abc' }, evApproval, { clickUrl });
    const feishuBody = JSON.parse(feishu.body);
    assert.equal(feishuBody.msg_type, 'interactive');
    assert.equal(feishuBody.card.header.template, 'orange');
    assert.equal(feishuBody.card.header.title.content, `[Antigravity] ${evApproval.title}`);
    const feishuAction = feishuBody.card.elements.find((el) => el.tag === 'action');
    assert.equal(feishuAction?.actions?.[0]?.url, clickUrl);
    assert.equal(feishuAction?.actions?.[0]?.type, 'primary');

    const feishuDone = buildWebhookRequest(
      { provider: 'feishu', url: 'https://open.feishu.cn/hook/abc' },
      { type: 'task_completed', title: '任务完成 · Demo', body: '已完成', conversationId: 'conv-1', conversationTitle: 'Demo' },
      { clickUrl }
    );
    assert.equal(JSON.parse(feishuDone.body).card.header.template, 'green');

    const feishuErr = buildWebhookRequest(
      { provider: 'feishu', url: 'https://open.feishu.cn/hook/abc' },
      { type: 'task_error', title: '任务出错 · Demo', body: 'Quota', conversationId: 'conv-1', conversationTitle: 'Demo' },
      { clickUrl }
    );
    assert.equal(JSON.parse(feishuErr.body).card.header.template, 'red');

    const wecom = buildWebhookRequest({ provider: 'wecom', url: 'https://qyapi.weixin.qq.com/hook/abc' }, evApproval, { clickUrl });
    const wecomBody = JSON.parse(wecom.body);
    assert.equal(wecomBody.msgtype, 'markdown');
    assert.ok(wecomBody.markdown.content.includes(clickUrl));

    const ding = buildWebhookRequest({ provider: 'dingtalk', url: 'https://oapi.dingtalk.com/hook/abc' }, evApproval, { clickUrl });
    const dingBody = JSON.parse(ding.body);
    assert.equal(dingBody.msgtype, 'markdown');
    assert.ok(dingBody.markdown.text.includes(clickUrl));

    const ntfy = buildWebhookRequest({ provider: 'ntfy', url: 'https://ntfy.sh/my-aglr' }, evApproval, { clickUrl });
    assert.equal(ntfy.url, 'https://ntfy.sh');
    const ntfyBody = JSON.parse(ntfy.body);
    assert.equal(ntfyBody.topic, 'my-aglr');
    assert.equal(ntfyBody.priority, 4);
    assert.equal(ntfyBody.click, clickUrl);

    const tg = buildWebhookRequest(
      { provider: 'telegram', url: 'https://api.telegram.org/bot123/sendMessage', telegramChatId: '998877' },
      evApproval,
      { clickUrl }
    );
    const tgBody = JSON.parse(tg.body);
    assert.equal(tgBody.chat_id, '998877');
    assert.ok(tgBody.text.includes(clickUrl));

    const custom = buildWebhookRequest(
      {
        provider: 'custom',
        url: 'https://example.com/hook',
        customTemplate: '{"t":"{{title}}","b":"{{body}}","u":"{{url}}"}',
      },
      { ...evApproval, body: '带"引号"\n换行' },
      { clickUrl }
    );
    const customParsed = JSON.parse(custom.body);
    assert.equal(customParsed.t, `[Antigravity] ${evApproval.title}`);
    assert.equal(customParsed.b, '带"引号"\n换行');
    assert.equal(customParsed.u, clickUrl);

    // sendWebhook detects domestic JSON errcode != 0 even on HTTP 200
    const errRes = await sendWebhook(
      { provider: 'wecom', url: 'https://qyapi.weixin.qq.com/hook/bad' },
      evApproval,
      {
        clickUrl,
        fetchImpl: async () => ({
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ errcode: 93000, errmsg: 'invalid webhook' }),
        }),
      }
    );
    assert.equal(errRes.ok, false);
    assert.ok(errRes.error.includes('invalid webhook'));

    // Approval & outcome summary extractors
    assert.ok(
      extractApprovalSummary({ runCommand: { proposedCommandLine: 'git status' } }).includes('git status')
    );
    assert.ok(
      extractApprovalSummary({
        requestedInteraction: { askQuestion: { questions: [{ question: '继续吗？' }] } },
      }).includes('继续吗？')
    );
    assert.equal(
      extractOutcomeFromSteps([
        { type: 'CORTEX_STEP_TYPE_ERROR_MESSAGE', errorMessage: { error: { userErrorMessage: 'Quota exceeded' } } },
      ]).kind,
      'task_error'
    );
    assert.equal(
      extractOutcomeFromSteps([
        {
          type: 'CORTEX_STEP_TYPE_ERROR_MESSAGE',
          errorMessage: { shouldShowUser: false, error: { userErrorMessage: 'API error (attempt 1): timeout' } },
        },
      ]).kind,
      'task_completed'
    );
    assert.equal(
      extractOutcomeFromSteps([
        {
          type: 'CORTEX_STEP_TYPE_ERROR_MESSAGE',
          errorMessage: { error: { userErrorMessage: 'API error (attempt 1): timeout' } },
        },
        {
          type: 'CORTEX_STEP_TYPE_INVOKE_SUBAGENT',
          invokeSubagent: { subagents: [{ role: 'Browser', typeName: 'browser' }] },
        },
      ]).kind,
      'task_completed'
    );
  });

  await test('NotificationManager multi-level routing: Level 1 silent, Level 2 SSE banner, Level 3 webhook + grace cancel + EventWatcher', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'aglr-notify-'));
    try {
      const store = new SettingsStore(dataDir);
      store.update({
        notifications: {
          enabled: true,
          inAppEnabled: true,
          soundEnabled: true,
          events: { approval: true, completed: true, error: true },
          scope: 'all',
          graceSeconds: 0,
          completedGraceSeconds: 0,
          webhook: {
            enabled: true,
            provider: 'bark',
            url: 'https://api.day.app/TestKey',
          },
        },
      });

      const webhookCalls = [];
      const mockFetch = async (url, init) => {
        webhookCalls.push({ url, body: JSON.parse(init.body) });
        return { ok: true, status: 200, text: async () => '{"code":200,"message":"success"}' };
      };

      const convMap = {
        'conv-1': {
          summary: 'Build Feature',
          status: 'CASCADE_RUN_STATUS_RUNNING',
          waitingForUser: false,
          stepCount: 2,
          lastModifiedTime: '2026-12-30T16:00:00Z',
        },
      };
      let stepsByConv = {
        'conv-1': [
          { type: 'CORTEX_STEP_TYPE_USER_INPUT', userInput: { items: [{ text: 'run' }] } },
          { type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', plannerResponse: { modifiedResponse: 'working...' } },
        ],
      };

      let mockDesktopActivity = { supported: true, idleSeconds: 120, screenLocked: false, displayAsleep: false };

      const mgr = new NotificationManager({
        settingsStore: store,
        lsApi: { listConversations: async () => ({ trajectorySummaries: JSON.parse(JSON.stringify(convMap)) }) },
        router: {
          rpcForConversation: async (_m, id, body) => ({
            steps: (stepsByConv[id] || []).slice(body.stepOffset || 0),
          }),
        },
        getBaseUrl: () => 'http://192.168.3.42:8787',
        fetchImpl: mockFetch,
        desktopActivityFn: async () => mockDesktopActivity,
        watchEnabled: false,
      });

      // Mock SSE client
      const sseFrames = [];
      const sseCloseHandlers = [];
      const mockReq = { on: (ev, fn) => ev === 'close' && sseCloseHandlers.push(fn) };
      const mockRes = {
        writeHead() {},
        flushHeaders() {},
        write: (chunk) => sseFrames.push(String(chunk)),
        end() {},
        on() {},
      };
      mgr.attachSseClient(mockReq, mockRes, { deviceId: 'dev-1', clientId: 'tab-1' });

      // Baseline scan (does not notify on pre-existing states)
      await mgr.pollOnce();
      assert.equal(webhookCalls.length, 0);
      assert.equal(sseFrames.filter((f) => f.includes('event: notify')).length, 0);

      // Level 1: User is actively viewing conv-1 -> approval event is skipped (no SSE, no webhook)
      mgr.updatePresence({ clientId: 'tab-1', deviceId: 'dev-1', visible: true, activeId: 'conv-1', viewingActive: true });
      stepsByConv['conv-1'].push({
        type: 'CORTEX_STEP_TYPE_RUN_COMMAND',
        status: 'CORTEX_STEP_STATUS_WAITING',
        runCommand: { proposedCommandLine: 'rm -rf dist' },
      });
      convMap['conv-1'].stepCount = 3;
      convMap['conv-1'].waitingForUser = true;

      await mgr.pollOnce();
      assert.equal(sseFrames.filter((f) => f.includes('event: notify')).length, 0);
      assert.equal(webhookCalls.length, 0);

      // Level 2: User switches to another chat (or list) -> new approval pushes SSE notify, NOT webhook
      mgr.updatePresence({ clientId: 'tab-1', deviceId: 'dev-1', visible: true, activeId: 'conv-other', viewingActive: true });
      stepsByConv['conv-1'].push({
        type: 'CORTEX_STEP_TYPE_RUN_COMMAND',
        status: 'CORTEX_STEP_STATUS_WAITING',
        runCommand: { proposedCommandLine: 'npm run build' },
      });
      convMap['conv-1'].stepCount = 4;

      await mgr.pollOnce();
      const notifyFrames = sseFrames.filter((f) => f.includes('event: notify'));
      assert.equal(notifyFrames.length, 1);
      assert.ok(notifyFrames[0].includes('npm run build'));
      assert.equal(webhookCalls.length, 0);

      // Dedup: polling again with same waiting step sends nothing new
      await mgr.pollOnce();
      assert.equal(sseFrames.filter((f) => f.includes('event: notify')).length, 1);

      // Level 3: User locks phone (visibilitychange -> hidden) -> task completion fires Webhook with ?c=conv-1
      mgr.updatePresence({ clientId: 'tab-1', deviceId: 'dev-1', visible: false, activeId: 'conv-other', viewingActive: false });
      stepsByConv['conv-1'] = [
        { type: 'CORTEX_STEP_TYPE_USER_INPUT', userInput: { items: [{ text: 'run' }] } },
        { type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', status: 'CORTEX_STEP_STATUS_DONE', plannerResponse: { modifiedResponse: '全部构建成功！' } },
      ];
      convMap['conv-1'].status = 'CASCADE_RUN_STATUS_IDLE';
      convMap['conv-1'].waitingForUser = false;
      convMap['conv-1'].stepCount = 5;
      convMap['conv-1'].lastModifiedTime = '2026-12-30T16:02:00Z';

      await mgr.pollOnce();
      assert.equal(webhookCalls.length, 1);
      assert.equal(webhookCalls[0].url, 'https://api.day.app/TestKey');
      assert.equal(webhookCalls[0].body.url, 'http://192.168.3.42:8787/?c=conv-1');
      assert.ok(webhookCalls[0].body.body.includes('全部构建成功'));

      // User cancel suppression: RUNNING -> IDLE after markUserCanceled does NOT notify
      convMap['conv-1'].status = 'CASCADE_RUN_STATUS_RUNNING';
      convMap['conv-1'].stepCount = 6;
      await mgr.pollOnce();
      mgr.markUserCanceled('conv-1');
      convMap['conv-1'].status = 'CASCADE_RUN_STATUS_IDLE';
      convMap['conv-1'].stepCount = 7;
      convMap['conv-1'].lastModifiedTime = '2026-12-30T16:03:00Z';
      await mgr.pollOnce();
      assert.equal(webhookCalls.length, 1);

      // Scope filtering: mobile_only skips untouched conversations
      store.update({ notifications: { scope: 'mobile_only' } });
      const skipped = await mgr.dispatchEvent({
        type: 'task_completed',
        dedupeKey: 'scope-test-1',
        title: 'Done',
        body: 'Desktop only',
        conversationId: 'conv-desktop-only',
        conversationTitle: 'Desktop',
      });
      assert.equal(skipped.delivered, 'scope_filtered');
      assert.equal(webhookCalls.length, 1);

      mgr.touchMobileConversation('conv-mobile-1');
      const allowed = await mgr.dispatchEvent({
        type: 'task_completed',
        dedupeKey: 'scope-test-2',
        title: 'Done',
        body: 'Mobile chat',
        conversationId: 'conv-mobile-1',
        conversationTitle: 'Mobile',
      });
      assert.equal(allowed.delivered, 'webhook');
      assert.equal(webhookCalls.length, 2);

      // Grace period cancellation when event becomes stale
      store.update({ notifications: { scope: 'all', graceSeconds: 1 } });
      let stillRelevant = true;
      const sched = await mgr.dispatchEvent(
        {
          type: 'approval_required',
          dedupeKey: 'grace-cancel-1',
          title: 'Wait',
          body: 'cmd',
          conversationId: 'conv-1',
          conversationTitle: 'Build',
        },
        { isStillRelevant: async () => stillRelevant }
      );
      assert.equal(sched.delivered, 'webhook_scheduled');
      stillRelevant = false;
      await new Promise((r) => setTimeout(r, 1150));
      assert.equal(webhookCalls.length, 2);
      assert.equal(mgr.getPresenceSummary().lastEventTrace?.delivered, 'canceled_stale');

      // Stale SSE socket (e.g. locked phone whose TCP socket stayed half-open) falls through to Level 3 Webhook
      store.update({ notifications: { scope: 'all', graceSeconds: 0 } });
      mgr.updatePresence({ clientId: 'tab-1', deviceId: 'dev-1', visible: true, activeId: 'conv-other', viewingActive: true });
      const staleTs = Date.now() - 30_000;
      mgr.presenceMap.get('tab-1').lastPresenceAt = staleTs;
      mgr.sseClients.get('tab-1').lastPresenceAt = staleTs;
      // SSE heartbeat must NOT revive lastPresenceAt
      mgr._sendSseHeartbeats();
      assert.equal(mgr.getPresenceSummary().visibleClients, 0);
      const staleRes = await mgr.dispatchEvent({
        type: 'approval_required',
        dedupeKey: 'stale-sse-webhook-1',
        title: '等待审批 · Stale Test',
        body: '请求执行命令：ls',
        conversationId: 'conv-1',
        conversationTitle: 'Stale Test',
      });
      assert.equal(staleRes.delivered, 'webhook');
      assert.equal(webhookCalls.length, 3);
      assert.ok(webhookCalls[2].body.title.includes('[Antigravity]'));

      // Completion grace delay: marking conversation read cancels pending webhook immediately
      store.update({ notifications: { scope: 'all', graceSeconds: 0, completedGraceSeconds: 1 } });
      const compSched = await mgr.dispatchEvent(
        {
          type: 'task_completed',
          dedupeKey: 'comp-read-cancel-1',
          title: '任务完成 · Read Cancel',
          body: '完成了',
          conversationId: 'conv-read-1',
          conversationTitle: 'Read Cancel',
        },
        {
          isStillRelevant: () => mgr._checkCompletionStillUnread('conv-read-1', Date.now(), 5),
        }
      );
      assert.equal(compSched.delivered, 'webhook_scheduled');
      assert.equal(compSched.graceMs, 1000);
      mgr.markConversationRead('conv-read-1', { stepCount: 5 });
      assert.equal(mgr.getPresenceSummary().lastEventTrace?.delivered, 'canceled_read');
      await new Promise((r) => setTimeout(r, 1150));
      assert.equal(webhookCalls.length, 3);

      // Completion grace delay: if trajectory moved ahead on Desktop during delay, cancels as read
      let mockTrajSteps = 5;
      mgr.router.rpcForConversation = async (method, id, body) => {
        if (method === 'GetCascadeTrajectory') {
          return { cascadeId: id, status: 'CASCADE_RUN_STATUS_IDLE', numTotalSteps: mockTrajSteps };
        }
        return { steps: (stepsByConv[id] || []).slice(body.stepOffset || 0) };
      };
      const compDetectedAt = Date.now();
      const compDesktop = await mgr.dispatchEvent(
        {
          type: 'task_completed',
          dedupeKey: 'comp-desktop-continued-1',
          title: '任务完成 · Desktop Continued',
          body: '完成了',
          conversationId: 'conv-desktop-cont',
          conversationTitle: 'Desktop Continued',
        },
        {
          isStillRelevant: () => mgr._checkCompletionStillUnread('conv-desktop-cont', compDetectedAt, 5),
        }
      );
      assert.equal(compDesktop.delivered, 'webhook_scheduled');
      mockTrajSteps = 7; // User already read and continued chatting on Desktop
      await new Promise((r) => setTimeout(r, 1150));
      assert.equal(webhookCalls.length, 3);
      assert.equal(mgr.getPresenceSummary().lastEventTrace?.delivered, 'canceled_read');

      // Desktop quiet-mode checks (Level 3 only, checked after grace delay)
      store.update({
        notifications: {
          scope: 'all',
          graceSeconds: 0,
          completedGraceSeconds: 0,
          desktopMuteMode: 'active',
          desktopIdleSeconds: 60,
        },
      });
      mockDesktopActivity = { supported: true, idleSeconds: 8, screenLocked: false, displayAsleep: false };
      const mutedActive = await mgr.dispatchEvent({
        type: 'task_completed',
        dedupeKey: 'desktop-active-mute-1',
        title: 'Done',
        body: 'ok',
        conversationId: 'conv-desk-1',
        conversationTitle: 'Desk 1',
      });
      assert.equal(mutedActive.delivered, 'canceled_desktop_active');
      assert.equal(webhookCalls.length, 3);

      // Locking screen overrides recent HID activity (e.g. user just pressed Ctrl+Cmd+Q)
      mockDesktopActivity = { supported: true, idleSeconds: 2, screenLocked: true, displayAsleep: false };
      const sentLocked = await mgr.dispatchEvent({
        type: 'task_completed',
        dedupeKey: 'desktop-locked-send-1',
        title: 'Done',
        body: 'ok',
        conversationId: 'conv-desk-2',
        conversationTitle: 'Desk 2',
      });
      assert.equal(sentLocked.delivered, 'webhook');
      assert.equal(webhookCalls.length, 4);

      // Mode 'unlocked': stays silent even after 5 min idle while screen is unlocked
      store.update({ notifications: { desktopMuteMode: 'unlocked' } });
      mockDesktopActivity = { supported: true, idleSeconds: 300, screenLocked: false, displayAsleep: false };
      const mutedUnlocked = await mgr.dispatchEvent({
        type: 'task_completed',
        dedupeKey: 'desktop-unlocked-mute-1',
        title: 'Done',
        body: 'ok',
        conversationId: 'conv-desk-3',
        conversationTitle: 'Desk 3',
      });
      assert.equal(mutedUnlocked.delivered, 'canceled_desktop_unlocked');
      assert.equal(webhookCalls.length, 4);

      // Mode 'off': ignores desktop activity completely
      store.update({ notifications: { desktopMuteMode: 'off' } });
      mockDesktopActivity = { supported: true, idleSeconds: 0, screenLocked: false, displayAsleep: false };
      const sentOff = await mgr.dispatchEvent({
        type: 'task_completed',
        dedupeKey: 'desktop-off-send-1',
        title: 'Done',
        body: 'ok',
        conversationId: 'conv-desk-4',
        conversationTitle: 'Desk 4',
      });
      assert.equal(sentOff.delivered, 'webhook');
      assert.equal(webhookCalls.length, 5);

      mgr.destroy();
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  await test('Desktop activity parsers handle macOS ioreg HIDIdleTime, CGSSessionScreenIsLocked, and display power state', async () => {
    assert.equal(parseMacHidIdleSeconds('  "HIDIdleTime" = 12500000000\n'), 12.5);
    assert.equal(parseMacHidIdleSeconds('no hid info'), null);

    assert.equal(parseMacConsoleLockState('"IOConsoleUsers" = ({"CGSSessionScreenIsLocked"=Yes})'), true);
    assert.equal(parseMacConsoleLockState('"IOConsoleUsers" = ({"CGSSessionScreenIsLocked"=No})'), false);
    assert.equal(parseMacConsoleLockState('"IOConsoleUsers" = ({"kCGSSessionOnConsoleKey"=Yes})'), false);
    assert.equal(parseMacConsoleLockState('unrelated'), null);

    assert.equal(parseMacDisplayPowerState('"IOPowerManagement" = {"DevicePowerState"=4}'), false);
    assert.equal(parseMacDisplayPowerState('"IOPowerManagement" = {"DevicePowerState"=1}'), true);
    assert.equal(parseMacDisplayPowerState(''), null);

    const parsed = await getDesktopActivity({
      platform: 'darwin',
      runCmd: async (_cmd, args) => {
        if (args.includes('IOHIDSystem')) return '"HIDIdleTime" = 45000000000';
        if (args.includes('Root')) return '"IOConsoleUsers" = ({"kCGSSessionOnConsoleKey"=Yes})';
        return '"DevicePowerState"=4';
      },
    });
    assert.deepEqual(parsed, { supported: true, idleSeconds: 45, screenLocked: false, displayAsleep: false });
    assert.equal(shouldMuteForDesktop(parsed, { desktopMuteMode: 'active', desktopIdleSeconds: 60 }).muted, true);
    assert.equal(shouldMuteForDesktop(parsed, { desktopMuteMode: 'active', desktopIdleSeconds: 30 }).muted, false);
    assert.equal(shouldMuteForDesktop(parsed, { desktopMuteMode: 'unlocked' }).muted, true);
    assert.equal(shouldMuteForDesktop({ supported: false, idleSeconds: null, screenLocked: null, displayAsleep: null }, { desktopMuteMode: 'active' }).muted, false);
  });

  await test('Mobile UI handles deep-link ?c=<id>, Level 2 SSE floating banner click-to-jump & visibilitychange sendBeacon presence', async () => {
    const makeEl = (id = '') => {
      const classes = new Set();
      const listeners = new Map();
      const attrs = new Map();
      return {
        id,
        value: '',
        textContent: '',
        innerHTML: '',
        dataset: {},
        style: {},
        classList: {
          add: (...cs) => cs.forEach((c) => classes.add(c)),
          remove: (...cs) => cs.forEach((c) => classes.delete(c)),
          toggle: (c, force) => (force === undefined ? (classes.has(c) ? classes.delete(c) : classes.add(c)) : force ? classes.add(c) : classes.delete(c)),
          contains: (c) => classes.has(c),
        },
        addEventListener: (ev, fn) => {
          const list = listeners.get(ev) || [];
          list.push(fn);
          listeners.set(ev, list);
        },
        dispatch: (ev, eventObj = {}) => {
          for (const fn of listeners.get(ev) || []) fn(eventObj);
        },
        setAttribute: (k, v) => attrs.set(k, String(v)),
        getAttribute: (k) => attrs.get(k) || '',
        querySelector: () => null,
        querySelectorAll: () => [],
        closest: () => null,
        children: [],
        appendChild(child) {
          this.children.push(child);
          return child;
        },
        insertBefore(child) {
          this.children.push(child);
          return child;
        },
        removeChild(child) {
          this.children = this.children.filter((c) => c !== child);
          return child;
        },
        focus() {},
      };
    };

    const storage = new Map();
    const elements = new Map();
    const getEl = (id) => {
      if (!elements.has(id)) elements.set(id, makeEl(id));
      return elements.get(id);
    };

    const banner = getEl('notify-banner');
    banner.classList.add('hidden');
    const bannerOpen = getEl('notify-banner-open');
    const bannerTitle = getEl('notify-banner-title');
    const bannerBody = getEl('notify-banner-body');
    const docListeners = new Map();
    const replacedUrls = [];
    const openedSteps = [];
    const beacons = [];
    const fetchUrls = [];
    const wsSent = [];
    let esInstance = null;
    let wsInstance = null;

    class MockEventSource {
      constructor(url) {
        this.url = url;
        this.listeners = new Map();
        esInstance = this;
      }
      addEventListener(type, fn) {
        const arr = this.listeners.get(type) || [];
        arr.push(fn);
        this.listeners.set(type, arr);
      }
      emit(type, data) {
        for (const fn of this.listeners.get(type) || []) fn({ data: JSON.stringify(data) });
      }
      close() {}
    }

    const doc = {
      visibilityState: 'visible',
      documentElement: { dataset: {}, lang: 'zh-CN', getAttribute: () => '', setAttribute() {} },
      getElementById: getEl,
      querySelector: () => null,
      querySelectorAll: () => [],
      createElement: () => makeEl(),
      addEventListener: (ev, fn) => {
        const list = docListeners.get(ev) || [];
        list.push(fn);
        docListeners.set(ev, list);
      },
    };

    const sandbox = {
      EventSource: MockEventSource,
      window: {
        matchMedia: () => ({ matches: true, addEventListener() {} }),
        addEventListener() {},
      },
      document: doc,
      navigator: {
        language: 'zh-CN',
        sendBeacon: (url, body) => {
          beacons.push({ url, body });
          return true;
        },
      },
      history: {
        replaceState: (_s, _t, nextUrl) => replacedUrls.push(nextUrl),
      },
      localStorage: {
        getItem: (k) => (storage.has(k) ? storage.get(k) : null),
        setItem: (k, v) => storage.set(k, String(v)),
        removeItem: (k) => storage.delete(k),
      },
      fetch: async (url) => {
        fetchUrls.push(url);
        const respond = (obj) => ({
          ok: true,
          status: 200,
          text: async () => JSON.stringify(obj),
          json: async () => obj,
        });
        if (url === '/api/conversations') {
          return respond({
            lsCount: 2,
            trajectorySummaries: {
              'conv-deep': { summary: 'Deep Chat', status: 'CASCADE_RUN_STATUS_IDLE', lastModifiedTime: '2026-12-30T15:00:00Z' },
              'conv-other': { summary: 'Other Chat', status: 'CASCADE_RUN_STATUS_RUNNING', waitingForUser: true, lastModifiedTime: '2026-12-30T15:01:00Z' },
            },
          });
        }
        if (url.startsWith('/api/conversations/') && url.includes('/steps')) {
          openedSteps.push(url);
          return respond({ steps: [], offset: 0 });
        }
        return respond({ ok: true, languageServers: [], clientModelConfigs: [], groups: [], workspaceInfos: [] });
      },
      WebSocket: function MockWs() {
        this.readyState = 1;
        this.close = () => {};
        this.send = (data) => wsSent.push(JSON.parse(data));
        wsInstance = this;
      },
      URLSearchParams,
      console,
      setInterval: () => 0,
      clearInterval() {},
      setTimeout: () => 0,
      clearTimeout() {},
      location: { protocol: 'http:', host: '127.0.0.1:8787', pathname: '/', search: '?c=conv-deep', hash: '', replace() {} },
    };

    const scripts = [
      '../plugin/sidecars/remote_hub/mobile/js/i18n.js',
      '../plugin/sidecars/remote_hub/mobile/markdown.js',
      '../plugin/sidecars/remote_hub/mobile/js/icons.js',
      '../plugin/sidecars/remote_hub/mobile/js/models.js',
      '../plugin/sidecars/remote_hub/mobile/js/diff.js',
      '../plugin/sidecars/remote_hub/mobile/js/sidebar.js',
      '../plugin/sidecars/remote_hub/mobile/js/timeline.js',
      '../plugin/sidecars/remote_hub/mobile/js/stream.js',
      '../plugin/sidecars/remote_hub/mobile/js/context.js',
      '../plugin/sidecars/remote_hub/mobile/app.js',
    ];
    for (const rel of scripts) {
      vm.runInNewContext(readFileSync(new URL(rel, import.meta.url), 'utf-8'), sandbox, { filename: rel });
    }
    const flush = async () => {
      for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r));
    };
    await flush();

    // 1. Deep-link ?c=conv-deep opened automatically and cleaned URL bar, without redundant /api/health or /api/notifications/read
    assert.deepEqual(replacedUrls, ['/']);
    assert.ok(openedSteps.some((u) => u.includes('/conv-deep/steps')));
    assert.ok(esInstance && esInstance.url.startsWith('/api/notifications/stream?clientId='));
    assert.equal(fetchUrls.includes('/api/health'), false);
    assert.equal(fetchUrls.includes('/api/notifications/read'), false);
    assert.equal(getEl('health-pill').className, 'status-dot-wrap ok');

    // 1b. SSE conversations & health push update UI directly without extra HTTP fetches
    const convFetchesBeforeSse = fetchUrls.filter((u) => u === '/api/conversations').length;
    esInstance.emit('conversations', {
      lsCount: 1,
      trajectorySummaries: {
        'conv-deep': { summary: 'Deep Chat', status: 'CASCADE_RUN_STATUS_IDLE', lastModifiedTime: '2026-12-30T15:00:00Z' },
        'conv-other': { summary: 'Other Chat Updated', status: 'CASCADE_RUN_STATUS_RUNNING', waitingForUser: true, lastModifiedTime: '2026-12-30T15:02:00Z' },
      },
    });
    await flush();
    assert.equal(fetchUrls.filter((u) => u === '/api/conversations').length, convFetchesBeforeSse);
    assert.ok(getEl('conv-list').innerHTML.includes('Other Chat Updated'));
    esInstance.emit('health', { lsCount: -1 });
    assert.equal(getEl('health-pill').className, 'status-dot-wrap err');
    esInstance.emit('health', { lsCount: 1 });
    assert.equal(getEl('health-pill').className, 'status-dot-wrap ok');

    // 1c. When conversation WebSocket is open, presence is sent over WS instead of HTTP POST
    const httpPresenceBeforeWs = fetchUrls.filter((u) => u === '/api/notifications/presence').length;
    wsInstance.onopen();
    assert.ok(wsSent.some((m) => m.type === 'presence' && m.activeId === 'conv-deep' && m.viewingActive === true));
    assert.equal(fetchUrls.filter((u) => u === '/api/notifications/presence').length, httpPresenceBeforeWs);

    // 1d. Finishing a turn (WS running -> idle) with SSE connected must NOT re-fetch /api/models, /permission, or /api/conversations
    const fetchesBeforeTurnDone = fetchUrls.length;
    wsInstance.onmessage({ data: JSON.stringify({ type: 'status', running: true }) });
    wsInstance.onmessage({ data: JSON.stringify({ type: 'status', running: false }) });
    await flush();
    const fetchesAfterTurnDone = fetchUrls.slice(fetchesBeforeTurnDone);
    assert.equal(fetchesAfterTurnDone.includes('/api/models'), false);
    assert.equal(fetchesAfterTurnDone.includes('/api/conversations'), false);
    assert.equal(fetchesAfterTurnDone.some((u) => u.includes('/permission')), false);

    // 2. SSE notify for currently viewed conv-deep does NOT show banner (Level 1 guard)
    esInstance.emit('notify', {
      type: 'approval_required',
      title: '等待审批 · Deep Chat',
      body: '请求执行命令',
      conversationId: 'conv-deep',
    });
    await flush();
    assert.equal(banner.classList.contains('hidden'), true);

    // 3. SSE notify for another chat conv-other shows floating banner; clicking jumps straight to conv-other
    esInstance.emit('notify', {
      type: 'approval_required',
      title: '等待审批 · Other Chat',
      body: '请求执行命令：npm test',
      conversationId: 'conv-other',
    });
    await flush();
    assert.equal(banner.classList.contains('hidden'), false);
    assert.equal(bannerTitle.textContent, '等待审批 · Other Chat');
    assert.ok(bannerBody.textContent.includes('npm test'));

    bannerOpen.dispatch('click');
    await flush();
    assert.equal(banner.classList.contains('hidden'), true);
    assert.ok(openedSteps.some((u) => u.includes('/conv-other/steps')));

    // 4. Locking screen / switching app sends presence beacon with visible=false
    doc.visibilityState = 'hidden';
    for (const fn of docListeners.get('visibilitychange') || []) fn();
    assert.equal(beacons.length, 1);
    assert.ok(beacons[0].url.startsWith('/api/notifications/presence'));
    assert.equal(JSON.parse(beacons[0].body).visible, false);
  });

  await test('NotificationManager SSE pushes conversations & health on change even when alerts are disabled, deduplicating unchanged snapshots', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'aglr-sse-push-'));
    try {
      const store = new SettingsStore(dataDir);
      store.update({ notifications: { enabled: false } });

      let shouldThrow = false;
      let convPayload = {
        lsCount: 1,
        trajectorySummaries: {
          'c-1': { summary: 'First', status: 'CASCADE_RUN_STATUS_IDLE', stepCount: 1, lastModifiedTime: '2026-12-30T16:00:00Z' },
        },
      };

      const mgr = new NotificationManager({
        settingsStore: store,
        lsApi: {
          listConversations: async () => {
            if (shouldThrow) throw new Error('LS unreachable');
            return JSON.parse(JSON.stringify(convPayload));
          },
        },
        router: { rpcForConversation: async () => ({ steps: [] }) },
        getBaseUrl: () => 'http://192.168.3.42:8787',
        watchEnabled: false,
      });

      const framesA = [];
      const makeMockRes = (out) => ({
        writeHead() {},
        flushHeaders() {},
        write: (chunk) => out.push(String(chunk)),
        end() {},
        on() {},
      });
      const mockReq = { on() {} };

      mgr.attachSseClient(mockReq, makeMockRes(framesA), { deviceId: 'dev-1', clientId: 'tab-a' });

      // First poll pushes conversations snapshot even though notifications.enabled === false
      await mgr.pollOnce();
      const convFrames1 = framesA.filter((f) => f.includes('event: conversations'));
      assert.equal(convFrames1.length, 1);
      assert.ok(convFrames1[0].includes('"lsCount":1'));
      assert.equal(framesA.filter((f) => f.includes('event: notify')).length, 0);

      // Second poll with identical payload does NOT re-broadcast to already-synced client
      await mgr.pollOnce();
      assert.equal(framesA.filter((f) => f.includes('event: conversations')).length, 1);

      // Newly attached client receives cached snapshot immediately on connect
      const framesB = [];
      mgr.attachSseClient(mockReq, makeMockRes(framesB), { deviceId: 'dev-1', clientId: 'tab-b' });
      assert.equal(framesB.filter((f) => f.includes('event: conversations')).length, 1);

      // Changing payload broadcasts to both clients
      convPayload.trajectorySummaries['c-1'].summary = 'Updated Title';
      await mgr.pollOnce();
      assert.equal(framesA.filter((f) => f.includes('event: conversations')).length, 2);
      assert.equal(framesB.filter((f) => f.includes('event: conversations')).length, 2);
      assert.ok(framesB.at(-1).includes('Updated Title'));

      // LS failure emits health lsCount=-1 once (deduplicated on consecutive failures)
      shouldThrow = true;
      await mgr.pollOnce();
      await mgr.pollOnce();
      assert.equal(framesA.filter((f) => f.includes('event: health')).length, 1);
      assert.ok(framesA.find((f) => f.includes('event: health')).includes('"lsCount":-1'));

      mgr.destroy();
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
}
