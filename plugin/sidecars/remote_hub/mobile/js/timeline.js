/**
 * Language Server TrajectoryStep-to-turn normalization (`buildStreamBlocks`),
 * WebSocket overlap merging (`mergeWsStepsDelta`), permission step extractors,
 * and live planner content extraction.
 */
(() => {
  const AGLR = (window.AGLR = window.AGLR || {});
  const {
    baseName,
    shortDirPath,
    textFromItems,
    formatDurationLabel,
    formatElapsedMs,
    parseToolArgsJson,
  } = AGLR.utils;
  const { FILE_EDIT_TOOL_NAMES, computeLineDiff, extractFileChangeFromStep } = AGLR.diff;
  const { isVisibleConversation, groupConversations } = AGLR.sidebar;
  const t = (key, vars) => {
    if (AGLR.i18n) return AGLR.i18n.t(key, vars);
    if (!vars) return key;
    return String(key).replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
  };

  const SUBAGENT_TOOL_NAMES = new Set([
    'invoke_subagent',
    'define_subagent',
    'manage_subagents',
    'send_message',
    'browser_subagent',
  ]);
  const ACTIVE_STEP_STATUSES = new Set([
    'CORTEX_STEP_STATUS_GENERATING',
    'CORTEX_STEP_STATUS_RUNNING',
    'CORTEX_STEP_STATUS_PENDING',
    'CORTEX_STEP_STATUS_QUEUED',
  ]);
  const TERMINAL_STEP_STATUSES = new Set([
    'CORTEX_STEP_STATUS_DONE',
    'CORTEX_STEP_STATUS_CANCELED',
    'CORTEX_STEP_STATUS_ERROR',
    'CORTEX_STEP_STATUS_INTERRUPTED',
    'CORTEX_STEP_STATUS_INVALID',
  ]);

  const PERMISSION_SCOPE_BY_NUM = {
    1: 'PERMISSION_SCOPE_ONCE',
    2: 'PERMISSION_SCOPE_CONVERSATION',
    3: 'PERMISSION_SCOPE_WORKSPACE',
    4: 'PERMISSION_SCOPE_GLOBAL',
    5: 'PERMISSION_SCOPE_PROJECT',
  };

  function normalizePermissionScope(raw) {
    if (typeof raw === 'number' && Number.isInteger(raw) && PERMISSION_SCOPE_BY_NUM[raw]) {
      return PERMISSION_SCOPE_BY_NUM[raw];
    }
    if (typeof raw === 'string') {
      const s = raw.trim().toUpperCase();
      if (
        s === 'PERMISSION_SCOPE_ONCE' ||
        s === 'PERMISSION_SCOPE_CONVERSATION' ||
        s === 'PERMISSION_SCOPE_WORKSPACE' ||
        s === 'PERMISSION_SCOPE_GLOBAL' ||
        s === 'PERMISSION_SCOPE_PROJECT'
      ) {
        return s;
      }
    }
    return '';
  }

  function normalizePersistSuggestionType(raw) {
    if (raw === 1) return 'suggested';
    if (raw === 2) return 'blocked';
    if (typeof raw === 'string') {
      const s = raw.trim().toUpperCase();
      if (s === 'PERSIST_SUGGESTION_TYPE_SUGGESTED') return 'suggested';
      if (s === 'PERSIST_SUGGESTION_TYPE_BLOCKED') return 'blocked';
    }
    return 'unspecified';
  }

  function stripActionGrantWrapper(raw, action) {
    const s = String(raw || '').trim();
    const act = String(action || '').trim();
    if (act && s.startsWith(`${act}(`) && s.endsWith(')')) {
      return s.slice(act.length + 1, -1);
    }
    return s;
  }

  function formatPersistGrantString(raw, action) {
    const s = String(raw || '').trim();
    const act = String(action || '').trim();
    if (!s || !act) return '';
    if (s.startsWith(`${act}(`) && s.endsWith(')')) return s;
    if (act === 'custom') return '';
    return `${act}(${s})`;
  }

  function formatReviewBypassDurationLabel(raw) {
    if (!raw) return '';
    let secs = 0;
    if (typeof raw === 'object') {
      secs = Number(raw.seconds || 0) + Number(raw.nanos || 0) / 1e9;
    } else if (typeof raw === 'string') {
      const m = /([\d.]+)\s*s/i.exec(raw.trim());
      if (m) secs = parseFloat(m[1]);
    } else if (typeof raw === 'number') {
      secs = raw;
    }
    if (!Number.isFinite(secs) || secs <= 0) return '';
    if (secs >= 3600) {
      const hrs = Math.round(secs / 3600);
      return t('{h}小时', { h: hrs });
    }
    if (secs >= 60) {
      const mins = Math.round(secs / 60);
      return t('{n}分钟', { n: mins });
    }
    return `${Math.round(secs)}s`;
  }

  function splitPatternTemplate(templateKey, pattern) {
    if (!pattern) return { labelPrefix: t(templateKey), pattern: '', labelSuffix: '' };
    const sentinel = '\u0000';
    const rendered = t(templateKey, { pattern: sentinel });
    const idx = rendered.indexOf(sentinel);
    if (idx < 0) return { labelPrefix: rendered, pattern: '', labelSuffix: '' };
    return {
      labelPrefix: rendered.slice(0, idx),
      pattern,
      labelSuffix: rendered.slice(idx + 1),
    };
  }

  function formatAllowActionTitle(desc) {
    const clean = String(desc || '').trim().replace(/[?？]+$/, '');
    return clean ? t('允许 {action}?', { action: clean }) : '';
  }

  function formatBlockReason(raw) {
    const s = String(raw || '').trim();
    if (!s || s === 'BLOCK_REASON_UNSPECIFIED') return '';
    if (s === 'BLOCK_REASON_OUTSIDE_WORKSPACE') return t('位于工作区外');
    if (s === 'BLOCK_REASON_GITIGNORED') return t('被 .gitignore 忽略');
    return s.replace(/^BLOCK_REASON_/, '').replace(/_/g, ' ').toLowerCase();
  }

  function getLegacyFilePermissionRequest(step) {
    return (
      step.filePermissionRequest ||
      step.viewFile?.filePermissionRequest ||
      step.listDirectory?.filePermissionRequest ||
      step.codeAction?.filePermissionRequest ||
      step.grepSearch?.filePermissionRequest ||
      step.viewFileOutline?.filePermissionRequest ||
      step.viewCodeItem?.filePermissionRequest ||
      null
    );
  }

  function getFilePermissionRequest(step) {
    const fpr = getLegacyFilePermissionRequest(step);

    if (fpr) {
      return {
        ...fpr,
        action: fpr.action || (step.codeAction ? 'write_file' : 'read_file'),
        responseKind: 'filePermission',
      };
    }

    const isRunCmd = step.type === 'CORTEX_STEP_TYPE_RUN_COMMAND' && Boolean(step.runCommand);
    const perm = step.requestedInteraction?.permission;
    if (!isRunCmd && perm?.resource && (perm.resource.action === 'read_file' || perm.resource.action === 'write_file')) {
      return {
        absolutePathUri: perm.resource.target || '',
        isDirectory: false,
        action: perm.resource.action,
        responseKind: 'permission',
        perm,
      };
    }
    return null;
  }

  function getPermissionRequest(step) {
    return step.requestedInteraction?.permission || null;
  }

  function buildApprovalModel(step, absIdx = 0) {
    if (!step || typeof step !== 'object') return null;
    const perm = getPermissionRequest(step);
    const legacyFpr = getLegacyFilePermissionRequest(step);
    const cmd = step.type === 'CORTEX_STEP_TYPE_RUN_COMMAND' && step.runCommand ? step.runCommand : null;

    if (!perm && !legacyFpr && !cmd) return null;

    const action = String(
      perm?.resource?.action ||
        (cmd ? 'command' : '') ||
        legacyFpr?.action ||
        (step.codeAction ? 'write_file' : '')
    ).trim();
    const isCommand = Boolean(cmd || action === 'command' || action === 'unsandboxed');
    const isUrl = action === 'read_url' || action === 'execute_url' || action === 'download_url';
    const isFile = Boolean(legacyFpr || action === 'read_file' || action === 'write_file');
    const iconKind = isCommand ? 'terminal' : isUrl ? 'globe' : isFile ? 'file' : 'lock';

    const tcArgs = parseToolArgsJson(step.metadata?.toolCall?.argumentsJson) || {};
    const toolSummary = String(step.metadata?.toolSummary || tcArgs.toolSummary || '').trim();

    let title = '';
    if (perm?.actionDescription && String(perm.actionDescription).trim()) {
      title = formatAllowActionTitle(perm.actionDescription);
    } else if (action === 'unsandboxed') {
      title = toolSummary ? formatAllowActionTitle(toolSummary) : t('允许在沙箱外运行此命令?');
    } else if (isCommand) {
      title = toolSummary ? formatAllowActionTitle(toolSummary) : t('允许运行此命令?');
    } else if (action === 'write_file') {
      title = t('允许写入此路径?');
    } else if (action === 'read_file') {
      title = t('允许读取此路径?');
    } else if (legacyFpr) {
      title = t('允许访问此路径?');
    } else if (action === 'read_url') {
      title = t('允许访问此网页?');
    } else if (action === 'execute_url') {
      title = t('允许在此网站执行操作?');
    } else if (action === 'download_url') {
      title = t('允许从此链接下载?');
    } else if (action === 'mcp') {
      title = toolSummary ? formatAllowActionTitle(toolSummary) : t('允许调用此 MCP 工具?');
    } else {
      title = toolSummary ? formatAllowActionTitle(toolSummary) : t('允许执行此操作?');
    }

    const reason = String(
      perm?.reason ||
        perm?.workflowCall?.workflowDescription ||
        perm?.triggerSource?.detail ||
        formatBlockReason(legacyFpr?.blockReason) ||
        ''
    ).trim();

    const codeText = String(
      (cmd ? cmd.proposedCommandLine || cmd.commandLine || cmd.command || '' : '') ||
        perm?.resource?.target ||
        legacyFpr?.absolutePathUri ||
        step.metadata?.toolCall?.name ||
        ''
    ).trim();
    const cwd = String(cmd?.cwd || '').trim();
    const isDirectory = Boolean(legacyFpr?.isDirectory);

    const options = [];
    let responseKind = 'permission';
    let absolutePathUri = '';

    if (legacyFpr && !perm) {
      responseKind = 'filePermission';
      absolutePathUri = String(legacyFpr.absolutePathUri || '').trim();
      options.push({
        id: 'once',
        kind: 'allow',
        labelPrefix: t('是，仅允许这一次'),
        pattern: '',
        labelSuffix: '',
        payload: { allow: true, scope: 1 },
      });
      const convParts = absolutePathUri
        ? splitPatternTemplate('是，并在此对话中始终允许“{pattern}”', absolutePathUri)
        : { labelPrefix: t('是，并在此对话中始终允许'), pattern: '', labelSuffix: '' };
      options.push({
        id: 'conversation',
        kind: 'allow',
        ...convParts,
        payload: { allow: true, scope: 2 },
      });
      options.push({
        id: 'deny',
        kind: 'deny',
        labelPrefix: t('否'),
        pattern: '',
        labelSuffix: '',
        hasInput: false,
        placeholder: '',
        payload: { allow: false, scope: 0 },
      });
    } else if (perm) {
      responseKind = 'permission';
      const persistType = normalizePersistSuggestionType(perm.persistSuggestionType);
      const rawFilter = Array.isArray(perm.approvalScopeFilter) ? perm.approvalScopeFilter : [];
      const scopeFilter = [];
      for (const s of rawFilter) {
        const norm = normalizePermissionScope(s);
        if (norm && !scopeFilter.includes(norm)) scopeFilter.push(norm);
      }
      const hasFilter = scopeFilter.length > 0;
      const allowsScope = (sc) => !hasFilter || scopeFilter.includes(sc);

      const target = String(perm.resource?.target || codeText || '').trim();
      const suggested = String(perm.suggestedPersistPattern || '').trim();
      const canUseSuggested = persistType !== 'blocked' && Boolean(suggested);
      const convPatternRaw = canUseSuggested ? suggested : target;
      const convDisplayPattern = stripActionGrantWrapper(convPatternRaw, action);
      const convGrantStr = canUseSuggested ? formatPersistGrantString(suggested, action) : '';

      const persistPatternRaw = suggested || target;
      const persistDisplayPattern = stripActionGrantWrapper(persistPatternRaw, action);
      const persistGrantStr = formatPersistGrantString(persistPatternRaw, action);

      if (allowsScope('PERMISSION_SCOPE_ONCE')) {
        options.push({
          id: 'once',
          kind: 'allow',
          labelPrefix: perm.onceCoversTask ? t('是，仅允许本次任务') : t('是，仅允许这一次'),
          pattern: '',
          labelSuffix: '',
          payload: { allow: true, scope: 'PERMISSION_SCOPE_ONCE' },
        });
      }

      if (perm.reviewBypassLabel || perm.reviewBypassDuration) {
        const durLabel = formatReviewBypassDurationLabel(perm.reviewBypassDuration);
        const bypassText =
          String(perm.reviewBypassLabel || '').trim() ||
          (durLabel ? t('是，并在接下来的 {duration} 内跳过审查', { duration: durLabel }) : t('是，并暂时跳过审查'));
        options.push({
          id: 'bypass',
          kind: 'allow',
          labelPrefix: bypassText,
          pattern: '',
          labelSuffix: '',
          payload: { allow: true, scope: 'PERMISSION_SCOPE_ONCE', bypassReviewForDuration: true },
        });
      }

      if (allowsScope('PERMISSION_SCOPE_CONVERSATION')) {
        const convParts =
          convDisplayPattern && persistType !== 'blocked'
            ? splitPatternTemplate('是，并在此对话中始终允许“{pattern}”', convDisplayPattern)
            : { labelPrefix: t('是，并在此对话中始终允许'), pattern: '', labelSuffix: '' };
        options.push({
          id: 'conversation',
          kind: 'allow',
          ...convParts,
          payload: {
            allow: true,
            scope: 'PERMISSION_SCOPE_CONVERSATION',
            ...(convGrantStr ? { persistGrants: { allow: [convGrantStr] } } : {}),
          },
        });
      }

      if (persistType !== 'blocked') {
        const persistScopes = [];
        if (hasFilter) {
          for (const sc of ['PERMISSION_SCOPE_PROJECT', 'PERMISSION_SCOPE_WORKSPACE', 'PERMISSION_SCOPE_GLOBAL']) {
            if (scopeFilter.includes(sc)) persistScopes.push(sc);
          }
        } else if (persistType === 'suggested' || Boolean(suggested)) {
          persistScopes.push('PERMISSION_SCOPE_GLOBAL');
        }

        const scopeMeta = {
          PERMISSION_SCOPE_PROJECT: {
            id: 'project',
            withPattern: '是，并在此项目中始终允许“{pattern}”',
            plain: '是，并在此项目中始终允许',
          },
          PERMISSION_SCOPE_WORKSPACE: {
            id: 'workspace',
            withPattern: '是，并在此工作区中始终允许“{pattern}”',
            plain: '是，并在此工作区中始终允许',
          },
          PERMISSION_SCOPE_GLOBAL: {
            id: 'global',
            withPattern: '是，并始终允许“{pattern}”',
            plain: '是，并始终允许',
          },
        };

        for (const sc of persistScopes) {
          const meta = scopeMeta[sc];
          if (!meta) continue;
          const parts = persistDisplayPattern
            ? splitPatternTemplate(meta.withPattern, persistDisplayPattern)
            : { labelPrefix: t(meta.plain), pattern: '', labelSuffix: '' };
          options.push({
            id: meta.id,
            kind: 'allow',
            ...parts,
            payload: {
              allow: true,
              scope: sc,
              ...(persistGrantStr ? { persistGrants: { allow: [persistGrantStr] } } : {}),
            },
          });
        }
      }

      options.push({
        id: 'deny',
        kind: 'deny',
        labelPrefix: t('否'),
        pattern: '',
        labelSuffix: '',
        hasInput: true,
        placeholder: t('（告诉智能体接下来该做什么）'),
        payload: { allow: false },
      });
    } else {
      // Legacy RUN_COMMAND step without PermissionInteractionSpec
      responseKind = 'permission';
      options.push({
        id: 'once',
        kind: 'allow',
        labelPrefix: t('是，仅允许这一次'),
        pattern: '',
        labelSuffix: '',
        payload: { allow: true, scope: 'PERMISSION_SCOPE_ONCE' },
      });
      options.push({
        id: 'deny',
        kind: 'deny',
        labelPrefix: t('否'),
        pattern: '',
        labelSuffix: '',
        hasInput: true,
        placeholder: t('（告诉智能体接下来该做什么）'),
        payload: { allow: false },
      });
    }

    const numberedOptions = options.map((opt, idx) => ({ ...opt, num: idx + 1 }));

    return {
      absIdx,
      iconKind,
      title,
      reason,
      codeText,
      isCommand,
      cwd,
      isDirectory,
      action,
      responseKind,
      absolutePathUri,
      options: numberedOptions,
    };
  }

  function getAskQuestionRequest(step) {
    const req = step.askQuestion || step.requestedInteraction?.askQuestion;
    return req && Array.isArray(req.questions) && req.questions.length > 0 ? req : null;
  }

  function stepSource(step, absIndex, fallbackTrajectoryId = '') {
    const info = step.metadata?.sourceTrajectoryStepInfo;
    return {
      trajectoryId: info?.trajectoryId || fallbackTrajectoryId,
      stepIndex: typeof info?.stepIndex === 'number' ? info.stepIndex : absIndex,
    };
  }

  function approvalKey(step, absIdx, fallbackTrajectoryId = '') {
    const src = stepSource(step, absIdx, fallbackTrajectoryId);
    return `${src.trajectoryId}:${src.stepIndex}`;
  }

  function mergeWsStepsDelta(currentSteps, baseOffset, endOffset, deltaOffset, newSteps) {
    const cur = Array.isArray(currentSteps) ? currentSteps : [];
    const incoming = Array.isArray(newSteps) ? newSteps : [];
    if (!incoming.length) {
      return { applied: false, steps: cur, baseOffset, endOffset };
    }
    const curBase = typeof baseOffset === 'number' ? baseOffset : 0;
    const curEnd = typeof endOffset === 'number' ? endOffset : curBase + cur.length;
    const dOff = typeof deltaOffset === 'number' ? deltaOffset : curEnd;
    const dEnd = dOff + incoming.length;

    if (dOff >= curBase) {
      if (dOff > curEnd) {
        const nextSteps = cur.concat(incoming);
        return { applied: true, steps: nextSteps, baseOffset: curBase, endOffset: dEnd };
      }
      const keepPrefix = Math.max(0, dOff - curBase);
      const keepSuffixFrom = Math.max(0, dEnd - curBase);
      const merged = cur.slice(0, keepPrefix).concat(incoming, cur.slice(keepSuffixFrom));
      return {
        applied: true,
        steps: merged,
        baseOffset: curBase,
        endOffset: curBase + merged.length,
      };
    }

    if (dEnd >= curBase) {
      const keepSuffixFrom = dEnd - curBase;
      const merged = incoming.concat(cur.slice(keepSuffixFrom));
      return {
        applied: true,
        steps: merged,
        baseOffset: dOff,
        endOffset: dOff + merged.length,
      };
    }

    return { applied: false, steps: cur, baseOffset: curBase, endOffset: curEnd };
  }

  function extractSubagentData(step, fallbackToolCall) {
    const type = step.type || '';
    const isBrowserStep = type === 'CORTEX_STEP_TYPE_BROWSER_SUBAGENT' || Boolean(step.browserSubagent);
    const isNative = isBrowserStep || type === 'CORTEX_STEP_TYPE_INVOKE_SUBAGENT' || type === 'CORTEX_STEP_TYPE_SUBAGENT';
    const tc = step.metadata?.toolCall || fallbackToolCall;
    const toolName = isBrowserStep
      ? tc?.name || 'browser_subagent'
      : isNative
        ? tc?.name || 'invoke_subagent'
        : tc?.name || '';
    if (!isBrowserStep && !SUBAGENT_TOOL_NAMES.has(toolName)) return null;

    const args = parseToolArgsJson(tc?.argumentsJson) || step.generic?.args || {};
    const items = [];

    if (isBrowserStep || toolName === 'browser_subagent') {
      const bs = step.browserSubagent && typeof step.browserSubagent === 'object' ? step.browserSubagent : {};
      const role = String(
        bs.taskName || bs.title || step.metadata?.toolSummary || args.TaskName || args.Role || args.role || t('浏览器任务')
      ).trim();
      const prompt = String(bs.task || bs.prompt || args.Task || args.Prompt || args.prompt || '').trim();
      items.push({ role, typeName: 'browser', model: '', prompt, isBrowser: true });
    } else if (toolName === 'invoke_subagent') {
      const nativeSpecs = Array.isArray(step.invokeSubagent?.subagents) ? step.invokeSubagent.subagents : [];
      if (nativeSpecs.length) {
        for (const s of nativeSpecs) {
          const typeName = String(s.typeName || 'subagent').trim();
          items.push({
            role: String(s.role || 'Subagent').trim(),
            typeName,
            model: String(s.model || s.modelTier || '').trim(),
            prompt: String(s.initialPrompt || '').trim(),
            isBrowser: Boolean(s.isBrowserSubagent === true || /browser/i.test(typeName)),
          });
        }
      } else {
        const argList = Array.isArray(args.Subagents || args.subagents) ? args.Subagents || args.subagents : [];
        if (argList.length) {
          for (const s of argList) {
            const typeName = String(s.TypeName || s.typeName || s.Name || 'subagent').trim();
            items.push({
              role: String(s.Role || s.role || 'Subagent').trim(),
              typeName,
              model: String(s.Model || s.model || '').trim(),
              prompt: String(s.Prompt || s.prompt || s.InitialPrompt || '').trim(),
              isBrowser: Boolean(s.isBrowserSubagent === true || /browser/i.test(typeName)),
            });
          }
        } else {
          const role = String(step.invokeSubagent?.subagentName || args.Role || args.role || 'Subagent').trim();
          const typeName = String(args.TypeName || args.typeName || 'subagent').trim();
          const prompt = String(step.invokeSubagent?.prompt || args.Prompt || args.prompt || '').trim();
          items.push({
            role,
            typeName,
            model: String(args.Model || '').trim(),
            prompt,
            isBrowser: Boolean(/browser/i.test(typeName)),
          });
        }
      }
    } else if (toolName === 'send_message') {
      items.push({
        role: String(args.Recipient || args.recipient || 'Subagent').trim(),
        typeName: 'message',
        model: '',
        prompt: String(args.Message || args.message || '').trim(),
        isBrowser: false,
      });
    } else if (toolName === 'define_subagent') {
      items.push({
        role: String(args.Name || args.name || 'Subagent').trim(),
        typeName: 'define',
        model: '',
        prompt: String(args.Description || args.description || '').trim(),
        isBrowser: false,
      });
    } else {
      items.push({
        role: String(args.Action || args.action || 'manage').trim(),
        typeName: 'manage',
        model: '',
        prompt: '',
        isBrowser: false,
      });
    }

    const isBrowser = Boolean(isBrowserStep || toolName === 'browser_subagent' || items.some((s) => s.isBrowser));
    const title =
      step.metadata?.toolSummary ||
      (isBrowserStep || toolName === 'browser_subagent'
        ? t('浏览器 · {role}', { role: items[0]?.role || t('浏览器任务') })
        : toolName === 'invoke_subagent'
          ? items.length > 1
            ? t('调用 {count} 个子代理', { count: items.length })
            : t('子代理 · {role}', { role: items[0]?.role || 'Subagent' })
          : toolName === 'send_message'
            ? t('消息 · {role}', { role: items[0]?.role || 'Subagent' })
            : toolName === 'define_subagent'
              ? t('定义子代理 · {role}', { role: items[0]?.role || '' })
              : t('管理子代理'));

    return { toolName, title, action: step.metadata?.toolAction || '', items, isBrowser };
  }

  function detectBase64ImageMime(base64, fallbackMime = 'image/jpeg') {
    const s = String(base64 || '').trim();
    if (s.startsWith('/9j/')) return 'image/jpeg';
    if (s.startsWith('iVBOR')) return 'image/png';
    if (s.startsWith('R0lGOD')) return 'image/gif';
    if (s.startsWith('UklGR')) return 'image/webp';
    if (s.startsWith('PHN2Zy') || s.startsWith('PD94bW')) return 'image/svg+xml';
    if (s.startsWith('Qk')) return 'image/bmp';
    return fallbackMime || 'image/jpeg';
  }

  function toDataImageUrl(rawData, fallbackMime) {
    const trimmed = String(rawData || '').trim();
    if (!trimmed) return '';
    if (/^data:image\/[a-z0-9.+-]+;base64,/i.test(trimmed)) return trimmed;
    const mime = detectBase64ImageMime(trimmed, fallbackMime);
    return `data:${mime};base64,${trimmed}`;
  }

  function buildLocalMediaUrl(rawUri) {
    const uri = String(rawUri || '').trim();
    if (!uri) return '';
    if (/^file:\/\//i.test(uri)) {
      return `/api/media?uri=${encodeURIComponent(uri)}`;
    }
    if (uri.startsWith('/') || /^[A-Za-z]:[\\/]/.test(uri)) {
      return `/api/media?path=${encodeURIComponent(uri)}`;
    }
    return '';
  }

  function extractMediaSources(mediaList) {
    if (!Array.isArray(mediaList) || !mediaList.length) return [];
    const srcs = [];
    for (const item of mediaList) {
      if (!item || typeof item !== 'object') continue;
      const mime =
        typeof item.mimeType === 'string' && item.mimeType
          ? item.mimeType
          : typeof item.mime_type === 'string' && item.mime_type
            ? item.mime_type
            : 'image/png';
      const inline =
        typeof item.inlineData === 'string' && item.inlineData.trim()
          ? item.inlineData.trim()
          : typeof item.inline_data === 'string' && item.inline_data.trim()
            ? item.inline_data.trim()
            : item.payload?.case === 'inlineData' && typeof item.payload.value === 'string' && item.payload.value.trim()
              ? item.payload.value.trim()
              : '';
      const rawUri =
        typeof item.uri === 'string' && item.uri.trim()
          ? item.uri.trim()
          : typeof item.path === 'string' && item.path.trim()
            ? item.path.trim()
            : typeof item.absolutePathUri === 'string' && item.absolutePathUri.trim()
              ? item.absolutePathUri.trim()
              : '';
      const thumbUrl =
        typeof item.thumbnail === 'string' && item.thumbnail.trim()
          ? toDataImageUrl(item.thumbnail, mime)
          : '';
      const alt =
        typeof item.description === 'string' && item.description.trim()
          ? item.description.trim()
          : rawUri
            ? baseName(rawUri)
            : t('附件图片');

      if (inline) {
        const src = toDataImageUrl(inline, mime);
        srcs.push({ src, fullSrc: src, fallbackSrc: thumbUrl, alt });
      } else if (rawUri && (/^https?:\/\//i.test(rawUri) || /^data:image\//i.test(rawUri) || /^\/api\/(?:media|files)\b/.test(rawUri))) {
        srcs.push({ src: rawUri, fullSrc: rawUri, fallbackSrc: thumbUrl, alt });
      } else if (rawUri) {
        const localUrl = buildLocalMediaUrl(rawUri);
        if (localUrl) {
          srcs.push({ src: localUrl, fullSrc: localUrl, fallbackSrc: thumbUrl, alt });
        } else if (thumbUrl) {
          srcs.push({ src: thumbUrl, fullSrc: thumbUrl, fallbackSrc: '', alt });
        }
      } else if (thumbUrl) {
        srcs.push({ src: thumbUrl, fullSrc: thumbUrl, fallbackSrc: '', alt });
      }
    }
    return srcs;
  }

  function extractPlannerContent(step, isLiveTail) {
    const pr = step?.plannerResponse;
    if (!pr) return { body: '', thinking: '', duration: '', isGenerating: false };
    const status = step.status || '';
    const stepActive = ACTIVE_STEP_STATUSES.has(status);
    const stepTerminal = TERMINAL_STEP_STATUSES.has(status);
    const isGenerating = Boolean(stepActive || (isLiveTail && !stepTerminal));
    const mod = typeof pr.modifiedResponse === 'string' ? pr.modifiedResponse : '';
    const raw = typeof pr.response === 'string' ? pr.response : '';
    const items = textFromItems(pr.items);

    let body = '';
    if (isGenerating && raw.trim() && raw.length > mod.length) {
      body = raw;
    } else if (mod.trim()) {
      body = mod;
    } else if (raw.trim()) {
      body = raw;
    } else {
      body = items;
    }

    const thinking = typeof pr.thinking === 'string' ? pr.thinking : '';
    const duration = formatDurationLabel(pr.thinkingDuration);
    return { body, thinking, duration, isGenerating };
  }

  function summarizeWorkGroupTitle(turn, isActive) {
    const items = turn.workItems;
    const chk = turn.checklistSteps;
    const stepCount = items.length;

    if (items.length === 1 && items[0].kind === 'thought') {
      const d = items[0].duration;
      if (isActive && !turn.hasVisibleBody) {
        return { primary: t('正在思考…'), badge: d || '' };
      }
      return { primary: d ? t('思考了 {duration}', { duration: d }) : t('思考过程'), badge: '' };
    }

    if (isActive) {
      const inProg = chk.find((s) => s.status === 'in_progress');
      const liveTitle = turn.focus || inProg?.title || t('正在执行步骤…');
      return {
        primary: liveTitle,
        badge: stepCount > 0 ? t('{count} 步', { count: stepCount }) : '',
      };
    }

    const hasThoughts = items.some((it) => it.kind === 'thought');
    const toolCount = items.filter((it) => it.kind !== 'thought').length;
    let primary = '';
    if (toolCount === 0 && hasThoughts) {
      primary = t('思考了 {count} 次', { count: items.length });
    } else if (hasThoughts && toolCount > 0) {
      primary = t('已思考并执行 {count} 个步骤', { count: toolCount });
    } else {
      primary = t('已执行 {count} 个步骤', { count: Math.max(1, toolCount) });
    }
    return {
      primary,
      badge: turn.elapsedLabel || t('{count} 步', { count: stepCount }),
    };
  }

  function pickFirstString(...vals) {
    for (const v of vals) {
      if (typeof v === 'string' && v.trim()) return v.trim();
    }
    return '';
  }

  function unwrapEmbeddedJsonMessage(str) {
    const s = String(str || '').trim();
    if (!s || (s[0] !== '{' && s[0] !== '[')) return '';
    try {
      const parsed = JSON.parse(s);
      if (parsed && typeof parsed === 'object') {
        return pickFirstString(
          parsed.userErrorMessage,
          parsed.shortError,
          parsed.message,
          parsed.error?.userErrorMessage,
          parsed.error?.shortError,
          parsed.error?.message,
          typeof parsed.error === 'string' ? parsed.error : ''
        );
      }
    } catch {
      // not JSON
    }
    return '';
  }

  function collectFallbackStrings(obj, depth = 0, out = []) {
    if (!obj || depth > 4 || out.length >= 6) return out;
    if (typeof obj === 'string') {
      const t = obj.trim();
      if (t) out.push(t);
      return out;
    }
    if (Array.isArray(obj)) {
      for (const item of obj) collectFallbackStrings(item, depth + 1, out);
      return out;
    }
    if (typeof obj === 'object') {
      const preferredKeys = [
        'userErrorMessage',
        'shortError',
        'message',
        'localizedMessage',
        'description',
        'reason',
        'detail',
        'fullError',
        'rawError',
        'error',
      ];
      const visited = new Set();
      for (const k of preferredKeys) {
        if (Object.prototype.hasOwnProperty.call(obj, k)) {
          visited.add(k);
          collectFallbackStrings(obj[k], depth + 1, out);
        }
      }
      for (const [k, v] of Object.entries(obj)) {
        if (visited.has(k)) continue;
        if (typeof v === 'string' || (v && typeof v === 'object')) {
          collectFallbackStrings(v, depth + 1, out);
        }
      }
    }
    return out;
  }

  function extractErrorStepInfo(rawErr, { trajectoryId = '', stepIndex = null } = {}) {
    if (!rawErr) return null;
    if (typeof rawErr === 'string') {
      const text = rawErr.trim();
      const errorId = trajectoryId && stepIndex !== null ? `${trajectoryId}-${stepIndex}` : '';
      return text ? { text, code: '', detail: '', errorId } : null;
    }
    if (typeof rawErr !== 'object') {
      const text = String(rawErr).trim();
      const errorId = trajectoryId && stepIndex !== null ? `${trajectoryId}-${stepIndex}` : '';
      return text ? { text, code: '', detail: '', errorId } : null;
    }

    const inner = rawErr.error && typeof rawErr.error === 'object' ? rawErr.error : null;
    const rawPrimary = pickFirstString(
      inner?.userErrorMessage,
      rawErr.userErrorMessage,
      inner?.shortError,
      rawErr.shortError,
      inner?.message,
      rawErr.message,
      inner?.localizedMessage,
      rawErr.localizedMessage,
      inner?.description,
      rawErr.description,
      typeof rawErr.error === 'string' ? rawErr.error : ''
    );
    const rawDetail = pickFirstString(
      inner?.fullError,
      rawErr.fullError,
      inner?.rawError,
      rawErr.rawError,
      inner?.detail,
      rawErr.detail,
      typeof inner?.details === 'string' ? inner.details : '',
      typeof rawErr.details === 'string' ? rawErr.details : ''
    );
    const codeVal =
      inner?.errorCode ??
      inner?.code ??
      inner?.statusCode ??
      inner?.reason ??
      rawErr.errorCode ??
      rawErr.code ??
      rawErr.statusCode ??
      '';
    const code =
      typeof codeVal === 'string' || typeof codeVal === 'number'
        ? String(codeVal).trim()
        : '';

    let text = unwrapEmbeddedJsonMessage(rawPrimary) || rawPrimary;
    let detail = rawDetail;

    if (!text && detail) {
      text = unwrapEmbeddedJsonMessage(detail) || detail;
    }
    if (!text) {
      const found = collectFallbackStrings(rawErr);
      text = found.find((s) => !/^[A-Z0-9_]+$/.test(s)) || found[0] || '';
    }
    if (!text) {
      try {
        const serialized = JSON.stringify(rawErr);
        if (serialized && serialized !== '{}') text = serialized;
      } catch {
        // ignore circular
      }
    }
    if (!text) return null;

    if (detail && detail === text) detail = '';
    const explicitId = pickFirstString(
      rawErr.errorId,
      inner?.errorId,
      rawErr.id,
      inner?.id
    );
    const errorId = explicitId || (trajectoryId && stepIndex !== null ? `${trajectoryId}-${stepIndex}` : '');
    return { text, code, detail, errorId };
  }

  function isHiddenErrorStep(step) {
    const em = step?.errorMessage;
    if (!em || typeof em !== 'object') return false;
    if (em.shouldShowUser === false || em.hidden === true) return true;
    const inner = em.error && typeof em.error === 'object' ? em.error : null;
    if (inner?.shouldShowUser === false) return true;
    return false;
  }

  function isRetriableErrorInfo(step, errInfo) {
    const em = step?.errorMessage;
    const inner = em?.error && typeof em.error === 'object' ? em.error : null;
    if (
      em?.isRetriable === true ||
      em?.retriable === true ||
      inner?.isRetriable === true ||
      inner?.retriable === true
    ) {
      return true;
    }
    const txt = `${errInfo?.text || ''}\n${errInfo?.detail || ''}`;
    if (/\bAPI error\s*\(attempt\s+\d+\)/i.test(txt)) return true;
    if (
      /\b(?:attempt\s+\d+|retrying)\b/i.test(txt) &&
      /(?:timeout|deadline|reset|unavailable|overloaded|stream|connection|rate\s*limit|eof)/i.test(txt)
    ) {
      return true;
    }
    return false;
  }

  function buildStreamBlocks(
    steps,
    baseOffset = 0,
    { running = false, respondedKeys = new Set(), trajectoryId = '', activeSubagents = [] } = {}
  ) {
    const list = Array.isArray(steps) ? steps : [];
    const cmdOutputs = new Map();
    for (const s of list) {
      if (s?.type === 'CORTEX_STEP_TYPE_COMMAND_STATUS' && s.commandStatus?.commandId) {
        const combined = s.commandStatus.combined;
        if (typeof combined === 'string' && combined.length > 0) {
          cmdOutputs.set(s.commandStatus.commandId, combined);
        }
      }
    }

    let lastVisibleIdx = list.length - 1;
    while (lastVisibleIdx >= 0 && list[lastVisibleIdx]?.type === 'CORTEX_STEP_TYPE_COMMAND_STATUS') {
      lastVisibleIdx--;
    }

    const turns = [];
    let curTurn = null;
    const ensureTurn = (anchorKey) => {
      if (!curTurn) {
        curTurn = {
          turnKey: anchorKey,
          userBlock: null,
          workItems: [],
          checklistSteps: [],
          focus: '',
          latestAssistant: null,
          waitingApprovals: [],
          fileChangesMap: new Map(),
          errors: [],
          browserLaunches: [],
          lastLaunchedSubagent: null,
          activeSubagentStep: null,
          firstTs: null,
          lastTs: null,
        };
        turns.push(curTurn);
      }
      return curTurn;
    };

    const recordStepTimestamps = (turn, step) => {
      const cAt = step.metadata?.createdAt ? Date.parse(step.metadata.createdAt) : NaN;
      const dAt = step.metadata?.completedAt ? Date.parse(step.metadata.completedAt) : NaN;
      if (Number.isFinite(cAt)) {
        if (turn.firstTs === null || cAt < turn.firstTs) turn.firstTs = cAt;
        if (turn.lastTs === null || cAt > turn.lastTs) turn.lastTs = cAt;
      }
      if (Number.isFinite(dAt)) {
        if (turn.firstTs === null || dAt < turn.firstTs) turn.firstTs = dAt;
        if (turn.lastTs === null || dAt > turn.lastTs) turn.lastTs = dAt;
      }
    };

    const demotePreviousAssistantToWork = (turn) => {
      const prev = turn.latestAssistant;
      if (!prev) return;
      if (prev.body && prev.body.trim()) {
        turn.workItems.push({
          kind: 'note',
          absIdx: prev.absIdx,
          body: prev.body.trim(),
        });
      }
      turn.latestAssistant = null;
    };

    const demotePreviousErrorsToWork = (turn) => {
      if (!turn.errors.length) return;
      for (const err of turn.errors) {
        turn.workItems.push({
          kind: 'error_trace',
          absIdx: err.absIdx,
          text: err.text,
          code: err.code || '',
          detail: err.detail || '',
          errorId: err.errorId || '',
        });
      }
      turn.errors.length = 0;
    };

    const pendingInvokeCalls = [];
    const pendingEditCalls = [];
    const toolCallById = new Map();

    const consumeEditToolCall = (step) => {
      const tcId = step.metadata?.toolCall?.id;
      if (tcId && toolCallById.has(tcId)) {
        const hit = toolCallById.get(tcId);
        const idx = pendingEditCalls.indexOf(hit);
        if (idx >= 0) pendingEditCalls.splice(idx, 1);
        return hit;
      }
      return pendingEditCalls.shift();
    };

    for (let i = 0; i < list.length; i++) {
      const step = list[i];
      if (!step || typeof step !== 'object') continue;
      const absIdx = baseOffset + i;
      const type = step.type || '';
      const isLastVisible = i === lastVisibleIdx;

      if (type === 'CORTEX_STEP_TYPE_USER_INPUT') {
        const text = textFromItems(step.userInput?.items);
        const media = extractMediaSources(step.userInput?.media);
        if (text || media.length) {
          curTurn = null;
          const t = ensureTurn(`u${absIdx}`);
          t.userBlock = { kind: 'user', key: `user-${absIdx}`, absIdx, text, media };
        }
        continue;
      }

      const turn = ensureTurn(`p${baseOffset}`);
      recordStepTimestamps(turn, step);

      if (step._corrupted) {
        turn.errors.push({
          kind: 'error',
          key: `corrupt-${absIdx}`,
          absIdx,
          text: step._corruptedReason || t('该步骤数据超出限制，已跳过'),
        });
        continue;
      }

      const recordMetaToolCall = (name, argsObj) => {
        if (!name || !argsObj) return false;
        if (name === 'update_focus') {
          const f = String(argsObj.focus || '').trim();
          if (f) turn.focus = f;
          return true;
        }
        if (name === 'update_steps' && Array.isArray(argsObj.steps)) {
          const cleanSteps = argsObj.steps
            .filter((st) => st && typeof st.title === 'string' && st.title.trim())
            .map((st) => ({ title: st.title.trim(), status: String(st.status || 'pending') }));
          if (cleanSteps.length) turn.checklistSteps = cleanSteps;
          return true;
        }
        return false;
      };

      if (type === 'CORTEX_STEP_TYPE_PLANNER_RESPONSE') {
        pendingInvokeCalls.length = 0;
        pendingEditCalls.length = 0;
        for (const tc of Array.isArray(step.plannerResponse?.toolCalls) ? step.plannerResponse.toolCalls : []) {
          if (tc?.id) toolCallById.set(tc.id, tc);
          if (tc?.name === 'invoke_subagent') pendingInvokeCalls.push(tc);
          if (FILE_EDIT_TOOL_NAMES.has(tc?.name)) pendingEditCalls.push(tc);
          recordMetaToolCall(tc?.name, parseToolArgsJson(tc?.argumentsJson));
        }
      } else if (step.metadata?.toolCall?.name) {
        const tcName = step.metadata.toolCall.name;
        const tcArgs = parseToolArgsJson(step.metadata.toolCall.argumentsJson) || step.generic?.args;
        if (recordMetaToolCall(tcName, tcArgs)) {
          demotePreviousErrorsToWork(turn);
          continue;
        }
      }

      const aKey = approvalKey(step, absIdx, trajectoryId);
      const isWaitingApproval = step.status === 'CORTEX_STEP_STATUS_WAITING' && !respondedKeys?.has?.(aKey);

      const fpr = getFilePermissionRequest(step);
      if (fpr) {
        demotePreviousErrorsToWork(turn);
        if (isWaitingApproval) {
          turn.waitingApprovals.push({ kind: 'file_perm', key: `fperm-${absIdx}`, absIdx, step, fpr });
        } else {
          turn.workItems.push({
            kind: 'activity',
            absIdx,
            icon: 'lock',
            verb: t('权限已处理'),
            primary: baseName(fpr.absolutePathUri || ''),
            meta: '',
          });
        }
        continue;
      }

      const perm = getPermissionRequest(step);
      if (perm && !(type === 'CORTEX_STEP_TYPE_RUN_COMMAND' && step.runCommand)) {
        demotePreviousErrorsToWork(turn);
        if (isWaitingApproval) {
          turn.waitingApprovals.push({ kind: 'gen_perm', key: `gperm-${absIdx}`, absIdx, step, perm });
        } else {
          turn.workItems.push({
            kind: 'activity',
            absIdx,
            icon: 'lock',
            verb: t('工具授权'),
            primary: perm.resource?.target || step.metadata?.toolCall?.name || '',
            meta: '',
          });
        }
        continue;
      }

      const ask = getAskQuestionRequest(step);
      if (ask && (type === 'CORTEX_STEP_TYPE_ASK_QUESTION' || step.requestedInteraction?.askQuestion)) {
        demotePreviousErrorsToWork(turn);
        if (isWaitingApproval) {
          turn.waitingApprovals.push({ kind: 'ask_question', key: `ask-${absIdx}`, absIdx, step, ask });
        } else {
          turn.workItems.push({
            kind: 'activity',
            absIdx,
            icon: 'question',
            verb: t('提问已确认'),
            primary: ask.questions?.[0]?.question || '',
            meta: '',
          });
        }
        continue;
      }

      const isBrowserStep = type === 'CORTEX_STEP_TYPE_BROWSER_SUBAGENT' || Boolean(step.browserSubagent);
      const isNativeSub =
        isBrowserStep || type === 'CORTEX_STEP_TYPE_INVOKE_SUBAGENT' || type === 'CORTEX_STEP_TYPE_SUBAGENT';
      const tcName = step.metadata?.toolCall?.name || '';
      if (isNativeSub || SUBAGENT_TOOL_NAMES.has(tcName)) {
        const fallback = isNativeSub && !isBrowserStep ? pendingInvokeCalls.shift() : undefined;
        if (!isNativeSub && tcName === 'invoke_subagent') pendingInvokeCalls.shift();
        const subagent = extractSubagentData(step, fallback);
        if (subagent) {
          demotePreviousErrorsToWork(turn);
          turn.workItems.push({ kind: 'subagent', absIdx, step, subagent });
          const primaryItem = subagent.items[0] || null;
          const isAct = ACTIVE_STEP_STATUSES.has(step.status || '');
          if (subagent.toolName === 'invoke_subagent' || isBrowserStep || subagent.toolName === 'browser_subagent') {
            turn.lastLaunchedSubagent = {
              absIdx,
              role: primaryItem?.role || subagent.title || '',
              isBrowser: Boolean(subagent.isBrowser),
            };
          }
          if (subagent.isBrowser) {
            const bRole = primaryItem?.role || t('浏览器任务');
            const existingIdx = turn.browserLaunches.findIndex((b) => b.role === bRole);
            const launchEntry = { absIdx, role: bRole, isActive: isAct };
            if (existingIdx >= 0) turn.browserLaunches[existingIdx] = launchEntry;
            else turn.browserLaunches.push(launchEntry);
          }
          if (isAct) {
            turn.activeSubagentStep = {
              isBrowser: Boolean(subagent.isBrowser),
              role: primaryItem?.role || subagent.title || '',
              title: subagent.title || '',
            };
          }
          continue;
        }
      }

      if (type === 'CORTEX_STEP_TYPE_RUN_COMMAND' && step.runCommand) {
        demotePreviousErrorsToWork(turn);
        const cmd = step.runCommand;
        const cmdText = cmd.proposedCommandLine || cmd.commandLine || cmd.command || '';
        const stitched = cmd.commandId ? cmdOutputs.get(cmd.commandId) || '' : '';
        if (isWaitingApproval) {
          turn.waitingApprovals.push({ kind: 'command', key: `cmd-${absIdx}`, absIdx, step, stitchedOutput: stitched });
        } else if (cmdText) {
          const tcArgs = parseToolArgsJson(step.metadata?.toolCall?.argumentsJson) || {};
          const summary = String(step.metadata?.toolSummary || tcArgs.toolSummary || '').trim();
          turn.workItems.push({
            kind: 'command',
            absIdx,
            command: cmd.commandLine || cmd.command || cmdText,
            summary,
            cwd: cmd.cwd || '',
            output: stitched || cmd.combinedOutput?.full || cmd.output || '',
            exitCode: cmd.exitCode,
            isRunning: ACTIVE_STEP_STATUSES.has(step.status || ''),
          });
        }
        continue;
      }

      const isCodeActionStep = type === 'CORTEX_STEP_TYPE_CODE_ACTION' && Boolean(step.codeAction);
      const editToolName = step.metadata?.toolCall?.name || step.generic?.toolName || step.generic?.name || '';
      const isGenericEditStep = FILE_EDIT_TOOL_NAMES.has(editToolName);
      if (isCodeActionStep || isGenericEditStep) {
        demotePreviousErrorsToWork(turn);
        const correlated = consumeEditToolCall(step);
        const fc = extractFileChangeFromStep(step, correlated);
        if (fc) {
          const uri = fc.uri;
          const fileName = fc.fileName || t('修改 #{n}', { n: absIdx });
          const diffLines = fc.diffLines;
          let adds = 0;
          let dels = 0;
          for (const l of diffLines) {
            if (l.type === 'UNIFIED_DIFF_LINE_TYPE_INSERT') adds++;
            else if (l.type === 'UNIFIED_DIFF_LINE_TYPE_DELETE') dels++;
          }

          turn.workItems.push({
            kind: 'edit_trace',
            absIdx,
            fileName,
            adds,
            dels,
            desc: fc.description,
          });

          const fileKey = uri || `anon-${absIdx}`;
          let entry = turn.fileChangesMap.get(fileKey);
          if (!entry) {
            entry = {
              fileKey,
              uri,
              fileName,
              dirHint: shortDirPath(uri),
              isNew: fc.isNew,
              adds: 0,
              dels: 0,
              diffLines: [],
              truncatedCount: 0,
            };
            turn.fileChangesMap.set(fileKey, entry);
          }
          entry.adds += adds;
          entry.dels += dels;
          if (diffLines.length) {
            if (entry.diffLines.length && entry.diffLines.length < 600) {
              entry.diffLines.push({
                type: 'UNIFIED_DIFF_LINE_TYPE_HUNK_HEADER',
                text: fc.description ? `── ${fc.description} ──` : t('── 后续修改 ──'),
              });
            }
            for (const dl of diffLines) {
              if (entry.diffLines.length < 600) entry.diffLines.push(dl);
              else entry.truncatedCount++;
            }
          }
        }
        continue;
      }

      if (type === 'CORTEX_STEP_TYPE_PLANNER_RESPONSE') {
        const { body, thinking, duration, isGenerating } = extractPlannerContent(step, isLastVisible && running);
        const hasToolCalls =
          Array.isArray(step.plannerResponse?.toolCalls) && step.plannerResponse.toolCalls.length > 0;
        if ((thinking && thinking.trim()) || (body && body.trim()) || hasToolCalls) {
          demotePreviousErrorsToWork(turn);
        }
        if (thinking && thinking.trim()) {
          turn.workItems.push({
            kind: 'thought',
            absIdx,
            thinking: thinking.trim(),
            duration,
          });
        }
        if (body && body.trim()) {
          demotePreviousAssistantToWork(turn);
          turn.latestAssistant = {
            absIdx,
            body,
            duration,
            messageId: step.plannerResponse?.messageId || '',
            isStreaming: Boolean(isGenerating && isLastVisible && running),
          };
        }
        continue;
      }

      if (type === 'CORTEX_STEP_TYPE_ERROR_MESSAGE' || step.errorMessage) {
        const src = stepSource(step, absIdx, trajectoryId);
        const errInfo = extractErrorStepInfo(step.errorMessage, {
          trajectoryId: src.trajectoryId,
          stepIndex: src.stepIndex,
        });
        if (errInfo?.text) {
          if (isHiddenErrorStep(step)) {
            turn.workItems.push({
              kind: 'error_trace',
              absIdx,
              text: errInfo.text,
              code: errInfo.code || '',
              detail: errInfo.detail || '',
              errorId: errInfo.errorId || '',
            });
          } else {
            turn.errors.push({
              kind: 'error',
              key: `err-${absIdx}`,
              absIdx,
              text: errInfo.text,
              code: errInfo.code || '',
              detail: errInfo.detail || '',
              errorId: errInfo.errorId || '',
              retriable: isRetriableErrorInfo(step, errInfo),
            });
          }
        }
        continue;
      }

      if (type === 'CORTEX_STEP_TYPE_VIEW_FILE' && step.viewFile) {
        demotePreviousErrorsToWork(turn);
        const vf = step.viewFile;
        const range = vf.startLine && vf.endLine ? `L${vf.startLine}-${vf.endLine}` : '';
        turn.workItems.push({
          kind: 'activity',
          absIdx,
          icon: 'file',
          verb: t('读取'),
          primary: baseName(vf.absolutePathUri),
          meta: range,
        });
        continue;
      }

      if (type === 'CORTEX_STEP_TYPE_VIEW_FILE_OUTLINE' && step.viewFileOutline) {
        demotePreviousErrorsToWork(turn);
        turn.workItems.push({
          kind: 'activity',
          absIdx,
          icon: 'file',
          verb: t('大纲'),
          primary: baseName(step.viewFileOutline.absolutePathUri),
          meta: '',
        });
        continue;
      }

      if (type === 'CORTEX_STEP_TYPE_VIEW_CODE_ITEM' && step.viewCodeItem) {
        demotePreviousErrorsToWork(turn);
        const vci = step.viewCodeItem;
        const nodes = Array.isArray(vci.nodePaths) && vci.nodePaths.length ? vci.nodePaths.join(', ') : '';
        turn.workItems.push({
          kind: 'activity',
          absIdx,
          icon: 'file',
          verb: t('分析'),
          primary: baseName(vci.absoluteUri),
          meta: nodes,
        });
        continue;
      }

      if (type === 'CORTEX_STEP_TYPE_GREP_SEARCH' && step.grepSearch) {
        demotePreviousErrorsToWork(turn);
        const gs = step.grepSearch;
        const cnt = Array.isArray(gs.results) ? gs.results.length : 0;
        const scope = gs.searchPathUri ? baseName(gs.searchPathUri) : '';
        turn.workItems.push({
          kind: 'activity',
          absIdx,
          icon: 'search',
          verb: t('搜索'),
          primary: gs.query || '',
          meta: scope ? t('{scope} · {count} 条', { scope, count: cnt }) : t('{count} 条', { count: cnt }),
        });
        continue;
      }

      if (type === 'CORTEX_STEP_TYPE_LIST_DIRECTORY' && step.listDirectory) {
        demotePreviousErrorsToWork(turn);
        const ld = step.listDirectory;
        const cnt = Array.isArray(ld.results) ? ld.results.length : 0;
        turn.workItems.push({
          kind: 'activity',
          absIdx,
          icon: 'folder',
          verb: t('目录'),
          primary: `${baseName(ld.directoryPathUri)}/`,
          meta: t('{count} 项', { count: cnt }),
        });
        continue;
      }

      if (type === 'CORTEX_STEP_TYPE_FIND' && step.find) {
        demotePreviousErrorsToWork(turn);
        const cnt = Array.isArray(step.find.results) ? step.find.results.length : 0;
        turn.workItems.push({
          kind: 'activity',
          absIdx,
          icon: 'search',
          verb: t('查找'),
          primary: step.find.pattern || '*',
          meta: t('{count} 条', { count: cnt }),
        });
        continue;
      }

      if (type === 'CORTEX_STEP_TYPE_SEND_COMMAND_INPUT' && step.sendCommandInput?.terminate) {
        demotePreviousErrorsToWork(turn);
        turn.workItems.push({
          kind: 'activity',
          absIdx,
          icon: 'terminal',
          verb: t('终止命令'),
          primary: '',
          meta: '',
        });
        continue;
      }

      if (
        type === 'CORTEX_STEP_TYPE_SEARCH_WEB' ||
        type === 'CORTEX_STEP_TYPE_READ_URL' ||
        type === 'CORTEX_STEP_TYPE_GENERIC' ||
        type === 'CORTEX_STEP_TYPE_TOOL_CALL'
      ) {
        const summary =
          step.metadata?.toolSummary ||
          step.searchWeb?.query ||
          step.readUrl?.url ||
          (typeof step.generic?.args?.query === 'string' ? step.generic.args.query : '') ||
          (typeof step.generic?.args?.toolSummary === 'string' ? step.generic.args.toolSummary : '');
        const tool = step.metadata?.toolCall?.name || '';
        if (summary || (tool && tool !== 'update_focus' && tool !== 'update_steps')) {
          demotePreviousErrorsToWork(turn);
          const isWeb = type === 'CORTEX_STEP_TYPE_SEARCH_WEB' || tool === 'search_web';
          turn.workItems.push({
            kind: 'activity',
            absIdx,
            icon: isWeb ? 'search' : 'spark',
            verb: isWeb ? t('网页搜索') : tool || t('工具'),
            primary: summary,
            meta: '',
          });
        }
      }
    }

    const blocks = [];
    let activeFocus = '';
    let activeSubagentStatus = null;
    const externalSubagents = Array.isArray(activeSubagents) ? activeSubagents : [];

    for (let ti = 0; ti < turns.length; ti++) {
      const turn = turns[ti];
      const isLastTurn = ti === turns.length - 1;

      let turnActiveSubagent = null;
      if (isLastTurn) {
        if (externalSubagents.length > 0) {
          const picked = externalSubagents.find((s) => s?.isBrowser) || externalSubagents[0];
          const lastBrowser = turn.browserLaunches.length ? turn.browserLaunches[turn.browserLaunches.length - 1] : null;
          const inferredBrowser = Boolean(
            picked?.isBrowser || turn.lastLaunchedSubagent?.isBrowser || Boolean(lastBrowser)
          );
          const role =
            String(picked?.role || picked?.title || '').trim() ||
            (inferredBrowser ? lastBrowser?.role || turn.lastLaunchedSubagent?.role || '' : turn.lastLaunchedSubagent?.role || '');
          turnActiveSubagent = {
            isBrowser: inferredBrowser,
            role,
            title: String(picked?.title || role || '').trim(),
          };
        } else if (turn.activeSubagentStep) {
          turnActiveSubagent = turn.activeSubagentStep;
        }
      }

      const isActiveTurn = Boolean((running || turnActiveSubagent) && isLastTurn);
      if (isActiveTurn && turn.focus) activeFocus = turn.focus;
      if (isActiveTurn && turnActiveSubagent) activeSubagentStatus = turnActiveSubagent;

      // Suppress in-flight retriable errors (e.g. "API error (attempt 1): stream idle timeout") while actively running
      const visibleErrors = [];
      for (const err of turn.errors) {
        if (err.retriable && isActiveTurn) {
          turn.workItems.push({
            kind: 'error_trace',
            absIdx: err.absIdx,
            text: err.text,
            code: err.code || '',
            detail: err.detail || '',
            errorId: err.errorId || '',
          });
        } else {
          visibleErrors.push(err);
        }
      }

      turn.hasVisibleBody = Boolean(turn.latestAssistant?.body?.trim());
      turn.elapsedLabel =
        turn.firstTs !== null && turn.lastTs !== null && turn.lastTs >= turn.firstTs
          ? formatElapsedMs(turn.lastTs - turn.firstTs)
          : '';

      if (turn.userBlock) blocks.push(turn.userBlock);

      if (turn.checklistSteps.length > 0) {
        const doneCount = turn.checklistSteps.filter((s) => s.status === 'done').length;
        blocks.push({
          kind: 'checklist',
          key: `chk-${turn.turnKey}`,
          turnKey: turn.turnKey,
          steps: turn.checklistSteps,
          doneCount,
          totalCount: turn.checklistSteps.length,
          isActive: isActiveTurn,
        });
      }

      if (turn.workItems.length > 0) {
        const isWorkGroupActive = Boolean(isActiveTurn && !(turnActiveSubagent && turn.hasVisibleBody));
        const titleInfo = summarizeWorkGroupTitle(turn, isWorkGroupActive);
        blocks.push({
          kind: 'work_group',
          key: `work-${turn.turnKey}`,
          turnKey: turn.turnKey,
          primary: titleInfo.primary,
          badge: titleInfo.badge,
          focus: turn.focus,
          isActive: isWorkGroupActive,
          items: turn.workItems,
        });
      }

      for (const launch of turn.browserLaunches) {
        blocks.push({
          kind: 'browser_notice',
          key: `browser-${turn.turnKey}-${launch.absIdx}`,
          absIdx: launch.absIdx,
          role: launch.role,
          isActive: Boolean(launch.isActive || (turnActiveSubagent?.isBrowser && isLastTurn)),
        });
      }

      if (turn.latestAssistant && turn.latestAssistant.body.trim()) {
        blocks.push({
          kind: 'assistant',
          key: `asst-${turn.latestAssistant.absIdx}`,
          absIdx: turn.latestAssistant.absIdx,
          body: turn.latestAssistant.body,
          messageId: turn.latestAssistant.messageId || '',
          isStreaming: turn.latestAssistant.isStreaming,
          isTurnActive: isActiveTurn,
        });
      }

      for (const appr of turn.waitingApprovals) blocks.push(appr);
      for (const err of visibleErrors) blocks.push(err);

      // Only show the bottom aggregated file-changes summary card once the turn has finished
      if (turn.fileChangesMap.size > 0 && !isActiveTurn) {
        const files = [...turn.fileChangesMap.values()];
        let totalAdds = 0;
        let totalDels = 0;
        for (const f of files) {
          totalAdds += f.adds;
          totalDels += f.dels;
        }
        blocks.push({
          kind: 'file_changes',
          key: `files-${turn.turnKey}`,
          turnKey: turn.turnKey,
          files,
          totalAdds,
          totalDels,
        });
      }
    }

    return { blocks, activeFocus, activeSubagentStatus };
  }

  window.__AGLR_STREAM_UTILS = {
    mergeWsStepsDelta,
    extractMediaSources,
    extractPlannerContent,
    extractErrorStepInfo,
    buildStreamBlocks,
    buildApprovalModel,
    computeLineDiff,
    extractFileChangeFromStep,
    isVisibleConversation,
    groupConversations,
  };

  AGLR.timeline = {
    ACTIVE_STEP_STATUSES,
    getFilePermissionRequest,
    getPermissionRequest,
    getAskQuestionRequest,
    buildApprovalModel,
    stepSource,
    approvalKey,
    mergeWsStepsDelta,
    extractMediaSources,
    extractPlannerContent,
    buildStreamBlocks,
  };
})();
