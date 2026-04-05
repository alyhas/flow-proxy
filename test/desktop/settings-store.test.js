import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

async function loadConfigStoreModule() {
  try {
    return await import('../../frontend/desktop/config-store.js');
  } catch (error) {
    if (error.code === 'ERR_MODULE_NOT_FOUND') {
      return {};
    }

    throw error;
  }
}

test('desktop settings store returns structured defaults with masked secrets', async () => {
  const { createDesktopSettingsStore } = await loadConfigStoreModule();

  assert.equal(typeof createDesktopSettingsStore, 'function', 'createDesktopSettingsStore should be exported');

  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'grok-desktop-settings-'));
  const configPath = path.join(rootDir, 'desktop-config.json');
  const secretsPath = path.join(rootDir, 'desktop-secrets.json');
  const store = createDesktopSettingsStore({
    projectRoot: rootDir,
    configPath,
    secretsPath,
  });

  const masked = await store.getMasked();

  assert.equal(masked.proxy.host, '127.0.0.1');
  assert.equal(masked.proxy.port, 8787);
  assert.equal(masked.proxy.defaultParallelPerRun, 2);
  assert.equal(masked.proxy.maxActiveRunsGlobal, 1);
  assert.equal(masked.proxy.outputRetentionHours, 24);
  assert.equal(masked.proxy.headless, true);
  assert.equal(masked.proxy.warmSessionsEnabled, true);
  assert.equal(masked.proxy.warmSessionIdleTtlMs, 1800000);
  assert.equal(masked.proxy.videoGenerationTimeoutMs, 300000);
  assert.equal(masked.proxy.hasApiToken, false);
  assert.equal('apiToken' in masked.proxy, false);
  assert.equal(masked.tunnel.tunnelName, '');
  assert.match(masked.tunnel.cloudflaredPath, /cloudflared/i);
});

test('desktop settings store separates secrets from public config and builds proxy env', async () => {
  const { createDesktopSettingsStore } = await loadConfigStoreModule();

  assert.equal(typeof createDesktopSettingsStore, 'function', 'createDesktopSettingsStore should be exported');

  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'grok-desktop-settings-'));
  const configPath = path.join(rootDir, 'desktop-config.json');
  const secretsPath = path.join(rootDir, 'desktop-secrets.json');
  const store = createDesktopSettingsStore({
    projectRoot: rootDir,
    configPath,
    secretsPath,
  });

  await store.update({
    proxy: {
      port: 9001,
      defaultAccountAlias: 'local-smoke',
      dataDir: path.join(rootDir, 'api-data'),
      apiToken: 'desktop-secret-token',
      headless: false,
      warmSessionsEnabled: false,
      warmSessionIdleTtlMs: 900000,
      videoGenerationTimeoutMs: 420000,
    },
    tunnel: {
      tunnelName: 'grok-local-proxy',
      hostname: 'api.ycjgt.com',
    },
  });

  const masked = await store.getMasked();
  const fullSettings = await store.get();
  const proxyEnv = await store.buildProxyEnv();
  const persistedConfig = JSON.parse(await fs.readFile(configPath, 'utf-8'));
  const persistedSecrets = JSON.parse(await fs.readFile(secretsPath, 'utf-8'));

  assert.equal(masked.proxy.port, 9001);
  assert.equal(masked.proxy.defaultAccountAlias, 'local-smoke');
  assert.equal(masked.proxy.hasApiToken, true);
  assert.equal(masked.proxy.headless, false);
  assert.equal(masked.proxy.warmSessionsEnabled, false);
  assert.equal(masked.proxy.warmSessionIdleTtlMs, 900000);
  assert.equal(masked.proxy.videoGenerationTimeoutMs, 420000);
  assert.equal('apiToken' in masked.proxy, false);
  assert.equal(fullSettings.proxy.apiToken, 'desktop-secret-token');
  assert.equal(proxyEnv.GROK_BATCH_API_PORT, '9001');
  assert.equal(proxyEnv.GROK_BATCH_API_DEFAULT_ACCOUNT, 'local-smoke');
  assert.equal(proxyEnv.GROK_BATCH_API_TOKENS, 'desktop-secret-token');
  assert.equal(proxyEnv.GROK_BATCH_API_HEADLESS, 'false');
  assert.equal(proxyEnv.GROK_BATCH_API_WARM_SESSIONS_ENABLED, 'false');
  assert.equal(proxyEnv.GROK_BATCH_API_WARM_SESSION_IDLE_TTL_MS, '900000');
  assert.equal(proxyEnv.GROK_BATCH_API_VIDEO_GENERATION_TIMEOUT_MS, '420000');
  assert.equal(proxyEnv.GROK_BATCH_API_DATA_DIR, path.join(rootDir, 'api-data'));
  assert.equal(persistedConfig.proxy.defaultAccountAlias, 'local-smoke');
  assert.equal(persistedConfig.proxy.headless, false);
  assert.equal(persistedConfig.proxy.warmSessionsEnabled, false);
  assert.equal(persistedConfig.proxy.warmSessionIdleTtlMs, 900000);
  assert.equal(persistedConfig.proxy.videoGenerationTimeoutMs, 420000);
  assert.equal('apiToken' in persistedConfig.proxy, false);
  assert.equal(persistedSecrets.proxy.apiToken, 'desktop-secret-token');
});

test('desktop settings store rejects invalid numeric configuration', async () => {
  const { createDesktopSettingsStore } = await loadConfigStoreModule();

  assert.equal(typeof createDesktopSettingsStore, 'function', 'createDesktopSettingsStore should be exported');

  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'grok-desktop-settings-'));
  const store = createDesktopSettingsStore({
    projectRoot: rootDir,
    configPath: path.join(rootDir, 'desktop-config.json'),
    secretsPath: path.join(rootDir, 'desktop-secrets.json'),
  });

  await assert.rejects(
    () => store.validate({
      proxy: {
        port: 0,
      },
    }),
    (error) => {
      assert.match(error.message, /proxy\.port/i);
      return true;
    },
  );
});
