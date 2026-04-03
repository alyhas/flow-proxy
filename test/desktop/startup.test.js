import test from 'node:test';
import assert from 'node:assert/strict';

async function loadStartupModule() {
  try {
    return await import('../../frontend/desktop/startup.js');
  } catch (error) {
    if (error.code === 'ERR_MODULE_NOT_FOUND') {
      return {};
    }

    throw error;
  }
}

test('runDesktopStartupSequence starts proxy before tunnel when both auto-start targets are enabled', async () => {
  const { runDesktopStartupSequence } = await loadStartupModule();

  assert.equal(typeof runDesktopStartupSequence, 'function', 'runDesktopStartupSequence should be exported');

  const calls = [];
  await runDesktopStartupSequence({
    launchOptions: {
      autoStartTargets: ['proxy', 'tunnel'],
    },
    proxyService: {
      async start() {
        calls.push('proxy');
        return { running: true };
      },
    },
    tunnelService: {
      async start() {
        calls.push('tunnel');
        return { running: true };
      },
    },
  });

  assert.deepEqual(calls, ['proxy', 'tunnel']);
});

test('runDesktopStartupSequence reports proxy startup failures and does not continue to tunnel startup', async () => {
  const { runDesktopStartupSequence } = await loadStartupModule();

  assert.equal(typeof runDesktopStartupSequence, 'function', 'runDesktopStartupSequence should be exported');

  const reported = [];
  let tunnelStarted = false;
  await runDesktopStartupSequence({
    launchOptions: {
      autoStartTargets: ['proxy', 'tunnel'],
    },
    proxyService: {
      async start() {
        throw new Error('Port already in use');
      },
    },
    tunnelService: {
      async start() {
        tunnelStarted = true;
        return { running: true };
      },
    },
    async reportStartupError(entry) {
      reported.push(entry);
    },
  });

  assert.equal(tunnelStarted, false);
  assert.equal(reported.length, 1);
  assert.equal(reported[0].service, 'proxy');
  assert.match(reported[0].error.message, /Port already in use/);
});

test('runDesktopStartupSequence reports tunnel startup failures after the proxy starts', async () => {
  const { runDesktopStartupSequence } = await loadStartupModule();

  assert.equal(typeof runDesktopStartupSequence, 'function', 'runDesktopStartupSequence should be exported');

  const reported = [];
  await runDesktopStartupSequence({
    launchOptions: {
      autoStartTargets: ['proxy', 'tunnel'],
    },
    proxyService: {
      async start() {
        return { running: true };
      },
    },
    tunnelService: {
      async start() {
        throw new Error('Tunnel config missing');
      },
    },
    async reportStartupError(entry) {
      reported.push(entry);
    },
  });

  assert.equal(reported.length, 1);
  assert.equal(reported[0].service, 'tunnel');
  assert.match(reported[0].error.message, /Tunnel config missing/);
});
