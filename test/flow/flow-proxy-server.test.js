import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

async function loadFlowProxyModule() {
  try {
    return await import('../../src/flow/flow-proxy-server.js');
  } catch (error) {
    if (error.code === 'ERR_MODULE_NOT_FOUND') {
      return {};
    }

    throw error;
  }
}

async function listen(handler) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  return {
    server,
    baseUrl: `http://127.0.0.1:${address.port}`,
    async close() {
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

test('Flow proxy exposes health and creates a separate Google Flow generation job', async () => {
  const { createFlowProxyHandler, createInMemoryFlowJobStore } = await loadFlowProxyModule();

  assert.equal(typeof createFlowProxyHandler, 'function');
  assert.equal(typeof createInMemoryFlowJobStore, 'function');

  const calls = [];
  const jobStore = createInMemoryFlowJobStore({
    now: () => new Date('2026-05-27T03:00:00.000Z'),
  });
  const app = await listen(createFlowProxyHandler({
    jobStore,
    authToken: 'flow-token',
    runFlowGeneration: async (request) => {
      calls.push(request);
      return {
        status: 'completed',
        projectUrl: 'https://labs.google/fx/tools/flow/project/demo',
        videoSources: [{ currentSrc: 'blob:https://labs.google/video' }],
      };
    },
  }));

  try {
    const health = await fetch(`${app.baseUrl}/health`).then((response) => response.json());

    assert.equal(health.status, 'ok');
    assert.equal(health.service, 'google-flow-proxy');
    assert.equal(health.activeJobs, 0);

    const createResponse = await fetch(`${app.baseUrl}/v1/flow/videos/from-image`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer flow-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        imagePath: 'C:/Users/r/Downloads/product.png',
        prompt: 'vertical product video',
        model: 'omni-flash',
      }),
    });
    const createBody = await createResponse.json();

    assert.equal(createResponse.status, 202);
    assert.equal(createBody.object, 'flow.generation.job');
    assert.equal(createBody.status, 'running');
    assert.match(createBody.id, /^flow_/);

    await assert.doesNotReject(async () => {
      for (let attempt = 0; attempt < 20; attempt += 1) {
        const job = jobStore.get(createBody.id);
        if (job?.status === 'completed') {
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw new Error('job did not complete');
    });

    const completed = await fetch(`${app.baseUrl}/v1/flow/jobs/${createBody.id}`, {
      headers: {
        Authorization: 'Bearer flow-token',
      },
    }).then((response) => response.json());

    assert.equal(completed.status, 'completed');
    assert.equal(completed.result.projectUrl, 'https://labs.google/fx/tools/flow/project/demo');
    assert.deepEqual(calls, [{
      imagePath: 'C:/Users/r/Downloads/product.png',
      prompt: 'vertical product video',
      model: 'Omni Flash',
    }]);
  } finally {
    await app.close();
  }
});

test('Flow proxy rejects unknown model choices before creating a job', async () => {
  const { createFlowProxyHandler, createInMemoryFlowJobStore } = await loadFlowProxyModule();

  assert.equal(typeof createFlowProxyHandler, 'function');

  const jobStore = createInMemoryFlowJobStore();
  const app = await listen(createFlowProxyHandler({
    jobStore,
    authToken: 'flow-token',
    runFlowGeneration: async () => {
      throw new Error('should not run');
    },
  }));

  try {
    const response = await fetch(`${app.baseUrl}/v1/flow/videos/from-image`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer flow-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        imagePath: 'C:/Users/r/Downloads/product.png',
        prompt: 'vertical product video',
        model: 'bad-model',
      }),
    });
    const body = await response.json();

    assert.equal(response.status, 400);
    assert.equal(body.error.code, 'INVALID_MODEL');
    assert.equal(jobStore.list().length, 0);
  } finally {
    await app.close();
  }
});

test('Flow proxy rejects generation requests without its own Flow token', async () => {
  const { createFlowProxyHandler } = await loadFlowProxyModule();

  assert.equal(typeof createFlowProxyHandler, 'function');

  const app = await listen(createFlowProxyHandler({
    authToken: 'flow-token',
    runFlowGeneration: async () => {
      throw new Error('should not run');
    },
  }));

  try {
    const response = await fetch(`${app.baseUrl}/v1/flow/videos/from-image`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        imagePath: 'C:/Users/r/Downloads/product.png',
        prompt: 'vertical product video',
      }),
    });
    const body = await response.json();

    assert.equal(response.status, 401);
    assert.equal(body.error.code, 'UNAUTHORIZED');
  } finally {
    await app.close();
  }
});
