import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

async function loadJobsServiceModule() {
  try {
    return await import('../../frontend/desktop/jobs-service.js');
  } catch (error) {
    if (error.code === 'ERR_MODULE_NOT_FOUND') {
      return {};
    }

    throw error;
  }
}

test('desktop jobs service derives timing from the run log and exposes output files', async () => {
  const { createJobsService } = await loadJobsServiceModule();

  assert.equal(typeof createJobsService, 'function', 'createJobsService should be exported');

  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'grok-desktop-jobs-'));
  const dataDir = path.join(rootDir, 'api-data');
  const downloadDir = path.join(dataDir, 'downloads', 'job-1');
  const logDir = path.join(rootDir, 'logs', 'runs');
  await fs.mkdir(downloadDir, { recursive: true });
  await fs.mkdir(logDir, { recursive: true });

  await fs.writeFile(
    path.join(downloadDir, 'result.mp4'),
    'fake-video',
    'utf8',
  );
  await fs.writeFile(
    path.join(logDir, 'job-1.log'),
    [
      '[2026-04-01 19:57:31] INFO: [Attempt 1] Generation started: 1%',
      '[2026-04-01 19:57:53] SUCCESS: [Attempt 1] Video ready and verified',
    ].join('\n'),
    'utf8',
  );

  await fs.mkdir(path.join(dataDir, 'jobs'), { recursive: true });
  await fs.writeFile(path.join(dataDir, 'jobs', 'job-1.json'), JSON.stringify({
    jobId: 'job-1',
    jobType: 'generation',
    mode: 'text-to-video',
    status: 'COMPLETED',
    stage: 'finished',
    accountAlias: 'local-smoke',
    request: {
      input: {
        prompt: 'simple motion',
        ratio: '9:16',
        duration: '6',
        quality: '480p',
      },
    },
    parallelUsed: 1,
    runnerJobName: 'runner-job-1',
    logFilePath: path.join(logDir, 'job-1.log'),
    downloadDir,
    summary: {
      successful: 1,
      failed: 0,
      remaining: 0,
      totalOutputs: 1,
    },
    createdAt: '2026-04-01T15:57:00.000Z',
    updatedAt: '2026-04-01T15:58:00.000Z',
  }, null, 2), 'utf8');

  const service = createJobsService({
    settingsStore: {
      async get() {
        return {
          proxy: {
            dataDir,
          },
        };
      },
    },
    openPath: async () => 'opened',
  });

  const jobs = await service.list();
  const job = jobs[0];

  assert.equal(job.id, 'job-1');
  assert.equal(job.timing.totalMs, 60000);
  assert.equal(job.timing.setupMs, 31000);
  assert.equal(job.timing.generationMs, 22000);
  assert.equal(job.timing.postProcessMs, 7000);
  assert.equal(job.output[0].name, 'result.mp4');
  assert.match(job.output[0].url, /\/v1\/jobs\/job-1\/files\/result\.mp4$/);
});

test('desktop jobs service marks long-stale active jobs as failed for the operator UI', async () => {
  const { createJobsService } = await loadJobsServiceModule();

  assert.equal(typeof createJobsService, 'function', 'createJobsService should be exported');

  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'grok-desktop-jobs-stale-'));
  const dataDir = path.join(rootDir, 'api-data');
  await fs.mkdir(path.join(dataDir, 'jobs'), { recursive: true });

  await fs.writeFile(path.join(dataDir, 'jobs', 'job-stale.json'), JSON.stringify({
    jobId: 'job-stale',
    jobType: 'generation',
    mode: 'text-to-image',
    status: 'IN_PROGRESS',
    stage: 'generating',
    accountAlias: 'local-smoke',
    request: {
      input: {
        prompt: 'apple on a table',
      },
    },
    summary: {},
    createdAt: '2026-04-01T04:24:43.070Z',
    updatedAt: '2026-04-01T04:25:11.156Z',
  }, null, 2), 'utf8');

  const service = createJobsService({
    settingsStore: {
      async get() {
        return {
          proxy: {
            dataDir,
          },
        };
      },
    },
    openPath: async () => 'opened',
  });

  const [job] = await service.list();

  assert.equal(job.id, 'job-stale');
  assert.equal(job.status, 'failed');
  assert.equal(job.stage, 'stale');
  assert.equal(job.error.code, 'stale_job');
  assert.match(job.error.message, /stopped updating/i);
});
