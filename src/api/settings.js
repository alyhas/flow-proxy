import path from 'node:path';
import config from '../config.js';

const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_PORT = 8787;
const DEFAULT_PARALLEL_PER_RUN = 2;
const DEFAULT_MAX_ACTIVE_RUNS = 1;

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

export function readApiSettings(input = {}) {
  const { env, projectRoot } = resolveInput(input);

  return {
    host: env.GROK_BATCH_API_HOST || DEFAULT_HOST,
    port: parsePositiveInteger(env.GROK_BATCH_API_PORT, 'GROK_BATCH_API_PORT', DEFAULT_PORT),
    allowedTokens: parseTokens(env.GROK_BATCH_API_TOKENS),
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
    dataDir: path.resolve(projectRoot, env.GROK_BATCH_API_DATA_DIR || 'api-data'),
  };
}

export default readApiSettings;
