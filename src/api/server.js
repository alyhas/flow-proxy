import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import config from '../config.js';
import { AccountManager } from '../core/accounts.js';
import { createGenerationExecutor } from '../core/generation-executor.js';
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
import {
  buildGenerationRequestInput,
  normalizeImageEditRequest,
  normalizeTextToImageRequest,
  normalizeTextToVideoRequest,
  normalizeVideoFromImageRequest,
  serializeGenerationJob,
} from './generations.js';
import { sweepExpiredGenerationOutputs } from './output-janitor.js';
import { readMultipartGenerationRequest, cleanupSourceFile } from './source-files.js';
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
    generationExecutor: createGenerationExecutor({
      dataDir: settings.dataDir,
      headless: settings.headless,
      warmSessionsEnabled: settings.warmSessionsEnabled,
      warmSessionIdleTtlMs: settings.warmSessionIdleTtlMs,
    }),
    scheduleBackgroundTask(task) {
      setImmediate(() => {
        void task().catch((error) => {
          console.error('Background generation job failed', error);
        });
      });
    },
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

function normalizeGenerationRequest(pathname, body, settings, options = {}) {
  switch (pathname) {
    case '/v1/images/generations':
      return normalizeTextToImageRequest(body, settings);
    case '/v1/videos/generations':
      return normalizeTextToVideoRequest(body, settings);
    case '/v1/images/edits':
      return normalizeImageEditRequest(body, settings, options);
    case '/v1/videos/from-image':
      return normalizeVideoFromImageRequest(body, settings, options);
    default:
      throw createHttpError(404, 'Not found');
  }
}

function assertGenerationApiConfigured(settings) {
  const defaultAccountAlias = String(settings?.defaultAccountAlias || '').trim();
  if (!defaultAccountAlias) {
    throw createHttpError(500, 'A default account must be configured for generation endpoints (set GROK_BATCH_API_DEFAULT_ACCOUNT)');
  }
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

async function handleGenerationCreateRequest(req, res, deps, pathname) {
  assertGenerationApiConfigured(deps.settings);

  const contentType = String(req.headers['content-type'] || '');
  const acceptsMultipart = pathname === '/v1/images/edits' || pathname === '/v1/videos/from-image';
  let body;
  let uploadedSource = null;

  if (contentType.toLowerCase().startsWith('multipart/form-data')) {
    if (!acceptsMultipart) {
      throw createHttpError(400, 'Multipart uploads are only supported for image-input endpoints');
    }

    const multipartRequest = await readMultipartGenerationRequest(req, {
      dataDir: deps.settings.dataDir,
    });
    body = multipartRequest.body;
    uploadedSource = multipartRequest.uploadedSource;
  } else {
    body = await readJsonBody(req);
  }

  let normalized;
  try {
    normalized = normalizeGenerationRequest(pathname, body, deps.settings, {
      uploadedSource,
    });
  } catch (error) {
    await cleanupSourceFile(uploadedSource?.filePath).catch(() => {});
    throw createHttpError(400, error.message);
  }

  const createdJob = await deps.jobStore.create({
    jobType: 'generation',
    mode: normalized.mode,
    status: 'PENDING',
    stage: 'preparing',
    accountAlias: normalized.accountAlias,
    request: buildGenerationRequestInput(normalized),
    parallelUsed: 1,
    timing: {
      queuedAt: new Date().toISOString(),
    },
  });

  const pollUrl = `/v1/jobs/${createdJob.jobId}`;
  sendJson(res, 202, serializeGenerationJob(createdJob, {
    pollUrl,
    output: [],
  }));

  deps.scheduleBackgroundTask(() => deps.generationExecutor.execute({
    jobId: createdJob.jobId,
    request: normalized,
    jobStore: deps.jobStore,
    settings: deps.settings,
    admission: deps.admission,
  }));
}

function buildRuntimePayload(deps) {
  const runtime = deps.generationExecutor.getRuntimeStatus?.() || {
    headless: deps.settings.headless,
    warmSessionsEnabled: deps.settings.warmSessionsEnabled,
    warmSessionIdleTtlMs: deps.settings.warmSessionIdleTtlMs,
    sessions: [],
  };

  return {
    defaultAccountAlias: deps.settings.defaultAccountAlias || null,
    headless: runtime.headless,
    warmSessionsEnabled: runtime.warmSessionsEnabled,
    warmSessionIdleTtlMs: runtime.warmSessionIdleTtlMs,
    sessions: runtime.sessions ?? [],
  };
}

async function handleRuntimeStatusRequest(deps, res, { headOnly = false } = {}) {
  sendJson(res, 200, buildRuntimePayload(deps), { headOnly });
}

async function handleRuntimeResetRequest(req, deps, res) {
  const body = req.headers['content-length']
    ? await readJsonBody(req)
    : {};
  const accountAlias = String(body?.accountAlias || deps.settings.defaultAccountAlias || '').trim();
  if (!accountAlias) {
    throw createHttpError(400, 'accountAlias is required');
  }

  await deps.generationExecutor.resetWarmSession?.(accountAlias, 'manual_reset');
  sendJson(res, 200, buildRuntimePayload(deps));
}

async function handleLogRequest(jobStore, jobId, res) {
  const job = await loadJobOrThrow(jobStore, jobId);

  if (!job.logFilePath) {
    throw createHttpError(404, 'Job log not found');
  }

  const content = await fs.readFile(job.logFilePath, 'utf-8');
  sendText(res, 200, content);
}

async function handleFileListRequest(jobStore, jobId, res, { headOnly = false } = {}) {
  const job = await loadJobOrThrow(jobStore, jobId);
  const files = await listJobFiles(job.downloadDir, job.jobId);
  sendJson(res, 200, { files }, { headOnly });
}

async function handleFileDownloadRequest(jobStore, jobId, fileName, res, { headOnly = false } = {}) {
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

  await sendFile(res, filePath, { headOnly });
}

async function handleJobRequest(jobStore, jobId, res, { headOnly = false } = {}) {
  const job = await loadJobOrThrow(jobStore, jobId);

  if (job.jobType === 'generation') {
    const liveOutput = await listJobFiles(job.downloadDir, job.jobId);
    const output = liveOutput.length > 0 ? liveOutput : (job.output ?? []);
    sendJson(res, 200, serializeGenerationJob(job, {
      pollUrl: `/v1/jobs/${job.jobId}`,
      output,
    }), { headOnly });
    return;
  }

  sendJson(res, 200, serializeJobRecord(job), { headOnly });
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
      const headOnly = req.method === 'HEAD';
      const method = headOnly ? 'GET' : req.method;

      if (method === 'GET' && pathname === '/health') {
        const snapshot = deps.admission.snapshot();
        sendJson(res, 200, {
          status: 'ok',
          activeRuns: snapshot.activeRuns,
          maxActiveRunsGlobal: snapshot.maxActiveRunsGlobal,
        }, { headOnly });
        return;
      }

      ensureAllowed(req, pathname, deps.settings);

      if (method === 'GET' && pathname === '/v1/accounts') {
        const accounts = await deps.listAccounts();
        sendJson(res, 200, { accounts }, { headOnly });
        return;
      }

      if (method === 'GET' && pathname === '/v1/runtime') {
        await handleRuntimeStatusRequest(deps, res, { headOnly });
        return;
      }

      if (method === 'POST' && pathname === '/v1/runtime/warm-sessions/reset') {
        await handleRuntimeResetRequest(req, deps, res);
        return;
      }

      if (method === 'POST' && pathname === '/v1/runs') {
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

      if (method === 'POST' && pathname === '/v1/runs/max-extend') {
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

      if (method === 'POST' && [
        '/v1/images/generations',
        '/v1/videos/generations',
        '/v1/images/edits',
        '/v1/videos/from-image',
      ].includes(pathname)) {
        await handleGenerationCreateRequest(req, res, deps, pathname);
        return;
      }

      const fileParams = matchRoute(pathname, '/v1/jobs/:jobId/files/:name');
      if (method === 'GET' && fileParams) {
        await handleFileDownloadRequest(deps.jobStore, fileParams.jobId, fileParams.name, res, { headOnly });
        return;
      }

      const filesParams = matchRoute(pathname, '/v1/jobs/:jobId/files');
      if (method === 'GET' && filesParams) {
        await handleFileListRequest(deps.jobStore, filesParams.jobId, res, { headOnly });
        return;
      }

      const logParams = matchRoute(pathname, '/v1/jobs/:jobId/log');
      if (method === 'GET' && logParams) {
        await handleLogRequest(deps.jobStore, logParams.jobId, res);
        return;
      }

      const jobParams = matchRoute(pathname, '/v1/jobs/:jobId');
      if (method === 'GET' && jobParams) {
        await handleJobRequest(deps.jobStore, jobParams.jobId, res, { headOnly });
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
  await sweepExpiredGenerationOutputs({
    jobStore: deps.jobStore,
    now: new Date(),
  }).catch((error) => {
    console.error('Initial output janitor sweep failed', error);
  });

  const janitorInterval = setInterval(() => {
    void sweepExpiredGenerationOutputs({
      jobStore: deps.jobStore,
      now: new Date(),
    }).catch((error) => {
      console.error('Output janitor sweep failed', error);
    });
  }, deps.settings.janitorSweepIntervalMs);
  janitorInterval.unref();

  const warmSessionInterval = setInterval(() => {
    void deps.generationExecutor.evictIdleSessions?.().catch((error) => {
      console.error('Warm session sweep failed', error);
    });
  }, Math.min(deps.settings.warmSessionIdleTtlMs, 60_000));
  warmSessionInterval.unref();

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
