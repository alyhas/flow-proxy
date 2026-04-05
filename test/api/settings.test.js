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
      GROK_BATCH_API_DEFAULT_ACCOUNT: 'demo-account',
      GROK_BATCH_API_DEFAULT_PARALLEL: '3',
      GROK_BATCH_API_MAX_ACTIVE_RUNS: '2',
      GROK_BATCH_API_OUTPUT_RETENTION_HOURS: '48',
      GROK_BATCH_API_JANITOR_SWEEP_MS: '90000',
      GROK_BATCH_API_DATA_DIR: 'custom-data',
      GROK_BATCH_API_HEADLESS: 'false',
      GROK_BATCH_API_WARM_SESSIONS_ENABLED: 'false',
      GROK_BATCH_API_WARM_SESSION_IDLE_TTL_MS: '120000',
      GROK_BATCH_API_VIDEO_GENERATION_TIMEOUT_MS: '420000',
    },
    projectRoot: 'D:/proxy/candidates/imagine-batch-runner',
  });

  assert.equal(settings.host, '0.0.0.0');
  assert.equal(settings.port, 8787);
  assert.equal(settings.defaultParallelPerRun, 3);
  assert.equal(settings.maxActiveRunsGlobal, 2);
  assert.deepEqual([...settings.allowedTokens], ['alpha', 'beta']);
  assert.equal(settings.defaultAccountAlias, 'demo-account');
  assert.equal(settings.outputRetentionHours, 48);
  assert.equal(settings.janitorSweepIntervalMs, 90000);
  assert.equal(settings.dataDir, path.resolve('D:/proxy/candidates/imagine-batch-runner', 'custom-data'));
  assert.equal(settings.headless, false);
  assert.equal(settings.warmSessionsEnabled, false);
  assert.equal(settings.warmSessionIdleTtlMs, 120000);
  assert.equal(settings.videoGenerationTimeoutMs, 420000);
  assert.equal('ratioPermalinks' in settings, false);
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
  assert.equal(settings.defaultAccountAlias, '');
  assert.equal(settings.outputRetentionHours, 24);
  assert.equal(settings.janitorSweepIntervalMs, 300000);
  assert.equal(settings.dataDir, path.resolve('D:/proxy/candidates/imagine-batch-runner', 'api-data'));
  assert.equal(settings.headless, true);
  assert.equal(settings.warmSessionsEnabled, true);
  assert.equal(settings.warmSessionIdleTtlMs, 30 * 60 * 1000);
  assert.equal(settings.videoGenerationTimeoutMs, 5 * 60 * 1000);
});

test('readApiSettings uses process.env when called without arguments', () => {
  const previousHost = process.env.GROK_BATCH_API_HOST;
  const previousPort = process.env.GROK_BATCH_API_PORT;

  process.env.GROK_BATCH_API_HOST = '0.0.0.0';
  process.env.GROK_BATCH_API_PORT = '9090';

  try {
    const settings = readApiSettings();
    assert.equal(settings.host, '0.0.0.0');
    assert.equal(settings.port, 9090);
  } finally {
    if (previousHost === undefined) {
      delete process.env.GROK_BATCH_API_HOST;
    } else {
      process.env.GROK_BATCH_API_HOST = previousHost;
    }

    if (previousPort === undefined) {
      delete process.env.GROK_BATCH_API_PORT;
    } else {
      process.env.GROK_BATCH_API_PORT = previousPort;
    }
  }
});

test('readApiSettings rejects invalid janitor retention values', () => {
  assert.throws(
    () => readApiSettings({
      env: {
        GROK_BATCH_API_OUTPUT_RETENTION_HOURS: '0',
      },
      projectRoot: 'D:/proxy/candidates/imagine-batch-runner',
    }),
    (error) => {
      assert.match(error.message, /GROK_BATCH_API_OUTPUT_RETENTION_HOURS/i);
      return true;
    },
  );
});

test('readApiSettings rejects invalid warm session idle ttl values', () => {
  assert.throws(
    () => readApiSettings({
      env: {
        GROK_BATCH_API_WARM_SESSION_IDLE_TTL_MS: '0',
      },
      projectRoot: 'D:/proxy/candidates/imagine-batch-runner',
    }),
    (error) => {
      assert.match(error.message, /GROK_BATCH_API_WARM_SESSION_IDLE_TTL_MS/i);
      return true;
    },
  );
});

test('readApiSettings rejects invalid video generation timeout values', () => {
  assert.throws(
    () => readApiSettings({
      env: {
        GROK_BATCH_API_VIDEO_GENERATION_TIMEOUT_MS: '0',
      },
      projectRoot: 'D:/proxy/candidates/imagine-batch-runner',
    }),
    (error) => {
      assert.match(error.message, /GROK_BATCH_API_VIDEO_GENERATION_TIMEOUT_MS/i);
      return true;
    },
  );
});
