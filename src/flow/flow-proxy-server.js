import http from 'node:http';
import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { selectNewestImageFromDownloads } from './downloads-image.js';
import {
  buildDefaultFlowProfileDir,
  defaultDownloadsDir,
  defaultSimpleVideoSettings,
  runGoogleFlowImageToVideo,
  sanitizeFlowPromptForComposer,
} from './google-flow-automation.js';

export const DEFAULT_FLOW_PROXY_HOST = '127.0.0.1';
export const DEFAULT_FLOW_PROXY_PORT = 8797;
export const DEFAULT_FLOW_MAX_CONCURRENT_JOBS = 20;
export const FLOW_MODEL_PRESETS = {
  veo31lite: 'Veo 3.1 - Lite [Lower Priority]',
  veolite: 'Veo 3.1 - Lite [Lower Priority]',
  veo31litelowerpriority: 'Veo 3.1 - Lite [Lower Priority]',
  veolitelowerpriority: 'Veo 3.1 - Lite [Lower Priority]',
  veo31fast: 'Veo 3.1 - Fast',
  veofast: 'Veo 3.1 - Fast',
  veo31quality: 'Veo 3.1 - Quality',
  veoquality: 'Veo 3.1 - Quality',
  omniflash: 'Omni Flash',
};
export const FLOW_DURATION_PRESETS = {
  4: '4s',
  6: '6s',
  8: '8s',
  10: '10s',
};

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..', '..');
const defaultUploadDir = path.join(projectRoot, 'uploads', 'flow-api');
const defaultFlowJobStoreDir = path.join(projectRoot, 'api-data', 'flow-jobs');
const FLOW_IMAGE_CONTENT_TYPES = new Map([
  ['image/jpeg', '.jpg'],
  ['image/jpg', '.jpg'],
  ['image/png', '.png'],
  ['image/webp', '.webp'],
  ['image/gif', '.gif'],
]);
const FLOW_IMAGE_EXTENSIONS = new Set([
  '.avif',
  '.bmp',
  '.gif',
  '.heic',
  '.heif',
  '.jpeg',
  '.jpg',
  '.png',
  '.webp',
]);

function nowIso(now) {
  return now().toISOString();
}

function createJobId(now = () => new Date()) {
  return `flow_${now().getTime()}_${crypto.randomBytes(4).toString('hex')}`;
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function responseHeaders(headers = {}) {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Expose-Headers': 'Content-Disposition, Content-Length',
    ...headers,
  };
}

function sendJson(res, statusCode, body) {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, responseHeaders({
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
  }));
  res.end(payload);
}

function sendOptions(res) {
  res.writeHead(204, responseHeaders({
    'Content-Length': 0,
  }));
  res.end();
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

function readRequestBuffer(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('error', reject);
    req.on('end', () => resolve(Buffer.concat(chunks)));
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

function parseBoundary(contentType) {
  const match = String(contentType || '').match(/boundary=(?:"([^"]+)"|([^;]+))/i);
  return match?.[1] || match?.[2] || '';
}

function splitBuffer(buffer, delimiter) {
  const chunks = [];
  let start = 0;
  let index = buffer.indexOf(delimiter, start);

  while (index !== -1) {
    chunks.push(buffer.subarray(start, index));
    start = index + delimiter.length;
    index = buffer.indexOf(delimiter, start);
  }

  chunks.push(buffer.subarray(start));
  return chunks;
}

function trimMultipartBody(buffer) {
  let start = 0;
  let end = buffer.length;

  if (buffer[start] === 13 && buffer[start + 1] === 10) {
    start += 2;
  }
  if (buffer[end - 2] === 13 && buffer[end - 1] === 10) {
    end -= 2;
  }

  return buffer.subarray(start, end);
}

function parseContentDisposition(value) {
  const result = {};
  for (const part of String(value || '').split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (!key || rest.length === 0) {
      continue;
    }
    result[key.toLowerCase()] = rest.join('=').replace(/^"|"$/g, '');
  }
  return result;
}

function parseMultipart(buffer, contentType) {
  const boundary = parseBoundary(contentType);
  if (!boundary) {
    const error = new Error('multipart/form-data boundary is required');
    error.statusCode = 400;
    error.code = 'MULTIPART_BOUNDARY_REQUIRED';
    throw error;
  }

  const boundaryBuffer = Buffer.from(`--${boundary}`);
  const rawParts = splitBuffer(buffer, boundaryBuffer).slice(1);
  const fields = {};
  const files = {};

  const appendPart = (target, fieldName, value) => {
    if (target[fieldName] === undefined) {
      target[fieldName] = value;
      return;
    }
    if (Array.isArray(target[fieldName])) {
      target[fieldName].push(value);
      return;
    }
    target[fieldName] = [target[fieldName], value];
  };

  for (const rawPart of rawParts) {
    const part = trimMultipartBody(rawPart);
    if (part.length === 0 || part.subarray(0, 2).toString('utf8') === '--') {
      continue;
    }

    const headerEnd = part.indexOf(Buffer.from('\r\n\r\n'));
    if (headerEnd === -1) {
      continue;
    }

    const headerText = part.subarray(0, headerEnd).toString('utf8');
    const content = trimMultipartBody(part.subarray(headerEnd + 4));
    const headers = Object.fromEntries(headerText.split('\r\n').map((line) => {
      const [name, ...rest] = line.split(':');
      return [name.toLowerCase(), rest.join(':').trim()];
    }));
    const disposition = parseContentDisposition(headers['content-disposition']);
    const fieldName = disposition.name;
    if (!fieldName) {
      continue;
    }

    if (disposition.filename) {
      appendPart(files, fieldName, {
        fieldName,
        filename: disposition.filename,
        contentType: headers['content-type'] || 'application/octet-stream',
        buffer: content,
      });
    } else {
      appendPart(fields, fieldName, content.toString('utf8'));
    }
  }

  return { fields, files };
}

function sniffImageExtension(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) {
    return '';
  }
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return '.jpg';
  }
  if (
    buffer[0] === 0x89
    && buffer[1] === 0x50
    && buffer[2] === 0x4e
    && buffer[3] === 0x47
  ) {
    return '.png';
  }
  if (
    buffer.subarray(0, 4).toString('ascii') === 'RIFF'
    && buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return '.webp';
  }
  if (buffer.subarray(0, 6).toString('ascii').startsWith('GIF')) {
    return '.gif';
  }
  return '';
}

function imageUploadExtension({ filename, contentType, buffer } = {}) {
  const originalExt = path.extname(String(filename || '')).toLowerCase();
  if (FLOW_IMAGE_EXTENSIONS.has(originalExt)) {
    return originalExt === '.jpeg' ? '.jpg' : originalExt;
  }
  const normalizedContentType = String(contentType || '').split(';')[0].trim().toLowerCase();
  return FLOW_IMAGE_CONTENT_TYPES.get(normalizedContentType)
    || sniffImageExtension(buffer)
    || '.jpg';
}

function sanitizeFileName(value, options = {}) {
  const originalExt = path.extname(String(value || '')).toLowerCase();
  const ext = imageUploadExtension({
    filename: value,
    contentType: options.contentType,
    buffer: options.buffer,
  });
  const base = path.basename(String(value || 'upload'), originalExt || ext)
    .replace(/[^a-z0-9._-]+/gi, '-')
    .replace(/^-+|-+$/g, '')
    || 'upload';
  return `${Date.now()}-${crypto.randomBytes(4).toString('hex')}-${base}${ext}`;
}

async function saveFlowUpload({ file, uploadDir }) {
  if (!file?.buffer?.length) {
    const error = new Error('image upload is required');
    error.statusCode = 400;
    error.code = 'IMAGE_REQUIRED';
    throw error;
  }

  await fs.mkdir(uploadDir, { recursive: true });
  const filePath = path.join(uploadDir, sanitizeFileName(file.filename, {
    contentType: file.contentType,
    buffer: file.buffer,
  }));
  await fs.writeFile(filePath, file.buffer);
  return filePath;
}

async function saveFlowImageBytes({
  bytes,
  uploadDir,
  filename = 'source-image.jpg',
  contentType = 'image/jpeg',
}) {
  return saveFlowUpload({
    uploadDir,
    file: {
      filename,
      contentType,
      buffer: Buffer.from(bytes),
    },
  });
}

async function saveFlowUploads({ files, uploadDir, maxFiles = 3 }) {
  const list = files.flat().filter(Boolean);
  if (list.length === 0) {
    const error = new Error('image upload is required');
    error.statusCode = 400;
    error.code = 'IMAGE_REQUIRED';
    throw error;
  }
  if (list.length > maxFiles) {
    const error = new Error(`at most ${maxFiles} images can be uploaded`);
    error.statusCode = 400;
    error.code = 'TOO_MANY_IMAGES';
    throw error;
  }

  const saved = [];
  for (const file of list) {
    saved.push(await saveFlowUpload({ file, uploadDir }));
  }
  return saved;
}

function isMultipartRequest(req) {
  return /^multipart\/form-data\b/i.test(String(req.headers['content-type'] || ''));
}

function errorBody(error) {
  return {
    error: {
      code: error.code || 'FLOW_PROXY_ERROR',
      message: consumerFailureMessage(error.message || 'Proxy request failed'),
    },
  };
}

function serializeJobRequest(request) {
  const body = {
    prompt: request.prompt,
    model: request.model,
    duration: request.duration,
    imageCount: countRequestImages(request),
  };

  if (request.expectedImageCount) {
    body.expectedImageCount = request.expectedImageCount;
  }
  if (request.imageSourceCounts) {
    body.imageSourceCounts = request.imageSourceCounts;
  }
  if (request.imageSourceFields) {
    body.imageSourceFields = request.imageSourceFields;
  }

  return body;
}

function serializeJobResult(job) {
  if (!job.result) {
    return null;
  }

  const videos = downloadedVideos(job)
    .filter((video) => video?.filePath)
    .map((video, index) => createVideoDescriptor(job, video, index));

  return {
    status: job.result.status || job.status,
    createdAt: job.result.createdAt || job.updatedAt,
    projectUrl: job.result.projectUrl || null,
    videos,
    downloadedVideos: videos,
    output: videos,
  };
}

function consumerFailureMessage(message) {
  return String(message || 'Generation job failed')
    .replace(/\bGoogle\s+Flow\b/gi, 'the provider')
    .replace(/\bFlow\s+generation\s+failed:\s*/gi, 'Generation failed: ')
    .replace(/\bFlow\s+proxy\s+request\s+failed\b/gi, 'Proxy request failed')
    .replace(/\bFlow\s+job\s+file\b/gi, 'Job file')
    .replace(/\bFlow\s+job\b/gi, 'Generation job')
    .replace(/\bFlow\s+job\s+failed\b/gi, 'Generation job failed')
    .replace(/\bFlow\b/gi, 'provider')
    .replace(/\s+/g, ' ')
    .trim();
}

function serializeJobFailure(job) {
  if (job.status !== 'failed' || !job.error) {
    return null;
  }

  const code = job.error.code || 'FLOW_JOB_FAILED';
  const message = consumerFailureMessage(job.error.message);

  return {
    code,
    message,
    retryable: code !== 'FLOW_POLICY_VIOLATION',
    provider: 'google_flow',
  };
}

function serializeJob(job) {
  const failure = serializeJobFailure(job);
  const error = failure
    ? {
        code: failure.code,
        message: failure.message,
        retryable: failure.retryable,
        provider: failure.provider,
      }
    : clone(job.error);

  return {
    id: job.id,
    object: 'flow.generation.job',
    status: job.status,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    request: serializeJobRequest(job.request),
    result: serializeJobResult(job),
    error,
    failure,
    failureCode: failure?.code || null,
    failureMessage: failure?.message || null,
  };
}

export function createInMemoryFlowJobStore({ now = () => new Date() } = {}) {
  const jobs = new Map();

  return {
    create(request, { status = 'running' } = {}) {
      const timestamp = nowIso(now);
      const job = {
        id: createJobId(now),
        status: status === 'queued' ? 'queued' : 'running',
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

function safeFlowJobFileName(id) {
  return `${String(id || 'job').replace(/[^a-z0-9_.-]+/gi, '_')}.json`;
}

function persistFlowJob(dir, job) {
  fsSync.mkdirSync(dir, { recursive: true });
  const filePath = path.join(dir, safeFlowJobFileName(job.id));
  const tmpPath = `${filePath}.${process.pid}.tmp`;
  fsSync.writeFileSync(tmpPath, JSON.stringify(job, null, 2));
  fsSync.renameSync(tmpPath, filePath);
}

function readPersistedFlowJobs(dir, now = () => new Date()) {
  fsSync.mkdirSync(dir, { recursive: true });
  const jobs = [];
  for (const entry of fsSync.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) {
      continue;
    }

    const filePath = path.join(dir, entry.name);
    try {
      const job = JSON.parse(fsSync.readFileSync(filePath, 'utf8'));
      if (!job?.id || !job?.status || !job?.createdAt || !job?.request) {
        continue;
      }

      if (['queued', 'running'].includes(job.status)) {
        job.status = 'failed';
        job.updatedAt = nowIso(now);
        job.result = null;
        job.error = {
          code: 'FLOW_JOB_INTERRUPTED',
          message: 'Generation job was interrupted by a proxy restart before an output was recorded.',
        };
        persistFlowJob(dir, job);
      }

      jobs.push(job);
    } catch {
      // Ignore corrupt sidecar files; a bad persisted job must not stop the proxy.
    }
  }
  return jobs;
}

export function createFileFlowJobStore({
  dir = process.env.GOOGLE_FLOW_JOB_STORE_DIR || defaultFlowJobStoreDir,
  now = () => new Date(),
} = {}) {
  const jobs = new Map();
  for (const job of readPersistedFlowJobs(dir, now)) {
    jobs.set(job.id, job);
  }

  return {
    create(request, { status = 'running' } = {}) {
      const timestamp = nowIso(now);
      const job = {
        id: createJobId(now),
        status: status === 'queued' ? 'queued' : 'running',
        createdAt: timestamp,
        updatedAt: timestamp,
        request: clone(request),
        result: null,
        error: null,
      };
      jobs.set(job.id, job);
      persistFlowJob(dir, job);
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
      persistFlowJob(dir, updated);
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

function countJobsWithStatus(jobStore, status) {
  return jobStore.list().filter((job) => job.status === status).length;
}

function normalizeMaxConcurrentJobs(value) {
  const parsed = Number.parseInt(String(value ?? ''), 10);
  return Number.isFinite(parsed) && parsed > 0
    ? parsed
    : DEFAULT_FLOW_MAX_CONCURRENT_JOBS;
}

function serializeJobList(jobStore, limit = 25) {
  return jobStore.list()
    .sort((left, right) => String(right.createdAt).localeCompare(String(left.createdAt)))
    .slice(0, limit)
    .map((job) => serializeJob(job));
}

function normalizeGenerationBody(body) {
  const input = parseJsonIfPossible(singleFieldValue(body?.input));
  const promptValue = singleFieldValue(body?.prompt)
    ?? (input && typeof input === 'object' ? input.prompt : undefined);
  const prompt = sanitizeFlowPromptForComposer(promptValue).trim();
  if (!prompt) {
    const error = new Error('prompt is required');
    error.statusCode = 400;
    error.code = 'PROMPT_REQUIRED';
    throw error;
  }

  const model = normalizeFlowModel(singleFieldValue(body?.model));
  const duration = normalizeFlowDuration(
    singleFieldValue(body?.duration)
      ?? (input && typeof input === 'object' ? input.duration : undefined),
  );
  const imagePaths = normalizeImagePathList(
    body?.imagePaths
      ?? (input && typeof input === 'object' ? input.imagePaths : undefined),
  );
  const imagePath = singleFieldValue(body?.imagePath)
    ?? (input && typeof input === 'object' ? input.imagePath : undefined);

  return {
    imagePath: typeof imagePath === 'string' ? imagePath : imagePaths[0] || '',
    imagePaths,
    prompt,
    model,
    duration,
  };
}

function singleFieldValue(value) {
  return Array.isArray(value) ? value[value.length - 1] : value;
}

function normalizeImagePathList(value) {
  const values = [];
  const append = (item) => {
    if (typeof item === 'string' && item.trim()) {
      values.push(item.trim());
    }
  };

  if (Array.isArray(value)) {
    for (const item of value) {
      append(item);
    }
  } else if (typeof value === 'string' && value.trim()) {
    try {
      const parsed = JSON.parse(value);
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          append(item);
        }
      } else {
        append(value);
      }
    } catch {
      append(value);
    }
  }

  if (values.length > 3) {
    const error = new Error('at most 3 images can be provided');
    error.statusCode = 400;
    error.code = 'TOO_MANY_IMAGES';
    throw error;
  }
  return values;
}

const IMAGE_REFERENCE_FIELD_NAMES = [
  'input',
  'image1',
  'image2',
  'image3',
  'image_1',
  'image_2',
  'image_3',
  'image[0]',
  'image[1]',
  'image[2]',
  'image_url',
  'imageUrl',
  'imageUrl1',
  'imageUrl2',
  'imageUrl3',
  'image_urls',
  'imageUrls',
  'image_urls[]',
  'imageUrls[]',
  'image_urls[0]',
  'image_urls[1]',
  'image_urls[2]',
  'imageUrls[0]',
  'imageUrls[1]',
  'imageUrls[2]',
  'images',
  'images[]',
  'images[0]',
  'images[1]',
  'images[2]',
  'reference_image',
  'referenceImage',
  'referenceImage1',
  'referenceImage2',
  'referenceImage3',
  'reference_images',
  'referenceImages',
  'reference_images[]',
  'referenceImages[]',
  'referenceImages[0]',
  'referenceImages[1]',
  'referenceImages[2]',
  'source_image',
  'sourceImage',
  'sourceImage1',
  'sourceImage2',
  'sourceImage3',
  'source_images',
  'sourceImages',
  'source_images[]',
  'sourceImages[]',
  'sourceImages[0]',
  'sourceImages[1]',
  'sourceImages[2]',
  'input.image1',
  'input.image2',
  'input.image3',
  'input.image_url',
  'input.imageUrl',
  'input.imageUrls',
  'input.image_urls',
  'input.images',
  'input.referenceImages',
  'input.sourceImages',
  'input[image_url]',
  'input[imageUrl]',
  'input[image_urls]',
  'input[imageUrls]',
  'input[images]',
  'input[images][]',
  'input[referenceImages]',
  'input[referenceImages][]',
  'input[sourceImages]',
  'input[sourceImages][]',
];

function isImageReferenceFieldName(fieldName) {
  const normalized = String(fieldName || '')
    .toLowerCase()
    .replace(/[\s_-]+/g, '');

  return /^image(?:url|urls)?(?:\d+|\[\d+\])?$/.test(normalized)
    || /^images(?:\[\d+\]|\d+)?$/.test(normalized)
    || /^referenceimage(?:s)?(?:\d+|\[\d+\])?$/.test(normalized)
    || /^sourceimage(?:s)?(?:\d+|\[\d+\])?$/.test(normalized);
}

function parseJsonIfPossible(value) {
  if (typeof value !== 'string') {
    return value;
  }
  const trimmed = value.trim();
  if (!trimmed || (trimmed[0] !== '[' && trimmed[0] !== '{')) {
    return value;
  }

  try {
    return JSON.parse(trimmed);
  } catch {
    return value;
  }
}

function directFieldValue(source, fieldName) {
  if (!source || typeof source !== 'object') {
    return undefined;
  }
  if (Object.hasOwn(source, fieldName)) {
    return source[fieldName];
  }

  const parts = fieldName.split('.');
  let current = source;
  for (const part of parts) {
    if (!current || typeof current !== 'object' || !Object.hasOwn(current, part)) {
      return undefined;
    }
    current = current[part];
  }
  return current;
}

function collectImageReferencesFromValue(value, references, fieldPath = '') {
  const parsed = parseJsonIfPossible(value);

  if (Array.isArray(parsed)) {
    for (const [index, item] of parsed.entries()) {
      collectImageReferencesFromValue(item, references, `${fieldPath}[${index}]`);
    }
    return;
  }

  if (parsed && typeof parsed === 'object') {
    const candidate = parsed.url
      ?? parsed.image_url
      ?? parsed.imageUrl
      ?? parsed.src
      ?? parsed.href;
    if (candidate !== undefined) {
      collectImageReferencesFromValue(candidate, references, fieldPath);
      return;
    }
    for (const fieldName of IMAGE_REFERENCE_FIELD_NAMES) {
      const nested = directFieldValue(parsed, fieldName);
      if (nested !== undefined) {
        collectImageReferencesFromValue(nested, references, fieldPath ? `${fieldPath}.${fieldName}` : fieldName);
      }
    }
    for (const [key, nested] of Object.entries(parsed)) {
      if (isImageReferenceFieldName(key)) {
        collectImageReferencesFromValue(nested, references, fieldPath ? `${fieldPath}.${key}` : key);
      }
    }
    return;
  }

  if (typeof parsed !== 'string') {
    return;
  }

  const text = parsed.trim();
  if (!text) {
    return;
  }

  if (/^data:image\//i.test(text) || /^https?:\/\//i.test(text)) {
    references.push({
      fieldPath,
      value: text,
    });
  }
}

function collectImageReferenceEntries(source) {
  const references = [];
  for (const fieldName of IMAGE_REFERENCE_FIELD_NAMES) {
    const value = directFieldValue(source, fieldName);
    if (value !== undefined) {
      collectImageReferencesFromValue(value, references, fieldName);
    }
  }
  for (const [fieldName, value] of Object.entries(source || {})) {
    if (isImageReferenceFieldName(fieldName)) {
      collectImageReferencesFromValue(value, references, fieldName);
    }
  }

  const seen = new Set();
  const unique = [];
  for (const reference of references) {
    if (seen.has(reference.value)) {
      continue;
    }
    seen.add(reference.value);
    unique.push(reference);
  }
  return unique.slice(0, 4);
}

function collectImageReferences(source) {
  return collectImageReferenceEntries(source).map((reference) => reference.value);
}

function normalizeFlowImageContentType(value) {
  const contentType = String(value || '').split(';')[0].trim().toLowerCase();
  if (!FLOW_IMAGE_CONTENT_TYPES.has(contentType)) {
    const error = new Error('source image content type is not supported');
    error.statusCode = 400;
    error.code = 'UNSUPPORTED_IMAGE_CONTENT_TYPE';
    throw error;
  }
  return contentType === 'image/jpg' ? 'image/jpeg' : contentType;
}

function dataImageReferenceToUpload(reference) {
  const match = String(reference).match(/^data:([^;,]+)(;base64)?,(.*)$/is);
  if (!match || !match[2]) {
    const error = new Error('image data URL must be base64 encoded');
    error.statusCode = 400;
    error.code = 'INVALID_IMAGE_DATA_URL';
    throw error;
  }

  const contentType = normalizeFlowImageContentType(match[1]);
  const extension = FLOW_IMAGE_CONTENT_TYPES.get(contentType) || '.jpg';
  return {
    bytes: Buffer.from(match[3], 'base64'),
    contentType,
    filename: `source-image${extension}`,
  };
}

async function remoteImageReferenceToUpload(reference, { fetchImpl = fetch }) {
  let url;
  try {
    url = new URL(reference);
  } catch {
    const error = new Error('image URL must be a valid URL');
    error.statusCode = 400;
    error.code = 'INVALID_IMAGE_URL';
    throw error;
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    const error = new Error('image URL must use http or https');
    error.statusCode = 400;
    error.code = 'INVALID_IMAGE_URL';
    throw error;
  }

  const response = await fetchImpl(url);
  if (!response.ok) {
    const error = new Error(`failed to download source image (${response.status})`);
    error.statusCode = 400;
    error.code = 'IMAGE_URL_DOWNLOAD_FAILED';
    throw error;
  }

  const contentType = normalizeFlowImageContentType(response.headers.get('content-type'));
  const extension = FLOW_IMAGE_CONTENT_TYPES.get(contentType) || '.jpg';
  return {
    bytes: Buffer.from(await response.arrayBuffer()),
    contentType,
    filename: path.basename(url.pathname) || `source-image${extension}`,
  };
}

async function saveImageReferences({ references, uploadDir, fetchImpl = fetch, maxFiles = 3 }) {
  if (references.length > maxFiles) {
    const error = new Error(`at most ${maxFiles} images can be provided`);
    error.statusCode = 400;
    error.code = 'TOO_MANY_IMAGES';
    throw error;
  }

  const saved = [];
  for (const reference of references) {
    const upload = /^data:image\//i.test(reference)
      ? dataImageReferenceToUpload(reference)
      : await remoteImageReferenceToUpload(reference, { fetchImpl });
    saved.push(await saveFlowImageBytes({
      uploadDir,
      bytes: upload.bytes,
      contentType: upload.contentType,
      filename: upload.filename,
    }));
  }
  return saved;
}

const MULTIPART_IMAGE_FIELD_NAMES = new Set([
  'image',
  'image[]',
  'images',
  'images[]',
  'file',
  'file[]',
  'files',
  'files[]',
  'reference_image',
  'reference_image[]',
  'reference_images',
  'reference_images[]',
  'referenceImage',
  'referenceImage[]',
  'referenceImages',
  'referenceImages[]',
  'input.image',
  'input.image[]',
  'input.images',
  'input.images[]',
  'input[image]',
  'input[image][]',
  'input[images]',
  'input[images][]',
]);

const EXPECTED_IMAGE_COUNT_FIELD_NAMES = [
  'image_count',
  'imageCount',
  'expected_image_count',
  'expectedImageCount',
  'input.image_count',
  'input.imageCount',
  'input[image_count]',
  'input[imageCount]',
];

function isImageUploadField(fieldName, file) {
  return MULTIPART_IMAGE_FIELD_NAMES.has(fieldName)
    || /^image\//i.test(String(file?.contentType || ''))
    || /\.(avif|bmp|gif|heic|heif|jpe?g|png|webp)$/i.test(String(file?.filename || ''));
}

function multipartImageFiles(files) {
  const uploads = [];
  for (const [fieldName, value] of Object.entries(files || {})) {
    const list = Array.isArray(value) ? value : [value];
    for (const file of list) {
      if (file && isImageUploadField(fieldName, file)) {
        uploads.push(file);
      }
    }
  }
  return uploads;
}

function normalizeExpectedImageCount(fields) {
  for (const fieldName of EXPECTED_IMAGE_COUNT_FIELD_NAMES) {
    const value = singleFieldValue(directFieldValue(fields, fieldName));
    if (value === undefined || value === null || String(value).trim() === '') {
      continue;
    }

    const count = Number.parseInt(String(value).trim(), 10);
    if (!Number.isInteger(count) || count < 1 || count > 3) {
      const error = new Error('image_count must be one of: 1, 2, 3');
      error.statusCode = 400;
      error.code = 'INVALID_IMAGE_COUNT';
      throw error;
    }
    return count;
  }
  return null;
}

function inferExpectedImageCountFromPrompt(prompt) {
  const text = String(prompt || '').toLowerCase();
  const counts = [];

  const numberedImageRefs = [...text.matchAll(/\b(?:image|reference|ref)\s*([123])\b/g)]
    .map((match) => Number.parseInt(match[1], 10))
    .filter((count) => Number.isInteger(count));
  if (numberedImageRefs.length > 0) {
    counts.push(Math.max(...numberedImageRefs));
  }

  for (const match of text.matchAll(/\b(?:all\s+)?([23])\s+(?:source\s+|reference\s+|product\s+)?images?\b/g)) {
    counts.push(Number.parseInt(match[1], 10));
  }

  const wordCounts = {
    two: 2,
    both: 2,
    three: 3,
  };
  for (const [word, count] of Object.entries(wordCounts)) {
    const pattern = new RegExp(`\\b(?:all\\s+)?${word}\\s+(?:source\\s+|reference\\s+|product\\s+)?images?\\b`, 'i');
    if (pattern.test(text)) {
      counts.push(count);
    }
  }

  const inferred = counts.length > 0 ? Math.max(...counts) : 0;
  return inferred >= 2 && inferred <= 3 ? inferred : null;
}

function resolveExpectedImageCount(fields, prompt) {
  return normalizeExpectedImageCount(fields) || inferExpectedImageCountFromPrompt(prompt);
}

function countRequestImages(request) {
  if (Array.isArray(request?.imagePaths)) {
    return request.imagePaths.filter(Boolean).length;
  }
  return request?.imagePath ? 1 : 0;
}

function assertExpectedImageCount({ expectedImageCount, actualImageCount }) {
  if (!expectedImageCount || actualImageCount === expectedImageCount) {
    return;
  }

  const error = new Error(`expected ${expectedImageCount} image upload(s), received ${actualImageCount}`);
  error.statusCode = 400;
  error.code = 'IMAGE_COUNT_MISMATCH';
  throw error;
}

async function readGenerationRequest(req, { downloadsDir, uploadDir, fetchImpl = fetch }) {
  if (isMultipartRequest(req)) {
    const body = await readRequestBuffer(req);
    const { fields, files } = parseMultipart(body, req.headers['content-type']);
    const normalized = normalizeGenerationBody(fields);
    const expectedImageCount = resolveExpectedImageCount(fields, normalized.prompt);
    const uploadFiles = multipartImageFiles(files);
    const imageReferenceEntries = collectImageReferenceEntries(fields);
    const imageReferences = imageReferenceEntries.map((reference) => reference.value);
    assertExpectedImageCount({
      expectedImageCount,
      actualImageCount: normalized.imagePaths.length > 0
        ? normalized.imagePaths.length
        : uploadFiles.length + imageReferences.length,
    });
    const uploadedImagePaths = uploadFiles.length > 0
      ? await saveFlowUploads({ files: uploadFiles, uploadDir })
      : [];
    const referencedImagePaths = imageReferences.length > 0
      ? await saveImageReferences({ references: imageReferences, uploadDir, fetchImpl })
      : [];
    const imagePaths = normalized.imagePaths.length > 0
      ? normalized.imagePaths
      : [...uploadedImagePaths, ...referencedImagePaths];
    if (imagePaths.length > 3) {
      const error = new Error('at most 3 images can be provided');
      error.statusCode = 400;
      error.code = 'TOO_MANY_IMAGES';
      throw error;
    }
    assertExpectedImageCount({
      expectedImageCount,
      actualImageCount: imagePaths.length,
    });
    return {
      ...normalized,
      ...(expectedImageCount ? { expectedImageCount } : {}),
      imageSourceCounts: {
        multipartFiles: uploadFiles.length,
        imageReferences: imageReferences.length,
        localPaths: normalized.imagePaths.length,
      },
      imageSourceFields: {
        multipartFiles: uploadFiles.map((file) => file.fieldName).filter(Boolean),
        imageReferences: imageReferenceEntries.map((reference) => reference.fieldPath).filter(Boolean),
      },
      imagePaths,
      imagePath: normalized.imagePath || imagePaths[0],
    };
  }

  const body = await readBody(req);
  const normalized = normalizeGenerationBody(body);
  const expectedImageCount = resolveExpectedImageCount(body, normalized.prompt);
  const imageReferenceEntries = collectImageReferenceEntries(body);
  const imageReferences = imageReferenceEntries.map((reference) => reference.value);
  if (expectedImageCount && normalized.imagePaths.length === 0 && !normalized.imagePath) {
    assertExpectedImageCount({
      expectedImageCount,
      actualImageCount: imageReferences.length,
    });
  }
  const referencedImagePaths = imageReferences.length > 0
    ? await saveImageReferences({ references: imageReferences, uploadDir, fetchImpl })
    : [];
  const imagePath = normalized.imagePath || referencedImagePaths[0] || await selectNewestImageFromDownloads(downloadsDir);
  const imagePaths = normalized.imagePaths.length > 0
    ? normalized.imagePaths
    : referencedImagePaths.length > 0
      ? referencedImagePaths
      : [imagePath];
  if (imagePaths.length > 3) {
    const error = new Error('at most 3 images can be provided');
    error.statusCode = 400;
    error.code = 'TOO_MANY_IMAGES';
    throw error;
  }
  assertExpectedImageCount({
    expectedImageCount,
    actualImageCount: imagePaths.filter(Boolean).length,
  });
  return {
    ...normalized,
    ...(expectedImageCount ? { expectedImageCount } : {}),
    imageSourceCounts: {
      multipartFiles: 0,
      imageReferences: imageReferences.length,
      localPaths: normalized.imagePaths.length + (normalized.imagePath ? 1 : 0),
    },
    imageSourceFields: {
      multipartFiles: [],
      imageReferences: imageReferenceEntries.map((reference) => reference.fieldPath).filter(Boolean),
    },
    imagePath,
    imagePaths,
  };
}

function normalizeFlowModelKey(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/\bgemini\b/g, '')
    .replace(/[^a-z0-9]+/g, '');
}

export function normalizeFlowModel(value) {
  const raw = String(value || '').trim();
  if (!raw) {
    return defaultSimpleVideoSettings.model;
  }

  const matched = FLOW_MODEL_PRESETS[normalizeFlowModelKey(raw)];
  if (matched) {
    return matched;
  }

  const error = new Error('model must be one of: veo3.1-lite, veo3.1-lite-lower-priority, veo3.1-fast, veo3.1-quality, omni-flash');
  error.statusCode = 400;
  error.code = 'INVALID_MODEL';
  throw error;
}

export function normalizeFlowDuration(value) {
  const raw = String(value || '').trim();
  if (!raw) {
    return defaultSimpleVideoSettings.duration;
  }

  const durationNumber = raw.match(/\d+/)?.[0] || '';
  const matched = FLOW_DURATION_PRESETS[durationNumber];
  if (matched) {
    return matched;
  }

  const error = new Error('duration must be one of: 4s, 6s, 8s, 10s');
  error.statusCode = 400;
  error.code = 'INVALID_DURATION';
  throw error;
}

function parseJobPath(pathname) {
  const match = pathname.match(/^\/v1\/flow\/jobs\/([^/]+)$/);
  return match ? decodeURIComponent(match[1]) : '';
}

function parseJobFilesPath(pathname) {
  const match = pathname.match(/^\/v1\/flow\/jobs\/([^/]+)\/files(?:\/([^/]+))?$/);
  if (!match) {
    return null;
  }
  return {
    jobId: decodeURIComponent(match[1]),
    fileName: match[2] ? decodeURIComponent(match[2]) : '',
  };
}

function downloadedVideos(job) {
  return Array.isArray(job?.result?.downloadedVideos)
    ? job.result.downloadedVideos
    : [];
}

function videoFileName(video, index) {
  return path.basename(String(video.filePath || `generated-video-${index + 1}.mp4`));
}

function createVideoDescriptor(job, video, index, sizeBytes = video.sizeBytes) {
  const name = videoFileName(video, index);
  return {
    object: 'flow.generation.video',
    sourceIndex: Number.isFinite(video.sourceIndex) ? video.sourceIndex : index,
    name,
    contentType: video.contentType || 'video/mp4',
    sizeBytes: Number.isFinite(sizeBytes) ? sizeBytes : null,
    url: `/v1/flow/jobs/${encodeURIComponent(job.id)}/files/${encodeURIComponent(name)}`,
  };
}

async function createFileMetadata(job, video, index) {
  let sizeBytes = Number.isFinite(video.sizeBytes) ? video.sizeBytes : null;

  if (video.filePath) {
    try {
      const stat = await fs.stat(video.filePath);
      sizeBytes = stat.size;
    } catch {
      // The status endpoint still reports metadata even if the local file was removed.
    }
  }

  return createVideoDescriptor(job, video, index, sizeBytes);
}

async function listJobFiles(job) {
  const files = [];
  for (const [index, video] of downloadedVideos(job).entries()) {
    if (!video?.filePath) {
      continue;
    }
    files.push(await createFileMetadata(job, video, index));
  }
  return files;
}

function findJobVideoFile(job, requestedName) {
  return downloadedVideos(job).find((video) => (
    video?.filePath && path.basename(video.filePath) === requestedName
  ));
}

function safeHeaderFileName(value) {
  return path.basename(String(value || 'generated-video.mp4')).replace(/["\r\n]/g, '_');
}

async function sendJobFile(res, job, fileName, { headOnly = false } = {}) {
  const video = findJobVideoFile(job, fileName);
  if (!video) {
    const error = new Error('Flow job file not found');
    error.statusCode = 404;
    error.code = 'FILE_NOT_FOUND';
    throw error;
  }

  let body;
  try {
    body = await fs.readFile(video.filePath);
  } catch {
    const error = new Error('Flow job file is no longer available');
    error.statusCode = 404;
    error.code = 'FILE_NOT_AVAILABLE';
    throw error;
  }

  res.writeHead(200, responseHeaders({
    'Content-Type': video.contentType || 'video/mp4',
    'Content-Length': body.length,
    'Content-Disposition': `attachment; filename="${safeHeaderFileName(fileName)}"`,
  }));
  res.end(headOnly ? undefined : body);
}

export function createFlowProxyHandler({
  jobStore = createFileFlowJobStore(),
  authToken = process.env.GOOGLE_FLOW_PROXY_TOKEN || '',
  downloadsDir = process.env.GOOGLE_FLOW_DOWNLOADS_DIR || defaultDownloadsDir(),
  uploadDir = process.env.GOOGLE_FLOW_UPLOAD_DIR || defaultUploadDir,
  fetchImpl = fetch,
  maxConcurrentJobs = process.env.GOOGLE_FLOW_MAX_CONCURRENT_JOBS || DEFAULT_FLOW_MAX_CONCURRENT_JOBS,
  runFlowGeneration = async (request) => runGoogleFlowImageToVideo({
    imagePath: request.imagePath,
    imagePaths: request.imagePaths,
    prompt: request.prompt,
    profileDir: process.env.GOOGLE_FLOW_PROFILE_DIR || buildDefaultFlowProfileDir(),
    outputDir: process.env.GOOGLE_FLOW_OUTPUT_DIR,
    keepOpen: process.env.GOOGLE_FLOW_KEEP_OPEN === 'true',
    closePageAfterRun: true,
    waitForCloseSignal: false,
    simpleVideoSettings: {
      ...defaultSimpleVideoSettings,
      model: request.model || defaultSimpleVideoSettings.model,
      duration: request.duration || defaultSimpleVideoSettings.duration,
    },
  }),
} = {}) {
  const concurrencyLimit = normalizeMaxConcurrentJobs(maxConcurrentJobs);
  const queuedJobIds = [];
  let drainScheduled = false;

  function scheduleQueueDrain() {
    if (drainScheduled) {
      return;
    }
    drainScheduled = true;
    queueMicrotask(() => {
      drainScheduled = false;
      drainQueue();
    });
  }

  function startJob(job) {
    let runnableJob = job;
    if (runnableJob.status === 'queued') {
      runnableJob = jobStore.update(runnableJob.id, {
        status: 'running',
        error: null,
      });
    }

    if (!runnableJob || runnableJob.status !== 'running') {
      scheduleQueueDrain();
      return;
    }

    void Promise.resolve()
      .then(() => runFlowGeneration(runnableJob.request))
      .then((result) => {
        jobStore.update(runnableJob.id, {
          status: 'completed',
          result,
          error: null,
        });
      })
      .catch((error) => {
        jobStore.update(runnableJob.id, {
          status: 'failed',
          result: null,
          error: {
            code: error.code || 'FLOW_JOB_FAILED',
            message: error.message,
          },
        });
      })
      .finally(scheduleQueueDrain);
  }

  function drainQueue() {
    while (countJobsWithStatus(jobStore, 'running') < concurrencyLimit && queuedJobIds.length > 0) {
      const jobId = queuedJobIds.shift();
      const job = jobStore.get(jobId);
      if (!job || job.status !== 'queued') {
        continue;
      }
      startJob(job);
    }
  }

  function healthBody() {
    return {
      status: 'ok',
      service: 'google-flow-proxy',
      activeJobs: countActiveJobs(jobStore),
      runningJobs: countJobsWithStatus(jobStore, 'running'),
      queuedJobs: countJobsWithStatus(jobStore, 'queued'),
      maxConcurrentJobs: concurrencyLimit,
    };
  }

  return async function flowProxyHandler(req, res) {
    const url = new URL(req.url, 'http://127.0.0.1');

    try {
      if (req.method === 'OPTIONS' && url.pathname.startsWith('/v1/flow/')) {
        sendOptions(res);
        return;
      }

      if (req.method === 'GET' && url.pathname === '/health') {
        sendJson(res, 200, healthBody());
        return;
      }

      if (url.pathname.startsWith('/v1/flow/')) {
        assertAuthorized(req, authToken);
      }

      if (req.method === 'GET' && url.pathname === '/v1/flow/health') {
        sendJson(res, 200, healthBody());
        return;
      }

      if (req.method === 'GET' && url.pathname === '/v1/flow/jobs') {
        const limit = Math.max(1, Math.min(100, Number.parseInt(url.searchParams.get('limit') || '25', 10) || 25));
        sendJson(res, 200, {
          object: 'list',
          data: serializeJobList(jobStore, limit),
        });
        return;
      }

      const jobFilesPath = parseJobFilesPath(url.pathname);
      if ((req.method === 'GET' || req.method === 'HEAD') && jobFilesPath) {
        const job = jobStore.get(jobFilesPath.jobId);
        if (!job) {
          const error = new Error('Flow job not found');
          error.statusCode = 404;
          error.code = 'JOB_NOT_FOUND';
          throw error;
        }

        if (jobFilesPath.fileName) {
          await sendJobFile(res, job, jobFilesPath.fileName, { headOnly: req.method === 'HEAD' });
          return;
        }

        sendJson(res, 200, {
          object: 'list',
          data: await listJobFiles(job),
        });
        return;
      }

      const jobId = parseJobPath(url.pathname);
      if (req.method === 'GET' && jobId) {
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
        const request = await readGenerationRequest(req, { downloadsDir, uploadDir, fetchImpl });
        const shouldQueue = countJobsWithStatus(jobStore, 'running') >= concurrencyLimit;
        const job = jobStore.create(request, {
          status: shouldQueue ? 'queued' : 'running',
        });

        if (shouldQueue) {
          queuedJobIds.push(job.id);
        } else {
          startJob(job);
        }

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
  DEFAULT_FLOW_MAX_CONCURRENT_JOBS,
  DEFAULT_FLOW_PROXY_HOST,
  DEFAULT_FLOW_PROXY_PORT,
  createFlowProxyHandler,
  createFileFlowJobStore,
  createInMemoryFlowJobStore,
  startFlowProxyServer,
};
