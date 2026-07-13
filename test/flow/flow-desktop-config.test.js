import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

async function loadFlowDesktopConfigModule() {
  try {
    return await import('../../frontend/flow-desktop/config.js');
  } catch (error) {
    if (error.code === 'ERR_MODULE_NOT_FOUND') {
      return {};
    }

    throw error;
  }
}

test('Flow desktop config builds a separate Google Flow proxy environment', async () => {
  const { resolveFlowDesktopSettings, buildFlowProxyEnv } = await loadFlowDesktopConfigModule();

  assert.equal(typeof resolveFlowDesktopSettings, 'function');
  assert.equal(typeof buildFlowProxyEnv, 'function');

  const projectRoot = 'D:/repo';
  const settings = resolveFlowDesktopSettings({
    env: {
      GOOGLE_FLOW_PROXY_PORT: '8899',
      GOOGLE_FLOW_PROXY_TOKEN: 'flow-secret',
      GOOGLE_FLOW_MAX_CONCURRENT_JOBS: '20',
    },
    projectRoot,
  });

  assert.equal(settings.host, '127.0.0.1');
  assert.equal(settings.port, 8899);
  assert.equal(settings.token, 'flow-secret');
  assert.equal(settings.maxConcurrentJobs, 20);
  assert.equal(settings.profileDir, path.resolve(projectRoot, 'profiles/google-flow-default-chrome'));
  assert.equal(settings.keepOpen, true);

  assert.deepEqual(buildFlowProxyEnv(settings), {
    GOOGLE_FLOW_PROXY_HOST: '127.0.0.1',
    GOOGLE_FLOW_PROXY_PORT: '8899',
    GOOGLE_FLOW_PROXY_TOKEN: 'flow-secret',
    GOOGLE_FLOW_MAX_CONCURRENT_JOBS: '20',
    GOOGLE_FLOW_PROFILE_DIR: path.resolve(projectRoot, 'profiles/google-flow-default-chrome'),
    GOOGLE_FLOW_DOWNLOADS_DIR: settings.downloadsDir,
    GOOGLE_FLOW_OUTPUT_DIR: path.resolve(projectRoot, 'output/google-flow'),
    GOOGLE_FLOW_KEEP_OPEN: 'true',
  });
});

test('Flow desktop config can close headed Flow browsers when explicitly requested', async () => {
  const { resolveFlowDesktopSettings, buildFlowProxyEnv } = await loadFlowDesktopConfigModule();

  const settings = resolveFlowDesktopSettings({
    env: {
      GOOGLE_FLOW_KEEP_OPEN: 'false',
    },
    projectRoot: 'D:/repo',
  });

  assert.equal(settings.keepOpen, false);
  assert.equal(buildFlowProxyEnv(settings).GOOGLE_FLOW_KEEP_OPEN, 'false');
});
