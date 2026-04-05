import path from 'node:path';
import config from '../config.js';

const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_PORT = 8787;
const DEFAULT_PARALLEL_PER_RUN = 2;
const DEFAULT_MAX_ACTIVE_RUNS = 1;
const DEFAULT_OUTPUT_RETENTION_HOURS = 24;
const DEFAULT_JANITOR_SWEEP_MS = 5 * 60 * 1000;
const DEFAULT_HEADLESS = true;
const DEFAULT_WARM_SESSIONS_ENABLED = true;
const DEFAULT_WARM_SESSION_IDLE_TTL_MS = 30 * 60 * 1000;
const DEFAULT_VIDEO_GENERATION_TIMEOUT_MS = 5 * 60 * 1000;

function parsePositiveInteger(value, label, fallback) {
  if (value === undefined || value === null || value === '') {
    return fallback;
  }

  const parsed = Number.parseInt(value, 10);
  if (Number.isNaN(parsed) || parsed < 1) {
    throw new Error(`${label} must be a positive integer`);
  }

  return parsed;
}

function parseTokens(rawTokens) {
  if (!rawTokens) {
    return new Set();
  }

  return new Set(
    rawTokens
      .split(',')
      .map((token) => token.trim())
      .filter(Boolean),
  );
}

function parseBoolean(value, fallback) {
  if (value === undefined || value === null || value === '') {
    return fallback;
  }

  const normalized = String(value).trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(normalized)) {
    return true;
  }

  if (['0', 'false', 'no', 'off'].includes(normalized)) {
    return false;
  }

  throw new Error(`Invalid boolean value "${value}"`);
}

function resolveInput(input) {
  if (!input) {
    return {
      env: process.env,
      projectRoot: config.PROJECT_ROOT,
    };
  }

  if ('env' in input || 'projectRoot' in input) {
    return {
      env: input.env || process.env,
      projectRoot: input.projectRoot || config.PROJECT_ROOT,
    };
  }

  return {
    env: input,
    projectRoot: config.PROJECT_ROOT,
  };
}

export function readApiSettings(input) {
  const { env, projectRoot } = resolveInput(input);

  return {
    host: env.GROK_BATCH_API_HOST || DEFAULT_HOST,
    port: parsePositiveInteger(env.GROK_BATCH_API_PORT, 'GROK_BATCH_API_PORT', DEFAULT_PORT),
    allowedTokens: parseTokens(env.GROK_BATCH_API_TOKENS),
    defaultAccountAlias: (env.GROK_BATCH_API_DEFAULT_ACCOUNT || '').trim(),
    defaultParallelPerRun: parsePositiveInteger(
      env.GROK_BATCH_API_DEFAULT_PARALLEL,
      'GROK_BATCH_API_DEFAULT_PARALLEL',
      DEFAULT_PARALLEL_PER_RUN,
    ),
    maxActiveRunsGlobal: parsePositiveInteger(
      env.GROK_BATCH_API_MAX_ACTIVE_RUNS,
      'GROK_BATCH_API_MAX_ACTIVE_RUNS',
      DEFAULT_MAX_ACTIVE_RUNS,
    ),
    outputRetentionHours: parsePositiveInteger(
      env.GROK_BATCH_API_OUTPUT_RETENTION_HOURS,
      'GROK_BATCH_API_OUTPUT_RETENTION_HOURS',
      DEFAULT_OUTPUT_RETENTION_HOURS,
    ),
    janitorSweepIntervalMs: parsePositiveInteger(
      env.GROK_BATCH_API_JANITOR_SWEEP_MS,
      'GROK_BATCH_API_JANITOR_SWEEP_MS',
      DEFAULT_JANITOR_SWEEP_MS,
    ),
    dataDir: path.resolve(projectRoot, env.GROK_BATCH_API_DATA_DIR || 'api-data'),
    headless: parseBoolean(env.GROK_BATCH_API_HEADLESS, DEFAULT_HEADLESS),
    warmSessionsEnabled: parseBoolean(
      env.GROK_BATCH_API_WARM_SESSIONS_ENABLED,
      DEFAULT_WARM_SESSIONS_ENABLED,
    ),
    warmSessionIdleTtlMs: parsePositiveInteger(
      env.GROK_BATCH_API_WARM_SESSION_IDLE_TTL_MS,
      'GROK_BATCH_API_WARM_SESSION_IDLE_TTL_MS',
      DEFAULT_WARM_SESSION_IDLE_TTL_MS,
    ),
    videoGenerationTimeoutMs: parsePositiveInteger(
      env.GROK_BATCH_API_VIDEO_GENERATION_TIMEOUT_MS,
      'GROK_BATCH_API_VIDEO_GENERATION_TIMEOUT_MS',
      DEFAULT_VIDEO_GENERATION_TIMEOUT_MS,
    ),
  };
}

export default readApiSettings;
