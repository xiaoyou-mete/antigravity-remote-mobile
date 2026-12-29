/**
 * Main automated test runner for Antigravity LAN Remote.
 */
import { runCoreTests } from './core.test.mjs';
import { getPassedCount } from './helpers.mjs';
import { runLsDirectTests } from './ls_direct.test.mjs';
import { runUiModelsTests } from './ui_models.test.mjs';
import { runUiStreamTests } from './ui_stream.test.mjs';

await runCoreTests();
await runLsDirectTests();
await runUiModelsTests();
await runUiStreamTests();

console.log(`\nAll ${getPassedCount()} test suites completed.`);
