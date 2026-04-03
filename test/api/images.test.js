import test from 'node:test';
import assert from 'node:assert/strict';

async function loadGenerationsModule() {
  try {
    return await import('../../src/api/generations.js');
  } catch (error) {
    if (error.code === 'ERR_MODULE_NOT_FOUND') {
      return {};
    }

    throw error;
  }
}

const settings = {
  defaultAccountAlias: 'demo-account',
};

test('normalizeTextToImageRequest validates prompt and optional ratio', async () => {
  const { normalizeTextToImageRequest } = await loadGenerationsModule();

  assert.equal(typeof normalizeTextToImageRequest, 'function', 'normalizeTextToImageRequest should be exported');

  const result = normalizeTextToImageRequest({
    model: 'grok-imagine-image',
    input: {
      prompt: 'misty mountain range at sunrise',
      ratio: '1:1',
    },
  }, settings);

  assert.deepEqual(result, {
    mode: 'text-to-image',
    model: 'grok-imagine-image',
    prompt: 'misty mountain range at sunrise',
    ratio: '1:1',
    accountAlias: 'demo-account',
  });

  assert.throws(() => normalizeTextToImageRequest({
    model: 'grok-imagine-image',
    input: {
      prompt: '   ',
    },
  }, settings), /prompt/i);
});

test('normalizeTextToVideoRequest defaults duration and quality', async () => {
  const { normalizeTextToVideoRequest } = await loadGenerationsModule();

  assert.equal(typeof normalizeTextToVideoRequest, 'function', 'normalizeTextToVideoRequest should be exported');

  const result = normalizeTextToVideoRequest({
    model: 'grok-imagine-video',
    input: {
      prompt: 'slow dolly push through neon alley',
    },
  }, settings);

  assert.deepEqual(result, {
    mode: 'text-to-video',
    model: 'grok-imagine-video',
    prompt: 'slow dolly push through neon alley',
    ratio: null,
    duration: 10,
    quality: '720p',
    accountAlias: 'demo-account',
  });

  assert.throws(() => normalizeTextToVideoRequest({
    model: 'grok-imagine-video',
    input: {
      prompt: 'slow dolly push through neon alley',
      duration: '12',
    },
  }, settings), /duration/i);
});

test('normalizeImageEditRequest accepts image_url inputs and rejects missing sources', async () => {
  const { normalizeImageEditRequest } = await loadGenerationsModule();

  assert.equal(typeof normalizeImageEditRequest, 'function', 'normalizeImageEditRequest should be exported');

  const result = normalizeImageEditRequest({
    model: 'grok-imagine-image',
    input: {
      prompt: 'turn this into watercolor',
      image_url: 'https://example.com/source.png',
      ratio: '9:16',
    },
  }, settings);

  assert.deepEqual(result, {
    mode: 'image-to-image',
    model: 'grok-imagine-image',
    prompt: 'turn this into watercolor',
    ratio: '9:16',
    accountAlias: 'demo-account',
    source: {
      type: 'image_url',
      imageUrl: 'https://example.com/source.png',
    },
  });

  assert.throws(() => normalizeImageEditRequest({
    model: 'grok-imagine-image',
    input: {
      prompt: 'turn this into watercolor',
    },
  }, settings), /image/i);
});

test('normalizeVideoFromImageRequest accepts uploaded sources and enforces supported content types', async () => {
  const { normalizeVideoFromImageRequest } = await loadGenerationsModule();

  assert.equal(typeof normalizeVideoFromImageRequest, 'function', 'normalizeVideoFromImageRequest should be exported');

  const result = normalizeVideoFromImageRequest({
    model: 'grok-imagine-video',
    input: {
      prompt: 'gentle breeze moves the hair',
      ratio: '9:16',
      duration: '6',
      quality: '480p',
    },
  }, settings, {
    uploadedSource: {
      filePath: 'D:/temp/source.png',
      contentType: 'image/png',
      originalFilename: 'source.png',
    },
  });

  assert.deepEqual(result, {
    mode: 'image-to-video',
    model: 'grok-imagine-video',
    prompt: 'gentle breeze moves the hair',
    ratio: '9:16',
    duration: 6,
    quality: '480p',
    accountAlias: 'demo-account',
    source: {
      type: 'upload',
      filePath: 'D:/temp/source.png',
      contentType: 'image/png',
      originalFilename: 'source.png',
    },
  });

  assert.throws(() => normalizeVideoFromImageRequest({
    model: 'grok-imagine-video',
    input: {
      prompt: 'gentle breeze moves the hair',
      image_url: 'https://example.com/source.png',
    },
  }, settings, {
    uploadedSource: {
      filePath: 'D:/temp/source.gif',
      contentType: 'image/gif',
      originalFilename: 'source.gif',
    },
  }), /content type/i);
});

test('serializeGenerationJob returns the shared async polling envelope', async () => {
  const { serializeGenerationJob } = await loadGenerationsModule();

  assert.equal(typeof serializeGenerationJob, 'function', 'serializeGenerationJob should be exported');

  const result = serializeGenerationJob({
    jobId: 'api_123',
    jobType: 'generation',
    mode: 'text-to-video',
    status: 'IN_PROGRESS',
    stage: 'generating',
    createdAt: '2026-04-01T00:00:00.000Z',
    request: {
      model: 'grok-imagine-video',
      input: {
        prompt: 'slow dolly push through neon alley',
        ratio: '9:16',
        duration: '10',
        quality: '720p',
      },
    },
    summary: {
      successful: 0,
      failed: 0,
      remaining: 1,
      totalOutputs: 1,
    },
  }, {
    pollUrl: '/v1/jobs/api_123',
    output: [],
  });

  assert.deepEqual(result, {
    id: 'api_123',
    object: 'generation_job',
    mode: 'text-to-video',
    created: 1775001600,
    status: 'running',
    stage: 'generating',
    model: 'grok-imagine-video',
    input: {
      prompt: 'slow dolly push through neon alley',
      ratio: '9:16',
      duration: '10',
      quality: '720p',
    },
    progress: {
      completed: 0,
      failed: 0,
      remaining: 1,
      percent: null,
    },
    output: [],
    error: null,
    poll_url: '/v1/jobs/api_123',
  });
});

test('serializeGenerationJob maps rate-limit failures and terminal output', async () => {
  const { serializeGenerationJob } = await loadGenerationsModule();

  const result = serializeGenerationJob({
    jobId: 'api_456',
    jobType: 'generation',
    mode: 'image-to-image',
    status: 'STOPPED_RATE_LIMIT',
    stage: 'generating',
    createdAt: '2026-04-01T00:00:00.000Z',
    request: {
      model: 'grok-imagine-image',
      input: {
        prompt: 'turn this into watercolor',
        image_url: 'https://example.com/source.png',
      },
    },
    summary: {
      successful: 0,
      failed: 1,
      remaining: 0,
      totalOutputs: 1,
    },
    error: {
      code: 'rate_limited',
      message: 'Rate limit detected',
    },
  }, {
    pollUrl: '/v1/jobs/api_456',
    output: [
      { name: 'result.png', url: '/v1/jobs/api_456/files/result.png' },
    ],
  });

  assert.equal(result.status, 'failed');
  assert.equal(result.stage, null);
  assert.deepEqual(result.error, {
    code: 'rate_limited',
    message: 'Rate limit detected',
  });
  assert.equal(result.progress.failed, 1);
  assert.equal(result.output[0].url, '/v1/jobs/api_456/files/result.png');
});

test('serializeGenerationJob includes optional timing timestamps and durations', async () => {
  const { serializeGenerationJob } = await loadGenerationsModule();

  const result = serializeGenerationJob({
    jobId: 'api_timing',
    jobType: 'generation',
    mode: 'image-to-video',
    status: 'COMPLETED',
    stage: null,
    createdAt: '2026-04-01T00:00:00.000Z',
    request: {
      model: 'grok-imagine-video',
      input: {
        prompt: 'gentle breeze moves the dress fabric',
        duration: '6',
        quality: '480p',
        image_source: 'upload',
      },
    },
    summary: {
      successful: 1,
      failed: 0,
      remaining: 0,
      totalOutputs: 1,
    },
    timing: {
      queuedAt: '2026-04-01T00:00:00.000Z',
      startedAt: '2026-04-01T00:00:01.000Z',
      sourceReadyAt: '2026-04-01T00:00:02.000Z',
      sessionReadyAt: '2026-04-01T00:00:08.000Z',
      submittedAt: '2026-04-01T00:00:10.000Z',
      generationStartedAt: '2026-04-01T00:00:20.000Z',
      generationReadyAt: '2026-04-01T00:00:40.000Z',
      downloadStartedAt: '2026-04-01T00:00:41.000Z',
      completedAt: '2026-04-01T00:00:43.000Z',
    },
  }, {
    pollUrl: '/v1/jobs/api_timing',
    output: [
      { name: 'result.mp4', url: '/v1/jobs/api_timing/files/result.mp4' },
    ],
  });

  assert.deepEqual(result.timing, {
    queued_at: '2026-04-01T00:00:00.000Z',
    started_at: '2026-04-01T00:00:01.000Z',
    source_ready_at: '2026-04-01T00:00:02.000Z',
    session_ready_at: '2026-04-01T00:00:08.000Z',
    submitted_at: '2026-04-01T00:00:10.000Z',
    generation_started_at: '2026-04-01T00:00:20.000Z',
    generation_ready_at: '2026-04-01T00:00:40.000Z',
    download_started_at: '2026-04-01T00:00:41.000Z',
    completed_at: '2026-04-01T00:00:43.000Z',
    setup_ms: 19000,
    generation_ms: 20000,
    post_process_ms: 3000,
    total_ms: 43000,
  });
});
