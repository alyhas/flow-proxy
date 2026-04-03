import test from 'node:test';
import assert from 'node:assert/strict';

async function loadViewModelModule() {
  try {
    return await import('../../frontend/desktop/renderer/view-model.js');
  } catch (error) {
    if (error.code === 'ERR_MODULE_NOT_FOUND') {
      return {};
    }

    throw error;
  }
}

test('view model filters jobs by status and sorts newest first', async () => {
  const { filterJobsForView } = await loadViewModelModule();

  assert.equal(typeof filterJobsForView, 'function', 'filterJobsForView should be exported');

  const jobs = [
    { id: 'job-1', status: 'failed', updatedAt: '2026-04-01T08:00:00.000Z' },
    { id: 'job-2', status: 'running', updatedAt: '2026-04-01T09:00:00.000Z' },
    { id: 'job-3', status: 'succeeded', updatedAt: '2026-04-01T07:00:00.000Z' },
  ];

  assert.deepEqual(
    filterJobsForView(jobs, 'running').map((job) => job.id),
    ['job-2'],
  );
  assert.deepEqual(
    filterJobsForView(jobs, 'all').map((job) => job.id),
    ['job-2', 'job-1', 'job-3'],
  );
});

test('view model builds a compact dashboard summary for renderer cards', async () => {
  const { buildDashboardViewModel } = await loadViewModelModule();

  assert.equal(typeof buildDashboardViewModel, 'function', 'buildDashboardViewModel should be exported');

  const model = buildDashboardViewModel({
    proxy: { running: true, health: { status: 'ok' } },
    tunnel: { running: false, hostname: 'api.ycjgt.com' },
    accounts: [{ alias: 'local-smoke' }],
    jobs: [
      { status: 'running' },
      { status: 'running' },
      { status: 'failed' },
    ],
    settings: {
      proxy: {
        defaultAccountAlias: 'local-smoke',
      },
    },
  });

  assert.equal(model.proxy.label, 'Online');
  assert.equal(model.tunnel.label, 'Idle');
  assert.equal(model.defaultAccount.label, 'local-smoke');
  assert.equal(model.activeJobs.value, '2');
  assert.equal(model.failedJobs.value, '1');
  assert.equal(model.proxy.note.includes('ok at 127.0.0.1:8787'), true);
  assert.equal(model.proxy.note.includes('[object Object]'), false);
  assert.equal(model.proxy.note.includes('headless'), true);
  assert.equal(model.proxy.note.includes('warm'), true);
});

test('job summary uses readable ASCII separators and media metadata', async () => {
  const { buildJobSummary } = await loadViewModelModule();

  assert.equal(typeof buildJobSummary, 'function', 'buildJobSummary should be exported');

  const summary = buildJobSummary({
    id: 'job-1',
    mode: 'text-to-video',
    status: 'running',
    updatedAt: '2026-04-01T09:00:00.000Z',
    input: {
      prompt: 'slow camera drift through a silk showroom',
      ratio: '9:16',
      duration: '6',
      quality: '480p',
    },
  });

  assert.match(summary.subtitle, /text-to-video/);
  assert.match(summary.subtitle, /9:16 \| 6s \| 480p/);
  assert.equal(summary.subtitle.includes('Â·'), false);
  assert.equal(summary.subtitle.includes('â€”'), false);
  assert.equal(summary.timing.totalLabel, 'n/a');
});

test('job timing summary formats duration breakdowns', async () => {
  const { buildJobTimingSummary, formatDurationMs } = await loadViewModelModule();

  assert.equal(typeof buildJobTimingSummary, 'function', 'buildJobTimingSummary should be exported');
  assert.equal(typeof formatDurationMs, 'function', 'formatDurationMs should be exported');

  assert.equal(formatDurationMs(999), '999ms');
  assert.equal(formatDurationMs(1200), '1.2s');
  assert.equal(formatDurationMs(61000), '1m 01s');

  const timing = buildJobTimingSummary({
    createdAt: '2026-04-01T08:00:00.000Z',
    updatedAt: '2026-04-01T08:01:00.000Z',
    timing: {
      setupMs: 15000,
      generationMs: 40000,
      postProcessMs: 5000,
      totalMs: 60000,
    },
  });

  assert.equal(timing.available, true);
  assert.equal(timing.totalLabel, '1m 00s');
  assert.deepEqual(
    timing.rows.map((row) => row.value),
    ['15s', '40s', '5.0s', '1m 00s'],
  );
});
