import test from 'node:test';
import assert from 'node:assert/strict';

async function loadRunServiceModule() {
  try {
    return await import('../../src/core/run-service.js');
  } catch (error) {
    if (error.code === 'ERR_MODULE_NOT_FOUND') {
      return {};
    }

    throw error;
  }
}

function createFakeAccountManager(existingAccounts = {}) {
  const calls = [];

  return {
    calls,
    async accountExists(alias) {
      calls.push({ method: 'accountExists', alias });
      return Boolean(existingAccounts[alias]);
    },
    async updateLastUsed(alias) {
      calls.push({ method: 'updateLastUsed', alias });
    },
  };
}

function createRunnerHarness(summary = { status: 'COMPLETED' }) {
  const calls = [];

  return {
    calls,
    runnerFactory(options) {
      calls.push({ method: 'runnerFactory', options });

      return {
        async init() {
          calls.push({ method: 'init' });
        },
        async start() {
          calls.push({ method: 'start' });
          return summary;
        },
      };
    },
  };
}

test('run service rejects missing account', async () => {
  const { createRunService } = await loadRunServiceModule();

  assert.equal(typeof createRunService, 'function', 'createRunService should be exported');

  const service = createRunService({
    accountManager: createFakeAccountManager(),
    runnerFactory: createRunnerHarness().runnerFactory,
  });

  await assert.rejects(
    () => service.runBatch({
      permalink: 'https://grok.com/imagine/post/example',
      prompt: 'make it cinematic',
      count: 1,
    }),
    /account/i,
  );
});

test('run service validates Grok Imagine permalink', async () => {
  const { createRunService } = await loadRunServiceModule();

  assert.equal(typeof createRunService, 'function', 'createRunService should be exported');

  const service = createRunService({
    accountManager: createFakeAccountManager({ demo: true }),
    runnerFactory: createRunnerHarness().runnerFactory,
  });

  await assert.rejects(
    () => service.runBatch({
      account: 'demo',
      permalink: 'https://example.com/not-grok',
      prompt: 'make it cinematic',
      count: 1,
    }),
    /Grok Imagine URL/i,
  );
});

test('run service rejects auto-upscale without auto-download', async () => {
  const { createRunService } = await loadRunServiceModule();

  assert.equal(typeof createRunService, 'function', 'createRunService should be exported');

  const service = createRunService({
    accountManager: createFakeAccountManager({ demo: true }),
    runnerFactory: createRunnerHarness().runnerFactory,
  });

  await assert.rejects(
    () => service.runBatch({
      account: 'demo',
      permalink: 'https://grok.com/imagine/post/example',
      prompt: 'make it cinematic',
      autoDownload: false,
      autoUpscale: true,
    }),
    /auto-upscale requires --auto-download/i,
  );
});

test('run service rejects invalid numeric bounds and extend-from-time values', async () => {
  const { createRunService } = await loadRunServiceModule();

  assert.equal(typeof createRunService, 'function', 'createRunService should be exported');

  const service = createRunService({
    accountManager: createFakeAccountManager({ demo: true }),
    runnerFactory: createRunnerHarness().runnerFactory,
  });

  await assert.rejects(
    () => service.runBatch({
      account: 'demo',
      permalink: 'https://grok.com/imagine/post/example',
      prompt: 'make it cinematic',
      count: '0',
    }),
    /Count must be between 1 and 1000/i,
  );

  await assert.rejects(
    () => service.runBatch({
      account: 'demo',
      permalink: 'https://grok.com/imagine/post/example',
      prompt: 'make it cinematic',
      parallel: '101',
    }),
    /Parallel must be between 1 and 100/i,
  );

  await assert.rejects(
    () => service.runBatch({
      account: 'demo',
      permalink: 'https://grok.com/imagine/post/example',
      prompt: 'make it cinematic',
      extendFromTime: '-1',
    }),
    /extend-from-time must be a non-negative number/i,
  );
});

test('run service treats null extend-from-time as unset', async () => {
  const { createRunService } = await loadRunServiceModule();

  assert.equal(typeof createRunService, 'function', 'createRunService should be exported');

  const accountManager = createFakeAccountManager({ demo: true });
  const runnerHarness = createRunnerHarness({ status: 'COMPLETED', successful: 1 });
  const service = createRunService({
    accountManager,
    runnerFactory: runnerHarness.runnerFactory,
  });

  const result = await service.runBatch({
    account: 'demo',
    permalink: 'https://grok.com/imagine/post/example',
    prompt: 'make it cinematic',
    extendFromTime: null,
  });

  assert.equal(result.runnerMeta.extendFromTime, null);
});

test('run service runs batch jobs with normalized options and updates last used on success', async () => {
  const { createRunService } = await loadRunServiceModule();

  assert.equal(typeof createRunService, 'function', 'createRunService should be exported');

  const accountManager = createFakeAccountManager({ demo: true });
  const runnerHarness = createRunnerHarness({ status: 'COMPLETED', successful: 2 });
  const service = createRunService({
    accountManager,
    runnerFactory: runnerHarness.runnerFactory,
  });

  const result = await service.runBatch({
    account: 'demo',
    permalink: 'https://grok.com/imagine/post/example',
    prompt: 'make it cinematic',
    count: '2',
    parallel: '3',
    jobName: 'sunset-batch',
    autoDownload: true,
    autoUpscale: true,
    autoDelete: false,
    autoExtend: true,
    extendFromTime: '4.5',
    downloadAndDeleteRemaining: true,
  });

  assert.deepEqual(result.summary, { status: 'COMPLETED', successful: 2 });
  assert.deepEqual(result.runnerMeta, {
    accountAlias: 'demo',
    permalink: 'https://grok.com/imagine/post/example',
    prompt: 'make it cinematic',
    batchSize: 2,
    jobName: 'sunset-batch',
    parallelism: 3,
    autoDownload: true,
    autoUpscale: true,
    autoDelete: false,
    autoExtend: true,
    extendFromTime: 4.5,
    downloadAndDeleteRemainingVideos: true,
    maxExtendMode: false,
  });

  assert.deepEqual(runnerHarness.calls, [
    {
      method: 'runnerFactory',
      options: {
        accountAlias: 'demo',
        permalink: 'https://grok.com/imagine/post/example',
        prompt: 'make it cinematic',
        batchSize: 2,
        jobName: 'sunset-batch',
        parallelism: 3,
        autoDownload: true,
        autoUpscale: true,
        autoDelete: false,
        autoExtend: true,
        extendFromTime: 4.5,
        downloadAndDeleteRemainingVideos: true,
        maxExtendMode: false,
      },
    },
    { method: 'init' },
    { method: 'start' },
  ]);

  assert.deepEqual(accountManager.calls, [
    { method: 'accountExists', alias: 'demo' },
    { method: 'updateLastUsed', alias: 'demo' },
  ]);
});

test('run service carries exact duration and quality selections for batch jobs', async () => {
  const { createRunService } = await loadRunServiceModule();

  assert.equal(typeof createRunService, 'function', 'createRunService should be exported');

  const accountManager = createFakeAccountManager({ demo: true });
  const runnerHarness = createRunnerHarness({ status: 'COMPLETED', successful: 1 });
  const service = createRunService({
    accountManager,
    runnerFactory: runnerHarness.runnerFactory,
  });

  const result = await service.runBatch({
    account: 'demo',
    permalink: 'https://grok.com/imagine/post/example',
    prompt: 'make it cinematic',
    count: '1',
    duration: '6',
    quality: '480p',
  });

  assert.deepEqual(result.runnerMeta, {
    accountAlias: 'demo',
    permalink: 'https://grok.com/imagine/post/example',
    prompt: 'make it cinematic',
    batchSize: 1,
    jobName: undefined,
    parallelism: 1,
    autoDownload: false,
    autoUpscale: false,
    autoDelete: false,
    autoExtend: false,
    extendFromTime: null,
    downloadAndDeleteRemainingVideos: false,
    maxExtendMode: false,
    duration: 6,
    quality: '480p',
  });

  assert.deepEqual(runnerHarness.calls, [
    {
      method: 'runnerFactory',
      options: {
        accountAlias: 'demo',
        permalink: 'https://grok.com/imagine/post/example',
        prompt: 'make it cinematic',
        batchSize: 1,
        jobName: undefined,
        parallelism: 1,
        autoDownload: false,
        autoUpscale: false,
        autoDelete: false,
        autoExtend: false,
        extendFromTime: null,
        downloadAndDeleteRemainingVideos: false,
        maxExtendMode: false,
        duration: 6,
        quality: '480p',
      },
    },
    { method: 'init' },
    { method: 'start' },
  ]);
});

test('run service forwards exact duration and quality selections to the runner', async () => {
  const { createRunService } = await loadRunServiceModule();

  assert.equal(typeof createRunService, 'function', 'createRunService should be exported');

  const accountManager = createFakeAccountManager({ demo: true });
  const runnerHarness = createRunnerHarness({ status: 'COMPLETED', successful: 1 });
  const service = createRunService({
    accountManager,
    runnerFactory: runnerHarness.runnerFactory,
  });

  const result = await service.runBatch({
    account: 'demo',
    permalink: 'https://grok.com/imagine/post/example',
    prompt: 'make it cinematic',
    count: '1',
    duration: '6',
    quality: '480p',
  });

  assert.equal(result.runnerMeta.duration, 6);
  assert.equal(result.runnerMeta.quality, '480p');
  assert.equal(runnerHarness.calls[0].options.duration, 6);
  assert.equal(runnerHarness.calls[0].options.quality, '480p');
});

test('run service runs max-extend jobs with maxExtendMode enabled', async () => {
  const { createRunService } = await loadRunServiceModule();

  assert.equal(typeof createRunService, 'function', 'createRunService should be exported');

  const accountManager = createFakeAccountManager({ demo: true });
  const runnerHarness = createRunnerHarness({ status: 'COMPLETED', extended: 1 });
  const service = createRunService({
    accountManager,
    runnerFactory: runnerHarness.runnerFactory,
  });

  const result = await service.runMaxExtend({
    account: 'demo',
    permalink: 'https://grok.com/imagine/post/example',
    prompt: 'extend the ocean shot',
    count: '1',
    parallel: '2',
    autoDownload: true,
    autoUpscale: true,
    autoDelete: true,
  });

  assert.deepEqual(result.summary, { status: 'COMPLETED', extended: 1 });
  assert.deepEqual(result.runnerMeta, {
    accountAlias: 'demo',
    permalink: 'https://grok.com/imagine/post/example',
    prompt: 'extend the ocean shot',
    batchSize: 1,
    jobName: undefined,
    parallelism: 2,
    autoDownload: true,
    autoUpscale: true,
    autoDelete: true,
    extendFromTime: null,
    maxExtendMode: true,
  });

  assert.deepEqual(runnerHarness.calls, [
    {
      method: 'runnerFactory',
      options: {
        accountAlias: 'demo',
        permalink: 'https://grok.com/imagine/post/example',
        prompt: 'extend the ocean shot',
        batchSize: 1,
        jobName: undefined,
        parallelism: 2,
        autoDownload: true,
        autoUpscale: true,
        autoDelete: true,
        extendFromTime: null,
        maxExtendMode: true,
      },
    },
    { method: 'init' },
    { method: 'start' },
  ]);

  assert.deepEqual(accountManager.calls, [
    { method: 'accountExists', alias: 'demo' },
    { method: 'updateLastUsed', alias: 'demo' },
  ]);
});
