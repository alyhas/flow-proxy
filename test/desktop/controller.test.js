import test from 'node:test';
import assert from 'node:assert/strict';

async function loadControllerModule() {
  try {
    return await import('../../frontend/desktop/controller.js');
  } catch (error) {
    if (error.code === 'ERR_MODULE_NOT_FOUND') {
      return {};
    }

    throw error;
  }
}

test('desktop controller exposes structured channels and dashboard summary', async () => {
  const { createDesktopController, DESKTOP_CHANNELS } = await loadControllerModule();

  assert.equal(typeof createDesktopController, 'function', 'createDesktopController should be exported');
  assert.ok(Array.isArray(DESKTOP_CHANNELS), 'DESKTOP_CHANNELS should be exported');
  assert.ok(DESKTOP_CHANNELS.includes('proxy.start'));
  assert.ok(DESKTOP_CHANNELS.includes('settings.get'));
  assert.ok(DESKTOP_CHANNELS.includes('jobs.openFolder'));
  assert.ok(DESKTOP_CHANNELS.includes('proxy.resetWarmSession'));

  const controller = createDesktopController({
    settingsStore: {
      async getMasked() {
        return {
          proxy: {
            defaultAccountAlias: 'local-smoke',
          },
        };
      },
      async get() {
        return {
          proxy: {
            defaultAccountAlias: 'local-smoke',
          },
        };
      },
      async update(input) {
        return input;
      },
      async validate(input) {
        return input;
      },
    },
    proxyService: {
      async status() {
        return {
          running: true,
          health: { status: 'ok' },
          runtimeMode: 'headless',
          headless: true,
          warmSessionsEnabled: true,
          warmSessionIdleTtlMs: 1800000,
          warmSession: {
            enabled: true,
            active: true,
            state: 'ready',
            defaultAccountAlias: 'local-smoke',
            lastResetAt: '2026-04-01T08:00:00.000Z',
            lastResetReason: 'manual reset',
          },
        };
      },
      async start() {
        return { running: true };
      },
      async stop() {
        return { running: false };
      },
      async resetWarmSession(reason) {
        return { running: true, reason };
      },
    },
    tunnelService: {
      async status() {
        return { running: false, hostname: 'api.ycjgt.com' };
      },
      async login() {
        return { authorized: true };
      },
      async setup() {
        return { hostname: 'api.ycjgt.com' };
      },
      async start() {
        return { running: true };
      },
      async stop() {
        return { running: false };
      },
    },
    accountsService: {
      async list() {
        return [{ alias: 'local-smoke' }];
      },
      async add(alias) {
        return { alias };
      },
      async remove(alias) {
        return { alias };
      },
    },
    jobsService: {
      async list() {
        return [
          { id: 'job-1', status: 'running' },
          { id: 'job-2', status: 'failed' },
        ];
      },
      async get(jobId) {
        return { id: jobId };
      },
      async openLog(jobId) {
        return { jobId, opened: 'log' };
      },
      async openOutput(jobId) {
        return { jobId, opened: 'output' };
      },
      async openFolder(jobId) {
        return { jobId, opened: 'folder' };
      },
    },
  });

  const dashboard = await controller.dashboard.get();
  const appStatus = await controller.app.status();

  assert.equal(dashboard.defaultAccount.alias, 'local-smoke');
  assert.equal(dashboard.jobs.activeCount, 1);
  assert.equal(dashboard.jobs.failedCount, 1);
  assert.equal(dashboard.proxy.running, true);
  assert.equal(dashboard.tunnel.hostname, 'api.ycjgt.com');
  assert.equal(dashboard.proxy.runtimeMode, 'headless');
  assert.equal(dashboard.proxy.warmSessionsEnabled, true);
  assert.equal(dashboard.proxy.warmSession.state, 'ready');
  assert.equal(appStatus.bridgeLabel, 'Connected');
  assert.equal(appStatus.runtime.apiUrl, 'http://127.0.0.1:8787');
  assert.equal(appStatus.runtime.automationMode, 'manual');
  assert.equal(appStatus.runtime.isLiveAutomation, false);
  assert.equal(appStatus.runtime.runtimeMode, 'headless');
  assert.equal(appStatus.runtime.warmSessionsEnabled, true);
  assert.equal(appStatus.runtime.warmSession.state, 'ready');
});
