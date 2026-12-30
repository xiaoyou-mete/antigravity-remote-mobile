/**
 * Shared crisp SVG icon set (matching Official Antigravity Remote Control)
 * and pure formatting utilities for the mobile web client.
 */
(() => {
  const AGLR = (window.AGLR = window.AGLR || {});
  const t = (key, vars) => {
    if (AGLR.i18n) return AGLR.i18n.t(key, vars);
    if (!vars) return key;
    return String(key).replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
  };

  const CLAUDE_LOGO_PATH =
    'm4.714 15.956 4.718-2.648.079-.23-.08-.128h-.23l-.79-.048-2.695-.073-2.337-.097-2.265-.122-.57-.121-.535-.704.055-.353.48-.321.685.06 1.518.104 2.277.157 1.651.098 2.447.255h.389l.054-.158-.133-.097-.103-.098-2.356-1.596-2.55-1.688-1.336-.972-.722-.491L2 6.223l-.158-1.008.656-.722.88.06.224.061.893.686 1.906 1.476 2.49 1.833.364.304.146-.104.018-.072-.164-.274-1.354-2.446-1.445-2.49-.644-1.032-.17-.619a3 3 0 0 1-.103-.729L6.287.133 6.7 0l.995.134.42.364.619 1.415L9.735 4.14l1.555 3.03.455.898.243.832.09.255h.159V9.01l.127-1.706.237-2.095.23-2.695.08-.76.376-.91.747-.492.583.28.48.685-.067.444-.286 1.851-.558 2.903-.365 1.942h.213l.243-.242.983-1.306 1.652-2.064.728-.82.85-.904.547-.431h1.032l.759 1.129-.34 1.166-1.063 1.347-.88 1.142-1.263 1.7-.79 1.36.074.11.188-.02 2.853-.606 1.542-.28 1.84-.315.832.388.09.395-.327.807-1.967.486-2.307.462-3.436.813-.043.03.049.061 1.548.146.662.036h1.62l3.018.225.79.522.473.638-.08.485-1.213.62-1.64-.389-3.825-.91-1.31-.329h-.183v.11l1.093 1.068 2.003 1.81 2.508 2.33.127.578-.321.455-.34-.049-2.204-1.657-.85-.747-1.925-1.62h-.127v.17l.443.649 2.343 3.521.122 1.08-.17.353-.607.213-.668-.122-1.372-1.924-1.415-2.168-1.141-1.943-.14.08-.674 7.254-.316.37-.728.28-.607-.461-.322-.747.322-1.476.388-1.924.316-1.53.285-1.9.17-.632-.012-.042-.14.018-1.432 1.967-2.18 2.945-1.724 1.845-.413.164-.716-.37.066-.662.401-.589 2.386-3.036 1.439-1.882.929-1.086-.006-.158h-.055L4.138 18.56l-1.13.146-.485-.456.06-.746.231-.243 1.907-1.312Z';

  let brandGradSeq = 0;

  function renderGeminiLogo(size = 16) {
    const gid = `aglr-gm-${++brandGradSeq}`;
    return (
      `<svg viewBox="0 0 20 20" width="${size}" height="${size}" fill="none" aria-hidden="true">` +
      `<defs><linearGradient id="${gid}" x1="2" y1="2" x2="18" y2="18" gradientUnits="userSpaceOnUse">` +
      '<stop offset="0%" stop-color="#4285F4"/><stop offset="36%" stop-color="#9B72CB"/>' +
      '<stop offset="68%" stop-color="#D96570"/><stop offset="100%" stop-color="#F2A600"/>' +
      '</linearGradient></defs>' +
      `<path d="M10 1.8C10.45 6.35 13.65 9.55 18.2 10C13.65 10.45 10.45 13.65 10 18.2C9.55 13.65 6.35 10.45 1.8 10C6.35 9.55 9.55 6.35 10 1.8Z" fill="url(#${gid})"/>` +
      '</svg>'
    );
  }

  function renderClaudeLogo(size = 16) {
    return (
      `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" aria-hidden="true">` +
      `<path fill="#D97757" d="${CLAUDE_LOGO_PATH}"/>` +
      '</svg>'
    );
  }

  function renderModelBrandIcon(brand, size = 16) {
    if (brand === 'gemini') return renderGeminiLogo(size);
    if (brand === 'claude') return renderClaudeLogo(size);
    return '';
  }

  const SVG_ICONS = {
    geminiSparkle: renderGeminiLogo(16),
    claudeLogo: renderClaudeLogo(16),
    backArrow:
      '<svg viewBox="0 0 20 20" width="19" height="19" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15.8 10H4.2"/><path d="M9.2 5L4.2 10l5 5"/></svg>',
    plus:
      '<svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" aria-hidden="true"><path d="M10 4.5v11M4.5 10h11"/></svg>',
    sendUp:
      '<svg viewBox="0 0 18 18" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 14.2V3.8"/><path d="M4.5 8.2L9 3.8l4.5 4.4"/></svg>',
    stopSquare:
      '<svg viewBox="0 0 16 16" width="13" height="13" fill="currentColor" aria-hidden="true"><rect x="2.5" y="2.5" width="11" height="11" rx="2.4"/></svg>',
    warnTriangle:
      '<svg viewBox="0 0 20 20" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8.62 3.45L2.18 14.6a1.6 1.6 0 0 0 1.38 2.4h12.88a1.6 1.6 0 0 0 1.38-2.4L11.38 3.45a1.6 1.6 0 0 0-2.76 0z"/><path d="M10 8v3.6"/><circle cx="10" cy="14.2" r="0.6" fill="currentColor" stroke="none"/></svg>',
    caretDown:
      '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.2 6.2L8 10l3.8-3.8"/></svg>',
    chevron:
      '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 4l4 4-4 4"/></svg>',
    copy:
      '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5.5" y="5.5" width="8" height="8" rx="1.6"/><path d="M10.5 5.5V3.6A1.6 1.6 0 0 0 8.9 2H3.6A1.6 1.6 0 0 0 2 3.6v5.3a1.6 1.6 0 0 0 1.6 1.6h1.9"/></svg>',
    fork:
      '<svg viewBox="0 0 16 16" width="13.5" height="13.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="4.5" cy="3.5" r="1.6"/><circle cx="11.5" cy="3.5" r="1.6"/><circle cx="8" cy="12.5" r="1.6"/><path d="M4.5 5.1v1.3a2 2 0 0 0 2 2h3a2 2 0 0 0 2-2V5.1"/><path d="M8 8.4v2.5"/></svg>',
    thumbUp:
      '<svg viewBox="0 0 16 16" width="13.5" height="13.5" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5.2 7.2V13H3.1a1.1 1.1 0 0 1-1.1-1.1V8.3a1.1 1.1 0 0 1 1.1-1.1h2.1Z"/><path d="M5.2 7.2 7.6 2.8a1.2 1.2 0 0 1 2.2.7l-.5 2.7h3.2a1.3 1.3 0 0 1 1.28 1.54l-.72 4.1a1.3 1.3 0 0 1-1.28 1.16H5.2"/></svg>',
    thumbDown:
      '<svg viewBox="0 0 16 16" width="13.5" height="13.5" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10.8 8.8V3h2.1A1.1 1.1 0 0 1 14 4.1v3.6a1.1 1.1 0 0 1-1.1 1.1h-2.1Z"/><path d="M10.8 8.8 8.4 13.2a1.2 1.2 0 0 1-2.2-.7l.5-2.7H3.5a1.3 1.3 0 0 1-1.28-1.54l.72-4.1A1.3 1.3 0 0 1 4.22 3h6.58"/></svg>',
    undo:
      '<svg viewBox="0 0 16 16" width="13.5" height="13.5" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5.5 4.2 2.5 7l3 2.8"/><path d="M2.8 7h6.4a3.5 3.5 0 0 1 0 7H7.2"/></svg>',
    check:
      '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.2 8.4l3.1 3.1 6.5-6.6"/></svg>',
    terminal:
      '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 5l3.5 3L3 11"/><path d="M8.5 11H13"/></svg>',
    file:
      '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.5 2H4.2A1.2 1.2 0 0 0 3 3.2v9.6A1.2 1.2 0 0 0 4.2 14h7.6a1.2 1.2 0 0 0 1.2-1.2V5.5L9.5 2z"/><path d="M9.5 2v3.5H13"/></svg>',
    edit:
      '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11.2 2.5a1.6 1.6 0 0 1 2.3 2.3L5.6 12.7 2.5 13.5l.8-3.1 7.9-7.9z"/></svg>',
    search:
      '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="7" cy="7" r="4.3"/><path d="M10.3 10.3L13.5 13.5"/></svg>',
    folder:
      '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.2 4.2A1.2 1.2 0 0 1 3.4 3h3l1.4 1.6h4.8a1.2 1.2 0 0 1 1.2 1.2v6a1.2 1.2 0 0 1-1.2 1.2H3.4a1.2 1.2 0 0 1-1.2-1.2V4.2z"/></svg>',
    thought:
      '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="8" r="5.6"/><path d="M8 5.2v3.1l2 1.3"/></svg>',
    subagent:
      '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="6" cy="5.5" r="2.3"/><path d="M2.2 13c0-2.1 1.7-3.6 3.8-3.6s3.8 1.5 3.8 3.6"/><circle cx="11.5" cy="6" r="1.8"/><path d="M11.5 9.6c1.5 0 2.6 1.1 2.6 2.7"/></svg>',
    globe:
      '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="8" r="5.8"/><path d="M2.4 8h11.2"/><path d="M8 2.2c1.7 1.6 2.6 3.6 2.6 5.8S9.7 12.2 8 13.8C6.3 12.2 5.4 10.2 5.4 8S6.3 3.8 8 2.2z"/></svg>',
    lock:
      '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.2" y="7.2" width="9.6" height="6.3" rx="1.5"/><path d="M5.2 7.2V5a2.8 2.8 0 0 1 5.6 0v2.2"/></svg>',
    permReview:
      '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.2" y="7.2" width="9.6" height="6.3" rx="1.5"/><path d="M5.2 7.2V5a2.8 2.8 0 0 1 5.6 0v2.2"/><circle cx="8" cy="10.3" r="0.7" fill="currentColor" stroke="none"/></svg>',
    permAuto:
      '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 1.8L3 3.8v3.9c0 3.1 2.1 5.6 5 6.5 2.9-.9 5-3.4 5-6.5V3.8L8 1.8z"/></svg>',
    permTurbo:
      '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 1.8L3 3.8v3.9c0 3.1 2.1 5.6 5 6.5 2.9-.9 5-3.4 5-6.5V3.8L8 1.8z"/><path d="M8 5.2v3.1"/><circle cx="8" cy="10.5" r="0.65" fill="currentColor" stroke="none"/></svg>',
    infoCircle:
      '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="8" r="5.8"/><path d="M8 7.4v3.2"/><circle cx="8" cy="5.2" r="0.6" fill="currentColor" stroke="none"/></svg>',
    question:
      '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="8" r="6"/><path d="M6.3 6.2a1.8 1.8 0 1 1 2.6 1.6c-.6.3-.9.7-.9 1.4"/><circle cx="8" cy="11.6" r="0.5" fill="currentColor"/></svg>',
    waitingApproval:
      '<svg viewBox="0 0 20 20" width="18" height="18" fill="none" aria-hidden="true"><path d="M16.39 9.28A7 7 0 1 1 10.96 3.65" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/><path d="M7.65 8.55a1.95 1.95 0 1 1 2.72 1.79c-.56.25-.87.62-.87 1.28" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/><circle cx="9.5" cy="14" r="0.85" fill="currentColor"/><circle cx="15.8" cy="4.3" r="2.6" class="conv-badge-dot"/></svg>',
    spark:
      '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 2l1.5 4.5L14 8l-4.5 1.5L8 14l-1.5-4.5L2 8l4.5-1.5L8 2z"/></svg>',
    trash:
      '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.8 4.4h10.4"/><path d="M6.2 4.4V3.1c0-.5.4-.9.9-.9h1.8c.5 0 .9.4.9.9v1.3"/><path d="M4.2 4.4l.6 8.3c.05.7.6 1.2 1.3 1.2h3.8c.7 0 1.25-.5 1.3-1.2l.6-8.3"/></svg>',
    pin:
      '<svg viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.8 2.5l3.7 3.7-2.2 2.2-.7 2.8-5.8-5.8 2.8-.7 2.2-2.2z"/><path d="M6 10L2.5 13.5"/></svg>',
    gauge:
      '<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.6 11.4a5.7 5.7 0 1 1 10.8 0c-.2.6-.7 1-1.3 1H3.9c-.6 0-1.1-.4-1.3-1Z"/><path d="M8 10.1l2.4-2.7"/><circle cx="8" cy="10.1" r="0.85" fill="currentColor" stroke="none"/></svg>',
  };

  function formatRel(iso) {
    if (!iso) return '';
    const ts = Date.parse(iso);
    if (!Number.isFinite(ts)) return '';
    const diff = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (diff < 15) return t('刚刚');
    if (diff < 60) return t('{n}秒前', { n: diff });
    if (diff < 3600) return t('{n}分钟前', { n: Math.floor(diff / 60) });
    if (diff < 86400) return t('{n}小时前', { n: Math.floor(diff / 3600) });
    return t('{n}天前', { n: Math.floor(diff / 86400) });
  }

  function formatCompactRel(iso) {
    if (!iso) return '';
    const ts = Date.parse(iso);
    if (!Number.isFinite(ts)) return '';
    const diff = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (diff < 60) return '1m';
    if (diff < 3600) return `${Math.floor(diff / 60)}m`;
    if (diff < 86400) return `${Math.floor(diff / 3600)}h`;
    return `${Math.floor(diff / 86400)}d`;
  }

  function baseName(uri) {
    const clean = String(uri || '').replace(/^file:\/\//, '');
    const parts = clean.split('/').filter(Boolean);
    return parts.length ? parts[parts.length - 1] : clean;
  }

  function shortDirPath(uri) {
    const clean = String(uri || '').replace(/^file:\/\//i, '');
    const parts = clean.split('/').filter(Boolean);
    if (parts.length <= 1) return '';
    return parts.slice(Math.max(0, parts.length - 3), -1).join('/');
  }

  function textFromItems(items) {
    if (!Array.isArray(items)) return '';
    return items
      .filter((it) => it && typeof it.text === 'string' && it.text.trim())
      .map((it) => it.text.trim())
      .join('\n\n');
  }

  function hashSig(str) {
    const s = String(str || '');
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return `${s.length}:${(h >>> 0).toString(36)}`;
  }

  function formatDurationLabel(raw) {
    if (!raw) return '';
    if (typeof raw === 'object') {
      const secs = Number(raw.seconds || 0) + Number(raw.nanos || 0) / 1e9;
      return secs > 0 ? `${secs.toFixed(1)}s` : '';
    }
    const m = /([\d.]+)\s*s/i.exec(String(raw));
    if (m) {
      const val = parseFloat(m[1]);
      if (Number.isFinite(val) && val > 0) return `${val.toFixed(1)}s`;
    }
    return String(raw).trim();
  }

  function formatElapsedMs(ms) {
    if (!Number.isFinite(ms) || ms < 500) return '';
    const sec = Math.round(ms / 1000);
    if (sec < 60) return `${sec}s`;
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return s > 0 ? `${m}m ${s}s` : `${m}m`;
  }

  function parseToolArgsJson(raw) {
    if (!raw) return null;
    if (typeof raw === 'object') return raw;
    if (typeof raw !== 'string') return null;
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      return null;
    }
  }

  AGLR.SVG_ICONS = SVG_ICONS;
  AGLR.renderModelBrandIcon = renderModelBrandIcon;
  AGLR.utils = {
    formatRel,
    formatCompactRel,
    baseName,
    shortDirPath,
    textFromItems,
    hashSig,
    formatDurationLabel,
    formatElapsedMs,
    parseToolArgsJson,
  };
})();
