/**
 * Unified diff normalization, LCS line diff fallback, full-file hunk collapsing
 * (with real line numbers), and file change extraction from TrajectorySteps.
 */
(() => {
  const AGLR = (window.AGLR = window.AGLR || {});
  const { baseName, parseToolArgsJson } = AGLR.utils;
  const t = (key, vars) => {
    if (AGLR.i18n) return AGLR.i18n.t(key, vars);
    if (!vars) return key;
    return String(key).replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
  };

  const FILE_EDIT_TOOL_NAMES = new Set([
    'edit_file',
    'write_file',
    'replace_file_content',
    'multi_replace_file_content',
    'write_to_file',
  ]);

  function normalizeDiffLineType(rawType) {
    if (
      rawType === 'UNIFIED_DIFF_LINE_TYPE_INSERT' ||
      rawType === 'INSERT' ||
      rawType === 'ADD' ||
      rawType === 'ADDED' ||
      rawType === 2
    ) {
      return 'UNIFIED_DIFF_LINE_TYPE_INSERT';
    }
    if (
      rawType === 'UNIFIED_DIFF_LINE_TYPE_DELETE' ||
      rawType === 'DELETE' ||
      rawType === 'REMOVE' ||
      rawType === 'REMOVED' ||
      rawType === 3
    ) {
      return 'UNIFIED_DIFF_LINE_TYPE_DELETE';
    }
    if (
      rawType === 'UNIFIED_DIFF_LINE_TYPE_HUNK_HEADER' ||
      rawType === 'HUNK_HEADER' ||
      rawType === 'HUNK' ||
      rawType === 4
    ) {
      return 'UNIFIED_DIFF_LINE_TYPE_HUNK_HEADER';
    }
    return 'UNIFIED_DIFF_LINE_TYPE_UNCHANGED';
  }

  function normalizeDiffLines(rawLines) {
    if (!Array.isArray(rawLines) || !rawLines.length) return [];
    const out = [];
    for (const l of rawLines) {
      if (!l || typeof l !== 'object') continue;
      const text =
        typeof l.text === 'string'
          ? l.text
          : typeof l.line === 'string'
            ? l.line
            : typeof l.content === 'string'
              ? l.content
              : '';
      out.push({ type: normalizeDiffLineType(l.type ?? l.kind), text });
    }
    return out;
  }

  function parseUnifiedDiffText(raw) {
    if (typeof raw !== 'string' || !raw.trim()) return [];
    const lines = raw.replace(/\r\n/g, '\n').split('\n');
    const out = [];
    for (const line of lines) {
      if (/^(?:diff --git |index |--- |\+\+\+ )/.test(line)) continue;
      if (line.startsWith('@@')) {
        out.push({ type: 'UNIFIED_DIFF_LINE_TYPE_HUNK_HEADER', text: line });
      } else if (line.startsWith('+')) {
        out.push({ type: 'UNIFIED_DIFF_LINE_TYPE_INSERT', text: line.slice(1) });
      } else if (line.startsWith('-')) {
        out.push({ type: 'UNIFIED_DIFF_LINE_TYPE_DELETE', text: line.slice(1) });
      } else if (line.startsWith(' ')) {
        out.push({ type: 'UNIFIED_DIFF_LINE_TYPE_UNCHANGED', text: line.slice(1) });
      } else if (line === '\\ No newline at end of file') {
        continue;
      } else if (out.length > 0) {
        out.push({ type: 'UNIFIED_DIFF_LINE_TYPE_UNCHANGED', text: line });
      }
    }
    return out;
  }

  function splitLinesNormalized(str) {
    if (typeof str !== 'string' || !str.length) return [];
    return str.replace(/\r\n/g, '\n').split('\n');
  }

  function computeLineDiff(oldStr, newStr, contextLines = 3) {
    const a = splitLinesNormalized(oldStr);
    const b = splitLinesNormalized(newStr);
    if (!a.length && !b.length) return [];
    if (!a.length) {
      return b.map((text) => ({ type: 'UNIFIED_DIFF_LINE_TYPE_INSERT', text }));
    }
    if (!b.length) {
      return a.map((text) => ({ type: 'UNIFIED_DIFF_LINE_TYPE_DELETE', text }));
    }

    let prefix = 0;
    const minLen = Math.min(a.length, b.length);
    while (prefix < minLen && a[prefix] === b[prefix]) prefix++;

    let suffix = 0;
    while (
      suffix < a.length - prefix &&
      suffix < b.length - prefix &&
      a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
    ) {
      suffix++;
    }

    const aMid = a.slice(prefix, a.length - suffix);
    const bMid = b.slice(prefix, b.length - suffix);
    const ops = [];

    const leadStart = Math.max(0, prefix - contextLines);
    for (let i = leadStart; i < prefix; i++) {
      ops.push({ type: 'UNIFIED_DIFF_LINE_TYPE_UNCHANGED', text: a[i] });
    }

    if (aMid.length * bMid.length <= 250_000 && (aMid.length > 0 || bMid.length > 0)) {
      const m = aMid.length;
      const n = bMid.length;
      const dp = new Uint32Array((m + 1) * (n + 1));
      const stride = n + 1;
      for (let i = m - 1; i >= 0; i--) {
        for (let j = n - 1; j >= 0; j--) {
          if (aMid[i] === bMid[j]) {
            dp[i * stride + j] = dp[(i + 1) * stride + (j + 1)] + 1;
          } else {
            const down = dp[(i + 1) * stride + j];
            const right = dp[i * stride + (j + 1)];
            dp[i * stride + j] = down >= right ? down : right;
          }
        }
      }
      const midOps = [];
      let i = 0;
      let j = 0;
      while (i < m && j < n) {
        if (aMid[i] === bMid[j]) {
          midOps.push({ type: 'UNIFIED_DIFF_LINE_TYPE_UNCHANGED', text: aMid[i] });
          i++;
          j++;
        } else if (dp[(i + 1) * stride + j] >= dp[i * stride + (j + 1)]) {
          midOps.push({ type: 'UNIFIED_DIFF_LINE_TYPE_DELETE', text: aMid[i] });
          i++;
        } else {
          midOps.push({ type: 'UNIFIED_DIFF_LINE_TYPE_INSERT', text: bMid[j] });
          j++;
        }
      }
      while (i < m) midOps.push({ type: 'UNIFIED_DIFF_LINE_TYPE_DELETE', text: aMid[i++] });
      while (j < n) midOps.push({ type: 'UNIFIED_DIFF_LINE_TYPE_INSERT', text: bMid[j++] });

      let runStart = -1;
      for (let k = 0; k <= midOps.length; k++) {
        const isSame = k < midOps.length && midOps[k].type === 'UNIFIED_DIFF_LINE_TYPE_UNCHANGED';
        if (isSame) {
          if (runStart < 0) runStart = k;
        } else {
          if (runStart >= 0) {
            const runLen = k - runStart;
            if (runLen > contextLines * 2 + 1) {
              for (let r = runStart; r < runStart + contextLines; r++) ops.push(midOps[r]);
              ops.push({
                type: 'UNIFIED_DIFF_LINE_TYPE_HUNK_HEADER',
                text: t('··· 省略 {count} 行未改动 ···', { count: runLen - contextLines * 2 }),
              });
              for (let r = k - contextLines; r < k; r++) ops.push(midOps[r]);
            } else {
              for (let r = runStart; r < k; r++) ops.push(midOps[r]);
            }
            runStart = -1;
          }
          if (k < midOps.length) ops.push(midOps[k]);
        }
      }
    } else {
      for (const text of aMid) ops.push({ type: 'UNIFIED_DIFF_LINE_TYPE_DELETE', text });
      for (const text of bMid) ops.push({ type: 'UNIFIED_DIFF_LINE_TYPE_INSERT', text });
    }

    const trailCount = Math.min(suffix, contextLines);
    const trailStart = a.length - suffix;
    for (let i = 0; i < trailCount; i++) {
      ops.push({ type: 'UNIFIED_DIFF_LINE_TYPE_UNCHANGED', text: a[trailStart + i] });
    }

    return ops;
  }

  function diffLinesFromToolArgs(args) {
    if (!args || typeof args !== 'object') return [];
    const out = [];
    const appendHunk = (lines, label) => {
      if (!lines.length) return;
      if (out.length) {
        out.push({ type: 'UNIFIED_DIFF_LINE_TYPE_HUNK_HEADER', text: label || t('── 下一处修改 ──') });
      }
      out.push(...lines);
    };

    const edits = Array.isArray(args.Edits) ? args.Edits : Array.isArray(args.edits) ? args.edits : null;
    if (edits && edits.length) {
      for (let i = 0; i < edits.length; i++) {
        const ed = edits[i];
        if (!ed || typeof ed !== 'object') continue;
        const tgt = typeof ed.Target === 'string' ? ed.Target : typeof ed.target === 'string' ? ed.target : '';
        const rep =
          typeof ed.Replacement === 'string' ? ed.Replacement : typeof ed.replacement === 'string' ? ed.replacement : '';
        if (tgt || rep) appendHunk(computeLineDiff(tgt, rep), t('── 修改 #{n} ──', { n: i + 1 }));
      }
      return out;
    }

    const target =
      typeof args.Target === 'string'
        ? args.Target
        : typeof args.target === 'string'
          ? args.target
          : typeof args.TargetContent === 'string'
            ? args.TargetContent
            : typeof args.targetContent === 'string'
              ? args.targetContent
              : null;
    const replacement =
      typeof args.Replacement === 'string'
        ? args.Replacement
        : typeof args.replacement === 'string'
          ? args.replacement
          : typeof args.ReplacementContent === 'string'
            ? args.ReplacementContent
            : typeof args.replacementContent === 'string'
              ? args.replacementContent
              : null;
    if (target !== null || replacement !== null) {
      return computeLineDiff(target || '', replacement || '');
    }

    const chunks = Array.isArray(args.ReplacementChunks)
      ? args.ReplacementChunks
      : Array.isArray(args.replacementChunks)
        ? args.replacementChunks
        : null;
    if (chunks && chunks.length) {
      for (let i = 0; i < chunks.length; i++) {
        const ch = chunks[i];
        if (!ch || typeof ch !== 'object') continue;
        const tgt =
          typeof ch.TargetContent === 'string'
            ? ch.TargetContent
            : typeof ch.targetContent === 'string'
              ? ch.targetContent
              : '';
        const rep =
          typeof ch.ReplacementContent === 'string'
            ? ch.ReplacementContent
            : typeof ch.replacementContent === 'string'
              ? ch.replacementContent
              : '';
        if (tgt || rep) appendHunk(computeLineDiff(tgt, rep), t('── 修改 #{n} ──', { n: i + 1 }));
      }
      return out;
    }

    const content =
      typeof args.Content === 'string'
        ? args.Content
        : typeof args.content === 'string'
          ? args.content
          : typeof args.CodeContent === 'string'
            ? args.CodeContent
            : typeof args.codeContent === 'string'
              ? args.codeContent
              : null;
    if (content !== null && content.length > 0) {
      return splitLinesNormalized(content).map((text) => ({
        type: 'UNIFIED_DIFF_LINE_TYPE_INSERT',
        text,
      }));
    }

    return [];
  }

  function collapseDiffToHunks(lines, contextLines = 3) {
    if (!Array.isArray(lines) || !lines.length) return [];

    const numbered = [];
    let oldLine = 1;
    let newLine = 1;
    const changeIndices = [];

    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      const t = l.type;
      const text = l.text || '';
      if (t === 'UNIFIED_DIFF_LINE_TYPE_HUNK_HEADER') {
        const m = /^@@\s*-(\d+)(?:,\d+)?\s+\+(\d+)(?:,\d+)?\s*@@/.exec(text);
        if (m) {
          oldLine = parseInt(m[1], 10) || oldLine;
          newLine = parseInt(m[2], 10) || newLine;
        }
        numbered.push({ type: t, text, oldNo: null, newNo: null });
      } else if (t === 'UNIFIED_DIFF_LINE_TYPE_DELETE') {
        changeIndices.push(i);
        numbered.push({ type: t, text, oldNo: oldLine++, newNo: null });
      } else if (t === 'UNIFIED_DIFF_LINE_TYPE_INSERT') {
        changeIndices.push(i);
        numbered.push({ type: t, text, oldNo: null, newNo: newLine++ });
      } else {
        numbered.push({ type: 'UNIFIED_DIFF_LINE_TYPE_UNCHANGED', text, oldNo: oldLine++, newNo: newLine++ });
      }
    }

    if (!changeIndices.length) return [];

    const intervals = [];
    for (const idx of changeIndices) {
      let start = Math.max(0, idx - contextLines);
      let end = Math.min(numbered.length - 1, idx + contextLines);
      for (let k = idx - 1; k >= start; k--) {
        if (numbered[k].type === 'UNIFIED_DIFF_LINE_TYPE_HUNK_HEADER') {
          start = k;
          break;
        }
      }
      for (let k = idx + 1; k <= end; k++) {
        if (numbered[k].type === 'UNIFIED_DIFF_LINE_TYPE_HUNK_HEADER') {
          end = k - 1;
          break;
        }
      }
      const prev = intervals[intervals.length - 1];
      if (
        prev &&
        start <= prev[1] + 2 &&
        (start <= prev[1] || numbered[start].type !== 'UNIFIED_DIFF_LINE_TYPE_HUNK_HEADER')
      ) {
        prev[1] = Math.max(prev[1], end);
      } else {
        intervals.push([start, end]);
      }
    }

    const out = [];
    for (const [start, end] of intervals) {
      const slice = numbered.slice(start, end + 1);
      if (!slice.length) continue;

      if (slice[0].type !== 'UNIFIED_DIFF_LINE_TYPE_HUNK_HEADER') {
        let firstOld = null;
        let firstNew = null;
        let oldCnt = 0;
        let newCnt = 0;
        for (const item of slice) {
          if (item.oldNo !== null) {
            if (firstOld === null) firstOld = item.oldNo;
            oldCnt++;
          }
          if (item.newNo !== null) {
            if (firstNew === null) firstNew = item.newNo;
            newCnt++;
          }
        }
        const oStart = firstOld ?? firstNew ?? 1;
        const nStart = firstNew ?? firstOld ?? 1;
        out.push({
          type: 'UNIFIED_DIFF_LINE_TYPE_HUNK_HEADER',
          text: `@@ -${oStart},${oldCnt} +${nStart},${newCnt} @@`,
          oldNo: null,
          newNo: null,
        });
      }

      for (const item of slice) {
        out.push(item);
      }
    }

    return out;
  }

  function extractFileChangeFromStep(step, correlatedToolCall) {
    const type = step.type || '';
    const ca = step.codeAction || null;
    const tc = step.metadata?.toolCall || correlatedToolCall || null;
    const toolName = tc?.name || step.generic?.toolName || step.generic?.name || '';
    const isCodeAction = type === 'CORTEX_STEP_TYPE_CODE_ACTION' && Boolean(ca);
    const isEditTool = FILE_EDIT_TOOL_NAMES.has(toolName);
    if (!isCodeAction && !isEditTool) return null;

    const toolArgs =
      parseToolArgsJson(tc?.argumentsJson) ||
      (correlatedToolCall ? parseToolArgsJson(correlatedToolCall.argumentsJson) : null) ||
      step.generic?.args ||
      ca?.actionSpec?.editFile ||
      ca?.actionSpec?.writeFile ||
      null;

    const rawPath =
      ca?.actionResult?.edit?.absoluteUri ||
      ca?.actionSpec?.createFile?.path?.absoluteUri ||
      ca?.actionSpec?.modifyFile?.path?.absoluteUri ||
      ca?.actionSpec?.deleteFile?.path?.absoluteUri ||
      ca?.actionSpec?.command?.targetUri ||
      (typeof toolArgs?.Path === 'string' ? toolArgs.Path : '') ||
      (typeof toolArgs?.path === 'string' ? toolArgs.path : '') ||
      (typeof toolArgs?.TargetFile === 'string' ? toolArgs.TargetFile : '') ||
      (typeof toolArgs?.targetFile === 'string' ? toolArgs.targetFile : '') ||
      '';

    const uri = rawPath && !rawPath.startsWith('file://') && rawPath.startsWith('/') ? `file://${rawPath}` : rawPath;
    const isNew = Boolean(
      ca?.actionResult?.edit?.createFile ||
        ca?.actionSpec?.createFile ||
        ((toolName === 'write_file' || toolName === 'write_to_file') && !toolArgs?.Overwrite && !toolArgs?.Append)
    );
    const description = ca?.description || step.metadata?.toolSummary || '';

    let diffLines = normalizeDiffLines(
      ca?.actionResult?.edit?.diff?.unifiedDiff?.lines ||
        ca?.actionResult?.edit?.diff?.lines ||
        ca?.actionResult?.diff?.unifiedDiff?.lines ||
        ca?.actionResult?.diff?.lines ||
        ca?.diff?.unifiedDiff?.lines ||
        ca?.diff?.lines
    );

    if (!diffLines.length) {
      const rawDiffStr = [
        typeof ca?.actionResult?.edit?.diff?.unifiedDiff === 'string' ? ca.actionResult.edit.diff.unifiedDiff : '',
        typeof ca?.actionResult?.edit?.diff?.unifiedDiff?.unifiedDiff === 'string'
          ? ca.actionResult.edit.diff.unifiedDiff.unifiedDiff
          : '',
        typeof ca?.actionResult?.edit?.diff?.unifiedDiff?.diff === 'string' ? ca.actionResult.edit.diff.unifiedDiff.diff : '',
        typeof ca?.actionResult?.edit?.diff?.diff === 'string' ? ca.actionResult.edit.diff.diff : '',
        typeof ca?.actionResult?.edit?.diff?.patch === 'string' ? ca.actionResult.edit.diff.patch : '',
        typeof ca?.actionResult?.diff?.unifiedDiff === 'string' ? ca.actionResult.diff.unifiedDiff : '',
        typeof ca?.unifiedDiff === 'string' ? ca.unifiedDiff : '',
        typeof step.generic?.result?.diff === 'string' ? step.generic.result.diff : '',
        typeof step.generic?.result?.unifiedDiff === 'string' ? step.generic.result.unifiedDiff : '',
      ].find((s) => s && s.trim());
      if (rawDiffStr) diffLines = parseUnifiedDiffText(rawDiffStr);
    }

    if (!diffLines.length && ca?.actionResult?.edit) {
      const ed = ca.actionResult.edit;
      const before =
        typeof ed.originalContent === 'string'
          ? ed.originalContent
          : typeof ed.oldContent === 'string'
            ? ed.oldContent
            : typeof ed.before === 'string'
              ? ed.before
              : null;
      const after =
        typeof ed.modifiedContent === 'string'
          ? ed.modifiedContent
          : typeof ed.newContent === 'string'
            ? ed.newContent
            : typeof ed.after === 'string'
              ? ed.after
              : null;
      if (before !== null && after !== null) {
        diffLines = computeLineDiff(before, after);
      }
    }

    if (!diffLines.length) {
      const reps = Array.isArray(ca?.replacementInfos)
        ? ca.replacementInfos
        : Array.isArray(ca?.actionSpec?.command?.replacementChunks)
          ? ca.actionSpec.command.replacementChunks
          : null;
      if (reps && reps.length) {
        for (let i = 0; i < reps.length; i++) {
          const r = reps[i];
          if (!r || typeof r !== 'object') continue;
          const oldT =
            typeof r.originalContent === 'string'
              ? r.originalContent
              : typeof r.targetContent === 'string'
                ? r.targetContent
                : '';
          const newT =
            typeof r.replacementContent === 'string'
              ? r.replacementContent
              : typeof r.newContent === 'string'
                ? r.newContent
                : '';
          if (oldT || newT) {
            if (diffLines.length) {
              diffLines.push({ type: 'UNIFIED_DIFF_LINE_TYPE_HUNK_HEADER', text: t('── 修改 #{n} ──', { n: i + 1 }) });
            }
            diffLines.push(...computeLineDiff(oldT, newT));
          }
        }
      }
    }

    if (!diffLines.length && toolArgs) {
      diffLines = diffLinesFromToolArgs(toolArgs);
    }

    if (!diffLines.length) {
      const createdBody =
        typeof ca?.actionSpec?.createFile?.content === 'string'
          ? ca.actionSpec.createFile.content
          : typeof ca?.actionSpec?.createFile?.instruction === 'string'
            ? ca.actionSpec.createFile.instruction
            : '';
      if (createdBody) {
        diffLines = splitLinesNormalized(createdBody).map((text) => ({
          type: 'UNIFIED_DIFF_LINE_TYPE_INSERT',
          text,
        }));
      }
    }

    diffLines = collapseDiffToHunks(diffLines, 3);

    return {
      uri,
      fileName: uri ? baseName(uri) : description || t('文件修改'),
      isNew,
      description,
      diffLines,
    };
  }

  AGLR.diff = {
    FILE_EDIT_TOOL_NAMES,
    computeLineDiff,
    collapseDiffToHunks,
    extractFileChangeFromStep,
  };
})();
