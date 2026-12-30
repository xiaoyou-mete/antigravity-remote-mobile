/**
 * Frontend unit tests for multi-level model grouping, 3-level Orchestrator
 * planner + thinking effort + executor expansion, and dual-pool (Gemini/Claude,
 * 5h + weekly) quota bucket resolution.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { loadFrontendInVm, test } from './helpers.mjs';

export async function runUiModelsTests() {
  await test('Model grouping helper groups thinking/effort levels into desktop-style families', () => {
    const sandbox = loadFrontendInVm();
    const {
      groupModelConfigs,
      buildModelTree,
      findModelTrail,
      formatSelectedModelLabel,
      extractQuotaPools,
    } = sandbox.window.__AGLR_MODEL_UTILS;

    const sampleModels = [
      { label: 'Gemini Neon (High)', modelOrAlias: { model: 'neon-high' }, isRecommended: true, quotaInfo: { remainingFraction: 0.9, resetTime: '2099-01-01T00:00:00Z' } },
      { label: 'Gemini Neon (Low)', modelOrAlias: { model: 'neon-low' }, quotaInfo: { remainingFraction: 0.9 } },
      { label: 'Gemini Neon (XHigh)', modelOrAlias: { model: 'neon-xhigh' }, quotaInfo: { remainingFraction: 0.9 } },
      { label: 'Gemini Neon (Medium)', modelOrAlias: { model: 'neon-med' }, quotaInfo: { remainingFraction: 0.9 } },
      { label: 'Gemini Carbon High', modelOrAlias: { model: 'carbon-high' }, tagTitle: 'New' },
      { label: 'Gemini Carbon Low', modelOrAlias: { model: 'carbon-low' } },
      { label: 'Orchestrator (Neon)', modelOrAlias: { model: 'orch-neon' } },
      { label: 'Orchestrator (Carbon)', modelOrAlias: { model: 'orch-carbon' } },
      { label: 'Claude Sonnet 4.5', modelOrAlias: { model: 'claude-std' }, quotaInfo: { remainingFraction: 0.64, resetTime: '2099-01-02T00:00:00Z' } },
      { label: 'Claude Sonnet 4.5 (Thinking)', modelOrAlias: { model: 'claude-think' } },
      { label: 'GPT-OSS 120B (Medium)', modelOrAlias: { model: 'gpt-oss' } },
    ];

    const groups = groupModelConfigs(sampleModels);
    assert.equal(groups.length, 5);

    assert.equal(groups[0].baseName, 'Gemini Neon');
    assert.equal(groups[0].hasVariants, true);
    assert.deepEqual(
      Array.from(groups[0].variants, (v) => v.variantLabel),
      ['Low', 'Medium', 'High', 'XHigh']
    );
    assert.equal(groups[0].defaultModelId, 'neon-high');
    assert.equal(groups[0].quota, 0.9);
    assert.equal(groups[0].resetTime, '2099-01-01T00:00:00Z');

    assert.equal(groups[1].baseName, 'Gemini Carbon');
    assert.equal(groups[1].tagTitle, 'New');
    assert.deepEqual(
      Array.from(groups[1].variants, (v) => v.variantLabel),
      ['Low', 'High']
    );

    assert.equal(groups[2].baseName, 'Orchestrator');
    assert.deepEqual(
      Array.from(groups[2].variants, (v) => v.variantLabel),
      ['Neon', 'Carbon']
    );

    assert.equal(groups[3].baseName, 'Claude Sonnet 4.5');
    assert.deepEqual(
      Array.from(groups[3].variants, (v) => v.variantLabel),
      ['标准', 'Thinking']
    );

    assert.equal(groups[4].hasVariants, false);
    assert.equal(groups[4].displayTitle, 'GPT-OSS 120B (Medium)');

    assert.equal(formatSelectedModelLabel(sampleModels, 'neon-xhigh'), 'Gemini Neon · XHigh');
    assert.equal(formatSelectedModelLabel(sampleModels, 'claude-std'), 'Claude Sonnet 4.5');

    const pools = extractQuotaPools(sampleModels);
    assert.equal(pools.length, 2);
    assert.equal(pools[0].key, 'gemini');
    assert.equal(pools[0].quota, 0.9);
    assert.equal(pools[0].resetTime, '2099-01-01T00:00:00Z');
    assert.equal(pools[1].key, 'claude');
    assert.equal(pools[1].quota, 0.64);
    assert.equal(pools[1].resetTime, '2099-01-02T00:00:00Z');

    const zeroPools = extractQuotaPools([
      { label: 'Claude Opus', modelOrAlias: { model: 'claude-opus' }, quotaInfo: { resetTime: '2099-01-03T00:00:00Z' } },
    ]);
    assert.equal(zeroPools[0].quota, null);
    assert.equal(zeroPools[1].quota, 0);

    const quotaPools = extractQuotaPools(sampleModels, [
      {
        displayName: 'Gemini Models',
        buckets: [
          { bucketId: 'gemini-weekly', window: 'weekly', remainingFraction: 0.39, resetTime: '2099-01-06T09:00:00Z' },
          { bucketId: 'gemini-5h', window: '5h', remainingFraction: 0.77, resetTime: '2099-01-01T10:00:00Z' },
        ],
      },
      {
        displayName: 'Claude and GPT models',
        buckets: [
          { bucketId: 'claude-weekly', window: 'weekly', remainingFraction: 0, resetTime: '2099-01-06T09:00:00Z' },
          { bucketId: 'claude-5h', window: '5h', remainingFraction: 0, disabled: true, resetTime: '' },
        ],
      },
    ]);
    assert.equal(quotaPools[0].weeklyQuota, 0.39);
    assert.equal(quotaPools[0].weeklyResetTime, '2099-01-06T09:00:00Z');
    assert.equal(quotaPools[0].quota, 0.77);
    assert.equal(quotaPools[0].resetTime, '2099-01-01T10:00:00Z');
    assert.equal(quotaPools[1].weeklyQuota, 0);
    assert.equal(quotaPools[1].quota, 0.64);

    const threeLevelTree = buildModelTree([
      { label: 'Orchestrator (Neon) (High)', modelOrAlias: { model: 'orch-neon-high' } },
      { label: 'Orchestrator (Neon) (Low)', modelOrAlias: { model: 'orch-neon-low' } },
      { label: 'Orchestrator (Carbon, High)', modelOrAlias: { model: 'orch-carbon-high' } },
      { label: 'Orchestrator (Carbon, Medium)', modelOrAlias: { model: 'orch-carbon-med' } },
      { label: 'Orchestrator (Neon)', modelOrAlias: { model: 'orch-neon-preset' } },
    ]);
    assert.equal(threeLevelTree.length, 1);
    assert.equal(threeLevelTree[0].key, 'Orchestrator');
    assert.equal(threeLevelTree[0].isBranch, true);
    assert.deepEqual(
      Array.from(threeLevelTree[0].children, (c) => c.key),
      ['Neon', 'Carbon']
    );
    assert.equal(threeLevelTree[0].children[0].isEffortGroup, true);
    assert.deepEqual(
      Array.from(threeLevelTree[0].children[0].children, (c) => c.key),
      ['标准', 'Low', 'High']
    );
    assert.deepEqual(
      Array.from(threeLevelTree[0].children[1].children, (c) => c.key),
      ['Medium', 'High']
    );

    const enumOf = (n) => `MODEL_PLACEHOLDER_M${n}`;
    const cfg = (label, modelId, n, extra = {}) => ({ label, modelId, modelOrAlias: { model: enumOf(n) }, ...extra });
    const presetConfigs = [
      cfg('Orchestrator (Neon)', 'gemini-pro-orchestrator-neon', 537, {
        tagTitle: 'New',
        tagDescription: 'Neon that may offload routine steps to Helium. Same Neon-level quality, fewer tokens used.',
      }),
      cfg('Orchestrator (Carbon)', 'gemini-pro-orchestrator', 667, {
        tagDescription: 'Carbon that may offload routine steps to Helium.',
      }),
      cfg('Gemini Neon (Low)', 'gemini-4-neon-low', 534),
      cfg('Gemini Neon (High)', 'gemini-4-neon-high', 532),
      cfg('Gemini Carbon (High)', 'gemini-4-carbon-high', 540),
      cfg('Gemini Helium (High)', 'gemini-helium-high', 556),
      cfg('GPT-OSS 120B (Medium)', 'gpt-oss-120b', 600),
    ];
    const groupedModels = {
      'gemini-4-neon': {
        displayName: 'Gemini Neon',
        supportedThinkingLevels: [
          { thinkingSuffix: 'low', thinkingDisplayName: 'Low' },
          { thinkingSuffix: 'high', thinkingDisplayName: 'High' },
          { thinkingSuffix: 'xhigh', thinkingDisplayName: 'Extra High' },
        ],
      },
      'gemini-4-carbon': {
        displayName: 'Gemini Carbon',
        supportedThinkingLevels: [{ thinkingSuffix: 'high', thinkingDisplayName: 'High' }],
      },
      'gemini-helium': {
        displayName: 'Gemini Helium',
        supportedThinkingLevels: [{ thinkingSuffix: 'high', thinkingDisplayName: 'High' }],
      },
    };

    const presetTree = buildModelTree(presetConfigs, [], groupedModels);
    const orchRoot = presetTree.find((n) => n.key === 'Orchestrator');
    const neonBranch = orchRoot.children.find((n) => n.key === 'Neon');
    assert.equal(neonBranch.isBranch, true);
    assert.deepEqual(
      Array.from(neonBranch.children, (c) => c.displayTitle),
      ['Low', 'High']
    );
    assert.deepEqual(
      Array.from(neonBranch.children, (c) => c.modelId),
      ['orchestrator:MODEL_PLACEHOLDER_M534', 'orchestrator:MODEL_PLACEHOLDER_M532']
    );
    assert.equal(neonBranch.children[1].orchestrator.executor, 'MODEL_PLACEHOLDER_M556');
    assert.equal(neonBranch.modelId, 'orchestrator:MODEL_PLACEHOLDER_M532');
    assert.deepEqual(
      Array.from(
        orchRoot.children.find((n) => n.key === 'Carbon').children,
        (c) => c.modelId
      ),
      ['orchestrator:MODEL_PLACEHOLDER_M540']
    );
    assert.equal(presetTree.find((n) => n.key === 'GPT-OSS 120B')?.isBranch, false);

    const plainTree = buildModelTree(presetConfigs, [], {});
    const plainNeon = plainTree.find((n) => n.key === 'Orchestrator').children.find((n) => n.key === 'Neon');
    assert.equal(plainNeon.isBranch, false);
    assert.equal(plainNeon.modelId, 'MODEL_PLACEHOLDER_M537');

    const trail = findModelTrail(presetTree, 'orchestrator:MODEL_PLACEHOLDER_M532');
    assert.deepEqual(
      Array.from(trail, (n) => n.key),
      ['Orchestrator', 'Neon', 'High']
    );
  });

  await test('Model brand logos render for Gemini & Claude across picker, trigger, submenu, and quota', () => {
    const sandbox = loadFrontendInVm();
    const { detectModelBrand, createModelController } = sandbox.window.AGLR.models;

    assert.equal(detectModelBrand('Gemini Neon (High)'), 'gemini');
    assert.equal(detectModelBrand('Orchestrator (Neon)'), 'gemini');
    assert.equal(detectModelBrand('MODEL_GEMINI_3_PRO'), 'gemini');
    assert.equal(detectModelBrand('Claude Sonnet 4.5 (Thinking)'), 'claude');
    assert.equal(detectModelBrand('MODEL_CLAUDE_4_5_SONNET'), 'claude');
    assert.equal(detectModelBrand({ label: 'Claude Opus 4.6', modelOrAlias: { model: 'c-opus' } }), 'claude');
    assert.equal(detectModelBrand('GPT-OSS 120B (Medium)'), '');

    const makeEl = () => ({
      innerHTML: '',
      textContent: '',
      dataset: {},
      attrs: {},
      classes: new Set(),
      classList: {
        add(...c) {
          c.forEach((x) => this._owner.classes.add(x));
        },
        remove(...c) {
          c.forEach((x) => this._owner.classes.delete(x));
        },
        toggle(c, force) {
          if (force === undefined) {
            if (this._owner.classes.has(c)) this._owner.classes.delete(c);
            else this._owner.classes.add(c);
          } else if (force) {
            this._owner.classes.add(c);
          } else {
            this._owner.classes.delete(c);
          }
        },
      },
      setAttribute(k, v) {
        this.attrs[k] = v;
      },
    });
    const elems = {};
    for (const id of [
      'model-trigger-icon',
      'model-trigger-label',
      'btn-model-picker',
      'model-popover',
      'model-popover-body',
    ]) {
      const el = makeEl();
      el.classList._owner = el;
      elems[id] = el;
    }

    const state = {
      models: [
        { label: 'Gemini Neon (High)', modelOrAlias: { model: 'neon-high' }, quotaInfo: { remainingFraction: 0.9 } },
        { label: 'Gemini Neon (Low)', modelOrAlias: { model: 'neon-low' }, quotaInfo: { remainingFraction: 0.9 } },
        { label: 'Orchestrator (Neon)', modelOrAlias: { model: 'orch-neon' }, quotaInfo: { remainingFraction: 0.9 } },
        { label: 'Claude Sonnet 4.5', modelOrAlias: { model: 'claude-std' }, quotaInfo: { remainingFraction: 0.64 } },
        { label: 'Claude Sonnet 4.5 (Thinking)', modelOrAlias: { model: 'claude-think' }, quotaInfo: { remainingFraction: 0.64 } },
        { label: 'GPT-OSS 120B (Medium)', modelOrAlias: { model: 'gpt-oss' } },
      ],
      modelSorts: [],
      groupedModels: {},
      quota: [],
      quotaError: '',
      selectedModel: 'claude-think',
      modelMenuOpen: true,
      modelMenuPath: [],
      modelMenuView: 'models',
    };

    const ctrl = createModelController({
      state,
      $: (id) => elems[id] || null,
      esc: sandbox.window.escHtml,
      api: async () => ({}),
      modelKey: 'test_model',
    });

    // Trigger shows Claude logo and unified model+effort label when Claude model is selected
    ctrl.renderModelTrigger();
    assert.equal(elems['model-trigger-icon'].dataset.brand, 'claude');
    assert.ok(elems['model-trigger-icon'].innerHTML.includes('#D97757'));
    assert.equal(elems['model-trigger-label'].textContent, 'Claude Sonnet 4.5 (Thinking)');

    // Trigger switches to Gemini logo and unified label for Gemini / Orchestrator models
    state.selectedModel = 'neon-high';
    ctrl.renderModelTrigger();
    assert.equal(elems['model-trigger-icon'].dataset.brand, 'gemini');
    assert.ok(elems['model-trigger-icon'].innerHTML.includes('linearGradient'));
    assert.equal(elems['model-trigger-label'].textContent, 'Gemini Neon (High)');

    // Trigger falls back to neutral icon for non-Gemini/Claude models
    state.selectedModel = 'gpt-oss';
    ctrl.renderModelTrigger();
    assert.equal(elems['model-trigger-icon'].dataset.brand, '');
    assert.ok(elems['model-trigger-icon'].classes.has('is-neutral'));
    assert.equal(elems['model-trigger-label'].textContent, 'GPT-OSS 120B (Medium)');

    // Root model picker shows Gemini & Claude logos, unique gradient IDs, aligned spacer for GPT, and View Usage entry
    ctrl.renderModelPicker();
    const rootHtml = elems['model-popover-body'].innerHTML;
    assert.ok(rootHtml.includes('data-brand="gemini"'));
    assert.ok(rootHtml.includes('data-brand="claude"'));
    assert.ok(rootHtml.includes('#D97757'));
    assert.ok(rootHtml.includes('model-brand-ic is-empty'));
    assert.ok(rootHtml.includes('data-mp-open-usage="1"'));
    assert.ok(rootHtml.includes('查看额度'));
    assert.ok(rootHtml.includes('mp-divider'));
    assert.ok(rootHtml.includes('mp-usage-ic'));
    const gradIds = [...rootHtml.matchAll(/id="(aglr-gm-\d+)"/g)].map((m) => m[1]);
    assert.ok(gradIds.length >= 2);
    assert.equal(new Set(gradIds).size, gradIds.length, 'Gemini gradient IDs must be unique');

    // Submenu header shows parent brand logo without repeating it on effort rows or appending View Usage entry
    state.modelMenuPath = ['Claude Sonnet 4.5'];
    ctrl.renderModelPicker();
    const subHtml = elems['model-popover-body'].innerHTML;
    assert.equal((subHtml.match(/data-brand="claude"/g) || []).length, 1);
    assert.ok(!subHtml.includes('data-mp-open-usage="1"'));

    // Opening usage view inside model popover renders back button, refresh button, and both Gemini & Claude logos
    ctrl.openUsageView();
    assert.equal(state.modelMenuView, 'usage');
    assert.equal(elems['model-popover'].attrs.role, 'dialog');
    const usageHtml = elems['model-popover-body'].innerHTML;
    assert.ok(usageHtml.includes('data-mp-back="1"'));
    assert.ok(usageHtml.includes('data-qp-refresh="1"'));
    assert.ok(usageHtml.includes('qp-brand-ic is-gemini'));
    assert.ok(usageHtml.includes('qp-brand-ic is-claude'));

    // Returning to models view restores model list and menu role
    state.modelMenuView = 'models';
    ctrl.renderModelPicker();
    assert.equal(elems['model-popover'].attrs.role, 'menu');
    assert.ok(elems['model-popover-body'].innerHTML.includes('data-mp-open-usage="1"'));
  });

  await test('i18n supports zh-CN & English with interpolation, switching, and HTML wiring', () => {
    const sandbox = loadFrontendInVm();
    const { i18n } = sandbox.window.AGLR;
    assert.ok(i18n);

    // Default fallback without navigator is Chinese source copy
    assert.equal(i18n.lang, 'zh-CN');
    assert.equal(i18n.t('删除会话'), '删除会话');
    assert.equal(
      i18n.t('确定删除会话「{title}」吗？删除后无法恢复。', { title: 'Demo' }),
      '确定删除会话「Demo」吗？删除后无法恢复。'
    );

    // Switch to English
    assert.equal(i18n.setLang('en'), 'en');
    assert.equal(i18n.lang, 'en');
    assert.equal(i18n.t('删除会话'), 'Delete chat');
    assert.equal(
      i18n.t('确定删除会话「{title}」吗？删除后无法恢复。', { title: 'Demo' }),
      'Delete chat "Demo"? This cannot be undone.'
    );
    assert.equal(i18n.t('已连接 {count} 个 Language Server', { count: 2 }), 'Connected to 2 Language Server(s)');
    assert.equal(i18n.t('思考了 {duration}', { duration: '1.2s' }), 'Thought for 1.2s');
    assert.equal(i18n.t('未知 key'), '未知 key');

    // Toggle back to Chinese
    assert.equal(i18n.toggleLang(), 'zh-CN');
    assert.equal(i18n.t('查看额度'), '查看额度');

    // Language normalization & detection
    assert.equal(i18n.translate('en', '复制命令'), 'Copy command');
    assert.equal(i18n.translate('zh-CN', '复制命令'), '复制命令');

    const appHtml = readFileSync(new URL('../plugin/sidecars/remote_hub/mobile/app.html', import.meta.url), 'utf-8');
    assert.ok(appHtml.includes('/js/i18n.js'));
    assert.equal((appHtml.match(/data-lang-toggle="1"/g) || []).length, 1);
    assert.ok(appHtml.includes('id="btn-theme"'));
    assert.ok(!appHtml.includes('id="btn-chat-theme"'));
    assert.ok(appHtml.includes('data-i18n="新建会话"'));
    assert.ok(appHtml.includes('data-i18n-placeholder="搜索会话或项目…"'));
  });

  await test('mobile i18n defaults to injected desktop hostLocale on load and honors manual override', () => {
    // 1. Desktop is English while phone browser is Chinese (with legacy unpinned aglr_lang=zh-CN) -> follows desktop en
    const sbEn = loadFrontendInVm({
      hostLocale: 'en',
      navigatorLanguage: 'zh-CN',
      initialStorage: { aglr_lang: 'zh-CN' },
    });
    assert.equal(sbEn.window.AGLR.i18n.lang, 'en');
    assert.equal(sbEn.window.AGLR.i18n.hostLocale, 'en');
    assert.equal(sbEn.window.AGLR.i18n.isManual, false);
    assert.equal(sbEn.document.documentElement.lang, 'en');

    // Manual toggle pins to zh-CN
    assert.equal(sbEn.window.AGLR.i18n.toggleLang(), 'zh-CN');
    assert.equal(sbEn.window.AGLR.i18n.isManual, true);
    assert.equal(sbEn.localStorage.getItem('aglr_lang_manual'), '1');
    assert.equal(sbEn.localStorage.getItem('aglr_lang'), 'zh-CN');

    // Toggling back to match desktop hostLocale (en) unpins so next page load follows desktop again
    assert.equal(sbEn.window.AGLR.i18n.toggleLang(), 'en');
    assert.equal(sbEn.window.AGLR.i18n.isManual, false);
    assert.equal(sbEn.localStorage.getItem('aglr_lang_manual'), '');

    // 2. Manual pin persists across page reload even when desktop hostLocale differs
    const sbPinned = loadFrontendInVm({
      hostLocale: 'en',
      navigatorLanguage: 'en-US',
      initialStorage: { aglr_lang: 'zh-CN', aglr_lang_manual: '1' },
    });
    assert.equal(sbPinned.window.AGLR.i18n.lang, 'zh-CN');
    assert.equal(sbPinned.window.AGLR.i18n.isManual, true);

    // 3. When hostLocale is unset, falls back to navigator.language
    const sbFallback = loadFrontendInVm({
      hostLocale: '',
      navigatorLanguage: 'en-US',
    });
    assert.equal(sbFallback.window.AGLR.i18n.lang, 'en');
    assert.equal(sbFallback.window.AGLR.i18n.isManual, false);
  });
}
