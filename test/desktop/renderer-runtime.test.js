import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..', '..');

async function importFreshRuntimeModule() {
  const runtimePath = path.join(projectRoot, 'frontend', 'desktop', 'renderer', 'runtime.js');
  const url = `${pathToFileURL(runtimePath).href}?t=${Date.now()}-${Math.random()}`;
  return import(url);
}

test('renderer runtime keeps empty live accounts and jobs instead of falling back to demo data', async (t) => {
  const previousWindow = global.window;
  t.after(() => {
    if (previousWindow === undefined) {
      delete global.window;
      return;
    }

    global.window = previousWindow;
  });

  global.window = {
    grokDesktop: {
      proxy: {
        status: async () => ({
          running: false,
          host: '127.0.0.1',
          port: 8787,
        }),
      },
      tunnel: {
        status: async () => ({
          running: false,
          hostname: 'api.ycjgt.com',
        }),
      },
      accounts: {
        list: async () => [],
      },
      jobs: {
        list: async () => [],
      },
      settings: {
        get: async () => ({
          proxy: {
            defaultAccountAlias: '',
          },
        }),
      },
      app: {
        status: async () => ({
          bridgeLabel: 'Connected',
          runtime: {
            apiUrl: 'http://127.0.0.1:8787',
            automationMode: 'manual',
            isLiveAutomation: false,
          },
        }),
      },
    },
  };

  const { createDesktopRuntime } = await importFreshRuntimeModule();
  assert.equal(typeof createDesktopRuntime, 'function', 'createDesktopRuntime should be exported');

  const runtime = createDesktopRuntime();
  const snapshot = await runtime.readSnapshot();

  assert.equal(snapshot.connected, true);
  assert.equal(snapshot.bridgeMode, 'live');
  assert.deepEqual(snapshot.accounts, []);
  assert.deepEqual(snapshot.jobs, []);
});
