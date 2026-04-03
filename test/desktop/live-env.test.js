import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

async function loadLiveEnvModule() {
  try {
    return await import('../../frontend/desktop/live-env.js');
  } catch (error) {
    if (error.code === 'ERR_MODULE_NOT_FOUND') {
      return {};
    }

    throw error;
  }
}

test('prepareLiveAutomationFiles copies desktop config into reproducible override paths', async () => {
  const { prepareLiveAutomationFiles } = await loadLiveEnvModule();

  assert.equal(typeof prepareLiveAutomationFiles, 'function', 'prepareLiveAutomationFiles should be exported');

  const projectRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'grok-desktop-live-env-'));
  const sourceDir = path.join(projectRoot, 'api-data', 'desktop');
  await fs.mkdir(sourceDir, { recursive: true });
  await fs.writeFile(path.join(sourceDir, 'console-config.json'), JSON.stringify({
    proxy: {
      host: '127.0.0.1',
      port: 8787,
    },
  }, null, 2));
  await fs.writeFile(path.join(sourceDir, 'console-secrets.json'), JSON.stringify({
    proxy: {
      apiToken: 'secret-token',
    },
  }, null, 2));

  const prepared = await prepareLiveAutomationFiles({ projectRoot });

  assert.equal(prepared.configPath, path.join(projectRoot, 'api-data', 'desktop-automation', 'console-config.live.json'));
  assert.equal(prepared.secretsPath, path.join(projectRoot, 'api-data', 'desktop-automation', 'console-secrets.live.json'));
  assert.deepEqual(JSON.parse(await fs.readFile(prepared.configPath, 'utf-8')), {
    proxy: {
      host: '127.0.0.1',
      port: 8787,
    },
  });
  assert.deepEqual(JSON.parse(await fs.readFile(prepared.secretsPath, 'utf-8')), {
    proxy: {
      apiToken: 'secret-token',
    },
  });
  assert.equal(prepared.env.GROK_DESKTOP_AUTOMATION, 'live');
  assert.equal(prepared.env.GROK_DESKTOP_CONFIG_PATH, prepared.configPath);
  assert.equal(prepared.env.GROK_DESKTOP_SECRETS_PATH, prepared.secretsPath);
});

test('prepareLiveAutomationFiles fails when the source desktop config is missing', async () => {
  const { prepareLiveAutomationFiles } = await loadLiveEnvModule();

  assert.equal(typeof prepareLiveAutomationFiles, 'function', 'prepareLiveAutomationFiles should be exported');

  const projectRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'grok-desktop-live-env-'));

  await assert.rejects(
    () => prepareLiveAutomationFiles({ projectRoot }),
    /console-config\.json|console-secrets\.json/i,
  );
});
