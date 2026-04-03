import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';

async function loadTunnelServiceModule() {
  try {
    return await import('../../frontend/desktop/tunnel-service.js');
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
    this.pid = 5151;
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

test('tunnel service creates dns routing config from cloudflared cli output', async () => {
  const { createTunnelService } = await loadTunnelServiceModule();

  assert.equal(typeof createTunnelService, 'function', 'createTunnelService should be exported');

  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'grok-tunnel-service-'));
  const cloudflareDir = path.join(rootDir, '.cloudflared');
  await fs.mkdir(cloudflareDir, { recursive: true });
  await fs.writeFile(path.join(cloudflareDir, 'cert.pem'), 'dummy cert');

  let currentSettings = {
    proxy: {
      host: '127.0.0.1',
      port: 8787,
    },
    tunnel: {
      cloudflaredPath: 'C:/Program Files (x86)/cloudflared/cloudflared.exe',
      tunnelName: '',
      hostname: '',
      configPath: path.join(cloudflareDir, 'config.yml'),
      credentialsFile: '',
      certPath: path.join(cloudflareDir, 'cert.pem'),
    },
  };

  const commands = [];
  const service = createTunnelService({
    settingsStore: {
      async get() {
        return currentSettings;
      },
      async update(patch) {
        currentSettings = {
          ...currentSettings,
          ...patch,
          tunnel: {
            ...currentSettings.tunnel,
            ...(patch.tunnel || {}),
          },
          proxy: {
            ...currentSettings.proxy,
            ...(patch.proxy || {}),
          },
        };

        return currentSettings;
      },
    },
    async runCommand(command, args) {
      commands.push({ command, args });

      if (args.join(' ') === 'tunnel list --output json') {
        return '[]';
      }

      if (args.join(' ') === 'tunnel create grok-local-proxy --output json') {
        return JSON.stringify({
          id: 'abc123def456',
          name: 'grok-local-proxy',
        });
      }

      if (args.join(' ') === 'tunnel route dns grok-local-proxy api.ycjgt.com --overwrite-dns') {
        return 'ok';
      }

      throw new Error(`Unexpected command: ${args.join(' ')}`);
    },
    spawnProcess() {
      throw new Error('spawnProcess should not be used in setup test');
    },
  });

  const result = await service.setup({
    tunnelName: 'grok-local-proxy',
    hostname: 'api.ycjgt.com',
  });

  const configText = await fs.readFile(currentSettings.tunnel.configPath, 'utf-8');

  assert.equal(result.hostname, 'api.ycjgt.com');
  assert.equal(result.tunnelName, 'grok-local-proxy');
  assert.equal(currentSettings.tunnel.credentialsFile, path.join(cloudflareDir, 'abc123def456.json'));
  assert.deepEqual(commands.map((entry) => entry.args.join(' ')), [
    'tunnel list --output json',
    'tunnel create grok-local-proxy --output json',
    'tunnel route dns grok-local-proxy api.ycjgt.com --overwrite-dns',
  ]);
  assert.match(configText, /tunnel: abc123def456/);
  assert.match(configText, /hostname: api\.ycjgt\.com/);
  assert.match(configText, /service: http:\/\/127\.0\.0\.1:8787/);
});

test('tunnel service starts cloudflared using the persisted config', async () => {
  const { createTunnelService } = await loadTunnelServiceModule();

  assert.equal(typeof createTunnelService, 'function', 'createTunnelService should be exported');

  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'grok-tunnel-service-'));
  const configPath = path.join(rootDir, 'config.yml');
  const credentialsFile = path.join(rootDir, 'credentials.json');
  const certPath = path.join(rootDir, 'cert.pem');
  await fs.writeFile(configPath, 'tunnel: abc123');
  await fs.writeFile(credentialsFile, '{}');
  await fs.writeFile(certPath, 'dummy cert');

  const child = new FakeChildProcess();
  const spawnCalls = [];
  const service = createTunnelService({
    settingsStore: {
      async get() {
        return {
          proxy: {
            host: '127.0.0.1',
            port: 8787,
          },
          tunnel: {
            cloudflaredPath: 'C:/Program Files (x86)/cloudflared/cloudflared.exe',
            tunnelName: 'grok-local-proxy',
            hostname: 'api.ycjgt.com',
            configPath,
            credentialsFile,
            certPath,
          },
        };
      },
    },
    async runCommand() {
      throw new Error('runCommand should not be used in start test');
    },
    spawnProcess(command, args, options) {
      spawnCalls.push({ command, args, options });
      return child;
    },
  });

  await service.start();
  child.stdout.push('Registered tunnel connection');

  const status = await service.status();

  assert.equal(spawnCalls.length, 1);
  assert.equal(spawnCalls[0].command, 'C:/Program Files (x86)/cloudflared/cloudflared.exe');
  assert.deepEqual(spawnCalls[0].args, ['tunnel', '--config', configPath, 'run', 'grok-local-proxy']);
  assert.equal(status.running, true);
  assert.equal(status.readiness.configPresent, true);
  assert.equal(status.readiness.credentialsPresent, true);
  assert.equal(status.readiness.certPresent, true);
  assert.equal(status.events.at(-1).message, 'Registered tunnel connection');
});

test('tunnel service falls back to the persisted tunnel id when the tunnel name is missing', async () => {
  const { createTunnelService } = await loadTunnelServiceModule();

  assert.equal(typeof createTunnelService, 'function', 'createTunnelService should be exported');

  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'grok-tunnel-service-'));
  const configPath = path.join(rootDir, 'config.yml');
  const credentialsFile = path.join(rootDir, 'credentials.json');
  const certPath = path.join(rootDir, 'cert.pem');
  await fs.writeFile(configPath, 'tunnel: abc123');
  await fs.writeFile(credentialsFile, '{}');
  await fs.writeFile(certPath, 'dummy cert');

  const child = new FakeChildProcess();
  const spawnCalls = [];
  const service = createTunnelService({
    settingsStore: {
      async get() {
        return {
          proxy: {
            host: '127.0.0.1',
            port: 8787,
          },
          tunnel: {
            cloudflaredPath: 'C:/Program Files (x86)/cloudflared/cloudflared.exe',
            tunnelName: '',
            tunnelId: '79b17145-d01f-4f16-874e-d677de63b267',
            hostname: 'api.ycjgt.com',
            configPath,
            credentialsFile,
            certPath,
          },
        };
      },
    },
    async runCommand() {
      throw new Error('runCommand should not be used in start test');
    },
    spawnProcess(command, args, options) {
      spawnCalls.push({ command, args, options });
      return child;
    },
  });

  await service.start();

  assert.equal(spawnCalls.length, 1);
  assert.deepEqual(spawnCalls[0].args, ['tunnel', '--config', configPath, 'run', '79b17145-d01f-4f16-874e-d677de63b267']);
});
