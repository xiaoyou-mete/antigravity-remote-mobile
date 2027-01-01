/**
 * Stream block HTML renderers (user bubbles, assistant prose, collapsed
 * `work_group` timeline, remote approval cards, bottom `files-changed-card`)
 * and keyed incremental DOM reconciler (`patchStreamDom`).
 */
(() => {
  const AGLR = (window.AGLR = window.AGLR || {});
  const { SVG_ICONS } = AGLR;
  const { hashSig } = AGLR.utils;
  const t = (key, vars) => {
    if (AGLR.i18n) return AGLR.i18n.t(key, vars);
    if (!vars) return key;
    return String(key).replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
  };
  const {
    ACTIVE_STEP_STATUSES,
    getFilePermissionRequest,
    getPermissionRequest,
    getAskQuestionRequest,
    buildApprovalModel,
    stepSource,
    approvalKey,
    mergeWsStepsDelta,
    buildStreamBlocks,
  } = AGLR.timeline;

  function renderInlineReason(text, esc) {
    const raw = String(text || '');
    if (!raw) return '';
    let out = '';
    let last = 0;
    const re = /`([^`\n]+)`/g;
    let m;
    while ((m = re.exec(raw)) !== null) {
      if (m.index > last) out += esc(raw.slice(last, m.index));
      out += `<code class="appr-inline-code">${esc(m[1])}</code>`;
      last = m.index + m[0].length;
    }
    if (last < raw.length) out += esc(raw.slice(last));
    return out;
  }

  function highlightShellCommand(cmd, esc) {
    const raw = String(cmd || '');
    if (!raw) return '';
    const tokenRe = /("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|&&|\|\||;;|[|;()]|\s+|[^\s|;()&"']+)/g;
    let out = '';
    let expectCmd = true;
    let m;
    while ((m = tokenRe.exec(raw)) !== null) {
      const tok = m[0];
      if (/^\s+$/.test(tok)) {
        out += esc(tok);
      } else if (tok === '&&' || tok === '||' || tok === '|' || tok === ';' || tok === ';;' || tok === '(') {
        out += `<span class="hl-op">${esc(tok)}</span>`;
        expectCmd = true;
      } else if (tok === ')') {
        out += `<span class="hl-op">${esc(tok)}</span>`;
      } else if (tok[0] === '"' || tok[0] === "'") {
        out += `<span class="hl-str">${esc(tok)}</span>`;
        expectCmd = false;
      } else if (expectCmd && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tok)) {
        out += esc(tok);
      } else if (expectCmd) {
        out += `<span class="hl-kw">${esc(tok)}</span>`;
        expectCmd = false;
      } else if (/^-{1,2}[A-Za-z0-9][A-Za-z0-9._-]*$/.test(tok)) {
        out += `<span class="hl-flag">${esc(tok)}</span>`;
      } else {
        out += esc(tok);
      }
    }
    return out;
  }

  function createStreamController({ state, $, esc, renderMd, isConversationRunning, onRendered }) {
    const currentTrajId = () => state.activeSummary?.trajectoryId || state.activeId;

    function ensureAskDraft(key, questions) {
      if (!state.askDrafts.has(key)) {
        state.askDrafts.set(
          key,
          questions.map(() => ({ selected: new Set(), writeIn: '' }))
        );
      }
      return state.askDrafts.get(key);
    }

    function ensureApprovalDraft(key, options) {
      if (!state.approvalDrafts) state.approvalDrafts = new Map();
      let d = state.approvalDrafts.get(key);
      const list = Array.isArray(options) ? options : [];
      const validIds = new Set(list.map((o) => o.id));
      if (!d) {
        d = { selectedId: list[0]?.id || 'once', denyText: '' };
        state.approvalDrafts.set(key, d);
      } else if (list.length && !validIds.has(d.selectedId)) {
        d.selectedId = list[0].id;
      }
      return d;
    }

    function renderPermissionApprovalCard(step, absIdx) {
      const model = buildApprovalModel(step, absIdx);
      if (!model) return '';
      const isWaiting = step.status === 'CORTEX_STEP_STATUS_WAITING';
      const key = approvalKey(step, absIdx, currentTrajId());
      const alreadyResponded = state.respondedKeys.has(key);
      const activeWaiting = isWaiting && !alreadyResponded;
      const draft = ensureApprovalDraft(key, model.options);

      const iconSvg =
        model.iconKind === 'terminal'
          ? SVG_ICONS.terminal
          : model.iconKind === 'globe'
            ? SVG_ICONS.globe
            : model.iconKind === 'file'
              ? SVG_ICONS.file
              : SVG_ICONS.lock;

      let copyBtnHtml = '';
      if (model.codeText) {
        const copyKey = `copy-appr-${absIdx}`;
        state.rawTextByKey.set(copyKey, model.codeText);
        const copyTitle = model.isCommand ? t('复制命令') : t('复制内容');
        copyBtnHtml = `<button type="button" class="mini-copy-btn appr-copy-btn" data-copy-raw="${esc(copyKey)}" title="${esc(copyTitle)}" aria-label="${esc(copyTitle)}">${SVG_ICONS.copy}</button>`;
      }

      const reasonHtml = model.reason
        ? `<div class="appr-reason">${renderInlineReason(model.reason, esc)}</div>`
        : '';

      const codeHtml = model.codeText
        ? `<div class="appr-code-box${model.isCommand ? ' is-cmd' : ''}">` +
          `<pre class="appr-code-pre"><code>${
            model.isCommand ? highlightShellCommand(model.codeText, esc) : esc(model.codeText)
          }</code></pre>` +
          `${model.isDirectory ? `<span class="appr-dir-tag">${esc(t('(目录)'))}</span>` : ''}` +
          `</div>`
        : '';

      const cwdHtml = model.cwd ? `<div class="appr-cwd">cwd: ${esc(model.cwd)}</div>` : '';

      const optionsHtml = activeWaiting
        ? `<div class="appr-options" role="radiogroup" aria-label="${esc(model.title)}">${model.options
            .map((opt) => {
              const selected = draft.selectedId === opt.id;
              if (opt.hasInput) {
                return (
                  `<div class="appr-opt appr-opt-deny${selected ? ' selected' : ''}" role="radio" aria-checked="${selected ? 'true' : 'false'}" data-appr-key="${esc(key)}" data-appr-opt="${esc(opt.id)}" data-abs-idx="${absIdx}">` +
                  `<span class="appr-opt-num">${opt.num}</span>` +
                  `<span class="appr-opt-deny-prefix">${esc(opt.labelPrefix)}</span>` +
                  `<input type="text" class="appr-deny-input" value="${esc(draft.denyText || '')}" placeholder="${esc(opt.placeholder || '')}" data-appr-deny-input="${esc(key)}" data-appr-opt="${esc(opt.id)}" data-abs-idx="${absIdx}" autocomplete="off">` +
                  `</div>`
                );
              }
              return (
                `<button type="button" class="appr-opt${selected ? ' selected' : ''}" role="radio" aria-checked="${selected ? 'true' : 'false'}" data-appr-key="${esc(key)}" data-appr-opt="${esc(opt.id)}" data-abs-idx="${absIdx}">` +
                `<span class="appr-opt-num">${opt.num}</span>` +
                `<span class="appr-opt-label">${esc(opt.labelPrefix)}${
                  opt.pattern ? `<strong class="appr-opt-pattern">${esc(opt.pattern)}</strong>` : ''
                }${esc(opt.labelSuffix)}</span>` +
                `</button>`
              );
            })
            .join('')}</div>`
        : '';

      const footerHtml = activeWaiting
        ? `<div class="appr-footer">` +
          `<button type="button" class="appr-skip-btn" data-appr-submit="skip" data-abs-idx="${absIdx}">${esc(t('跳过'))}</button>` +
          `<button type="button" class="appr-submit-btn" data-appr-submit="submit" data-abs-idx="${absIdx}">` +
          `<span>${esc(t('提交'))}</span>` +
          `<span class="appr-submit-enter" aria-hidden="true">↵</span>` +
          `</button>` +
          `</div>`
        : '';

      return `
        <div class="approval-card is-desktop-prompt ${activeWaiting ? 'waiting' : ''}" data-approval-waiting="${activeWaiting ? '1' : '0'}" data-appr-key="${esc(key)}">
          <div class="appr-header">
            <span class="appr-head-ic svg-ic">${iconSvg}${activeWaiting ? '<span class="appr-head-dot" aria-hidden="true"></span>' : ''}</span>
            <div class="appr-title">${esc(model.title)}</div>
            ${!activeWaiting ? `<span class="approval-badge">${esc(t('已处理'))}</span>` : ''}
            ${copyBtnHtml}
          </div>
          ${reasonHtml}
          ${codeHtml}
          ${cwdHtml}
          ${optionsHtml}
          ${footerHtml}
        </div>`;
    }

    function renderCommandCard(step, absIdx, stitchedOutput) {
      const cmd = step.runCommand;
      if (!cmd) return '';
      const isWaiting = step.status === 'CORTEX_STEP_STATUS_WAITING';
      const key = approvalKey(step, absIdx, currentTrajId());
      const alreadyResponded = state.respondedKeys.has(key);
      if (isWaiting && !alreadyResponded) {
        return renderPermissionApprovalCard(step, absIdx);
      }

      const command = cmd.commandLine || cmd.command || cmd.proposedCommandLine || '';
      const output = stitchedOutput || cmd.combinedOutput?.full || cmd.output || '';
      const exitCode = cmd.exitCode;
      const isRunningStep = ACTIVE_STEP_STATUSES.has(step.status || '');
      const expKey = `cmd-${absIdx}`;
      const expanded = state.expandedKeys.has(expKey);
      const copyKey = `copy-cmd-${absIdx}`;
      state.rawTextByKey.set(copyKey, output ? `$ ${command}\n${output}` : command);

      let statusCls = '';
      let badgeHtml = '';
      if (isRunningStep && exitCode === undefined) {
        statusCls = 'running';
        badgeHtml = `<span class="approval-badge run">${esc(t('运行中'))}</span>`;
      } else if (exitCode === 0) {
        statusCls = 'ok';
        badgeHtml = '<span class="approval-badge ok">0</span>';
      } else if (typeof exitCode === 'number') {
        statusCls = 'fail';
        badgeHtml = `<span class="approval-badge fail">exit ${exitCode}</span>`;
      }

      return `
        <div class="approval-card cmd-card ${statusCls}" data-approval-waiting="0">
          <div class="cmd-head-row">
            <button type="button" class="approval-head" data-toggle-key="${esc(expKey)}">
              <span class="approval-icon svg-ic">${SVG_ICONS.terminal}</span>
              <code class="approval-title">${esc(command || t('(命令)'))}</code>
              ${badgeHtml}
              ${output ? `<span class="card-chevron${expanded ? ' open' : ''}">${SVG_ICONS.chevron}</span>` : ''}
            </button>
            <button type="button" class="mini-copy-btn" data-copy-raw="${esc(copyKey)}" title="${esc(t('复制命令'))}" aria-label="${esc(t('复制命令'))}">${SVG_ICONS.copy}</button>
          </div>
          ${cmd.cwd ? `<div class="approval-sub">${esc(cmd.cwd)}</div>` : ''}
          ${output && expanded ? `<pre class="approval-output">${esc(output)}</pre>` : ''}
        </div>`;
    }

    function renderFilePermissionCard(step, absIdx) {
      return renderPermissionApprovalCard(step, absIdx);
    }

    function renderGenericPermissionCard(step, absIdx) {
      return renderPermissionApprovalCard(step, absIdx);
    }

    function renderAskQuestionCard(step, absIdx, ask) {
      const isWaiting = step.status === 'CORTEX_STEP_STATUS_WAITING';
      const key = approvalKey(step, absIdx, currentTrajId());
      const alreadyResponded = state.respondedKeys.has(key);
      const questions = ask.questions || [];
      const drafts = ensureAskDraft(key, questions);

      const qsHtml = questions
        .map((q, qi) => {
          const d = drafts[qi];
          const optsHtml = (q.options || [])
            .map((opt, oi) => {
              const oid = opt.id || opt.text || `${qi}-${oi}`;
              const sel = d.selected.has(oid);
              return `<button type="button" class="ask-opt ${sel ? 'selected' : ''}" data-ask-key="${esc(key)}" data-q-idx="${qi}" data-opt-id="${esc(oid)}" data-multi="${q.isMultiSelect ? '1' : '0'}"><span class="ask-opt-num">${oi + 1}</span><span class="ask-opt-txt">${esc(opt.text || oid)}</span></button>`;
            })
            .join('');
          return `
            <div class="ask-q-item">
              <div class="ask-q-title">${esc(q.question || '')}</div>
              ${optsHtml ? `<div class="ask-options">${optsHtml}</div>` : ''}
              ${
                isWaiting && !alreadyResponded
                  ? `<input class="ask-writein" type="text" placeholder="${esc(t('或输入自定义回答…'))}" value="${esc(d.writeIn)}" data-ask-writein="${esc(key)}" data-q-idx="${qi}">`
                  : ''
              }
            </div>`;
        })
        .join('');

      return `
        <div class="approval-card ${isWaiting && !alreadyResponded ? 'waiting' : ''}" data-approval-waiting="${isWaiting && !alreadyResponded ? '1' : '0'}">
          <div class="approval-head static">
            <span class="approval-icon svg-ic">${SVG_ICONS.question}</span>
            <span class="approval-title prose">${esc(t('需要你的确认'))}</span>
            ${isWaiting && !alreadyResponded ? `<span class="approval-badge wait">${esc(t('等待回复'))}</span>` : `<span class="approval-badge">${esc(t('已提交'))}</span>`}
          </div>
          <div class="ask-block">${qsHtml}</div>
          ${
            isWaiting && !alreadyResponded
              ? `<div class="approval-actions">
                  <button type="button" class="btn-deny" data-ask-submit="cancel" data-abs-idx="${absIdx}">${esc(t('跳过'))}</button>
                  <button type="button" class="btn-approve" data-ask-submit="send" data-abs-idx="${absIdx}">${esc(t('提交回答'))}</button>
                </div>`
              : ''
          }
        </div>`;
    }

    function renderWorkCommandItem(it) {
      const cmdKey = `gcmd-${it.absIdx}`;
      const isOpen = state.expandedKeys.has(cmdKey);
      const copyKey = `copy-gcmd-${it.absIdx}`;
      state.rawTextByKey.set(copyKey, it.output ? `$ ${it.command}\n${it.output}` : it.command);

      let badgeHtml = '';
      if (it.isRunning && it.exitCode === undefined) {
        badgeHtml = `<span class="step-mini-badge run">${esc(t('运行中'))}</span>`;
      } else if (it.exitCode === 0) {
        badgeHtml = '<span class="step-mini-badge ok">0</span>';
      } else if (typeof it.exitCode === 'number') {
        badgeHtml = `<span class="step-mini-badge fail">exit ${it.exitCode}</span>`;
      }

      const displayTitle = it.summary ? it.summary : it.command;
      return `
        <details class="step-cmd-details" data-detail-key="${esc(cmdKey)}"${isOpen ? ' open' : ''}>
          <summary class="step-timeline-item clickable">
            <span class="step-row-ic cmd">${SVG_ICONS.terminal}</span>
            <code class="step-cmd-inline">${esc(displayTitle)}</code>
            ${badgeHtml}
            <span class="card-chevron sm">${SVG_ICONS.chevron}</span>
          </summary>
          <div class="step-cmd-panel">
            <div class="step-cmd-bar">
              <code class="step-cmd-full">${esc(it.command)}</code>
              <button type="button" class="mini-copy-btn" data-copy-raw="${esc(copyKey)}" title="${esc(t('复制命令与输出'))}" aria-label="${esc(t('复制命令'))}">${SVG_ICONS.copy}</button>
            </div>
            ${it.cwd ? `<div class="step-cmd-cwd">cwd: ${esc(it.cwd)}</div>` : ''}
            ${it.output ? `<pre class="step-cmd-out">${esc(it.output)}</pre>` : `<div class="step-cmd-empty">${esc(t('无控制台输出'))}</div>`}
          </div>
        </details>`;
    }

    function renderWorkSubagentItem(it) {
      const subKey = `gsub-${it.absIdx}`;
      const isOpen = state.expandedKeys.has(subKey);
      const hasPrompt = it.subagent.items.some((s) => s.prompt);
      const st = it.step?.status || '';
      const isAct = ACTIVE_STEP_STATUSES.has(st) || st === 'CORTEX_STEP_STATUS_WAITING';
      const badge = isAct ? `<span class="step-mini-badge run">${esc(t('运行中'))}</span>` : '';
      const rowIc = it.subagent.isBrowser ? SVG_ICONS.globe : SVG_ICONS.subagent;

      if (!hasPrompt) {
        return `
          <div class="step-timeline-item">
            <span class="step-row-ic">${rowIc}</span>
            <span class="step-row-verb">${esc(it.subagent.title)}</span>
            ${badge}
          </div>`;
      }

      const detailHtml = it.subagent.items
        .map(
          (s) => `
            <div class="step-sub-detail">
              <div class="subagent-item-row">
                <span class="subagent-item-role">${esc(s.role)}</span>
                <span class="subagent-type-tag">${esc(s.typeName)}</span>
              </div>
              ${s.prompt ? `<pre class="step-cmd-out">${esc(s.prompt)}</pre>` : ''}
            </div>`
        )
        .join('');

      return `
        <details class="step-cmd-details" data-detail-key="${esc(subKey)}"${isOpen ? ' open' : ''}>
          <summary class="step-timeline-item clickable">
            <span class="step-row-ic">${rowIc}</span>
            <span class="step-row-verb">${esc(it.subagent.title)}</span>
            ${badge}
            <span class="card-chevron sm">${SVG_ICONS.chevron}</span>
          </summary>
          <div class="step-cmd-panel">${detailHtml}</div>
        </details>`;
    }

    function isChecklistOpen(turnKey, isActive) {
      const chkKey = `gchk-${turnKey}`;
      if (state.expandedKeys.has(chkKey)) return true;
      if (state.manualClosedKeys?.has?.(chkKey)) return false;
      return Boolean(isActive);
    }

    function renderChecklistBlock(block) {
      const chkKey = `gchk-${block.turnKey}`;
      const isOpen = isChecklistOpen(block.turnKey, block.isActive);
      const steps = Array.isArray(block.steps) ? block.steps : [];
      const doneCnt = steps.filter((s) => s.status === 'done').length;
      const totalCnt = steps.length;
      const allDone = totalCnt > 0 && doneCnt === totalCnt;
      const inProg = steps.find((s) => s.status === 'in_progress');
      const rows = steps
        .map((s) => {
          const st = s.status;
          const icon =
            st === 'done' ? '✓' : st === 'in_progress' ? '◉' : st === 'failed' ? '✕' : st === 'skipped' ? '–' : '○';
          return `<div class="chk-row ${esc(st)}"><span class="chk-ic" aria-hidden="true">${icon}</span><span class="chk-txt">${esc(s.title)}</span></div>`;
        })
        .join('');

      const progressRingCls = allDone ? ' done' : inProg ? ' active' : '';
      const badgeCls = allDone ? ' ok' : block.isActive ? ' run' : '';
      const currentHtml = inProg ? `<span class="checklist-card-current">${esc(inProg.title)}</span>` : '';

      return `
        <details class="checklist-card${block.isActive ? ' is-active' : ''}${allDone ? ' is-done' : ''}" data-detail-key="${esc(chkKey)}"${isOpen ? ' open' : ''}>
          <summary class="checklist-card-head">
            <span class="checklist-card-left">
              <span class="step-ring-ic${progressRingCls}" aria-hidden="true">${allDone ? '✓' : ''}</span>
              <span class="checklist-card-title">${esc(t('执行计划'))}</span>
              <span class="step-mini-badge${badgeCls}">${doneCnt}/${totalCnt}</span>
              ${currentHtml}
            </span>
            <span class="card-chevron sm">${SVG_ICONS.chevron}</span>
          </summary>
          <div class="checklist-card-body">${rows}</div>
        </details>`;
    }

    function renderWorkGroupBlock(block) {
      const grpKey = block.key;
      const isOpen = state.expandedKeys.has(grpKey);

      if (block.items.length === 1 && block.items[0].kind === 'thought') {
        return `
          <details class="thought-disclosure${block.isActive ? ' is-active' : ''}" data-detail-key="${esc(grpKey)}"${isOpen ? ' open' : ''}>
            <summary class="thought-summary">
              <span class="card-chevron">${SVG_ICONS.chevron}</span>
              <span class="thought-label">${esc(block.primary)}</span>
              ${block.badge ? `<span class="step-group-badge">${esc(block.badge)}</span>` : ''}
            </summary>
            <div class="thought-prose md">${renderMd(block.items[0].thinking)}</div>
          </details>`;
      }

      const parts = [];

      for (const it of block.items) {
        if (it.kind === 'thought') {
          const thKey = `gth-${it.absIdx}`;
          const thOpen = state.expandedKeys.has(thKey);
          const label = it.duration ? t('思考 {duration}', { duration: it.duration }) : t('思考');
          parts.push(`
            <details class="group-thought" data-detail-key="${esc(thKey)}"${thOpen ? ' open' : ''}>
              <summary class="step-timeline-item clickable">
                <span class="step-row-ic">${SVG_ICONS.thought}</span>
                <span class="step-row-verb">${esc(label)}</span>
                <span class="card-chevron sm">${SVG_ICONS.chevron}</span>
              </summary>
              <div class="thought-prose md">${renderMd(it.thinking)}</div>
            </details>`);
        } else if (it.kind === 'command') {
          parts.push(renderWorkCommandItem(it));
        } else if (it.kind === 'subagent') {
          parts.push(renderWorkSubagentItem(it));
        } else if (it.kind === 'edit_trace') {
          const stat =
            it.adds > 0 || it.dels > 0
              ? `<span class="diff-stat">${it.adds > 0 ? `<span class="diff-add">+${it.adds}</span>` : ''}${it.dels > 0 ? `<span class="diff-del">-${it.dels}</span>` : ''}</span>`
              : '';
          parts.push(`
            <div class="step-timeline-item">
              <span class="step-row-ic">${SVG_ICONS.edit}</span>
              <span class="step-row-verb">${esc(t('修改'))}</span>
              <code class="step-row-target">${esc(it.fileName)}</code>
              ${stat}
            </div>`);
        } else if (it.kind === 'error_trace') {
          const errKey = `gerr-${it.absIdx}`;
          const errOpen = state.expandedKeys.has(errKey);
          const preview = String(it.text || '').split('\n')[0].slice(0, 72);
          const detailLines = [
            it.text || '',
            it.code ? `Code: ${it.code}` : '',
            it.detail || '',
            it.errorId ? `Error ID: ${it.errorId}` : '',
          ]
            .filter(Boolean)
            .join('\n');
          parts.push(`
            <details class="step-cmd-details" data-detail-key="${esc(errKey)}"${errOpen ? ' open' : ''}>
              <summary class="step-timeline-item clickable">
                <span class="step-row-ic warn">${SVG_ICONS.warnTriangle}</span>
                <span class="step-note-preview">${esc(preview || t('临时错误（已重试）'))}</span>
                <span class="card-chevron sm">${SVG_ICONS.chevron}</span>
              </summary>
              <div class="step-cmd-panel"><pre class="step-cmd-out">${esc(detailLines)}</pre></div>
            </details>`);
        } else if (it.kind === 'note') {
          const noteKey = `gnote-${it.absIdx}`;
          const noteOpen = state.expandedKeys.has(noteKey);
          const firstLine = it.body.split('\n')[0].slice(0, 60);
          parts.push(`
            <details class="group-thought" data-detail-key="${esc(noteKey)}"${noteOpen ? ' open' : ''}>
              <summary class="step-timeline-item clickable">
                <span class="step-row-ic">${SVG_ICONS.spark}</span>
                <span class="step-note-preview">${esc(firstLine)}</span>
                <span class="card-chevron sm">${SVG_ICONS.chevron}</span>
              </summary>
              <div class="thought-prose md">${renderMd(it.body)}</div>
            </details>`);
        } else {
          const ic = SVG_ICONS[it.icon] || SVG_ICONS.spark;
          parts.push(`
            <div class="step-timeline-item">
              <span class="step-row-ic">${ic}</span>
              <span class="step-row-verb">${esc(it.verb)}</span>
              ${it.primary ? `<code class="step-row-target">${esc(it.primary)}</code>` : ''}
              ${it.meta ? `<span class="step-row-meta">${esc(it.meta)}</span>` : ''}
            </div>`);
        }
      }

      return `
        <details class="step-group${block.isActive ? ' is-active' : ''}" data-detail-key="${esc(grpKey)}"${isOpen ? ' open' : ''}>
          <summary class="step-group-summary">
            <span class="step-group-title">${esc(block.primary)}</span>
            ${block.badge ? `<span class="step-group-badge">${esc(block.badge)}</span>` : ''}
            <span class="card-chevron sm">${SVG_ICONS.chevron}</span>
          </summary>
          <div class="step-group-body">${parts.join('')}</div>
        </details>`;
    }

    function renderFileChangesBlock(block) {
      const cardKey = block.key;
      const isOpen = state.expandedKeys.has(cardKey);
      const totalStat =
        block.totalAdds > 0 || block.totalDels > 0
          ? `<span class="diff-stat">${block.totalAdds > 0 ? `<span class="diff-add">+${block.totalAdds}</span>` : ''}${block.totalDels > 0 ? `<span class="diff-del">-${block.totalDels}</span>` : ''}</span>`
          : '';

      const filesHtml = block.files
        .map((f, idx) => {
          const fKey = `fdiff-${block.turnKey}-${idx}`;
          const fOpen = state.expandedKeys.has(fKey);
          const fStat =
            f.adds > 0 || f.dels > 0
              ? `<span class="diff-stat">${f.adds > 0 ? `<span class="diff-add">+${f.adds}</span>` : ''}${f.dels > 0 ? `<span class="diff-del">-${f.dels}</span>` : ''}</span>`
              : '';
          const hasDiff = f.diffLines.length > 0;
          const diffHtml = hasDiff
            ? `<div class="diff-view"><div class="diff-lines">${f.diffLines
                .map((l) => {
                  const cls =
                    l.type === 'UNIFIED_DIFF_LINE_TYPE_INSERT'
                      ? 'ins'
                      : l.type === 'UNIFIED_DIFF_LINE_TYPE_DELETE'
                        ? 'del'
                        : l.type === 'UNIFIED_DIFF_LINE_TYPE_HUNK_HEADER'
                          ? 'hdr'
                          : 'ctx';
                  const text = l.text || '';
                  if (cls === 'hdr') {
                    return `<div class="diff-line hdr"><span class="diff-hdr-txt">${esc(text)}</span></div>`;
                  }
                  const prefix = cls === 'ins' ? '+' : cls === 'del' ? '-' : ' ';
                  const lineNum = cls === 'del' ? (l.oldNo ?? '') : (l.newNo ?? l.oldNo ?? '');
                  return `<div class="diff-line ${cls}"><span class="diff-ln">${lineNum}</span><span class="diff-pfx">${prefix}</span><span class="diff-txt">${esc(text)}</span></div>`;
                })
                .join('')}${f.truncatedCount > 0 ? `<div class="diff-line hdr"><span class="diff-hdr-txt">${esc(t('··· 已省略剩余 {count} 行 ···', { count: f.truncatedCount }))}</span></div>` : ''}</div></div>`
            : `<div class="step-cmd-empty">${esc(t('暂无可预览的 Diff 行'))}</div>`;

          return `
            <details class="file-diff-item" data-detail-key="${esc(fKey)}"${fOpen ? ' open' : ''}>
              <summary class="file-diff-row">
                <span class="file-status-tag ${f.isNew ? 'added' : 'mod'}">${f.isNew ? 'A' : 'M'}</span>
                <code class="file-diff-name">${esc(f.fileName)}</code>
                ${f.dirHint ? `<span class="file-diff-dir">${esc(f.dirHint)}</span>` : ''}
                ${fStat}
                <span class="card-chevron sm">${SVG_ICONS.chevron}</span>
              </summary>
              ${diffHtml}
            </details>`;
        })
        .join('');

      return `
        <details class="files-changed-card" data-detail-key="${esc(cardKey)}"${isOpen ? ' open' : ''}>
          <summary class="files-changed-head">
            <span class="files-changed-left">
              <span class="files-changed-title">${esc(t('{count} 个文件改动', { count: block.files.length }))}</span>
              ${totalStat}
              <span class="card-chevron sm">${SVG_ICONS.chevron}</span>
            </span>
            <span class="files-review-chip" aria-hidden="true">
              <span class="svg-ic">${SVG_ICONS.file}</span>
              <span>${esc(t('查看'))}</span>
            </span>
          </summary>
          <div class="files-changed-list">${filesHtml}</div>
        </details>`;
    }

    function getFeedbackRating(absIdx) {
      if (!state.feedbackByKey || !state.activeId) return '';
      return state.feedbackByKey.get(`${state.activeId}:${absIdx}`) || '';
    }

    function renderAssistantActionsHtml(block) {
      if (!block.body.trim() || block.isStreaming || block.isTurnActive) return '';
      const copyKey = `copy-asst-${block.absIdx}`;
      state.rawTextByKey.set(copyKey, block.body);
      const rating = getFeedbackRating(block.absIdx);
      const msgIdAttr = block.messageId ? ` data-message-id="${esc(block.messageId)}"` : '';
      return (
        `<div class="assistant-actions">` +
        `<button type="button" class="msg-icon-action" data-copy-raw="${esc(copyKey)}" title="${esc(t('复制回复内容'))}" aria-label="${esc(t('复制回复内容'))}">${SVG_ICONS.copy}</button>` +
        `<button type="button" class="msg-icon-action" data-fork-step="${block.absIdx}" title="${esc(t('从此处 Fork 新会话'))}" aria-label="${esc(t('从此处 Fork 新会话'))}">${SVG_ICONS.fork}</button>` +
        `<button type="button" class="msg-icon-action${rating === 'up' ? ' active-up' : ''}" data-feedback-dir="up" data-abs-idx="${block.absIdx}"${msgIdAttr} title="${esc(t('点赞'))}" aria-label="${esc(t('点赞'))}" aria-pressed="${rating === 'up' ? 'true' : 'false'}">${SVG_ICONS.thumbUp}</button>` +
        `<button type="button" class="msg-icon-action${rating === 'down' ? ' active-down' : ''}" data-feedback-dir="down" data-abs-idx="${block.absIdx}"${msgIdAttr} title="${esc(t('点踩'))}" aria-label="${esc(t('点踩'))}" aria-pressed="${rating === 'down' ? 'true' : 'false'}">${SVG_ICONS.thumbDown}</button>` +
        `</div>`
      );
    }

    function renderBrowserNoticeBlock(block) {
      const label = t('已启动 {role}', { role: block.role || t('浏览器任务') });
      return `
        <div class="browser-launch-row${block.isActive ? ' is-active' : ''}">
          <span class="browser-launch-ic">${SVG_ICONS.globe}</span>
          <span class="browser-launch-text">${esc(label)}</span>
        </div>`;
    }

    function renderAssistantBlock(block) {
      const mdHtml = block.body.trim() ? renderMd(block.body, { streaming: block.isStreaming }) : '';
      const actionsHtml = renderAssistantActionsHtml(block);

      return `
        <article class="msg-assistant">
          <div class="assistant-prose md${block.isStreaming ? ' is-streaming' : ''}">${mdHtml}</div>
          <div class="assistant-foot">${actionsHtml}</div>
        </article>`;
    }

    function renderErrorBlock(block) {
      const detKey = `errdet-${block.absIdx}`;
      const detOpen = state.expandedKeys.has(detKey);
      const hasPrefix = /^error\b/i.test(block.text || '');
      const hasDetail = Boolean(block.detail || block.code);
      const idHtml = block.errorId ? `<div class="msg-error-id">Error ID: ${esc(block.errorId)}</div>` : '';

      if (!hasDetail) {
        return `
          <div class="msg-error" role="alert">
            <div class="msg-error-main">
              ${hasPrefix ? '' : '<span class="msg-error-prefix">Error</span>'}
              <span class="msg-error-text">${esc(block.text)}</span>
            </div>
            ${idHtml}
          </div>`;
      }

      const detailText = [block.code ? `Code: ${block.code}` : '', block.detail || ''].filter(Boolean).join('\n');
      return `
        <details class="msg-error" data-detail-key="${esc(detKey)}" role="alert"${detOpen ? ' open' : ''}>
          <summary class="msg-error-summary">
            <div class="msg-error-main">
              ${hasPrefix ? '' : '<span class="msg-error-prefix">Error</span>'}
              <span class="msg-error-text">${esc(block.text)}</span>
              <span class="card-chevron sm">${SVG_ICONS.chevron}</span>
            </div>
            ${idHtml}
          </summary>
          <pre class="msg-error-pre">${esc(detailText)}</pre>
        </details>`;
    }

    function normalizeMediaEntry(entry) {
      if (!entry) return null;
      if (typeof entry === 'string') {
        return { src: entry, fullSrc: entry, fallbackSrc: '', alt: t('附件图片') };
      }
      if (typeof entry === 'object' && typeof entry.src === 'string' && entry.src) {
        return {
          src: entry.src,
          fullSrc: typeof entry.fullSrc === 'string' && entry.fullSrc ? entry.fullSrc : entry.src,
          fallbackSrc: typeof entry.fallbackSrc === 'string' ? entry.fallbackSrc : '',
          alt: typeof entry.alt === 'string' && entry.alt ? entry.alt : t('附件图片'),
        };
      }
      return null;
    }

    function mediaSig(media) {
      if (!Array.isArray(media) || !media.length) return '0';
      return media
        .map((m) => (typeof m === 'string' ? m.slice(0, 48) : `${m?.src || ''}|${m?.fallbackSrc ? 1 : 0}`))
        .join(',');
    }

    function renderUserBlock(text, media, extraCls = '', statusLabel = '', opts = null) {
      const normalized = Array.isArray(media) ? media.map(normalizeMediaEntry).filter(Boolean) : [];
      const mediaHtml = normalized.length
        ? `<div class="msg-media${normalized.length === 1 ? ' single' : ''}">${normalized
            .map(
              (m) =>
                `<img src="${esc(m.src)}" data-full-src="${esc(m.fullSrc)}"${m.fallbackSrc ? ` data-fallback-src="${esc(m.fallbackSrc)}"` : ''} alt="${esc(m.alt)}" loading="lazy">`
            )
            .join('')}</div>`
        : '';
      const bubbleHtml =
        `<div class="msg-user${extraCls ? ` ${extraCls}` : ''}">` +
        mediaHtml +
        (text ? `<div class="msg-user-text">${esc(text)}</div>` : '') +
        (statusLabel ? `<div class="msg-user-status">${esc(statusLabel)}</div>` : '') +
        `</div>`;

      const absIdx = opts && typeof opts.absIdx === 'number' ? opts.absIdx : -1;
      if (absIdx < 0) return bubbleHtml;

      const copyKey = `copy-user-${absIdx}`;
      if (text) state.rawTextByKey.set(copyKey, text);
      const locked = Boolean(opts?.running);
      const copyBtnHtml = text
        ? `<button type="button" class="msg-icon-action" data-copy-raw="${esc(copyKey)}" title="${esc(t('复制消息'))}" aria-label="${esc(t('复制消息'))}">${SVG_ICONS.copy}</button>`
        : '';
      const undoTitle = locked ? t('任务运行中，请先停止再撤回') : t('撤回此条消息');
      const undoBtnHtml = `<button type="button" class="msg-icon-action" data-undo-step="${absIdx}" data-undo-copy-key="${esc(text ? copyKey : '')}" title="${esc(undoTitle)}" aria-label="${esc(t('撤回此条消息'))}"${locked ? ' disabled' : ''}>${SVG_ICONS.undo}</button>`;

      return `<div class="msg-user-wrap">${bubbleHtml}<div class="user-actions">${copyBtnHtml}${undoBtnHtml}</div></div>`;
    }

    function ensureStreamInner(container) {
      let inner = container.querySelector ? container.querySelector('.chat-stream-inner') : null;
      if (!inner && typeof document.createElement === 'function') {
        container.innerHTML = '';
        inner = document.createElement('div');
        inner.className = 'chat-stream-inner';
        inner.id = 'chat-stream-inner';
        container.appendChild(inner);

        if (typeof ResizeObserver === 'function') {
          state.streamObserver?.disconnect?.();
          state.streamObserver = new ResizeObserver(() => {
            if (state.stickBottom && !state.loadingOlder) {
              container.scrollTop = container.scrollHeight;
            }
          });
          state.streamObserver.observe(inner);
        }
      }
      return inner;
    }

    function createBlockNode(descriptor) {
      const tpl = document.createElement('div');
      tpl.innerHTML = descriptor.html.trim();
      const el = tpl.firstElementChild || tpl;
      el.dataset.blockKey = descriptor.key;
      el.dataset.blockSig = descriptor.sig;
      return el;
    }

    function patchAssistantNode(existingEl, descriptor) {
      const proseEl = existingEl.querySelector?.('.assistant-prose');
      const footEl = existingEl.querySelector?.('.assistant-foot');
      if (!proseEl || !footEl) return false;

      const block = descriptor.assistantData;
      const mdHtml = block.body.trim() ? renderMd(block.body, { streaming: block.isStreaming }) : '';
      if (proseEl.innerHTML !== mdHtml) proseEl.innerHTML = mdHtml;
      proseEl.classList.toggle('is-streaming', Boolean(block.isStreaming));

      const actionsHtml = renderAssistantActionsHtml(block);
      if (footEl.innerHTML !== actionsHtml) footEl.innerHTML = actionsHtml;

      existingEl.dataset.blockSig = descriptor.sig;
      return true;
    }

    function patchStreamDom(container, descriptors) {
      const inner = ensureStreamInner(container);
      if (!inner || !inner.children) {
        container.innerHTML = descriptors.map((d) => d.html).join('\n');
        return;
      }

      const existingByKey = new Map();
      for (const child of Array.from(inner.children)) {
        const k = child.dataset?.blockKey;
        if (k) existingByKey.set(k, child);
        else inner.removeChild(child);
      }

      const activeEl = document.activeElement;
      const wantedKeys = new Set();

      for (let idx = 0; idx < descriptors.length; idx++) {
        const desc = descriptors[idx];
        wantedKeys.add(desc.key);
        const existing = existingByKey.get(desc.key);

        if (existing) {
          if (inner.children[idx] !== existing) {
            inner.insertBefore(existing, inner.children[idx] || null);
          }
          if (existing.dataset.blockSig !== desc.sig) {
            if (activeEl && existing.contains?.(activeEl) && activeEl.tagName === 'INPUT') {
              continue;
            }
            if (desc.assistantData && patchAssistantNode(existing, desc)) {
              continue;
            }
            const fresh = createBlockNode(desc);
            inner.replaceChild(fresh, existing);
            existingByKey.set(desc.key, fresh);
          }
        } else {
          const fresh = createBlockNode(desc);
          inner.insertBefore(fresh, inner.children[idx] || null);
          existingByKey.set(desc.key, fresh);
        }
      }

      for (const [k, el] of existingByKey) {
        if (!wantedKeys.has(k) && el.parentNode === inner) {
          inner.removeChild(el);
        }
      }
    }

    function renderStream() {
      const container = $('chat-stream');
      if (!container || (!state.activeId && !state.optimisticMsgs.length)) return;

      const running = isConversationRunning();
      const trajId = currentTrajId();
      const activeSubagents =
        state.wsConnected && state.wsStatusKnown
          ? Array.isArray(state.wsActiveSubagents)
            ? state.wsActiveSubagents
            : []
          : Array.isArray(state.activeSummary?.activeSubagents)
            ? state.activeSummary.activeSubagents
            : [];
      const { blocks, activeFocus, activeSubagentStatus } = buildStreamBlocks(state.steps, state.baseOffset, {
        running,
        respondedKeys: state.respondedKeys,
        trajectoryId: trajId,
        activeSubagents,
      });
      const descriptors = [];

      if (state.hasMore) {
        const sig = `${state.loadingOlder ? 1 : 0}:${state.baseOffset}`;
        descriptors.push({
          key: 'load-older',
          sig,
          html: `<div class="load-older-wrap"><button type="button" class="pill-btn" id="btn-load-older">${esc(state.loadingOlder ? t('加载中…') : t('加载更早消息'))}</button></div>`,
        });
      }

      let hasWaitingApproval = false;
      let isStreamingBody = false;

      for (const b of blocks) {
        if (b.kind === 'file_perm') {
          const k = approvalKey(b.step, b.absIdx, trajId);
          const wait = b.step.status === 'CORTEX_STEP_STATUS_WAITING' && !state.respondedKeys.has(k);
          if (wait) hasWaitingApproval = true;
          const apprSel = state.approvalDrafts?.get?.(k)?.selectedId || '';
          const p = b.step.requestedInteraction?.permission;
          descriptors.push({
            key: b.key,
            sig: `${b.step.status || ''}:${wait ? 1 : 0}:${apprSel}:${b.fpr.absolutePathUri || ''}:${hashSig(p?.suggestedPersistPattern || '')}:${hashSig(p?.reason || '')}`,
            html: renderFilePermissionCard(b.step, b.absIdx, b.fpr),
          });
        } else if (b.kind === 'gen_perm') {
          const k = approvalKey(b.step, b.absIdx, trajId);
          const wait = b.step.status === 'CORTEX_STEP_STATUS_WAITING' && !state.respondedKeys.has(k);
          if (wait) hasWaitingApproval = true;
          const apprSel = state.approvalDrafts?.get?.(k)?.selectedId || '';
          descriptors.push({
            key: b.key,
            sig: `${b.step.status || ''}:${wait ? 1 : 0}:${apprSel}:${b.perm.resource?.target || ''}:${hashSig(b.perm.suggestedPersistPattern || '')}:${hashSig(b.perm.reason || '')}`,
            html: renderGenericPermissionCard(b.step, b.absIdx, b.perm),
          });
        } else if (b.kind === 'ask_question') {
          const k = approvalKey(b.step, b.absIdx, trajId);
          const wait = b.step.status === 'CORTEX_STEP_STATUS_WAITING' && !state.respondedKeys.has(k);
          if (wait) hasWaitingApproval = true;
          const drafts = ensureAskDraft(k, b.ask.questions || []);
          const draftSig = drafts.map((d) => [...d.selected].join(',')).join('|');
          descriptors.push({
            key: b.key,
            sig: `${b.step.status || ''}:${wait ? 1 : 0}:${draftSig}`,
            html: renderAskQuestionCard(b.step, b.absIdx, b.ask),
          });
        } else if (b.kind === 'user') {
          descriptors.push({
            key: b.key,
            sig: `${hashSig(`${b.text}|${mediaSig(b.media)}`)}:${b.absIdx}:${running ? 1 : 0}`,
            html: renderUserBlock(b.text, b.media, '', '', { absIdx: b.absIdx, running }),
          });
        } else if (b.kind === 'assistant') {
          if (b.isStreaming) isStreamingBody = true;
          const fb = getFeedbackRating(b.absIdx);
          descriptors.push({
            key: b.key,
            sig: `${hashSig(b.body)}:${b.isStreaming ? 1 : 0}:${b.isTurnActive ? 1 : 0}:${fb}`,
            html: renderAssistantBlock(b),
            assistantData: b,
          });
        } else if (b.kind === 'checklist') {
          const isOpen = isChecklistOpen(b.turnKey, b.isActive);
          const chkSig = (b.steps || []).map((s) => `${s.status}:${s.title}`).join('|');
          descriptors.push({
            key: b.key,
            sig: `${hashSig(chkSig)}:${b.isActive ? 1 : 0}:${isOpen ? 1 : 0}`,
            html: renderChecklistBlock(b),
          });
        } else if (b.kind === 'work_group') {
          const itemsSig = b.items
            .map(
              (it) =>
                `${it.kind}:${it.absIdx}:${it.verb || ''}:${it.primary || it.command || it.fileName || it.text || ''}:${it.exitCode ?? ''}:${it.isRunning ? 1 : 0}:${(it.output || it.thinking || it.body || it.detail || '').length}`
            )
            .join('|');
          descriptors.push({
            key: b.key,
            sig: `${hashSig(itemsSig)}:${b.primary}:${b.badge}:${b.isActive ? 1 : 0}`,
            html: renderWorkGroupBlock(b),
          });
        } else if (b.kind === 'browser_notice') {
          descriptors.push({
            key: b.key,
            sig: `${b.role}:${b.isActive ? 1 : 0}`,
            html: renderBrowserNoticeBlock(b),
          });
        } else if (b.kind === 'command') {
          const k = approvalKey(b.step, b.absIdx, trajId);
          const wait = b.step.status === 'CORTEX_STEP_STATUS_WAITING' && !state.respondedKeys.has(k);
          if (wait) hasWaitingApproval = true;
          const exp = state.expandedKeys.has(`cmd-${b.absIdx}`);
          const apprSel = wait ? state.approvalDrafts?.get?.(k)?.selectedId || '' : '';
          const p = b.step.requestedInteraction?.permission;
          descriptors.push({
            key: b.key,
            sig: `${b.step.status || ''}:${b.step.runCommand?.exitCode ?? ''}:${wait ? 1 : 0}:${apprSel}:${exp ? 1 : 0}:${hashSig(p?.suggestedPersistPattern || '')}:${hashSig(p?.reason || '')}:${hashSig(b.stitchedOutput || b.step.runCommand?.combinedOutput?.full || b.step.runCommand?.output || '')}`,
            html: renderCommandCard(b.step, b.absIdx, b.stitchedOutput),
          });
        } else if (b.kind === 'file_changes') {
          const filesSig = b.files.map((f) => `${f.fileKey}:${f.adds}:${f.dels}:${f.diffLines.length}`).join('|');
          descriptors.push({
            key: b.key,
            sig: hashSig(filesSig),
            html: renderFileChangesBlock(b),
          });
        } else if (b.kind === 'error') {
          descriptors.push({
            key: b.key,
            sig: hashSig(`${b.text}|${b.code || ''}|${b.detail || ''}|${b.errorId || ''}`),
            html: renderErrorBlock(b),
          });
        }
      }

      for (const m of state.optimisticMsgs) {
        descriptors.push({
          key: `opt-${m.optimisticId}`,
          sig: `${m.status}:${hashSig(m.text)}:${hashSig(mediaSig(m.media))}`,
          html: renderUserBlock(
            m.text,
            m.media || [],
            m.status === 'failed' ? 'failed' : 'pending',
            m.status === 'failed' ? t('发送失败') : t('发送中…')
          ),
        });
      }

      const lastBlock = blocks.length ? blocks[blocks.length - 1] : null;
      const hasSendingOptimistic = state.optimisticMsgs.some((m) => m.status === 'sending');
      const isEffectivelyRunning = Boolean(running || activeSubagentStatus);
      const tailWorkGroupCoversWorking = Boolean(
        !hasWaitingApproval &&
          !hasSendingOptimistic &&
          !activeSubagentStatus &&
          lastBlock &&
          lastBlock.kind === 'work_group' &&
          lastBlock.isActive
      );

      if ((isEffectivelyRunning || hasSendingOptimistic) && !tailWorkGroupCoversWorking) {
        if (activeSubagentStatus && !hasWaitingApproval) {
          const statusLabel = activeSubagentStatus.isBrowser ? t('正在使用浏览器') : t('子代理运行中');
          const detail = activeSubagentStatus.role || activeSubagentStatus.title || '';
          const statusIcon = activeSubagentStatus.isBrowser ? SVG_ICONS.globe : SVG_ICONS.subagent;
          descriptors.push({
            key: 'stream-working',
            sig: `subagent:${activeSubagentStatus.isBrowser ? 1 : 0}:${statusLabel}:${detail}`,
            html:
              `<div class="stream-working is-subagent" role="status">` +
              `<span class="working-ic svg-ic">${statusIcon}</span>` +
              `<span class="working-shimmer">${esc(statusLabel)}</span>` +
              (detail ? `<span class="working-focus">· ${esc(detail)}</span>` : '') +
              `</div>`,
          });
        } else {
          const showFocus = Boolean(activeFocus && !isStreamingBody);
          const statusText = hasWaitingApproval ? 'Waiting for approval' : 'Working';
          descriptors.push({
            key: 'stream-working',
            sig: `${statusText}:${showFocus ? activeFocus : ''}`,
            html:
              `<div class="stream-working${hasWaitingApproval ? ' is-waiting' : ''}" role="status">` +
              `<span class="${hasWaitingApproval ? 'working-wait-text' : 'working-shimmer'}">${esc(statusText)}</span>` +
              (showFocus ? `<span class="working-focus">· ${esc(activeFocus)}</span>` : '') +
              `</div>`,
          });
        }
      }

      if (!descriptors.length) {
        descriptors.push({
          key: 'empty-stream',
          sig: 'empty',
          html: `<div class="list-empty">${esc(t('等待首条消息…'))}</div>`,
        });
      }

      patchStreamDom(container, descriptors);
      onRendered?.();
      if (state.stickBottom) {
        container.scrollTop = container.scrollHeight;
      }
    }

    function scheduleRenderStream() {
      if (state.renderScheduled) return;
      state.renderScheduled = true;
      const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : (fn) => setTimeout(fn, 0);
      raf(() => {
        state.renderScheduled = false;
        renderStream();
      });
    }

    return {
      ensureAskDraft,
      ensureApprovalDraft,
      renderStream,
      scheduleRenderStream,
    };
  }

  AGLR.stream = {
    getFilePermissionRequest,
    getPermissionRequest,
    getAskQuestionRequest,
    buildApprovalModel,
    stepSource,
    approvalKey,
    mergeWsStepsDelta,
    buildStreamBlocks,
    createStreamController,
  };
})();
