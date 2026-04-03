import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  createJobStore,
  serializeJobRecord,
} from '../../src/api/job-store.js';

test('job store saves and reloads job records', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'grok-job-store-'));
  const store = createJobStore({ dataDir: dir });

  const job = await store.create({
    jobType: 'generation',
    mode: 'text-to-image',
    stage: 'preparing',
    accountAlias: 'demo',
    request: { prompt: 'x' },
    expiresAt: '2026-04-02T00:00:00.000Z',
  });

  const loaded = await store.get(job.jobId);
  assert.equal(loaded.jobId, job.jobId);
  assert.equal(loaded.accountAlias, 'demo');
  assert.equal(loaded.status, 'PENDING');
  assert.equal(loaded.jobType, 'generation');
  assert.equal(loaded.mode, 'text-to-image');
  assert.equal(loaded.stage, 'preparing');
  assert.equal(loaded.expiresAt, '2026-04-02T00:00:00.000Z');

  const storedPath = path.join(dir, 'jobs', `${job.jobId}.json`);
  const storedRecord = JSON.parse(await fs.readFile(storedPath, 'utf-8'));
  assert.equal(storedRecord.jobId, job.jobId);
});

test('job store updates persisted fields and lists jobs', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'grok-job-store-'));
  const store = createJobStore({ dataDir: dir });

  const firstJob = await store.create({
    jobType: 'run',
    accountAlias: 'acct-a',
    request: { prompt: 'first' },
  });
  const secondJob = await store.create({
    jobType: 'max-extend',
    accountAlias: 'acct-b',
    request: { prompt: 'second' },
  });

  const updated = await store.update(secondJob.jobId, {
    status: 'COMPLETED',
    stage: null,
    parallelUsed: 2,
    runnerJobName: 'second-job',
    logFilePath: 'D:/logs/second.log',
    downloadDir: 'D:/downloads/second-job',
    output: [
      {
        name: 'result.mp4',
        url: '/v1/jobs/second-job/files/result.mp4',
      },
    ],
    summary: { successful: 1 },
    error: {
      code: 'job_failed',
      message: 'boom',
    },
    expiresAt: '2026-04-02T00:00:00.000Z',
  });

  assert.equal(updated.status, 'COMPLETED');
  assert.equal(updated.stage, null);
  assert.equal(updated.parallelUsed, 2);
  assert.equal(updated.runnerJobName, 'second-job');
  assert.deepEqual(updated.output, [
    {
      name: 'result.mp4',
      url: '/v1/jobs/second-job/files/result.mp4',
    },
  ]);
  assert.deepEqual(updated.summary, { successful: 1 });
  assert.deepEqual(updated.error, {
    code: 'job_failed',
    message: 'boom',
  });
  assert.equal(updated.expiresAt, '2026-04-02T00:00:00.000Z');

  const listedJobs = await store.list();
  assert.equal(listedJobs.length, 2);
  assert.equal(listedJobs[0].jobId, secondJob.jobId);
  assert.equal(listedJobs[1].jobId, firstJob.jobId);
});

test('serializeJobRecord returns safe artifact URLs without raw filesystem paths', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'grok-job-store-'));
  const store = createJobStore({ dataDir: dir });

  const job = await store.create({
    jobType: 'run',
    accountAlias: 'demo',
    request: { prompt: 'x' },
  });

  const updated = await store.update(job.jobId, {
    logFilePath: 'D:/logs/demo.log',
    downloadDir: 'D:/downloads/demo',
    expiresAt: '2026-04-02T00:00:00.000Z',
  });

  const serialized = serializeJobRecord(updated);
  assert.equal(serialized.artifacts.logUrl, `/v1/jobs/${job.jobId}/log`);
  assert.equal(serialized.artifacts.filesUrl, `/v1/jobs/${job.jobId}/files`);
  assert.equal(serialized.expiresAt, '2026-04-02T00:00:00.000Z');
  assert.equal('logFilePath' in serialized, false);
  assert.equal('downloadDir' in serialized, false);
});

test('job store rejects invalid job ids', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'grok-job-store-'));
  const store = createJobStore({ dataDir: dir });

  await assert.rejects(() => store.get('../escape'), /invalid job id/i);
});

test('job store defaults to the project api-data directory when no dataDir is provided', () => {
  assert.doesNotThrow(() => createJobStore());
});
