import test from 'node:test';
import assert from 'node:assert/strict';

async function loadPreflightModule() {
  try {
    return await import('../../frontend/desktop/preflight.js');
  } catch (error) {
    if (error.code === 'ERR_MODULE_NOT_FOUND') {
      return {};
    }

    throw error;
  }
}

test('runDesktopPreflight validates the live desktop prerequisites', async () => {
  const { runDesktopPreflight } = await loadPreflightModule();

  assert.equal(typeof runDesktopPreflight, 'function', 'runDesktopPreflight should be exported');

  const checks = [];
  const report = await runDesktopPreflight({
    launchOptions: {
      configPath: 'D:/runtime/live-config.json',
      secretsPath: 'D:/runtime/live-secrets.json',
    },
    settingsStore: {
      async get() {
        return {
          proxy: {
            host: '127.0.0.1',
            port: 8787,
            defaultAccountAlias: 'local-smoke',
          },
          tunnel: {
            cloudflaredPath: 'C:/Program Files (x86)/cloudflared/cloudflared.exe',
            tunnelId: '79b17145-d01f-4f16-874e-d677de63b267',
          },
        };
      },
    },
    accountManager: {
      async loadAccounts() {
        return {
          'local-smoke': {
            alias: 'local-smoke',
          },
        };
      },
    },
    async pathExists(targetPath) {
      checks.push(targetPath);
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
  });

  assert.equal(report.ok, true);
  assert.equal(report.electron.ok, true);
  assert.equal(report.playwright.ok, true);
  assert.equal(report.accounts.count, 1);
  assert.equal(report.accounts.defaultAccountAlias, 'local-smoke');
  assert.equal(report.paths.config.ok, true);
  assert.equal(report.paths.secrets.ok, true);
  assert.equal(report.paths.cloudflared.ok, true);
  assert.deepEqual(checks, [
    'D:/runtime/live-config.json',
    'D:/runtime/live-secrets.json',
    'C:/Program Files (x86)/cloudflared/cloudflared.exe',
  ]);
});

test('runDesktopPreflight fails fast when a required live resource is missing', async () => {
  const { runDesktopPreflight } = await loadPreflightModule();

  assert.equal(typeof runDesktopPreflight, 'function', 'runDesktopPreflight should be exported');

  await assert.rejects(
    () => runDesktopPreflight({
      launchOptions: {
        configPath: 'D:/runtime/live-config.json',
        secretsPath: 'D:/runtime/live-secrets.json',
      },
      settingsStore: {
        async get() {
          return {
            proxy: {
              defaultAccountAlias: 'local-smoke',
            },
            tunnel: {
              cloudflaredPath: 'C:/Program Files (x86)/cloudflared/cloudflared.exe',
              tunnelId: '79b17145-d01f-4f16-874e-d677de63b267',
            },
          };
        },
      },
      accountManager: {
        async loadAccounts() {
          return {};
        },
      },
      async pathExists(targetPath) {
        return !targetPath.endsWith('live-secrets.json');
      },
      async verifyElectron() {
        return { ok: true };
      },
      async verifyPlaywright() {
        return { ok: true };
      },
      async checkProxyHealth() {
        return { running: false };
      },
      async checkTunnelProcess() {
        return { running: false };
      },
    }),
    /live secrets|saved account/i,
  );
});

test('runDesktopPreflight rejects live lifecycle runs when proxy or tunnel are already running externally', async () => {
  const { runDesktopPreflight } = await loadPreflightModule();

  assert.equal(typeof runDesktopPreflight, 'function', 'runDesktopPreflight should be exported');

  await assert.rejects(
    () => runDesktopPreflight({
      launchOptions: {
        configPath: 'D:/runtime/live-config.json',
        secretsPath: 'D:/runtime/live-secrets.json',
      },
      settingsStore: {
        async get() {
          return {
            proxy: {
              host: '127.0.0.1',
              port: 8787,
              defaultAccountAlias: 'local-smoke',
            },
            tunnel: {
              cloudflaredPath: 'C:/Program Files (x86)/cloudflared/cloudflared.exe',
              tunnelId: '79b17145-d01f-4f16-874e-d677de63b267',
            },
          };
        },
      },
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
        return { ok: true };
      },
      async verifyPlaywright() {
        return { ok: true };
      },
      async checkProxyHealth() {
        return { status: 'ok' };
      },
      async checkTunnelProcess() {
        return { running: true, pid: 100132 };
      },
    }),
    /already running externally|stop the existing/i,
  );
});
