/**
 * Shared test runner harness and browser VM loader for modular mobile frontend scripts.
 */
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

let passed = 0;

export async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`✓ ${name}`);
  } catch (err) {
    console.error(`✗ ${name}`);
    console.error(err);
    process.exitCode = 1;
  }
}

export function getPassedCount() {
  return passed;
}

const FRONTEND_SCRIPTS = [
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

export function loadFrontendInVm() {
  const noopEl = () => ({
    classList: { add() {}, remove() {}, toggle() {} },
    addEventListener() {},
    querySelector: () => null,
    setAttribute() {},
    dataset: {},
    style: {},
    value: '',
  });
  const sandbox = {
    window: {
      matchMedia: () => ({ matches: false }),
      addEventListener() {},
    },
    document: {
      documentElement: { dataset: {} },
      visibilityState: 'hidden',
      getElementById: () => noopEl(),
      querySelector: () => noopEl(),
      querySelectorAll: () => [],
      addEventListener() {},
    },
    localStorage: { getItem: () => '', setItem() {} },
    fetch: () => Promise.resolve({ ok: false, status: 500, text: () => Promise.resolve('') }),
    setInterval: () => 0,
    clearInterval() {},
    setTimeout: () => 0,
    clearTimeout() {},
    location: { protocol: 'http:', host: '127.0.0.1:8787', replace() {} },
  };

  for (const rel of FRONTEND_SCRIPTS) {
    const src = readFileSync(new URL(rel, import.meta.url), 'utf-8');
    vm.runInNewContext(src, sandbox, { filename: rel });
  }
  return sandbox;
}
