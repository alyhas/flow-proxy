import fs from 'node:fs/promises';
import path from 'node:path';
import { createJobStore, serializeJobRecord } from '../../src/api/job-store.js';
import {
  buildGenerationJobError,
  buildGenerationJobProgress,
  serializeGenerationJob,
} from '../../src/api/generations.js';

const STALE_ACTIVE_JOB_TTL_MS = 30 * 60 * 1000;

function mapDesktopStatus(status) {
  switch (status) {
    case 'PENDING':
      return 'queued';
    case 'IN_PROGRESS':
      return 'running';
    case 'COMPLETED':
      return 'succeeded';
    case 'FAILED':
    case 'STOPPED_RATE_LIMIT':
      return 'failed';
    default:
      return String(status || '').trim().toLowerCase() || 'failed';
  }
}

async function defaultOpenPath(targetPath) {
  const { shell } = await import('electron');
  return shell.openPath(targetPath);
}

async function listFiles(downloadDir, jobId) {
  if (!downloadDir) {
    return [];
  }

  try {
    const entries = await fs.readdir(downloadDir, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isFile())
      .map((entry) => ({
        name: entry.name,
        path: path.join(downloadDir, entry.name),
        url: `/v1/jobs/${jobId}/files/${encodeURIComponent(entry.name)}`,
      }));
  } catch (error) {
    if (error.code === 'ENOENT') {
      return [];
    }

    throw error;
  }
}

function parseLogTimestamp(line) {
  const match = String(line || '').match(/^\[(\d{4}-\d{2}-\d{2} [0-9:.]+)\]/);
  if (!match) {
    return null;
  }

  const parsed = new Date(match[1].replace(' ', 'T')).getTime();
  return Number.isNaN(parsed) ? null : parsed;
}

function diffMs(later, earlier) {
  return Number.isFinite(later) && Number.isFinite(earlier) ? later - earlier : null;
}

async function buildJobTiming(record) {
  const persistedTiming = record.timing || {};
  const createdAtMs = record.createdAt ? new Date(record.createdAt).getTime() : null;
  const updatedAtMs = record.updatedAt ? new Date(record.updatedAt).getTime() : createdAtMs;
  const startedAtMs = persistedTiming.startedAt ? new Date(persistedTiming.startedAt).getTime() : createdAtMs;
  const submittedAtMs = persistedTiming.submittedAt ? new Date(persistedTiming.submittedAt).getTime() : null;
  const downloadStartedAtMs = persistedTiming.downloadStartedAt ? new Date(persistedTiming.downloadStartedAt).getTime() : null;
  let generationStartedAtMs = persistedTiming.generationStartedAt ? new Date(persistedTiming.generationStartedAt).getTime() : null;
  let generationReadyAtMs = persistedTiming.generationReadyAt ? new Date(persistedTiming.generationReadyAt).getTime() : null;

  const hasPersistedTiming = [
    persistedTiming.setupMs,
    persistedTiming.generationMs,
    persistedTiming.postProcessMs,
    persistedTiming.totalMs,
  ].some((value) => value != null)
    || Boolean(generationStartedAtMs || generationReadyAtMs || submittedAtMs || downloadStartedAtMs);

  if (!hasPersistedTiming && record.logFilePath) {
    try {
      const logText = await fs.readFile(record.logFilePath, 'utf-8');
      for (const line of logText.split(/\r?\n/)) {
        if (!generationStartedAtMs && /Generation started:\s*1%/i.test(line)) {
          generationStartedAtMs = parseLogTimestamp(line);
        }

        if (!generationReadyAtMs && /(ready and verified|downloaded successfully|output ready)/i.test(line)) {
          generationReadyAtMs = parseLogTimestamp(line);
        }
      }
    } catch (error) {
      if (error.code !== 'ENOENT') {
        throw error;
      }
    }
  }

  const setupMs = persistedTiming.setupMs ?? diffMs(
    Number.isFinite(submittedAtMs) ? submittedAtMs : generationStartedAtMs,
    startedAtMs,
  );
  const generationMs = persistedTiming.generationMs ?? diffMs(generationReadyAtMs, generationStartedAtMs);
  const postProcessMs = persistedTiming.postProcessMs ?? diffMs(
    updatedAtMs,
    Number.isFinite(downloadStartedAtMs) ? downloadStartedAtMs : generationReadyAtMs,
  );
  const totalMs = persistedTiming.totalMs ?? diffMs(updatedAtMs, startedAtMs);

  return {
    ...persistedTiming,
    queuedAt: persistedTiming.queuedAt || record.createdAt || null,
    startedAt: persistedTiming.startedAt || (generationStartedAtMs ? new Date(generationStartedAtMs).toISOString() : record.createdAt || null),
    generationStartedAt: persistedTiming.generationStartedAt || (generationStartedAtMs ? new Date(generationStartedAtMs).toISOString() : null),
    generationReadyAt: persistedTiming.generationReadyAt || (generationReadyAtMs ? new Date(generationReadyAtMs).toISOString() : null),
    completedAt: persistedTiming.completedAt || record.updatedAt || null,
    setupMs,
    generationMs,
    postProcessMs,
    totalMs,
  };
}

function reconcileStaleActiveJob(record, now = Date.now()) {
  const normalizedStatus = String(record?.status || '').toUpperCase();
  if (!['PENDING', 'IN_PROGRESS'].includes(normalizedStatus)) {
    return record;
  }

  const updatedAtMs = Date.parse(record.updatedAt || record.createdAt || '');
  if (!Number.isFinite(updatedAtMs) || (now - updatedAtMs) < STALE_ACTIVE_JOB_TTL_MS) {
    return record;
  }

  return {
    ...record,
    status: 'FAILED',
    stage: 'stale',
    summary: {
      ...record.summary,
      failed: Math.max(1, Number(record.summary?.failed ?? 0)),
      remaining: 0,
      totalOutputs: Math.max(1, Number(record.summary?.totalOutputs ?? 1)),
    },
    error: record.error ?? {
      code: 'stale_job',
      message: 'Job stopped updating and is treated as stale. Retry after restarting the proxy if needed.',
    },
    errorMessage: record.errorMessage ?? 'Job stopped updating and is treated as stale.',
  };
}

async function serializeDesktopJob(record) {
  const effectiveRecord = reconcileStaleActiveJob(record);
  const files = await listFiles(effectiveRecord.downloadDir, effectiveRecord.jobId);
  const timing = await buildJobTiming(effectiveRecord);

  if (effectiveRecord.jobType === 'generation') {
    const serialized = serializeGenerationJob(effectiveRecord, {
      pollUrl: `/v1/jobs/${effectiveRecord.jobId}`,
      output: files.map((file) => ({
        name: file.name,
        url: file.url,
      })),
    });

    return {
      ...serialized,
      timing,
      jobType: effectiveRecord.jobType,
      stage: effectiveRecord.stage,
      accountAlias: effectiveRecord.accountAlias,
      createdAt: effectiveRecord.createdAt,
      updatedAt: effectiveRecord.updatedAt,
      logPath: effectiveRecord.logFilePath,
      folderPath: effectiveRecord.downloadDir,
      files,
    };
  }

  const serialized = serializeJobRecord(effectiveRecord);
  return {
    id: effectiveRecord.jobId,
    object: 'job',
    jobType: effectiveRecord.jobType,
    status: mapDesktopStatus(effectiveRecord.status),
    stage: effectiveRecord.stage,
    createdAt: effectiveRecord.createdAt,
    updatedAt: effectiveRecord.updatedAt,
    accountAlias: effectiveRecord.accountAlias,
    input: effectiveRecord.request,
    progress: buildGenerationJobProgress(effectiveRecord),
    error: buildGenerationJobError(effectiveRecord) || (effectiveRecord.errorMessage ? {
      code: 'job_failed',
      message: effectiveRecord.errorMessage,
    } : null),
    timing,
    output: files.map((file) => ({
      name: file.name,
      url: file.url,
    })),
    artifacts: serialized.artifacts,
    logPath: effectiveRecord.logFilePath,
    folderPath: effectiveRecord.downloadDir,
    files,
  };
}

export function createJobsService({
  settingsStore,
  openPath = defaultOpenPath,
} = {}) {
  if (!settingsStore) {
    throw new Error('settingsStore is required');
  }

  async function getStore() {
    const settings = await settingsStore.get();
    return createJobStore({ dataDir: settings.proxy.dataDir });
  }

  async function loadRecord(jobId) {
    const store = await getStore();
    try {
      const record = await store.get(jobId);
      if (!record) {
        throw new Error('Job not found');
      }

      return record;
    } catch (error) {
      if (error.code === 'ENOENT') {
        throw new Error('Job not found');
      }

      throw error;
    }
  }

  return {
    async list({ status = 'all' } = {}) {
      const store = await getStore();
      const records = await store.list();
      const jobs = await Promise.all(records.map((record) => serializeDesktopJob(record)));
      const normalizedStatus = String(status || 'all').trim().toLowerCase();

      if (normalizedStatus === 'all') {
        return jobs;
      }

      return jobs.filter((job) => job.status === normalizedStatus);
    },

    async get(jobId) {
      return serializeDesktopJob(await loadRecord(jobId));
    },

    async openLog(jobId) {
      const record = await loadRecord(jobId);
      if (!record.logFilePath) {
        throw new Error('Job log not found');
      }

      await openPath(record.logFilePath);
      return {
        jobId,
        path: record.logFilePath,
      };
    },

    async openOutput(jobId, fileName = null) {
      const record = await loadRecord(jobId);
      const files = await listFiles(record.downloadDir, record.jobId);
      const target = fileName
        ? files.find((file) => file.name === fileName)
        : files[0];

      if (!target) {
        throw new Error('Job output not found');
      }

      await openPath(target.path);
      return {
        jobId,
        path: target.path,
      };
    },

    async openFolder(jobId) {
      const record = await loadRecord(jobId);
      if (!record.downloadDir) {
        throw new Error('Job folder not found');
      }

      await openPath(record.downloadDir);
      return {
        jobId,
        path: record.downloadDir,
      };
    },
  };
}

export default createJobsService;
