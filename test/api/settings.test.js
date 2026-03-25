import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { readApiSettings } from '../../src/api/settings.js';

test('readApiSettings reads env-backed API settings', () => {
  const settings = readApiSettings({
    env: {
      GROK_BATCH_API_HOST: '0.0.0.0',
      GROK_BATCH_API_PORT: '8787',
      GROK_BATCH_API_TOKENS: ' alpha , beta ,, ',
      GROK_BATCH_API_DEFAULT_PARALLEL: '3',
      GROK_BATCH_API_MAX_ACTIVE_RUNS: '2',
      GROK_BATCH_API_DATA_DIR: 'custom-data',
    },
    projectRoot: 'D:/proxy/candidates/imagine-batch-runner',
  });

  assert.equal(settings.host, '0.0.0.0');
  assert.equal(settings.port, 8787);
  assert.equal(settings.defaultParallelPerRun, 3);
  assert.equal(settings.maxActiveRunsGlobal, 2);
  assert.deepEqual([...settings.allowedTokens], ['alpha', 'beta']);
  assert.equal(settings.dataDir, path.resolve('D:/proxy/candidates/imagine-batch-runner', 'custom-data'));
});

test('readApiSettings falls back to project api-data defaults', () => {
  const settings = readApiSettings({
    env: {},
    projectRoot: 'D:/proxy/candidates/imagine-batch-runner',
  });

  assert.equal(settings.host, '127.0.0.1');
  assert.equal(settings.port, 8787);
  assert.equal(settings.defaultParallelPerRun, 2);
  assert.equal(settings.maxActiveRunsGlobal, 1);
  assert.deepEqual([...settings.allowedTokens], []);
  assert.equal(settings.dataDir, path.resolve('D:/proxy/candidates/imagine-batch-runner', 'api-data'));
});
