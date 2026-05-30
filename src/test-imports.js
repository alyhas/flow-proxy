#!/usr/bin/env node

/**
 * Quick test to validate all imports work
 */

import { AccountManager } from './core/accounts.js';
import { VideoGenerator } from './core/generator.js';
import { ManifestManager } from './core/manifest.js';
import { ParallelRunner } from './core/parallel-runner.js';
import { ParallelWorker } from './core/worker.js';
import { Logger } from './utils/logger.js';
import { FileLock } from './utils/lock.js';
import config, { selectors } from './config.js';
import { createDesktopSettingsStore } from '../frontend/desktop/config-store.js';
import { createDesktopController } from '../frontend/desktop/controller.js';
import { filterJobsForView } from '../frontend/desktop/renderer/view-model.js';
import { selectNewestImageFromDownloads } from './flow/downloads-image.js';
import { GoogleFlowAutomation, buildFlowLaunchOptions } from './flow/google-flow-automation.js';
import { createFlowProxyHandler, startFlowProxyServer } from './flow/flow-proxy-server.js';
import { createFlowConsumerPortalHandler, startFlowConsumerPortalServer } from './flow/consumer-portal-server.js';
import { resolveFlowDesktopSettings } from '../frontend/flow-desktop/config.js';

console.log('All imports successful');
console.log('Config loaded:', {
  profilesDir: config.PROFILES_DIR,
  runsDir: config.RUNS_DIR,
  defaultBatchSize: config.DEFAULT_BATCH_SIZE,
  defaultParallelism: config.DEFAULT_PARALLELISM,
  maxParallelism: config.MAX_PARALLELISM,
});
console.log('Selectors loaded:', Object.keys(selectors).length, 'selectors');
console.log('Parallel modules loaded: ParallelRunner, ParallelWorker, FileLock');
console.log('Desktop modules loaded:', typeof createDesktopSettingsStore, typeof createDesktopController, typeof filterJobsForView);
console.log('Google Flow modules loaded:', typeof selectNewestImageFromDownloads, typeof GoogleFlowAutomation, typeof buildFlowLaunchOptions);
console.log('Google Flow proxy loaded:', typeof createFlowProxyHandler, typeof startFlowProxyServer);
console.log('Google Flow consumer portal loaded:', typeof createFlowConsumerPortalHandler, typeof startFlowConsumerPortalServer);
console.log('Google Flow desktop loaded:', typeof resolveFlowDesktopSettings);
console.log('\nCode structure is valid!\n');
