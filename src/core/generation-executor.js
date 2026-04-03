import fs from 'node:fs/promises';
import path from 'node:path';
import config from '../config.js';
import { AccountManager } from './accounts.js';
import { createGenerationController } from './generation-controllers.js';
import { GrokGenerationSession, buildAccountProfileDir } from './generation-session.js';
import { createWarmSessionManager } from './warm-session-manager.js';
import { downloadRemoteSourceFile, cleanupSourceFile } from '../api/source-files.js';

function addHours(date, hours) {
  return new Date(date.getTime() + hours * 60 * 60 * 1000);
}

function buildDownloadDir(jobId) {
  return path.join(config.DOWNLOAD_DIR, jobId);
}

function buildCacheDir(jobId) {
  return path.join(config.CACHE_DIR, jobId);
}

function toIsoString(value) {
  if (!value) {
    return new Date().toISOString();
  }

  if (value instanceof Date) {
    return value.toISOString();
  }

  return new Date(value).toISOString();
}

function buildSummary(successful, failed) {
  return {
    successful,
    failed,
    remaining: 0,
    totalOutputs: Math.max(successful + failed, 1),
  };
}

function buildStoredOutput(files = [], jobId) {
  if (!Array.isArray(files)) {
    return [];
  }

  return files.map((filePath) => {
    const name = path.basename(filePath);
    return {
      name,
      url: `/v1/jobs/${jobId}/files/${encodeURIComponent(name)}`,
    };
  });
}

function toTerminalError(error) {
  if (error?.code === 'rate_limited') {
    return {
      status: 'STOPPED_RATE_LIMIT',
      error: {
        code: 'rate_limited',
        message: error.message || 'Rate limit detected',
      },
    };
  }

  return {
    status: 'FAILED',
    error: {
      code: 'job_failed',
      message: error?.message || 'Generation failed',
    },
  };
}

export function createGenerationExecutor({
  dataDir = path.join(config.PROJECT_ROOT, 'api-data'),
  headless = true,
  warmSessionsEnabled = true,
  warmSessionIdleTtlMs = 30 * 60 * 1000,
  accountManager = new AccountManager(),
  createSession = async ({ accountAlias, downloadDir, jobId, onTiming }) => new GrokGenerationSession({
    accountAlias,
    cacheDir: buildCacheDir(`warm-${accountAlias}`),
    downloadDir,
    jobId,
    headless,
    onTiming,
    profileDir: buildAccountProfileDir(accountAlias),
    ownsProfileDir: false,
  }),
  createController = createGenerationController,
  fetchImpl = fetch,
  now = () => new Date(),
  sessionManager = null,
} = {}) {
  const warmSessionManager = sessionManager || createWarmSessionManager({
    enabled: warmSessionsEnabled,
    idleTtlMs: warmSessionIdleTtlMs,
    now: () => {
      const value = now();
      return value instanceof Date ? value.getTime() : Number(value);
    },
    createSession,
  });

  async function resolveSourceFile(jobId, request, jobStore) {
    if (!request.source) {
      return { request, sourceFilePath: null };
    }

    if (request.source.type === 'upload') {
      await jobStore.update(jobId, {
        stage: 'uploading',
        sourceFilePath: request.source.filePath,
      });
      return {
        request,
        sourceFilePath: request.source.filePath,
      };
    }

    if (request.source.type === 'image_url') {
      await jobStore.update(jobId, {
        stage: 'uploading',
      });
      const downloadedSource = await downloadRemoteSourceFile(request.source.imageUrl, {
        dataDir,
        fetchImpl,
      });

      await jobStore.update(jobId, {
        stage: 'uploading',
        sourceFilePath: downloadedSource.filePath,
      });

      return {
        request: {
          ...request,
          source: downloadedSource,
        },
        sourceFilePath: downloadedSource.filePath,
      };
    }

    throw new Error(`Unsupported source type: ${request.source.type}`);
  }

  return {
    getRuntimeStatus() {
      return {
        headless,
        warmSessionsEnabled,
        warmSessionIdleTtlMs,
        ...warmSessionManager.getStatus(),
      };
    },

    async resetWarmSession(accountAlias, reason = 'manual_reset') {
      await warmSessionManager.resetSession(accountAlias, reason);
      return this.getRuntimeStatus();
    },

    async evictIdleSessions() {
      await warmSessionManager.evictIdleSessions();
      return this.getRuntimeStatus();
    },

    async shutdown() {
      await warmSessionManager.closeAll('shutdown');
    },

    async execute({
      jobId,
      request,
      jobStore,
      settings,
      admission,
    }) {
      const accountAlias = request.accountAlias || settings.defaultAccountAlias;
      let releaseAdmission = null;
      let releaseSession = null;
      let session = null;
      let sourceFilePath = null;
      let downloadDir = null;
      let timing = {};
      let releaseReason = 'completed';

      const syncTiming = async (patch = {}) => {
        timing = {
          ...timing,
          ...patch,
        };
        await jobStore.update(jobId, { timing });
      };

      const markTiming = async (key) => {
        if (timing[key]) {
          return timing[key];
        }

        const stamp = toIsoString(now());
        await syncTiming({ [key]: stamp });
        return stamp;
      };

      try {
        const accountExists = await accountManager.accountExists(accountAlias);
        if (!accountExists) {
          throw new Error(`Account "${accountAlias}" not found`);
        }

        const existingJob = await jobStore.get(jobId).catch(() => null);
        timing = {
          ...(existingJob?.timing || {}),
        };

        releaseAdmission = await admission.acquire(accountAlias);
        await markTiming('startedAt');

        await jobStore.update(jobId, {
          status: 'IN_PROGRESS',
          stage: 'preparing',
          accountAlias,
          error: null,
          errorMessage: null,
          timing,
        });

        const resolved = await resolveSourceFile(jobId, request, jobStore);
        const resolvedRequest = resolved.request;
        sourceFilePath = resolved.sourceFilePath;
        downloadDir = buildDownloadDir(jobId);
        await markTiming('sourceReadyAt');

        const sessionHandle = await warmSessionManager.acquire({
          accountAlias,
          downloadDir,
          jobId,
          request: resolvedRequest,
          headless,
          onTiming: async (name, value) => {
            await syncTiming({ [name]: value ?? toIsoString(now()) });
          },
        });
        session = sessionHandle.session;
        releaseSession = sessionHandle.release;
        await markTiming('sessionReadyAt');

        const controller = createController({
          session,
          request: resolvedRequest,
          onStage: async (stage) => {
            await jobStore.update(jobId, {
              status: 'IN_PROGRESS',
              stage,
              ...(sourceFilePath ? { sourceFilePath } : {}),
              timing,
            });
          },
        });

        const result = await controller.run();
        const completedAt = now();
        const expiresAt = addHours(completedAt, settings.outputRetentionHours ?? 24).toISOString();
        await syncTiming({
          completedAt: toIsoString(completedAt),
        });

        await jobStore.update(jobId, {
          status: 'COMPLETED',
          stage: null,
          downloadDir: result.downloadDir || downloadDir,
          output: buildStoredOutput(result.files, jobId),
          logFilePath: session.logFilePath ?? null,
          expiresAt,
          summary: buildSummary(result.files?.length ?? 1, 0),
          error: null,
          errorMessage: null,
          timing,
        });

        await accountManager.updateLastUsed(accountAlias);
      } catch (error) {
        releaseReason = error?.code === 'rate_limited' ? 'rate_limited' : 'failed';
        const terminal = toTerminalError(error);
        if (!timing.completedAt) {
          timing = {
            ...timing,
            completedAt: toIsoString(now()),
          };
        }
        await jobStore.update(jobId, {
          status: terminal.status,
          stage: null,
          error: terminal.error,
          errorMessage: terminal.error.message,
          summary: buildSummary(0, 1),
          logFilePath: session?.logFilePath ?? null,
          timing,
        }).catch(() => {});
      } finally {
        if (releaseSession) {
          await releaseSession({
            reason: releaseReason,
          }).catch(() => {});
        } else if (session && typeof session.close === 'function') {
          await session.close().catch(() => {});
        }

        await cleanupSourceFile(sourceFilePath).catch(() => {});

        if (releaseAdmission) {
          await releaseAdmission();
        }

        await fs.rm(buildCacheDir(jobId), { recursive: true, force: true }).catch(() => {});
      }
    },
  };
}

export default createGenerationExecutor;
