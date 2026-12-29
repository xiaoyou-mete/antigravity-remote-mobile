/**
 * End-to-end Hub integration test (`builtin` mode): Auth, ConversationService
 * proxy, WebSocket delta push, Desktop Aux Pane bridge & device revocation.
 */
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createRemoteHub } from '../plugin/sidecars/remote_hub/main.mjs';
import { test } from './helpers.mjs';

export async function runHubE2eTests() {
  await test('End-to-end Hub integration: Auth, ConversationService proxy, WebSocket delta push, Desktop Bridge & Revocation', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'aglr-data-'));
    const appData = mkdtempSync(join(tmpdir(), 'aglr-e2e-'));
    const convId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
    const logsDir = join(appData, 'brain', convId, '.system_generated', 'logs');
    mkdirSync(logsDir, { recursive: true });
    const compactFile = join(logsDir, 'transcript.jsonl');
    writeFileSync(
      compactFile,
      JSON.stringify({
        step_index: 0,
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        status: 'DONE',
        created_at: '2026-12-28T06:10:00Z',
        content: '<USER_REQUEST>\n你好手机端\n</USER_REQUEST>',
      }) + '\n'
    );

    const mockCs = createServer((req, res) => {
      assert.equal(req.headers['connect-protocol-version'], '1');
      assert.equal(req.headers['x-antigravity-csrf-token'], 'test-csrf');
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf-8')) : {};
        res.writeHead(200, { 'Content-Type': 'application/json' });
        if (req.url.endsWith('/ListConversations')) {
          res.end(
            JSON.stringify({
              conversations: [
                {
                  id: convId,
                  metadata: { createTime: '2026-12-28T06:10:00Z', projectId: 'proj-123' },
                  annotations: { title: 'E2E Test Chat' },
                  state: { summary: '你好手机端', runState: 'RUN_STATE_RUNNING', updateTime: '2026-12-28T06:10:01Z' },
                },
              ],
            })
          );
        } else if (req.url.endsWith('/GetConversation')) {
          res.end(
            JSON.stringify({
              id: convId,
              metadata: { createTime: '2026-12-28T06:10:00Z', projectId: 'proj-123' },
              annotations: { title: 'E2E Test Chat' },
              state: { summary: '你好手机端', runState: 'RUN_STATE_RUNNING', updateTime: '2026-12-28T06:10:01Z' },
            })
          );
        } else if (req.url.endsWith('/CreateConversation')) {
          res.end(
            JSON.stringify({
              conversation: {
                id: '99999999-8888-7777-6666-555555555555',
                metadata: { createTime: '2026-12-28T06:11:00Z', projectId: body.projectId || 'proj-123' },
                annotations: { title: body.title || 'New Task' },
                state: { summary: body.prompt?.[0]?.text || '', runState: 'RUN_STATE_RUNNING', updateTime: '2026-12-28T06:11:00Z' },
              },
            })
          );
        } else {
          res.end(JSON.stringify({ ok: true }));
        }
      });
    });

    await new Promise((r) => mockCs.listen(0, '127.0.0.1', r));
    const csPort = mockCs.address().port;

    const hub = createRemoteHub({
      dataDir,
      appDataDir: appData,
      lsAddress: `127.0.0.1:${csPort}`,
      csrfToken: 'test-csrf',
      listenHost: '127.0.0.1',
      portOverride: 0,
    });

    try {
      const started = await hub.startLanServer();
      assert.equal(started.ok, true);
      const port = started.port;
      const base = `http://127.0.0.1:${port}`;

      const unauth = await fetch(`${base}/api/conversations`);
      assert.equal(unauth.status, 401);

      const panelState = hub.getPanelState();
      const token = panelState.lan.pairUrl.split('#')[1];
      assert.ok(token && token.length >= 32);

      const pairRes = await fetch(`${base}/api/pair/exchange`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token }),
      });
      assert.equal(pairRes.status, 200);
      const setCookie = pairRes.headers.get('set-cookie');
      assert.ok(setCookie && setCookie.includes('aglr_session='));
      const pairData = await pairRes.json();
      assert.equal(pairData.ok, true);

      const authHeader = { Authorization: `Bearer ${pairData.sessionToken}` };

      const listRes = await fetch(`${base}/api/conversations`, { headers: authHeader });
      assert.equal(listRes.status, 200);
      const listData = await listRes.json();
      assert.equal(listData.source, 'conversation_service');
      assert.equal(listData.conversations.length, 1);
      assert.equal(listData.conversations[0].title, 'E2E Test Chat');

      const createRes = await fetch(`${base}/api/conversations`, {
        method: 'POST',
        headers: { ...authHeader, 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: 'Run build check', projectId: 'proj-123', model: 'flash' }),
      });
      assert.equal(createRes.status, 200);
      const createData = await createRes.json();
      assert.equal(createData.ok, true);
      assert.equal(createData.conversation.id, '99999999-8888-7777-6666-555555555555');

      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?session=${encodeURIComponent(pairData.sessionToken)}`);
      const received = [];
      const waitForMsg = (predicate, timeoutMs = 4000) =>
        new Promise((resolve, reject) => {
          const hit = received.find(predicate);
          if (hit) return resolve(hit);
          const t = setTimeout(() => reject(new Error('WS message timeout')), timeoutMs);
          const onMsg = (ev) => {
            const parsed = JSON.parse(String(ev.data));
            if (predicate(parsed)) {
              clearTimeout(t);
              ws.removeEventListener('message', onMsg);
              resolve(parsed);
            }
          };
          ws.addEventListener('message', onMsg);
        });

      ws.addEventListener('message', (ev) => {
        try {
          received.push(JSON.parse(String(ev.data)));
        } catch {}
      });

      await waitForMsg((m) => m.type === 'welcome');
      ws.send(JSON.stringify({ type: 'ping', ts: 12345 }));
      const pong = await waitForMsg((m) => m.type === 'pong' && m.ts === 12345);
      assert.equal(pong.ts, 12345);

      ws.send(JSON.stringify({ type: 'subscribe', conversationId: convId, afterStepIndex: -1 }));
      const snap = await waitForMsg((m) => m.type === 'steps_snapshot');
      assert.equal(snap.steps.length, 1);

      appendFileSync(
        compactFile,
        JSON.stringify({
          step_index: 1,
          source: 'MODEL',
          type: 'PLANNER_RESPONSE',
          status: 'DONE',
          created_at: '2026-12-28T06:10:05Z',
          content: '局域网毫秒级实时推送成功！',
        }) + '\n'
      );
      const delta = await waitForMsg((m) => m.type === 'steps_delta' && m.steps.some((s) => s.stepIndex === 1));
      assert.ok(delta.steps.some((s) => s.text === '局域网毫秒级实时推送成功！'));

      hub.heartbeatPane({ conversationId: convId, canSendMessage: true, canToggleConversation: true });
      const sendPromise = fetch(`${base}/api/conversations/${convId}/send`, {
        method: 'POST',
        headers: { ...authHeader, 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: '继续执行第二步' }),
      });
      await new Promise((r) => setTimeout(r, 30));
      const hb = hub.heartbeatPane({ conversationId: convId, canSendMessage: true, canToggleConversation: true });
      assert.equal(hb.commands.length, 1);
      assert.equal(hb.commands[0].type, 'send_message');
      assert.equal(hb.commands[0].payload.text, '继续执行第二步');
      hub.ackPaneCommand({ id: hb.commands[0].id, result: { ok: true } });

      const sendRes = await sendPromise;
      assert.equal(sendRes.status, 200);
      const sendData = await sendRes.json();
      assert.equal(sendData.ok, true);
      assert.equal(sendData.channel, 'desktop_sidecar_bridge');

      const closedP = new Promise((resolve) => ws.addEventListener('close', (ev) => resolve(ev.code)));
      hub.revokeDevice(pairData.device.id);
      const closeCode = await closedP;
      assert.equal(closeCode, 4401);
    } finally {
      await hub.destroy();
      await new Promise((r) => mockCs.close(r));
      rmSync(dataDir, { recursive: true, force: true });
      rmSync(appData, { recursive: true, force: true });
    }
  });
}
