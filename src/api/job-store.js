import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import config from '../config.js';

const JOB_ID_PATTERN = /^[A-Za-z0-9._-]+$/;
const DEFAULT_STATUS = 'PENDING';

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value ?? {}));
}

function validateJobId(jobId) {
  if (!JOB_ID_PATTERN.test(jobId)) {
    throw new Error('Invalid job id');
  }

  return jobId;
}

function buildJobId() {
  return `api_${Date.now()}_${randomUUID().slice(0, 8)}`;
}

function buildArtifacts(jobId) {
  return {
    logUrl: `/v1/jobs/${jobId}/log`,
    filesUrl: `/v1/jobs/${jobId}/files`,
  };
}

function buildStoredRecord(jobId, record, timestamp) {
  return {
    jobId,
    jobType: record.jobType,
    mode: record.mode ?? null,
    status: record.status ?? DEFAULT_STATUS,
    stage: record.stage ?? null,
    accountAlias: record.accountAlias,
    request: cloneJson(record.request ?? {}),
    parallelUsed: record.parallelUsed ?? null,
    runnerJobName: record.runnerJobName ?? null,
    logFilePath: record.logFilePath ?? null,
    downloadDir: record.downloadDir ?? null,
    output: cloneJson(record.output ?? []),
    summary: cloneJson(record.summary ?? {}),
    timing: cloneJson(record.timing ?? {}),
    error: record.error == null ? null : cloneJson(record.error),
    errorMessage: record.errorMessage ?? null,
    expiresAt: record.expiresAt ?? null,
    createdAt: record.createdAt ?? timestamp,
    updatedAt: timestamp,
  };
}

export function serializeJobRecord(record) {
  const {
    logFilePath,
    downloadDir,
    ...safeRecord
  } = record;

  return {
    ...safeRecord,
    artifacts: buildArtifacts(record.jobId),
  };
}

export function createJobStore({
  dataDir = path.join(config.PROJECT_ROOT, 'api-data'),
} = {}) {
  const jobsDir = path.join(dataDir, 'jobs');

  async function ensureJobsDir() {
    await fs.mkdir(jobsDir, { recursive: true });
  }

  function resolveJobPath(jobId) {
    return path.join(jobsDir, `${validateJobId(jobId)}.json`);
  }

  async function readJob(jobId) {
    const filePath = resolveJobPath(jobId);
    return JSON.parse(await fs.readFile(filePath, 'utf-8'));
  }

  async function writeJob(record) {
    await ensureJobsDir();
    const filePath = resolveJobPath(record.jobId);
    await fs.writeFile(filePath, JSON.stringify(record, null, 2));
    return record;
  }

  return {
    async create(record) {
      const jobId = validateJobId(record.jobId ?? buildJobId());
      const timestamp = new Date().toISOString();
      return writeJob(buildStoredRecord(jobId, record, timestamp));
    },

    async get(jobId) {
      return readJob(jobId);
    },

    async update(jobId, patch) {
      const existing = await readJob(jobId);
      const timestamp = new Date().toISOString();
      const updated = buildStoredRecord(jobId, {
        ...existing,
        ...patch,
        request: patch.request ?? existing.request,
        output: patch.output ?? existing.output,
        summary: patch.summary ?? existing.summary,
        createdAt: existing.createdAt,
      }, timestamp);

      return writeJob(updated);
    },

    async list() {
      await ensureJobsDir();
      const entries = await fs.readdir(jobsDir, { withFileTypes: true });
      const jobs = await Promise.all(
        entries
          .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
          .map((entry) => fs.readFile(path.join(jobsDir, entry.name), 'utf-8')
            .then((content) => JSON.parse(content))),
      );

      return jobs.sort((left, right) => right.createdAt.localeCompare(left.createdAt));
    },
  };
}

export default createJobStore;
