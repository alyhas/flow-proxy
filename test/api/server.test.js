import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../../src/api/server.js';

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((promiseResolve, promiseReject) => {
    resolve = promiseResolve;
    reject = promiseReject;
  });

  return { promise, resolve, reject };
}

async function waitFor(assertion, { timeoutMs = 1500, intervalMs = 25 } = {}) {
  const start = Date.now();
  let lastError = null;

  while (Date.now() - start < timeoutMs) {
    try {
      return await assertion();
    } catch (error) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, intervalMs));
    }
  }

  throw lastError || new Error('Timed out waiting for condition');
}

function createFakeDeps() {
  const jobs = new Map();
  const calls = {
    acquire: [],
    release: [],
    runBatch: [],
    runMaxExtend: [],
    executeGeneration: [],
  };
  let jobSequence = 0;

  return {
    settings: {
      allowedTokens: new Set(['good']),
      defaultParallelPerRun: 2,
      maxActiveRunsGlobal: 3,
      defaultAccountAlias: 'demo',
      outputRetentionHours: 24,
      janitorSweepIntervalMs: 60_000,
      headless: true,
      warmSessionsEnabled: true,
      warmSessionIdleTtlMs: 30 * 60 * 1000,
    },
    admission: {
      async acquire(accountAlias) {
        calls.acquire.push(accountAlias);

        let released = false;
        return async () => {
          if (released) {
            return;
          }

          released = true;
          calls.release.push(accountAlias);
        };
      },
      snapshot() {
        return {
          activeAccounts: [],
          activeRuns: 0,
          maxActiveRunsGlobal: 3,
        };
      },
    },
    async listAccounts() {
      return ['demo', 'alt'];
    },
    jobStore: {
      async create(record) {
        const job = {
          jobId: `api_${++jobSequence}`,
          status: 'PENDING',
          createdAt: '2026-04-01T00:00:00.000Z',
          updatedAt: '2026-04-01T00:00:00.000Z',
          ...record,
        };
        jobs.set(job.jobId, job);
        return job;
      },
      async update(jobId, patch) {
        const updated = {
          ...jobs.get(jobId),
          ...patch,
          updatedAt: '2026-04-01T00:01:00.000Z',
        };
        jobs.set(jobId, updated);
        return updated;
      },
      async get(jobId) {
        return jobs.get(jobId);
      },
      async list() {
        return [...jobs.values()];
      },
    },
    jobs,
    generationExecutor: {
      async execute({ jobId, request }) {
        calls.executeGeneration.push({ jobId, request });
      },
      getRuntimeStatus() {
        return {
          headless: true,
          warmSessionsEnabled: true,
          warmSessionIdleTtlMs: 30 * 60 * 1000,
          sessions: [
            {
              accountAlias: 'demo',
              inUse: false,
              createdAt: '2026-04-01T00:00:00.000Z',
              lastUsedAt: '2026-04-01T00:01:00.000Z',
              lastResetReason: 'completed',
              lastJobId: 'api_1',
              headless: true,
              status: 'ready',
            },
          ],
        };
      },
      async resetWarmSession(accountAlias) {
        calls.resetWarmSession = accountAlias;
        return this.getRuntimeStatus();
      },
    },
    runService: {
      async runBatch(options) {
        calls.runBatch.push(options);

        return {
          summary: {
            status: 'COMPLETED',
            successful: 1,
          },
          runnerMeta: {
            accountAlias: options.account,
            permalink: options.permalink,
            prompt: options.prompt,
            batchSize: Number(options.count),
            jobName: options.jobName,
            parallelism: Number(options.parallel),
            autoDownload: Boolean(options.autoDownload),
            autoUpscale: Boolean(options.autoUpscale),
            autoDelete: Boolean(options.autoDelete),
            autoExtend: Boolean(options.autoExtend),
            extendFromTime: options.extendFromTime ?? null,
            downloadAndDeleteRemainingVideos: Boolean(options.downloadAndDeleteRemaining),
            maxExtendMode: false,
          },
        };
      },
      async runMaxExtend(options) {
        calls.runMaxExtend.push(options);

        return {
          summary: {
            status: 'COMPLETED',
            extended: 1,
          },
          runnerMeta: {
            accountAlias: options.account,
            permalink: options.permalink,
            prompt: options.prompt,
            batchSize: Number(options.count),
            jobName: options.jobName,
            parallelism: Number(options.parallel),
            autoDownload: Boolean(options.autoDownload),
            autoUpscale: Boolean(options.autoUpscale),
            autoDelete: Boolean(options.autoDelete),
            extendFromTime: options.extendFromTime ?? null,
            maxExtendMode: true,
          },
        };
      },
    },
    calls,
  };
}

async function listen(server) {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();

  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    async close() {
      await new Promise((resolve, reject) => {
        server.close((error) => {
          if (error) {
            reject(error);
            return;
          }

          resolve();
        });
      });
    },
  };
}

test('GET /health returns 200 without auth', async () => {
  const server = createServer(createFakeDeps());
  const { baseUrl, close } = await listen(server);

  try {
    const res = await fetch(`${baseUrl}/health`);
    const body = await res.json();

    assert.equal(res.status, 200);
    assert.equal(body.status, 'ok');
    assert.equal(body.activeRuns, 0);
  } finally {
    await close();
  }
});

test('POST /v1/runs requires bearer auth', async () => {
  const server = createServer(createFakeDeps());
  const { baseUrl, close } = await listen(server);

  try {
    const res = await fetch(`${baseUrl}/v1/runs`, {
      method: 'POST',
      body: '{}',
    });

    assert.equal(res.status, 401);
  } finally {
    await close();
  }
});

test('multimodal public endpoints require bearer auth', async () => {
  const server = createServer(createFakeDeps());
  const { baseUrl, close } = await listen(server);

  try {
    for (const endpoint of [
      '/v1/images/generations',
      '/v1/videos/generations',
      '/v1/images/edits',
      '/v1/videos/from-image',
    ]) {
      const res = await fetch(`${baseUrl}${endpoint}`, {
        method: 'POST',
        body: '{}',
      });

      assert.equal(res.status, 401, endpoint);
    }
  } finally {
    await close();
  }
});

test('GET /v1/accounts returns account aliases for authorized clients', async () => {
  const server = createServer(createFakeDeps());
  const { baseUrl, close } = await listen(server);

  try {
    const res = await fetch(`${baseUrl}/v1/accounts`, {
      headers: {
        authorization: 'Bearer good',
      },
    });
    const body = await res.json();

    assert.equal(res.status, 200);
    assert.deepEqual(body.accounts, ['demo', 'alt']);
  } finally {
    await close();
  }
});

test('GET /v1/runtime returns warm session runtime status for authorized clients', async () => {
  const server = createServer(createFakeDeps());
  const { baseUrl, close } = await listen(server);

  try {
    const res = await fetch(`${baseUrl}/v1/runtime`, {
      headers: {
        authorization: 'Bearer good',
      },
    });
    const body = await res.json();

    assert.equal(res.status, 200);
    assert.equal(body.headless, true);
    assert.equal(body.warmSessionsEnabled, true);
    assert.equal(body.sessions.length, 1);
    assert.equal(body.sessions[0].accountAlias, 'demo');
  } finally {
    await close();
  }
});

test('POST /v1/runtime/warm-sessions/reset resets the requested warm session', async () => {
  const deps = createFakeDeps();
  const server = createServer(deps);
  const { baseUrl, close } = await listen(server);

  try {
    const res = await fetch(`${baseUrl}/v1/runtime/warm-sessions/reset`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer good',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        accountAlias: 'demo',
      }),
    });
    const body = await res.json();

    assert.equal(res.status, 200);
    assert.equal(deps.calls.resetWarmSession, 'demo');
    assert.equal(body.sessions[0].lastResetReason, 'completed');
  } finally {
    await close();
  }
});

test('POST /v1/images/generations returns 202 and starts an async text-to-image job', async () => {
  const deps = createFakeDeps();
  const deferred = createDeferred();
  deps.generationExecutor.execute = async ({ jobId, request }) => {
    deps.calls.executeGeneration.push({ jobId, request });
    await deferred.promise;
  };

  const server = createServer(deps);
  const { baseUrl, close } = await listen(server);

  try {
    const res = await fetch(`${baseUrl}/v1/images/generations`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer good',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: 'grok-imagine-image',
        input: {
          prompt: 'misty mountain range at sunrise',
          ratio: '1:1',
        },
      }),
    });
    const body = await res.json();

    assert.equal(res.status, 202);
    assert.equal(body.object, 'generation_job');
    assert.equal(body.mode, 'text-to-image');
    assert.equal(body.status, 'queued');
    assert.equal(body.stage, 'preparing');
    assert.equal(body.model, 'grok-imagine-image');
    assert.match(body.poll_url, /^\/v1\/jobs\//);

    await waitFor(() => {
      assert.equal(deps.calls.executeGeneration.length, 1);
    });

    assert.deepEqual(deps.calls.executeGeneration[0], {
      jobId: body.id,
      request: {
        mode: 'text-to-image',
        model: 'grok-imagine-image',
        prompt: 'misty mountain range at sunrise',
        ratio: '1:1',
        accountAlias: 'demo',
      },
    });
  } finally {
    deferred.resolve();
    await close();
  }
});

test('POST /v1/videos/generations returns 202 and starts an async text-to-video job', async () => {
  const deps = createFakeDeps();
  const server = createServer(deps);
  const { baseUrl, close } = await listen(server);

  try {
    const res = await fetch(`${baseUrl}/v1/videos/generations`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer good',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: 'grok-imagine-video',
        input: {
          prompt: 'slow dolly push through neon alley',
          ratio: '9:16',
          duration: '6',
          quality: '480p',
        },
      }),
    });
    const body = await res.json();

    assert.equal(res.status, 202);
    assert.equal(body.mode, 'text-to-video');
    assert.equal(body.input.duration, '6');
    assert.equal(body.input.quality, '480p');
    assert.deepEqual(deps.calls.executeGeneration[0]?.request, {
      mode: 'text-to-video',
      model: 'grok-imagine-video',
      prompt: 'slow dolly push through neon alley',
      ratio: '9:16',
      duration: 6,
      quality: '480p',
      accountAlias: 'demo',
    });
  } finally {
    await close();
  }
});

test('POST /v1/images/edits accepts JSON image_url input', async () => {
  const deps = createFakeDeps();
  const server = createServer(deps);
  const { baseUrl, close } = await listen(server);

  try {
    const res = await fetch(`${baseUrl}/v1/images/edits`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer good',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: 'grok-imagine-image',
        input: {
          prompt: 'turn this into watercolor',
          image_url: 'https://example.com/source.png',
          ratio: '9:16',
        },
      }),
    });
    const body = await res.json();

    assert.equal(res.status, 202);
    assert.equal(body.mode, 'image-to-image');
    assert.deepEqual(deps.calls.executeGeneration[0]?.request, {
      mode: 'image-to-image',
      model: 'grok-imagine-image',
      prompt: 'turn this into watercolor',
      ratio: '9:16',
      accountAlias: 'demo',
      source: {
        type: 'image_url',
        imageUrl: 'https://example.com/source.png',
      },
    });
  } finally {
    await close();
  }
});

test('POST /v1/images/edits accepts multipart uploads', async () => {
  const deps = createFakeDeps();
  const server = createServer(deps);
  const { baseUrl, close } = await listen(server);

  try {
    const form = new FormData();
    form.set('model', 'grok-imagine-image');
    form.set('prompt', 'turn this into watercolor');
    form.set('ratio', '9:16');
    form.set('image', new File(['image-bytes'], 'source.png', { type: 'image/png' }));

    const res = await fetch(`${baseUrl}/v1/images/edits`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer good',
      },
      body: form,
    });
    const body = await res.json();

    assert.equal(res.status, 202);
    assert.equal(body.mode, 'image-to-image');
    assert.equal(deps.calls.executeGeneration[0]?.request.source.type, 'upload');
    assert.equal(deps.calls.executeGeneration[0]?.request.source.originalFilename, 'source.png');
    assert.equal(deps.calls.executeGeneration[0]?.request.source.contentType, 'image/png');
    assert.match(deps.calls.executeGeneration[0]?.request.source.filePath, /api-data[\\/].*source/i);
  } finally {
    await close();
  }
});

test('POST /v1/videos/from-image accepts JSON image_url input', async () => {
  const deps = createFakeDeps();
  const server = createServer(deps);
  const { baseUrl, close } = await listen(server);

  try {
    const res = await fetch(`${baseUrl}/v1/videos/from-image`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer good',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: 'grok-imagine-video',
        input: {
          prompt: 'gentle breeze moves the hair',
          image_url: 'https://example.com/source.png',
          ratio: '9:16',
          duration: '6',
          quality: '480p',
        },
      }),
    });
    const body = await res.json();

    assert.equal(res.status, 202);
    assert.equal(body.mode, 'image-to-video');
    assert.deepEqual(deps.calls.executeGeneration[0]?.request, {
      mode: 'image-to-video',
      model: 'grok-imagine-video',
      prompt: 'gentle breeze moves the hair',
      ratio: '9:16',
      duration: 6,
      quality: '480p',
      accountAlias: 'demo',
      source: {
        type: 'image_url',
        imageUrl: 'https://example.com/source.png',
      },
    });
  } finally {
    await close();
  }
});

test('POST /v1/videos/from-image rejects unsupported multipart uploads', async () => {
  const deps = createFakeDeps();
  const server = createServer(deps);
  const { baseUrl, close } = await listen(server);

  try {
    const form = new FormData();
    form.set('model', 'grok-imagine-video');
    form.set('prompt', 'gentle breeze moves the hair');
    form.set('image', new File(['gif-bytes'], 'source.gif', { type: 'image/gif' }));

    const res = await fetch(`${baseUrl}/v1/videos/from-image`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer good',
      },
      body: form,
    });

    assert.equal(res.status, 400);
  } finally {
    await close();
  }
});

test('POST /v1/images/generations rejects invalid payloads', async () => {
  const server = createServer(createFakeDeps());
  const { baseUrl, close } = await listen(server);

  try {
    const res = await fetch(`${baseUrl}/v1/images/generations`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer good',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: 'grok-imagine-image',
        input: {
          prompt: '',
        },
      }),
    });

    assert.equal(res.status, 400);
  } finally {
    await close();
  }
});

test('multimodal create routes reject requests when no default account is configured', async () => {
  const deps = createFakeDeps();
  deps.settings.defaultAccountAlias = '';
  const server = createServer(deps);
  const { baseUrl, close } = await listen(server);

  try {
    const res = await fetch(`${baseUrl}/v1/videos/generations`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer good',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: 'grok-imagine-video',
        input: {
          prompt: 'slow dolly push through neon alley',
        },
      }),
    });
    const body = await res.json();

    assert.equal(res.status, 500);
    assert.match(body.error, /default account/i);
    assert.equal(deps.calls.executeGeneration.length, 0);
  } finally {
    await close();
  }
});

test('POST /v1/runs executes a batch run with server-configured parallelism', async () => {
  const deps = createFakeDeps();
  const server = createServer(deps);
  const { baseUrl, close } = await listen(server);

  try {
    const res = await fetch(`${baseUrl}/v1/runs`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer good',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        account: 'demo',
        permalink: 'https://grok.com/imagine/post/example',
        prompt: 'make it cinematic',
        count: 2,
      }),
    });
    const body = await res.json();

    assert.equal(res.status, 200);
    assert.equal(body.status, 'COMPLETED');
    assert.equal(body.parallelUsed, 2);
    assert.equal(deps.calls.runBatch.length, 1);
    assert.equal(deps.calls.runBatch[0].parallel, '2');
    assert.deepEqual(deps.calls.release, ['demo']);
    assert.equal(body.artifacts.logUrl, `/v1/jobs/${body.jobId}/log`);
  } finally {
    await close();
  }
});

test('GET /v1/jobs/:jobId returns the shared normalized polling state', async () => {
  const deps = createFakeDeps();
  const server = createServer(deps);
  const { baseUrl, close } = await listen(server);
  const downloadDir = await fs.mkdtemp(path.join(os.tmpdir(), 'grok-generation-job-'));
  await fs.writeFile(path.join(downloadDir, 'result.mp4'), 'video');

  try {
    const job = await deps.jobStore.create({
      jobType: 'generation',
      mode: 'text-to-video',
      stage: null,
      accountAlias: 'demo',
      request: {
        model: 'grok-imagine-video',
        input: {
          prompt: 'slow dolly push through neon alley',
          ratio: '9:16',
          duration: '10',
          quality: '720p',
        },
      },
      status: 'COMPLETED',
      downloadDir,
      summary: {
        successful: 1,
        failed: 0,
        remaining: 0,
        totalOutputs: 1,
      },
      expiresAt: '2026-04-02T00:00:00.000Z',
    });

    const res = await fetch(`${baseUrl}/v1/jobs/${job.jobId}`, {
      headers: {
        authorization: 'Bearer good',
      },
    });
    const body = await res.json();

    assert.equal(res.status, 200);
    assert.equal(body.id, job.jobId);
    assert.equal(body.object, 'generation_job');
    assert.equal(body.mode, 'text-to-video');
    assert.equal(body.status, 'succeeded');
    assert.equal(body.stage, null);
    assert.deepEqual(body.input, job.request.input);
    assert.equal(body.progress.completed, 1);
    assert.equal(body.progress.remaining, 0);
    assert.equal(body.progress.percent, 100);
    assert.equal(body.output.length, 1);
    assert.match(body.output[0].url, new RegExp(`/v1/jobs/${job.jobId}/files/`));
    assert.equal(body.poll_url, `/v1/jobs/${job.jobId}`);
  } finally {
    await fs.rm(downloadDir, { recursive: true, force: true });
    await close();
  }
});

test('GET /v1/jobs/:jobId falls back to stored output metadata when files are not enumerated live', async () => {
  const deps = createFakeDeps();
  const server = createServer(deps);
  const { baseUrl, close } = await listen(server);

  try {
    const job = await deps.jobStore.create({
      jobType: 'generation',
      mode: 'image-to-video',
      stage: null,
      accountAlias: 'demo',
      request: {
        model: 'grok-imagine-video',
        input: {
          prompt: 'keep the dress continuity intact',
          image_url: 'https://example.com/reference.png',
        },
      },
      status: 'COMPLETED',
      downloadDir: path.join(os.tmpdir(), `missing-${Date.now()}`),
      output: [
        {
          name: 'result.mp4',
          url: '/v1/jobs/api_test/files/result.mp4',
        },
      ],
      summary: {
        successful: 1,
        failed: 0,
        remaining: 0,
        totalOutputs: 1,
      },
    });

    const res = await fetch(`${baseUrl}/v1/jobs/${job.jobId}`, {
      headers: {
        authorization: 'Bearer good',
      },
    });
    const body = await res.json();

    assert.equal(res.status, 200);
    assert.deepEqual(body.output, [
      {
        name: 'result.mp4',
        url: '/v1/jobs/api_test/files/result.mp4',
      },
    ]);
  } finally {
    await close();
  }
});

test('GET /v1/jobs/:jobId maps rate-limit failures', async () => {
  const deps = createFakeDeps();
  const server = createServer(deps);
  const { baseUrl, close } = await listen(server);

  try {
    const job = await deps.jobStore.create({
      jobType: 'generation',
      mode: 'image-to-image',
      stage: 'generating',
      accountAlias: 'demo',
      request: {
        model: 'grok-imagine-image',
        input: {
          prompt: 'turn this into watercolor',
          image_url: 'https://example.com/source.png',
        },
      },
      status: 'STOPPED_RATE_LIMIT',
      error: {
        code: 'rate_limited',
        message: 'Rate limit detected',
      },
      summary: {
        successful: 0,
        failed: 1,
        remaining: 0,
        totalOutputs: 1,
      },
    });

    const res = await fetch(`${baseUrl}/v1/jobs/${job.jobId}`, {
      headers: {
        authorization: 'Bearer good',
      },
    });
    const body = await res.json();

    assert.equal(res.status, 200);
    assert.equal(body.status, 'failed');
    assert.equal(body.stage, null);
    assert.equal(body.error.code, 'rate_limited');
  } finally {
    await close();
  }
});

test('HEAD /v1/jobs/:jobId returns polling headers for completed jobs', async () => {
  const deps = createFakeDeps();
  const server = createServer(deps);
  const { baseUrl, close } = await listen(server);

  try {
    const job = await deps.jobStore.create({
      jobType: 'generation',
      mode: 'text-to-video',
      stage: null,
      accountAlias: 'demo',
      request: {
        model: 'grok-imagine-video',
        input: {
          prompt: 'slow dolly push through neon alley',
        },
      },
      status: 'COMPLETED',
      summary: {
        successful: 1,
        failed: 0,
        remaining: 0,
        totalOutputs: 1,
      },
    });

    const res = await fetch(`${baseUrl}/v1/jobs/${job.jobId}`, {
      method: 'HEAD',
      headers: {
        authorization: 'Bearer good',
      },
    });

    assert.equal(res.status, 200);
    assert.ok(Number(res.headers.get('content-length')) > 0);
    assert.equal(await res.text(), '');
  } finally {
    await close();
  }
});

test('HEAD /v1/jobs/:jobId/files/:name returns file headers for downloadable artifacts', async () => {
  const deps = createFakeDeps();
  const server = createServer(deps);
  const { baseUrl, close } = await listen(server);
  const downloadDir = await fs.mkdtemp(path.join(os.tmpdir(), 'grok-generation-file-head-'));
  const filePath = path.join(downloadDir, 'result.mp4');
  await fs.writeFile(filePath, 'video');

  try {
    const job = await deps.jobStore.create({
      jobType: 'generation',
      mode: 'text-to-video',
      stage: null,
      accountAlias: 'demo',
      request: {
        model: 'grok-imagine-video',
        input: {
          prompt: 'slow dolly push through neon alley',
        },
      },
      status: 'COMPLETED',
      downloadDir,
      summary: {
        successful: 1,
        failed: 0,
        remaining: 0,
        totalOutputs: 1,
      },
    });

    const res = await fetch(`${baseUrl}/v1/jobs/${job.jobId}/files/result.mp4`, {
      method: 'HEAD',
      headers: {
        authorization: 'Bearer good',
      },
    });

    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'video/mp4');
    assert.equal(res.headers.get('content-length'), '5');
    assert.equal(await res.text(), '');
  } finally {
    await fs.rm(downloadDir, { recursive: true, force: true });
    await close();
  }
});

test('legacy image polling route is no longer public', async () => {
  const deps = createFakeDeps();
  const server = createServer(deps);
  const { baseUrl, close } = await listen(server);

  try {
    const res = await fetch(`${baseUrl}/v1/images/generations/api_1`, {
      headers: {
        authorization: 'Bearer good',
      },
    });

    assert.equal(res.status, 404);
  } finally {
    await close();
  }
});

test('absolute-form /v1 requests still require bearer auth', async () => {
  const server = createServer(createFakeDeps());
  const { baseUrl, close } = await listen(server);
  const { port } = new URL(baseUrl);

  try {
    const response = await new Promise((resolve, reject) => {
      const req = http.request({
        host: '127.0.0.1',
        port: Number(port),
        method: 'GET',
        path: 'http://proxy.example/v1/accounts',
      }, (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          body += chunk;
        });
        res.on('end', () => {
          resolve({
            statusCode: res.statusCode,
            body,
          });
        });
      });

      req.on('error', reject);
      req.end();
    });

    assert.equal(response.statusCode, 401);
  } finally {
    await close();
  }
});

test('POST /v1/runs releases the admission slot when job creation fails', async () => {
  const deps = createFakeDeps();
  deps.jobStore.create = async () => {
    throw new Error('disk full');
  };

  const server = createServer(deps);
  const { baseUrl, close } = await listen(server);

  try {
    const res = await fetch(`${baseUrl}/v1/runs`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer good',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        account: 'demo',
        permalink: 'https://grok.com/imagine/post/example',
        prompt: 'make it cinematic',
        count: 2,
      }),
    });

    assert.equal(res.status, 500);
    assert.deepEqual(deps.calls.release, ['demo']);
  } finally {
    await close();
  }
});
