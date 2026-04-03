import fs from 'node:fs/promises';
import path from 'node:path';
import { AccountManager } from '../../src/core/accounts.js';
import { runBufferedCommand } from './runtime-utils.js';

async function defaultPathExists(targetPath) {
  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

async function defaultVerifyElectron() {
  const { default: electron } = await import('electron/package.json', {
    with: { type: 'json' },
  });
  return {
    ok: true,
    version: electron.version,
  };
}

async function defaultVerifyPlaywright() {
  const { default: playwright } = await import('playwright/package.json', {
    with: { type: 'json' },
  });
  return {
    ok: true,
    version: playwright.version,
  };
}

async function defaultCheckProxyHealth({ host, port, timeoutMs = 2500 }) {
  const url = `http://${host}:${port}/health`;

  try {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await response.text();

    let body = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = text ? { raw: text } : null;
    }

    return {
      running: true,
      healthy: response.ok && String(body?.status || '').toLowerCase() === 'ok',
      statusCode: response.status,
      status: body?.status || '',
      body,
      url,
    };
  } catch (error) {
    return {
      running: false,
      error: error?.message || String(error),
      url,
    };
  }
}

async function defaultCheckTunnelProcess({ executablePath }) {
  const processName = path.basename(String(executablePath || '').trim() || (process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared'));

  try {
    if (process.platform === 'win32') {
      const output = await runBufferedCommand('tasklist', [
        '/FI',
        `IMAGENAME eq ${processName}`,
        '/FO',
        'CSV',
        '/NH',
      ]);
      const firstLine = output
        .split(/\r?\n/)
        .map((line) => line.trim())
        .find((line) => line && !/^INFO:/i.test(line));

      if (!firstLine) {
        return {
          running: false,
          processName,
        };
      }

      const match = firstLine.match(/^"[^"]+","(\d+)"/);
      return {
        running: true,
        processName,
        pid: match ? Number.parseInt(match[1], 10) : null,
      };
    }

    const output = await runBufferedCommand('pgrep', ['-x', processName.replace(/\.exe$/i, '')]);
    const firstPid = output
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean);

    return {
      running: Boolean(firstPid),
      processName,
      pid: firstPid ? Number.parseInt(firstPid, 10) : null,
    };
  } catch (error) {
    if (error?.exitCode === 1) {
      return {
        running: false,
        processName,
      };
    }

    if (String(error?.message || '').match(/INFO: No tasks are running/i)) {
      return {
        running: false,
        processName,
      };
    }

    return {
      running: false,
      processName,
      error: error?.message || String(error),
    };
  }
}

function normalizeProxyProbe(result, host, port) {
  const url = result?.url || `http://${host}:${port}/health`;

  if (!result) {
    return {
      running: false,
      url,
    };
  }

  if (typeof result.running === 'boolean') {
    return {
      url,
      ...result,
    };
  }

  const hasReachabilitySignal = (
    Object.hasOwn(result, 'status')
    || Object.hasOwn(result, 'statusCode')
    || Object.hasOwn(result, 'healthy')
    || Object.hasOwn(result, 'body')
    || Object.hasOwn(result, 'ok')
  );

  return {
    url,
    ...result,
    running: hasReachabilitySignal,
  };
}

function normalizeTunnelProbe(result, executablePath) {
  const processName = result?.processName
    || path.basename(String(executablePath || '').trim() || (process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared'));

  if (!result) {
    return {
      running: false,
      processName,
    };
  }

  if (typeof result.running === 'boolean') {
    return {
      processName,
      ...result,
    };
  }

  return {
    processName,
    ...result,
    running: Boolean(result.pid),
  };
}

export async function runDesktopPreflight({
  launchOptions,
  settingsStore,
  accountManager = new AccountManager(),
  pathExists = defaultPathExists,
  verifyElectron = defaultVerifyElectron,
  verifyPlaywright = defaultVerifyPlaywright,
  checkProxyHealth = defaultCheckProxyHealth,
  checkTunnelProcess = defaultCheckTunnelProcess,
} = {}) {
  if (!launchOptions) {
    throw new Error('launchOptions is required');
  }

  if (!settingsStore) {
    throw new Error('settingsStore is required');
  }

  const settings = await settingsStore.get();
  const accounts = await accountManager.loadAccounts();
  const defaultAccountAlias = String(settings.proxy?.defaultAccountAlias || '').trim();
  const resolvedTunnelHandle = String(settings.tunnel?.tunnelName || settings.tunnel?.tunnelId || '').trim();

  const [configOk, secretsOk, cloudflaredOk, electron, playwright, proxyProbe, tunnelProbe] = await Promise.all([
    pathExists(launchOptions.configPath),
    pathExists(launchOptions.secretsPath),
    pathExists(settings.tunnel?.cloudflaredPath),
    verifyElectron(),
    verifyPlaywright(),
    checkProxyHealth({
      host: settings.proxy?.host || '127.0.0.1',
      port: settings.proxy?.port || 8787,
    }),
    checkTunnelProcess({
      executablePath: settings.tunnel?.cloudflaredPath,
    }),
  ]);
  const externalProxy = normalizeProxyProbe(
    proxyProbe,
    settings.proxy?.host || '127.0.0.1',
    settings.proxy?.port || 8787,
  );
  const externalTunnel = normalizeTunnelProbe(
    tunnelProbe,
    settings.tunnel?.cloudflaredPath,
  );

  const report = {
    ok: false,
    electron,
    playwright,
    paths: {
      config: {
        path: launchOptions.configPath,
        ok: configOk,
      },
      secrets: {
        path: launchOptions.secretsPath,
        ok: secretsOk,
      },
      cloudflared: {
        path: settings.tunnel?.cloudflaredPath || '',
        ok: cloudflaredOk,
      },
    },
    accounts: {
      count: Object.keys(accounts).length,
      defaultAccountAlias,
      hasDefaultAccount: Boolean(defaultAccountAlias && accounts[defaultAccountAlias]),
    },
    external: {
      proxy: externalProxy,
      tunnel: externalTunnel,
    },
  };

  const issues = [];
  if (!electron?.ok) {
    issues.push('Electron dependency is not available');
  }

  if (!playwright?.ok) {
    issues.push('Playwright dependency is not available');
  }

  if (!configOk) {
    issues.push(`Live config file not found at ${launchOptions.configPath}`);
  }

  if (!secretsOk) {
    issues.push(`Live secrets file not found at ${launchOptions.secretsPath}`);
  }

  if (!cloudflaredOk) {
    issues.push(`cloudflared executable not found at ${settings.tunnel?.cloudflaredPath || '(unset)'}`);
  }

  if (Object.keys(accounts).length === 0) {
    issues.push('No saved account was found for live desktop automation');
  }

  if (!defaultAccountAlias) {
    issues.push('A default account must be configured for live desktop automation');
  } else if (!accounts[defaultAccountAlias]) {
    issues.push(`The configured default account "${defaultAccountAlias}" was not found in saved accounts`);
  }

  if (!resolvedTunnelHandle) {
    issues.push('A tunnel name or tunnel id must be configured for live desktop automation');
  }

  if (externalProxy.running) {
    issues.push(`The proxy is already running externally at ${externalProxy.url}. Stop the existing proxy before running live desktop automation.`);
  }

  if (externalTunnel.running) {
    const tunnelDetails = externalTunnel.pid
      ? `${externalTunnel.processName} (pid ${externalTunnel.pid})`
      : externalTunnel.processName;
    issues.push(`The Cloudflare tunnel is already running externally via ${tunnelDetails}. Stop the existing tunnel before running live desktop automation.`);
  }

  if (issues.length > 0) {
    const error = new Error(issues.join('; '));
    error.report = report;
    throw error;
  }

  report.ok = true;
  return report;
}

export default runDesktopPreflight;
