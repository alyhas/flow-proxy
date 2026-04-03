import config from '../config.js';
import { AccountManager } from './accounts.js';
import { ParallelRunner } from './parallel-runner.js';

const MIN_COUNT = 1;
const MAX_COUNT = 1000;
const MIN_PARALLEL = 1;
const MAX_PARALLEL = 100;

function validateRequiredText(value, flagName) {
  if (!value) {
    throw new Error(`${flagName} is required (or specify in config file)`);
  }
}

function parseBoundedInteger(value, label, defaultValue, min, max) {
  const normalizedValue = value ?? defaultValue;
  const parsed = parseInt(normalizedValue, 10);

  if (Number.isNaN(parsed) || parsed < min || parsed > max) {
    throw new Error(`${label} must be between ${min} and ${max}`);
  }

  return parsed;
}

function parseExtendFromTime(value) {
  if (value === undefined || value === null || value === '') {
    return null;
  }

  const parsed = parseFloat(value);
  if (Number.isNaN(parsed) || parsed < 0) {
    throw new Error('--extend-from-time must be a non-negative number (seconds)');
  }

  return parsed;
}

function parseExactDuration(value) {
  if (value === undefined || value === null || value === '') {
    return null;
  }

  const normalized = String(value).trim();
  if (normalized !== '6' && normalized !== '10') {
    throw new Error('duration must be 6 or 10');
  }

  return Number(normalized);
}

function parseExactQuality(value) {
  if (value === undefined || value === null || value === '') {
    return null;
  }

  const normalized = String(value).trim().toLowerCase();
  if (normalized !== '480p' && normalized !== '720p') {
    throw new Error('quality must be 480p or 720p');
  }

  return normalized;
}

function applyExactSelections(target, options) {
  const duration = parseExactDuration(options.duration);
  const quality = parseExactQuality(options.quality);

  if (duration !== null) {
    target.duration = duration;
  }

  if (quality !== null) {
    target.quality = quality;
  }

  return target;
}

function validateDownloadOptions(options) {
  if (options.autoUpscale && !options.autoDownload) {
    throw new Error('--auto-upscale requires --auto-download to be enabled');
  }

  if (options.autoDelete && !options.autoDownload) {
    throw new Error('--auto-delete requires --auto-download to be enabled');
  }
}

function validatePermalink(permalink) {
  if (!permalink.includes('grok.com/imagine')) {
    throw new Error('Permalink must be a Grok Imagine URL');
  }
}

async function validateAccount(accountManager, account) {
  const exists = await accountManager.accountExists(account);
  if (!exists) {
    throw new Error(`Account "${account}" not found. Run "grok-batch accounts add ${account}" first.`);
  }
}

function normalizeBatchOptions(options, appConfig) {
  validateRequiredText(options.account, '--account');
  validateRequiredText(options.permalink, '--permalink');
  validateRequiredText(options.prompt, '--prompt');
  validateDownloadOptions(options);
  validatePermalink(options.permalink);

  return applyExactSelections({
    accountAlias: options.account,
    permalink: options.permalink,
    prompt: options.prompt,
    batchSize: parseBoundedInteger(options.count, 'Count', appConfig.DEFAULT_BATCH_SIZE, MIN_COUNT, MAX_COUNT),
    jobName: options.jobName,
    parallelism: parseBoundedInteger(options.parallel, 'Parallel', 1, MIN_PARALLEL, MAX_PARALLEL),
    autoDownload: Boolean(options.autoDownload),
    autoUpscale: Boolean(options.autoUpscale),
    autoDelete: Boolean(options.autoDelete),
    autoExtend: Boolean(options.autoExtend),
    extendFromTime: parseExtendFromTime(options.extendFromTime),
    downloadAndDeleteRemainingVideos: Boolean(
      options.downloadAndDeleteRemainingVideos ?? options.downloadAndDeleteRemaining
    ),
    maxExtendMode: false,
  }, options);
}

function normalizeMaxExtendOptions(options) {
  validateRequiredText(options.account, '--account');
  validateRequiredText(options.permalink, '--permalink');
  validateRequiredText(options.prompt, '--prompt');
  validateDownloadOptions(options);
  validatePermalink(options.permalink);

  return applyExactSelections({
    accountAlias: options.account,
    permalink: options.permalink,
    prompt: options.prompt,
    batchSize: parseBoundedInteger(options.count, 'Count', 1, MIN_COUNT, MAX_COUNT),
    jobName: options.jobName,
    parallelism: parseBoundedInteger(options.parallel, 'Parallel', 1, MIN_PARALLEL, MAX_PARALLEL),
    autoDownload: Boolean(options.autoDownload),
    autoUpscale: Boolean(options.autoUpscale),
    autoDelete: Boolean(options.autoDelete),
    extendFromTime: parseExtendFromTime(options.extendFromTime),
    maxExtendMode: true,
  }, options);
}

export function createRunService({
  accountManager = new AccountManager(),
  runnerFactory = (options) => new ParallelRunner(options),
  config: appConfig = config,
} = {}) {
  async function executeRun(options, normalizeOptions, hooks = {}) {
    const runnerMeta = normalizeOptions(options, appConfig);

    await validateAccount(accountManager, options.account);

    if (hooks.onPrepared) {
      await hooks.onPrepared({ runnerMeta });
    }

    const runner = runnerFactory(runnerMeta);
    await runner.init();
    const summary = await runner.start();

    await accountManager.updateLastUsed(options.account);

    return { summary, runnerMeta };
  }

  return {
    runBatch(options, hooks) {
      return executeRun(options, normalizeBatchOptions, hooks);
    },
    runMaxExtend(options, hooks) {
      return executeRun(options, normalizeMaxExtendOptions, hooks);
    },
  };
}

export default createRunService;
