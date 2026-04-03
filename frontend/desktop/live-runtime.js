import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { createDesktopSettingsStore } from './config-store.js';
import { resolveDesktopLaunchOptions } from './launch-options.js';
import { prepareLiveAutomationFiles } from './live-env.js';
import { runDesktopPreflight } from './preflight.js';
import { loadCloudflaredConfig } from './cloudflared-config.js';
import { sanitizeSpawnEnv } from './runtime-utils.js';
import { AccountManager } from '../../src/core/accounts.js';

const require = createRequire(import.meta.url);

export function resolveDesktopProjectRoot() {
  const __filename = fileURLToPath(import.meta.url);
  return path.resolve(path.dirname(__filename), '..', '..');
}

export async function prepareLiveDesktopSession({
  projectRoot = resolveDesktopProjectRoot(),
  accountManager = new AccountManager(),
  pathExists,
  verifyElectron,
  verifyPlaywright,
  checkProxyHealth,
  checkTunnelProcess,
  defaultsPatch = {},
} = {}) {
  const accounts = await accountManager?.loadAccounts?.() || {};
  const baseSettingsStore = createDesktopSettingsStore({ projectRoot });
  const currentSettings = await baseSettingsStore.get();
  const cloudflaredConfig = await loadCloudflaredConfig(currentSettings.tunnel?.configPath).catch(() => null);
  const inferredDefaultAccountAlias = defaultsPatch.proxy?.defaultAccountAlias
    || Object.keys(accounts)[0]
    || '';

  await baseSettingsStore.update({
    ...defaultsPatch,
    proxy: {
      ...(defaultsPatch.proxy || {}),
      defaultAccountAlias: inferredDefaultAccountAlias,
    },
    tunnel: {
      ...(defaultsPatch.tunnel || {}),
      tunnelId: defaultsPatch.tunnel?.tunnelId
        || currentSettings.tunnel?.tunnelId
        || cloudflaredConfig?.tunnelId
        || '',
      hostname: defaultsPatch.tunnel?.hostname
        || currentSettings.tunnel?.hostname
        || cloudflaredConfig?.hostname
        || '',
      credentialsFile: defaultsPatch.tunnel?.credentialsFile
        || currentSettings.tunnel?.credentialsFile
        || cloudflaredConfig?.credentialsFile
        || '',
      tunnelName: defaultsPatch.tunnel?.tunnelName
        || currentSettings.tunnel?.tunnelName
        || '',
    },
  });

  const prepared = await prepareLiveAutomationFiles({ projectRoot });
  const launchOptions = resolveDesktopLaunchOptions({
    env: prepared.env,
    projectRoot,
  });
  const liveSettingsStore = createDesktopSettingsStore({
    projectRoot,
    configPath: launchOptions.configPath,
    secretsPath: launchOptions.secretsPath,
  });
  const report = await runDesktopPreflight({
    launchOptions,
    settingsStore: liveSettingsStore,
    accountManager: accountManager ? {
      async loadAccounts() {
        return accounts;
      },
    } : undefined,
    pathExists,
    verifyElectron,
    verifyPlaywright,
    checkProxyHealth,
    checkTunnelProcess,
  });

  return {
    projectRoot,
    prepared,
    launchOptions,
    settingsStore: liveSettingsStore,
    report,
  };
}

export function getElectronBinaryPath() {
  return require('electron');
}

export function getNpxCommand() {
  return process.platform === 'win32' ? 'npx.cmd' : 'npx';
}

export function getPlaywrightCliPath(projectRoot = resolveDesktopProjectRoot()) {
  return path.join(projectRoot, 'node_modules', '@playwright', 'test', 'cli.js');
}

export async function runCommand(command, args, options = {}) {
  const child = spawn(command, args, {
    cwd: options.cwd,
    env: sanitizeSpawnEnv(options.env || process.env),
    stdio: options.stdio || 'inherit',
    windowsHide: true,
  });

  const exitCode = await new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', resolve);
  });

  if (typeof exitCode === 'number' && exitCode !== 0) {
    const error = new Error(`${command} exited with code ${exitCode}`);
    error.exitCode = exitCode;
    throw error;
  }
}

export default {
  resolveDesktopProjectRoot,
  prepareLiveDesktopSession,
  getElectronBinaryPath,
  getNpxCommand,
  getPlaywrightCliPath,
  runCommand,
};
