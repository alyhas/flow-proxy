import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';

async function loadProxyServiceModule() {
  try {
    return await import('../../frontend/desktop/proxy-service.js');
  } catch (error) {
    if (error.code === 'ERR_MODULE_NOT_FOUND') {
      return {};
    }

    throw error;
  }
}

class FakeStream extends EventEmitter {
  push(value) {
    this.emit('data', Buffer.from(value));
  }
}

class FakeChildProcess extends EventEmitter {
  constructor() {
    super();
    this.pid = 4242;
    this.stdout = new FakeStream();
    this.stderr = new FakeStream();
    this.killCalls = [];
  }

  kill(signal = 'SIGTERM') {
    this.killCalls.push(signal);
    this.emit('close', 0);
    return true;
  }
}

test('proxy service starts the local api server with translated env settings', async () => {
  const { createProxyService } = await loadProxyServiceModule();

  assert.equal(typeof createProxyService, 'function', 'createProxyService should be exported');

  const child = new FakeChildProcess();
  const spawnCalls = [];
  const service = createProxyService({
    projectRoot: 'D:/proxy/candidates/imagine-batch-runner/.worktrees/grok-rest-api',
    settingsStore: {
      async get() {
        return {
          proxy: {
            host: '127.0.0.1',
            port: 8787,
            headless: true,
            warmSessionsEnabled: true,
            warmSessionIdleTtlMs: 1800000,
            defaultAccountAlias: 'local-smoke',
            apiToken: 'desktop-secret-token',
          },
        };
      },
      async buildProxyEnv() {
        return {
          GROK_BATCH_API_HOST: '127.0.0.1',
          GROK_BATCH_API_PORT: '8787',
          GROK_BATCH_API_TOKENS: 'desktop-secret-token',
          GROK_BATCH_API_DEFAULT_ACCOUNT: 'local-smoke',
        };
      },
    },
    spawnProcess(command, args, options) {
      spawnCalls.push({ command, args, options });
      return child;
    },
    async checkHealth() {
      return {
        status: 'ok',
        activeRuns: 0,
        maxActiveRunsGlobal: 1,
      };
    },
    async fetchImpl() {
      return {
        ok: true,
        async json() {
          return {
            defaultAccountAlias: 'local-smoke',
            warmSessionsEnabled: true,
            sessions: [
              {
                accountAlias: 'local-smoke',
                inUse: false,
                status: 'ready',
              },
            ],
          };
        },
      };
    },
  });

  await service.start();
  child.stdout.push('Grok Batch API listening on http://127.0.0.1:8787');

  const status = await service.status();

  assert.equal(spawnCalls.length, 1);
  assert.equal(spawnCalls[0].command, process.execPath);
  assert.deepEqual(spawnCalls[0].args, ['src/api/server.js']);
  assert.equal(spawnCalls[0].options.cwd, 'D:/proxy/candidates/imagine-batch-runner/.worktrees/grok-rest-api');
  assert.equal(spawnCalls[0].options.env.GROK_BATCH_API_TOKENS, 'desktop-secret-token');
  assert.equal(status.running, true);
  assert.equal(status.pid, 4242);
  assert.equal(status.health.status, 'ok');
  assert.equal(status.runtimeMode, 'headless');
  assert.equal(status.warmSessionsEnabled, true);
  assert.equal(status.warmSession.state, 'ready');
  assert.equal(status.warmSession.sessions.length, 1);
  assert.equal(status.events.at(-1).message, 'Grok Batch API listening on http://127.0.0.1:8787');
});

test('proxy service reports the warm session as busy when any pooled session is in use', async () => {
  const { createProxyService } = await loadProxyServiceModule();

  const child = new FakeChildProcess();
  const service = createProxyService({
    projectRoot: 'D:/proxy/candidates/imagine-batch-runner/.worktrees/grok-rest-api',
    settingsStore: {
      async get() {
        return {
          proxy: {
            host: '127.0.0.1',
            port: 8787,
            headless: true,
            warmSessionsEnabled: true,
            warmSessionIdleTtlMs: 1800000,
            defaultAccountAlias: 'local-smoke',
            apiToken: 'desktop-secret-token',
          },
        };
      },
      async buildProxyEnv() {
        return {
          GROK_BATCH_API_HOST: '127.0.0.1',
          GROK_BATCH_API_PORT: '8787',
        };
      },
    },
    spawnProcess() {
      return child;
    },
    async checkHealth() {
      return {
        status: 'ok',
        activeRuns: 2,
        maxActiveRunsGlobal: 10,
      };
    },
    async fetchImpl() {
      return {
        ok: true,
        async json() {
          return {
            defaultAccountAlias: 'local-smoke',
            warmSessionsEnabled: true,
            sessions: [
              {
                accountAlias: 'local-smoke',
                inUse: false,
                status: 'ready',
              },
              {
                accountAlias: 'local-smoke',
                inUse: true,
                status: 'busy',
              },
            ],
          };
        },
      };
    },
  });

  await service.start();
  const status = await service.status();

  assert.equal(status.warmSession.active, true);
  assert.equal(status.warmSession.state, 'busy');
  assert.equal(status.warmSession.sessions.length, 2);
});

test('proxy service stops the managed process and records exit state', async () => {
  const { createProxyService } = await loadProxyServiceModule();

  assert.equal(typeof createProxyService, 'function', 'createProxyService should be exported');

  const child = new FakeChildProcess();
  const service = createProxyService({
    projectRoot: 'D:/proxy/candidates/imagine-batch-runner/.worktrees/grok-rest-api',
    settingsStore: {
      async get() {
        return {
          proxy: {
            host: '127.0.0.1',
            port: 8787,
            headless: true,
            warmSessionsEnabled: true,
            warmSessionIdleTtlMs: 1800000,
            defaultAccountAlias: 'local-smoke',
            apiToken: 'desktop-secret-token',
          },
        };
      },
      async buildProxyEnv() {
        return {
          GROK_BATCH_API_HOST: '127.0.0.1',
          GROK_BATCH_API_PORT: '8787',
        };
      },
    },
    spawnProcess() {
      return child;
    },
    async checkHealth() {
      return null;
    },
  });

  await service.start();
  child.stderr.push('proxy warning');
  await service.stop();

  const status = await service.status();

  assert.deepEqual(child.killCalls, ['SIGTERM']);
  assert.equal(status.running, false);
  assert.equal(status.lastExitCode, 0);
  assert.equal(status.events.at(-1).message, 'proxy warning');
});

test('proxy service resets the warm session through the runtime api before falling back to recycle', async () => {
  const { createProxyService } = await loadProxyServiceModule();

  assert.equal(typeof createProxyService, 'function', 'createProxyService should be exported');

  const child = new FakeChildProcess();
  const spawnCalls = [];
  const fetchCalls = [];
  const service = createProxyService({
    projectRoot: 'D:/proxy/candidates/imagine-batch-runner/.worktrees/grok-rest-api',
    settingsStore: {
      async get() {
        return {
          proxy: {
            host: '127.0.0.1',
            port: 8787,
            headless: true,
            warmSessionsEnabled: true,
            warmSessionIdleTtlMs: 1800000,
            defaultAccountAlias: 'local-smoke',
            apiToken: 'desktop-secret-token',
          },
        };
      },
      async buildProxyEnv() {
        return {
          GROK_BATCH_API_HOST: '127.0.0.1',
          GROK_BATCH_API_PORT: '8787',
        };
      },
    },
    spawnProcess(command, args, options) {
      spawnCalls.push({ command, args, options });
      return child;
    },
    async checkHealth() {
      return null;
    },
    async fetchImpl(url, options) {
      fetchCalls.push({ url, options });
      return {
        ok: true,
        async json() {
          return {
            defaultAccountAlias: 'local-smoke',
            warmSessionsEnabled: true,
            sessions: [],
          };
        },
      };
    },
  });

  await service.start();
  await service.resetWarmSession('desktop reset for local-smoke');

  assert.equal(spawnCalls.length, 1);
  assert.deepEqual(child.killCalls, []);
  assert.equal(fetchCalls.length >= 1, true);
  assert.equal(
    fetchCalls.some((call) => /\/v1\/runtime\/warm-sessions\/reset$/.test(call.url)),
    true,
  );

  const status = await service.status();
  assert.equal(status.warmSession.lastResetReason, 'desktop reset for local-smoke');
  assert.equal(status.warmSession.enabled, true);
});
