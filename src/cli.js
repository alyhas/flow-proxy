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

program.parse();
