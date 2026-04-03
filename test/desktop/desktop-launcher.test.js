import test from 'node:test';
import assert from 'node:assert/strict';

async function loadDesktopLauncherModule() {
  try {
    return await import('../../frontend/desktop/desktop-launcher.js');
  } catch (error) {
    if (error.code === 'ERR_MODULE_NOT_FOUND') {
      return {};
    }

    throw error;
  }
}

test('launchDesktopApp spawns Electron as a visible detached GUI process', async () => {
  const { launchDesktopApp } = await loadDesktopLauncherModule();

  assert.equal(typeof launchDesktopApp, 'function', 'launchDesktopApp should be exported');

  const spawnCalls = [];
  let unrefCalled = false;
  const child = launchDesktopApp({
    electronPath: 'D:/repo/node_modules/electron/dist/electron.exe',
    projectRoot: 'D:/repo',
    env: {
      Path: 'C:\\Windows\\System32',
      '=C:': 'C:\\Users\\r',
      GROK_DESKTOP_AUTO_START: 'proxy,tunnel',
    },
    spawnProcess(command, args, options) {
      spawnCalls.push({ command, args, options });
      return {
        pid: 1234,
        unref() {
          unrefCalled = true;
        },
      };
    },
  });

  assert.equal(child.pid, 1234);
  assert.equal(unrefCalled, true);
  assert.equal(spawnCalls.length, 1);
  assert.equal(spawnCalls[0].command, 'D:/repo/node_modules/electron/dist/electron.exe');
  assert.deepEqual(spawnCalls[0].args, ['frontend/desktop/main.js']);
  assert.equal(spawnCalls[0].options.cwd, 'D:/repo');
  assert.equal(spawnCalls[0].options.detached, true);
  assert.equal(spawnCalls[0].options.stdio, 'ignore');
  assert.equal(spawnCalls[0].options.windowsHide, false);
  assert.equal(spawnCalls[0].options.env.GROK_DESKTOP_AUTO_START, 'proxy,tunnel');
  assert.equal(Object.hasOwn(spawnCalls[0].options.env, '=C:'), false);
});
