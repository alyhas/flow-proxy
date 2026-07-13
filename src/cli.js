#!/usr/bin/env node

import { Command } from 'commander';
import chalk from 'chalk';
import fs from 'fs/promises';
import path from 'path';
import { AccountManager } from './core/accounts.js';
import { AutoRunner } from './core/auto-runner.js';
import {
  mergeMaxExtendOptionsWithConfig,
  mergeStartRunOptionsWithConfig,
} from './core/cli-run-options.js';
import { createRunService } from './core/run-service.js';
import { selectNewestImageFromDownloads } from './flow/downloads-image.js';
import {
  buildDefaultFlowProfileDir,
  defaultDownloadsDir,
  defaultSimpleVideoSettings,
  openGoogleFlowLoginSession,
  runGoogleFlowImageToVideo,
} from './flow/google-flow-automation.js';
import {
  DEFAULT_FLOW_PROXY_HOST,
  DEFAULT_FLOW_PROXY_PORT,
  startFlowProxyServer,
} from './flow/flow-proxy-server.js';
import {
  DEFAULT_FLOW_CONSUMER_HOST,
  DEFAULT_FLOW_CONSUMER_PORT,
  createFlowConsumerPortalHandler,
  startFlowConsumerPortalServer,
} from './flow/consumer-portal-server.js';
import config from './config.js';

const program = new Command();
const runService = createRunService({ config });

async function getGitCommitHash() {
  try {
    const headPath = path.join(config.PROJECT_ROOT, '.git', 'HEAD');
    const head = (await fs.readFile(headPath, 'utf-8')).trim();
    if (head.startsWith('ref:')) {
      const ref = head.split(' ')[1];
      const refPath = path.join(config.PROJECT_ROOT, '.git', ref);
      return (await fs.readFile(refPath, 'utf-8')).trim();
    }
    return head;
  } catch {
    return null;
  }
}

async function getCodeVersionLabel() {
  let pkgVersion = null;
  try {
    const pkgPath = path.join(config.PROJECT_ROOT, 'package.json');
    const pkg = JSON.parse(await fs.readFile(pkgPath, 'utf-8'));
    pkgVersion = pkg?.version || null;
  } catch {
    // Ignore version lookup errors
  }

  const hash = await getGitCommitHash();
  if (pkgVersion && hash) return `v${pkgVersion} (${hash.slice(0, 7)})`;
  if (pkgVersion) return `v${pkgVersion}`;
  if (hash) return hash.slice(0, 7);
  return 'unknown';
}

function resolveCliPath(value) {
  return path.resolve(String(value));
}

function parsePositiveIntegerOption(value, name) {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed < 1) {
    throw new Error(`${name} must be a positive integer`);
  }
  return parsed;
}

program
  .name('grok-batch')
  .description('Local batch image-to-video generator for Grok Imagine')
  .version('1.0.0');

/**
 * Account management commands
 */
const accounts = program.command('accounts').description('Manage account profiles');

accounts
  .command('add <alias>')
  .description('Add a new account by logging in via browser')
  .action(async (alias) => {
    try {
      const manager = new AccountManager();
      await manager.addAccount(alias);
    } catch (error) {
      console.error(chalk.red(`\n✗ Error: ${error.message}\n`));
      process.exit(1);
    }
  });

accounts
  .command('list')
  .description('List all configured accounts')
  .action(async () => {
    try {
      const manager = new AccountManager();
      await manager.listAccounts();
    } catch (error) {
      console.error(chalk.red(`\n✗ Error: ${error.message}\n`));
      process.exit(1);
    }
  });

/**
 * Run commands
 */
const run = program.command('run').description('Manage batch runs');

run
  .command('start')
  .description('Start a new batch generation run')
  .option('--config <path>', 'Load config from JSON file')
  .option('--account <alias>', 'Account alias to use')
  .option('--permalink <url>', 'Grok image permalink URL')
  .option('--prompt <text>', 'Prompt for video generation')
  .option('--count <number>', 'Number of videos to generate', String(config.DEFAULT_BATCH_SIZE))
  .option('--job-name <name>', 'Custom job name (default: auto-generated)')
  .option('--parallel <count>', 'Number of parallel workers (1-100)', '1')
  .option('--auto-download', 'Automatically download generated videos', true)
  .option('--auto-upscale', 'Automatically upscale videos to HD (requires --auto-download)', true)
  .option('--auto-delete', 'Automatically delete videos after download (requires --auto-download)', false)
  .option('--auto-extend', 'Extend each video to max duration (30s) after generation', false)
  .option('--extend-from-time <seconds>', 'Seek to this timestamp (seconds) and extend from that frame instead of from the end')
  .option('--download-and-delete-remaining', 'Download and delete any remaining videos at end of run (forces --auto-download and --auto-delete)', false)
  .action(async (options) => {
    try {
      // Load config file if specified
      if (options.config) {
        console.log(chalk.gray(`Loading config from: ${options.config}\n`));
        const configData = JSON.parse(await fs.readFile(options.config, 'utf-8'));
        options = mergeStartRunOptionsWithConfig({
          options,
          configData,
          defaultBatchSize: config.DEFAULT_BATCH_SIZE,
        });
      }

      await runService.runBatch(options, {
        async onPrepared({ runnerMeta }) {
          console.log(chalk.blue('\n🚀 Starting batch run...\n'));
          console.log(chalk.gray(`Code version: ${await getCodeVersionLabel()}`));
          console.log(chalk.gray(`Account: ${runnerMeta.accountAlias}`));
          console.log(chalk.gray(`Permalink: ${runnerMeta.permalink}`));
          console.log(chalk.gray(`Batch size: ${runnerMeta.batchSize}`));
          console.log(chalk.gray(`Parallelism: ${runnerMeta.parallelism} workers`));
          if (runnerMeta.autoExtend) {
            console.log(chalk.gray(`Auto-extend: enabled (target ${config.MAX_VIDEO_DURATION}s)`));
          }
          if (runnerMeta.extendFromTime != null) {
            console.log(chalk.gray(`Extend from frame: ${runnerMeta.extendFromTime}s`));
          }
          if (runnerMeta.downloadAndDeleteRemainingVideos) {
            console.log(chalk.gray('Download and delete remaining: enabled (autoDownload and autoDelete forced to true)'));
          } else {
            if (runnerMeta.autoDownload) {
              console.log(chalk.gray('Auto-download: enabled'));
            }
            if (runnerMeta.autoUpscale) {
              console.log(chalk.gray('Auto-upscale: enabled'));
            }
            if (runnerMeta.autoDelete) {
              console.log(chalk.gray('Auto-delete: enabled'));
            }
          }
          console.log('');
        },
      });

    } catch (error) {
      console.error(chalk.red(`\n✗ Error: ${error.message}\n`));
      process.exit(1);
    }
  });

run
  .command('max-extend')
  .description('Extend an existing video to maximum duration (30s) with parallel branching')
  .option('--config <path>', 'Load config from JSON file')
  .option('--account <alias>', 'Account alias to use')
  .option('--permalink <url>', 'Existing video permalink (< 30s)')
  .option('--prompt <text>', 'Prompt for extension generations')
  .option('--count <number>', 'Number of independent extension chains', '1')
  .option('--job-name <name>', 'Custom job name (default: auto-generated)')
  .option('--parallel <count>', 'Number of parallel workers', '1')
  .option('--auto-download', 'Automatically download extended videos', true)
  .option('--auto-upscale', 'Automatically upscale videos to HD (requires --auto-download)', true)
  .option('--auto-delete', 'Automatically delete extensions after download (never deletes original)', false)
  .option('--extend-from-time <seconds>', 'Seek to this timestamp (seconds) and extend from that frame instead of from the end')
  .action(async (options) => {
    try {
      // Load config file if specified
      if (options.config) {
        console.log(chalk.gray(`Loading config from: ${options.config}\n`));
        const configData = JSON.parse(await fs.readFile(options.config, 'utf-8'));
        options = mergeMaxExtendOptionsWithConfig({
          options,
          configData,
        });
      }

      await runService.runMaxExtend(options, {
        async onPrepared({ runnerMeta }) {
          console.log(chalk.blue('\n🔄 Starting max-extend run...\n'));
          console.log(chalk.gray(`Code version: ${await getCodeVersionLabel()}`));
          console.log(chalk.gray(`Account: ${runnerMeta.accountAlias}`));
          console.log(chalk.gray(`Source video: ${runnerMeta.permalink}`));
          console.log(chalk.gray(`Extension chains: ${runnerMeta.batchSize}`));
          console.log(chalk.gray(`Parallelism: ${runnerMeta.parallelism} workers`));
          console.log(chalk.gray(`Target: ${config.MAX_VIDEO_DURATION}s (max duration)`));
          if (runnerMeta.extendFromTime != null) {
            console.log(chalk.gray(`Extend from frame: ${runnerMeta.extendFromTime}s`));
          }
          if (runnerMeta.autoDownload) {
            console.log(chalk.gray('Auto-download: enabled'));
          }
          if (runnerMeta.autoUpscale) {
            console.log(chalk.gray('Auto-upscale: enabled'));
          }
          if (runnerMeta.autoDelete) {
            console.log(chalk.gray('Auto-delete: enabled (extensions only, original preserved)'));
          }
          console.log('');
        },
      });

    } catch (error) {
      console.error(chalk.red(`\n✗ Error: ${error.message}\n`));
      process.exit(1);
    }
  });

/**
 * Auto-run commands
 */
const autorun = program.command('autorun').description('Continuous scheduled batch runs');

autorun
  .command('start')
  .description('Start continuous auto-run session')
  .option('--interval <duration>', 'Time between cycles (e.g., 30m, 1h, 2h)', '2h')
  .option('--config-dir <path>', 'Directory containing config files', config.DEFAULT_AUTORUN_CONFIG_DIR)
  .option('--dry-run', 'Validate configs without running', false)
  .option('--run-once', 'Run all configs once and exit', false)
  .action(async (options) => {
    try {
      // Parse interval to milliseconds
      const intervalMs = AutoRunner.parseInterval(options.interval);

      // Create and start auto-runner
      const runner = new AutoRunner({
        intervalMs,
        configDir: options.configDir,
        dryRun: options.dryRun,
        runOnce: options.runOnce,
      });

      await runner.start();
    } catch (error) {
      console.error(chalk.red(`\n✗ Error: ${error.message}\n`));
      process.exit(1);
    }
  });

/**
 * Google Flow commands
 */
const flow = program.command('flow').description('Google Flow simple video automation');

flow
  .command('auth')
  .description('Open a headed Google Flow browser to prepare the persistent profile')
  .option('--profile-dir <path>', 'Persistent Chrome profile directory', buildDefaultFlowProfileDir())
  .action(async (options) => {
    try {
      const profileDir = resolveCliPath(options.profileDir);
      await openGoogleFlowLoginSession({
        profileDir,
        logger: console,
      });
      console.log(chalk.green('\nGoogle Flow profile setup complete.\n'));
    } catch (error) {
      console.error(chalk.red(`\nError: ${error.message}\n`));
      process.exit(1);
    }
  });

flow
  .command('run')
  .description('Create a non-agent Google Flow image-to-video generation from a Downloads image')
  .option('--image <path>', 'Source image path. Defaults to the newest supported image in --downloads-dir')
  .option('--downloads-dir <path>', 'Directory to scan when --image is omitted', defaultDownloadsDir())
  .option('--prompt <text>', 'Video prompt sent to Flow', 'cinematic vertical product video, gentle camera push in, natural motion, clean studio lighting')
  .option('--profile-dir <path>', 'Persistent Chrome profile directory', buildDefaultFlowProfileDir())
  .option('--output-dir <path>', 'Evidence output directory', path.join(config.PROJECT_ROOT, 'output', 'google-flow'))
  .option('--timeout-ms <number>', 'Video generation timeout in milliseconds', String(config.FLOW_VIDEO_GENERATION_TIMEOUT))
  .option('--auth-wait-ms <number>', 'How long to wait for manual Google login if needed', String(10 * 60 * 1000))
  .option('--ratio <ratio>', 'Simple video ratio', defaultSimpleVideoSettings.ratio)
  .option('--count <count>', 'Simple video generation count', defaultSimpleVideoSettings.count)
  .option('--model <name>', 'Simple video model', defaultSimpleVideoSettings.model)
  .option('--duration <duration>', 'Simple video duration, such as 4s, 6s, 8s, or 10s', defaultSimpleVideoSettings.duration)
  .option('--keep-open', 'Keep the headed browser open after the run until Ctrl+C', false)
  .option('--keep-open-ms <number>', 'Keep the headed browser open this many ms after the run', '0')
  .action(async (options) => {
    try {
      const downloadsDir = resolveCliPath(options.downloadsDir);
      const sourceImage = options.image
        ? resolveCliPath(options.image)
        : await selectNewestImageFromDownloads(downloadsDir);
      const profileDir = resolveCliPath(options.profileDir);
      const outputDir = resolveCliPath(options.outputDir);
      const timeoutMs = parsePositiveIntegerOption(options.timeoutMs, '--timeout-ms');
      const authWaitMs = parsePositiveIntegerOption(options.authWaitMs, '--auth-wait-ms');
      const keepOpenMs = Number.parseInt(options.keepOpenMs, 10) || 0;
      const simpleVideoSettings = {
        sourceMode: defaultSimpleVideoSettings.sourceMode,
        ratio: options.ratio,
        count: options.count,
        model: options.model,
        duration: options.duration,
      };

      console.log(chalk.blue('\nStarting Google Flow simple video run...\n'));
      console.log(chalk.gray('Mode: non-agent simple video'));
      console.log(chalk.gray(`Settings: ${simpleVideoSettings.sourceMode}, ${simpleVideoSettings.ratio}, ${simpleVideoSettings.count}, ${simpleVideoSettings.model}, ${simpleVideoSettings.duration}`));
      console.log(chalk.gray(`Source image: ${sourceImage}`));
      console.log(chalk.gray(`Profile: ${profileDir}`));
      console.log(chalk.gray(`Evidence output: ${outputDir}`));
      console.log('');

      const result = await runGoogleFlowImageToVideo({
        imagePath: sourceImage,
        prompt: options.prompt,
        profileDir,
        outputDir,
        timeoutMs,
        authWaitMs,
        keepOpen: Boolean(options.keepOpen),
        keepOpenMs,
        simpleVideoSettings,
        logger: console,
      });

      console.log(chalk.green('\nGoogle Flow video generation completed.\n'));
      console.log(chalk.gray(`Project: ${result.projectUrl || 'unknown'}`));
      console.log(chalk.gray(`Result: ${result.resultPath || 'result.json'}`));
      console.log('');
    } catch (error) {
      console.error(chalk.red(`\nError: ${error.message}\n`));
      process.exit(1);
    }
  });

flow
  .command('proxy')
  .description('Start the standalone Google Flow proxy')
  .option('--host <host>', 'Google Flow proxy host', DEFAULT_FLOW_PROXY_HOST)
  .option('--port <number>', 'Google Flow proxy port', String(DEFAULT_FLOW_PROXY_PORT))
  .option('--token <token>', 'Bearer token for /v1/flow/* routes', process.env.GOOGLE_FLOW_PROXY_TOKEN || '')
  .option('--profile-dir <path>', 'Persistent Google Flow Chrome profile directory', buildDefaultFlowProfileDir())
  .option('--downloads-dir <path>', 'Downloads directory used when request imagePath is omitted', defaultDownloadsDir())
  .option('--upload-dir <path>', 'Directory where API uploads are stored', path.join(config.PROJECT_ROOT, 'uploads', 'flow-api'))
  .option('--output-dir <path>', 'Evidence output directory', path.join(config.PROJECT_ROOT, 'output', 'google-flow'))
  .option('--keep-open', 'Keep the headed Flow browser open after each proxy generation job', process.env.GOOGLE_FLOW_KEEP_OPEN === 'true')
  .action(async (options) => {
    try {
      process.env.GOOGLE_FLOW_PROXY_TOKEN = options.token || '';
      process.env.GOOGLE_FLOW_PROFILE_DIR = resolveCliPath(options.profileDir);
      process.env.GOOGLE_FLOW_DOWNLOADS_DIR = resolveCliPath(options.downloadsDir);
      process.env.GOOGLE_FLOW_UPLOAD_DIR = resolveCliPath(options.uploadDir);
      process.env.GOOGLE_FLOW_OUTPUT_DIR = resolveCliPath(options.outputDir);
      process.env.GOOGLE_FLOW_KEEP_OPEN = options.keepOpen ? 'true' : 'false';

      await startFlowProxyServer({
        host: options.host,
        port: parsePositiveIntegerOption(options.port, '--port'),
        logger: console,
      });
    } catch (error) {
      console.error(chalk.red(`\nError: ${error.message}\n`));
      process.exit(1);
    }
  });

flow
  .command('portal')
  .description('Start the local Google Flow external-consumer portal')
  .option('--host <host>', 'Consumer portal host', DEFAULT_FLOW_CONSUMER_HOST)
  .option('--port <number>', 'Consumer portal port', String(DEFAULT_FLOW_CONSUMER_PORT))
  .option('--proxy-url <url>', 'Google Flow proxy base URL', `http://${DEFAULT_FLOW_PROXY_HOST}:${DEFAULT_FLOW_PROXY_PORT}`)
  .option('--token <token>', 'Bearer token for the Flow proxy', process.env.GOOGLE_FLOW_PROXY_TOKEN || '')
  .option('--upload-dir <path>', 'Directory where portal uploads are stored', path.join(config.PROJECT_ROOT, 'uploads', 'flow-consumer'))
  .action(async (options) => {
    try {
      process.env.GOOGLE_FLOW_PROXY_TOKEN = options.token || '';

      await startFlowConsumerPortalServer({
        host: options.host,
        port: parsePositiveIntegerOption(options.port, '--port'),
        handler: createFlowConsumerPortalHandler({
          flowProxyBaseUrl: options.proxyUrl,
          flowProxyToken: options.token || '',
          uploadDir: resolveCliPath(options.uploadDir),
        }),
        logger: console,
      });
    } catch (error) {
      console.error(chalk.red(`\nError: ${error.message}\n`));
      process.exit(1);
    }
  });

program.parse();
