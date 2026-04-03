import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

async function loadOutputJanitorModule() {
  try {
    return await import('../../src/api/output-janitor.js');
  } catch (error) {
    if (error.code === 'ERR_MODULE_NOT_FOUND') {
      return {};
    }

    throw error;
  }
}

test('sweepExpiredGenerationOutputs removes expired output directories and clears downloadDir', async () => {
  const { sweepExpiredGenerationOutputs } = await loadOutputJanitorModule();

  assert.equal(typeof sweepExpiredGenerationOutputs, 'function', 'sweepExpiredGenerationOutputs should be exported');

  const downloadDir = await fs.mkdtemp(path.join(os.tmpdir(), 'grok-expired-output-'));
  await fs.writeFile(path.join(downloadDir, 'result.mp4'), 'video');

  const updates = [];
  const jobStore = {
    async list() {
      return [
        {
          jobId: 'api_old',
          jobType: 'generation',
          status: 'COMPLETED',
          downloadDir,
          expiresAt: '2026-03-30T00:00:00.000Z',
        },
        {
          jobId: 'api_live',
          jobType: 'generation',
          status: 'COMPLETED',
          downloadDir: path.join(downloadDir, 'missing'),
          expiresAt: '2026-04-02T00:00:00.000Z',
        },
      ];
    },
    async update(jobId, patch) {
      updates.push({ jobId, patch });
    },
  };

  const result = await sweepExpiredGenerationOutputs({
    jobStore,
    now: new Date('2026-04-01T12:00:00.000Z'),
  });

  assert.equal(result.cleaned, 1);
  await assert.rejects(() => fs.access(downloadDir), /ENOENT/);
  assert.deepEqual(updates, [
    {
      jobId: 'api_old',
      patch: {
        downloadDir: null,
      },
    },
  ]);
});
