import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import config from '../config.js';
import { AccountManager } from '../core/accounts.js';
import { createRunService } from '../core/run-service.js';
import { createAdmissionController } from './admission.js';
import { requireAuth } from './auth.js';
import {
  createHttpError,
  matchRoute,
  readJsonBody,
  sendFile,
  sendJson,
  sendText,
} from './http.js';
import { createJobStore, serializeJobRecord } from './job-store.js';
import { readApiSettings } from './settings.js';

function getDefaultDeps() {
  const settings = readApiSettings();
  const accountManager = new AccountManager();

  return {
    settings,
    admission: createAdmissionController({
      maxActiveRunsGlobal: settings.maxActiveRunsGlobal,
    }),
    jobStore: createJobStore({
      dataDir: settings.dataDir,
    }),
    runService: createRunService({
      config,
    }),
    async listAccounts() {
      return Object.keys(await accountManager.loadAccounts());
    },
  };
}

function ensureAllowed(req, pathname, settings) {
  if (!pathname.startsWith('/v1/')) {
    return;
  }

  requireAuth(req, settings.allowedTokens);
}

function buildRunArtifacts(runnerMeta) {
  const jobName = runnerMeta.jobName;
  const logFilePath = path.join(config.SINGLE_RUN_LOGS_DIR, `${jobName}.log`);
  const downloadDir = runnerMeta.autoDownload || runnerMeta.downloadAndDeleteRemainingVideos
    ? path.join(config.DOWNLOAD_DIR, jobName)
    : null;

  return {
    logFilePath,
    downloadDir,
  };
}

function normalizeRunRequest(body, settings, fallbackJobName) {
  return {
    ...body,
    jobName: body.jobName || fallbackJobName,
    parallel: String(settings.defaultParallelPerRun),
  };
}

async function loadJobOrThrow(jobStore, jobId) {
  try {
    const job = await jobStore.get(jobId);
    if (!job) {
      throw createHttpError(404, 'Job not found');
    }

    return job;
  } catch (error) {
    if (error.code === 'ENOENT') {
      throw createHttpError(404, 'Job not found');
    }

    if (error.message === 'Invalid job id') {
      throw createHttpError(400, error.message);
    }

    throw error;
  }
}

async function listJobFiles(downloadDir, jobId) {
  if (!downloadDir) {
    return [];
  }

  try {
    const entries = await fs.readdir(downloadDir, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isFile())
      .map((entry) => ({
        name: entry.name,
        url: `/v1/jobs/${jobId}/files/${encodeURIComponent(entry.name)}`,
      }));
  } catch (error) {
    if (error.code === 'ENOENT') {
      return [];
    }

    throw error;
  }
}

async function runAndPersist({
  body,
  jobType,
  runMethod,
  settings,
  admission,
  jobStore,
}) {
  if (!body.account) {
    throw createHttpError(400, 'account is required');
  }

  const release = await admission.acquire(body.account);
  let createdJob = null;
  let runRequest = null;

  try {
    createdJob = await jobStore.create({
      jobType,
      accountAlias: body.account,
      request: body,
      parallelUsed: settings.defaultParallelPerRun,
    });
    runRequest = normalizeRunRequest(body, settings, createdJob.jobId);

    await jobStore.update(createdJob.jobId, {
      status: 'IN_PROGRESS',
      runnerJobName: runRequest.jobName,
      parallelUsed: settings.defaultParallelPerRun,
    });

    const { summary, runnerMeta } = await runMethod(runRequest);
    const artifacts = buildRunArtifacts(runnerMeta);
    const updated = await jobStore.update(createdJob.jobId, {
      status: summary.status ?? 'COMPLETED',
      parallelUsed: runnerMeta.parallelism,
      runnerJobName: runnerMeta.jobName,
      logFilePath: artifacts.logFilePath,
      downloadDir: artifacts.downloadDir,
      summary,
    });

    return serializeJobRecord(updated);
  } catch (error) {
    if (createdJob && runRequest) {
      const updated = await jobStore.update(createdJob.jobId, {
        status: 'FAILED',
        runnerJobName: runRequest.jobName,
        parallelUsed: settings.defaultParallelPerRun,
        errorMessage: error.message,
      });

      throw createHttpError(error.statusCode ?? 500, error.message, {
        responseBody: serializeJobRecord(updated),
      });
    }

    throw createHttpError(error.statusCode ?? 500, error.message);
  } finally {
    await release();
  }
}

async function handleLogRequest(jobStore, jobId, res) {
  const job = await loadJobOrThrow(jobStore, jobId);

  if (!job.logFilePath) {
    throw createHttpError(404, 'Job log not found');
  }

  const content = await fs.readFile(job.logFilePath, 'utf-8');
  sendText(res, 200, content);
}

async function handleFileListRequest(jobStore, jobId, res) {
  const job = await loadJobOrThrow(jobStore, jobId);
  const files = await listJobFiles(job.downloadDir, job.jobId);
  sendJson(res, 200, { files });
}

async function handleFileDownloadRequest(jobStore, jobId, fileName, res) {
  const job = await loadJobOrThrow(jobStore, jobId);

  if (!job.downloadDir) {
    throw createHttpError(404, 'Job files not found');
  }

  if (path.basename(fileName) !== fileName) {
    throw createHttpError(400, 'Invalid file name');
  }

  const resolvedDir = path.resolve(job.downloadDir);
  const filePath = path.resolve(job.downloadDir, fileName);

  if (!filePath.startsWith(`${resolvedDir}${path.sep}`)) {
    throw createHttpError(400, 'Invalid file name');
  }

  await sendFile(res, filePath);
}

function sendError(res, error) {
  const statusCode = error.statusCode ?? 500;

  if (error.responseBody) {
    sendJson(res, statusCode, error.responseBody);
    return;
  }

  sendJson(res, statusCode, {
    error: error.message || 'Internal Server Error',
  });
}

export function createServer(overrides = {}) {
  const deps = {
    ...getDefaultDeps(),
    ...overrides,
  };

  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const { pathname } = url;

      if (req.method === 'GET' && pathname === '/health') {
        const snapshot = deps.admission.snapshot();
        sendJson(res, 200, {
          status: 'ok',
          activeRuns: snapshot.activeRuns,
          maxActiveRunsGlobal: snapshot.maxActiveRunsGlobal,
        });
        return;
      }

      ensureAllowed(req, pathname, deps.settings);

      if (req.method === 'GET' && pathname === '/v1/accounts') {
        const accounts = await deps.listAccounts();
        sendJson(res, 200, { accounts });
        return;
      }

      if (req.method === 'POST' && pathname === '/v1/runs') {
        const body = await readJsonBody(req);
        const result = await runAndPersist({
          body,
          jobType: 'run',
          runMethod: deps.runService.runBatch.bind(deps.runService),
          settings: deps.settings,
          admission: deps.admission,
          jobStore: deps.jobStore,
        });
        sendJson(res, 200, result);
        return;
      }

      if (req.method === 'POST' && pathname === '/v1/runs/max-extend') {
        const body = await readJsonBody(req);
        const result = await runAndPersist({
          body,
          jobType: 'max-extend',
          runMethod: deps.runService.runMaxExtend.bind(deps.runService),
          settings: deps.settings,
          admission: deps.admission,
          jobStore: deps.jobStore,
        });
        sendJson(res, 200, result);
        return;
      }

      const fileParams = matchRoute(pathname, '/v1/jobs/:jobId/files/:name');
      if (req.method === 'GET' && fileParams) {
        await handleFileDownloadRequest(deps.jobStore, fileParams.jobId, fileParams.name, res);
        return;
      }

      const filesParams = matchRoute(pathname, '/v1/jobs/:jobId/files');
      if (req.method === 'GET' && filesParams) {
        await handleFileListRequest(deps.jobStore, filesParams.jobId, res);
        return;
      }

      const logParams = matchRoute(pathname, '/v1/jobs/:jobId/log');
      if (req.method === 'GET' && logParams) {
        await handleLogRequest(deps.jobStore, logParams.jobId, res);
        return;
      }

      const jobParams = matchRoute(pathname, '/v1/jobs/:jobId');
      if (req.method === 'GET' && jobParams) {
        const job = await loadJobOrThrow(deps.jobStore, jobParams.jobId);
        sendJson(res, 200, serializeJobRecord(job));
        return;
      }

      throw createHttpError(404, 'Not found');
    } catch (error) {
      sendError(res, error);
    }
  });
}

async function startServer() {
  const deps = getDefaultDeps();
  const server = createServer(deps);

  await new Promise((resolve) => {
    server.listen(deps.settings.port, deps.settings.host, resolve);
  });

  console.log(`Grok Batch API listening on http://${deps.settings.host}:${deps.settings.port}`);
}

const entryPath = process.argv[1] ? path.resolve(process.argv[1]) : null;

if (entryPath && fileURLToPath(import.meta.url) === entryPath) {
  startServer().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}

export default createServer;
