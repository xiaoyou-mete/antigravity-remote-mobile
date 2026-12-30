/**
 * Main automated test runner for Antigravity LAN Remote.
 */
import { runCoreTests } from './core.test.mjs';
import { getPassedCount } from './helpers.mjs';
import { runLsDirectTests } from './ls_direct.test.mjs';
import { runNotificationTests } from './notifications.test.mjs';
import { runUiModelsTests } from './ui_models.test.mjs';
import { runUiStreamTests } from './ui_stream.test.mjs';
import { runUpdaterTests } from './updater.test.mjs';

await runCoreTests();
await runLsDirectTests();
await runNotificationTests();
await runUiModelsTests();
await runUiStreamTests();
await runUpdaterTests();

console.log(`\nAll ${getPassedCount()} test suites completed.`);
