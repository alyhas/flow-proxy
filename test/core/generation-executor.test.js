import test from 'node:test';
import assert from 'node:assert/strict';

import { createGenerationExecutor } from '../../src/core/generation-executor.js';

function createInMemoryJobStore(initialJob) {
  let record = structuredClone(initialJob);

  return {
    async get() {
      return structuredClone(record);
    },
    async update(jobId, patch) {
      record = {
        ...record,
        ...patch,
        timing: patch.timing ?? record.timing,
      };
      return structuredClone(record);
    },
    snapshot() {
      return structuredClone(record);
    },
  };
}

test('generation executor records timing milestones and reuses the session manager contract', async () => {
  const releaseCalls = [];
  let recordTiming = async () => {};
  const session = {
    logFilePath: 'D:/tmp/run.log',
  };

  const sessionManager = {
    getRuntimeStatus() {
      return {
        enabled: true,
        idleTtlMs: 1000,
        sessions: [],
      };
    },
    async acquire(payload) {
      recordTiming = payload.onTiming;
      return {
        session,
        async release({ reason }) {
          releaseCalls.push(reason);
        },
      };
    },
    async resetSession() {},
    async evictIdleSessions() {},
    async closeAll() {},
  };

  const jobStore = createInMemoryJobStore({
    jobId: 'api_test_latency',
    status: 'PENDING',
    stage: 'preparing',
    timing: {
      queuedAt: '2026-04-01T00:00:00.000Z',
    },
  });

  const timestamps = [
    '2026-04-01T00:00:01.000Z',
    '2026-04-01T00:00:02.000Z',
    '2026-04-01T00:00:03.000Z',
    '2026-04-01T00:00:09.000Z',
  ];

  const executor = createGenerationExecutor({
    sessionManager,
    now: () => new Date(timestamps.shift()),
    accountManager: {
      async accountExists() {
        return true;
      },
      async updateLastUsed() {},
    },
    createController({ onStage }) {
      return {
        async run() {
          await onStage('generating');
          await recordTiming('submittedAt', '2026-04-01T00:00:04.000Z');
          await recordTiming('generationStartedAt', '2026-04-01T00:00:05.000Z');
          await recordTiming('generationReadyAt', '2026-04-01T00:00:07.000Z');
          await recordTiming('downloadStartedAt', '2026-04-01T00:00:08.000Z');

          return {
            downloadDir: 'D:/tmp/downloads/api_test_latency',
            files: ['D:/tmp/downloads/api_test_latency/result.mp4'],
          };
        },
      };
    },
  });

  await executor.execute({
    jobId: 'api_test_latency',
    request: {
      mode: 'text-to-video',
      model: 'grok-imagine-video',
      prompt: 'slow cinematic push',
      accountAlias: 'demo',
    },
    jobStore,
    settings: {
      defaultAccountAlias: 'demo',
      outputRetentionHours: 24,
    },
    admission: {
      async acquire() {
        return async () => {};
      },
    },
  });

  const finalRecord = jobStore.snapshot();
  assert.equal(finalRecord.status, 'COMPLETED');
  assert.equal(finalRecord.logFilePath, 'D:/tmp/run.log');
  assert.deepEqual(finalRecord.timing, {
    queuedAt: '2026-04-01T00:00:00.000Z',
    startedAt: '2026-04-01T00:00:01.000Z',
    sourceReadyAt: '2026-04-01T00:00:02.000Z',
    sessionReadyAt: '2026-04-01T00:00:03.000Z',
    submittedAt: '2026-04-01T00:00:04.000Z',
    generationStartedAt: '2026-04-01T00:00:05.000Z',
    generationReadyAt: '2026-04-01T00:00:07.000Z',
    downloadStartedAt: '2026-04-01T00:00:08.000Z',
    completedAt: '2026-04-01T00:00:09.000Z',
  });
  assert.deepEqual(releaseCalls, ['completed']);
});
