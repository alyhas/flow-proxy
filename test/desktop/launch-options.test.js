import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

async function loadLaunchOptionsModule() {
  try {
    return await import('../../frontend/desktop/launch-options.js');
  } catch (error) {
    if (error.code === 'ERR_MODULE_NOT_FOUND') {
      return {};
    }

    throw error;
  }
}

test('resolveDesktopLaunchOptions reads live automation env overrides', async () => {
  const { resolveDesktopLaunchOptions } = await loadLaunchOptionsModule();

  assert.equal(typeof resolveDesktopLaunchOptions, 'function', 'resolveDesktopLaunchOptions should be exported');

  const projectRoot = 'D:/proxy/candidates/imagine-batch-runner/.worktrees/grok-rest-api';
  const options = resolveDesktopLaunchOptions({
    env: {
      GROK_DESKTOP_AUTOMATION: 'live',
      GROK_DESKTOP_CONFIG_PATH: 'D:/runtime/live-config.json',
      GROK_DESKTOP_SECRETS_PATH: 'D:/runtime/live-secrets.json',
    },
    projectRoot,
  });

  assert.equal(options.automationMode, 'live');
  assert.equal(options.isLiveAutomation, true);
  assert.equal(options.configPath, path.resolve('D:/runtime/live-config.json'));
  assert.equal(options.secretsPath, path.resolve('D:/runtime/live-secrets.json'));
  assert.equal(options.window.width, 1440);
  assert.equal(options.window.height, 960);
  assert.equal(options.window.title, 'Grok Operator Console');
});

test('resolveDesktopLaunchOptions defaults to local desktop config paths', async () => {
  const { resolveDesktopLaunchOptions } = await loadLaunchOptionsModule();

  assert.equal(typeof resolveDesktopLaunchOptions, 'function', 'resolveDesktopLaunchOptions should be exported');

  const projectRoot = 'D:/proxy/candidates/imagine-batch-runner/.worktrees/grok-rest-api';
  const options = resolveDesktopLaunchOptions({
    env: {},
    projectRoot,
  });

  assert.equal(options.automationMode, 'manual');
  assert.equal(options.isLiveAutomation, false);
  assert.deepEqual(options.autoStartTargets, []);
  assert.equal(options.configPath, path.resolve(projectRoot, 'api-data', 'desktop', 'console-config.json'));
  assert.equal(options.secretsPath, path.resolve(projectRoot, 'api-data', 'desktop', 'console-secrets.json'));
});

test('resolveDesktopLaunchOptions reads desktop auto-start targets from env', async () => {
  const { resolveDesktopLaunchOptions } = await loadLaunchOptionsModule();

  assert.equal(typeof resolveDesktopLaunchOptions, 'function', 'resolveDesktopLaunchOptions should be exported');

  const projectRoot = 'D:/proxy/candidates/imagine-batch-runner/.worktrees/grok-rest-api';
  const options = resolveDesktopLaunchOptions({
    env: {
      GROK_DESKTOP_AUTO_START: 'proxy, tunnel, tunnel, invalid',
    },
    projectRoot,
  });

  assert.deepEqual(options.autoStartTargets, ['proxy', 'tunnel']);
});
