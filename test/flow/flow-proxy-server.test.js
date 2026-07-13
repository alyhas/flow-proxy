import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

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

async function waitForCondition(predicate, message, { attempts = 100, delayMs = 10 } = {}) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (predicate()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, delayMs));
  }
  throw new Error(message);
}

test('Flow proxy file job store preserves completed jobs and fails stale running jobs on reload', async () => {
  const { createFileFlowJobStore } = await loadFlowProxyModule();

  assert.equal(typeof createFileFlowJobStore, 'function');

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-job-store-test-'));
  try {
    const store = createFileFlowJobStore({
      dir,
      now: () => new Date('2026-07-05T11:00:00.000Z'),
    });

    const completed = store.create({
      prompt: 'completed prompt',
      model: 'Omni Flash',
      duration: '4s',
      imagePaths: ['C:/tmp/source.jpg'],
    });
    store.update(completed.id, {
      status: 'completed',
      result: {
        status: 'completed',
        createdAt: '2026-07-05T11:01:00.000Z',
        downloadedVideos: [],
      },
      error: null,
    });

    const running = store.create({
      prompt: 'running prompt',
      model: 'Omni Flash',
      duration: '4s',
      imagePaths: ['C:/tmp/source-2.jpg'],
    });

    const reloaded = createFileFlowJobStore({
      dir,
      now: () => new Date('2026-07-05T11:05:00.000Z'),
    });

    assert.equal(reloaded.get(completed.id).status, 'completed');

    const interrupted = reloaded.get(running.id);
    assert.equal(interrupted.status, 'failed');
    assert.equal(interrupted.error.code, 'FLOW_JOB_INTERRUPTED');
    assert.match(interrupted.error.message, /proxy restart/i);
    assert.equal(reloaded.list().filter((job) => job.status === 'running').length, 0);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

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
    assert.equal(health.runningJobs, 0);
    assert.equal(health.queuedJobs, 0);
    assert.equal(health.maxConcurrentJobs, 20);

    const routedHealth = await fetch(`${app.baseUrl}/v1/flow/health`, {
      headers: {
        Authorization: 'Bearer flow-token',
      },
    }).then((response) => response.json());

    assert.equal(routedHealth.status, 'ok');
    assert.equal(routedHealth.service, 'google-flow-proxy');
    assert.equal(routedHealth.activeJobs, 0);
    assert.equal(routedHealth.runningJobs, 0);
    assert.equal(routedHealth.queuedJobs, 0);
    assert.equal(routedHealth.maxConcurrentJobs, 20);

    const optionsResponse = await fetch(`${app.baseUrl}/v1/flow/videos/from-image`, {
      method: 'OPTIONS',
      headers: {
        'Access-Control-Request-Headers': 'authorization, content-type',
      },
    });

    assert.equal(optionsResponse.status, 204);
    assert.equal(optionsResponse.headers.get('access-control-allow-origin'), '*');
    assert.match(optionsResponse.headers.get('access-control-allow-headers'), /Authorization/);

    const createResponse = await fetch(`${app.baseUrl}/v1/flow/videos/from-image`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer flow-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        imagePath: 'C:/Users/r/Downloads/product.png',
        prompt: 'vertical product video',
        model: 'veo-quality',
        duration: '10s',
      }),
    });
    const createBody = await createResponse.json();

    assert.equal(createResponse.status, 202);
    assert.equal(createBody.object, 'flow.generation.job');
    assert.equal(createBody.status, 'running');
    assert.match(createBody.id, /^flow_/);
    assert.deepEqual(createBody.request, {
      prompt: 'vertical product video',
      model: 'Veo 3.1 - Quality',
      duration: '10s',
      imageCount: 1,
      imageSourceCounts: {
        multipartFiles: 0,
        imageReferences: 0,
        localPaths: 1,
      },
      imageSourceFields: {
        multipartFiles: [],
        imageReferences: [],
      },
    });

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
    assert.deepEqual(completed.result.videos, []);
    assert.deepEqual(calls, [{
      imagePath: 'C:/Users/r/Downloads/product.png',
      imagePaths: ['C:/Users/r/Downloads/product.png'],
      prompt: 'vertical product video',
      model: 'Veo 3.1 - Quality',
      duration: '10s',
      imageSourceCounts: {
        multipartFiles: 0,
        imageReferences: 0,
        localPaths: 1,
      },
      imageSourceFields: {
        multipartFiles: [],
        imageReferences: [],
      },
    }]);
  } finally {
    await app.close();
  }
});

test('Flow proxy runs up to its concurrency limit and drains queued jobs FIFO', async () => {
  const { createFlowProxyHandler, createInMemoryFlowJobStore } = await loadFlowProxyModule();

  const jobStore = createInMemoryFlowJobStore();
  const calls = [];
  const pending = [];
  const app = await listen(createFlowProxyHandler({
    jobStore,
    authToken: 'flow-token',
    maxConcurrentJobs: 2,
    runFlowGeneration: async (request) => {
      calls.push(request.prompt);
      return new Promise((resolve, reject) => pending.push({ resolve, reject }));
    },
  }));

  async function createJob(prompt) {
    const response = await fetch(`${app.baseUrl}/v1/flow/videos/from-image`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer flow-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        imagePath: `C:/tmp/${prompt}.jpg`,
        prompt,
        model: 'veo3.1-fast',
        duration: '8s',
      }),
    });
    return response.json();
  }

  try {
    const first = await createJob('first');
    const second = await createJob('second');
    const third = await createJob('third');

    await waitForCondition(() => calls.length === 2, 'first two jobs did not start');
    assert.deepEqual(calls, ['first', 'second']);
    assert.equal(first.status, 'running');
    assert.equal(second.status, 'running');
    assert.equal(third.status, 'queued');

    const saturatedHealth = await fetch(`${app.baseUrl}/health`).then((response) => response.json());
    assert.deepEqual({
      activeJobs: saturatedHealth.activeJobs,
      runningJobs: saturatedHealth.runningJobs,
      queuedJobs: saturatedHealth.queuedJobs,
      maxConcurrentJobs: saturatedHealth.maxConcurrentJobs,
    }, {
      activeJobs: 3,
      runningJobs: 2,
      queuedJobs: 1,
      maxConcurrentJobs: 2,
    });

    pending[0].resolve({ status: 'completed', downloadedVideos: [] });
    await waitForCondition(() => calls.length === 3, 'queued job did not start after a slot opened');
    assert.deepEqual(calls, ['first', 'second', 'third']);
    assert.equal(jobStore.get(third.id).status, 'running');

    pending[1].resolve({ status: 'completed', downloadedVideos: [] });
    pending[2].resolve({ status: 'completed', downloadedVideos: [] });
    await waitForCondition(
      () => [first.id, second.id, third.id].every((id) => jobStore.get(id)?.status === 'completed'),
      'jobs did not complete',
    );
  } finally {
    await app.close();
  }
});

test('Flow proxy starts the next queued job when a running job fails', async () => {
  const { createFlowProxyHandler, createInMemoryFlowJobStore } = await loadFlowProxyModule();

  const jobStore = createInMemoryFlowJobStore();
  const calls = [];
  const pending = [];
  const app = await listen(createFlowProxyHandler({
    jobStore,
    authToken: 'flow-token',
    maxConcurrentJobs: 1,
    runFlowGeneration: async (request) => {
      calls.push(request.prompt);
      return new Promise((resolve, reject) => pending.push({ resolve, reject }));
    },
  }));

  async function createJob(prompt) {
    return fetch(`${app.baseUrl}/v1/flow/videos/from-image`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer flow-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        imagePath: `C:/tmp/${prompt}.jpg`,
        prompt,
        model: 'veo3.1-fast',
      }),
    }).then((response) => response.json());
  }

  try {
    const first = await createJob('will fail');
    const second = await createJob('runs next');

    assert.equal(first.status, 'running');
    assert.equal(second.status, 'queued');
    await waitForCondition(() => pending.length === 1, 'first job did not start');

    pending[0].reject(Object.assign(new Error('provider failed'), { code: 'FLOW_GENERATION_FAILED' }));
    await waitForCondition(() => calls.length === 2, 'queued job did not start after failure');
    assert.equal(jobStore.get(first.id).status, 'failed');
    assert.equal(jobStore.get(second.id).status, 'running');

    pending[1].resolve({ status: 'completed', downloadedVideos: [] });
    await waitForCondition(() => jobStore.get(second.id)?.status === 'completed', 'second job did not complete');
  } finally {
    await app.close();
  }
});

test('Flow proxy accepts public multipart image uploads on the versioned API route', async () => {
  const { createFlowProxyHandler, createInMemoryFlowJobStore } = await loadFlowProxyModule();

  assert.equal(typeof createFlowProxyHandler, 'function');

  const uploadDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-proxy-upload-'));
  const calls = [];
  const jobStore = createInMemoryFlowJobStore();
  const app = await listen(createFlowProxyHandler({
    jobStore,
    authToken: 'flow-token',
    uploadDir,
    runFlowGeneration: async (request) => {
      calls.push(request);
      return {
        status: 'completed',
        downloadedVideos: [],
      };
    },
  }));

  try {
    const form = new FormData();
    form.set('image', new Blob(['fake image bytes'], { type: 'image/jpeg' }), 'product shot.jpg');
    form.set('prompt', 'make @Image 1 a public API upload video');
    form.set('model', 'veo3.1-lite');
    form.set('duration', '4');

    const response = await fetch(`${app.baseUrl}/v1/flow/videos/from-image`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer flow-token',
      },
      body: form,
    });
    const body = await response.json();

    assert.equal(response.status, 202);
    assert.equal(body.status, 'running');
    assert.equal(body.request.imagePath, undefined);
    assert.equal(body.request.prompt, 'make Image 1 a public API upload video');
    assert.equal(body.request.model, 'Veo 3.1 - Lite [Lower Priority]');
    assert.equal(body.request.duration, '4s');
    assert.equal(body.request.imageCount, 1);
    assert.deepEqual(body.request.imageSourceCounts, {
      multipartFiles: 1,
      imageReferences: 0,
      localPaths: 0,
    });
    assert.deepEqual(body.request.imageSourceFields, {
      multipartFiles: ['image'],
      imageReferences: [],
    });

    await assert.doesNotReject(async () => {
      for (let attempt = 0; attempt < 20; attempt += 1) {
        const job = jobStore.get(body.id);
        if (job?.status === 'completed') {
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw new Error('job did not complete');
    });

    assert.equal(calls.length, 1);
    assert.match(path.basename(calls[0].imagePath), /product-shot\.jpg$/);
    assert.equal(calls[0].imagePaths.length, 1);
    assert.equal(calls[0].imagePaths[0], calls[0].imagePath);
    assert.equal(calls[0].prompt, 'make Image 1 a public API upload video');
    assert.equal(calls[0].model, 'Veo 3.1 - Lite [Lower Priority]');
    assert.equal(calls[0].duration, '4s');
    assert.equal(await fs.readFile(calls[0].imagePath, 'utf8'), 'fake image bytes');
  } finally {
    await app.close();
    await fs.rm(uploadDir, { recursive: true, force: true });
  }
});

test('Flow proxy rewrites invalid image upload extensions from content bytes', async () => {
  const { createFlowProxyHandler, createInMemoryFlowJobStore } = await loadFlowProxyModule();

  assert.equal(typeof createFlowProxyHandler, 'function');

  const uploadDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-proxy-upload-ext-'));
  const calls = [];
  const jobStore = createInMemoryFlowJobStore();
  const app = await listen(createFlowProxyHandler({
    jobStore,
    authToken: 'flow-token',
    uploadDir,
    runFlowGeneration: async (request) => {
      calls.push(request);
      return {
        status: 'completed',
        downloadedVideos: [],
      };
    },
  }));

  try {
    const jpegBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
    const form = new FormData();
    form.append('image', new Blob([jpegBytes], { type: 'image/jpeg' }), 'reference-1783214722795.p');
    form.append('image', new Blob([pngBytes], { type: 'image/png' }), 'reference-1783214722796.p');
    form.set('prompt', 'make a video from these references');
    form.set('model', 'omni-flash');
    form.set('duration', '10s');
    form.set('image_count', '2');

    const response = await fetch(`${app.baseUrl}/v1/flow/videos/from-image`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer flow-token',
      },
      body: form,
    });
    const body = await response.json();

    assert.equal(response.status, 202);
    await assert.doesNotReject(async () => {
      for (let attempt = 0; attempt < 20; attempt += 1) {
        const job = jobStore.get(body.id);
        if (job?.status === 'completed') {
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw new Error('job did not complete');
    });

    assert.equal(calls.length, 1);
    assert.equal(calls[0].imagePaths.length, 2);
    assert.match(path.basename(calls[0].imagePaths[0]), /reference-1783214722795\.jpg$/);
    assert.match(path.basename(calls[0].imagePaths[1]), /reference-1783214722796\.png$/);
    assert.equal(await fs.readFile(calls[0].imagePaths[0], 'hex'), jpegBytes.toString('hex'));
    assert.equal(await fs.readFile(calls[0].imagePaths[1], 'hex'), pngBytes.toString('hex'));
  } finally {
    await app.close();
    await fs.rm(uploadDir, { recursive: true, force: true });
  }
});

test('Flow proxy preserves up to three repeated multipart image uploads', async () => {
  const { createFlowProxyHandler, createInMemoryFlowJobStore } = await loadFlowProxyModule();

  assert.equal(typeof createFlowProxyHandler, 'function');

  const uploadDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-proxy-multi-upload-'));
  const calls = [];
  const jobStore = createInMemoryFlowJobStore();
  const app = await listen(createFlowProxyHandler({
    jobStore,
    authToken: 'flow-token',
    uploadDir,
    runFlowGeneration: async (request) => {
      calls.push(request);
      return {
        status: 'completed',
        downloadedVideos: [],
      };
    },
  }));

  try {
    const form = new FormData();
    form.append('image', new Blob(['first image bytes'], { type: 'image/jpeg' }), 'first product.jpg');
    form.append('image', new Blob(['second image bytes'], { type: 'image/jpeg' }), 'second product.jpg');
    form.append('image', new Blob(['third image bytes'], { type: 'image/jpeg' }), 'third product.jpg');
    form.set('prompt', 'make one video from all three images');
    form.set('model', 'omni-flash');
    form.set('duration', '10s');
    form.set('image_count', '3');

    const response = await fetch(`${app.baseUrl}/v1/flow/videos/from-image`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer flow-token',
      },
      body: form,
    });
    const body = await response.json();

    assert.equal(response.status, 202);
    assert.equal(body.status, 'running');
    assert.equal(body.request.imageCount, 3);
    assert.equal(body.request.expectedImageCount, 3);
    assert.deepEqual(body.request.imageSourceCounts, {
      multipartFiles: 3,
      imageReferences: 0,
      localPaths: 0,
    });
    assert.deepEqual(body.request.imageSourceFields, {
      multipartFiles: ['image', 'image', 'image'],
      imageReferences: [],
    });

    await assert.doesNotReject(async () => {
      for (let attempt = 0; attempt < 20; attempt += 1) {
        const job = jobStore.get(body.id);
        if (job?.status === 'completed') {
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw new Error('job did not complete');
    });

    assert.equal(calls.length, 1);
    assert.equal(calls[0].expectedImageCount, 3);
    assert.equal(calls[0].imagePaths.length, 3);
    assert.equal(calls[0].imagePath, calls[0].imagePaths[0]);
    assert.match(path.basename(calls[0].imagePaths[0]), /first-product\.jpg$/);
    assert.match(path.basename(calls[0].imagePaths[1]), /second-product\.jpg$/);
    assert.match(path.basename(calls[0].imagePaths[2]), /third-product\.jpg$/);
    assert.equal(await fs.readFile(calls[0].imagePaths[0], 'utf8'), 'first image bytes');
    assert.equal(await fs.readFile(calls[0].imagePaths[1], 'utf8'), 'second image bytes');
    assert.equal(await fs.readFile(calls[0].imagePaths[2], 'utf8'), 'third image bytes');
  } finally {
    await app.close();
    await fs.rm(uploadDir, { recursive: true, force: true });
  }
});

test('Flow proxy accepts common multipart aliases for multiple image uploads', async () => {
  const { createFlowProxyHandler, createInMemoryFlowJobStore } = await loadFlowProxyModule();

  assert.equal(typeof createFlowProxyHandler, 'function');

  const uploadDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-proxy-alias-upload-'));
  const calls = [];
  const jobStore = createInMemoryFlowJobStore();
  const app = await listen(createFlowProxyHandler({
    jobStore,
    authToken: 'flow-token',
    uploadDir,
    runFlowGeneration: async (request) => {
      calls.push(request);
      return {
        status: 'completed',
        downloadedVideos: [],
      };
    },
  }));

  try {
    const form = new FormData();
    form.append('referenceImages[]', new Blob(['first alias image'], { type: 'image/png' }), 'front.png');
    form.append('files[]', new Blob(['second alias image'], { type: 'application/octet-stream' }), 'back.jpg');
    form.set('prompt', 'make one video from both product images');
    form.set('model', 'veo3.1-fast');
    form.set('duration', '8s');
    form.set('expectedImageCount', '2');

    const response = await fetch(`${app.baseUrl}/v1/flow/videos/from-image`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer flow-token',
      },
      body: form,
    });
    const body = await response.json();

    assert.equal(response.status, 202);
    assert.equal(body.status, 'running');
    assert.equal(body.request.imageCount, 2);
    assert.equal(body.request.expectedImageCount, 2);
    assert.deepEqual(body.request.imageSourceCounts, {
      multipartFiles: 2,
      imageReferences: 0,
      localPaths: 0,
    });
    assert.deepEqual(body.request.imageSourceFields, {
      multipartFiles: ['referenceImages[]', 'files[]'],
      imageReferences: [],
    });

    await assert.doesNotReject(async () => {
      for (let attempt = 0; attempt < 20; attempt += 1) {
        const job = jobStore.get(body.id);
        if (job?.status === 'completed') {
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw new Error('job did not complete');
    });

    assert.equal(calls.length, 1);
    assert.equal(calls[0].expectedImageCount, 2);
    assert.equal(calls[0].imagePaths.length, 2);
    assert.match(path.basename(calls[0].imagePaths[0]), /front\.png$/);
    assert.match(path.basename(calls[0].imagePaths[1]), /back\.jpg$/);
    assert.equal(await fs.readFile(calls[0].imagePaths[0], 'utf8'), 'first alias image');
    assert.equal(await fs.readFile(calls[0].imagePaths[1], 'utf8'), 'second alias image');
  } finally {
    await app.close();
    await fs.rm(uploadDir, { recursive: true, force: true });
  }
});

test('Flow proxy accepts three JSON image references without prompt magic words', async () => {
  const { createFlowProxyHandler, createInMemoryFlowJobStore } = await loadFlowProxyModule();

  assert.equal(typeof createFlowProxyHandler, 'function');

  const uploadDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-proxy-json-images-'));
  const calls = [];
  const jobStore = createInMemoryFlowJobStore();
  const app = await listen(createFlowProxyHandler({
    jobStore,
    authToken: 'flow-token',
    uploadDir,
    runFlowGeneration: async (request) => {
      calls.push(request);
      return {
        status: 'completed',
        downloadedVideos: [],
      };
    },
  }));

  try {
    const imageData = (value) => `data:image/png;base64,${Buffer.from(value).toString('base64')}`;
    const response = await fetch(`${app.baseUrl}/v1/flow/videos/from-image`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer flow-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: 'omni-flash',
        input: {
          prompt: 'create a premium product ad for the provided references',
          duration: '10s',
          images: [
            imageData('front image'),
            imageData('back image'),
            imageData('detail image'),
          ],
        },
      }),
    });
    const body = await response.json();

    assert.equal(response.status, 202);
    assert.equal(body.status, 'running');
    assert.equal(body.request.imageCount, 3);
    assert.deepEqual(body.request.imageSourceCounts, {
      multipartFiles: 0,
      imageReferences: 3,
      localPaths: 0,
    });
    assert.deepEqual(body.request.imageSourceFields, {
      multipartFiles: [],
      imageReferences: ['input.images[0]', 'input.images[1]', 'input.images[2]'],
    });

    await assert.doesNotReject(async () => {
      for (let attempt = 0; attempt < 20; attempt += 1) {
        const job = jobStore.get(body.id);
        if (job?.status === 'completed') {
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw new Error('job did not complete');
    });

    assert.equal(calls.length, 1);
    assert.equal(calls[0].imagePaths.length, 3);
    assert.equal(calls[0].prompt, 'create a premium product ad for the provided references');
    assert.equal(await fs.readFile(calls[0].imagePaths[0], 'utf8'), 'front image');
    assert.equal(await fs.readFile(calls[0].imagePaths[1], 'utf8'), 'back image');
    assert.equal(await fs.readFile(calls[0].imagePaths[2], 'utf8'), 'detail image');
  } finally {
    await app.close();
    await fs.rm(uploadDir, { recursive: true, force: true });
  }
});

test('Flow proxy accepts indexed JSON image reference fields', async () => {
  const { createFlowProxyHandler, createInMemoryFlowJobStore } = await loadFlowProxyModule();

  assert.equal(typeof createFlowProxyHandler, 'function');

  const uploadDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-proxy-indexed-images-'));
  const calls = [];
  const jobStore = createInMemoryFlowJobStore();
  const app = await listen(createFlowProxyHandler({
    jobStore,
    authToken: 'flow-token',
    uploadDir,
    runFlowGeneration: async (request) => {
      calls.push(request);
      return {
        status: 'completed',
        downloadedVideos: [],
      };
    },
  }));

  try {
    const imageData = (value) => `data:image/png;base64,${Buffer.from(value).toString('base64')}`;
    const response = await fetch(`${app.baseUrl}/v1/flow/videos/from-image`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer flow-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        prompt: 'create a premium product ad for the references',
        model: 'omni-flash',
        duration: '10s',
        image1: imageData('first indexed image'),
        image2: imageData('second indexed image'),
      }),
    });
    const body = await response.json();

    assert.equal(response.status, 202);
    assert.equal(body.status, 'running');
    assert.equal(body.request.imageCount, 2);
    assert.deepEqual(body.request.imageSourceCounts, {
      multipartFiles: 0,
      imageReferences: 2,
      localPaths: 0,
    });
    assert.deepEqual(body.request.imageSourceFields, {
      multipartFiles: [],
      imageReferences: ['image1', 'image2'],
    });

    await assert.doesNotReject(async () => {
      for (let attempt = 0; attempt < 20; attempt += 1) {
        const job = jobStore.get(body.id);
        if (job?.status === 'completed') {
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw new Error('job did not complete');
    });

    assert.equal(calls.length, 1);
    assert.equal(calls[0].imagePaths.length, 2);
    assert.equal(await fs.readFile(calls[0].imagePaths[0], 'utf8'), 'first indexed image');
    assert.equal(await fs.readFile(calls[0].imagePaths[1], 'utf8'), 'second indexed image');
  } finally {
    await app.close();
    await fs.rm(uploadDir, { recursive: true, force: true });
  }
});

test('Flow proxy rejects mismatched expected image counts before creating a job', async () => {
  const { createFlowProxyHandler, createInMemoryFlowJobStore } = await loadFlowProxyModule();

  assert.equal(typeof createFlowProxyHandler, 'function');

  const uploadDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-proxy-count-mismatch-'));
  const jobStore = createInMemoryFlowJobStore();
  const app = await listen(createFlowProxyHandler({
    jobStore,
    authToken: 'flow-token',
    uploadDir,
    runFlowGeneration: async () => {
      throw new Error('should not run');
    },
  }));

  try {
    const form = new FormData();
    form.append('image', new Blob(['only one image'], { type: 'image/jpeg' }), 'only.jpg');
    form.set('prompt', 'make one video from all three images');
    form.set('image_count', '3');

    const response = await fetch(`${app.baseUrl}/v1/flow/videos/from-image`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer flow-token',
      },
      body: form,
    });
    const body = await response.json();

    assert.equal(response.status, 400);
    assert.equal(body.error.code, 'IMAGE_COUNT_MISMATCH');
    assert.equal(body.error.message, 'expected 3 image upload(s), received 1');
    assert.equal(jobStore.list().length, 0);
    assert.equal((await fs.readdir(uploadDir)).length, 0);
  } finally {
    await app.close();
    await fs.rm(uploadDir, { recursive: true, force: true });
  }
});

test('Flow proxy infers multi-image intent from prompts and rejects missing uploads', async () => {
  const { createFlowProxyHandler, createInMemoryFlowJobStore } = await loadFlowProxyModule();

  assert.equal(typeof createFlowProxyHandler, 'function');

  const uploadDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-proxy-prompt-count-'));
  const jobStore = createInMemoryFlowJobStore();
  const app = await listen(createFlowProxyHandler({
    jobStore,
    authToken: 'flow-token',
    uploadDir,
    runFlowGeneration: async () => {
      throw new Error('should not run');
    },
  }));

  try {
    const form = new FormData();
    form.append('image', new Blob(['only one image'], { type: 'image/jpeg' }), 'only.jpg');
    form.set('prompt', 'ONE VIDEO, ALL 3 IMAGES: Image 1 product front, Image 2 product back, Image 3 product detail.');

    const response = await fetch(`${app.baseUrl}/v1/flow/videos/from-image`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer flow-token',
      },
      body: form,
    });
    const body = await response.json();

    assert.equal(response.status, 400);
    assert.equal(body.error.code, 'IMAGE_COUNT_MISMATCH');
    assert.equal(body.error.message, 'expected 3 image upload(s), received 1');
    assert.equal(jobStore.list().length, 0);
    assert.equal((await fs.readdir(uploadDir)).length, 0);
  } finally {
    await app.close();
    await fs.rm(uploadDir, { recursive: true, force: true });
  }
});

test('Flow proxy accepts current Flow model aliases and duration choices', async () => {
  const { normalizeFlowModel, normalizeFlowDuration } = await loadFlowProxyModule();

  assert.equal(normalizeFlowModel('veo3.1-lite'), 'Veo 3.1 - Lite [Lower Priority]');
  assert.equal(normalizeFlowModel('Veo 3.1 - Lite'), 'Veo 3.1 - Lite [Lower Priority]');
  assert.equal(
    normalizeFlowModel('veo3.1-lite-lower-priority'),
    'Veo 3.1 - Lite [Lower Priority]',
  );
  assert.equal(
    normalizeFlowModel('Veo 3.1 - Lite [Lower Priority]'),
    'Veo 3.1 - Lite [Lower Priority]',
  );
  assert.equal(normalizeFlowModel('Veo 3.1 Quality'), 'Veo 3.1 - Quality');
  assert.equal(normalizeFlowModel('Gemini Omni Flash'), 'Omni Flash');
  assert.equal(normalizeFlowDuration('4'), '4s');
  assert.equal(normalizeFlowDuration('6s'), '6s');
  assert.equal(normalizeFlowDuration('8 seconds'), '8s');
  assert.equal(normalizeFlowDuration('10s'), '10s');
});

test('Flow proxy exposes generated job files for API consumers', async () => {
  const { createFlowProxyHandler, createInMemoryFlowJobStore } = await loadFlowProxyModule();

  assert.equal(typeof createFlowProxyHandler, 'function');

  const outputDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-proxy-output-'));
  const videoPath = path.join(outputDir, 'generated-video-1.mp4');
  await fs.writeFile(videoPath, 'video bytes');

  const jobStore = createInMemoryFlowJobStore();
  const job = jobStore.create({
    imagePath: 'C:/tmp/product.jpg',
    prompt: 'generate',
    model: 'Veo 3.1 - Fast',
    duration: '8s',
  });
  jobStore.update(job.id, {
    status: 'completed',
    result: {
      downloadedVideos: [{
        sourceIndex: 0,
        contentType: 'video/mp4',
        filePath: videoPath,
        sizeBytes: 0,
      }],
    },
  });

  const app = await listen(createFlowProxyHandler({
    jobStore,
    authToken: 'flow-token',
  }));

  try {
    const statusResponse = await fetch(`${app.baseUrl}/v1/flow/jobs/${job.id}`, {
      headers: {
        Authorization: 'Bearer flow-token',
      },
    });
    const statusBody = await statusResponse.json();

    assert.equal(statusResponse.status, 200);
    assert.equal(statusBody.request.imagePath, undefined);
    assert.equal(statusBody.result.videos.length, 1);
    assert.equal(statusBody.result.videos[0].url, `/v1/flow/jobs/${job.id}/files/generated-video-1.mp4`);
    assert.deepEqual(statusBody.result.downloadedVideos, statusBody.result.videos);
    assert.deepEqual(statusBody.result.output, statusBody.result.videos);

    const latestResponse = await fetch(`${app.baseUrl}/v1/flow/jobs?limit=1`, {
      headers: {
        Authorization: 'Bearer flow-token',
      },
    });
    const latestBody = await latestResponse.json();

    assert.equal(latestResponse.status, 200);
    assert.equal(latestBody.object, 'list');
    assert.equal(latestBody.data.length, 1);
    assert.equal(latestBody.data[0].id, job.id);

    const listResponse = await fetch(`${app.baseUrl}/v1/flow/jobs/${job.id}/files`, {
      headers: {
        Authorization: 'Bearer flow-token',
      },
    });
    const listBody = await listResponse.json();

    assert.equal(listResponse.status, 200);
    assert.equal(listBody.object, 'list');
    assert.equal(listBody.data.length, 1);
    assert.equal(listBody.data[0].object, 'flow.generation.video');
    assert.equal(listBody.data[0].name, 'generated-video-1.mp4');
    assert.equal(listBody.data[0].contentType, 'video/mp4');
    assert.equal(listBody.data[0].sizeBytes, Buffer.byteLength('video bytes'));
    assert.equal(listBody.data[0].url, `/v1/flow/jobs/${job.id}/files/generated-video-1.mp4`);

    const fileResponse = await fetch(`${app.baseUrl}${listBody.data[0].url}`, {
      headers: {
        Authorization: 'Bearer flow-token',
      },
    });
    const fileBody = Buffer.from(await fileResponse.arrayBuffer()).toString('utf8');

    assert.equal(fileResponse.status, 200);
    assert.equal(fileResponse.headers.get('content-type'), 'video/mp4');
    assert.equal(fileBody, 'video bytes');

    const headResponse = await fetch(`${app.baseUrl}${listBody.data[0].url}`, {
      method: 'HEAD',
      headers: {
        Authorization: 'Bearer flow-token',
      },
    });

    assert.equal(headResponse.status, 200);
    assert.equal(headResponse.headers.get('content-type'), 'video/mp4');
    assert.equal(headResponse.headers.get('content-length'), String(Buffer.byteLength('video bytes')));
  } finally {
    await app.close();
    await fs.rm(outputDir, { recursive: true, force: true });
  }
});

test('Flow proxy exposes provider failure details at top level for consumers', async () => {
  const { createFlowProxyHandler, createInMemoryFlowJobStore } = await loadFlowProxyModule();

  assert.equal(typeof createFlowProxyHandler, 'function');

  const jobStore = createInMemoryFlowJobStore();
  const job = jobStore.create({
    imagePath: 'C:/tmp/product.jpg',
    prompt: 'kid riding a toy quad bike',
    model: 'Omni Flash',
    duration: '10s',
  });
  jobStore.update(job.id, {
    status: 'failed',
    error: {
      code: 'FLOW_POLICY_VIOLATION',
      message: 'Flow generation failed: This prompt might violate our policies about generating harmful content. Please try a different prompt or send feedback.',
    },
  });

  const app = await listen(createFlowProxyHandler({
    jobStore,
    authToken: 'flow-token',
  }));

  try {
    const response = await fetch(`${app.baseUrl}/v1/flow/jobs/${job.id}`, {
      headers: {
        Authorization: 'Bearer flow-token',
      },
    });
    const body = await response.json();

    assert.equal(response.status, 200);
    assert.equal(body.status, 'failed');
    assert.equal(body.error.code, 'FLOW_POLICY_VIOLATION');
    assert.equal(body.error.retryable, false);
    assert.equal(body.error.provider, 'google_flow');
    assert.equal(body.error.message, 'Generation failed: This prompt might violate our policies about generating harmful content. Please try a different prompt or send feedback.');
    assert.doesNotMatch(body.error.message, /\bflow\b/i);
    assert.equal(body.failureCode, 'FLOW_POLICY_VIOLATION');
    assert.equal(body.failureMessage, body.error.message);
    assert.doesNotMatch(body.failureMessage, /\bflow\b/i);
    assert.deepEqual(body.failure, {
      code: 'FLOW_POLICY_VIOLATION',
      message: body.error.message,
      retryable: false,
      provider: 'google_flow',
    });
    assert.doesNotMatch(body.failure.message, /\bflow\b/i);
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

test('Flow proxy rejects unsupported duration choices before creating a job', async () => {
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
        duration: '12s',
      }),
    });
    const body = await response.json();

    assert.equal(response.status, 400);
    assert.equal(body.error.code, 'INVALID_DURATION');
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
