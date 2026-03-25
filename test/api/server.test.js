import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createServer } from '../../src/api/server.js';

function createFakeDeps() {
  const jobs = new Map();
  const calls = {
    acquire: [],
    release: [],
    runBatch: [],
    runMaxExtend: [],
  };
  let jobSequence = 0;

  return {
    settings: {
      allowedTokens: new Set(['good']),
      defaultParallelPerRun: 2,
      maxActiveRunsGlobal: 3,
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
          createdAt: 'created',
          updatedAt: 'created',
          ...record,
        };
        jobs.set(job.jobId, job);
        return job;
      },
      async update(jobId, patch) {
        const updated = {
          ...jobs.get(jobId),
          ...patch,
          updatedAt: 'updated',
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
