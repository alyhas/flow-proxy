import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

async function loadLiveRuntimeModule() {
  try {
    return await import('../../frontend/desktop/live-runtime.js');
  } catch (error) {
    if (error.code === 'ERR_MODULE_NOT_FOUND') {
      return {};
    }

    throw error;
  }
}

test('prepareLiveDesktopSession bootstraps missing desktop config before creating live overrides', async () => {
  const { prepareLiveDesktopSession } = await loadLiveRuntimeModule();

  assert.equal(typeof prepareLiveDesktopSession, 'function', 'prepareLiveDesktopSession should be exported');

  const projectRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'grok-desktop-live-runtime-'));

  const session = await prepareLiveDesktopSession({
    projectRoot,
    accountManager: {
      async loadAccounts() {
        return {
          'local-smoke': {
            alias: 'local-smoke',
          },
        };
      },
    },
    async pathExists() {
      return true;
    },
    async verifyElectron() {
      return { ok: true, version: '41.1.0' };
    },
    async verifyPlaywright() {
      return { ok: true, version: '1.55.0' };
    },
    async checkProxyHealth() {
      return { running: false };
    },
    async checkTunnelProcess() {
      return { running: false };
    },
    defaultsPatch: {
      proxy: {
        defaultAccountAlias: 'local-smoke',
      },
      tunnel: {
        cloudflaredPath: 'C:/Program Files (x86)/cloudflared/cloudflared.exe',
        tunnelId: '79b17145-d01f-4f16-874e-d677de63b267',
      },
    },
  });

  assert.equal(session.launchOptions.isLiveAutomation, true);
  assert.equal(session.report.ok, true);
  assert.equal(await fs.stat(path.join(projectRoot, 'api-data', 'desktop', 'console-config.json')).then(() => true, () => false), true);
  assert.equal(await fs.stat(path.join(projectRoot, 'api-data', 'desktop', 'console-secrets.json')).then(() => true, () => false), true);
  assert.equal(await fs.stat(path.join(projectRoot, 'api-data', 'desktop-automation', 'console-config.live.json')).then(() => true, () => false), true);
  assert.equal(await fs.stat(path.join(projectRoot, 'api-data', 'desktop-automation', 'console-secrets.live.json')).then(() => true, () => false), true);
});

test('prepareLiveDesktopSession infers the default account from saved accounts when needed', async () => {
  const { prepareLiveDesktopSession } = await loadLiveRuntimeModule();

  assert.equal(typeof prepareLiveDesktopSession, 'function', 'prepareLiveDesktopSession should be exported');

  const projectRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'grok-desktop-live-runtime-'));

  const session = await prepareLiveDesktopSession({
    projectRoot,
    accountManager: {
      async loadAccounts() {
        return {
          'local-smoke': {
            alias: 'local-smoke',
            createdAt: '2026-04-01T00:00:00.000Z',
          },
        };
      },
    },
    async pathExists() {
      return true;
    },
    async verifyElectron() {
      return { ok: true, version: '41.1.0' };
    },
    async verifyPlaywright() {
      return { ok: true, version: '1.55.0' };
    },
    async checkProxyHealth() {
      return { running: false };
    },
    async checkTunnelProcess() {
      return { running: false };
    },
    defaultsPatch: {
      tunnel: {
        tunnelId: '79b17145-d01f-4f16-874e-d677de63b267',
      },
    },
  });

  const savedConfig = JSON.parse(await fs.readFile(path.join(projectRoot, 'api-data', 'desktop', 'console-config.json'), 'utf-8'));
  assert.equal(savedConfig.proxy.defaultAccountAlias, 'local-smoke');
  assert.equal(session.report.accounts.defaultAccountAlias, 'local-smoke');
  assert.equal(session.report.ok, true);
});

test('prepareLiveDesktopSession infers tunnel metadata from the local cloudflared config', async () => {
  const { prepareLiveDesktopSession } = await loadLiveRuntimeModule();

  assert.equal(typeof prepareLiveDesktopSession, 'function', 'prepareLiveDesktopSession should be exported');

  const projectRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'grok-desktop-live-runtime-'));
  const cloudflareDir = path.join(projectRoot, '.cloudflared');
  await fs.mkdir(cloudflareDir, { recursive: true });
  await fs.writeFile(path.join(cloudflareDir, 'config.yml'), [
    'tunnel: 79b17145-d01f-4f16-874e-d677de63b267',
    'credentials-file: C:\\Users\\r\\.cloudflared\\79b17145-d01f-4f16-874e-d677de63b267.json',
    '',
    'ingress:',
    '  - hostname: api.ycjgt.com',
    '    service: http://127.0.0.1:8787',
    '  - service: http_status:404',
    '',
  ].join('\n'));

  const session = await prepareLiveDesktopSession({
    projectRoot,
    accountManager: {
      async loadAccounts() {
        return {
          'local-smoke': {
            alias: 'local-smoke',
          },
        };
      },
    },
    async pathExists() {
      return true;
    },
    async verifyElectron() {
      return { ok: true, version: '41.1.0' };
    },
    async verifyPlaywright() {
      return { ok: true, version: '1.55.0' };
    },
    async checkProxyHealth() {
      return { running: false };
    },
    async checkTunnelProcess() {
      return { running: false };
    },
    defaultsPatch: {
      tunnel: {
        configPath: path.join(cloudflareDir, 'config.yml'),
      },
    },
  });

  const savedConfig = JSON.parse(await fs.readFile(path.join(projectRoot, 'api-data', 'desktop', 'console-config.json'), 'utf-8'));
  assert.equal(savedConfig.tunnel.tunnelId, '79b17145-d01f-4f16-874e-d677de63b267');
  assert.equal(savedConfig.tunnel.hostname, 'api.ycjgt.com');
  assert.equal(savedConfig.tunnel.credentialsFile, 'C:\\Users\\r\\.cloudflared\\79b17145-d01f-4f16-874e-d677de63b267.json');
  assert.equal(session.report.accounts.defaultAccountAlias, 'local-smoke');
  assert.equal(session.report.ok, true);
});
