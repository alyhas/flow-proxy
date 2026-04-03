import test from 'node:test';
import assert from 'node:assert/strict';

async function loadRuntimeModule() {
  try {
    return await import('../../frontend/desktop/renderer/runtime.js');
  } catch (error) {
    if (error.code === 'ERR_MODULE_NOT_FOUND') {
      return {};
    }

    throw error;
  }
}

test('desktop runtime keeps real empty live accounts and jobs instead of demo fallback', async () => {
  const { createDesktopRuntime } = await loadRuntimeModule();

  assert.equal(typeof createDesktopRuntime, 'function', 'createDesktopRuntime should be exported');

  const originalWindow = globalThis.window;
  globalThis.window = {
    grokDesktop: {
      proxy: {
        async status() {
          return { running: true, host: '127.0.0.1', port: 8787, health: { status: 'ok' } };
        },
      },
      tunnel: {
        async status() {
          return { running: false, hostname: 'api.ycjgt.com' };
        },
      },
      accounts: {
        async list() {
          return [];
        },
      },
      jobs: {
        async list() {
          return [];
        },
      },
      settings: {
        async get() {
          return {
            proxy: {
              defaultAccountAlias: 'local-smoke',
            },
          };
        },
      },
      app: {
        async status() {
          return {
            bridgeLabel: 'Connected',
            runtime: {
              apiUrl: 'http://127.0.0.1:8787',
            },
          };
        },
      },
    },
  };

  try {
    const runtime = createDesktopRuntime();
    const snapshot = await runtime.readSnapshot();

    assert.equal(snapshot.connected, true);
    assert.deepEqual(snapshot.accounts, []);
    assert.deepEqual(snapshot.jobs, []);
  } finally {
    globalThis.window = originalWindow;
  }
});

test('desktop runtime tolerates partial refresh failures and still returns live snapshot data', async () => {
  const { createDesktopRuntime } = await loadRuntimeModule();

  assert.equal(typeof createDesktopRuntime, 'function', 'createDesktopRuntime should be exported');

  const originalWindow = globalThis.window;
  globalThis.window = {
    grokDesktop: {
      proxy: {
        async status() {
          return { running: true, host: '127.0.0.1', port: 8787, health: { status: 'ok' } };
        },
      },
      tunnel: {
        async status() {
          throw new Error('tunnel offline');
        },
      },
      accounts: {
        async list() {
          return [{ alias: 'local-smoke' }];
        },
      },
      jobs: {
        async list() {
          return [{ id: 'job-1', status: 'running' }];
        },
        async get({ jobId }) {
          return { id: jobId, status: 'running' };
        },
      },
      settings: {
        async get() {
          return {
            proxy: {
              defaultAccountAlias: 'local-smoke',
            },
          };
        },
      },
      app: {
        async status() {
          return {
            bridgeLabel: 'Connected',
            runtime: {
              apiUrl: 'http://127.0.0.1:8787',
            },
          };
        },
      },
    },
  };

  try {
    const runtime = createDesktopRuntime();
    const snapshot = await runtime.readSnapshot();

    assert.equal(snapshot.connected, true);
    assert.equal(snapshot.proxy.running, true);
    assert.deepEqual(snapshot.accounts, [{ alias: 'local-smoke' }]);
    assert.deepEqual(snapshot.jobs, [{ id: 'job-1', status: 'running' }]);
    assert.equal(snapshot.tunnel.running, false);
    assert.equal(typeof runtime.actions.getJob, 'function');
    assert.deepEqual(await runtime.actions.getJob({ jobId: 'job-1' }), { id: 'job-1', status: 'running' });
  } finally {
    globalThis.window = originalWindow;
  }
});
