/**
 * Streaming-resilient GFM Markdown & lightweight syntax highlighter for mobile chat.
 *
 * Matches Antigravity Desktop App & Official Remote Control typography:
 *  - Escapes all raw HTML first to prevent XSS
 *  - Preserves ordered list numbering (`<ol start="N">`) & supports nested sub-lists,
 *    task lists (`- [x]`), and indented fenced code blocks inside list items
 *  - GitHub-style alerts (`> [!NOTE]`, `> [!TIP]`, `> [!IMPORTANT]`, `> [!WARNING]`, `> [!CAUTION]`)
 *  - File reference chips (`[name](file:///path#L10-L20)`) matching Desktop App
 *  - SVG copy button & zero-dependency syntax highlighting for code blocks
 *  - Streaming-friendly handling of unclosed code fences + LRU render cache
 */
(() => {
  const AGLR = (window.AGLR = window.AGLR || {});
  const t = (key, vars) => {
    if (AGLR.i18n) return AGLR.i18n.t(key, vars);
    if (!vars) return key;
    return String(key).replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
  };
  const COPY_ICON_SVG =
    '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5.5" y="5.5" width="8" height="8" rx="1.6"/><path d="M10.5 5.5V3.6A1.6 1.6 0 0 0 8.9 2H3.6A1.6 1.6 0 0 0 2 3.6v5.3a1.6 1.6 0 0 0 1.6 1.6h1.9"/></svg>';

  const ALERT_META = {
    NOTE: { cls: 'note', title: 'Note' },
    TIP: { cls: 'tip', title: 'Tip' },
    IMPORTANT: { cls: 'important', title: 'Important' },
    WARNING: { cls: 'warning', title: 'Warning' },
    CAUTION: { cls: 'caution', title: 'Caution' },
  };

  const CACHE_LIMIT = 320;
  const mdCache = new Map();

  function escHtml(s) {
    return String(s ?? '').replace(/[&<>"']/g, (c) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    }[c]));
  }

  // Single-pass token highlighter: every slice is escaped exactly once.
  const SHELL_LANGS = new Set(['sh', 'bash', 'zsh', 'shell', 'console', 'terminal']);
  const TOKEN_RE =
    /(\/\/[^\n]*|#(?!!\[)[^\n]*|\/\*[\s\S]*?\*\/)|("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\\n])*`)|((?:^|(?<=\s))--?[a-zA-Z0-9][\w-]*)|\b(sudo|git|npm|pnpm|yarn|node|npx|bash|zsh|sh|curl|ssh|scp|docker|kubectl|tcpdump|grep|rg|awk|sed|cat|ls|cd|rm|cp|mv|mkdir|chmod|chown|export|source|echo|const|let|var|function|return|async|await|import|from|export|default|class|extends|new|if|else|for|while|switch|case|break|continue|try|catch|finally|throw|typeof|instanceof|in|of|true|false|null|undefined|def|elif|except|lambda|with|as|pass|yield|None|True|False|fn|pub|mut|impl|struct|enum|match|use|func|package|go|defer|interface|type)\b|\b(\d+(?:\.\d+){0,3}%?)\b/gm;

  function highlightCode(raw, lang) {
    const cleanLang = String(lang || '').trim().toLowerCase();
    if (!raw || cleanLang === 'text' || cleanLang === 'plain' || cleanLang === 'txt') {
      return escHtml(raw);
    }
    const isShell = SHELL_LANGS.has(cleanLang);
    let out = '';
    let last = 0;
    TOKEN_RE.lastIndex = 0;
    let m;
    while ((m = TOKEN_RE.exec(raw)) !== null) {
      if (m.index > last) {
        out += escHtml(raw.slice(last, m.index));
      }
      const [full, comment, str, flag, kw, num] = m;
      if (comment) {
        // Only treat `#` comments in shell/python/yaml/toml/ruby/etc., not CSS hex colors
        if (comment.startsWith('#') && /^(?:css|scss|less|html|xml|svg|c|cpp|java|rust|go|js|jsx|ts|tsx|json)$/.test(cleanLang)) {
          out += escHtml(full);
        } else {
          out += `<span class="hl-c">${escHtml(full)}</span>`;
        }
      } else if (str) {
        out += `<span class="hl-s">${escHtml(full)}</span>`;
      } else if (flag) {
        out += isShell ? `<span class="hl-fl">${escHtml(full)}</span>` : escHtml(full);
      } else if (kw) {
        out += `<span class="hl-k">${escHtml(full)}</span>`;
      } else if (num) {
        out += `<span class="hl-n">${escHtml(full)}</span>`;
      } else {
        out += escHtml(full);
      }
      last = m.index + full.length;
    }
    if (last < raw.length) {
      out += escHtml(raw.slice(last));
    }
    return out;
  }

  function parseFileLink(rawUrl, fallbackLabel) {
    let decoded = rawUrl.replace(/^file:\/\//i, '');
    try {
      decoded = decodeURIComponent(decoded);
    } catch {
      // keep raw
    }
    let lineSuffix = '';
    const hashMatch = /#L(\d+)(?:-L?(\d+))?$/i.exec(decoded);
    if (hashMatch) {
      lineSuffix = hashMatch[2] ? `:${hashMatch[1]}-${hashMatch[2]}` : `:${hashMatch[1]}`;
      decoded = decoded.slice(0, hashMatch.index);
    }
    const parts = decoded.split('/').filter(Boolean);
    const base = parts.length ? parts[parts.length - 1] : decoded;
    const cleanLabel = String(fallbackLabel || '').replace(/<\/?code>/g, '').trim() || base;
    // Avoid duplicating line range if the author already included it in label
    const showSuffix = lineSuffix && !/#L\d+|:\d+/.test(cleanLabel) ? `<span class="md-file-line">${escHtml(lineSuffix)}</span>` : '';
    return `<span class="md-file-chip" title="${escHtml(decoded + (hashMatch ? hashMatch[0] : ''))}">${escHtml(cleanLabel)}${showSuffix}</span>`;
  }

  function isSafeImageSrc(url) {
    if (/^https?:\/\//i.test(url)) return true;
    if (/^\/api\/(?:media|files|conversations)\b/.test(url)) return true;
    if (/^data:image\/(?:png|jpe?g|gif|webp);base64,[a-z0-9+/=\s]+$/i.test(url)) return true;
    return false;
  }

  function renderInline(raw) {
    const slots = [];
    const stash = (html) => {
      const idx = slots.length;
      slots.push(html);
      return `\u0000SLOT${idx}\u0000`;
    };

    // 1. Protect inline code spans first (supports single or double backticks)
    let text = escHtml(raw).replace(/(`{1,2})([^`\n]+?)\1/g, (_, _ticks, code) =>
      stash(`<code>${code}</code>`)
    );

    // 2. Images ![alt](url)
    text = text.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_, alt, rawUrl) => {
      const unescapedUrl = rawUrl.replace(/&amp;/g, '&');
      if (/^file:\/\//i.test(unescapedUrl)) {
        const mediaUrl = `/api/media?uri=${encodeURIComponent(unescapedUrl)}`;
        return stash(`<img src="${escHtml(mediaUrl)}" alt="${alt}" class="md-img" loading="lazy">`);
      }
      if (/^\/(?!api\/).+\.(?:png|jpe?g|webp|gif|svg|bmp|ico|avif)$/i.test(unescapedUrl)) {
        const mediaUrl = `/api/media?path=${encodeURIComponent(unescapedUrl)}`;
        return stash(`<img src="${escHtml(mediaUrl)}" alt="${alt}" class="md-img" loading="lazy">`);
      }
      if (isSafeImageSrc(unescapedUrl)) {
        return stash(`<img src="${escHtml(unescapedUrl)}" alt="${alt}" class="md-img" loading="lazy">`);
      }
      return alt ? `[${alt}]` : '';
    });

    // 3. Links [label](url)
    text = text.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, rawUrl) => {
      const unescapedUrl = rawUrl.replace(/&amp;/g, '&');
      // Restore any inline code inside label before wrapping
      const hydratedLabel = label.replace(/\u0000SLOT(\d+)\u0000/g, (__, i) => slots[Number(i)] || '');
      if (/^https?:\/\/|^mailto:/i.test(unescapedUrl)) {
        return stash(`<a href="${escHtml(unescapedUrl)}" target="_blank" rel="noopener noreferrer">${hydratedLabel}</a>`);
      }
      if (/^file:\/\//i.test(unescapedUrl)) {
        return stash(parseFileLink(unescapedUrl, hydratedLabel));
      }
      return stash(`<code>${hydratedLabel.replace(/<\/?code>/g, '')}</code>`);
    });

    // 4. Bold, italic, strikethrough
    text = text.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
    text = text.replace(/__(.+?)__/g, '<strong>$1</strong>');
    text = text.replace(/(^|[^*])\*([^*\n]+?)\*(?!\*)/g, '$1<em>$2</em>');
    text = text.replace(/~~(.+?)~~/g, '<del>$1</del>');

    return text.replace(/\u0000SLOT(\d+)\u0000/g, (_, i) => slots[Number(i)] || '');
  }

  function renderTable(lines) {
    const splitRow = (line) =>
      line
        .trim()
        .replace(/^\|/, '')
        .replace(/\|$/, '')
        .split('|')
        .map((c) => c.trim());
    const headers = splitRow(lines[0]);
    const aligns = splitRow(lines[1]).map((cell) => {
      if (/^:-+:$/.test(cell)) return 'center';
      if (/^-+:$/.test(cell)) return 'right';
      return 'left';
    });
    const bodyRows = lines.slice(2).map(splitRow);
    const ths = headers
      .map((h, idx) => `<th style="text-align:${aligns[idx] || 'left'}">${renderInline(h)}</th>`)
      .join('');
    const trs = bodyRows
      .map(
        (row) =>
          `<tr>${headers
            .map((_, idx) => `<td style="text-align:${aligns[idx] || 'left'}">${renderInline(row[idx] || '')}</td>`)
            .join('')}</tr>`
      )
      .join('');
    return `<div class="md-table-wrap"><table><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table></div>`;
  }

  function renderCodeBlock(rawCode, lang, unclosed) {
    const label = String(lang || '').trim();
    const displayLang = label || 'code';
    return (
      `<div class="code-block${unclosed ? ' is-streaming' : ''}">` +
      `<div class="code-head">` +
      `<span class="code-lang">${escHtml(displayLang)}</span>` +
      `<button type="button" class="code-copy" data-copy-code="1" title="${escHtml(t('复制代码'))}" aria-label="${escHtml(t('复制代码'))}">${COPY_ICON_SVG}</button>` +
      `</div>` +
      `<pre><code>${highlightCode(rawCode, label)}</code></pre>` +
      `</div>`
    );
  }

  function leadingSpaces(s) {
    let n = 0;
    while (n < s.length) {
      if (s[n] === ' ') n++;
      else if (s[n] === '\t') n += 2;
      else break;
    }
    return n;
  }

  function stripIndent(line, count) {
    let i = 0;
    let removed = 0;
    while (i < line.length && removed < count) {
      if (line[i] === ' ') {
        i++;
        removed++;
      } else if (line[i] === '\t') {
        i++;
        removed += 2;
      } else {
        break;
      }
    }
    return line.slice(i);
  }

  const FENCE_OPEN_RE = /^(\s*)(`{3,4}|~{3,4})\s*([a-zA-Z0-9_+#.-]*)\s*$/;
  const LIST_ITEM_RE = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;

  function isBlockBoundary(line) {
    if (!line || !line.trim()) return true;
    if (FENCE_OPEN_RE.test(line)) return true;
    if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)) return true;
    if (/^\s*#{1,6}\s+/.test(line)) return true;
    if (/^\s*>\s?/.test(line)) return true;
    if (LIST_ITEM_RE.test(line)) return true;
    return false;
  }

  function parseBlocks(lines, streaming) {
    const html = [];
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];

      if (!line.trim()) {
        i++;
        continue;
      }

      // 1. Fenced code block (supports leading indentation)
      const fence = FENCE_OPEN_RE.exec(line);
      if (fence) {
        const baseIndent = leadingSpaces(fence[1]);
        const delim = fence[2];
        const lang = fence[3] || '';
        const codeLines = [];
        i++;
        let closed = false;
        while (i < lines.length) {
          const trimmed = lines[i].trim();
          if (trimmed.startsWith(delim) && /^(`{3,4}|~{3,4})\s*$/.test(trimmed)) {
            closed = true;
            i++;
            break;
          }
          codeLines.push(baseIndent > 0 ? stripIndent(lines[i], baseIndent) : lines[i]);
          i++;
        }
        html.push(renderCodeBlock(codeLines.join('\n'), lang, streaming && !closed));
        continue;
      }

      // 2. Horizontal rule
      if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
        html.push('<hr>');
        i++;
        continue;
      }

      // 3. Heading (h1..h6)
      const h = /^\s*(#{1,6})\s+(.+?)\s*$/.exec(line);
      if (h) {
        const level = h[1].length;
        html.push(`<h${level}>${renderInline(h[2])}</h${level}>`);
        i++;
        continue;
      }

      // 4. Markdown GFM table
      if (line.includes('|') && i + 1 < lines.length && /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1])) {
        const tbl = [line, lines[i + 1]];
        i += 2;
        while (i < lines.length && lines[i].includes('|') && lines[i].trim()) {
          tbl.push(lines[i]);
          i++;
        }
        html.push(renderTable(tbl));
        continue;
      }

      // 5. Blockquote & GitHub-style Alerts (> [!NOTE], > [!WARNING], etc.)
      if (/^\s*>\s?/.test(line)) {
        const bqLines = [];
        while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
          bqLines.push(lines[i].replace(/^\s*>\s?/, ''));
          i++;
        }
        const alertMatch = /^\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*(.*)$/i.exec(bqLines[0] || '');
        if (alertMatch) {
          const meta = ALERT_META[alertMatch[1].toUpperCase()];
          const restFirst = alertMatch[2] ? [alertMatch[2]] : [];
          const bodyLines = restFirst.concat(bqLines.slice(1));
          const innerHtml = bodyLines.length ? parseBlocks(bodyLines, streaming) : '';
          html.push(
            `<div class="md-alert ${meta.cls}">` +
              `<div class="md-alert-title">${escHtml(meta.title)}</div>` +
              (innerHtml ? `<div class="md-alert-body">${innerHtml}</div>` : '') +
            `</div>`
          );
        } else {
          html.push(`<blockquote>${parseBlocks(bqLines, streaming)}</blockquote>`);
        }
        continue;
      }

      // 6. Ordered & Unordered Lists (supports indented code fences, nested sub-lists, task items & start="N")
      const listMatch = LIST_ITEM_RE.exec(line);
      if (listMatch) {
        const baseIndent = leadingSpaces(listMatch[1]);
        const isOrdered = /\d/.test(listMatch[2]);
        const startNum = isOrdered ? parseInt(listMatch[2], 10) || 1 : 1;
        const itemsHtml = [];

        while (i < lines.length) {
          const m = LIST_ITEM_RE.exec(lines[i]);
          if (!m) break;
          const ind = leadingSpaces(m[1]);
          const itemOrdered = /\d/.test(m[2]);
          if (ind !== baseIndent || itemOrdered !== isOrdered) break;

          const childIndent = Math.max(baseIndent + 2, m[1].length + m[2].length + 1);
          let firstText = m[3];
          let taskPrefix = '';
          const taskMatch = /^\[([ xX])\]\s+(.*)$/.exec(firstText);
          if (taskMatch) {
            const checked = taskMatch[1].toLowerCase() === 'x';
            taskPrefix = `<span class="md-task-box${checked ? ' checked' : ''}" aria-hidden="true">${checked ? '✓' : ''}</span>`;
            firstText = taskMatch[2];
          }

          const paraLines = [firstText];
          const nestedLines = [];
          let inNestedMode = false;
          i++;

          while (i < lines.length) {
            const cur = lines[i];

            // Blank line: look ahead to see if this list item or sibling continues
            if (!cur.trim()) {
              let look = i + 1;
              while (look < lines.length && !lines[look].trim()) look++;
              if (look >= lines.length) break;
              const nextLine = lines[look];
              const nextIndent = leadingSpaces(nextLine);
              if (nextIndent >= baseIndent + 2) {
                inNestedMode = true;
                nestedLines.push('');
                i++;
                continue;
              }
              const sib = LIST_ITEM_RE.exec(nextLine);
              if (sib && leadingSpaces(sib[1]) === baseIndent && /\d/.test(sib[2]) === isOrdered) {
                i = look; // advance straight to next sibling item
              }
              break;
            }

            const curIndent = leadingSpaces(cur);

            // Indented fenced code block inside this list item
            const subFence = FENCE_OPEN_RE.exec(cur);
            if (subFence && curIndent >= baseIndent + 2) {
              inNestedMode = true;
              const fDelim = subFence[2];
              nestedLines.push(stripIndent(cur, childIndent));
              i++;
              while (i < lines.length) {
                const fl = lines[i];
                nestedLines.push(stripIndent(fl, childIndent));
                const flTrim = fl.trim();
                i++;
                if (flTrim.startsWith(fDelim) && /^(`{3,4}|~{3,4})\s*$/.test(flTrim)) {
                  break;
                }
              }
              continue;
            }

            // Next sibling or outdented block ends this item
            if (curIndent < baseIndent + 2) {
              break;
            }

            // Indented sub-list, blockquote, heading, or post-blank continuation block
            const stripped = stripIndent(cur, childIndent);
            if (inNestedMode || LIST_ITEM_RE.test(stripped) || FENCE_OPEN_RE.test(stripped) || /^>\s?/.test(stripped)) {
              inNestedMode = true;
              nestedLines.push(stripped);
            } else {
              paraLines.push(stripped);
            }
            i++;
          }

          const headHtml = `${taskPrefix}${paraLines.map(renderInline).join('<br>')}`;
          const tailHtml = nestedLines.length ? parseBlocks(nestedLines, streaming) : '';
          itemsHtml.push(
            `<li${taskPrefix ? ' class="md-task-item"' : ''}>${headHtml}${tailHtml ? `<div class="md-li-nested">${tailHtml}</div>` : ''}</li>`
          );
        }

        const tag = isOrdered ? 'ol' : 'ul';
        const startAttr = isOrdered && startNum !== 1 ? ` start="${startNum}"` : '';
        html.push(`<${tag}${startAttr}>${itemsHtml.join('')}</${tag}>`);
        continue;
      }

      // 7. Paragraph
      const para = [];
      while (i < lines.length && lines[i].trim() && !isBlockBoundary(lines[i])) {
        // Also stop before a GFM table header
        if (
          para.length > 0 &&
          lines[i].includes('|') &&
          i + 1 < lines.length &&
          /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1])
        ) {
          break;
        }
        para.push(lines[i]);
        i++;
      }
      if (!para.length) {
        para.push(lines[i]);
        i++;
      }
      html.push(`<p>${para.map(renderInline).join('<br>')}</p>`);
    }

    return html.join('\n');
  }

  function renderMarkdown(input, options = {}) {
    const raw = String(input || '');
    if (!raw.trim()) return '';
    const streaming = Boolean(options && options.streaming);
    const cacheKey = `${streaming ? '1:' : '0:'}${raw}`;
    if (mdCache.has(cacheKey)) {
      return mdCache.get(cacheKey);
    }

    const lines = raw.replace(/\r\n/g, '\n').split('\n');
    const rendered = parseBlocks(lines, streaming);

    if (mdCache.size >= CACHE_LIMIT) {
      const oldest = mdCache.keys().next().value;
      mdCache.delete(oldest);
    }
    mdCache.set(cacheKey, rendered);
    return rendered;
  }

  window.renderMarkdown = renderMarkdown;
  window.escHtml = escHtml;
})();
