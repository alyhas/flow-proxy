import http from 'node:http';
import crypto from 'node:crypto';
import { selectNewestImageFromDownloads } from './downloads-image.js';
import {
  buildDefaultFlowProfileDir,
  defaultDownloadsDir,
  defaultSimpleVideoSettings,
  runGoogleFlowImageToVideo,
} from './google-flow-automation.js';

export const DEFAULT_FLOW_PROXY_HOST = '127.0.0.1';
export const DEFAULT_FLOW_PROXY_PORT = 8797;
export const FLOW_MODEL_PRESETS = {
  'veo3.1-fast': 'Veo 3.1 - Fast',
  'veo-3.1-fast': 'Veo 3.1 - Fast',
  'veo 3.1 fast': 'Veo 3.1 - Fast',
  'veo 3.1 - fast': 'Veo 3.1 - Fast',
  'Veo 3.1 - Fast': 'Veo 3.1 - Fast',
  'omni-flash': 'Omni Flash',
  'omni flash': 'Omni Flash',
  'Omni Flash': 'Omni Flash',
};

function nowIso(now) {
  return now().toISOString();
}

function createJobId(now = () => new Date()) {
  return `flow_${now().getTime()}_${crypto.randomBytes(4).toString('hex')}`;
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function sendJson(res, statusCode, body) {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('error', reject);
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf-8');
      if (!text.trim()) {
        resolve({});
        return;
      }

      try {
        resolve(JSON.parse(text));
      } catch {
        const error = new Error('Request body must be valid JSON');
        error.statusCode = 400;
        error.code = 'INVALID_JSON';
        reject(error);
      }
    });
  });
}

function assertAuthorized(req, authToken) {
  if (!authToken) {
    return;
  }

  const header = String(req.headers.authorization || '');
  if (header !== `Bearer ${authToken}`) {
    const error = new Error('Missing or invalid Flow proxy bearer token');
    error.statusCode = 401;
    error.code = 'UNAUTHORIZED';
    throw error;
  }
}

function errorBody(error) {
  return {
    error: {
      code: error.code || 'FLOW_PROXY_ERROR',
      message: error.message || 'Flow proxy request failed',
    },
  };
}

function serializeJob(job) {
  return {
    id: job.id,
    object: 'flow.generation.job',
    status: job.status,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    request: clone(job.request),
    result: clone(job.result),
    error: clone(job.error),
  };
}

export function createInMemoryFlowJobStore({ now = () => new Date() } = {}) {
  const jobs = new Map();

  return {
    create(request) {
      const timestamp = nowIso(now);
      const job = {
        id: createJobId(now),
        status: 'running',
        createdAt: timestamp,
        updatedAt: timestamp,
        request: clone(request),
        result: null,
        error: null,
      };
      jobs.set(job.id, job);
      return clone(job);
    },
    update(id, patch) {
      const current = jobs.get(id);
      if (!current) {
        return null;
      }

      const updated = {
        ...current,
        ...patch,
        updatedAt: nowIso(now),
      };
      jobs.set(id, updated);
      return clone(updated);
    },
    get(id) {
      const job = jobs.get(id);
      return job ? clone(job) : null;
    },
    list() {
      return [...jobs.values()].map((job) => clone(job));
    },
  };
}

function countActiveJobs(jobStore) {
  return jobStore.list().filter((job) => ['queued', 'running'].includes(job.status)).length;
}

function normalizeGenerationBody(body) {
  const prompt = String(body?.prompt || '').trim();
  if (!prompt) {
    const error = new Error('prompt is required');
    error.statusCode = 400;
    error.code = 'PROMPT_REQUIRED';
    throw error;
  }

  const model = normalizeFlowModel(body?.model);

  return {
    imagePath: typeof body?.imagePath === 'string' ? body.imagePath : '',
    prompt,
    model,
  };
}

export function normalizeFlowModel(value) {
  const raw = String(value || '').trim();
  if (!raw) {
    return defaultSimpleVideoSettings.model;
  }

  const direct = FLOW_MODEL_PRESETS[raw];
  if (direct) {
    return direct;
  }

  const normalized = raw.toLowerCase().replace(/\s+/g, ' ');
  const matched = FLOW_MODEL_PRESETS[normalized] || FLOW_MODEL_PRESETS[normalized.replace(/\s+/g, '-')];
  if (matched) {
    return matched;
  }

  const error = new Error('model must be one of: veo3.1-fast, omni-flash');
  error.statusCode = 400;
  error.code = 'INVALID_MODEL';
  throw error;
}

export function createFlowProxyHandler({
  jobStore = createInMemoryFlowJobStore(),
  authToken = process.env.GOOGLE_FLOW_PROXY_TOKEN || '',
  downloadsDir = process.env.GOOGLE_FLOW_DOWNLOADS_DIR || defaultDownloadsDir(),
  runFlowGeneration = async (request) => runGoogleFlowImageToVideo({
    imagePath: request.imagePath,
    prompt: request.prompt,
    profileDir: process.env.GOOGLE_FLOW_PROFILE_DIR || buildDefaultFlowProfileDir(),
    outputDir: process.env.GOOGLE_FLOW_OUTPUT_DIR,
    keepOpen: process.env.GOOGLE_FLOW_KEEP_OPEN === 'true',
    waitForCloseSignal: false,
    simpleVideoSettings: {
      ...defaultSimpleVideoSettings,
      model: request.model || defaultSimpleVideoSettings.model,
    },
  }),
} = {}) {
  return async function flowProxyHandler(req, res) {
    const url = new URL(req.url, 'http://127.0.0.1');

    try {
      if (req.method === 'GET' && url.pathname === '/health') {
        sendJson(res, 200, {
          status: 'ok',
          service: 'google-flow-proxy',
          activeJobs: countActiveJobs(jobStore),
        });
        return;
      }

      if (url.pathname.startsWith('/v1/flow/')) {
        assertAuthorized(req, authToken);
      }

      if (req.method === 'GET' && url.pathname.startsWith('/v1/flow/jobs/')) {
        const jobId = decodeURIComponent(url.pathname.split('/').pop() || '');
        const job = jobStore.get(jobId);
        if (!job) {
          const error = new Error('Flow job not found');
          error.statusCode = 404;
          error.code = 'JOB_NOT_FOUND';
          throw error;
        }
        sendJson(res, 200, serializeJob(job));
        return;
      }

      if (req.method === 'POST' && url.pathname === '/v1/flow/videos/from-image') {
        const body = await readBody(req);
        const normalized = normalizeGenerationBody(body);
        const imagePath = normalized.imagePath || await selectNewestImageFromDownloads(downloadsDir);
        const request = {
          imagePath,
          prompt: normalized.prompt,
          model: normalized.model,
        };
        const job = jobStore.create(request);

        void Promise.resolve()
          .then(() => runFlowGeneration(request))
          .then((result) => {
            jobStore.update(job.id, {
              status: 'completed',
              result,
              error: null,
            });
          })
          .catch((error) => {
            jobStore.update(job.id, {
              status: 'failed',
              result: null,
              error: {
                code: error.code || null,
                message: error.message,
              },
            });
          });

        sendJson(res, 202, serializeJob(job));
        return;
      }

      sendJson(res, 404, errorBody({
        code: 'NOT_FOUND',
        message: 'Flow proxy route not found',
      }));
    } catch (error) {
      sendJson(res, error.statusCode || 500, errorBody(error));
    }
  };
}

export async function startFlowProxyServer({
  host = process.env.GOOGLE_FLOW_PROXY_HOST || DEFAULT_FLOW_PROXY_HOST,
  port = Number.parseInt(process.env.GOOGLE_FLOW_PROXY_PORT || String(DEFAULT_FLOW_PROXY_PORT), 10),
  handler = createFlowProxyHandler(),
  logger = console,
} = {}) {
  const server = http.createServer(handler);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });
  logger.info?.(`Google Flow proxy listening on http://${host}:${port}`);
  return server;
}

export default {
  DEFAULT_FLOW_PROXY_HOST,
  DEFAULT_FLOW_PROXY_PORT,
  createFlowProxyHandler,
  createInMemoryFlowJobStore,
  startFlowProxyServer,
};
