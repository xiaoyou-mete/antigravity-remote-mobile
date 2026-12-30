/**
 * Multi-level model & effort tree (1/2/3 levels including Orchestrator planner+executor)
 * and dual-pool (Gemini + Claude, 5-hour + weekly) quota popovers.
 */
(() => {
  const AGLR = (window.AGLR = window.AGLR || {});
  const t = (key, vars) => {
    if (AGLR.i18n) return AGLR.i18n.t(key, vars);
    if (!vars) return key;
    return String(key).replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
  };

  const EFFORT_RANK = {
    off: 0,
    none: 0,
    standard: 1,
    '标准': 1,
    minimal: 2,
    min: 2,
    low: 3,
    medium: 4,
    med: 4,
    high: 5,
    xhigh: 6,
    extra: 6,
    'extra high': 6,
    max: 6,
    thinking: 7,
  };

  function effortRank(variantLabel) {
    const key = String(variantLabel || '').trim().toLowerCase();
    return Object.prototype.hasOwnProperty.call(EFFORT_RANK, key) ? EFFORT_RANK[key] : null;
  }

  const EFFORT_TAIL_RE = /^(Minimal|Low|Medium|High|XHigh|Extra|Max|Thinking)$/i;

  function parseModelPath(fullLabel) {
    const text = String(fullLabel || '').trim();
    if (!text) return [];

    const dblParen = /^(.+?)\s*\(([^()]+)\)\s*\(([^()]+)\)\s*$/.exec(text);
    if (dblParen) {
      return [dblParen[1].trim(), dblParen[2].trim(), dblParen[3].trim()];
    }

    const paren = /^(.+?)\s*\(([^()]+)\)\s*$/.exec(text);
    if (paren) {
      const base = paren[1].trim();
      const inner = paren[2].trim();
      const innerSplit = /^(.+?)\s*(?:[-/,·•|]\s*|\s+)(Minimal|Low|Medium|High|XHigh|Extra|Max|Thinking)$/i.exec(inner);
      if (innerSplit) {
        return [base, innerSplit[1].trim(), innerSplit[2].trim()];
      }
      const orchSub = /^(Orchestrator)\s+(.+)$/i.exec(base);
      if (orchSub && EFFORT_TAIL_RE.test(inner)) {
        return [orchSub[1], orchSub[2].trim(), inner];
      }
      return [base, inner];
    }

    const trailingEffort = /^(.+?)\s+(Minimal|Low|Medium|High|XHigh|Extra|Max|Thinking)$/i.exec(text);
    if (trailingEffort) {
      const base = trailingEffort[1].trim();
      const effort = trailingEffort[2].trim();
      const orchSub = /^(Orchestrator)\s+(.+)$/i.exec(base);
      if (orchSub) return [orchSub[1], orchSub[2].trim(), effort];
      return [base, effort];
    }

    return [text];
  }

  function parseModelEntry(cfg, order) {
    const id = cfg?.modelOrAlias?.model || '';
    const fullLabel = String(cfg?.label || id).trim();
    const pathSegments = parseModelPath(fullLabel);
    const baseName = pathSegments[0] || fullLabel;
    const rawVariant = pathSegments.length > 1 ? pathSegments.slice(1).join(' · ') : '';
    const hasQuotaInfo = cfg?.quotaInfo && typeof cfg.quotaInfo === 'object';
    const resetTime = typeof cfg?.quotaInfo?.resetTime === 'string' ? cfg.quotaInfo.resetTime.trim() : '';
    const quota =
      typeof cfg?.quotaInfo?.remainingFraction === 'number'
        ? cfg.quotaInfo.remainingFraction
        : hasQuotaInfo && resetTime
          ? 0
          : null;
    const weeklySrc = cfg?.quotaInfo?.weeklyQuotaInfo || cfg?.quotaInfo?.weeklyQuota || cfg?.weeklyQuotaInfo || null;
    const weeklyResetTime =
      typeof weeklySrc?.resetTime === 'string'
        ? weeklySrc.resetTime.trim()
        : typeof cfg?.quotaInfo?.weeklyResetTime === 'string'
          ? cfg.quotaInfo.weeklyResetTime.trim()
          : '';
    const weeklyQuota =
      typeof weeklySrc?.remainingFraction === 'number'
        ? weeklySrc.remainingFraction
        : typeof cfg?.quotaInfo?.weeklyRemainingFraction === 'number'
          ? cfg.quotaInfo.weeklyRemainingFraction
          : weeklySrc && weeklyResetTime
            ? 0
            : null;
    return {
      id,
      modelId: typeof cfg?.modelId === 'string' ? cfg.modelId : '',
      tagDescription: typeof cfg?.tagDescription === 'string' ? cfg.tagDescription : '',
      fullLabel,
      pathSegments,
      baseName,
      rawVariant,
      isRecommended: Boolean(cfg?.isRecommended),
      supportsImages: Boolean(cfg?.supportsImages),
      tagTitle: typeof cfg?.tagTitle === 'string' ? cfg.tagTitle.trim() : '',
      quota,
      resetTime,
      weeklyQuota,
      weeklyResetTime,
      order,
    };
  }

  function orderConfigsBySorts(clientModelConfigs, clientModelSorts) {
    const list = Array.isArray(clientModelConfigs) ? clientModelConfigs : [];
    const sorts = Array.isArray(clientModelSorts) ? clientModelSorts : [];
    if (!sorts.length) return list;

    const rankByLabel = new Map();
    let rank = 0;
    for (const sort of sorts) {
      for (const group of Array.isArray(sort?.groups) ? sort.groups : []) {
        for (const lbl of Array.isArray(group?.modelLabels) ? group.modelLabels : []) {
          if (typeof lbl === 'string' && !rankByLabel.has(lbl)) {
            rankByLabel.set(lbl, rank++);
          }
        }
      }
    }
    if (!rankByLabel.size) return list;
    return list
      .map((cfg, idx) => ({ cfg, idx, r: rankByLabel.has(cfg?.label) ? rankByLabel.get(cfg.label) : Number.MAX_SAFE_INTEGER }))
      .sort((a, b) => a.r - b.r || a.idx - b.idx)
      .map((x) => x.cfg);
  }

  function groupModelConfigs(clientModelConfigs, clientModelSorts) {
    const ordered = orderConfigsBySorts(clientModelConfigs, clientModelSorts);
    const byBase = new Map();
    const groups = [];

    ordered.forEach((cfg, idx) => {
      const item = parseModelEntry(cfg, idx);
      if (!item.id) return;
      let grp = byBase.get(item.baseName);
      if (!grp) {
        grp = {
          baseName: item.baseName,
          variants: [],
          isRecommended: false,
          tagTitle: item.tagTitle,
          quota: item.quota,
          resetTime: item.resetTime,
        };
        byBase.set(item.baseName, grp);
        groups.push(grp);
      }
      grp.variants.push(item);
      if (item.isRecommended) grp.isRecommended = true;
      if (!grp.tagTitle && item.tagTitle) grp.tagTitle = item.tagTitle;
      if (grp.quota === null && item.quota !== null) grp.quota = item.quota;
      if (!grp.resetTime && item.resetTime) grp.resetTime = item.resetTime;
    });

    for (const grp of groups) {
      grp.hasVariants = grp.variants.length >= 2;
      if (grp.hasVariants) {
        for (const v of grp.variants) {
          v.variantLabel = v.rawVariant || '标准';
        }
        const allEfforts = grp.variants.every((v) => effortRank(v.variantLabel) !== null);
        if (allEfforts) {
          grp.variants.sort((a, b) => effortRank(a.variantLabel) - effortRank(b.variantLabel) || a.order - b.order);
        }
        const preferred =
          grp.variants.find((v) => v.isRecommended) ||
          grp.variants.find((v) => /^high$/i.test(v.variantLabel)) ||
          grp.variants.find((v) => /^medium$/i.test(v.variantLabel)) ||
          grp.variants[0];
        grp.defaultModelId = preferred.id;
        grp.displayTitle = grp.baseName;
      } else {
        const only = grp.variants[0];
        only.variantLabel = only.rawVariant;
        grp.defaultModelId = only.id;
        grp.displayTitle = only.fullLabel;
      }
    }

    return groups;
  }

  const ORCHESTRATOR_ID_PREFIX = 'orchestrator:';
  const ORCH_DEFAULT_EXECUTOR_EFFORT = 'high';

  function expandOrchestratorEfforts(tree, items, groupedModels) {
    const families = groupedModels && typeof groupedModels === 'object' ? groupedModels : {};
    const enumByModelId = new Map();
    for (const it of items) {
      if (it.modelId && !enumByModelId.has(it.modelId)) enumByModelId.set(it.modelId, it.id);
    }

    const familyForName = (name) => {
      const want = String(name || '').trim().toLowerCase();
      if (!want) return null;
      return (
        Object.entries(families).find(
          ([key, fam]) =>
            key.toLowerCase().endsWith(`-${want}`) || String(fam?.displayName || '').trim().toLowerCase() === want
        ) || null
      );
    };
    const enumFor = (familyKey, suffix) => enumByModelId.get(`${familyKey}-${suffix}`) || '';

    for (const root of tree) {
      if (!/^orchestrator$/i.test(root.key) || !root.isBranch) continue;
      root.children = root.children.map((leaf) => {
        if (leaf.isBranch || effortRank(leaf.key) !== null) return leaf;
        const family = familyForName(leaf.key);
        if (!family) return leaf;
        const [familyKey, def] = family;

        const levels = Array.isArray(def?.supportedThinkingLevels) ? def.supportedThinkingLevels : [];
        const effortLeaves = [];
        for (const lvl of levels) {
          const suffix = String(lvl?.thinkingSuffix || '').trim();
          const planner = enumFor(familyKey, suffix);
          if (!suffix || !planner) continue;
          const title = String(lvl?.thinkingDisplayName || '').trim() || suffix;
          effortLeaves.push({
            key: title,
            path: leaf.path.concat(title),
            displayTitle: title,
            isBranch: false,
            isEffortGroup: false,
            children: [],
            modelId: ORCHESTRATOR_ID_PREFIX + planner,
            item: null,
            isRecommended: suffix.toLowerCase() === ORCH_DEFAULT_EXECUTOR_EFFORT,
            tagTitle: leaf.tagTitle,
            quota: leaf.quota,
            resetTime: leaf.resetTime,
            order: leaf.order,
            orchestrator: { planner },
          });
        }
        if (!effortLeaves.length) return leaf;

        const execMatch = /offload routine steps to\s+([A-Za-z0-9]+)/i.exec(leaf.item?.tagDescription || '');
        const execFamily = execMatch ? familyForName(execMatch[1]) : null;
        const executor = execFamily ? enumFor(execFamily[0], ORCH_DEFAULT_EXECUTOR_EFFORT) : '';
        if (executor) {
          for (const e of effortLeaves) e.orchestrator.executor = executor;
        }

        const preferred =
          effortLeaves.find((e) => e.isRecommended) || effortLeaves.find((e) => effortRank(e.key) !== null) || effortLeaves[0];
        return { ...leaf, isBranch: true, isEffortGroup: true, children: effortLeaves, modelId: preferred.modelId, item: null };
      });
    }
    return tree;
  }

  function buildModelTree(clientModelConfigs, clientModelSorts, groupedModels) {
    const ordered = orderConfigsBySorts(clientModelConfigs, clientModelSorts);
    const items = ordered.map((cfg, idx) => parseModelEntry(cfg, idx)).filter((it) => it.id);

    function makeNode(key, path, order) {
      return {
        key,
        path,
        displayTitle: key,
        children: [],
        childMap: new Map(),
        directItems: [],
        isRecommended: false,
        tagTitle: '',
        quota: null,
        resetTime: '',
        order,
      };
    }

    const root = makeNode('', [], 0);
    for (const item of items) {
      let cur = root;
      for (const seg of item.pathSegments) {
        let child = cur.childMap.get(seg);
        if (!child) {
          child = makeNode(seg, cur.path.concat(seg), item.order);
          cur.childMap.set(seg, child);
          cur.children.push(child);
        }
        if (item.isRecommended) child.isRecommended = true;
        if (!child.tagTitle && item.tagTitle) child.tagTitle = item.tagTitle;
        if (child.quota === null && item.quota !== null) child.quota = item.quota;
        if (!child.resetTime && item.resetTime) child.resetTime = item.resetTime;
        cur = child;
      }
      cur.directItems.push(item);
    }

    function finalize(node, depth) {
      if (node.children.length > 0 && node.directItems.length > 0) {
        for (const it of node.directItems) {
          const stdKey = '标准';
          const stdNode = makeNode(stdKey, node.path.concat(stdKey), it.order);
          stdNode.directItems.push(it);
          stdNode.isRecommended = it.isRecommended;
          stdNode.tagTitle = it.tagTitle;
          stdNode.quota = it.quota;
          stdNode.resetTime = it.resetTime;
          node.children.unshift(stdNode);
        }
        node.directItems = [];
      }

      const finalizedChildren = node.children.map((c) => finalize(c, depth + 1));

      if (depth === 1 && finalizedChildren.length === 1 && !finalizedChildren[0].isBranch) {
        const only = finalizedChildren[0];
        return {
          key: node.key,
          path: node.path,
          displayTitle: only.item?.fullLabel || node.key,
          isBranch: false,
          isEffortGroup: false,
          children: [],
          modelId: only.modelId,
          item: only.item,
          isRecommended: node.isRecommended || only.isRecommended,
          tagTitle: node.tagTitle || only.tagTitle,
          quota: only.quota ?? node.quota,
          resetTime: only.resetTime || node.resetTime,
          order: node.order,
        };
      }

      if (finalizedChildren.length === 0) {
        const leafItem = node.directItems[0] || null;
        return {
          key: node.key,
          path: node.path,
          displayTitle: node.key,
          isBranch: false,
          isEffortGroup: false,
          children: [],
          modelId: leafItem?.id || '',
          item: leafItem,
          isRecommended: node.isRecommended,
          tagTitle: node.tagTitle,
          quota: leafItem?.quota ?? node.quota,
          resetTime: leafItem?.resetTime || node.resetTime,
          order: node.order,
        };
      }

      const allEfforts = finalizedChildren.every((c) => !c.isBranch && effortRank(c.key) !== null);
      if (allEfforts) {
        finalizedChildren.sort((a, b) => effortRank(a.key) - effortRank(b.key) || a.order - b.order);
      }

      const preferred =
        finalizedChildren.find((c) => c.isRecommended) ||
        finalizedChildren.find((c) => /^high$/i.test(c.key)) ||
        finalizedChildren.find((c) => /^medium$/i.test(c.key)) ||
        finalizedChildren[0];

      return {
        key: node.key,
        path: node.path,
        displayTitle: node.key,
        isBranch: true,
        isEffortGroup: allEfforts,
        children: finalizedChildren,
        modelId: preferred?.modelId || '',
        item: null,
        isRecommended: node.isRecommended,
        tagTitle: node.tagTitle,
        quota: node.quota,
        resetTime: node.resetTime,
        order: node.order,
      };
    }

    return expandOrchestratorEfforts(
      root.children.map((c) => finalize(c, 1)),
      items,
      groupedModels
    );
  }

  function findModelTrail(nodes, modelId) {
    if (!modelId) return null;
    for (const node of nodes) {
      if (!node.isBranch && node.modelId === modelId) return [node];
      if (node.isBranch) {
        const sub = findModelTrail(node.children, modelId);
        if (sub) return [node, ...sub];
      }
    }
    return null;
  }

  function resolveTreePath(nodes, path) {
    let list = nodes;
    let parent = null;
    const resolved = [];
    for (const seg of Array.isArray(path) ? path : []) {
      const hit = list.find((n) => n.key === seg && n.isBranch);
      if (!hit) break;
      parent = hit;
      resolved.push(hit.key);
      list = hit.children;
    }
    return { parent, children: list, resolvedPath: resolved };
  }

  const EFFORT_HINT = {
    off: '不启用思考',
    none: '不启用思考',
    standard: '标准模式',
    '标准': '标准模式',
    minimal: '极速轻量',
    low: '更快响应',
    medium: '均衡速度与推理',
    med: '均衡速度与推理',
    high: '深度推理',
    xhigh: '极致思考',
    extra: '极致思考',
    max: '极致思考',
    thinking: '开启深度思考',
  };

  function variantHint(label, parentNode) {
    const eff = EFFORT_HINT[String(label || '').trim().toLowerCase()];
    if (eff) return t(eff);
    if (parentNode && /^orchestrator$/i.test(parentNode.key)) {
      return t('{label} 规划器 · 内置思考强度', { label });
    }
    return '';
  }

  function displayNodeTitle(title) {
    const raw = String(title || '');
    return raw === '标准' ? t('标准') : raw;
  }

  function formatSelectedModelLabel(clientModelConfigs, selectedModelId) {
    if (!selectedModelId) return t('默认模型');
    const hit = (Array.isArray(clientModelConfigs) ? clientModelConfigs : []).find(
      (m) => m?.modelOrAlias?.model === selectedModelId
    );
    if (!hit) return selectedModelId;
    const parsed = parseModelEntry(hit, 0);
    return parsed.rawVariant
      ? `${parsed.baseName} · ${displayNodeTitle(parsed.rawVariant)}`
      : parsed.fullLabel;
  }

  function applyQuotaGroups(pools, groups) {
    for (const group of Array.isArray(groups) ? groups : []) {
      const bucketIds = (Array.isArray(group.buckets) ? group.buckets : [])
        .map((b) => String(b?.bucketId || ''))
        .join(' ');
      const hay = `${group.displayName} ${bucketIds}`.toLowerCase();
      let bucket = null;
      if (/claude|anthropic|gpt|openai/.test(hay)) {
        bucket = pools.claude;
      } else if (/gemini/.test(hay)) {
        bucket = pools.gemini;
      }
      if (!bucket) continue;

      for (const b of Array.isArray(group.buckets) ? group.buckets : []) {
        if (b?.disabled || typeof b.remainingFraction !== 'number') continue;
        if (String(b.window || '').toLowerCase() === 'weekly') {
          bucket.weeklyQuota = b.remainingFraction;
          if (b.resetTime) bucket.weeklyResetTime = b.resetTime;
        } else {
          bucket.quota = b.remainingFraction;
          if (b.resetTime) bucket.resetTime = b.resetTime;
        }
      }
    }
  }

  function extractQuotaPools(clientModelConfigs, quotaGroups = []) {
    const list = Array.isArray(clientModelConfigs) ? clientModelConfigs : [];
    const pools = {
      gemini: { key: 'gemini', label: 'Gemini 额度', quota: null, resetTime: '', weeklyQuota: null, weeklyResetTime: '', models: [] },
      claude: { key: 'claude', label: 'Claude 额度', quota: null, resetTime: '', weeklyQuota: null, weeklyResetTime: '', models: [] },
    };

    for (let i = 0; i < list.length; i++) {
      const item = parseModelEntry(list[i], i);
      const hay = `${item.fullLabel} ${item.id}`.toLowerCase();
      let bucket = null;
      if (/claude|anthropic/.test(hay)) {
        bucket = pools.claude;
      } else if (/gemini|orchestrator/.test(hay)) {
        bucket = pools.gemini;
      }
      if (!bucket) continue;
      if (item.baseName && !bucket.models.includes(item.baseName)) {
        bucket.models.push(item.baseName);
      }
      if (bucket.quota === null && item.quota !== null) bucket.quota = item.quota;
      if (!bucket.resetTime && item.resetTime) bucket.resetTime = item.resetTime;
      if (bucket.weeklyQuota === null && item.weeklyQuota !== null) bucket.weeklyQuota = item.weeklyQuota;
      if (!bucket.weeklyResetTime && item.weeklyResetTime) bucket.weeklyResetTime = item.weeklyResetTime;
    }

    applyQuotaGroups(pools, quotaGroups);
    return [pools.gemini, pools.claude];
  }

  function formatQuotaPercent(quota) {
    if (typeof quota !== 'number' || !Number.isFinite(quota)) return null;
    return Math.max(0, Math.min(100, Math.round(quota * 100)));
  }

  function quotaTone(pct) {
    if (pct === 0) return 'empty';
    if (pct <= 20) return 'low';
    return 'ok';
  }

  function formatQuotaReset(resetTime) {
    if (!resetTime) return '';
    const ts = Date.parse(resetTime);
    if (!Number.isFinite(ts)) return '';
    const diffMin = Math.round((ts - Date.now()) / 60000);
    if (diffMin <= 0) return t('即将重置');
    if (diffMin < 60) return t('{n}分钟后重置', { n: diffMin });
    const hours = Math.floor(diffMin / 60);
    const mins = diffMin % 60;
    if (hours < 24) {
      return mins > 0
        ? t('{h}小时{m}分后重置', { h: hours, m: mins })
        : t('{h}小时后重置', { h: hours });
    }
    const days = Math.floor(hours / 24);
    const remHours = hours % 24;
    return remHours > 0
      ? t('{d}天{h}小时后重置', { d: days, h: remHours })
      : t('{d}天后重置', { d: days });
  }

  function collectBrandText(source, parts) {
    if (!source) return;
    if (typeof source === 'string') {
      parts.push(source);
      return;
    }
    if (Array.isArray(source)) {
      for (const entry of source) collectBrandText(entry, parts);
      return;
    }
    if (typeof source === 'object') {
      if (typeof source.key === 'string') parts.push(source.key);
      if (typeof source.displayTitle === 'string') parts.push(source.displayTitle);
      if (typeof source.label === 'string') parts.push(source.label);
      if (typeof source.fullLabel === 'string') parts.push(source.fullLabel);
      if (typeof source.baseName === 'string') parts.push(source.baseName);
      if (typeof source.modelId === 'string') parts.push(source.modelId);
      if (typeof source.modelOrAlias?.model === 'string') parts.push(source.modelOrAlias.model);
      if (Array.isArray(source.path)) {
        for (const seg of source.path) {
          if (typeof seg === 'string') parts.push(seg);
        }
      }
      if (source.item) collectBrandText(source.item, parts);
    }
  }

  function detectModelBrand(source) {
    const parts = [];
    collectBrandText(source, parts);
    const hay = parts.join(' ').toLowerCase();
    if (!hay) return '';
    if (/(?:^|[^a-z])(?:claude|anthropic|sonnet|opus|haiku)(?:[^a-z]|$)/.test(hay)) return 'claude';
    if (/(?:^|[^a-z])(?:gemini|orchestrator)(?:[^a-z]|$)/.test(hay)) return 'gemini';
    return '';
  }

  function renderBrandIcon(brand, size = 16) {
    if (typeof AGLR.renderModelBrandIcon === 'function') {
      return AGLR.renderModelBrandIcon(brand, size);
    }
    return '';
  }

  function renderBrandSlot(brand, size = 16, keepEmptySlot = false) {
    const svg = renderBrandIcon(brand, size);
    if (svg) {
      return `<span class="model-brand-ic is-${brand}" data-brand="${brand}" aria-hidden="true">${svg}</span>`;
    }
    return keepEmptySlot ? '<span class="model-brand-ic is-empty" aria-hidden="true"></span>' : '';
  }

  function formatQuotaBadge(quota) {
    const pct = formatQuotaPercent(quota);
    if (pct === null) return '';
    const tone = quotaTone(pct);
    return `<span class="model-quota ${tone === 'ok' ? '' : tone}">${pct}%</span>`;
  }

  function createModelController({ state, $, esc, api, modelKey, onSelectModel = null }) {
    function closeModelPopover() {
      state.modelMenuOpen = false;
      state.modelMenuPath = [];
      state.modelMenuView = 'models';
      $('model-popover')?.classList.add('hidden');
      $('btn-model-picker')?.setAttribute('aria-expanded', 'false');
    }

    async function loadQuota() {
      try {
        const res = await api('/api/quota');
        state.quota = Array.isArray(res?.groups) ? res.groups : [];
        state.quotaError = '';
      } catch (err) {
        state.quotaError = err?.message || t('请求 /api/quota 失败');
      }
      if (state.modelMenuOpen && state.modelMenuView === 'usage') renderModelPicker();
    }

    function renderUsageViewHtml() {
      const pools = extractQuotaPools(state.models, state.quota);
      const hasAnyWeekly = pools.some((p) => formatQuotaPercent(p.weeklyQuota) !== null);
      const quotaNote = hasAnyWeekly
        ? ''
        : state.quotaError
          ? `<div class="qp-note">${esc(t('周额度获取失败：{error}', { error: state.quotaError }))}</div>`
          : `<div class="qp-note">${esc(t('未获取到周额度。'))}</div>`;

      const cardsHtml = pools
        .map((p) => {
          const pct = formatQuotaPercent(p.quota);
          const resetText = formatQuotaReset(p.resetTime);
          const wPct = formatQuotaPercent(p.weeklyQuota);
          const wResetText = formatQuotaReset(p.weeklyResetTime);
          const brandSvg = renderBrandIcon(p.key, 15);
          const brandBadge = brandSvg
            ? `<span class="qp-brand-ic is-${esc(p.key)}" data-brand="${esc(p.key)}" aria-hidden="true">${brandSvg}</span>`
            : `<span class="qp-brand-dot ${esc(p.key)}"></span>`;
          if (pct === null && wPct === null) {
            return `
              <div class="qp-card muted">
                <div class="qp-card-top">
                  <span class="qp-card-name">${brandBadge}${esc(t(p.label))}</span>
                  <span class="qp-card-pct muted">--</span>
                </div>
                <div class="qp-card-empty">${esc(t('未获取到该类模型的额度'))}</div>
              </div>`;
          }
          const tone = quotaTone(pct ?? 0);
          const weeklyHtml =
            wPct !== null
              ? `<div class="qp-sub-row">
                   <span class="qp-sub-label">${esc(t('周额度'))}${wResetText ? ` · ${esc(wResetText)}` : ''}</span>
                   <span class="qp-sub-pct ${quotaTone(wPct)}">${wPct}%</span>
                 </div>
                 <div class="qp-bar sm"><span class="qp-bar-fill ${quotaTone(wPct)}" style="width:${wPct}%"></span></div>`
              : '';
          return `
            <div class="qp-card ${tone}">
              <div class="qp-card-top">
                <span class="qp-card-name">${brandBadge}${esc(t(p.label))}</span>
                <span class="qp-card-pct ${esc(p.key)}">${pct ?? '--'}%</span>
              </div>
              <div class="qp-bar"><span class="qp-bar-fill ${esc(p.key)} ${tone}" style="width:${pct ?? 0}%"></span></div>
              <div class="qp-card-meta">
                <span>${esc(t('5小时额度'))}${resetText ? ` · ${esc(resetText)}` : ''}</span>
              </div>
              ${weeklyHtml}
            </div>`;
        })
        .join('');

      return `
        <div class="mp-subhead">
          <button type="button" class="mp-back" data-mp-back="1">${esc(t('‹ 返回'))}</button>
          <span class="mp-subhead-stack">
            <span class="mp-subhead-title">${esc(t('剩余额度'))}</span>
          </span>
          <button type="button" class="mp-back" data-qp-refresh="1">${esc(t('↻ 刷新'))}</button>
        </div>
        <div class="mp-usage-body">
          <div class="qp-cards">${cardsHtml}</div>
          ${quotaNote}
        </div>`;
    }

    function renderUsageEntryHtml() {
      const gaugeSvg = AGLR.SVG_ICONS?.gauge || '';
      return `
        <div class="mp-divider" role="separator"></div>
        <button type="button" class="mp-row mp-usage-row" data-mp-open-usage="1" role="menuitem">
          <span class="mp-row-left">
            <span class="mp-usage-ic" aria-hidden="true">${gaugeSvg}</span>
            <span class="mp-row-title">${esc(t('查看额度'))}</span>
          </span>
          <span class="mp-row-right">
            <span class="mp-chevron" aria-hidden="true">›</span>
          </span>
        </button>`;
    }

    function renderModelTrigger() {
      const iconEl = $('model-trigger-icon');
      const labelEl = $('model-trigger-label');
      const tree = buildModelTree(state.models, state.modelSorts, state.groupedModels);
      const trail = findModelTrail(tree, state.selectedModel);

      if (iconEl) {
        const selectedCfg = (Array.isArray(state.models) ? state.models : []).find(
          (m) => m?.modelOrAlias?.model === state.selectedModel
        );
        const brand = detectModelBrand(trail || selectedCfg || state.selectedModel);
        const brandSvg = renderBrandIcon(brand, 15);
        if (brandSvg) {
          iconEl.innerHTML = brandSvg;
          iconEl.dataset.brand = brand;
          iconEl.classList.remove('is-neutral');
        } else if (!state.selectedModel) {
          iconEl.innerHTML = renderBrandIcon('gemini', 15);
          iconEl.dataset.brand = 'gemini';
          iconEl.classList.remove('is-neutral');
        } else {
          iconEl.innerHTML = AGLR.SVG_ICONS?.spark || '';
          iconEl.dataset.brand = '';
          iconEl.classList.add('is-neutral');
        }
      }

      if (labelEl) {
        if (trail && trail.length >= 2) {
          const base = trail
            .slice(0, -1)
            .map((n) => displayNodeTitle(n.displayTitle))
            .join(' · ');
          const leaf = displayNodeTitle(trail[trail.length - 1].displayTitle);
          labelEl.textContent = `${base} (${leaf})`;
        } else if (trail && trail.length === 1) {
          labelEl.textContent = displayNodeTitle(trail[0].displayTitle);
        } else {
          labelEl.textContent = state.selectedModel
            ? formatSelectedModelLabel(state.models, state.selectedModel)
            : t('默认模型');
        }
      }
    }

    function renderModelPicker() {
      const popoverEl = $('model-popover');
      const bodyEl = $('model-popover-body');
      if (!bodyEl) return;

      if (state.modelMenuView === 'usage') {
        popoverEl?.setAttribute('role', 'dialog');
        popoverEl?.setAttribute('aria-label', t('剩余额度详情'));
        bodyEl.innerHTML = renderUsageViewHtml();
        return;
      }

      popoverEl?.setAttribute('role', 'menu');
      popoverEl?.setAttribute('aria-label', t('模型选择器'));

      const tree = buildModelTree(state.models, state.modelSorts, state.groupedModels);
      if (!tree.length) {
        bodyEl.innerHTML = `<div class="list-empty" style="padding:18px 10px">${esc(t('暂未获取到模型列表'))}</div>${renderUsageEntryHtml()}`;
        return;
      }

      const { parent, children, resolvedPath } = resolveTreePath(tree, state.modelMenuPath);
      state.modelMenuPath = resolvedPath;

      const activeTrail = findModelTrail(tree, state.selectedModel) || [];
      const activeLeaf = activeTrail.length ? activeTrail[activeTrail.length - 1] : null;
      const isSubmenu = Boolean(parent);

      let headHtml = '';
      if (isSubmenu) {
        const inThisBranch = activeTrail.some((n) => n === parent);
        const quota = (inThisBranch ? activeLeaf?.quota : null) ?? parent.quota;
        const resetText = formatQuotaReset((inThisBranch ? activeLeaf?.resetTime : '') || parent.resetTime);
        const crumbTitle = resolvedPath.map(displayNodeTitle).join(' · ');
        const subBrand = detectModelBrand(parent);
        const subBrandHtml = subBrand ? renderBrandSlot(subBrand, 15) : '';
        headHtml = `
          <div class="mp-subhead">
            <button type="button" class="mp-back" data-mp-back="1">${esc(t('‹ 返回'))}</button>
            ${subBrandHtml}
            <span class="mp-subhead-stack">
              <span class="mp-subhead-title">${esc(crumbTitle)}</span>
              ${resetText ? `<span class="mp-subhead-meta">${esc(resetText)}</span>` : ''}
            </span>
            ${formatQuotaBadge(quota)}
          </div>`;
      }

      const showBrandSlot = !isSubmenu && children.some((node) => Boolean(detectModelBrand(node)));

      const rowsHtml = children
        .map((node) => {
          const isActive = activeTrail.some((n) => n === node);
          const quota = (isActive ? activeLeaf?.quota : null) ?? node.quota;
          const brandHtml = showBrandSlot ? renderBrandSlot(detectModelBrand(node), 16, true) : '';

          if (node.isBranch) {
            const activeSuffix = isActive
              ? activeTrail
                  .slice(node.path.length)
                  .map((n) => displayNodeTitle(n.displayTitle))
                  .join(' · ')
              : '';
            return `
              <button type="button" class="mp-row ${isActive ? 'active' : ''}" data-open-segment="${esc(node.key)}" role="menuitem">
                <span class="mp-row-left">
                  ${brandHtml}
                  <span class="mp-row-title">${esc(displayNodeTitle(node.displayTitle))}</span>
                  ${node.tagTitle ? `<span class="model-rec-badge">${esc(node.tagTitle)}</span>` : node.isRecommended ? `<span class="model-rec-badge">${esc(t('推荐'))}</span>` : ''}
                </span>
                <span class="mp-row-right">
                  ${activeSuffix ? `<span class="mp-cur-var">${esc(activeSuffix)}</span>` : ''}
                  ${!isSubmenu ? formatQuotaBadge(quota) : ''}
                  <span class="mp-chevron" aria-hidden="true">›</span>
                </span>
              </button>`;
          }

          const isSel = node.modelId === state.selectedModel;
          const hint = isSubmenu ? variantHint(node.displayTitle, parent) : '';
          const showLeafQuota = !isSubmenu || (typeof node.quota === 'number' && node.quota !== parent?.quota);
          return `
            <button type="button" class="mp-row ${isSel ? 'active' : ''}" data-pick-model="${esc(node.modelId)}" role="${isSubmenu ? 'menuitemradio' : 'menuitem'}" aria-checked="${isSel}">
              <span class="${hint ? 'mp-row-stack' : 'mp-row-left'}">
                ${!hint ? brandHtml : ''}
                <span class="mp-row-title">${esc(displayNodeTitle(node.displayTitle))}</span>
                ${hint ? `<span class="mp-row-hint">${esc(hint)}</span>` : ''}
                ${!hint && node.tagTitle ? `<span class="model-rec-badge">${esc(node.tagTitle)}</span>` : ''}
              </span>
              <span class="mp-row-right">
                ${showLeafQuota ? formatQuotaBadge(node.quota) : ''}
                ${node.isRecommended ? `<span class="model-rec-badge">${esc(t('推荐'))}</span>` : ''}
                ${isSel ? '<span class="model-check">✓</span>' : ''}
              </span>
            </button>`;
        })
        .join('');

      const isOrchPresetOnly =
        isSubmenu &&
        /^orchestrator$/i.test(parent.key) &&
        !parent.isEffortGroup &&
        children.every((c) => !c.isBranch);
      const footNote = isOrchPresetOnly
        ? `<div class="mp-foot-note">${esc(t('该 Orchestrator 预设未提供可选思考强度，强度由服务端内置。'))}</div>`
        : '';

      const usageEntryHtml = isSubmenu ? '' : renderUsageEntryHtml();
      bodyEl.innerHTML = `${headHtml}${rowsHtml}${footNote}${usageEntryHtml}`;
    }

    function openModelPopover(path = []) {
      state.modelMenuOpen = true;
      state.modelMenuView = 'models';
      state.modelMenuPath = Array.isArray(path) ? path.slice() : path ? [path] : [];
      renderModelPicker();
      $('model-popover')?.classList.remove('hidden');
      $('btn-model-picker')?.setAttribute('aria-expanded', 'true');
      if (!state.models.length) loadModels();
    }

    function openUsageView() {
      state.modelMenuOpen = true;
      state.modelMenuView = 'usage';
      state.modelMenuPath = [];
      renderModelPicker();
      $('model-popover')?.classList.remove('hidden');
      $('btn-model-picker')?.setAttribute('aria-expanded', 'true');
      loadModels();
      loadQuota();
    }

    function modelPayload() {
      const selected = state.selectedModel || '';
      if (!selected.startsWith(ORCHESTRATOR_ID_PREFIX)) {
        return { model: selected || undefined };
      }
      const planner = selected.slice(ORCHESTRATOR_ID_PREFIX.length);
      const trail = findModelTrail(buildModelTree(state.models, state.modelSorts, state.groupedModels), selected);
      const executor = trail?.[trail.length - 1]?.orchestrator?.executor;
      return { model: planner, ...(executor ? { executionModel: executor } : {}) };
    }

    function resolveKnownModelId(rawId) {
      const id = typeof rawId === 'string' ? rawId.trim() : '';
      if (!id) return '';
      const cfgs = Array.isArray(state.models) ? state.models : [];
      if (!cfgs.length) return id;
      if (id.startsWith(ORCHESTRATOR_ID_PREFIX)) {
        const inner = id.slice(ORCHESTRATOR_ID_PREFIX.length);
        const byEnum = cfgs.find((m) => m.modelOrAlias?.model === inner);
        if (byEnum) return id;
        const byModelId = cfgs.find((m) => m.modelId === inner && m.modelOrAlias?.model);
        if (byModelId) return ORCHESTRATOR_ID_PREFIX + byModelId.modelOrAlias.model;
        return id;
      }
      const exact = cfgs.find((m) => m.modelOrAlias?.model === id);
      if (exact) return id;
      const byModelId = cfgs.find((m) => m.modelId === id && m.modelOrAlias?.model);
      if (byModelId) return byModelId.modelOrAlias.model;
      return '';
    }

    function selectModel(modelId) {
      state.selectedModel = modelId;
      if (typeof onSelectModel === 'function') {
        onSelectModel(modelId);
      } else {
        localStorage.setItem(modelKey, modelId);
      }
      renderModelTrigger();
      closeModelPopover();
    }

    async function loadModels() {
      try {
        const res = await api('/api/models');
        const cfgs = Array.isArray(res.clientModelConfigs) ? res.clientModelConfigs : [];
        state.models = cfgs;
        state.modelSorts = Array.isArray(res.clientModelSorts) ? res.clientModelSorts : [];
        state.groupedModels = res.groupedModels && typeof res.groupedModels === 'object' ? res.groupedModels : {};
        const defaultModel = res.defaultOverrideModelConfig?.modelOrAlias?.model || '';
        const fallbackModel = defaultModel || cfgs[0]?.modelOrAlias?.model || '';
        state.serverDefaultModel = fallbackModel;
        if (!state.defaultSelectedModel && fallbackModel) {
          state.defaultSelectedModel = fallbackModel;
        }
        if (!state.selectedModel && fallbackModel) {
          state.selectedModel = fallbackModel;
        } else if (state.selectedModel && cfgs.length) {
          const resolved = resolveKnownModelId(state.selectedModel);
          state.selectedModel = resolved || fallbackModel;
        }
        renderModelTrigger();
        renderModelPicker();
      } catch {
        renderModelTrigger();
      }
    }

    return {
      loadModels,
      loadQuota,
      selectModel,
      resolveKnownModelId,
      modelPayload,
      renderModelTrigger,
      renderModelPicker,
      openModelPopover,
      closeModelPopover,
      openUsageView,
    };
  }

  window.__AGLR_MODEL_UTILS = {
    groupModelConfigs,
    buildModelTree,
    findModelTrail,
    formatSelectedModelLabel,
    extractQuotaPools,
    detectModelBrand,
  };

  AGLR.models = {
    ORCHESTRATOR_ID_PREFIX,
    groupModelConfigs,
    buildModelTree,
    findModelTrail,
    resolveTreePath,
    formatSelectedModelLabel,
    extractQuotaPools,
    detectModelBrand,
    createModelController,
  };
})();
