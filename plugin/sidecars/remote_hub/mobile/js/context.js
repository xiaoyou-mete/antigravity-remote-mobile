/**
 * Desktop-parity Composer "Add Context" (+) popover, mobile image/file
 * attachment preparation (with automatic canvas compression for large photos),
 * `@ Mentions` & `/` Actions helpers, and outgoing message payload builder.
 */
(() => {
  const AGLR = (window.AGLR = window.AGLR || {});
  const t = (key, vars) => {
    if (AGLR.i18n) return AGLR.i18n.t(key, vars);
    if (!vars) return key;
    return String(key).replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
  };

  const RASTER_TYPES = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/webp']);
  const TRANSCODE_IMAGE_TYPES = new Set(['image/heic', 'image/heif', 'image/bmp', 'image/avif', 'image/tiff']);
  const PASSTHROUGH_IMAGE_TYPES = new Set(['image/gif', 'image/svg+xml']);
  const IMAGE_MIME_BY_EXT = {
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    webp: 'image/webp',
    gif: 'image/gif',
    svg: 'image/svg+xml',
    heic: 'image/heic',
    heif: 'image/heif',
    bmp: 'image/bmp',
    avif: 'image/avif',
  };
  const MAX_IMAGE_COUNT = 5;
  const MAX_IMAGE_BYTES = 1024 * 1024; // 1 MiB per image
  const MAX_TOTAL_IMAGE_BYTES = 2621440; // 2.5 MiB total
  const MAX_TEXT_FILE_BYTES = 200 * 1024; // 200 KiB per text/code file
  const MAX_RASTER_DIM = 2048;
  const SCALE_STEPS = [1, 0.85, 0.7, 0.55];
  const QUALITY_STEPS = [0.86, 0.76, 0.66, 0.56];

  const TEXT_EXT_RE =
    /\.(?:txt|md|markdown|json|yaml|yml|toml|ini|env|log|csv|tsv|xml|html|htm|css|scss|less|js|mjs|cjs|ts|tsx|jsx|py|rb|go|rs|java|kt|swift|c|cc|cpp|h|hpp|sh|zsh|bash|sql|graphql|proto|vue|svelte|dockerfile|gitignore|conf|cfg)$/i;

  const SLASH_ACTIONS = [
    { cmd: '/plan', desc: '先制定分步执行计划' },
    { cmd: '/compact', desc: '压缩当前对话上下文' },
    { cmd: '/goal', desc: '持续执行直至彻底完成目标' },
    { cmd: '/grill-me', desc: '通过提问对齐方案与细节' },
    { cmd: '/boost', desc: '深度思考与严格验证模式' },
  ];

  const CTX_ICONS = {
    paperclip:
      '<svg viewBox="0 0 18 18" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12.6 5.2L6.8 11a2 2 0 0 0 2.8 2.8l6.2-6.2a3.4 3.4 0 0 0-4.8-4.8L4.6 9.2a4.8 4.8 0 0 0 6.8 6.8l5.2-5.2"/></svg>',
    image:
      '<svg viewBox="0 0 18 18" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2.5" y="3" width="13" height="12" rx="2.2"/><circle cx="6.5" cy="7" r="1.15"/><path d="M15.5 12.2l-3.4-3.4a1.1 1.1 0 0 0-1.55 0L4.8 14.5"/></svg>',
    at:
      '<svg viewBox="0 0 18 18" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="9" cy="9" r="2.7"/><path d="M11.7 9v.8a1.9 1.9 0 0 0 3.8 0V9a6.5 6.5 0 1 0-2.6 5.2"/></svg>',
    slash:
      '<svg viewBox="0 0 18 18" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2.8" y="2.8" width="12.4" height="12.4" rx="2.4"/><path d="M11.2 6.2L6.8 11.8"/></svg>',
    close:
      '<svg viewBox="0 0 14 14" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M3.5 3.5l7 7M10.5 3.5l-7 7"/></svg>',
  };

  function formatAttachmentBytes(bytes) {
    const n = Number(bytes) || 0;
    if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
    return `${Math.max(1, Math.ceil(n / 1024))} KB`;
  }

  function inferImageMimeType(file) {
    const raw = String(file?.type || '').trim().toLowerCase();
    if (raw === 'image/jpg') return 'image/jpeg';
    if (raw && raw.startsWith('image/')) return raw;
    const ext = (String(file?.name || '').split('.').pop() || '').toLowerCase();
    return IMAGE_MIME_BY_EXT[ext] || '';
  }

  function isImageFile(file) {
    if (!file) return false;
    return Boolean(inferImageMimeType(file));
  }

  function isLikelyTextFile(file) {
    if (!file) return false;
    if (typeof file.type === 'string' && (file.type.startsWith('text/') || /json|xml|javascript|ecmascript|yaml|toml/.test(file.type))) {
      return true;
    }
    return TEXT_EXT_RE.test(file.name || '');
  }

  function blobToBase64(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const res = String(reader.result || '');
        resolve(res.split(',')[1] || '');
      };
      reader.onerror = () => reject(reader.error || new Error(t('读取文件失败')));
      reader.readAsDataURL(blob);
    });
  }

  function loadImageEl(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        resolve(img);
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error(t('无法解析图片：{name}', { name: file.name })));
      };
      img.src = url;
    });
  }

  function canvasToBlob(canvas, mimeType, quality) {
    return new Promise((resolve, reject) => {
      canvas.toBlob(
        (blob) => (blob ? resolve(blob) : reject(new Error(t('图片压缩失败')))),
        mimeType,
        quality
      );
    });
  }

  async function transcodeRasterImage(file) {
    const img = await loadImageEl(file);
    const rawW = img.naturalWidth || img.width;
    const rawH = img.naturalHeight || img.height;
    const longest = Math.max(rawW, rawH);
    const baseRatio = longest > MAX_RASTER_DIM ? MAX_RASTER_DIM / longest : 1;
    const baseW = Math.max(1, Math.round(rawW * baseRatio));
    const baseH = Math.max(1, Math.round(rawH * baseRatio));

    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error(t('浏览器不支持图片压缩'));

    for (const scale of SCALE_STEPS) {
      const width = Math.max(1, Math.round(baseW * scale));
      const height = Math.max(1, Math.round(baseH * scale));
      canvas.width = width;
      canvas.height = height;
      ctx.clearRect(0, 0, width, height);
      ctx.drawImage(img, 0, 0, width, height);

      for (const mimeType of ['image/webp', 'image/jpeg']) {
        for (const quality of QUALITY_STEPS) {
          const blob = await canvasToBlob(canvas, mimeType, quality);
          if (blob.size <= MAX_IMAGE_BYTES) {
            return {
              kind: 'image',
              name: file.name || 'image.jpg',
              mimeType,
              inlineData: await blobToBase64(blob),
              bytes: blob.size,
            };
          }
        }
      }
    }
    throw new Error(
      t('图片 {name} 超过 {size}，请换一张较小的图片', {
        name: file.name,
        size: formatAttachmentBytes(MAX_IMAGE_BYTES),
      })
    );
  }

  async function prepareContextFile(file) {
    if (isImageFile(file)) {
      const mimeType = inferImageMimeType(file) || 'image/png';
      if (PASSTHROUGH_IMAGE_TYPES.has(mimeType)) {
        if (file.size > MAX_IMAGE_BYTES) {
          throw new Error(t('{name} 超过 {size}', { name: file.name, size: formatAttachmentBytes(MAX_IMAGE_BYTES) }));
        }
        return {
          kind: 'image',
          name: file.name || 'image',
          mimeType,
          inlineData: await blobToBase64(file),
          bytes: file.size,
        };
      }
      if (RASTER_TYPES.has(mimeType) && file.size <= MAX_IMAGE_BYTES) {
        return {
          kind: 'image',
          name: file.name || 'image',
          mimeType: mimeType === 'image/jpg' ? 'image/jpeg' : mimeType,
          inlineData: await blobToBase64(file),
          bytes: file.size,
        };
      }
      if (RASTER_TYPES.has(mimeType) || TRANSCODE_IMAGE_TYPES.has(mimeType) || mimeType.startsWith('image/')) {
        return transcodeRasterImage(file);
      }
    }

    if (isLikelyTextFile(file)) {
      if (file.size > MAX_TEXT_FILE_BYTES) {
        throw new Error(
          t('文本文件 {name} 超过 {size} 限制', {
            name: file.name,
            size: formatAttachmentBytes(MAX_TEXT_FILE_BYTES),
          })
        );
      }
      const text = await file.text();
      return {
        kind: 'text_file',
        name: file.name || 'attachment.txt',
        mimeType: file.type || 'text/plain',
        text,
        bytes: file.size,
      };
    }

    throw new Error(
      t('暂不支持该文件格式：{name}（支持图片及常见代码/文本文件）', {
        name: file.name || file.type || t('未知类型'),
      })
    );
  }

  /**
   * Build the outgoing `/messages` payload (`items`, `media`) and optimistic UI
   * display fields from typed text + staged context attachments.
   */
  function composeOutgoingPayload(rawText, attachments) {
    const trimmed = String(rawText || '').trim();
    const list = Array.isArray(attachments) ? attachments : [];
    const media = [];
    const previewMedia = [];
    const fileSections = [];
    const fileNames = [];

    for (const att of list) {
      if (!att) continue;
      if (att.kind === 'image' && att.inlineData) {
        const mimeType = att.mimeType || 'image/png';
        const description = typeof att.name === 'string' && att.name.trim() ? att.name.trim() : 'image.png';
        media.push({ mimeType, inlineData: att.inlineData, description });
        previewMedia.push(`data:${mimeType};base64,${att.inlineData}`);
      } else if (att.kind === 'text_file' && typeof att.text === 'string') {
        const ext = (att.name.split('.').pop() || '').toLowerCase();
        const fenceLang = /^[a-z0-9_-]{1,12}$/i.test(ext) ? ext : '';
        fileNames.push(att.name);
        fileSections.push(`[Attached file: ${att.name}]\n\`\`\`${fenceLang}\n${att.text}\n\`\`\``);
      }
    }

    const parts = [];
    if (trimmed) parts.push(trimmed);
    if (fileSections.length) parts.push(fileSections.join('\n\n'));
    const finalText = parts.join('\n\n');

    const items = finalText
      ? [{ type: 'text', text: finalText }]
      : media.length
        ? [{ type: 'text', text: t('请查看附加的图片。') }]
        : [];

    const displayText =
      trimmed ||
      (fileNames.length ? `📎 ${fileNames.join(', ')}` : '');

    return { items, media, previewMedia, displayText };
  }

  function createContextController({ state, $, esc, showToast, onAttachmentsChanged, closeOtherPopovers }) {
    function renderAttachments() {
      const wrap = $('composer-attachments');
      if (!wrap) return;
      const list = state.pendingAttachments || [];
      const processing = Boolean(state.processingAttachments);
      if (!list.length && !processing) {
        wrap.innerHTML = '';
        wrap.classList.add('hidden');
        onAttachmentsChanged?.();
        return;
      }

      wrap.classList.remove('hidden');
      const itemsHtml = list
        .map((att) => {
          if (att.kind === 'image') {
            const src = `data:${att.mimeType || 'image/png'};base64,${att.inlineData}`;
            return `
              <div class="att-thumb" data-att-id="${esc(att.id)}">
                <img src="${esc(src)}" data-preview-src="${esc(src)}" alt="${esc(att.name)}">
                <button type="button" class="att-remove" data-remove-att="${esc(att.id)}" aria-label="${esc(t('移除图片'))}">${CTX_ICONS.close}</button>
              </div>`;
          }
          return `
            <div class="att-file-chip" data-att-id="${esc(att.id)}">
              <span class="att-file-ic">${CTX_ICONS.paperclip}</span>
              <span class="att-file-name">${esc(att.name)}</span>
              <span class="att-file-size">${esc(formatAttachmentBytes(att.bytes))}</span>
              <button type="button" class="att-chip-remove" data-remove-att="${esc(att.id)}" aria-label="${esc(t('移除文件'))}">${CTX_ICONS.close}</button>
            </div>`;
        })
        .join('');
      const loadingHtml = processing
        ? `<div class="att-processing-chip" role="status">${esc(t('正在处理图片…'))}</div>`
        : '';
      wrap.innerHTML = itemsHtml + loadingHtml;
      onAttachmentsChanged?.();
    }

    function renderPopover() {
      const body = $('context-popover-body');
      if (!body) return;

      if (state.contextMenuView === 'actions') {
        const rows = SLASH_ACTIONS.map(
          (a) => `
            <button type="button" class="ctx-row" data-ctx-insert="${esc(a.cmd + ' ')}" role="menuitem">
              <span class="ctx-row-ic">${CTX_ICONS.slash}</span>
              <span class="ctx-row-stack">
                <span class="ctx-row-title">${esc(a.cmd)}</span>
                <span class="ctx-row-desc">${esc(t(a.desc))}</span>
              </span>
            </button>`
        ).join('');
        body.innerHTML = `
          <div class="mp-subhead">
            <button type="button" class="mp-back" data-ctx-back="1">${esc(t('‹ 返回'))}</button>
            <span class="mp-subhead-title">Actions</span>
          </div>
          ${rows}`;
        return;
      }

      body.innerHTML = `
        <div class="ctx-menu-head">${esc(t('添加上下文'))}</div>
        <label for="context-image-input" class="ctx-row" data-ctx-close="1" role="menuitem">
          <span class="ctx-row-ic">${CTX_ICONS.image}</span>
          <span class="ctx-row-title">${esc(t('图片 / 相册'))}</span>
        </label>
        <label for="context-file-input" class="ctx-row" data-ctx-close="1" role="menuitem">
          <span class="ctx-row-ic">${CTX_ICONS.paperclip}</span>
          <span class="ctx-row-title">${esc(t('文件'))}</span>
        </label>
        <button type="button" class="ctx-row" data-ctx-action="mentions" role="menuitem">
          <span class="ctx-row-ic">${CTX_ICONS.at}</span>
          <span class="ctx-row-title">Mentions</span>
        </button>
        <button type="button" class="ctx-row" data-ctx-action="actions" role="menuitem">
          <span class="ctx-row-ic">${CTX_ICONS.slash}</span>
          <span class="ctx-row-title">Actions</span>
          <span class="mp-chevron" aria-hidden="true">›</span>
        </button>`;
    }

    function close() {
      state.contextMenuOpen = false;
      state.contextMenuView = 'root';
      $('context-popover')?.classList.add('hidden');
      $('btn-add-context')?.setAttribute('aria-expanded', 'false');
    }

    function open() {
      closeOtherPopovers?.();
      state.contextMenuOpen = true;
      state.contextMenuView = 'root';
      renderPopover();
      $('context-popover')?.classList.remove('hidden');
      $('btn-add-context')?.setAttribute('aria-expanded', 'true');
    }

    function toggle() {
      if (state.contextMenuOpen) close();
      else open();
    }

    function insertTextAtCursor(snippet) {
      const input = $('composer-input');
      if (!input) return;
      const start = typeof input.selectionStart === 'number' ? input.selectionStart : input.value.length;
      const end = typeof input.selectionEnd === 'number' ? input.selectionEnd : input.value.length;
      const before = input.value.slice(0, start);
      const after = input.value.slice(end);
      const needsSpace = before.length > 0 && !/\s$/.test(before) && !snippet.startsWith(' ');
      const toInsert = (needsSpace ? ' ' : '') + snippet;
      input.value = before + toInsert + after;
      const nextPos = start + toInsert.length;
      input.focus();
      input.setSelectionRange?.(nextPos, nextPos);
      input.dispatchEvent?.(new Event('input', { bubbles: true }));
    }

    async function addFiles(fileList) {
      const files = Array.from(fileList || []);
      if (!files.length) return;

      const startConvId = state.activeId || '';
      const startDraftKey = startConvId || '__draft__';
      const existingImgs = (state.pendingAttachments || []).filter((a) => a.kind === 'image');
      let imgCount = existingImgs.length;
      let totalImgBytes = existingImgs.reduce((sum, a) => sum + (a.bytes || 0), 0);

      state.processingAttachments = true;
      renderAttachments();
      try {
        for (const file of files) {
          try {
            if (isImageFile(file) && imgCount >= MAX_IMAGE_COUNT) {
              showToast?.(t('单条消息最多附加 {count} 张图片', { count: MAX_IMAGE_COUNT }));
              continue;
            }
            const prepared = await prepareContextFile(file);
            if (prepared.kind === 'image') {
              if (totalImgBytes + prepared.bytes > MAX_TOTAL_IMAGE_BYTES) {
                showToast?.(t('图片总大小不能超过 {size}', { size: formatAttachmentBytes(MAX_TOTAL_IMAGE_BYTES) }));
                continue;
              }
              totalImgBytes += prepared.bytes;
              imgCount += 1;
            }
            const entry = {
              id: `att-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
              ...prepared,
            };
            if ((state.activeId || '') === startConvId) {
              state.pendingAttachments.push(entry);
            } else if (state.draftByConv) {
              const prev = state.draftByConv.get(startDraftKey) || { text: '', attachments: [] };
              state.draftByConv.set(startDraftKey, {
                text: prev.text || '',
                attachments: (prev.attachments || []).concat(entry),
              });
            }
          } catch (err) {
            showToast?.(err?.message || t('添加附件失败'));
          }
        }
      } finally {
        state.processingAttachments = false;
        renderAttachments();
      }
    }

    function removeAttachment(id) {
      state.pendingAttachments = (state.pendingAttachments || []).filter((a) => a.id !== id);
      renderAttachments();
    }

    function clearAttachments() {
      state.pendingAttachments = [];
      renderAttachments();
    }

    function handlePopoverAction(action) {
      if (action === 'files') {
        close();
        $('context-file-input')?.click();
      } else if (action === 'photos') {
        close();
        $('context-image-input')?.click();
      } else if (action === 'mentions') {
        close();
        insertTextAtCursor('@');
      } else if (action === 'actions') {
        state.contextMenuView = 'actions';
        renderPopover();
      }
    }

    return {
      open,
      close,
      toggle,
      renderPopover,
      renderAttachments,
      addFiles,
      removeAttachment,
      clearAttachments,
      insertTextAtCursor,
      handlePopoverAction,
    };
  }

  AGLR.context = {
    formatAttachmentBytes,
    composeOutgoingPayload,
    createContextController,
  };
})();
