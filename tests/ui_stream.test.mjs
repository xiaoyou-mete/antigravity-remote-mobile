/**
 * Frontend unit tests for streaming Markdown, WS delta overlap merging,
 * live `plannerResponse.response` tokens, Desktop-parity turn `work_group`
 * folding, bottom-of-turn `file_changes` LCS & full-file hunk diff collapsing,
 * and sidebar conversation visibility & project grouping.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

import { loadFrontendInVm, test } from './helpers.mjs';

export async function runUiStreamTests() {
  await test('Desktop-parity streaming Markdown & timeline blocks: nested list code fences, live response field, WS overlap merge & step grouping', () => {
    const sandbox = loadFrontendInVm();
    const renderMarkdown = sandbox.window.renderMarkdown;
    const {
      mergeWsStepsDelta,
      extractPlannerContent,
      buildStreamBlocks,
      computeLineDiff,
      extractFileChangeFromStep,
      isVisibleConversation,
      groupConversations,
    } = sandbox.window.__AGLR_STREAM_UTILS;

    // 1. Official Remote Control screenshot scenario: ordered list with indented bash block inside item 2 + streaming item 3
    const streamingListMd = [
      '### 方法 1：在 Mac 上用 `tcpdump` 抓手机 IP 的包',
      '',
      '1. 先在手机的 Wi-Fi 详情里看一眼局域网 IP（比如 `192.168.1.50`）。',
      '2. 在 Mac 终端里执行（`en0` 通常是 Wi-Fi 网卡）：',
      '   ```bash',
      '   sudo tcpdump -i en0 -n host 192.168.1.50',
      '   ```',
      '3. 然后在手机上**切换几个历史会话、或者发一条',
    ].join('\n');
    const html = renderMarkdown(streamingListMd, { streaming: true });
    assert.equal((html.match(/<ol\b/g) || []).length, 1);
    assert.equal((html.match(/<li\b/g) || []).length, 3);
    assert.ok(html.includes('class="code-block"'));
    assert.ok(html.includes('<span class="hl-k">sudo</span>'));
    assert.ok(html.includes('<span class="hl-fl">-i</span>'));

    const unclosedHtml = renderMarkdown(
      '> [!NOTE] 查看 [app.js](file:///Volumes/proj/app.js#L10-L20)\n\n```js\nconst x = "<script>alert(1)</script>";',
      { streaming: true }
    );
    assert.ok(unclosedHtml.includes('class="code-block is-streaming"'));
    assert.ok(unclosedHtml.includes('class="md-alert note"'));
    assert.ok(unclosedHtml.includes('class="md-file-chip"'));
    assert.ok(unclosedHtml.includes(':10-20'));
    assert.ok(!unclosedHtml.includes('<script>'));

    // 2. WebSocket overlap merge when ACTIVE_OVERLAP (20) reaches earlier than baseOffset
    const shortWindow = [{ id: 's105' }, { id: 's106' }, { id: 's107' }];
    const overlapped = Array.from({ length: 18 }, (_, i) => ({ id: `s${90 + i}`, updated: true }));
    const merged = mergeWsStepsDelta(shortWindow, 105, 108, 90, overlapped);
    assert.equal(merged.applied, true);
    assert.equal(merged.baseOffset, 90);
    assert.equal(merged.endOffset, 108);
    assert.equal(merged.steps.length, 18);
    assert.equal(merged.steps[17].id, 's107');
    assert.equal(merged.steps[17].updated, true);

    // 3. plannerResponse.response live token streaming before modifiedResponse is finalized
    const liveContent = extractPlannerContent(
      {
        type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
        status: 'CORTEX_STEP_STATUS_GENERATING',
        plannerResponse: {
          response: '正在流式生成中…',
          modifiedResponse: '',
          thinking: '分析中',
          thinkingDuration: '1.84s',
        },
      },
      true
    );
    assert.equal(liveContent.body, '正在流式生成中…');
    assert.equal(liveContent.duration, '1.8s');
    assert.equal(liveContent.isGenerating, true);

    // 4. Turn-level Desktop folding & bottom file_changes aggregation
    const turnSteps = [
      { type: 'CORTEX_STEP_TYPE_USER_INPUT', userInput: { items: [{ text: '优化流式渲染' }] } },
      {
        type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
        status: 'CORTEX_STEP_STATUS_DONE',
        metadata: { createdAt: '2026-12-28T13:00:00Z' },
        plannerResponse: {
          thinking: '先读取现有渲染逻辑',
          thinkingDuration: '1.2s',
          toolCalls: [
            { name: 'update_focus', argumentsJson: JSON.stringify({ focus: 'Inspecting streaming renderer' }) },
            {
              name: 'update_steps',
              argumentsJson: JSON.stringify({
                steps: [
                  { title: '升级 Markdown 渲染', status: 'done' },
                  { title: '增量 DOM 更新', status: 'in_progress' },
                ],
              }),
            },
          ],
        },
      },
      { type: 'CORTEX_STEP_TYPE_VIEW_FILE', viewFile: { absolutePathUri: 'file:///proj/app.js', startLine: 1, endLine: 200 } },
      {
        type: 'CORTEX_STEP_TYPE_CODE_ACTION',
        codeAction: {
          description: '第一处修改',
          actionResult: {
            edit: {
              absoluteUri: 'file:///proj/app.js',
              diff: {
                unifiedDiff: {
                  lines: [
                    { type: 'UNIFIED_DIFF_LINE_TYPE_INSERT', text: 'const a = 1;' },
                    { type: 'UNIFIED_DIFF_LINE_TYPE_DELETE', text: 'var a = 0;' },
                  ],
                },
              },
            },
          },
        },
      },
      {
        type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
        status: 'CORTEX_STEP_STATUS_DONE',
        plannerResponse: { modifiedResponse: '已完成第一步，继续处理样式…' },
      },
      { type: 'CORTEX_STEP_TYPE_GREP_SEARCH', grepSearch: { query: 'renderStream', results: [{}, {}], searchPathUri: 'file:///proj/mobile' } },
      { type: 'CORTEX_STEP_TYPE_RUN_COMMAND', status: 'CORTEX_STEP_STATUS_DONE', runCommand: { commandLine: 'npm test', commandId: 'c1', exitCode: 0 } },
      { type: 'CORTEX_STEP_TYPE_COMMAND_STATUS', commandStatus: { commandId: 'c1', status: 'CORTEX_STEP_STATUS_DONE', combined: 'PASS 1/2\n' } },
      {
        type: 'CORTEX_STEP_TYPE_CODE_ACTION',
        codeAction: {
          description: '第二处修改',
          actionResult: {
            edit: {
              absoluteUri: 'file:///proj/app.js',
              diff: {
                unifiedDiff: {
                  lines: [{ type: 'UNIFIED_DIFF_LINE_TYPE_INSERT', text: 'const b = 2;' }],
                },
              },
            },
          },
        },
      },
      {
        type: 'CORTEX_STEP_TYPE_CODE_ACTION',
        codeAction: {
          description: '更新样式',
          actionResult: {
            edit: {
              absoluteUri: 'file:///proj/mobile.css',
              createFile: true,
              diff: {
                unifiedDiff: {
                  lines: [{ type: 'UNIFIED_DIFF_LINE_TYPE_INSERT', text: '.ok { color: green; }' }],
                },
              },
            },
          },
        },
      },
    ];

    const midBuilt = buildStreamBlocks(turnSteps, 10, { running: true, respondedKeys: new Set() });
    assert.equal(midBuilt.activeFocus, 'Inspecting streaming renderer');
    // While the turn is still running, bottom file_changes stays hidden until completion
    assert.deepEqual(
      Array.from(midBuilt.blocks, (b) => b.kind),
      ['user', 'checklist', 'work_group', 'assistant']
    );
    const midChk = midBuilt.blocks.find((b) => b.kind === 'checklist');
    assert.equal(midChk.doneCount, 1);
    assert.equal(midChk.totalCount, 2);
    assert.equal(midChk.isActive, true);
    const midWork = midBuilt.blocks.find((b) => b.kind === 'work_group');
    assert.equal(midWork.primary, 'Inspecting streaming renderer');
    assert.equal('checklistSteps' in midWork, false);
    const foldedCmd = midWork.items.find((it) => it.kind === 'command');
    assert.equal(foldedCmd.command, 'npm test');
    assert.equal(foldedCmd.output, 'PASS 1/2\n');

    const withWaitingCmd = turnSteps.concat([
      {
        type: 'CORTEX_STEP_TYPE_RUN_COMMAND',
        status: 'CORTEX_STEP_STATUS_WAITING',
        runCommand: { proposedCommandLine: 'bash install.sh' },
      },
    ]);
    const waitBuilt = buildStreamBlocks(withWaitingCmd, 10, { running: true, respondedKeys: new Set() });
    assert.deepEqual(
      Array.from(waitBuilt.blocks, (b) => b.kind),
      ['user', 'checklist', 'work_group', 'assistant', 'command']
    );

    const completedSteps = turnSteps.concat([
      {
        type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
        status: 'CORTEX_STEP_STATUS_DONE',
        metadata: { completedAt: '2026-12-28T13:00:18Z' },
        plannerResponse: { modifiedResponse: '已完成优化，效果与桌面端一致。', thinking: '最终检查完成', thinkingDuration: '0.9s' },
      },
    ]);
    const doneBuilt = buildStreamBlocks(completedSteps, 10, { running: false, respondedKeys: new Set() });
    assert.deepEqual(
      Array.from(doneBuilt.blocks, (b) => b.kind),
      ['user', 'checklist', 'work_group', 'assistant', 'file_changes']
    );
    const doneWork = doneBuilt.blocks[2];
    assert.ok(doneWork.primary.includes('已思考并执行'));
    assert.equal(doneWork.badge, '18s');
    assert.ok(doneWork.items.some((it) => it.kind === 'note' && it.body.includes('已完成第一步')));
    assert.equal(doneBuilt.blocks[3].body, '已完成优化，效果与桌面端一致。');
    assert.equal(doneBuilt.blocks[3].isStreaming, false);

    const fileCard = doneBuilt.blocks[4];
    assert.equal(fileCard.files.length, 2);
    assert.equal(fileCard.files[0].fileName, 'app.js');
    assert.equal(fileCard.files[0].adds, 2);
    assert.equal(fileCard.files[0].dels, 1);
    assert.equal(fileCard.files[1].fileName, 'mobile.css');
    assert.equal(fileCard.files[1].isNew, true);
    assert.equal(fileCard.totalAdds, 3);
    assert.equal(fileCard.totalDels, 1);

    // 5. Fallback LCS diff & toolCall correlation
    const lcsDiff = computeLineDiff('line1\noldLine\nline3', 'line1\nnewLineA\nnewLineB\nline3');
    assert.equal(lcsDiff.filter((l) => l.type === 'UNIFIED_DIFF_LINE_TYPE_UNCHANGED').length, 2);
    assert.equal(lcsDiff.filter((l) => l.type === 'UNIFIED_DIFF_LINE_TYPE_DELETE').length, 1);
    assert.equal(lcsDiff.filter((l) => l.type === 'UNIFIED_DIFF_LINE_TYPE_INSERT').length, 2);

    const fallbackTurn = [
      { type: 'CORTEX_STEP_TYPE_USER_INPUT', userInput: { items: [{ text: '修改配置文件' }] } },
      {
        type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
        plannerResponse: {
          toolCalls: [
            {
              id: 'tc-edit-1',
              name: 'edit_file',
              argumentsJson: JSON.stringify({
                Path: '/proj/app.js',
                Edits: [{ Target: 'const port = 3000;\nconst ok = true;', Replacement: 'const port = 8787;\nconst ok = true;' }],
              }),
            },
            {
              id: 'tc-write-2',
              name: 'write_file',
              argumentsJson: JSON.stringify({
                Path: '/proj/new.txt',
                Content: 'hello\nworld',
              }),
            },
          ],
        },
      },
      {
        type: 'CORTEX_STEP_TYPE_CODE_ACTION',
        metadata: { toolCall: { id: 'tc-edit-1', name: 'edit_file' } },
        codeAction: { actionResult: { edit: { absoluteUri: 'file:///proj/app.js' } } },
      },
      {
        type: 'CORTEX_STEP_TYPE_GENERIC',
        metadata: { toolCall: { id: 'tc-write-2', name: 'write_file' } },
        generic: {},
      },
      {
        type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
        plannerResponse: { modifiedResponse: '已更新完毕' },
      },
    ];
    const fbBuilt = buildStreamBlocks(fallbackTurn, 0, { running: false, respondedKeys: new Set() });
    const fbFiles = fbBuilt.blocks.find((b) => b.kind === 'file_changes');
    assert.ok(fbFiles);
    assert.equal(fbFiles.files.length, 2);
    assert.equal(fbFiles.files[0].fileName, 'app.js');
    assert.equal(fbFiles.files[0].adds, 1);
    assert.equal(fbFiles.files[0].dels, 1);
    assert.ok(fbFiles.files[0].diffLines.some((l) => l.type === 'UNIFIED_DIFF_LINE_TYPE_INSERT' && l.text.includes('8787')));
    assert.equal(fbFiles.files[1].fileName, 'new.txt');
    assert.equal(fbFiles.files[1].isNew, true);
    assert.equal(fbFiles.files[1].adds, 2);

    const rawPatchFc = extractFileChangeFromStep({
      type: 'CORTEX_STEP_TYPE_CODE_ACTION',
      codeAction: {
        actionResult: {
          edit: {
            absoluteUri: 'file:///proj/patch.js',
            diff: { unifiedDiff: '@@ -1,2 +1,2 @@\n-old()\n+new()\n keep()' },
          },
        },
      },
    });
    assert.equal(rawPatchFc.diffLines.length, 4);
    assert.equal(rawPatchFc.diffLines[1].type, 'UNIFIED_DIFF_LINE_TYPE_DELETE');
    assert.equal(rawPatchFc.diffLines[2].type, 'UNIFIED_DIFF_LINE_TYPE_INSERT');

    // 6. Full-file unifiedDiff.lines collapse to compact hunks with real line numbers
    const fullFileLines = [];
    for (let ln = 1; ln <= 1550; ln++) {
      fullFileLines.push({ type: 'UNIFIED_DIFF_LINE_TYPE_UNCHANGED', text: `// line ${ln}` });
    }
    fullFileLines.push({ type: 'UNIFIED_DIFF_LINE_TYPE_DELETE', text: 'const oldVal = 1;' });
    fullFileLines.push({ type: 'UNIFIED_DIFF_LINE_TYPE_INSERT', text: 'const newVal = 2;' });
    for (let ln = 1552; ln <= 1560; ln++) {
      fullFileLines.push({ type: 'UNIFIED_DIFF_LINE_TYPE_UNCHANGED', text: `// line ${ln}` });
    }
    const collapsedFc = extractFileChangeFromStep({
      type: 'CORTEX_STEP_TYPE_CODE_ACTION',
      codeAction: {
        actionResult: {
          edit: {
            absoluteUri: 'file:///proj/app.js',
            diff: { unifiedDiff: { lines: fullFileLines } },
          },
        },
      },
    });
    assert.equal(collapsedFc.diffLines[0].type, 'UNIFIED_DIFF_LINE_TYPE_HUNK_HEADER');
    assert.equal(collapsedFc.diffLines[0].text, '@@ -1548,7 +1548,7 @@');
    assert.equal(collapsedFc.diffLines.length, 9);
    assert.equal(collapsedFc.diffLines.some((l) => l.text === '// line 1'), false);
    assert.equal(collapsedFc.diffLines.find((l) => l.type === 'UNIFIED_DIFF_LINE_TYPE_DELETE').oldNo, 1551);
    assert.equal(collapsedFc.diffLines.find((l) => l.type === 'UNIFIED_DIFF_LINE_TYPE_INSERT').newNo, 1551);

    // 7. Sidebar visibility filter & Desktop project grouping
    assert.equal(isVisibleConversation('conv-1', { summary: '正常会话', status: 'CASCADE_RUN_STATUS_IDLE' }), true);
    assert.equal(isVisibleConversation('sub-1', { summary: '', status: 'CASCADE_RUN_STATUS_IDLE' }), false);
    assert.equal(isVisibleConversation('new-1', { summary: '', status: 'CASCADE_RUN_STATUS_RUNNING' }), true);
    assert.equal(isVisibleConversation('open-1', { summary: '', status: 'CASCADE_RUN_STATUS_IDLE' }, 'open-1'), true);
    assert.equal(
      isVisibleConversation('child-1', {
        summary: 'Subagent task',
        status: 'CASCADE_RUN_STATUS_IDLE',
        trajectoryMetadata: { parentConversationId: 'conv-1', rootConversationId: 'conv-1' },
      }),
      false
    );
    assert.equal(isVisibleConversation('arch-1', { summary: 'Archived', archived: true }), false);

    const grouped = groupConversations([
      { id: 'c1', summary: { summary: 'Old misc', lastModifiedTime: '2026-12-29T01:00:00Z' } },
      { id: 'c2', summary: { summary: 'Proj A older', projectName: 'proj-a', lastModifiedTime: '2026-12-28T10:00:00Z' } },
      { id: 'c3', summary: { summary: 'Proj A running', projectName: 'proj-a', status: 'CASCADE_RUN_STATUS_RUNNING', lastModifiedTime: '2026-12-28T09:00:00Z' } },
      { id: 'c4', summary: { summary: 'Proj B latest', workspaces: [{ workspaceFolderAbsoluteUri: 'file:///code/proj-b' }], lastModifiedTime: '2026-12-29T02:00:00Z' } },
      { id: 'c5', summary: { summary: 'Playground chat', workspaces: [{ workspaceFolderAbsoluteUri: 'file:///Users/a/.gemini/antigravity/playground/demo' }], lastModifiedTime: '2026-12-28T12:00:00Z' } },
    ]);
    assert.deepEqual(
      Array.from(grouped, (g) => g.name),
      ['proj-a', 'proj-b', 'Antigravity Playground', '其他会话']
    );
    assert.deepEqual(
      Array.from(grouped[0].items, (c) => c.id),
      ['c3', 'c2']
    );

    // 8. Nested CORTEX_STEP_TYPE_ERROR_MESSAGE objects (e.g. quota exhausted) never render "[object Object]"
    const { extractErrorStepInfo } = sandbox.window.__AGLR_STREAM_UTILS;
    const quotaErrBuilt = buildStreamBlocks(
      [
        {
          type: 'CORTEX_STEP_TYPE_ERROR_MESSAGE',
          errorMessage: {
            shouldShowUser: true,
            error: {
              userErrorMessage: 'You have reached your quota limit for this model. Resets in 3h.',
              shortError: 'RESOURCE_EXHAUSTED',
              fullError: 'rpc error: code = ResourceExhausted desc = quota exceeded',
              errorCode: 429,
            },
          },
        },
        {
          type: 'CORTEX_STEP_TYPE_ERROR_MESSAGE',
          errorMessage: {
            error: {
              details: { nestedReason: 'Model temporarily unavailable' },
            },
          },
        },
      ],
      0,
      { running: false, trajectoryId: 'ddc60d25-9a44-47e9-90f8-77f1c24e4039' }
    );
    const errBlocks = quotaErrBuilt.blocks.filter((b) => b.kind === 'error');
    assert.equal(errBlocks.length, 2);
    assert.equal(errBlocks[0].text, 'You have reached your quota limit for this model. Resets in 3h.');
    assert.equal(errBlocks[0].code, '429');
    assert.equal(errBlocks[0].errorId, 'ddc60d25-9a44-47e9-90f8-77f1c24e4039-0');
    assert.ok(errBlocks[0].detail.includes('ResourceExhausted'));
    assert.equal(errBlocks[1].text, 'Model temporarily unavailable');
    assert.equal(
      extractErrorStepInfo({ error: '{"error":{"message":"Quota exceeded for Gemini"}}' }).text,
      'Quota exceeded for Gemini'
    );

    // 9. Workspace picker options deduplicate trailing slashes / encoding and surface active workspace first
    const { normalizeWorkspaceOptions } = sandbox.window.AGLR.sidebar;
    const wsOpts = normalizeWorkspaceOptions(
      [
        { workspaceUri: 'file:///Volumes/Disk/code/hongguo-desktop' },
        { workspaceUri: 'file:///Volumes/Disk/code/hongguo-desktop/' },
        { workspaceUri: 'file:///Users/apple/.gemini/antigravity/playground/demo' },
        { workspaceUri: 'file:///Volumes/Disk/code/antigravity-remote-mobile' },
      ],
      { workspaces: [{ workspaceFolderAbsoluteUri: 'file:///Volumes/Disk/code/antigravity-remote-mobile' }] }
    );
    assert.equal(wsOpts.length, 3);
    assert.equal(wsOpts[0].name, 'antigravity-remote-mobile');
    assert.equal(wsOpts[0].isCurrent, true);
    assert.equal(wsOpts[1].name, 'hongguo-desktop');
    assert.equal(wsOpts[2].name, 'Antigravity Playground');

    // 10. Composer Add Context payload builder handles image media + text/code file attachments
    const { composeOutgoingPayload } = sandbox.window.AGLR.context;
    const outPayload = composeOutgoingPayload('看看这两份内容', [
      { kind: 'image', name: 'shot.png', mimeType: 'image/png', inlineData: 'AAAA', bytes: 1200 },
      { kind: 'text_file', name: 'config.json', text: '{"ok":true}', bytes: 11 },
    ]);
    assert.equal(outPayload.media.length, 1);
    assert.equal(outPayload.media[0].mimeType, 'image/png');
    assert.equal(outPayload.media[0].description, 'shot.png');
    assert.equal(outPayload.previewMedia[0], 'data:image/png;base64,AAAA');
    assert.ok(outPayload.items[0].text.includes('看看这两份内容'));
    assert.ok(outPayload.items[0].text.includes('[Attached file: config.json]'));
    assert.ok(outPayload.items[0].text.includes('```json'));

    const imageOnlyPayload = composeOutgoingPayload('', [
      { kind: 'image', name: 'only.jpg', mimeType: 'image/jpeg', inlineData: 'BBBB', bytes: 800 },
    ]);
    assert.equal(imageOnlyPayload.media.length, 1);
    assert.equal(imageOnlyPayload.media[0].description, 'only.jpg');
    assert.equal(imageOnlyPayload.items.length, 1);

    // 11. Desktop-sent media (empty inlineData + local .user_uploaded uri + base64 thumbnail) & Markdown local images
    const { extractMediaSources } = sandbox.window.__AGLR_STREAM_UTILS;
    const desktopMedia = extractMediaSources([
      {
        mimeType: 'image/png',
        description: 'screenshot.png',
        inlineData: '',
        uri: '/Users/apple/.gemini/antigravity/brain/conv-1/.user_uploaded/media_123.png',
        thumbnail: '/9j/4AAQSkZJRg==',
      },
      {
        mimeType: 'image/png',
        inlineData: '',
        uri: 'file:///Users/apple/Desktop/my%20shot.png',
        thumbnail: 'iVBORw0KGgo=',
      },
      {
        mimeType: 'image/jpeg',
        inlineData: '',
        thumbnail: '/9j/4AAQthumb==',
      },
      {
        mimeType: 'image/webp',
        inlineData: 'UklGRg==',
      },
      {
        mimeType: 'image/png',
        payload: { case: 'inlineData', value: 'iVBORpayload=' },
      },
      {
        mimeType: 'image/jpeg',
        uri: 'https://example.com/demo.jpg',
      },
    ]);
    assert.equal(desktopMedia.length, 6);
    assert.equal(
      desktopMedia[0].src,
      '/api/media?path=%2FUsers%2Fapple%2F.gemini%2Fantigravity%2Fbrain%2Fconv-1%2F.user_uploaded%2Fmedia_123.png'
    );
    assert.equal(desktopMedia[0].fallbackSrc, 'data:image/jpeg;base64,/9j/4AAQSkZJRg==');
    assert.equal(desktopMedia[0].alt, 'screenshot.png');
    assert.equal(desktopMedia[1].src, '/api/media?uri=file%3A%2F%2F%2FUsers%2Fapple%2FDesktop%2Fmy%2520shot.png');
    assert.equal(desktopMedia[1].fallbackSrc, 'data:image/png;base64,iVBORw0KGgo=');
    assert.equal(desktopMedia[2].src, 'data:image/jpeg;base64,/9j/4AAQthumb==');
    assert.equal(desktopMedia[3].src, 'data:image/webp;base64,UklGRg==');
    assert.equal(desktopMedia[4].src, 'data:image/png;base64,iVBORpayload=');
    assert.equal(desktopMedia[5].src, 'https://example.com/demo.jpg');

    const imgOnlyTurn = buildStreamBlocks(
      [
        {
          type: 'CORTEX_STEP_TYPE_USER_INPUT',
          userInput: {
            items: [],
            media: [
              {
                mimeType: 'image/png',
                inlineData: '',
                uri: '/Users/apple/.gemini/antigravity/brain/conv-1/.user_uploaded/only.png',
                thumbnail: 'iVBORw0KGgo=',
              },
            ],
          },
        },
      ],
      0,
      { running: false }
    );
    assert.equal(imgOnlyTurn.blocks.length, 1);
    assert.equal(imgOnlyTurn.blocks[0].kind, 'user');
    assert.equal(imgOnlyTurn.blocks[0].media.length, 1);
    assert.ok(imgOnlyTurn.blocks[0].media[0].src.startsWith('/api/media?path='));

    const mdLocalImg = renderMarkdown(
      '![本地图](/Users/apple/.gemini/antigravity/brain/c1/shot.png)\n\n![URI图](file:///Users/apple/my%20shot.png)'
    );
    assert.ok(mdLocalImg.includes('src="/api/media?path=%2FUsers%2Fapple%2F.gemini%2Fantigravity%2Fbrain%2Fc1%2Fshot.png"'));
    assert.ok(mdLocalImg.includes('src="/api/media?uri=file%3A%2F%2F%2FUsers%2Fapple%2Fmy%2520shot.png"'));

    // 10. Completed planner step clears streaming caret even before cascade status flips to idle
    const doneTailContent = extractPlannerContent(
      {
        type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
        status: 'CORTEX_STEP_STATUS_DONE',
        plannerResponse: {
          response: '最终输出完成。',
          modifiedResponse: '最终输出完成。',
        },
      },
      true
    );
    assert.equal(doneTailContent.isGenerating, false);
    assert.equal(doneTailContent.body, '最终输出完成。');

    const doneTailBlocks = buildStreamBlocks(
      [
        { type: 'CORTEX_STEP_TYPE_USER_INPUT', userInput: { items: [{ text: 'hi' }] } },
        {
          type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
          status: 'CORTEX_STEP_STATUS_DONE',
          plannerResponse: { modifiedResponse: '已完成回复' },
        },
      ],
      0,
      { running: true }
    );
    const doneAsst = doneTailBlocks.blocks.find((b) => b.kind === 'assistant');
    assert.equal(doneAsst?.isStreaming, false);

    const activeTailBlocks = buildStreamBlocks(
      [
        { type: 'CORTEX_STEP_TYPE_USER_INPUT', userInput: { items: [{ text: 'hi' }] } },
        {
          type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
          status: 'CORTEX_STEP_STATUS_GENERATING',
          plannerResponse: { response: '正在输出…' },
        },
      ],
      0,
      { running: true }
    );
    const activeAsst = activeTailBlocks.blocks.find((b) => b.kind === 'assistant');
    assert.equal(activeAsst?.isStreaming, true);
  });

  await test('In-app confirm dialog replaces native browser confirm() for deleting conversations', async () => {
    const htmlSrc = readFileSync(new URL('../plugin/sidecars/remote_hub/mobile/app.html', import.meta.url), 'utf-8');
    const appSrc = readFileSync(new URL('../plugin/sidecars/remote_hub/mobile/app.js', import.meta.url), 'utf-8');
    assert.ok(htmlSrc.includes('id="confirm-dialog"'));
    assert.ok(htmlSrc.includes('id="confirm-btn-cancel"'));
    assert.ok(htmlSrc.includes('id="confirm-btn-ok"'));
    assert.equal(/\bconfirm\s*\(/.test(appSrc), false, 'app.js must not call native window.confirm()');

    const elements = new Map();
    const docListeners = new Map();
    function makeEl(id, initialClasses = []) {
      const classes = new Set(initialClasses);
      const listeners = new Map();
      const el = {
        id,
        textContent: '',
        value: '',
        dataset: {},
        style: {},
        classList: {
          add: (...cs) => cs.forEach((c) => classes.add(c)),
          remove: (...cs) => cs.forEach((c) => classes.delete(c)),
          toggle: (c, force) => {
            const on = force === undefined ? !classes.has(c) : Boolean(force);
            if (on) classes.add(c);
            else classes.delete(c);
            return on;
          },
          contains: (c) => classes.has(c),
        },
        addEventListener(type, fn) {
          const list = listeners.get(type) || [];
          list.push(fn);
          listeners.set(type, list);
        },
        dispatch(type, evt) {
          for (const fn of listeners.get(type) || []) fn(evt);
        },
        querySelector: () => null,
        setAttribute() {},
        focus() {},
      };
      elements.set(id, el);
      return el;
    }

    const confirmDialog = makeEl('confirm-dialog', ['confirm-modal', 'hidden']);
    const confirmTitle = makeEl('confirm-dialog-title');
    const confirmMsg = makeEl('confirm-dialog-message');
    const confirmCancel = makeEl('confirm-btn-cancel', ['confirm-btn', 'cancel']);
    const confirmOk = makeEl('confirm-btn-ok', ['confirm-btn', 'primary']);
    const convList = makeEl('conv-list');

    const fetchCalls = [];
    const sandbox = {
      confirm() {
        throw new Error('Native confirm() should never be invoked');
      },
      window: {
        matchMedia: () => ({ matches: false }),
        addEventListener() {},
      },
      document: {
        documentElement: { dataset: {} },
        visibilityState: 'hidden',
        activeElement: null,
        getElementById: (id) => elements.get(id) || makeEl(id),
        querySelector: () => makeEl('__qs'),
        querySelectorAll: () => [],
        addEventListener(type, fn) {
          const list = docListeners.get(type) || [];
          list.push(fn);
          docListeners.set(type, list);
        },
      },
      localStorage: { getItem: () => '', setItem() {} },
      fetch: (url, opts = {}) => {
        fetchCalls.push({ url, method: opts.method || 'GET' });
        if (url === '/api/conversations') {
          return Promise.resolve({
            ok: true,
            status: 200,
            text: () =>
              Promise.resolve(
                JSON.stringify({
                  trajectorySummaries: {
                    'conv-1': { summary: '测试会话标题', lastModifiedTime: '2026-12-29T10:00:00Z' },
                  },
                })
              ),
          });
        }
        return Promise.resolve({ ok: true, status: 200, text: () => Promise.resolve('{}') });
      },
      setInterval: () => 0,
      clearInterval() {},
      setTimeout: () => 0,
      clearTimeout() {},
      location: { protocol: 'http:', host: '127.0.0.1:8787', replace() {} },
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
    await new Promise((r) => setImmediate(r));

    const makeDelClick = (id) => ({
      stopPropagation() {},
      target: {
        closest: (sel) => (sel === '[data-del-id]' ? { dataset: { delId: id } } : null),
      },
    });

    // 1. Trigger delete -> dialog opens, no DELETE request yet
    convList.dispatch('click', makeDelClick('conv-1'));
    assert.equal(confirmDialog.classList.contains('hidden'), false);
    assert.equal(confirmTitle.textContent, '删除会话');
    assert.ok(confirmMsg.textContent.includes('测试会话标题'));
    assert.equal(confirmOk.classList.contains('danger'), true);
    assert.equal(confirmCancel.textContent, '取消');
    assert.equal(fetchCalls.some((c) => c.method === 'DELETE'), false);

    // 2. Cancel via Escape -> dialog closes, still no DELETE request
    for (const fn of docListeners.get('keydown') || []) fn({ key: 'Escape' });
    await new Promise((r) => setImmediate(r));
    assert.equal(confirmDialog.classList.contains('hidden'), true);
    assert.equal(fetchCalls.some((c) => c.method === 'DELETE'), false);

    // 3. Trigger delete again and confirm -> dialog closes and sends DELETE
    convList.dispatch('click', makeDelClick('conv-1'));
    assert.equal(confirmDialog.classList.contains('hidden'), false);
    confirmDialog.dispatch('click', {
      target: {
        closest: (sel) => (sel === '[data-confirm-action]' ? { dataset: { confirmAction: 'confirm' } } : null),
      },
    });
    await new Promise((r) => setImmediate(r));
    assert.equal(confirmDialog.classList.contains('hidden'), true);
    assert.ok(fetchCalls.some((c) => c.method === 'DELETE' && c.url === '/api/conversations/conv-1'));
  });

  await test('Assistant actions (copy/fork/thumbs) and user actions (copy/undo) render and trigger expected APIs', async () => {
    const elements = new Map();
    const docListeners = new Map();
    const storage = new Map();
    function makeEl(id, initialClasses = []) {
      const classes = new Set(initialClasses);
      const listeners = new Map();
      const el = {
        id,
        innerHTML: '',
        textContent: '',
        value: '',
        scrollHeight: 40,
        scrollTop: 0,
        clientHeight: 400,
        dataset: {},
        style: {},
        classList: {
          add: (...cs) => cs.forEach((c) => classes.add(c)),
          remove: (...cs) => cs.forEach((c) => classes.delete(c)),
          toggle: (c, force) => {
            const on = force === undefined ? !classes.has(c) : Boolean(force);
            if (on) classes.add(c);
            else classes.delete(c);
            return on;
          },
          contains: (c) => classes.has(c),
        },
        addEventListener(type, fn) {
          const list = listeners.get(type) || [];
          list.push(fn);
          listeners.set(type, list);
        },
        dispatch(type, evt) {
          for (const fn of listeners.get(type) || []) fn(evt);
        },
        querySelector: () => null,
        setAttribute() {},
        focus() {},
      };
      elements.set(id, el);
      return el;
    }

    const confirmDialog = makeEl('confirm-dialog', ['confirm-modal', 'hidden']);
    const confirmTitle = makeEl('confirm-dialog-title');
    const confirmMsg = makeEl('confirm-dialog-message');
    const confirmOk = makeEl('confirm-btn-ok', ['confirm-btn', 'primary']);
    const convList = makeEl('conv-list');
    const chatStream = makeEl('chat-stream');
    const composerInput = makeEl('composer-input');

    const fetchCalls = [];
    let currentSteps = [
      { type: 'CORTEX_STEP_TYPE_USER_INPUT', userInput: { items: [{ text: '第一条提问' }] } },
      {
        type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
        status: 'CORTEX_STEP_STATUS_DONE',
        plannerResponse: { modifiedResponse: '第一条回复', messageId: 'msg-1' },
      },
      { type: 'CORTEX_STEP_TYPE_USER_INPUT', userInput: { items: [{ text: '第二条需要撤回的消息' }] } },
      {
        type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
        status: 'CORTEX_STEP_STATUS_DONE',
        plannerResponse: { modifiedResponse: '第二条回复内容', messageId: 'msg-2' },
      },
    ];

    class MockWebSocket {
      constructor() {
        setImmediate(() => this.onopen?.());
      }
      send() {}
      close() {}
    }

    const sandbox = {
      URLSearchParams,
      WebSocket: MockWebSocket,
      window: {
        matchMedia: () => ({ matches: false }),
        addEventListener() {},
      },
      document: {
        documentElement: { dataset: {} },
        visibilityState: 'hidden',
        activeElement: null,
        getElementById: (id) => elements.get(id) || makeEl(id),
        querySelector: () => makeEl('__qs'),
        querySelectorAll: () => [],
        addEventListener(type, fn) {
          const list = docListeners.get(type) || [];
          list.push(fn);
          docListeners.set(type, list);
        },
      },
      localStorage: {
        getItem: (k) => (storage.has(k) ? storage.get(k) : ''),
        setItem: (k, v) => storage.set(k, String(v)),
      },
      fetch: (url, opts = {}) => {
        const parsedBody = opts.body ? JSON.parse(opts.body) : null;
        fetchCalls.push({ url, method: opts.method || 'GET', body: parsedBody });
        const jsonRes = (obj) =>
          Promise.resolve({ ok: true, status: 200, text: () => Promise.resolve(JSON.stringify(obj)) });

        if (url === '/api/conversations') {
          return jsonRes({
            trajectorySummaries: {
              'conv-main': {
                summary: '主会话',
                status: 'CASCADE_RUN_STATUS_IDLE',
                lastModifiedTime: '2026-12-29T10:00:00Z',
                workspaces: [{ workspaceFolderAbsoluteUri: 'file:///tmp/demo-app' }],
              },
              'conv-forked': {
                summary: '主会话 (Fork)',
                status: 'CASCADE_RUN_STATUS_IDLE',
                lastModifiedTime: '2026-12-29T10:05:00Z',
                workspaces: [{ workspaceFolderAbsoluteUri: 'file:///tmp/demo-app' }],
              },
            },
          });
        }
        if (url.startsWith('/api/conversations/conv-main/steps')) {
          return jsonRes({ steps: currentSteps, offset: 0, total: currentSteps.length });
        }
        if (url.startsWith('/api/conversations/conv-forked/steps')) {
          return jsonRes({ steps: currentSteps.slice(0, 2), offset: 0, total: 2 });
        }
        if (url === '/api/conversations/conv-main/feedback') {
          return jsonRes({ ok: true, rating: parsedBody?.rating });
        }
        if (url === '/api/conversations/conv-main/revert-preview') {
          return jsonRes({ codeEditPreviews: [{ fileUri: 'file:///tmp/demo-app/app.js' }] });
        }
        if (url === '/api/conversations/conv-main/revert') {
          currentSteps = currentSteps.slice(0, (parsedBody?.stepIndex ?? 0) + 1);
          return jsonRes({ metadata: { revertedUris: ['file:///tmp/demo-app/app.js'] } });
        }
        if (url === '/api/conversations/conv-main/fork') {
          return jsonRes({ newCascadeId: 'conv-forked', cascadeId: 'conv-forked' });
        }
        return jsonRes({});
      },
      setInterval: () => 0,
      clearInterval() {},
      setTimeout: () => 0,
      clearTimeout() {},
      location: { protocol: 'http:', host: '127.0.0.1:8787', replace() {} },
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

    // Open conversation
    convList.dispatch('click', {
      target: { closest: (sel) => (sel === '[data-conv-id]' ? { dataset: { convId: 'conv-main' } } : null) },
    });
    await flush();

    // Verify rendered HTML has assistant actions (copy, fork, thumbs up/down) and user actions (copy, undo)
    assert.ok(chatStream.innerHTML.includes('data-copy-raw="copy-asst-3"'));
    assert.ok(chatStream.innerHTML.includes('data-fork-step="3"'));
    assert.ok(chatStream.innerHTML.includes('data-feedback-dir="up" data-abs-idx="3" data-message-id="msg-2"'));
    assert.ok(chatStream.innerHTML.includes('data-feedback-dir="down" data-abs-idx="3" data-message-id="msg-2"'));
    assert.ok(chatStream.innerHTML.includes('data-copy-raw="copy-user-2"'));
    assert.ok(chatStream.innerHTML.includes('data-undo-step="2"'));

    // 1. Thumbs up -> toggle to thumbs down -> toggle off (clear)
    const clickFb = (dir) =>
      chatStream.dispatch('click', {
        target: {
          closest: (sel) =>
            sel === '[data-feedback-dir]' ? { dataset: { feedbackDir: dir, absIdx: '3', messageId: 'msg-2' } } : null,
        },
      });

    clickFb('up');
    await flush();
    assert.ok(chatStream.innerHTML.includes('active-up'));
    assert.equal(
      fetchCalls.filter((c) => c.url === '/api/conversations/conv-main/feedback').at(-1)?.body?.rating,
      'up'
    );

    clickFb('down');
    await flush();
    assert.ok(chatStream.innerHTML.includes('active-down'));
    assert.equal(chatStream.innerHTML.includes('active-up'), false);
    assert.equal(
      fetchCalls.filter((c) => c.url === '/api/conversations/conv-main/feedback').at(-1)?.body?.rating,
      'down'
    );

    clickFb('down');
    await flush();
    assert.equal(chatStream.innerHTML.includes('active-down'), false);
    assert.equal(
      fetchCalls.filter((c) => c.url === '/api/conversations/conv-main/feedback').at(-1)?.body?.rating,
      'clear'
    );

    // 2. Undo user message at step 2 -> preview + confirm dialog -> reverts to step 1 & restores draft text
    chatStream.dispatch('click', {
      target: {
        closest: (sel) =>
          sel === '[data-undo-step]'
            ? { disabled: false, dataset: { undoStep: '2', undoCopyKey: 'copy-user-2' } }
            : null,
      },
    });
    await flush();
    assert.equal(confirmDialog.classList.contains('hidden'), false);
    assert.equal(confirmTitle.textContent, '撤回消息');
    assert.ok(confirmMsg.textContent.includes('app.js'));
    assert.equal(confirmOk.classList.contains('danger'), true);

    confirmDialog.dispatch('click', {
      target: { closest: (sel) => (sel === '[data-confirm-action]' ? { dataset: { confirmAction: 'confirm' } } : null) },
    });
    await flush();
    const revertCall = fetchCalls.find((c) => c.url === '/api/conversations/conv-main/revert');
    assert.equal(revertCall?.body?.stepIndex, 1);
    assert.equal(composerInput.value, '第二条需要撤回的消息');
    assert.ok(
      fetchCalls
        .filter((c) => c.url.startsWith('/api/conversations/conv-main/steps'))
        .at(-1)
        ?.url.includes('tail=')
    );

    // 3. Undo the FIRST user message at step 0 -> sends stepIndex: -1, clears all messages & restores draft text
    chatStream.dispatch('click', {
      target: {
        closest: (sel) =>
          sel === '[data-undo-step]'
            ? { disabled: false, dataset: { undoStep: '0', undoCopyKey: 'copy-user-0' } }
            : null,
      },
    });
    await flush();
    assert.equal(confirmDialog.classList.contains('hidden'), false);
    assert.equal(
      fetchCalls.filter((c) => c.url === '/api/conversations/conv-main/revert-preview').at(-1)?.body?.stepIndex,
      -1
    );

    confirmDialog.dispatch('click', {
      target: { closest: (sel) => (sel === '[data-confirm-action]' ? { dataset: { confirmAction: 'confirm' } } : null) },
    });
    await flush();
    assert.equal(
      fetchCalls.filter((c) => c.url === '/api/conversations/conv-main/revert').at(-1)?.body?.stepIndex,
      -1
    );
    assert.equal(currentSteps.length, 0);
    assert.equal(chatStream.innerHTML.includes('第一条提问'), false);
    assert.equal(composerInput.value, '第一条提问');

    // Restore steps for fork test below
    currentSteps = [
      { type: 'CORTEX_STEP_TYPE_USER_INPUT', userInput: { items: [{ text: '第一条提问' }] } },
      {
        type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
        status: 'CORTEX_STEP_STATUS_DONE',
        plannerResponse: { modifiedResponse: '第一条回复', messageId: 'msg-1' },
      },
    ];
    convList.dispatch('click', {
      target: { closest: (sel) => (sel === '[data-conv-id]' ? { dataset: { convId: 'conv-main' } } : null) },
    });
    await flush();

    // 4. Fork from assistant step 1 -> confirm dialog -> opens forked conversation
    chatStream.dispatch('click', {
      target: { closest: (sel) => (sel === '[data-fork-step]' ? { dataset: { forkStep: '1' } } : null) },
    });
    await flush();
    assert.equal(confirmDialog.classList.contains('hidden'), false);
    assert.equal(confirmTitle.textContent, '分叉会话');
    assert.equal(confirmOk.classList.contains('primary'), true);

    confirmDialog.dispatch('click', {
      target: { closest: (sel) => (sel === '[data-confirm-action]' ? { dataset: { confirmAction: 'confirm' } } : null) },
    });
    await flush();
    const forkCall = fetchCalls.find((c) => c.url === '/api/conversations/conv-main/fork');
    assert.equal(forkCall?.body?.stepIndex, 1);
    assert.ok(fetchCalls.some((c) => c.url.startsWith('/api/conversations/conv-forked/steps')));
  });

  await test('Desktop-parity sidebar status indicators: waiting approval icon, running spinner, completed unread blue halo dot & back badge', async () => {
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
        focus() {},
      };
    };

    const storage = new Map();
    const elements = new Map();
    const getEl = (id) => {
      if (!elements.has(id)) elements.set(id, makeEl(id));
      return elements.get(id);
    };

    const viewApp = getEl('view-app');
    const convList = getEl('conv-list');
    const backBtn = getEl('btn-back');
    const backBadge = getEl('back-badge');
    const refreshBtn = getEl('btn-refresh-list');
    backBadge.classList.add('hidden');

    let phase = 1;
    const summariesByPhase = () => {
      if (phase === 1) {
        return {
          'conv-active': {
            summary: 'Active Chat',
            projectName: 'demo-proj',
            status: 'CASCADE_RUN_STATUS_IDLE',
            stepCount: 4,
            lastModifiedTime: '2026-12-30T15:00:00Z',
          },
          'conv-bg': {
            summary: 'Background Task',
            projectName: 'demo-proj',
            status: 'CASCADE_RUN_STATUS_RUNNING',
            waitingForUser: false,
            stepCount: 5,
            lastModifiedTime: '2026-12-30T15:01:00Z',
          },
        };
      }
      if (phase === 2) {
        return {
          'conv-active': {
            summary: 'Active Chat',
            projectName: 'demo-proj',
            status: 'CASCADE_RUN_STATUS_IDLE',
            stepCount: 4,
            lastModifiedTime: '2026-12-30T15:00:00Z',
          },
          'conv-bg': {
            summary: 'Background Task',
            projectName: 'demo-proj',
            status: 'CASCADE_RUN_STATUS_RUNNING',
            waitingForUser: true,
            stepCount: 6,
            lastModifiedTime: '2026-12-30T15:02:00Z',
          },
        };
      }
      return {
        'conv-active': {
          summary: 'Active Chat',
          projectName: 'demo-proj',
          status: 'CASCADE_RUN_STATUS_IDLE',
          stepCount: 4,
          lastModifiedTime: '2026-12-30T15:00:00Z',
        },
        'conv-bg': {
          summary: 'Background Task',
          projectName: 'demo-proj',
          status: 'CASCADE_RUN_STATUS_IDLE',
          waitingForUser: false,
          stepCount: 8,
          lastModifiedTime: '2026-12-30T15:03:00Z',
        },
      };
    };

    const docEl = {
      dataset: {},
      lang: 'zh-CN',
      getAttribute: () => '',
      setAttribute() {},
    };
    const sandbox = {
      window: {
        matchMedia: (q) => ({ matches: q === '(max-width: 820px)', addEventListener() {} }),
        addEventListener() {},
      },
      document: {
        visibilityState: 'visible',
        documentElement: docEl,
        getElementById: getEl,
        querySelector: () => null,
        querySelectorAll: () => [],
        createElement: () => makeEl(),
        addEventListener() {},
      },
      navigator: { language: 'zh-CN' },
      localStorage: {
        getItem: (k) => (storage.has(k) ? storage.get(k) : null),
        setItem: (k, v) => storage.set(k, String(v)),
        removeItem: (k) => storage.delete(k),
      },
      fetch: async (url) => {
        const respond = (obj) => ({
          ok: true,
          status: 200,
          text: async () => JSON.stringify(obj),
          json: async () => obj,
        });
        if (url === '/api/conversations') {
          return respond({ trajectorySummaries: summariesByPhase() });
        }
        if (url.startsWith('/api/conversations/') && url.includes('/steps')) {
          return respond({ steps: [], offset: 0 });
        }
        if (url === '/api/health') return respond({ languageServers: [{}] });
        if (url === '/api/models') return respond({ clientModelConfigs: [] });
        if (url === '/api/quota') return respond({ groups: [] });
        if (url === '/api/workspaces') return respond({ workspaceInfos: [] });
        return respond({ ok: true });
      },
      WebSocket: function MockWs() {
        this.close = () => {};
        this.send = () => {};
      },
      URLSearchParams,
      console,
      URLSearchParams,
      setInterval: () => 0,
      clearInterval() {},
      setTimeout: () => 0,
      clearTimeout() {},
      location: { protocol: 'http:', host: '127.0.0.1:8787', replace() {} },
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

    // Phase 1: conv-bg is running (spinner), conv-active is idle (compact time, not unread on initial load)
    assert.ok(convList.innerHTML.includes('data-conv-id="conv-bg" data-conv-status="running"'));
    assert.ok(convList.innerHTML.includes('conv-spinner'));
    assert.ok(convList.innerHTML.includes('data-conv-id="conv-active" data-conv-status="idle"'));
    assert.equal(backBadge.classList.contains('hidden'), true);

    // Open conv-active so user is viewing it
    convList.dispatch('click', {
      target: { closest: (sel) => (sel === '[data-conv-id]' ? { dataset: { convId: 'conv-active' } } : null) },
    });
    await flush();
    assert.equal(viewApp.classList.contains('in-chat'), true);

    // Phase 2: conv-bg hits waiting approval -> desktop (?)• badge & mobile back-button badge lights up
    phase = 2;
    refreshBtn.dispatch('click');
    await flush();
    assert.ok(convList.innerHTML.includes('data-conv-id="conv-bg" data-conv-status="waiting"'));
    assert.ok(convList.innerHTML.includes('conv-badge-dot'));
    assert.equal(backBadge.classList.contains('hidden'), false);
    assert.equal(backBtn.getAttribute('aria-label'), '有后台会话等待审批');

    // Phase 3: conv-bg finishes while user is still in conv-active -> blue halo unread dot + persisted in localStorage
    phase = 3;
    refreshBtn.dispatch('click');
    await flush();
    assert.ok(convList.innerHTML.includes('data-conv-id="conv-bg" data-conv-status="unread"'));
    assert.ok(convList.innerHTML.includes('conv-unread-dot'));
    assert.equal(backBadge.classList.contains('hidden'), false);
    assert.equal(backBtn.getAttribute('aria-label'), '有未读完成会话');
    assert.ok(JSON.parse(storage.get('aglr_conv_unread') || '[]').includes('conv-bg'));

    // Opening conv-bg clears the unread blue dot and back-button badge
    convList.dispatch('click', {
      target: { closest: (sel) => (sel === '[data-conv-id]' ? { dataset: { convId: 'conv-bg' } } : null) },
    });
    await flush();
    assert.ok(convList.innerHTML.includes('data-conv-id="conv-bg" data-conv-status="idle"'));
    assert.equal(convList.innerHTML.includes('conv-unread-dot'), false);
    assert.equal(backBadge.classList.contains('hidden'), true);
    assert.deepEqual(JSON.parse(storage.get('aglr_conv_unread') || '[]'), []);
  });

  await test('Composer 3-mode permission selector & Desktop-parity stop button in send slot', async () => {
    const htmlSrc = readFileSync(new URL('../plugin/sidecars/remote_hub/mobile/app.html', import.meta.url), 'utf-8');
    assert.equal(htmlSrc.includes('id="btn-stop"'), false, 'Top header must not render #btn-stop');
    assert.ok(htmlSrc.includes('id="btn-composer-stop"'));
    assert.ok(htmlSrc.includes('id="btn-permission-picker"'));
    assert.ok(htmlSrc.includes('id="permission-popover"'));
    assert.ok(htmlSrc.includes('class="composer-meta-bar"'));
    assert.ok(
      htmlSrc.indexOf('class="composer-meta-bar"') < htmlSrc.indexOf('class="composer-halo"'),
      'Model and permission controls must sit above the composer card'
    );

    const makeEl = (id = '', initialClasses = []) => {
      const classes = new Set(initialClasses);
      const listeners = new Map();
      const attrs = new Map();
      return {
        id,
        value: '',
        textContent: '',
        innerHTML: '',
        scrollHeight: 40,
        scrollTop: 0,
        clientHeight: 400,
        dataset: {},
        style: {},
        classList: {
          add: (...cs) => cs.forEach((c) => classes.add(c)),
          remove: (...cs) => cs.forEach((c) => classes.delete(c)),
          toggle: (c, force) => {
            const on = force === undefined ? !classes.has(c) : Boolean(force);
            if (on) classes.add(c);
            else classes.delete(c);
            return on;
          },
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
        focus() {},
      };
    };

    const storage = new Map();
    const elements = new Map();
    const getEl = (id) => {
      if (!elements.has(id)) elements.set(id, makeEl(id));
      return elements.get(id);
    };

    const permBtn = makeEl('btn-permission-picker', ['composer-perm-btn', 'is-auto']);
    const permIcon = makeEl('perm-trigger-icon', ['composer-perm-ic']);
    const permLabel = makeEl('perm-trigger-label', ['composer-perm-label']);
    const permPopover = makeEl('permission-popover', ['permission-popover', 'hidden']);
    const permPopoverBody = makeEl('permission-popover-body', ['permission-popover-body']);
    const sendBtn = makeEl('btn-send', ['composer-action-btn', 'send-btn']);
    const composerStopBtn = makeEl('btn-composer-stop', ['composer-action-btn', 'composer-stop-btn', 'hidden']);
    const composerInput = makeEl('composer-input');
    const sendForm = makeEl('send-form');
    for (const el of [
      permBtn,
      permIcon,
      permLabel,
      permPopover,
      permPopoverBody,
      sendBtn,
      composerStopBtn,
      composerInput,
      sendForm,
    ]) {
      elements.set(el.id, el);
    }

    const fetchCalls = [];
    let lastWs = null;
    let serverSummaries = {};
    let serverConvPerm = null;
    let pendingUncachedPerm = null;
    class MockWebSocket {
      constructor() {
        lastWs = this;
        setImmediate(() => this.onopen?.());
      }
      send() {}
      close() {}
    }

    const sandbox = {
      URLSearchParams,
      WebSocket: MockWebSocket,
      window: {
        matchMedia: () => ({ matches: false }),
        addEventListener() {},
      },
      document: {
        visibilityState: 'visible',
        documentElement: { dataset: {}, lang: 'zh-CN', getAttribute: () => '', setAttribute() {} },
        getElementById: getEl,
        querySelector: () => null,
        querySelectorAll: () => [],
        addEventListener() {},
      },
      navigator: { language: 'zh-CN' },
      localStorage: {
        getItem: (k) => (storage.has(k) ? storage.get(k) : null),
        setItem: (k, v) => storage.set(k, String(v)),
        removeItem: (k) => storage.delete(k),
      },
      fetch: async (url, opts = {}) => {
        const body = opts.body ? JSON.parse(opts.body) : null;
        fetchCalls.push({ url, method: opts.method || 'GET', body });
        const respond = (obj) => ({
          ok: true,
          status: 200,
          text: async () => JSON.stringify(obj),
          json: async () => obj,
        });
        if (url === '/api/settings') {
          return respond({ defaultPermissionMode: 'auto' });
        }
        if (url === '/api/conversations' && (opts.method || 'GET') === 'POST') {
          return respond({ cascadeId: 'conv-new-1' });
        }
        if (url === '/api/conversations') {
          return respond({ trajectorySummaries: serverSummaries });
        }
        if (url === '/api/conversations/conv-new-1/permission' && (opts.method || 'GET') === 'GET') {
          return respond(serverConvPerm || { ok: true });
        }
        if (url === '/api/conversations/conv-uncached/permission' && (opts.method || 'GET') === 'GET') {
          if (pendingUncachedPerm) return pendingUncachedPerm.promise;
          return respond({
            permissionMode: 'auto',
            effectivePermissionMode: 'auto',
            defaultPermissionMode: 'turbo',
            source: 'executorMetadata.cascadeConfig',
          });
        }
        return respond({ ok: true });
      },
      setInterval: () => 0,
      clearInterval() {},
      setTimeout: () => 0,
      clearTimeout() {},
      location: { protocol: 'http:', host: '127.0.0.1:8787', replace() {} },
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

    // 1. Default state: Auto mode from /api/settings, send button visible, stop button hidden
    assert.equal(permBtn.classList.contains('is-auto'), true);
    assert.equal(permBtn.getAttribute('aria-expanded'), 'false');
    assert.equal(permLabel.textContent, '自动');
    assert.equal(composerStopBtn.classList.contains('hidden'), true);
    assert.equal(sendBtn.classList.contains('hidden'), false);

    // 2. Open permission popover -> renders all 3 Desktop-parity options + "来自设置" badge on Auto
    permBtn.dispatch('click', { stopPropagation() {} });
    assert.equal(permPopover.classList.contains('hidden'), false);
    assert.equal(permBtn.getAttribute('aria-expanded'), 'true');
    assert.ok(permPopoverBody.innerHTML.includes('此对话'));
    assert.ok(permPopoverBody.innerHTML.includes('请求审查'));
    assert.ok(permPopoverBody.innerHTML.includes('自动'));
    assert.ok(permPopoverBody.innerHTML.includes('来自设置'));
    assert.ok(permPopoverBody.innerHTML.includes('极速'));

    // 3. Pick Turbo ("极速") -> updates trigger, closes popover, sends permissionMode='turbo' & fileAccessGranted=true
    permPopover.dispatch('click', {
      stopPropagation() {},
      target: {
        closest: (sel) => (sel === '[data-pick-permission]' ? { dataset: { pickPermission: 'turbo' } } : null),
      },
    });
    assert.equal(permPopover.classList.contains('hidden'), true);
    assert.equal(permBtn.classList.contains('is-turbo'), true);
    assert.equal(permLabel.textContent, '极速');

    composerInput.value = '检查本地配置';
    composerInput.dispatch('input');
    sendForm.dispatch('submit', { preventDefault() {} });
    await flush();

    const createCall = fetchCalls.find((c) => c.url === '/api/conversations' && c.method === 'POST');
    const msgCall = fetchCalls.find((c) => c.url === '/api/conversations/conv-new-1/messages' && c.method === 'POST');
    assert.equal(createCall?.body?.permissionMode, 'turbo');
    assert.equal(createCall?.body?.fileAccessGranted, true);
    assert.equal(msgCall?.body?.permissionMode, 'turbo');
    assert.equal(msgCall?.body?.fileAccessGranted, true);
    const permMapAfterCreate = JSON.parse(storage.get('aglr_perm_mode_by_conv') || '{}');
    assert.equal(permMapAfterCreate['conv-new-1'], 'turbo');
    assert.equal(permMapAfterCreate['__draft__'], undefined);

    // 4. While running & input empty -> stop button replaces send button in composer
    assert.equal(composerStopBtn.classList.contains('hidden'), false);
    assert.equal(sendBtn.classList.contains('hidden'), true);

    // 5. While running & user types follow-up -> stop button stays visible alongside send button
    composerInput.value = '补充一条指令';
    composerInput.dispatch('input');
    assert.equal(composerStopBtn.classList.contains('hidden'), false);
    assert.equal(sendBtn.classList.contains('hidden'), false);
    assert.equal(sendBtn.classList.contains('has-text'), true);

    // 6. Clicking composer stop button sends POST /stop
    composerStopBtn.dispatch('click');
    await flush();
    assert.ok(fetchCalls.some((c) => c.url === '/api/conversations/conv-new-1/stop' && c.method === 'POST'));

    // 7. When WS reports idle -> stop button hides and send button stays visible
    lastWs.onmessage?.({ data: JSON.stringify({ type: 'status', running: false }) });
    await flush();
    assert.equal(composerStopBtn.classList.contains('hidden'), true);
    assert.equal(sendBtn.classList.contains('hidden'), false);

    // 8. Switch to Review ("请求审查") -> immediately PATCHes /permission AND sends permissionMode='review'
    permBtn.dispatch('click', { stopPropagation() {} });
    permPopover.dispatch('click', {
      stopPropagation() {},
      target: {
        closest: (sel) => (sel === '[data-pick-permission]' ? { dataset: { pickPermission: 'review' } } : null),
      },
    });
    await flush();
    assert.equal(permBtn.classList.contains('is-review'), true);
    assert.equal(permLabel.textContent, '请求审查');
    const reviewPatchCall = fetchCalls.filter((c) => c.url === '/api/conversations/conv-new-1/permission' && c.method === 'PATCH').at(-1);
    assert.equal(reviewPatchCall?.body?.permissionMode, 'review');
    sendForm.dispatch('submit', { preventDefault() {} });
    await flush();
    const secondMsgCall = fetchCalls.filter((c) => c.url === '/api/conversations/conv-new-1/messages').at(-1);
    assert.equal(secondMsgCall?.body?.permissionMode, 'review');
    assert.equal(secondMsgCall?.body?.fileAccessGranted, false);

    // 9. Switch back to Auto ("自动") -> immediately PATCHes /permission AND sends permissionMode='auto'
    permBtn.dispatch('click', { stopPropagation() {} });
    permPopover.dispatch('click', {
      stopPropagation() {},
      target: {
        closest: (sel) => (sel === '[data-pick-permission]' ? { dataset: { pickPermission: 'auto' } } : null),
      },
    });
    await flush();
    assert.equal(permBtn.classList.contains('is-auto'), true);
    assert.equal(permLabel.textContent, '自动');
    const autoPatchCall = fetchCalls.filter((c) => c.url === '/api/conversations/conv-new-1/permission' && c.method === 'PATCH').at(-1);
    assert.equal(autoPatchCall?.body?.permissionMode, 'auto');
    composerInput.value = '继续';
    composerInput.dispatch('input');
    sendForm.dispatch('submit', { preventDefault() {} });
    await flush();
    const thirdMsgCall = fetchCalls.filter((c) => c.url === '/api/conversations/conv-new-1/messages').at(-1);
    assert.equal(thirdMsgCall?.body?.permissionMode, 'auto');
    assert.equal(thirdMsgCall?.body?.fileAccessGranted, false);

    // 10. Desktop changes conversation permission preset -> mobile syncs it on refresh
    serverSummaries = {
      'conv-new-1': {
        summary: 'Desktop synced',
        status: 'CASCADE_RUN_STATUS_IDLE',
        lastModifiedTime: '2026-12-30T23:00:00Z',
        annotations: { permissionPreset: 'AGENT_PERMISSION_PRESET_TURBO' },
      },
    };
    getEl('btn-refresh-list').dispatch('click');
    await flush();
    assert.equal(permBtn.classList.contains('is-turbo'), true);
    assert.equal(permLabel.textContent, '极速');
    assert.equal(JSON.parse(storage.get('aglr_perm_mode_by_conv') || '{}')['conv-new-1'], 'turbo');

    // 11. Desktop clears per-conversation override (reported by GET /permission) -> clears stale localStorage
    serverSummaries = {
      'conv-new-1': {
        summary: 'Desktop synced',
        status: 'CASCADE_RUN_STATUS_IDLE',
        lastModifiedTime: '2026-12-30T23:05:00Z',
        permissionSynced: true,
        defaultPermissionMode: 'review',
      },
    };
    serverConvPerm = {
      permissionMode: '',
      effectivePermissionMode: 'review',
      defaultPermissionMode: 'review',
      source: 'project.settings.permissionPreset',
    };
    permBtn.dispatch('click', { stopPropagation() {} });
    await flush();
    assert.equal(permBtn.classList.contains('is-review'), true);
    assert.equal(permLabel.textContent, '请求审查');
    assert.equal(JSON.parse(storage.get('aglr_perm_mode_by_conv') || '{}')['conv-new-1'], undefined);

    // 12. Per-conversation GET /permission (from ExecutorMetadata) overrides global Turbo default and survives list poll
    permBtn.dispatch('click', { stopPropagation() {} }); // close popover from step 11
    serverConvPerm = {
      permissionMode: 'auto',
      effectivePermissionMode: 'auto',
      defaultPermissionMode: 'turbo',
      source: 'executorMetadata.cascadeConfig',
    };
    permBtn.dispatch('click', { stopPropagation() {} }); // re-open popover -> triggers GET /permission
    await flush();
    assert.equal(permBtn.classList.contains('is-auto'), true);
    assert.equal(permLabel.textContent, '自动');
    // Subsequent list poll with no annotation must not wipe metadata-derived conversation permission
    getEl('btn-refresh-list').dispatch('click');
    await flush();
    assert.equal(permBtn.classList.contains('is-auto'), true);
    assert.equal(permLabel.textContent, '自动');

    // 13. Opening an uncached conversation shows neutral loading state (never flashes global default) until GET /permission resolves
    serverSummaries = {
      'conv-uncached': {
        summary: 'Fresh conversation',
        status: 'CASCADE_RUN_STATUS_IDLE',
        lastModifiedTime: '2026-12-30T23:10:00Z',
        permissionSynced: true,
      },
    };
    getEl('btn-refresh-list').dispatch('click');
    await flush();
    let resolveUncached;
    pendingUncachedPerm = {
      promise: new Promise((resolve) => {
        resolveUncached = resolve;
      }),
    };
    getEl('conv-list').dispatch('click', {
      target: {
        closest: (sel) => (sel === '[data-conv-id]' ? { dataset: { convId: 'conv-uncached' } } : null),
      },
    });
    assert.equal(permBtn.classList.contains('is-loading'), true);
    assert.equal(permBtn.classList.contains('is-turbo'), false);
    assert.equal(permLabel.textContent, '···');

    resolveUncached({
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          permissionMode: 'auto',
          effectivePermissionMode: 'auto',
          defaultPermissionMode: 'turbo',
          source: 'executorMetadata.cascadeConfig',
        }),
    });
    pendingUncachedPerm = null;
    await flush();
    assert.equal(permBtn.classList.contains('is-loading'), false);
    assert.equal(permBtn.classList.contains('is-auto'), true);
    assert.equal(permLabel.textContent, '自动');
  });

  await test('Recovered/hidden/retriable errors never overshadow browser subagent status, and active work_group avoids duplicate Working line', async () => {
    const sandbox = loadFrontendInVm();
    const { buildStreamBlocks } = sandbox.window.__AGLR_STREAM_UTILS;

    // 1. Intermediate API error (attempt 1) followed by browser subagent launch & handoff reply
    const browserSteps = [
      { type: 'CORTEX_STEP_TYPE_USER_INPUT', userInput: { items: [{ text: '排查权限模式同步原因' }] } },
      {
        type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
        status: 'CORTEX_STEP_STATUS_DONE',
        metadata: { createdAt: '2026-12-30T16:00:00Z' },
        plannerResponse: {
          thinking: '准备检查协议定义',
          toolCalls: [{ name: 'update_focus', argumentsJson: JSON.stringify({ focus: 'Searching public repos and docs' }) }],
        },
      },
      {
        type: 'CORTEX_STEP_TYPE_ERROR_MESSAGE',
        errorMessage: {
          error: {
            userErrorMessage: 'API error (attempt 1): request failed: stream idle timeout (5m0s): context deadline exceeded',
          },
        },
      },
      {
        type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
        status: 'CORTEX_STEP_STATUS_DONE',
        metadata: { completedAt: '2026-12-30T16:13:51Z' },
        plannerResponse: {
          toolCalls: [
            {
              name: 'invoke_subagent',
              argumentsJson: JSON.stringify({
                TypeName: 'browser',
                Role: 'Buf Schema Proto Inspector',
                Prompt: 'Inspect agy-protos permission_preset definitions',
              }),
            },
          ],
          modifiedResponse: '正在查看公开的 `agy-protos` 协议定义，马上回来同步排查结论。',
        },
      },
      {
        type: 'CORTEX_STEP_TYPE_INVOKE_SUBAGENT',
        status: 'CORTEX_STEP_STATUS_DONE',
        invokeSubagent: {
          subagents: [
            {
              role: 'Buf Schema Proto Inspector',
              typeName: 'browser',
              initialPrompt: 'Inspect agy-protos permission_preset definitions',
            },
          ],
        },
      },
    ];

    const browserBuilt = buildStreamBlocks(browserSteps, 123, {
      running: false,
      trajectoryId: '4c0299ba-76f2-472e-a738-71812026a97e',
      activeSubagents: [
        {
          id: 'sub-browser-1',
          role: 'Buf Schema Proto Inspector',
          title: 'Buf Schema Proto Inspector',
          typeName: 'browser',
          isBrowser: true,
          status: 'CASCADE_RUN_STATUS_RUNNING',
        },
      ],
    });
    assert.deepEqual(
      Array.from(browserBuilt.blocks, (b) => b.kind),
      ['user', 'work_group', 'browser_notice', 'assistant']
    );
    assert.equal(browserBuilt.blocks.some((b) => b.kind === 'error'), false);
    const workGroup = browserBuilt.blocks.find((b) => b.kind === 'work_group');
    assert.ok(workGroup.items.some((it) => it.kind === 'error_trace' && it.text.includes('stream idle timeout')));
    const notice = browserBuilt.blocks.find((b) => b.kind === 'browser_notice');
    assert.equal(notice.role, 'Buf Schema Proto Inspector');
    assert.equal(browserBuilt.activeSubagentStatus?.isBrowser, true);
    assert.equal(browserBuilt.activeSubagentStatus?.role, 'Buf Schema Proto Inspector');
    assert.equal(browserBuilt.blocks.find((b) => b.kind === 'assistant')?.isTurnActive, true);

    // 2. Hidden error (shouldShowUser: false) never renders as top-level Error even when idle at tail
    const hiddenErrBuilt = buildStreamBlocks(
      [
        { type: 'CORTEX_STEP_TYPE_USER_INPUT', userInput: { items: [{ text: 'hello' }] } },
        {
          type: 'CORTEX_STEP_TYPE_ERROR_MESSAGE',
          errorMessage: {
            shouldShowUser: false,
            error: { userErrorMessage: 'API error (attempt 1): transient timeout' },
          },
        },
      ],
      0,
      { running: false }
    );
    assert.equal(hiddenErrBuilt.blocks.some((b) => b.kind === 'error'), false);

    // 3. In-flight retriable attempt error at tail is suppressed while active, but surfaces if run stops unrecovered
    const retriableTailSteps = [
      { type: 'CORTEX_STEP_TYPE_USER_INPUT', userInput: { items: [{ text: 'hello' }] } },
      {
        type: 'CORTEX_STEP_TYPE_ERROR_MESSAGE',
        errorMessage: {
          error: {
            userErrorMessage: 'API error (attempt 1): request failed: stream idle timeout (5m0s): context deadline exceeded',
          },
        },
      },
    ];
    const activeRetriable = buildStreamBlocks(retriableTailSteps, 0, { running: true });
    assert.equal(activeRetriable.blocks.some((b) => b.kind === 'error'), false);
    const stoppedRetriable = buildStreamBlocks(retriableTailSteps, 0, { running: false });
    assert.equal(stoppedRetriable.blocks.filter((b) => b.kind === 'error').length, 1);

    // 4. Native CORTEX_STEP_TYPE_BROWSER_SUBAGENT step while running sets activeSubagentStatus.isBrowser
    const nativeBrowserBuilt = buildStreamBlocks(
      [
        { type: 'CORTEX_STEP_TYPE_USER_INPUT', userInput: { items: [{ text: '打开网页' }] } },
        {
          type: 'CORTEX_STEP_TYPE_BROWSER_SUBAGENT',
          status: 'CORTEX_STEP_STATUS_RUNNING',
          browserSubagent: { taskName: 'Check GitHub PR', task: 'Open PR page' },
        },
      ],
      0,
      { running: true }
    );
    assert.equal(nativeBrowserBuilt.activeSubagentStatus?.isBrowser, true);
    assert.equal(nativeBrowserBuilt.activeSubagentStatus?.role, 'Check GitHub PR');
    assert.ok(nativeBrowserBuilt.blocks.some((b) => b.kind === 'browser_notice' && b.role === 'Check GitHub PR'));

    // 5. Stream DOM rendering: active work_group at tail renders ONE line (no duplicate stream-working),
    //    while active browser subagent renders browser status footer and zero Error blocks
    const chatStream = { innerHTML: '', scrollTop: 0, scrollHeight: 0 };
    const state = {
      activeId: 'conv-detail-test',
      activeSummary: { trajectoryId: '4c0299ba-76f2-472e-a738-71812026a97e', status: 'CASCADE_RUN_STATUS_RUNNING' },
      steps: [
        { type: 'CORTEX_STEP_TYPE_USER_INPUT', userInput: { items: [{ text: '排查权限问题' }] } },
        {
          type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
          status: 'CORTEX_STEP_STATUS_DONE',
          plannerResponse: {
            toolCalls: [
              {
                name: 'update_focus',
                argumentsJson: JSON.stringify({
                  focus: 'Searching public repos and docs for Antigravity permission protocol',
                }),
              },
            ],
          },
        },
        {
          type: 'CORTEX_STEP_TYPE_GREP_SEARCH',
          grepSearch: { query: 'permissionPreset', results: [{}], searchPathUri: 'file:///proj/lib' },
        },
      ],
      baseOffset: 0,
      hasMore: false,
      loadingOlder: false,
      optimisticMsgs: [],
      expandedKeys: new Set(),
      respondedKeys: new Set(),
      askDrafts: new Map(),
      rawTextByKey: new Map(),
      feedbackByKey: new Map(),
      wsConnected: true,
      wsStatusKnown: true,
      wsRunning: true,
      wsActiveSubagents: [],
      stickBottom: true,
    };
    const ctrl = sandbox.window.AGLR.stream.createStreamController({
      state,
      $: (id) => (id === 'chat-stream' ? chatStream : null),
      esc: sandbox.window.escHtml,
      renderMd: sandbox.window.renderMarkdown,
      isConversationRunning: () => state.wsRunning || state.wsActiveSubagents.length > 0,
    });

    // 5a. Active work_group at tail -> single line, NO duplicate stream-working
    ctrl.renderStream();
    assert.ok(chatStream.innerHTML.includes('class="step-group is-active"'));
    assert.ok(chatStream.innerHTML.includes('Searching public repos and docs for Antigravity permission protocol'));
    assert.equal(chatStream.innerHTML.includes('class="stream-working'), false);

    // 5b. Brand-new turn before any work_group -> shows stream-working
    state.steps = [{ type: 'CORTEX_STEP_TYPE_USER_INPUT', userInput: { items: [{ text: '刚发出消息' }] } }];
    ctrl.renderStream();
    assert.ok(chatStream.innerHTML.includes('class="stream-working"'));
    assert.ok(chatStream.innerHTML.includes('Working'));

    // 5c. Active browser subagent after recovered error -> shows browser notice + 正在使用浏览器, NO msg-error
    state.steps = browserSteps;
    state.wsRunning = true;
    state.wsActiveSubagents = [
      {
        id: 'sub-browser-1',
        role: 'Buf Schema Proto Inspector',
        title: 'Buf Schema Proto Inspector',
        typeName: 'browser',
        isBrowser: true,
        status: 'CASCADE_RUN_STATUS_RUNNING',
      },
    ];
    ctrl.renderStream();
    assert.ok(chatStream.innerHTML.includes('已启动 Buf Schema Proto Inspector'));
    assert.ok(chatStream.innerHTML.includes('正在使用浏览器'));
    assert.equal(chatStream.innerHTML.includes('class="msg-error"'), false);
    assert.equal(chatStream.innerHTML.includes('class="assistant-actions"'), false);
  });

  await test('Composer drafts are isolated per conversation and preserved for unsent new drafts across switches & reloads', async () => {
    const storage = new Map();
    const runSession = async (existingStorage) => {
      const elements = new Map();
      const makeEl = (id = '', initialClasses = []) => {
        const classes = new Set(initialClasses);
        const listeners = new Map();
        const attrs = new Map();
        return {
          id,
          value: '',
          textContent: '',
          innerHTML: '',
          scrollHeight: 44,
          scrollTop: 0,
          clientHeight: 400,
          dataset: {},
          style: {},
          classList: {
            add: (...cs) => cs.forEach((c) => classes.add(c)),
            remove: (...cs) => cs.forEach((c) => classes.delete(c)),
            toggle: (c, force) => {
              const on = force === undefined ? !classes.has(c) : Boolean(force);
              if (on) classes.add(c);
              else classes.delete(c);
              return on;
            },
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
          focus() {},
        };
      };
      const getEl = (id) => {
        if (!elements.has(id)) elements.set(id, makeEl(id));
        return elements.get(id);
      };

      const convList = getEl('conv-list');
      const composerInput = getEl('composer-input');
      const composerAttachments = getEl('composer-attachments');
      const btnNewConv = getEl('btn-new-conv');
      const sendForm = getEl('send-form');
      const confirmDialog = getEl('confirm-dialog');

      class MockWebSocket {
        constructor() {
          setImmediate(() => this.onopen?.());
        }
        send() {}
        close() {}
      }

      const sandbox = {
        URLSearchParams,
        WebSocket: MockWebSocket,
        window: {
          matchMedia: () => ({ matches: false }),
          addEventListener() {},
        },
        document: {
          visibilityState: 'visible',
          documentElement: { dataset: {}, lang: 'zh-CN', getAttribute: () => '', setAttribute() {} },
          getElementById: getEl,
          querySelector: () => null,
          querySelectorAll: () => [],
          addEventListener() {},
        },
        navigator: { language: 'zh-CN' },
        localStorage: {
          getItem: (k) => (existingStorage.has(k) ? existingStorage.get(k) : null),
          setItem: (k, v) => existingStorage.set(k, String(v)),
          removeItem: (k) => existingStorage.delete(k),
        },
        fetch: async (url, opts = {}) => {
          const respond = (obj) => ({
            ok: true,
            status: 200,
            text: async () => JSON.stringify(obj),
            json: async () => obj,
          });
          if (url === '/api/conversations' && (opts.method || 'GET') === 'POST') {
            return respond({ cascadeId: 'conv-created' });
          }
          if (url === '/api/conversations') {
            return respond({
              trajectorySummaries: {
                'conv-a': { summary: '会话 A', status: 'CASCADE_RUN_STATUS_IDLE', lastModifiedTime: '2026-12-30T10:00:00Z' },
                'conv-b': { summary: '会话 B', status: 'CASCADE_RUN_STATUS_IDLE', lastModifiedTime: '2026-12-30T09:00:00Z' },
              },
            });
          }
          if (url.includes('/steps')) return respond({ steps: [], offset: 0 });
          if (url.includes('/permission')) return respond({ permissionMode: 'auto', effectivePermissionMode: 'auto' });
          return respond({ ok: true });
        },
        setInterval: () => 0,
        clearInterval() {},
        setTimeout: () => 0,
        clearTimeout() {},
        location: { protocol: 'http:', host: '127.0.0.1:8787', replace() {} },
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
      return { convList, composerInput, composerAttachments, btnNewConv, sendForm, confirmDialog, flush };
    };

    const s1 = await runSession(storage);
    const openConv = async (sess, id) => {
      sess.convList.dispatch('click', {
        target: { closest: (sel) => (sel === '[data-conv-id]' ? { dataset: { convId: id } } : null) },
      });
      await sess.flush();
    };
    const typeText = (sess, val) => {
      sess.composerInput.value = val;
      sess.composerInput.dispatch('input');
    };

    // 1. Type in conv-a -> switch to conv-b -> input must be empty (not leaked from conv-a)
    await openConv(s1, 'conv-a');
    typeText(s1, '会话 A 的未发送草稿');
    await openConv(s1, 'conv-b');
    assert.equal(s1.composerInput.value, '');

    // 2. Type in conv-b -> switch back to conv-a -> conv-a draft is restored
    typeText(s1, '会话 B 的草稿');
    await openConv(s1, 'conv-a');
    assert.equal(s1.composerInput.value, '会话 A 的未发送草稿');

    // 3. Open new draft conversation -> input starts empty -> type unsent draft
    s1.btnNewConv.dispatch('click');
    await s1.flush();
    assert.equal(s1.composerInput.value, '');
    typeText(s1, '新建会话未发出的内容');

    // 4. Switch to conv-b -> sees conv-b draft; switch back to new conversation -> new draft still there!
    await openConv(s1, 'conv-b');
    assert.equal(s1.composerInput.value, '会话 B 的草稿');
    s1.btnNewConv.dispatch('click');
    await s1.flush();
    assert.equal(s1.composerInput.value, '新建会话未发出的内容');

    // 5. Simulate page reload -> drafts for __draft__, conv-a, and conv-b persist via localStorage
    const s2 = await runSession(storage);
    assert.equal(s2.composerInput.value, '新建会话未发出的内容');
    await openConv(s2, 'conv-a');
    assert.equal(s2.composerInput.value, '会话 A 的未发送草稿');
    await openConv(s2, 'conv-b');
    assert.equal(s2.composerInput.value, '会话 B 的草稿');
    s2.btnNewConv.dispatch('click');
    await s2.flush();
    assert.equal(s2.composerInput.value, '新建会话未发出的内容');

    // 6. Send new draft -> clears __draft__, next new conversation is clean, while conv-a & conv-b keep theirs
    s2.sendForm.dispatch('submit', { preventDefault() {} });
    await s2.flush();
    assert.equal(s2.composerInput.value, '');
    s2.btnNewConv.dispatch('click');
    await s2.flush();
    assert.equal(s2.composerInput.value, '');
    await openConv(s2, 'conv-a');
    assert.equal(s2.composerInput.value, '会话 A 的未发送草稿');

    // 7. Send in conv-a -> clears conv-a draft without touching conv-b
    s2.sendForm.dispatch('submit', { preventDefault() {} });
    await s2.flush();
    assert.equal(s2.composerInput.value, '');
    await openConv(s2, 'conv-b');
    assert.equal(s2.composerInput.value, '会话 B 的草稿');
    await openConv(s2, 'conv-a');
    assert.equal(s2.composerInput.value, '');
  });

  await test('Per-conversation model selection restores each conversation model without leaking across switches', async () => {
    const makeEl = (id = '') => {
      const classes = new Set();
      const listeners = new Map();
      const attrs = new Map();
      return {
        id,
        value: '',
        textContent: '',
        innerHTML: '',
        disabled: false,
        dataset: {},
        style: {},
        scrollHeight: 200,
        scrollTop: 0,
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
        appendChild(c) {
          this.children.push(c);
          return c;
        },
        insertBefore(c) {
          this.children.push(c);
          return c;
        },
        removeChild(c) {
          this.children = this.children.filter((x) => x !== c);
          return c;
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
    const modelLabel = getEl('model-trigger-label');
    const convList = getEl('conv-list');
    const modelPopover = getEl('model-popover');
    const btnNewConv = getEl('btn-new-conv');

    const sandbox = {
      window: {
        matchMedia: () => ({ matches: false, addEventListener() {} }),
        addEventListener() {},
      },
      document: {
        visibilityState: 'visible',
        documentElement: { dataset: {}, lang: 'zh-CN', getAttribute: () => '', setAttribute() {} },
        getElementById: getEl,
        querySelector: () => null,
        querySelectorAll: () => [],
        createElement: () => makeEl(),
        addEventListener() {},
      },
      navigator: { language: 'zh-CN' },
      localStorage: {
        getItem: (k) => (storage.has(k) ? storage.get(k) : null),
        setItem: (k, v) => storage.set(k, String(v)),
        removeItem: (k) => storage.delete(k),
      },
      fetch: async (url) => {
        const respond = (obj) => ({
          ok: true,
          status: 200,
          text: async () => JSON.stringify(obj),
          json: async () => obj,
        });
        if (url === '/api/models') {
          return respond({
            defaultOverrideModelConfig: { modelOrAlias: { model: 'neon-high' } },
            clientModelConfigs: [
              { label: 'Gemini Neon (High)', modelId: 'gemini-4-neon-high', modelOrAlias: { model: 'neon-high' } },
              { label: 'Gemini Neon (Low)', modelId: 'gemini-4-neon-low', modelOrAlias: { model: 'neon-low' } },
              { label: 'Claude Opus 4.6', modelId: 'claude-opus-4-6', modelOrAlias: { model: 'claude-opus' } },
            ],
          });
        }
        if (url === '/api/conversations') {
          return respond({
            lsCount: 1,
            trajectorySummaries: {
              'conv-a': { summary: 'Chat A', status: 'CASCADE_RUN_STATUS_IDLE', stepCount: 1, lastModifiedTime: '2026-12-30T10:00:00Z' },
              'conv-b': { summary: 'Chat B', status: 'CASCADE_RUN_STATUS_IDLE', stepCount: 1, lastModifiedTime: '2026-12-30T10:01:00Z' },
            },
          });
        }
        if (url === '/api/conversations/conv-a/permission') {
          return respond({ permissionMode: 'auto', effectivePermissionMode: 'auto', model: 'claude-opus' });
        }
        if (url === '/api/conversations/conv-b/permission') {
          return respond({ permissionMode: 'auto', effectivePermissionMode: 'auto', model: 'neon-low' });
        }
        if (url.includes('/steps')) return respond({ steps: [], offset: 0 });
        return respond({ ok: true, workspaceInfos: [] });
      },
      WebSocket: function MockWs() {
        this.close = () => {};
        this.send = () => {};
      },
      URLSearchParams,
      console,
      URLSearchParams,
      setInterval: () => 0,
      clearInterval() {},
      setTimeout: () => 0,
      clearTimeout() {},
      location: { protocol: 'http:', host: '127.0.0.1:8787', pathname: '/', search: '', hash: '', replace() {} },
    };

    for (const rel of [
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
    ]) {
      vm.runInNewContext(readFileSync(new URL(rel, import.meta.url), 'utf-8'), sandbox, { filename: rel });
    }
    const flush = async () => {
      for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
    };
    const openConv = async (id) => {
      convList.dispatch('click', {
        target: { closest: (sel) => (sel === '[data-conv-id]' ? { dataset: { convId: id } } : null) },
      });
      await flush();
    };
    await flush();

    // Default model on draft canvas
    assert.equal(modelLabel.textContent, 'Gemini Neon (High)');

    // Open conv-a -> loads conv-a's model (Claude Opus 4.6) from server metadata
    await openConv('conv-a');
    assert.equal(modelLabel.textContent, 'Claude Opus 4.6');

    // Switch to conv-b -> loads conv-b's model (Gemini Neon (Low)), NOT conv-a's Claude Opus
    await openConv('conv-b');
    assert.equal(modelLabel.textContent, 'Gemini Neon (Low)');

    // Switch back to conv-a -> restores Claude Opus 4.6 immediately
    await openConv('conv-a');
    assert.equal(modelLabel.textContent, 'Claude Opus 4.6');

    // New draft restores default model (Gemini Neon (High))
    btnNewConv.dispatch('click');
    await flush();
    assert.equal(modelLabel.textContent, 'Gemini Neon (High)');

    // Unsent manual model change on conv-b survives switching away and back
    await openConv('conv-b');
    modelPopover.dispatch('click', {
      stopPropagation() {},
      target: { closest: (sel) => (sel === '[data-pick-model]' ? { dataset: { pickModel: 'claude-opus' } } : null) },
    });
    assert.equal(modelLabel.textContent, 'Claude Opus 4.6');
    await openConv('conv-a');
    await openConv('conv-b');
    assert.equal(modelLabel.textContent, 'Claude Opus 4.6');
  });

  await test('Mobile sidebar quick-new (+) and workspace picker pass projectId when creating project conversations', async () => {
    const fetchCalls = [];
    const byId = new Map();
    const makeEl = (id = '') => {
      const classes = new Set();
      const attrs = new Map();
      const listeners = new Map();
      const el = {
        id,
        innerHTML: '',
        textContent: '',
        value: '',
        disabled: false,
        scrollTop: 0,
        scrollHeight: 100,
        clientHeight: 100,
        style: {},
        dataset: {},
        classList: {
          add: (...cs) => cs.forEach((c) => classes.add(c)),
          remove: (...cs) => cs.forEach((c) => classes.delete(c)),
          toggle: (c, force) => {
            if (force === undefined) {
              if (classes.has(c)) classes.delete(c);
              else classes.add(c);
            } else if (force) classes.add(c);
            else classes.delete(c);
          },
          contains: (c) => classes.has(c),
        },
        setAttribute: (k, v) => attrs.set(k, String(v)),
        getAttribute: (k) => attrs.get(k) ?? null,
        addEventListener: (ev, fn) => {
          if (!listeners.has(ev)) listeners.set(ev, []);
          listeners.get(ev).push(fn);
        },
        dispatch: (ev, payload = {}) => {
          for (const fn of listeners.get(ev) || []) fn(payload);
        },
        focus() {},
        querySelector: () => null,
        querySelectorAll: () => [],
      };
      if (id) byId.set(id, el);
      return el;
    };

    const convList = makeEl('conv-list');
    const wsPickerBtn = makeEl('btn-workspace-picker');
    const wsPopover = makeEl('workspace-popover');
    const wsPopoverList = makeEl('workspace-popover-list');
    const wsTriggerLabel = makeEl('ws-trigger-label');
    const newConvWorkspace = makeEl('new-conv-workspace');
    const composerInput = makeEl('composer-input');
    const sendForm = makeEl('send-form');
    makeEl('view-app');
    makeEl('chat-stream');
    makeEl('draft-canvas');
    makeEl('btn-send');
    makeEl('btn-composer-stop');

    const storage = new Map();
    const sandbox = {
      window: null,
      matchMedia: () => ({ matches: false, addEventListener() {} }),
      addEventListener() {},
      document: {
        documentElement: { setAttribute() {}, dataset: {} },
        body: { classList: { add() {}, remove() {}, toggle() {} } },
        hidden: false,
        visibilityState: 'visible',
        getElementById: (id) => byId.get(id) || makeEl(id),
        querySelector: () => null,
        querySelectorAll: () => [],
        addEventListener() {},
      },
      localStorage: {
        getItem: (k) => (storage.has(k) ? storage.get(k) : null),
        setItem: (k, v) => storage.set(k, String(v)),
        removeItem: (k) => storage.delete(k),
      },
      navigator: { clipboard: { writeText: async () => {} } },
      crypto: { randomUUID: () => 'opt-proj-1' },
      WebSocket: class FakeWS {
        addEventListener() {}
        send() {}
        close() {}
      },
      EventSource: undefined,
      fetch: async (url, opts = {}) => {
        const method = (opts.method || 'GET').toUpperCase();
        const body = opts.body ? JSON.parse(opts.body) : null;
        fetchCalls.push({ url, method, body });
        const respond = (obj) => ({ ok: true, status: 200, text: async () => JSON.stringify(obj), json: async () => obj });
        if (url === '/api/workspaces') {
          return respond({
            workspaceInfos: [
              {
                workspaceUri: 'file:///Volumes/dev/codex-romete-mobile',
                projectId: 'proj-codex',
                projectName: 'codex-romete-mobile',
              },
              {
                workspaceUri: 'file:///Volumes/dev/antigravity-remote-mobile',
                projectId: 'proj-ag',
                projectName: 'antigravity-remote-mobile',
              },
            ],
          });
        }
        if (url === '/api/models') {
          return respond({
            clientModelConfigs: [{ label: 'Gemini Neon (High)', modelOrAlias: { model: 'MODEL_PLACEHOLDER_M532' } }],
            defaultOverrideModelConfig: { modelOrAlias: { model: 'MODEL_PLACEHOLDER_M532' } },
          });
        }
        if (url === '/api/settings') return respond({ defaultPermissionMode: 'auto', workspacePermissionModes: {} });
        if (url === '/api/conversations' && method === 'GET') {
          return respond({
            trajectorySummaries: {
              'conv-1': {
                summary: 'Existing Codex Chat',
                status: 'CASCADE_RUN_STATUS_IDLE',
                lastModifiedTime: '2027-01-01T07:00:00Z',
                projectId: 'proj-codex',
                projectName: 'codex-romete-mobile',
                workspaces: [{ workspaceFolderAbsoluteUri: 'file:///Volumes/dev/codex-romete-mobile' }],
              },
            },
          });
        }
        if (url === '/api/conversations' && method === 'POST') {
          return respond({ cascadeId: 'conv-created-proj', projectId: body?.projectId || '' });
        }
        return respond({ ok: true });
      },
      console,
      URLSearchParams,
      setInterval: () => 0,
      clearInterval() {},
      setTimeout: () => 0,
      clearTimeout() {},
      location: { protocol: 'http:', host: '127.0.0.1:8787', pathname: '/', search: '', hash: '', replace() {} },
    };
    sandbox.window = sandbox;

    for (const rel of [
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
    ]) {
      vm.runInNewContext(readFileSync(new URL(rel, import.meta.url), 'utf-8'), sandbox, { filename: rel });
    }
    const flush = async () => {
      for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
    };
    await flush();

    // Sidebar renders data-group-new-project-id="proj-codex" on the group's + button
    assert.ok(convList.innerHTML.includes('data-group-new-project-id="proj-codex"'));

    // Click + on codex-romete-mobile group -> selects workspace & projectId
    convList.dispatch('click', {
      stopPropagation() {},
      target: {
        closest: (sel) =>
          sel === '[data-group-new-uri]'
            ? {
                dataset: {
                  groupNewUri: 'file:///Volumes/dev/codex-romete-mobile',
                  groupNewName: 'codex-romete-mobile',
                  groupNewProjectId: 'proj-codex',
                },
              }
            : null,
      },
    });
    assert.equal(wsTriggerLabel.textContent, 'codex-romete-mobile');
    assert.equal(newConvWorkspace.value, 'file:///Volumes/dev/codex-romete-mobile');

    // Submit first message -> POST /api/conversations includes projectId + workspaceFolderAbsoluteUri + model
    composerInput.value = '检查工作区';
    composerInput.dispatch('input');
    sendForm.dispatch('submit', { preventDefault() {} });
    await flush();

    const createCall = fetchCalls.find((c) => c.url === '/api/conversations' && c.method === 'POST');
    assert.equal(createCall?.body?.workspaceFolderAbsoluteUri, 'file:///Volumes/dev/codex-romete-mobile');
    assert.equal(createCall?.body?.projectId, 'proj-codex');
    assert.equal(createCall?.body?.model, 'MODEL_PLACEHOLDER_M532');

    // Workspace picker renders data-pick-project-id on project rows
    wsPickerBtn.dispatch('click', { stopPropagation() {} });
    assert.ok(wsPopoverList.innerHTML.includes('data-pick-project-id="proj-ag"'));
    wsPopover.dispatch('click', {
      stopPropagation() {},
      target: {
        closest: (sel) =>
          sel === '[data-pick-ws]'
            ? { dataset: { pickWs: 'file:///Volumes/dev/antigravity-remote-mobile', pickProjectId: 'proj-ag' } }
            : null,
      },
    });
    assert.equal(wsTriggerLabel.textContent, 'antigravity-remote-mobile');
  });

  await test('Desktop-parity approval cards render numbered options, persist grants, deny instruction & scope filters', async () => {
    const fetchCalls = [];
    const byId = new Map();
    const makeEl = (id = '') => {
      const classes = new Set();
      const attrs = new Map();
      const listeners = new Map();
      const el = {
        id,
        innerHTML: '',
        textContent: '',
        value: '',
        disabled: false,
        scrollTop: 0,
        scrollHeight: 100,
        clientHeight: 100,
        style: {},
        dataset: {},
        classList: {
          add: (...cs) => cs.forEach((c) => classes.add(c)),
          remove: (...cs) => cs.forEach((c) => classes.delete(c)),
          toggle: (c, force) => {
            if (force === undefined) {
              if (classes.has(c)) classes.delete(c);
              else classes.add(c);
            } else if (force) classes.add(c);
            else classes.delete(c);
          },
          contains: (c) => classes.has(c),
        },
        setAttribute: (k, v) => attrs.set(k, String(v)),
        getAttribute: (k) => attrs.get(k) ?? null,
        addEventListener: (ev, fn) => {
          if (!listeners.has(ev)) listeners.set(ev, []);
          listeners.get(ev).push(fn);
        },
        dispatch: (ev, payload = {}) => {
          for (const fn of listeners.get(ev) || []) fn(payload);
        },
        focus() {},
        querySelector: () => null,
        querySelectorAll: () => [],
      };
      if (id) byId.set(id, el);
      return el;
    };

    const convList = makeEl('conv-list');
    const chatStream = makeEl('chat-stream');
    makeEl('view-app');
    makeEl('draft-canvas');
    makeEl('btn-send');
    makeEl('btn-composer-stop');

    const cmdApprovalStep = {
      type: 'CORTEX_STEP_TYPE_RUN_COMMAND',
      status: 'CORTEX_STEP_STATUS_WAITING',
      metadata: {
        sourceTrajectoryStepInfo: { trajectoryId: 'traj-appr', stepIndex: 1 },
      },
      runCommand: {
        proposedCommandLine:
          'rsync -a --delete /Volumes/src/ /Users/apple/.codex/cache/ && diff -rq /Volumes/src /Users/apple/.codex/cache',
        cwd: '/Volumes/src',
      },
      requestedInteraction: {
        permission: {
          resource: {
            action: 'command',
            target:
              'rsync -a --delete /Volumes/src/ /Users/apple/.codex/cache/ && diff -rq /Volumes/src /Users/apple/.codex/cache',
          },
          actionDescription: 'overwrite Codex plugin cache from built plugin',
          reason:
            '`rsync -a --delete` overwrites and deletes pre-existing files in `/Users/apple/.codex/cache/` outside the workspace.',
          persistSuggestionType: 'PERSIST_SUGGESTION_TYPE_SUGGESTED',
          suggestedPersistPattern: 'rsync -a --delete /Volumes/src/ /Users/apple/.codex/cache/',
          persistMatchesConversation: true,
        },
      },
    };

    const storage = new Map();
    const sandbox = {
      window: null,
      matchMedia: () => ({ matches: false, addEventListener() {} }),
      addEventListener() {},
      document: {
        documentElement: { setAttribute() {}, dataset: {} },
        body: { classList: { add() {}, remove() {}, toggle() {} } },
        hidden: false,
        visibilityState: 'visible',
        getElementById: (id) => byId.get(id) || makeEl(id),
        querySelector: () => null,
        querySelectorAll: () => [],
        addEventListener() {},
      },
      localStorage: {
        getItem: (k) => (storage.has(k) ? storage.get(k) : null),
        setItem: (k, v) => storage.set(k, String(v)),
        removeItem: (k) => storage.delete(k),
      },
      navigator: { clipboard: { writeText: async () => {} } },
      crypto: { randomUUID: () => 'opt-appr-1' },
      WebSocket: class FakeWS {
        addEventListener() {}
        send() {}
        close() {}
      },
      EventSource: undefined,
      fetch: async (url, opts = {}) => {
        const method = (opts.method || 'GET').toUpperCase();
        const body = opts.body ? JSON.parse(opts.body) : null;
        fetchCalls.push({ url, method, body });
        const respond = (obj) => ({ ok: true, status: 200, text: async () => JSON.stringify(obj), json: async () => obj });
        if (url === '/api/conversations') {
          return respond({
            trajectorySummaries: {
              'conv-appr': {
                trajectoryId: 'traj-appr',
                summary: 'Approval Test',
                status: 'CASCADE_RUN_STATUS_RUNNING',
                waitingForUser: true,
                stepCount: 2,
                lastModifiedTime: '2026-01-01T00:00:00Z',
              },
            },
          });
        }
        if (url.includes('/api/conversations/conv-appr/steps')) {
          return respond({
            steps: [
              { type: 'CORTEX_STEP_TYPE_USER_INPUT', userInput: { items: [{ text: 'sync plugin' }] } },
              cmdApprovalStep,
            ],
            offset: 0,
            totalStepCount: 2,
          });
        }
        if (url.includes('/permission')) return respond({ permissionMode: 'review', effectivePermissionMode: 'review' });
        return respond({ ok: true, clientModelConfigs: [], workspaceInfos: [] });
      },
      console,
      URLSearchParams,
      setInterval: () => 0,
      clearInterval() {},
      setTimeout: () => 0,
      clearTimeout() {},
      location: { protocol: 'http:', host: '127.0.0.1:8787', pathname: '/', search: '', hash: '', replace() {} },
    };
    sandbox.window = sandbox;

    for (const rel of [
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
    ]) {
      vm.runInNewContext(readFileSync(new URL(rel, import.meta.url), 'utf-8'), sandbox, { filename: rel });
    }
    const flush = async () => {
      for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
    };
    await flush();

    // 1. Verify pure buildApprovalModel across Desktop spec variations
    const { buildApprovalModel } = sandbox.__AGLR_STREAM_UTILS;
    const plain = (v) => JSON.parse(JSON.stringify(v));

    const fullModel = buildApprovalModel(cmdApprovalStep, 1);
    assert.equal(fullModel.title, '允许 overwrite Codex plugin cache from built plugin?');
    assert.equal(fullModel.iconKind, 'terminal');
    assert.equal(fullModel.options.length, 4);
    assert.deepEqual(
      plain(fullModel.options.map((o) => [o.num, o.id])),
      [
        [1, 'once'],
        [2, 'conversation'],
        [3, 'global'],
        [4, 'deny'],
      ]
    );
    assert.equal(fullModel.options[0].labelPrefix, '是，仅允许这一次');
    assert.equal(fullModel.options[1].pattern, 'rsync -a --delete /Volumes/src/ /Users/apple/.codex/cache/');
    assert.deepEqual(plain(fullModel.options[2].payload), {
      allow: true,
      scope: 'PERMISSION_SCOPE_GLOBAL',
      persistGrants: { allow: ['command(rsync -a --delete /Volumes/src/ /Users/apple/.codex/cache/)'] },
    });
    assert.equal(fullModel.options[3].hasInput, true);

    // 1b. approvalScopeFilter restricts options (e.g. ONCE + PROJECT only, with onceCoversTask & reviewBypassLabel)
    const filteredModel = buildApprovalModel(
      {
        type: 'CORTEX_STEP_TYPE_GENERIC',
        status: 'CORTEX_STEP_STATUS_WAITING',
        requestedInteraction: {
          permission: {
            resource: { action: 'write_file', target: '/outside/file.txt' },
            actionDescription: 'write outside file',
            persistSuggestionType: 'PERSIST_SUGGESTION_TYPE_SUGGESTED',
            suggestedPersistPattern: '/outside',
            approvalScopeFilter: ['PERMISSION_SCOPE_ONCE', 'PERMISSION_SCOPE_PROJECT'],
            onceCoversTask: true,
            reviewBypassLabel: '是，并在接下来 15 分钟内跳过审查',
          },
        },
      },
      2
    );
    assert.deepEqual(
      plain(filteredModel.options.map((o) => o.id)),
      ['once', 'bypass', 'project', 'deny']
    );
    assert.equal(filteredModel.options[0].labelPrefix, '是，仅允许本次任务');
    assert.equal(filteredModel.options[1].payload.bypassReviewForDuration, true);
    assert.equal(filteredModel.options[2].payload.scope, 'PERMISSION_SCOPE_PROJECT');
    assert.deepEqual(plain(filteredModel.options[2].payload.persistGrants), { allow: ['write_file(/outside)'] });

    // 1c. PERSIST_SUGGESTION_TYPE_BLOCKED suppresses permanent always-allow option
    const blockedModel = buildApprovalModel(
      {
        type: 'CORTEX_STEP_TYPE_RUN_COMMAND',
        status: 'CORTEX_STEP_STATUS_WAITING',
        runCommand: { proposedCommandLine: 'sudo rm -rf /' },
        requestedInteraction: {
          permission: {
            resource: { action: 'command', target: 'sudo rm -rf /' },
            persistSuggestionType: 'PERSIST_SUGGESTION_TYPE_BLOCKED',
            approvalScopeFilter: ['PERMISSION_SCOPE_ONCE'],
          },
        },
      },
      3
    );
    assert.deepEqual(
      plain(blockedModel.options.map((o) => o.id)),
      ['once', 'deny']
    );

    // 2. Open conversation -> renders Desktop-parity approval card with 4 options + Skip + Submit
    convList.dispatch('click', {
      target: { closest: (sel) => (sel === '[data-conv-id]' ? { dataset: { convId: 'conv-appr' } } : null) },
    });
    await flush();

    assert.ok(chatStream.innerHTML.includes('is-desktop-prompt'));
    assert.ok(chatStream.innerHTML.includes('允许 overwrite Codex plugin cache from built plugin?'));
    assert.ok(chatStream.innerHTML.includes('appr-inline-code'));
    assert.ok(chatStream.innerHTML.includes('是，仅允许这一次'));
    assert.ok(chatStream.innerHTML.includes('是，并在此对话中始终允许'));
    assert.ok(chatStream.innerHTML.includes('是，并始终允许'));
    assert.ok(chatStream.innerHTML.includes('告诉智能体接下来该做什么'));
    assert.ok(chatStream.innerHTML.includes('data-appr-submit="skip"'));
    assert.ok(chatStream.innerHTML.includes('data-appr-submit="submit"'));

    // 3. Select option 3 ("global") and click Submit -> POST /command-action sends scope + persistGrants
    chatStream.dispatch('click', {
      target: {
        closest: (sel) =>
          sel === '[data-appr-opt]'
            ? { dataset: { apprKey: 'traj-appr:1', apprOpt: 'global', absIdx: '1' }, closest: () => null }
            : null,
      },
    });
    chatStream.dispatch('click', {
      target: {
        closest: (sel) =>
          sel === '[data-appr-submit]' ? { dataset: { apprSubmit: 'submit', absIdx: '1' } } : null,
      },
    });
    await flush();

    const submitCall = fetchCalls.find((c) => c.url === '/api/conversations/conv-appr/command-action');
    assert.ok(submitCall, 'should POST to /command-action');
    assert.deepEqual(plain(submitCall.body), {
      trajectoryId: 'traj-appr',
      stepIndex: 1,
      approved: true,
      allow: true,
      scope: 'PERMISSION_SCOPE_GLOBAL',
      persistGrants: { allow: ['command(rsync -a --delete /Volumes/src/ /Users/apple/.codex/cache/)'] },
    });

    // 3b. Typing in deny instruction input and pressing Enter sends userDenyInstruction
    chatStream.dispatch('input', {
      target: {
        closest: (sel) =>
          sel === '[data-appr-deny-input]'
            ? {
                value: '请先执行 dry-run 检查差异',
                dataset: { apprDenyInput: 'traj-appr:1', apprOpt: 'deny', absIdx: '1' },
                closest: () => null,
              }
            : null,
      },
    });
    chatStream.dispatch('keydown', {
      key: 'Enter',
      shiftKey: false,
      isComposing: false,
      preventDefault() {},
      target: {
        closest: (sel) =>
          sel === '[data-appr-deny-input]'
            ? {
                value: '请先执行 dry-run 检查差异',
                dataset: { apprDenyInput: 'traj-appr:1', apprOpt: 'deny', absIdx: '1' },
                closest: () => null,
              }
            : null,
      },
    });
    await flush();

    const denyCalls = fetchCalls.filter((c) => c.url === '/api/conversations/conv-appr/command-action');
    assert.equal(denyCalls.length, 2);
    assert.deepEqual(plain(denyCalls[1].body), {
      trajectoryId: 'traj-appr',
      stepIndex: 1,
      approved: false,
      allow: false,
      userDenyInstruction: '请先执行 dry-run 检查差异',
    });

    // 4. Verify English i18n renders translated Desktop labels
    sandbox.AGLR.i18n.setLang('en', { manual: false });
    const enModel = buildApprovalModel(cmdApprovalStep, 1);
    assert.equal(enModel.title, 'Allow overwrite Codex plugin cache from built plugin?');
    assert.equal(enModel.options[0].labelPrefix, 'Yes, allow once');
    assert.equal(enModel.options[1].labelPrefix, 'Yes, and always allow "');
    assert.equal(enModel.options[1].labelSuffix, '" in this conversation');
    assert.equal(enModel.options[2].labelPrefix, 'Yes, and always allow "');
    assert.equal(enModel.options[3].labelPrefix, 'No');
    assert.equal(enModel.options[3].placeholder, '(tell the agent what to do next)');
  });

  await test('Standalone checklist card renders outside work_group and toggles independently of thinking/activity group', () => {
    const sandbox = loadFrontendInVm();
    const { buildStreamBlocks } = sandbox.window.__AGLR_STREAM_UTILS;

    const checklistOnlySteps = [
      { type: 'CORTEX_STEP_TYPE_USER_INPUT', userInput: { items: [{ text: '制定执行计划' }] } },
      {
        type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
        status: 'CORTEX_STEP_STATUS_DONE',
        plannerResponse: {
          toolCalls: [
            {
              name: 'update_steps',
              argumentsJson: JSON.stringify({
                steps: [
                  { title: '调研桌面端', status: 'done' },
                  { title: '调整移动端渲染', status: 'in_progress' },
                ],
              }),
            },
          ],
        },
      },
    ];

    // Checklist without workItems does NOT create a fake empty work_group
    const onlyBuilt = buildStreamBlocks(checklistOnlySteps, 0, { running: true, respondedKeys: new Set() });
    assert.deepEqual(
      Array.from(onlyBuilt.blocks, (b) => b.kind),
      ['user', 'checklist']
    );

    // Checklist alongside a single thought keeps the single thought disclosure intact
    const withThoughtSteps = checklistOnlySteps.concat([
      {
        type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
        status: 'CORTEX_STEP_STATUS_DONE',
        plannerResponse: { thinking: '先检查组件结构', thinkingDuration: '2.1s' },
      },
    ]);
    const thoughtBuilt = buildStreamBlocks(withThoughtSteps, 0, { running: false, respondedKeys: new Set() });
    assert.deepEqual(
      Array.from(thoughtBuilt.blocks, (b) => b.kind),
      ['user', 'checklist', 'work_group']
    );

    const chatStream = { innerHTML: '', scrollTop: 0, scrollHeight: 0 };
    const state = {
      activeId: 'conv-chk',
      activeSummary: { trajectoryId: 'traj-chk', status: 'CASCADE_RUN_STATUS_RUNNING' },
      steps: withThoughtSteps.concat([
        {
          type: 'CORTEX_STEP_TYPE_RUN_COMMAND',
          status: 'CORTEX_STEP_STATUS_DONE',
          runCommand: { commandLine: 'npm test', exitCode: 0 },
        },
      ]),
      baseOffset: 0,
      hasMore: false,
      loadingOlder: false,
      optimisticMsgs: [],
      expandedKeys: new Set(),
      manualClosedKeys: new Set(),
      askDrafts: new Map(),
      rawTextByKey: new Map(),
      feedbackByKey: new Map(),
      wsConnected: true,
      wsStatusKnown: true,
      wsRunning: true,
      wsActiveSubagents: [],
      stickBottom: true,
    };
    const ctrl = sandbox.window.AGLR.stream.createStreamController({
      state,
      $: (id) => (id === 'chat-stream' ? chatStream : null),
      esc: sandbox.window.escHtml,
      renderMd: sandbox.window.renderMarkdown,
      isConversationRunning: () => state.wsRunning,
    });

    // Active turn: checklist is rendered as a standalone card outside .step-group and defaults to open
    ctrl.renderStream();
    assert.ok(chatStream.innerHTML.includes('class="checklist-card is-active" data-detail-key="gchk-u0" open'));
    assert.ok(chatStream.innerHTML.includes('class="step-group is-active" data-detail-key="work-u0"'));
    assert.equal(chatStream.innerHTML.includes('step-chk-details'), false);
    assert.equal(chatStream.innerHTML.includes('step-group-progress'), false);
    assert.ok(chatStream.innerHTML.indexOf('class="checklist-card') < chatStream.innerHTML.indexOf('class="step-group'));
    // Inside work_group, no 执行计划 duplicate appears
    const workGroupHtml = chatStream.innerHTML.slice(chatStream.innerHTML.indexOf('class="step-group'));
    assert.equal(workGroupHtml.includes('执行计划'), false);

    // Manually collapsing the active checklist persists across re-renders without opening work_group
    state.manualClosedKeys.add('gchk-u0');
    ctrl.renderStream();
    assert.ok(chatStream.innerHTML.includes('class="checklist-card is-active" data-detail-key="gchk-u0">'));
    assert.equal(chatStream.innerHTML.includes('data-detail-key="gchk-u0" open'), false);
    assert.equal(chatStream.innerHTML.includes('data-detail-key="work-u0" open'), false);

    // Completed turn: checklist defaults to collapsed and can be expanded independently
    state.wsRunning = false;
    state.manualClosedKeys.clear();
    ctrl.renderStream();
    assert.ok(chatStream.innerHTML.includes('class="checklist-card" data-detail-key="gchk-u0">'));
    assert.equal(chatStream.innerHTML.includes('data-detail-key="gchk-u0" open'), false);

    state.expandedKeys.add('gchk-u0');
    ctrl.renderStream();
    assert.ok(chatStream.innerHTML.includes('class="checklist-card" data-detail-key="gchk-u0" open'));
    assert.equal(chatStream.innerHTML.includes('data-detail-key="work-u0" open'), false);
  });
}
