import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { deepMerge } from './runtime-utils.js';

const DEFAULT_PROXY_HOST = '127.0.0.1';
const DEFAULT_PROXY_PORT = 8787;
const DEFAULT_PARALLEL_PER_RUN = 2;
const DEFAULT_MAX_ACTIVE_RUNS = 1;
const DEFAULT_OUTPUT_RETENTION_HOURS = 24;
const DEFAULT_JANITOR_SWEEP_MS = 5 * 60 * 1000;
const DEFAULT_REFRESH_INTERVAL_MS = 4000;
const DEFAULT_CLOUDFLARED_PATH = 'C:\\Program Files (x86)\\cloudflared\\cloudflared.exe';
const DEFAULT_PROXY_HEADLESS = true;
const DEFAULT_WARM_SESSIONS_ENABLED = true;
const DEFAULT_WARM_SESSION_IDLE_TTL_MS = 30 * 60 * 1000;
const DEFAULT_VIDEO_GENERATION_TIMEOUT_MS = 5 * 60 * 1000;

function getDefaultDesktopSettings(projectRoot) {
  const cloudflareDir = path.join(os.homedir(), '.cloudflared');

  return {
    proxy: {
      host: DEFAULT_PROXY_HOST,
      port: DEFAULT_PROXY_PORT,
      defaultAccountAlias: '',
      defaultParallelPerRun: DEFAULT_PARALLEL_PER_RUN,
      maxActiveRunsGlobal: DEFAULT_MAX_ACTIVE_RUNS,
      outputRetentionHours: DEFAULT_OUTPUT_RETENTION_HOURS,
      janitorSweepIntervalMs: DEFAULT_JANITOR_SWEEP_MS,
      headless: DEFAULT_PROXY_HEADLESS,
      warmSessionsEnabled: DEFAULT_WARM_SESSIONS_ENABLED,
      warmSessionIdleTtlMs: DEFAULT_WARM_SESSION_IDLE_TTL_MS,
      videoGenerationTimeoutMs: DEFAULT_VIDEO_GENERATION_TIMEOUT_MS,
      dataDir: path.resolve(projectRoot, 'api-data'),
      apiToken: '',
    },
    tunnel: {
      cloudflaredPath: DEFAULT_CLOUDFLARED_PATH,
      tunnelName: '',
      tunnelId: '',
      hostname: '',
      configPath: path.join(cloudflareDir, 'config.yml'),
      credentialsFile: '',
      certPath: path.join(cloudflareDir, 'cert.pem'),
    },
    app: {
      refreshIntervalMs: DEFAULT_REFRESH_INTERVAL_MS,
    },
  };
}

function parsePositiveInteger(value, label, fallback) {
  if (value === undefined || value === null || value === '') {
    return fallback;
  }

  const parsed = Number.parseInt(String(value), 10);
  if (Number.isNaN(parsed) || parsed < 1) {
    throw new Error(`${label} must be a positive integer`);
  }

  return parsed;
}

function parseBoolean(value, label, fallback) {
  if (value === undefined || value === null || value === '') {
    return fallback;
  }

  if (typeof value === 'boolean') {
    return value;
  }

  const normalized = String(value).trim().toLowerCase();
  if (['true', '1', 'yes', 'on'].includes(normalized)) {
    return true;
  }

  if (['false', '0', 'no', 'off'].includes(normalized)) {
    return false;
  }

  throw new Error(`${label} must be a boolean`);
}

function normalizeString(value, fallback = '') {
  if (value === undefined || value === null) {
    return fallback;
  }

  return String(value).trim();
}

function normalizePath(projectRoot, value, fallback) {
  const resolvedValue = normalizeString(value, fallback);
  if (!resolvedValue) {
    return '';
  }

  return path.resolve(projectRoot, resolvedValue);
}

function normalizeSettings(projectRoot, input) {
  const defaults = getDefaultDesktopSettings(projectRoot);
  const merged = deepMerge(defaults, input || {});

  return {
    proxy: {
      host: normalizeString(merged.proxy?.host, defaults.proxy.host) || defaults.proxy.host,
      port: parsePositiveInteger(merged.proxy?.port, 'proxy.port', defaults.proxy.port),
      defaultAccountAlias: normalizeString(merged.proxy?.defaultAccountAlias),
      defaultParallelPerRun: parsePositiveInteger(
        merged.proxy?.defaultParallelPerRun,
        'proxy.defaultParallelPerRun',
        defaults.proxy.defaultParallelPerRun,
      ),
      maxActiveRunsGlobal: parsePositiveInteger(
        merged.proxy?.maxActiveRunsGlobal,
        'proxy.maxActiveRunsGlobal',
        defaults.proxy.maxActiveRunsGlobal,
      ),
      outputRetentionHours: parsePositiveInteger(
        merged.proxy?.outputRetentionHours,
        'proxy.outputRetentionHours',
        defaults.proxy.outputRetentionHours,
      ),
      janitorSweepIntervalMs: parsePositiveInteger(
        merged.proxy?.janitorSweepIntervalMs,
        'proxy.janitorSweepIntervalMs',
        defaults.proxy.janitorSweepIntervalMs,
      ),
      headless: parseBoolean(merged.proxy?.headless, 'proxy.headless', defaults.proxy.headless),
      warmSessionsEnabled: parseBoolean(
        merged.proxy?.warmSessionsEnabled,
        'proxy.warmSessionsEnabled',
        defaults.proxy.warmSessionsEnabled,
      ),
      warmSessionIdleTtlMs: parsePositiveInteger(
        merged.proxy?.warmSessionIdleTtlMs,
        'proxy.warmSessionIdleTtlMs',
        defaults.proxy.warmSessionIdleTtlMs,
      ),
      videoGenerationTimeoutMs: parsePositiveInteger(
        merged.proxy?.videoGenerationTimeoutMs,
        'proxy.videoGenerationTimeoutMs',
        defaults.proxy.videoGenerationTimeoutMs,
      ),
      dataDir: normalizePath(projectRoot, merged.proxy?.dataDir, defaults.proxy.dataDir),
      apiToken: normalizeString(merged.proxy?.apiToken),
    },
    tunnel: {
      cloudflaredPath: normalizeString(merged.tunnel?.cloudflaredPath, defaults.tunnel.cloudflaredPath) || defaults.tunnel.cloudflaredPath,
      tunnelName: normalizeString(merged.tunnel?.tunnelName),
      tunnelId: normalizeString(merged.tunnel?.tunnelId),
      hostname: normalizeString(merged.tunnel?.hostname),
      configPath: normalizePath(projectRoot, merged.tunnel?.configPath, defaults.tunnel.configPath),
      credentialsFile: normalizePath(projectRoot, merged.tunnel?.credentialsFile, defaults.tunnel.credentialsFile),
      certPath: normalizePath(projectRoot, merged.tunnel?.certPath, defaults.tunnel.certPath),
    },
    app: {
      refreshIntervalMs: parsePositiveInteger(
        merged.app?.refreshIntervalMs,
        'app.refreshIntervalMs',
        defaults.app.refreshIntervalMs,
      ),
    },
  };
}

async function readJson(filePath) {
  try {
    const content = await fs.readFile(filePath, 'utf-8');
    return JSON.parse(content);
  } catch (error) {
    if (error.code === 'ENOENT') {
      return {};
    }

    throw error;
  }
}

async function writeJson(filePath, value) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, JSON.stringify(value, null, 2));
}

function splitSettings(fullSettings) {
  return {
    config: {
      proxy: {
        host: fullSettings.proxy.host,
        port: fullSettings.proxy.port,
        defaultAccountAlias: fullSettings.proxy.defaultAccountAlias,
        defaultParallelPerRun: fullSettings.proxy.defaultParallelPerRun,
        maxActiveRunsGlobal: fullSettings.proxy.maxActiveRunsGlobal,
        outputRetentionHours: fullSettings.proxy.outputRetentionHours,
        janitorSweepIntervalMs: fullSettings.proxy.janitorSweepIntervalMs,
        headless: fullSettings.proxy.headless,
        warmSessionsEnabled: fullSettings.proxy.warmSessionsEnabled,
        warmSessionIdleTtlMs: fullSettings.proxy.warmSessionIdleTtlMs,
        videoGenerationTimeoutMs: fullSettings.proxy.videoGenerationTimeoutMs,
        dataDir: fullSettings.proxy.dataDir,
      },
      tunnel: {
        cloudflaredPath: fullSettings.tunnel.cloudflaredPath,
        tunnelName: fullSettings.tunnel.tunnelName,
        tunnelId: fullSettings.tunnel.tunnelId,
        hostname: fullSettings.tunnel.hostname,
        configPath: fullSettings.tunnel.configPath,
        credentialsFile: fullSettings.tunnel.credentialsFile,
        certPath: fullSettings.tunnel.certPath,
      },
      app: {
        refreshIntervalMs: fullSettings.app.refreshIntervalMs,
      },
    },
    secrets: {
      proxy: {
        apiToken: fullSettings.proxy.apiToken,
      },
    },
  };
}

export function maskDesktopSettings(settings) {
  const masked = {
    ...settings,
    proxy: {
      ...settings.proxy,
      hasApiToken: Boolean(settings.proxy.apiToken),
    },
  };

  delete masked.proxy.apiToken;
  return masked;
}

export function createDesktopSettingsStore({
  projectRoot,
  configPath = path.resolve(projectRoot, 'api-data', 'desktop', 'console-config.json'),
  secretsPath = path.resolve(projectRoot, 'api-data', 'desktop', 'console-secrets.json'),
} = {}) {
  if (!projectRoot) {
    throw new Error('projectRoot is required');
  }

  async function loadFullSettings() {
    const config = await readJson(configPath);
    const secrets = await readJson(secretsPath);
    return normalizeSettings(projectRoot, deepMerge(config, secrets));
  }

  return {
    async get() {
      return loadFullSettings();
    },

    async getMasked() {
      const settings = await loadFullSettings();
      return maskDesktopSettings(settings);
    },

    async validate(patch) {
      const current = await loadFullSettings();
      return normalizeSettings(projectRoot, deepMerge(current, patch || {}));
    },

    async update(patch) {
      const normalized = await this.validate(patch);
      const { config, secrets } = splitSettings(normalized);
      await writeJson(configPath, config);
      await writeJson(secretsPath, secrets);
      return normalized;
    },

    async buildProxyEnv() {
      const settings = await loadFullSettings();
      return {
        GROK_BATCH_API_HOST: settings.proxy.host,
        GROK_BATCH_API_PORT: String(settings.proxy.port),
        GROK_BATCH_API_TOKENS: settings.proxy.apiToken,
        GROK_BATCH_API_DEFAULT_ACCOUNT: settings.proxy.defaultAccountAlias,
        GROK_BATCH_API_DEFAULT_PARALLEL: String(settings.proxy.defaultParallelPerRun),
        GROK_BATCH_API_MAX_ACTIVE_RUNS: String(settings.proxy.maxActiveRunsGlobal),
        GROK_BATCH_API_OUTPUT_RETENTION_HOURS: String(settings.proxy.outputRetentionHours),
        GROK_BATCH_API_JANITOR_SWEEP_MS: String(settings.proxy.janitorSweepIntervalMs),
        GROK_BATCH_API_HEADLESS: String(settings.proxy.headless),
        GROK_BATCH_API_WARM_SESSIONS_ENABLED: String(settings.proxy.warmSessionsEnabled),
        GROK_BATCH_API_WARM_SESSION_IDLE_TTL_MS: String(settings.proxy.warmSessionIdleTtlMs),
        GROK_BATCH_API_VIDEO_GENERATION_TIMEOUT_MS: String(settings.proxy.videoGenerationTimeoutMs),
        GROK_BATCH_API_DATA_DIR: settings.proxy.dataDir,
      };
    },
  };
}

export default createDesktopSettingsStore;
