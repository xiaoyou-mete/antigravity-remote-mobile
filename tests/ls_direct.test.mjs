/**
 * Real-time direct Language Server mode end-to-end integration test:
 * QR pairing, modular CSS/JS asset serving, Connect RPC proxy, dual-pool quota,
 * Orchestrator planner+executor, 4MB step recovery, approvals, and WS streaming.
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createRemoteHub } from '../plugin/sidecars/remote_hub/main.mjs';
import { test } from './helpers.mjs';

export async function runLsDirectTests() {
  await test('Real-time direct mode: mobile UI drives a mock Language Server over Connect RPC with approvals, step recovery & WS streaming behind QR auth', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'aglr-ls-data-'));
    const appData = mkdtempSync(join(tmpdir(), 'aglr-ls-brain-'));
    const newCascadeId = '33333333-0000-0000-0000-000000000000';
    const cascadeId = '22222222-3333-4444-5555-666666666666';
    const ls = {
      status: 'CASCADE_RUN_STATUS_RUNNING',
      globalPreset: 'AGENT_PERMISSION_PRESET_AUTO',
      globalArtifactReviewMode: 'ARTIFACT_REVIEW_MODE_TURBO',
      userInfoPreset: 'AGENT_PERMISSION_PRESET_AUTO',
      projectPreset: '',
      executorPreset: '',
      annotationsById: {
        [cascadeId]: { permissionPreset: 'AGENT_PERMISSION_PRESET_REQUEST_REVIEW' },
      },
      steps: [
        { type: 'CORTEX_STEP_TYPE_USER_INPUT', userInput: { items: [{ text: '你好' }] } },
        { type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', plannerResponse: { modifiedResponse: '收到', thinking: 'Planning...' } },
        { type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', plannerResponse: { modifiedResponse: '继续' } },
        { type: 'CORTEX_STEP_TYPE_CODE_ACTION', codeAction: { description: '编辑 a.ts' } },
        { type: 'CORTEX_STEP_TYPE_VIEW_FILE', viewFile: { absolutePathUri: 'file:///tmp/demo-app/a.ts' } },
      ],
    };
    const calls = [];
    const mockSockets = new Set();

    const mockLanguageServer = createServer((req, res) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const method = req.url.split('/').pop();
        const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf-8')) : {};
        calls.push({ path: req.url, method, body, csrf: req.headers['x-codeium-csrf-token'] });
        const reply = (status, data) => {
          res.writeHead(status, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(data));
        };
        if (!req.url.startsWith('/exa.language_server_pb.LanguageServerService/')) {
          return reply(404, { code: 'not_found', message: 'not found' });
        }
        switch (method) {
          case 'GetWorkspaceInfos':
            return reply(200, {
              workspaceInfos: [{ workspaceUri: 'file:///tmp/demo-app' }],
              homeDirPath: '/Users/demo',
              homeDirUri: 'file:///Users/demo',
            });
          case 'GetCascadeModelConfigData':
            return reply(200, {
              clientModelConfigs: [{ label: 'Neon High', modelOrAlias: { model: 'gemini-4-neon-high' } }],
            });
          case 'GetPermissionSettings':
            return reply(200, {
              globalPreset: ls.globalPreset,
              globalArtifactReviewMode: ls.globalArtifactReviewMode,
            });
          case 'FetchUserInfo':
            return reply(200, {
              userSettings: {
                autoExecutionPolicy: 'CASCADE_COMMANDS_AUTO_EXECUTION_EAGER',
                artifactReviewMode: 'ARTIFACT_REVIEW_MODE_TURBO',
                permissionPreset: ls.userInfoPreset,
              },
            });
          case 'ListProjects':
            return reply(200, {
              projectIds: ls.projectPreset ? ['proj-demo'] : [],
            });
          case 'ReadProject':
            return reply(200, {
              project: {
                id: body.id,
                projectResources: { workspaceUris: ['file:///tmp/demo-app'] },
                settings: ls.projectPreset ? { permissionPreset: ls.projectPreset } : {},
              },
            });
          case 'ReadProjects':
            return reply(200, {
              projects: (Array.isArray(body.ids) ? body.ids : []).map((id) => ({
                id,
                projectResources: { workspaceUris: ['file:///tmp/demo-app'] },
                settings: ls.projectPreset ? { permissionPreset: ls.projectPreset } : {},
              })),
            });
          case 'GetCascadeTrajectoryExecutorMetadatas':
            return reply(200, {
              executorMetadata:
                ls.executorPreset || ls.executorModel
                  ? [
                      {
                        cascadeConfig: {
                          plannerConfig: {
                            ...(ls.executorModel ? { requestedModel: { model: ls.executorModel } } : {}),
                            ...(ls.executorModel && ls.executorExecutionModel
                              ? { planModel: ls.executorModel, planExecuteConfig: { executionModel: ls.executorExecutionModel } }
                              : {}),
                            ...(ls.executorPreset
                              ? {
                                  toolConfig: {
                                    permissionConfig: {
                                      permissionsV2: true,
                                      effectivePermissionPreset: ls.executorPreset,
                                    },
                                  },
                                }
                              : {}),
                          },
                        },
                      },
                    ]
                  : [],
            });
          case 'GetCascadeTrajectoryGeneratorMetadata':
            return reply(200, { generatorMetadata: [] });
          case 'GetUserSettings':
            return reply(200, {
              autoExecutionPolicy: 'CASCADE_COMMANDS_AUTO_EXECUTION_AUTO',
            });
          case 'UpdateConversationAnnotations': {
            const ids = Array.isArray(body.cascadeIds) && body.cascadeIds.length
              ? body.cascadeIds
              : body.cascadeId
                ? [body.cascadeId]
                : [];
            for (const targetId of ids) {
              ls.annotationsById[targetId] = {
                ...(body.mergeAnnotations ? ls.annotationsById[targetId] : {}),
                ...(body.annotations || {}),
              };
            }
            return reply(200, {});
          }
          case 'RetrieveUserQuotaSummary':
            return reply(200, {
              response: {
                groups: [
                  {
                    displayName: 'Gemini Models',
                    buckets: [
                      { bucketId: 'gemini-weekly', window: 'weekly', remainingFraction: 0.4, resetTime: '2027-01-04T09:00:00Z' },
                      { bucketId: 'gemini-5h', window: '5h', remainingFraction: 0.5, resetTime: '2026-12-28T15:55:41Z' },
                    ],
                  },
                  {
                    displayName: 'Claude and GPT models',
                    buckets: [
                      { bucketId: 'claude-weekly', window: 'weekly', remainingFraction: 0, resetTime: '2027-01-04T09:00:00Z' },
                      { bucketId: 'claude-5h', window: '5h', remainingFraction: 0, disabled: true, resetTime: '' },
                    ],
                  },
                ],
              },
            });
          case 'GetAllCascadeTrajectories':
            return reply(200, {
              trajectorySummaries: {
                [cascadeId]: {
                  summary: 'Mock Session',
                  stepCount: ls.steps.length,
                  lastModifiedTime: '2026-12-28T09:00:00Z',
                  trajectoryId: 'traj-1',
                  status: ls.status,
                  annotations: ls.annotationsById[cascadeId],
                  trajectoryMetadata: { projectId: 'proj-demo' },
                  workspaces: [{ workspaceFolderAbsoluteUri: 'file:///tmp/demo-app' }],
                },
                'subagent-unnamed-1': {
                  summary: '',
                  stepCount: 6,
                  lastModifiedTime: '2026-12-28T08:59:00Z',
                  trajectoryId: 'traj-sub-1',
                  status: 'CASCADE_RUN_STATUS_IDLE',
                  workspaces: [{ workspaceFolderAbsoluteUri: 'file:///tmp/demo-app' }],
                },
                'subagent-child-2': {
                  summary: 'Subagent Child With Title',
                  stepCount: 8,
                  lastModifiedTime: '2026-12-28T08:58:00Z',
                  trajectoryId: 'traj-sub-2',
                  status: 'CASCADE_RUN_STATUS_IDLE',
                  trajectoryMetadata: { parentConversationId: cascadeId, rootConversationId: cascadeId },
                },
              },
            });
          case 'GetCascadeTrajectory':
            return reply(200, {
              cascadeId,
              status: ls.status,
              numTotalSteps: ls.steps.length,
              numTotalExecutorMetadata: ls.executorPreset ? 1 : 0,
              trajectory: { metadata: { projectId: 'proj-demo' } },
            });
          case 'GetCascadeTrajectorySteps':
            if (body.stepOffset === 2) {
              return reply(400, { code: 'internal', message: 'step at offset 2 larger than 4194304 byte limit' });
            }
            return reply(200, { steps: ls.steps.slice(body.stepOffset) });
          case 'StartCascade':
            return reply(200, { cascadeId: newCascadeId });
          case 'SendUserCascadeMessage':
            ls.steps.push({
              type: 'CORTEX_STEP_TYPE_USER_INPUT',
              userInput: {
                items: body.items,
                ...(Array.isArray(body.media) ? { media: body.media } : {}),
              },
            });
            return reply(200, { metadata: {} });
          case 'CancelCascadeInvocation':
            ls.status = 'CASCADE_RUN_STATUS_IDLE';
            return reply(200, {});
          case 'DeleteCascadeTrajectory':
            return reply(200, {});
          case 'HandleCascadeUserInteraction':
            return reply(200, {});
          case 'ForkConversation':
            return reply(200, {
              newCascadeId: '44444444-0000-0000-0000-000000000000',
              newWorkspaceUri: 'file:///tmp/demo-app',
              forkedAtStepIndex: body.forkAtStepIndex,
            });
          case 'RecordInteractiveCascadeFeedback':
            return reply(200, {});
          case 'RecordChatFeedback':
            return reply(200, {});
          case 'GetRevertPreview':
            return reply(200, {
              codeEditPreviews: [{ fileUri: 'file:///tmp/demo-app/a.ts', actionType: 'CODE_REVERT_ACTION_TYPE_MODIFY' }],
            });
          case 'RevertToCascadeStep':
            ls.steps = ls.steps.slice(0, Number(body.stepIndex) + 1);
            return reply(200, { metadata: { revertedUris: ['file:///tmp/demo-app/a.ts'] } });
          default:
            return reply(404, { code: 'not_found', message: `unknown method ${method}` });
        }
      });
    });
    mockLanguageServer.on('connection', (s) => {
      mockSockets.add(s);
      s.on('close', () => mockSockets.delete(s));
    });

    await new Promise((r) => mockLanguageServer.listen(0, '127.0.0.1', r));
    const lsPort = mockLanguageServer.address().port;

    const storageFile = join(dataDir, 'app_storage.json');
    writeFileSync(storageFile, JSON.stringify({ 'agy.locale': 'en-US' }));

    const hub = createRemoteHub({
      dataDir,
      appDataDir: appData,
      homeDir: appData,
      lsAddress: `127.0.0.1:${lsPort}`,
      csrfToken: 'ls-csrf',
      lsOptions: { daemonDirs: [], processScan: false },
      manifestLocaleOptions: { storagePaths: [storageFile] },
      syncManifestLocale: false,
      listenHost: '127.0.0.1',
      portOverride: 0,
    });

    try {
      const started = await hub.startLanServer();
      assert.equal(started.ok, true);
      const base = `http://127.0.0.1:${started.port}`;

      const st = await hub.probeLsNow();
      assert.equal(st.settings.mode, undefined);
      assert.equal(st.settings.allowDesktopSend, undefined);
      assert.equal(st.settings.upstreamUrl, undefined);
      assert.equal(st.diagnostics.appDataDir, appData);
      assert.equal(st.ls.ok, true);
      assert.equal(st.ls.count, 1);
      assert.equal(st.ls.instances[0].source, 'env');
      assert.equal(st.ls.instances[0].port, lsPort);
      assert.ok(st.lan.pairUrl.includes('/__aglr/pair#'));
      assert.equal(typeof st.ls.latencyMs, 'number');
      const hitsAfterProbe = calls.length;

      assert.ok(calls.length > 0 && calls.every((c) => c.csrf === 'ls-csrf'));

      const unauthPage = await fetch(`${base}/`, { headers: { Accept: 'text/html' } });
      assert.equal(unauthPage.status, 200);
      const unauthHtml = await unauthPage.text();
      assert.ok(unauthHtml.includes('/__aglr/auth/exchange'));
      assert.ok(unauthHtml.includes('<html lang="en" data-host-locale="en">'));
      const unauthApi = await fetch(`${base}/api/conversations`);
      assert.equal(unauthApi.status, 401);
      assert.equal(calls.length, hitsAfterProbe);

      const token = st.lan.pairUrl.split('#')[1];
      const pairRes = await fetch(`${base}/__aglr/auth/exchange`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token }),
      });
      assert.equal(pairRes.status, 200);
      const pairData = await pairRes.json();
      const cookie = `aglr_session=${encodeURIComponent(pairData.sessionToken)}`;
      const api = (path, options = {}) =>
        fetch(`${base}${path}`, {
          ...options,
          headers: { Cookie: cookie, 'Content-Type': 'application/json', ...options.headers },
        });
      const apiJson = async (path, options) => {
        const res = await api(path, options);
        return { status: res.status, data: await res.json() };
      };

      // Authenticated GET / serves Official Remote Control styled UI + all split CSS/JS modules
      const appHtmlRes = await fetch(`${base}/`, { headers: { Cookie: cookie } });
      assert.equal(appHtmlRes.status, 200);
      const appHtml = await appHtmlRes.text();
      assert.ok(appHtml.includes('<html lang="en" data-host-locale="en">'));
      assert.ok(appHtml.includes('/app.js'));
      assert.ok(appHtml.includes('Antigravity LAN · 实时远控'));

      // Switching desktop host locale updates injected data-host-locale on page refresh
      writeFileSync(storageFile, JSON.stringify({ 'agy.locale': 'zh-CN' }));
      const appHtmlZh = await (await fetch(`${base}/`, { headers: { Cookie: cookie } })).text();
      assert.ok(appHtmlZh.includes('<html lang="zh-CN" data-host-locale="zh-CN">'));
      assert.ok(appHtml.includes('id="btn-model-picker"'));
      assert.ok(!appHtml.includes('id="btn-effort-picker"'));
      assert.ok(appHtml.includes('id="model-popover"'));
      assert.ok(!appHtml.includes('id="quota-popover"'));
      assert.ok(!appHtml.includes('id="composer-quota"'));
      assert.ok(!appHtml.includes('id="btn-stop"'));
      assert.ok(appHtml.includes('id="btn-composer-stop"'));
      assert.ok(appHtml.includes('id="btn-permission-picker"'));
      assert.ok(appHtml.includes('id="permission-popover"'));
      assert.ok(appHtml.includes('id="btn-add-context"'));
      assert.ok(appHtml.includes('id="btn-add-image"'));
      assert.ok(appHtml.includes('class="sr-file-input"'));
      assert.ok(appHtml.includes('id="btn-lightbox-close"'));
      assert.ok(appHtml.includes('id="context-popover"'));
      assert.ok(appHtml.includes('id="draft-canvas"'));
      assert.ok(appHtml.includes('id="btn-workspace-picker"'));
      assert.ok(appHtml.includes('No project'));
      assert.ok(!appHtml.includes('id="btn-composer-new"'));
      assert.ok(!appHtml.includes('id="modal-new"'));
      assert.ok(!appHtml.includes('id="modal-models"'));
      assert.ok(!appHtml.includes('planner-toggle'));

      for (const cssRoute of [
        '/css/base.css',
        '/css/stream.css',
        '/css/cards.css',
        '/css/composer.css',
      ]) {
        const cssRes = await fetch(`${base}${cssRoute}`);
        assert.equal(cssRes.status, 200, `Expected 200 for ${cssRoute}`);
        assert.ok(cssRes.headers.get('content-type')?.includes('text/css'));
      }
      for (const jsRoute of [
        '/markdown.js',
        '/js/icons.js',
        '/js/models.js',
        '/js/diff.js',
        '/js/sidebar.js',
        '/js/timeline.js',
        '/js/stream.js',
        '/js/context.js',
        '/app.js',
      ]) {
        const r = await fetch(`${base}${jsRoute}`);
        assert.equal(r.status, 200, `Expected 200 for ${jsRoute}`);
        assert.ok(r.headers.get('content-type')?.includes('application/javascript'));
      }
      const jsRes = await fetch(`${base}/app.js`);
      assert.ok((await jsRes.text()).includes('command-action'));
      // Non-existent modular asset returns 404 (never falls back to HTML)
      assert.equal((await fetch(`${base}/js/does_not_exist.js`)).status, 404);

      const health = await apiJson('/api/health');
      assert.equal(health.status, 200);
      assert.equal(health.data.languageServers.length, 1);
      assert.equal(health.data.languageServers[0].httpsPort, lsPort);
      const models = await apiJson('/api/models');
      assert.equal(models.data.clientModelConfigs[0].modelOrAlias.model, 'gemini-4-neon-high');

      assert.equal(calls.some((c) => c.method === 'RetrieveUserQuotaSummary'), false);
      const quota = await apiJson('/api/quota');
      assert.equal(quota.status, 200);
      assert.equal(quota.data.groups.length, 2);
      const [geminiGroup, claudeGroup] = quota.data.groups;
      assert.deepEqual(
        geminiGroup.buckets.map((b) => [b.window, b.remainingFraction, b.disabled]),
        [['weekly', 0.4, false], ['5h', 0.5, false]]
      );
      assert.equal(claudeGroup.buckets[0].remainingFraction, 0);
      assert.equal(claudeGroup.buckets[1].disabled, true);
      assert.equal(typeof quota.data.fetchedAt, 'string');
      assert.equal(calls.filter((c) => c.method === 'RetrieveUserQuotaSummary').length, 1);

      const workspaces = await apiJson('/api/workspaces');
      assert.equal(workspaces.data.workspaceInfos[0].workspaceUri, 'file:///tmp/demo-app');
      assert.equal(workspaces.data.homeDirPath, '/Users/demo');

      const settings = await apiJson('/api/settings');
      assert.equal(settings.status, 200);
      assert.equal(settings.data.defaultPermissionMode, 'auto');
      assert.equal(calls.some((c) => c.method === 'FetchUserInfo'), true);
      assert.equal(calls.some((c) => c.method === 'GetPermissionSettings'), true);

      // FetchUserInfo (Desktop App UserSettings) takes priority over stale GetPermissionSettings
      ls.globalPreset = 'AGENT_PERMISSION_PRESET_TURBO';
      ls.userInfoPreset = 'AGENT_PERMISSION_PRESET_AUTO';
      ls.projectPreset = 'AGENT_PERMISSION_PRESET_REQUEST_REVIEW';
      const settingsDesktopPriority = await apiJson('/api/settings');
      assert.equal(settingsDesktopPriority.status, 200);
      assert.equal(settingsDesktopPriority.data.defaultPermissionMode, 'auto');
      assert.equal(settingsDesktopPriority.data.source, 'FetchUserInfo.userSettings.permissionPreset');
      assert.equal(settingsDesktopPriority.data.sources?.getPermissionSettings?.mode, 'turbo');
      assert.equal(settingsDesktopPriority.data.workspacePermissionModes?.['file:///tmp/demo-app'], 'review');
      ls.projectPreset = '';

      // When FetchUserInfo is UNSPECIFIED, falls back to GetPermissionSettings.globalPreset (ignoring deprecated ArtifactReviewMode)
      ls.userInfoPreset = 'AGENT_PERMISSION_PRESET_UNSPECIFIED';
      ls.globalPreset = 'AGENT_PERMISSION_PRESET_REQUEST_REVIEW';
      const settingsReview = await apiJson('/api/settings');
      assert.equal(settingsReview.status, 200);
      assert.equal(settingsReview.data.defaultPermissionMode, 'review');
      assert.equal(settingsReview.data.source, 'GetPermissionSettings.globalPreset');

      // Deprecated globalArtifactReviewMode=TURBO must NOT hijack an UNSPECIFIED globalPreset
      ls.globalPreset = 'AGENT_PERMISSION_PRESET_UNSPECIFIED';
      ls.globalArtifactReviewMode = 'ARTIFACT_REVIEW_MODE_TURBO';
      ls.userInfoPreset = 'AGENT_PERMISSION_PRESET_AUTO';
      const settingsFallbackV2 = await apiJson('/api/settings');
      assert.equal(settingsFallbackV2.status, 200);
      assert.equal(settingsFallbackV2.data.defaultPermissionMode, 'auto');
      assert.equal(settingsFallbackV2.data.source, 'FetchUserInfo.userSettings.permissionPreset');

      ls.globalPreset = 'AGENT_PERMISSION_PRESET_AUTO';

      ls.projectPreset = 'AGENT_PERMISSION_PRESET_AUTO';
      const convs = await apiJson('/api/conversations');
      assert.equal(convs.data.lsCount, 1);
      assert.equal(convs.data.trajectorySummaries[cascadeId].summary, 'Mock Session');
      assert.equal(convs.data.trajectorySummaries[cascadeId].status, 'CASCADE_RUN_STATUS_RUNNING');
      assert.equal(convs.data.trajectorySummaries[cascadeId].permissionMode, 'review');
      assert.equal(convs.data.trajectorySummaries[cascadeId].defaultPermissionMode, 'auto');
      assert.equal(convs.data.trajectorySummaries[cascadeId].permissionSynced, true);
      assert.equal(convs.data.trajectorySummaries[cascadeId].waitingForUser, false);
      ls.projectPreset = '';
      assert.equal(convs.data.trajectorySummaries['subagent-unnamed-1'], undefined);
      assert.equal(convs.data.trajectorySummaries['subagent-child-2'], undefined);

      // Waiting approval tail step sets waitingForUser=true on conversation summary
      ls.steps.push({
        type: 'CORTEX_STEP_TYPE_RUN_COMMAND',
        status: 'CORTEX_STEP_STATUS_WAITING',
        runCommand: { proposedCommandLine: 'npm test' },
      });
      const convsWaiting = await apiJson('/api/conversations');
      assert.equal(convsWaiting.data.trajectorySummaries[cascadeId].waitingForUser, true);
      ls.steps.pop();

      const all = await apiJson(`/api/conversations/${cascadeId}/steps?offset=0`);
      assert.equal(all.data.steps.length, 5);
      assert.equal(all.data.offset, 0);
      const tail = await apiJson(`/api/conversations/${cascadeId}/steps?offset=0&tail=2`);
      assert.equal(tail.data.offset, 3);
      assert.equal(tail.data.steps.length, 2);
      assert.equal(tail.data.stepCount, 5);
      const recovered = await apiJson(`/api/conversations/${cascadeId}/steps?offset=2`);
      assert.equal(recovered.status, 200);
      assert.equal(recovered.data.steps.length, 3);
      assert.equal(recovered.data.steps[0]._corrupted, true);
      assert.ok(recovered.data.steps[0]._corruptedReason.includes('4MB'));
      assert.equal(recovered.data.steps[1].type, 'CORTEX_STEP_TYPE_CODE_ACTION');

      const sent = await apiJson(`/api/conversations/${cascadeId}/messages`, {
        method: 'POST',
        body: JSON.stringify({
          items: [{ type: 'text', text: '继续' }],
          clientMessageId: 'opt-1',
          model: 'gemini-4-neon-high',
          plannerType: 'conversational',
          fileAccessGranted: false,
        }),
      });
      assert.equal(sent.status, 200);
      const sendCall = calls.find((c) => c.method === 'SendUserCascadeMessage');
      assert.equal(sendCall.body.cascadeId, cascadeId);
      assert.deepEqual(sendCall.body.items, [{ type: 'text', text: '继续' }]);
      assert.equal(sendCall.body.cascadeConfig.plannerConfig.requestedModel.model, 'gemini-4-neon-high');
      assert.equal(sendCall.body.cascadeConfig.plannerConfig.plannerTypeConfig.conversational !== undefined, true);
      assert.equal(sendCall.body.metadata.ideName, 'porta');
      assert.equal(sendCall.body.cascadeConfig.plannerConfig.planExecuteConfig, undefined);

      const orch = await apiJson(`/api/conversations/${cascadeId}/messages`, {
        method: 'POST',
        body: JSON.stringify({
          items: [{ type: 'text', text: '用 orchestrator' }],
          model: 'MODEL_PLACEHOLDER_M532',
          executionModel: 'MODEL_PLACEHOLDER_M556',
          fileAccessGranted: false,
        }),
      });
      assert.equal(orch.status, 200);
      const orchCall = calls.filter((c) => c.method === 'SendUserCascadeMessage').at(-1);
      assert.deepEqual(orchCall.body.cascadeConfig.plannerConfig, {
        plannerTypeConfig: { conversational: {} },
        requestedModel: { model: 'MODEL_PLACEHOLDER_M532' },
        planModel: 'MODEL_PLACEHOLDER_M532',
        planExecuteConfig: { executionModel: 'MODEL_PLACEHOLDER_M556' },
      });
      await apiJson(`/api/conversations/${cascadeId}/messages`, {
        method: 'POST',
        body: JSON.stringify({ items: [{ type: 'text', text: 'x' }], model: 'MODEL_PLACEHOLDER_M532', executionModel: 'bad value!' }),
      });
      assert.equal(
        calls.filter((c) => c.method === 'SendUserCascadeMessage').at(-1).body.cascadeConfig.plannerConfig.planExecuteConfig,
        undefined
      );
      assert.equal(sendCall.body.metadata.allowFileAccess, undefined);
      const afterSend = await apiJson(`/api/conversations/${cascadeId}/steps?offset=5`);
      assert.equal(afterSend.data.steps[0].type, 'CORTEX_STEP_TYPE_USER_INPUT');
      assert.equal(afterSend.data.steps[0].clientMessageId, 'opt-1');

      // Media upload via POST /messages (strips data: prefix, preserves description, rejects invalid mimeType)
      const imgSent = await apiJson(`/api/conversations/${cascadeId}/messages`, {
        method: 'POST',
        body: JSON.stringify({
          media: [{ mimeType: 'image/png', inlineData: 'data:image/png;base64,iVBORw0KGgo=', description: 'shot.png' }],
          clientMessageId: 'opt-img-1',
        }),
      });
      assert.equal(imgSent.status, 200);
      const imgSendCall = calls.filter((c) => c.method === 'SendUserCascadeMessage').at(-1);
      assert.deepEqual(imgSendCall.body.media, [
        { mimeType: 'image/png', inlineData: 'iVBORw0KGgo=', description: 'shot.png' },
      ]);
      assert.ok(Array.isArray(imgSendCall.body.items) && imgSendCall.body.items.length === 1);

      const badMedia = await apiJson(`/api/conversations/${cascadeId}/messages`, {
        method: 'POST',
        body: JSON.stringify({
          items: [{ type: 'text', text: 'bad' }],
          media: [{ mimeType: 'application/pdf', inlineData: 'AAAA' }],
        }),
      });
      assert.equal(badMedia.status, 400);

      // Serving desktop-uploaded images under brain/.user_uploaded via /api/media & /api/files (auth + SVG CSP + path safety)
      const uploadedDir = join(appData, 'brain', cascadeId, '.user_uploaded');
      mkdirSync(uploadedDir, { recursive: true });
      const pngPath = join(uploadedDir, 'media_desktop_test.png');
      const pngBytes = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
      writeFileSync(pngPath, pngBytes);
      const svgPath = join(uploadedDir, 'diagram.svg');
      writeFileSync(svgPath, '<svg xmlns="http://www.w3.org/2000/svg"></svg>');

      const unauthMedia = await fetch(`${base}/api/media?path=${encodeURIComponent(pngPath)}`);
      assert.equal(unauthMedia.status, 401);

      const mediaByPath = await fetch(`${base}/api/media?path=${encodeURIComponent(pngPath)}`, {
        headers: { Cookie: cookie },
      });
      assert.equal(mediaByPath.status, 200);
      assert.equal(mediaByPath.headers.get('content-type'), 'image/png');
      assert.deepEqual(Buffer.from(await mediaByPath.arrayBuffer()), pngBytes);

      const mediaByUri = await fetch(`${base}/api/media?uri=${encodeURIComponent(`file://${pngPath}`)}`, {
        headers: { Cookie: cookie },
      });
      assert.equal(mediaByUri.status, 200);
      assert.equal(mediaByUri.headers.get('content-type'), 'image/png');

      const svgRes = await fetch(`${base}/api/files?path=${encodeURIComponent(svgPath)}`, {
        headers: { Cookie: cookie },
      });
      assert.equal(svgRes.status, 200);
      assert.equal(svgRes.headers.get('content-type'), 'image/svg+xml');
      assert.ok((svgRes.headers.get('content-security-policy') || '').includes("sandbox; default-src 'none'"));

      const blockedRes = await fetch(`${base}/api/media?path=${encodeURIComponent('/etc/passwd')}`, {
        headers: { Cookie: cookie },
      });
      assert.equal(blockedRes.status, 404);

      const interactions = () => calls.filter((c) => c.method === 'HandleCascadeUserInteraction').map((c) => c.body);
      assert.equal((await apiJson(`/api/conversations/${cascadeId}/command-action`, { method: 'POST', body: '{}' })).status, 400);
      assert.equal(interactions().length, 0);

      await apiJson(`/api/conversations/${cascadeId}/command-action`, {
        method: 'POST',
        body: JSON.stringify({ trajectoryId: 'traj-1', stepIndex: 2, approved: true }),
      });
      await apiJson(`/api/conversations/${cascadeId}/command-action`, {
        method: 'POST',
        body: JSON.stringify({
          trajectoryId: 'traj-1',
          stepIndex: 5,
          approved: true,
          scope: 'PERMISSION_SCOPE_GLOBAL',
          persistGrants: { allow: ['command(rsync -a --delete /a/ /b/)'] },
        }),
      });
      await apiJson(`/api/conversations/${cascadeId}/command-action`, {
        method: 'POST',
        body: JSON.stringify({
          trajectoryId: 'traj-1',
          stepIndex: 6,
          approved: false,
          userDenyInstruction: '请先只执行 diff 不要删除文件',
        }),
      });
      await apiJson(`/api/conversations/${cascadeId}/file-permission`, {
        method: 'POST',
        body: JSON.stringify({ trajectoryId: 'traj-1', stepIndex: 3, allow: true, scope: 1, absolutePathUri: 'file:///tmp/a' }),
      });
      await apiJson(`/api/conversations/${cascadeId}/ask-question`, {
        method: 'POST',
        body: JSON.stringify({ trajectoryId: 'traj-1', stepIndex: 4, responses: [{ question: 'Q?', skipped: false }], cancelled: false }),
      });
      const [command, commandPersist, commandDeny, filePerm, ask] = interactions();
      assert.equal(command.cascadeId, cascadeId);
      assert.deepEqual(command.interaction, { trajectoryId: 'traj-1', stepIndex: 2, permission: { allow: true } });
      assert.deepEqual(commandPersist.interaction, {
        trajectoryId: 'traj-1',
        stepIndex: 5,
        permission: {
          allow: true,
          scope: 'PERMISSION_SCOPE_GLOBAL',
          persistGrants: { allow: ['command(rsync -a --delete /a/ /b/)'] },
        },
      });
      assert.deepEqual(commandDeny.interaction, {
        trajectoryId: 'traj-1',
        stepIndex: 6,
        permission: {
          allow: false,
          userDenyInstruction: '请先只执行 diff 不要删除文件',
        },
      });
      assert.deepEqual(filePerm.interaction, {
        trajectoryId: 'traj-1',
        stepIndex: 3,
        filePermission: { allow: true, scope: 1, absolutePathUri: 'file:///tmp/a' },
      });
      assert.deepEqual(ask.interaction, {
        trajectoryId: 'traj-1',
        stepIndex: 4,
        askQuestion: { responses: [{ question: 'Q?', skipped: false }], cancelled: false },
      });

      assert.equal((await apiJson(`/api/conversations/${cascadeId}/stop`, { method: 'POST', body: '{}' })).status, 200);
      assert.equal(calls.some((c) => c.method === 'CancelCascadeInvocation' && c.body.cascadeId === cascadeId), true);
      assert.equal(ls.status, 'CASCADE_RUN_STATUS_IDLE');

      const created = await apiJson('/api/conversations', {
        method: 'POST',
        body: JSON.stringify({ fileAccessGranted: false }),
      });
      assert.equal(created.status, 201);
      assert.equal(created.data.cascadeId, newCascadeId);
      const startCall = calls.find((c) => c.method === 'StartCascade');
      assert.equal(startCall.body.workspaceFolderAbsoluteUri, 'file:///tmp/demo-app');
      assert.deepEqual(startCall.body.workspaceUris, ['file:///tmp/demo-app']);
      assert.equal(startCall.body.source, 'CORTEX_TRAJECTORY_SOURCE_CASCADE_CLIENT');

      const createdNoProject = await apiJson('/api/conversations', {
        method: 'POST',
        body: JSON.stringify({ noProject: true, fileAccessGranted: false }),
      });
      assert.equal(createdNoProject.status, 201);
      assert.equal(createdNoProject.data.cascadeId, newCascadeId);
      const noProjectStartCall = calls.filter((c) => c.method === 'StartCascade').at(-1);
      assert.equal(noProjectStartCall.body.workspaceFolderAbsoluteUri, undefined);
      assert.equal(noProjectStartCall.body.workspaceUris, undefined);
      assert.equal(noProjectStartCall.body.noProject, undefined);
      assert.equal(noProjectStartCall.body.source, 'CORTEX_TRAJECTORY_SOURCE_CASCADE_CLIENT');
      assert.equal(noProjectStartCall.body.metadata.allowFileAccess, undefined);

      const createdWithTurbo = await apiJson('/api/conversations', {
        method: 'POST',
        body: JSON.stringify({ noProject: true, permissionMode: 'turbo' }),
      });
      assert.equal(createdWithTurbo.status, 201);
      const turboStartCall = calls.filter((c) => c.method === 'StartCascade').at(-1);
      assert.equal(turboStartCall.body.permissionMode, undefined);
      assert.equal(turboStartCall.body.fileAccessGranted, undefined);
      assert.equal(turboStartCall.body.metadata.allowFileAccess, true);
      assert.equal(turboStartCall.body.metadata.allWorkspaceTrustGranted, true);
      const turboStartAnnotCall = calls.filter((c) => c.method === 'UpdateConversationAnnotations').at(-1);
      assert.equal(turboStartAnnotCall.body.cascadeId, newCascadeId);
      assert.deepEqual(turboStartAnnotCall.body.cascadeIds, [newCascadeId]);
      assert.equal(turboStartAnnotCall.body.mergeAnnotations, true);
      assert.equal(turboStartAnnotCall.body.annotations.permissionPreset, 'AGENT_PERMISSION_PRESET_TURBO');

      // Direct permission PATCH syncs to Desktop via UpdateConversationAnnotations
      const badPerm = await apiJson(`/api/conversations/${cascadeId}/permission`, {
        method: 'PATCH',
        body: JSON.stringify({ permissionMode: 'invalid' }),
      });
      assert.equal(badPerm.status, 400);

      const patchPerm = await apiJson(`/api/conversations/${cascadeId}/permission`, {
        method: 'PATCH',
        body: JSON.stringify({ permissionMode: 'turbo' }),
      });
      assert.equal(patchPerm.status, 200);
      assert.equal(patchPerm.data.permissionMode, 'turbo');
      assert.equal(patchPerm.data.permissionPreset, 'AGENT_PERMISSION_PRESET_TURBO');
      assert.equal(ls.annotationsById[cascadeId].permissionPreset, 'AGENT_PERMISSION_PRESET_TURBO');
      const convsAfterPatch = await apiJson('/api/conversations');
      assert.equal(convsAfterPatch.data.trajectorySummaries[cascadeId].permissionMode, 'turbo');

      // GET /api/conversations/:id/permission returns annotation first, then falls back to ExecutorMetadata
      const permFromAnnot = await apiJson(`/api/conversations/${cascadeId}/permission`);
      assert.equal(permFromAnnot.status, 200);
      assert.equal(permFromAnnot.data.permissionMode, 'turbo');
      assert.equal(permFromAnnot.data.source, 'annotations.permissionPreset');

      ls.annotationsById[cascadeId] = {};
      ls.globalPreset = 'AGENT_PERMISSION_PRESET_TURBO';
      ls.userInfoPreset = 'AGENT_PERMISSION_PRESET_TURBO';
      ls.executorPreset = 'AGENT_PERMISSION_PRESET_AUTO';
      ls.executorModel = 'gemini-4-neon-high';
      const permFromExec = await apiJson(`/api/conversations/${cascadeId}/permission`);
      assert.equal(permFromExec.status, 200);
      assert.equal(permFromExec.data.permissionMode, 'auto');
      assert.equal(permFromExec.data.effectivePermissionMode, 'auto');
      assert.equal(permFromExec.data.defaultPermissionMode, 'turbo');
      assert.equal(permFromExec.data.source, 'executorMetadata.cascadeConfig');
      assert.equal(permFromExec.data.model, 'gemini-4-neon-high');
      assert.equal(permFromExec.data.modelSource, 'executorMetadata.cascadeConfig');

      ls.executorModel = 'MODEL_PLACEHOLDER_M532';
      ls.executorExecutionModel = 'MODEL_PLACEHOLDER_M556';
      const permOrchExec = await apiJson(`/api/conversations/${cascadeId}/permission`);
      assert.equal(permOrchExec.status, 200);
      assert.equal(permOrchExec.data.model, 'orchestrator:MODEL_PLACEHOLDER_M532');
      ls.executorModel = '';
      ls.executorExecutionModel = '';
      ls.executorPreset = '';
      ls.globalPreset = 'AGENT_PERMISSION_PRESET_AUTO';
      ls.userInfoPreset = 'AGENT_PERMISSION_PRESET_AUTO';

      const reviewMsg = await apiJson(`/api/conversations/${newCascadeId}/messages`, {
        method: 'POST',
        body: JSON.stringify({ items: [{ type: 'text', text: '沙箱检查' }], permissionMode: 'review' }),
      });
      assert.equal(reviewMsg.status, 200);
      const reviewCall = calls.filter((c) => c.method === 'SendUserCascadeMessage').at(-1);
      assert.equal(reviewCall.body.metadata.allowFileAccess, undefined);
      assert.deepEqual(reviewCall.body.cascadeConfig.plannerConfig.toolConfig.permissionConfig, {
        permissionsV2: true,
        effectivePermissionPreset: 'AGENT_PERMISSION_PRESET_REQUEST_REVIEW',
      });
      assert.equal(reviewCall.body.cascadeConfig.plannerConfig.toolConfig.runCommand.enableTerminalSandbox, true);
      assert.equal(
        reviewCall.body.cascadeConfig.plannerConfig.toolConfig.runCommand.autoCommandConfig.autoExecutionPolicy,
        'CASCADE_COMMANDS_AUTO_EXECUTION_PROCEED_IN_SANDBOX'
      );
      assert.equal(
        reviewCall.body.cascadeConfig.plannerConfig.toolConfig.notifyUser.artifactReviewMode,
        'ARTIFACT_REVIEW_MODE_ALWAYS'
      );
      assert.equal(ls.annotationsById[newCascadeId].permissionPreset, 'AGENT_PERMISSION_PRESET_REQUEST_REVIEW');

      const autoMsg = await apiJson(`/api/conversations/${newCascadeId}/messages`, {
        method: 'POST',
        body: JSON.stringify({ items: [{ type: 'text', text: '自动检查' }], permissionMode: 'auto' }),
      });
      assert.equal(autoMsg.status, 200);
      const autoCall = calls.filter((c) => c.method === 'SendUserCascadeMessage').at(-1);
      assert.equal(autoCall.body.metadata.allowFileAccess, undefined);
      assert.deepEqual(autoCall.body.cascadeConfig.plannerConfig.toolConfig.permissionConfig, {
        permissionsV2: true,
        effectivePermissionPreset: 'AGENT_PERMISSION_PRESET_AUTO',
      });
      assert.equal(autoCall.body.cascadeConfig.plannerConfig.toolConfig.runCommand.enableTerminalSandbox, true);
      assert.equal(
        autoCall.body.cascadeConfig.plannerConfig.toolConfig.runCommand.autoCommandConfig.autoExecutionPolicy,
        'CASCADE_COMMANDS_AUTO_EXECUTION_AUTO'
      );
      assert.equal(
        autoCall.body.cascadeConfig.plannerConfig.toolConfig.notifyUser.artifactReviewMode,
        'ARTIFACT_REVIEW_MODE_AUTO'
      );
      assert.equal(ls.annotationsById[newCascadeId].permissionPreset, 'AGENT_PERMISSION_PRESET_AUTO');

      const turboMsg = await apiJson(`/api/conversations/${newCascadeId}/messages`, {
        method: 'POST',
        body: JSON.stringify({ items: [{ type: 'text', text: '极速执行' }], permissionMode: 'turbo' }),
      });
      assert.equal(turboMsg.status, 200);
      const turboMsgCall = calls.filter((c) => c.method === 'SendUserCascadeMessage').at(-1);
      assert.equal(turboMsgCall.body.metadata.allowFileAccess, true);
      assert.equal(turboMsgCall.body.metadata.allWorkspaceTrustGranted, true);
      assert.deepEqual(turboMsgCall.body.cascadeConfig.plannerConfig.toolConfig.permissionConfig, {
        permissionsV2: true,
        effectivePermissionPreset: 'AGENT_PERMISSION_PRESET_TURBO',
      });
      assert.equal(turboMsgCall.body.cascadeConfig.plannerConfig.toolConfig.runCommand.enableTerminalSandbox, false);
      assert.equal(
        turboMsgCall.body.cascadeConfig.plannerConfig.toolConfig.runCommand.autoCommandConfig.autoExecutionPolicy,
        'CASCADE_COMMANDS_AUTO_EXECUTION_EAGER'
      );
      assert.equal(
        turboMsgCall.body.cascadeConfig.plannerConfig.toolConfig.notifyUser.artifactReviewMode,
        'ARTIFACT_REVIEW_MODE_TURBO'
      );
      assert.equal(ls.annotationsById[newCascadeId].permissionPreset, 'AGENT_PERMISSION_PRESET_TURBO');

      assert.equal((await apiJson(`/api/conversations/${newCascadeId}`, { method: 'DELETE' })).status, 200);
      assert.equal(calls.some((c) => c.method === 'DeleteCascadeTrajectory' && c.body.cascadeId === newCascadeId), true);

      ls.steps.push({
        type: 'CORTEX_STEP_TYPE_RUN_COMMAND',
        status: 'CORTEX_STEP_STATUS_WAITING',
        metadata: { sourceTrajectoryStepInfo: { trajectoryId: 'traj-1', stepIndex: ls.steps.length } },
        runCommand: { proposedCommandLine: 'npm test', cwd: '/tmp/demo-app' },
      });
      const ws = new WebSocket(
        `ws://127.0.0.1:${started.port}/api/conversations/${cascadeId}/ws?session=${encodeURIComponent(pairData.sessionToken)}`
      );
      const got = [];
      const waitMsg = (pred, timeoutMs = 4000) =>
        new Promise((resolve, reject) => {
          const hit = got.find(pred);
          if (hit) return resolve(hit);
          const timer = setTimeout(() => reject(new Error('ls stream ws timeout')), timeoutMs);
          const onMsg = () => {
            const found = got.find(pred);
            if (found) {
              clearTimeout(timer);
              ws.removeEventListener('message', onMsg);
              resolve(found);
            }
          };
          ws.addEventListener('message', onMsg);
        });
      ws.addEventListener('message', (ev) => {
        try {
          got.push(JSON.parse(String(ev.data)));
        } catch {}
      });

      await new Promise((resolve, reject) => {
        ws.addEventListener('open', resolve, { once: true });
        ws.addEventListener('error', reject, { once: true });
      });
      ws.send(JSON.stringify({ type: 'sync', fromOffset: ls.steps.length - 1 }));
      ws.send(
        JSON.stringify({
          type: 'presence',
          clientId: 'ws-presence-client',
          visible: true,
          activeId: cascadeId,
          viewingActive: true,
          stepCount: ls.steps.length,
        })
      );
      const ready = await waitMsg((m) => m.type === 'ready');
      assert.equal(ready.stepCount, ls.steps.length);
      assert.equal(ready.running, false);
      const wsPresence = hub.notifications.presenceMap.get('ws-presence-client');
      assert.equal(wsPresence?.visible, true);
      assert.equal(wsPresence?.activeId, cascadeId);
      assert.equal(wsPresence?.viewingActive, true);
      assert.equal(wsPresence?.deviceId, pairData.device.id);
      const delta = await waitMsg(
        (m) => m.type === 'steps' && m.steps.some((s) => s.status === 'CORTEX_STEP_STATUS_WAITING')
      );
      assert.equal(delta.steps.at(-1).runCommand.proposedCommandLine, 'npm test');

      ls.status = 'CASCADE_RUN_STATUS_RUNNING';
      await waitMsg((m) => m.type === 'status' && m.running === true, 5000);
      assert.equal(hub.getPanelState().devices.find((d) => d.id === pairData.device.id)?.online, true);

      // Finalize output and transition back to IDLE: WS must flush final DONE step and emit status running=false
      const finalStepIdx = ls.steps.length;
      ls.steps.push({
        type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
        status: 'CORTEX_STEP_STATUS_GENERATING',
        plannerResponse: { response: '正在输出' },
      });
      await waitMsg(
        (m) =>
          m.type === 'steps' &&
          m.steps.some((s) => s.status === 'CORTEX_STEP_STATUS_GENERATING' && s.plannerResponse?.response === '正在输出'),
        3000
      );
      ls.steps[finalStepIdx] = {
        type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
        status: 'CORTEX_STEP_STATUS_DONE',
        plannerResponse: { response: '输出完成', modifiedResponse: '输出完成' },
      };
      ls.status = 'CASCADE_RUN_STATUS_IDLE';
      await waitMsg(
        (m) =>
          m.type === 'steps' &&
          m.steps.some((s) => s.status === 'CORTEX_STEP_STATUS_DONE' && s.plannerResponse?.modifiedResponse === '输出完成'),
        3000
      );
      await waitMsg((m) => m.type === 'status' && m.running === false, 3000);

      const legacyWsRejected = await new Promise((resolve) => {
        const bw = new WebSocket(
          `ws://127.0.0.1:${started.port}/ws?session=${encodeURIComponent(pairData.sessionToken)}`
        );
        bw.addEventListener('open', () => resolve(false));
        bw.addEventListener('error', () => resolve(true));
        bw.addEventListener('close', () => resolve(true));
      });
      assert.equal(legacyWsRejected, true);

      const badWsRejected = await new Promise((resolve) => {
        const bw = new WebSocket(
          `ws://127.0.0.1:${started.port}/other?session=${encodeURIComponent(pairData.sessionToken)}`
        );
        bw.addEventListener('open', () => resolve(false));
        bw.addEventListener('error', () => resolve(true));
        bw.addEventListener('close', () => resolve(true));
      });
      assert.equal(badWsRejected, true);

      // Verify Fork, Feedback, Revert-Preview & Revert APIs
      const forkRes = await fetch(`${base}/api/conversations/${cascadeId}/fork`, {
        method: 'POST',
        headers: { Cookie: cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ stepIndex: 1, sourceWorkspaceUris: ['file:///tmp/demo-app'] }),
      });
      assert.equal(forkRes.status, 200);
      const forkData = await forkRes.json();
      assert.equal(forkData.newCascadeId, '44444444-0000-0000-0000-000000000000');
      assert.equal(calls.find((c) => c.method === 'ForkConversation')?.body?.forkAtStepIndex, 1);

      const fbRes = await fetch(`${base}/api/conversations/${cascadeId}/feedback`, {
        method: 'POST',
        headers: { Cookie: cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ stepIndex: 1, rating: 'up', messageId: 'msg-1' }),
      });
      assert.equal(fbRes.status, 200);
      const fbData = await fbRes.json();
      assert.equal(fbData.ok, true);
      assert.equal(
        calls.find((c) => c.method === 'RecordInteractiveCascadeFeedback')?.body?.acknowledgementType,
        'ACKNOWLEDGEMENT_TYPE_ACCEPT'
      );
      assert.equal(calls.find((c) => c.method === 'RecordChatFeedback')?.body?.feedback, 'FEEDBACK_TYPE_ACCEPT');

      const previewRes = await fetch(`${base}/api/conversations/${cascadeId}/revert-preview`, {
        method: 'POST',
        headers: { Cookie: cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ stepIndex: 0 }),
      });
      assert.equal(previewRes.status, 200);
      const previewData = await previewRes.json();
      assert.equal(previewData.codeEditPreviews?.length, 1);

      const revRes = await fetch(`${base}/api/conversations/${cascadeId}/revert`, {
        method: 'POST',
        headers: { Cookie: cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ stepIndex: 1 }),
      });
      assert.equal(revRes.status, 200);
      const revData = await revRes.json();
      assert.deepEqual(revData.metadata?.revertedUris, ['file:///tmp/demo-app/a.ts']);
      assert.equal(calls.find((c) => c.method === 'RevertToCascadeStep')?.body?.stepIndex, 1);

      // Reverting before step 0 uses stepIndex: -1 (matches Antigravity Desktop / LS contract)
      const revInvalidRes = await fetch(`${base}/api/conversations/${cascadeId}/revert`, {
        method: 'POST',
        headers: { Cookie: cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ stepIndex: -2 }),
      });
      assert.equal(revInvalidRes.status, 400);

      const previewFirstRes = await fetch(`${base}/api/conversations/${cascadeId}/revert-preview`, {
        method: 'POST',
        headers: { Cookie: cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ stepIndex: -1 }),
      });
      assert.equal(previewFirstRes.status, 200);

      const revFirstRes = await fetch(`${base}/api/conversations/${cascadeId}/revert`, {
        method: 'POST',
        headers: { Cookie: cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ stepIndex: -1 }),
      });
      assert.equal(revFirstRes.status, 200);
      assert.equal(calls.filter((c) => c.method === 'RevertToCascadeStep').at(-1)?.body?.stepIndex, -1);
      assert.equal(ls.steps.length, 0);

      const emptyTailRes = await apiJson(`/api/conversations/${cascadeId}/steps?offset=0&tail=100`);
      assert.equal(emptyTailRes.status, 200);
      assert.deepEqual(emptyTailRes.data.steps, []);
      assert.equal(emptyTailRes.data.offset, 0);
      assert.equal(emptyTailRes.data.stepCount, 0);

      const closeP = new Promise((resolve) => ws.addEventListener('close', resolve, { once: true }));
      hub.revokeDevice(pairData.device.id);
      await closeP;
    } finally {
      await hub.destroy();
      for (const s of mockSockets) s.destroy();
      if (mockLanguageServer.listening) {
        mockLanguageServer.closeAllConnections?.();
        await new Promise((r) => mockLanguageServer.close(r));
      }
      rmSync(dataDir, { recursive: true, force: true });
      rmSync(appData, { recursive: true, force: true });
    }
  });

  await test('Session persistence across sidecar restart: SameSite=Lax cookie, /__aglr/auth/restore fallback & revocation', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'aglr-persist-data-'));
    const appData = mkdtempSync(join(tmpdir(), 'aglr-persist-brain-'));
    let hub1 = null;
    let hub2 = null;
    try {
      hub1 = createRemoteHub({
        dataDir,
        appDataDir: appData,
        lsOptions: { daemonDirs: [], processScan: false },
        listenHost: '127.0.0.1',
        portOverride: 0,
      });
      const s1 = await hub1.startLanServer();
      assert.equal(s1.ok, true);
      const base1 = `http://127.0.0.1:${s1.port}`;
      const token = hub1.getPanelState().lan.pairUrl.split('#')[1];

      const pairRes = await fetch(`${base1}/__aglr/auth/exchange`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 Chrome/126.0 Mobile Safari/537.36 EdgA/126.0',
        },
        body: JSON.stringify({ token, deviceModel: 'Pixel 8' }),
      });
      assert.equal(pairRes.status, 200);
      const setCookie = pairRes.headers.get('set-cookie') || '';
      assert.ok(setCookie.includes('aglr_session='));
      assert.ok(setCookie.includes('HttpOnly'));
      assert.ok(setCookie.includes('SameSite=Lax'));
      assert.ok(setCookie.includes('Expires='));
      const pairData = await pairRes.json();
      assert.equal(pairData.device.name, 'Pixel 8 · Edge');
      hub1.renameDevice(pairData.device.id, '主力机 · Pixel 8');
      assert.equal(hub1.getPanelState().devices[0].name, '主力机 · Pixel 8');
      const cookie = `aglr_session=${encodeURIComponent(pairData.sessionToken)}`;

      // Verify cookieOnly=1 distinguishes cookie auth from Bearer-only auth
      const meCookie = await (await fetch(`${base1}/__aglr/auth/me?cookieOnly=1`, { headers: { Cookie: cookie } })).json();
      assert.equal(meCookie.authenticated, true);
      assert.equal(meCookie.via, 'cookie');
      const meBearerWithCookieOnly = await (
        await fetch(`${base1}/__aglr/auth/me?cookieOnly=1`, {
          headers: { Authorization: `Bearer ${pairData.sessionToken}` },
        })
      ).json();
      assert.equal(meBearerWithCookieOnly.authenticated, false);

      // Simulate Antigravity quit & reopen: destroy hub1 and start hub2 on the same dataDir
      await hub1.destroy();
      hub1 = null;

      hub2 = createRemoteHub({
        dataDir,
        appDataDir: appData,
        lsOptions: { daemonDirs: [], processScan: false },
        listenHost: '127.0.0.1',
        portOverride: 0,
      });
      const s2 = await hub2.startLanServer();
      assert.equal(s2.ok, true);
      const base2 = `http://127.0.0.1:${s2.port}`;
      assert.equal(hub2.getPanelState().devices[0].name, '主力机 · Pixel 8');

      // 1. Existing cookie authenticates GET / immediately after restart
      const homeCookie = await fetch(`${base2}/`, { headers: { Cookie: cookie } });
      assert.equal(homeCookie.status, 200);
      assert.ok((await homeCookie.text()).includes('Antigravity LAN · 实时远控'));

      // 2. Cookie dropped by mobile WebView -> POST /__aglr/auth/restore re-issues Set-Cookie
      const restoreRes = await fetch(`${base2}/__aglr/auth/restore`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionToken: pairData.sessionToken }),
      });
      assert.equal(restoreRes.status, 200);
      const restoreCookie = restoreRes.headers.get('set-cookie') || '';
      assert.ok(restoreCookie.includes('aglr_session='));
      assert.ok(restoreCookie.includes('SameSite=Lax'));
      assert.ok(restoreCookie.includes('Expires='));
      const restoreData = await restoreRes.json();
      assert.equal(restoreData.ok, true);
      assert.equal(restoreData.device.id, pairData.device.id);
      assert.ok(restoreData.sessionToken.startsWith('aglr.'));

      // 3. Query fallback GET /?session=<token> serves app.html and also sets cookie
      const queryHome = await fetch(`${base2}/?session=${encodeURIComponent(restoreData.sessionToken)}`);
      assert.equal(queryHome.status, 200);
      assert.ok((queryHome.headers.get('set-cookie') || '').includes('SameSite=Lax'));
      assert.ok((await queryHome.text()).includes('Antigravity LAN · 实时远控'));

      // 4. Pairing page includes auto-restore logic & EN copy
      const pairPageHtml = await (await fetch(`${base2}/__aglr/pair`)).text();
      assert.ok(pairPageHtml.includes('/__aglr/auth/restore'));
      assert.ok(pairPageHtml.includes('aglr_session_token'));

      // 5. Revoking device immediately invalidates restore & cookie
      hub2.revokeDevice(pairData.device.id);
      const revokedRestore = await fetch(`${base2}/__aglr/auth/restore`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionToken: restoreData.sessionToken }),
      });
      assert.equal(revokedRestore.status, 401);
      assert.ok((revokedRestore.headers.get('set-cookie') || '').includes('Max-Age=0'));
    } finally {
      if (hub1) await hub1.destroy();
      if (hub2) await hub2.destroy();
      rmSync(dataDir, { recursive: true, force: true });
      rmSync(appData, { recursive: true, force: true });
    }
  });

  await test('End-to-end project creation via ConversationService/CreateConversation over HTTP preserves Desktop project binding', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'aglr-proj-data-'));
    const appData = mkdtempSync(join(tmpdir(), 'aglr-proj-brain-'));
    const calls = [];
    const mockSockets = new Set();

    const mockServer = createServer((req, res) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf-8')) : {};
        calls.push({
          url: req.url,
          body,
          connectVersion: req.headers['connect-protocol-version'],
          agCsrf: req.headers['x-antigravity-csrf-token'],
        });
        const reply = (status, data) => {
          res.writeHead(status, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(data));
        };

        if (req.url === '/product.v1.ConversationService/CreateConversation') {
          return reply(200, {
            conversation: {
              id: 'proj-conv-123',
              metadata: { projectId: body.projectId || 'outside-of-project' },
            },
          });
        }
        const method = req.url.split('/').pop();
        switch (method) {
          case 'GetWorkspaceInfos':
            return reply(200, { homeDirPath: '/Users/demo', workspaceInfos: [] });
          case 'ListProjects':
            return reply(200, { projectIds: ['proj-codex', 'proj-ag', 'outside-of-project'] });
          case 'ReadProjects':
            return reply(200, {
              projects: [
                {
                  id: 'proj-codex',
                  name: 'codex-romete-mobile',
                  projectResources: {
                    resources: [
                      { folderUri: 'file:///Volumes/dev/codex-romete-mobile' },
                      { gitFolder: { folderUri: 'file:///Volumes/dev/antigravity-remote-mobile' } },
                    ],
                  },
                },
                {
                  id: 'proj-ag',
                  name: 'antigravity-remote-mobile',
                  projectResources: {
                    resources: [{ folderUri: 'file:///Volumes/dev/antigravity-remote-mobile' }],
                  },
                },
                { id: 'outside-of-project', name: 'Outside of Project' },
              ],
            });
          case 'GetAllCascadeTrajectories':
            return reply(200, { trajectorySummaries: {} });
          case 'UpdateConversationAnnotations':
            return reply(200, {});
          default:
            return reply(404, { code: 'not_found', message: `unknown ${req.url}` });
        }
      });
    });
    mockServer.on('connection', (s) => {
      mockSockets.add(s);
      s.on('close', () => mockSockets.delete(s));
    });

    await new Promise((r) => mockServer.listen(0, '127.0.0.1', r));
    const lsPort = mockServer.address().port;

    const hub = createRemoteHub({
      dataDir,
      appDataDir: appData,
      homeDir: appData,
      lsAddress: `127.0.0.1:${lsPort}`,
      csrfToken: 'proj-csrf',
      lsOptions: { daemonDirs: [], processScan: false },
      syncManifestLocale: false,
      listenHost: '127.0.0.1',
      portOverride: 0,
    });

    try {
      const started = await hub.startLanServer();
      const base = `http://127.0.0.1:${started.port}`;
      const token = hub.getPanelState().lan.pairUrl.split('#')[1];
      const pairData = await (
        await fetch(`${base}/__aglr/auth/exchange`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token }),
        })
      ).json();
      const headers = {
        Cookie: `aglr_session=${encodeURIComponent(pairData.sessionToken)}`,
        'Content-Type': 'application/json',
      };

      const wsRes = await (await fetch(`${base}/api/workspaces`, { headers })).json();
      assert.equal(wsRes.workspaceInfos.length, 2);
      assert.equal(wsRes.workspaceInfos.find((w) => w.projectId === 'proj-codex')?.workspaceUri, 'file:///Volumes/dev/codex-romete-mobile');

      // Creating with workspaceFolderAbsoluteUri resolves proj-codex and calls ConversationService/CreateConversation
      const createRes = await fetch(`${base}/api/conversations`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          workspaceFolderAbsoluteUri: 'file:///Volumes/dev/codex-romete-mobile',
          permissionMode: 'auto',
          model: 'MODEL_PLACEHOLDER_M532',
        }),
      });
      assert.equal(createRes.status, 201);
      const createData = await createRes.json();
      assert.equal(createData.cascadeId, 'proj-conv-123');
      assert.equal(createData.projectId, 'proj-codex');
      assert.deepEqual(createData.workspaceUris, [
        'file:///Volumes/dev/codex-romete-mobile',
        'file:///Volumes/dev/antigravity-remote-mobile',
      ]);

      const csCall = calls.find((c) => c.url === '/product.v1.ConversationService/CreateConversation');
      assert.ok(csCall);
      assert.equal(csCall.connectVersion, '1');
      assert.equal(csCall.agCsrf, 'proj-csrf');
      assert.deepEqual(csCall.body, { projectId: 'proj-codex', model: 'MODEL_PLACEHOLDER_M532' });
      assert.equal(calls.some((c) => c.url.endsWith('/StartCascade')), false);
    } finally {
      await hub.destroy();
      for (const s of mockSockets) s.destroy();
      if (mockServer.listening) {
        mockServer.closeAllConnections?.();
        await new Promise((r) => mockServer.close(r));
      }
      rmSync(dataDir, { recursive: true, force: true });
      rmSync(appData, { recursive: true, force: true });
    }
  });
}
