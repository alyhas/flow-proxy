import fs from 'node:fs/promises';
import path from 'node:path';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import {
  appendRecentEvent,
  attachProcessLogger,
  pathExists,
  runBufferedCommand,
} from './runtime-utils.js';

function parseJson(text, fallback) {
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

function buildTunnelConfig({
  tunnelId,
  credentialsFile,
  hostname,
  serviceUrl,
}) {
  return [
    `tunnel: ${tunnelId}`,
    `credentials-file: ${credentialsFile}`,
    'ingress:',
    `  - hostname: ${hostname}`,
    `    service: ${serviceUrl}`,
    '  - service: http_status:404',
    '',
  ].join('\n');
}

export function createTunnelService({
  settingsStore,
  runCommand = runBufferedCommand,
  spawnProcess = spawn,
  maxEvents = 80,
} = {}) {
  if (!settingsStore) {
    throw new Error('settingsStore is required');
  }

  let child = null;
  let startedAt = null;
  let lastExitCode = null;
  const events = [];

  function attachChild(nextChild) {
    attachProcessLogger(nextChild.stdout, 'stdout', events, maxEvents);
    attachProcessLogger(nextChild.stderr, 'stderr', events, maxEvents);
    nextChild.on('error', (error) => {
      appendRecentEvent(events, { source: 'error', message: error.message }, maxEvents);
    });
    nextChild.on('close', (code) => {
      child = null;
      lastExitCode = code;
    });
  }

  async function getStatus() {
    const settings = await settingsStore.get();
    const readiness = {
      configPresent: await pathExists(settings.tunnel.configPath),
      credentialsPresent: await pathExists(settings.tunnel.credentialsFile),
      certPresent: await pathExists(settings.tunnel.certPath),
    };

    return {
      running: Boolean(child),
      pid: child?.pid ?? null,
      startedAt,
      lastExitCode,
      hostname: settings.tunnel.hostname,
      tunnelName: settings.tunnel.tunnelName,
      tunnelId: settings.tunnel.tunnelId,
      readiness,
      events: events.slice(),
    };
  }

  return {
    async status() {
      return getStatus();
    },

    async login() {
      const settings = await settingsStore.get();
      await runCommand(settings.tunnel.cloudflaredPath, ['tunnel', 'login']);
      return getStatus();
    },

    async setup({
      tunnelName,
      hostname,
    }) {
      const settings = await settingsStore.get();
      if (!await pathExists(settings.tunnel.certPath)) {
        throw new Error('Cloudflare tunnel cert not found. Authorize Cloudflare first.');
      }

      const normalizedTunnelName = String(tunnelName || '').trim();
      const normalizedHostname = String(hostname || '').trim();

      if (!normalizedTunnelName) {
        throw new Error('tunnelName is required');
      }

      if (!normalizedHostname) {
        throw new Error('hostname is required');
      }

      const listedTunnels = parseJson(
        await runCommand(settings.tunnel.cloudflaredPath, ['tunnel', 'list', '--output', 'json']),
        [],
      );

      let tunnel = listedTunnels.find((entry) => entry.name === normalizedTunnelName);
      if (!tunnel) {
        tunnel = parseJson(
          await runCommand(settings.tunnel.cloudflaredPath, ['tunnel', 'create', normalizedTunnelName, '--output', 'json']),
          null,
        );
      }

      if (!tunnel?.id) {
        throw new Error('Unable to determine Cloudflare tunnel id');
      }

      await runCommand(
        settings.tunnel.cloudflaredPath,
        ['tunnel', 'route', 'dns', normalizedTunnelName, normalizedHostname, '--overwrite-dns'],
      );

      const credentialsFile = settings.tunnel.credentialsFile
        || path.join(path.dirname(settings.tunnel.configPath), `${tunnel.id}.json`);
      const configText = buildTunnelConfig({
        tunnelId: tunnel.id,
        credentialsFile,
        hostname: normalizedHostname,
        serviceUrl: `http://${settings.proxy.host}:${settings.proxy.port}`,
      });

      await fs.mkdir(path.dirname(settings.tunnel.configPath), { recursive: true });
      await fs.writeFile(settings.tunnel.configPath, configText);

      if (typeof settingsStore.update === 'function') {
        await settingsStore.update({
          tunnel: {
            tunnelName: normalizedTunnelName,
            hostname: normalizedHostname,
            tunnelId: tunnel.id,
            credentialsFile,
          },
        });
      }

      return {
        tunnelName: normalizedTunnelName,
        hostname: normalizedHostname,
        tunnelId: tunnel.id,
        credentialsFile,
        configPath: settings.tunnel.configPath,
      };
    },

    async start() {
      if (child) {
        return getStatus();
      }

      const settings = await settingsStore.get();
      const tunnelHandle = String(settings.tunnel.tunnelName || settings.tunnel.tunnelId || '').trim();
      if (!tunnelHandle) {
        throw new Error('A tunnel name or tunnel id is required before starting cloudflared.');
      }

      child = spawnProcess(settings.tunnel.cloudflaredPath, [
        'tunnel',
        '--config',
        settings.tunnel.configPath,
        'run',
        tunnelHandle,
      ], {
        cwd: path.dirname(settings.tunnel.configPath),
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
      startedAt = new Date().toISOString();
      lastExitCode = null;
      attachChild(child);

      return getStatus();
    },

    async stop() {
      if (!child) {
        return getStatus();
      }

      const currentChild = child;
      const closePromise = once(currentChild, 'close').catch(() => {});
      currentChild.kill('SIGTERM');
      await closePromise;

      return getStatus();
    },
  };
}

export default createTunnelService;
