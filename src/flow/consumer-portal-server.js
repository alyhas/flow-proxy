import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_FLOW_PROXY_HOST,
  DEFAULT_FLOW_PROXY_PORT,
  normalizeFlowDuration,
} from './flow-proxy-server.js';

export const DEFAULT_FLOW_CONSUMER_HOST = '127.0.0.1';
export const DEFAULT_FLOW_CONSUMER_PORT = 8798;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..', '..');
const defaultPortalPath = path.join(projectRoot, 'frontend', 'flow-consumer-portal', 'index.html');
const IMAGE_CONTENT_TYPES = new Map([
  ['image/jpeg', '.jpg'],
  ['image/jpg', '.jpg'],
  ['image/png', '.png'],
  ['image/webp', '.webp'],
  ['image/gif', '.gif'],
]);
const IMAGE_EXTENSIONS = new Set([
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

function sendJson(res, statusCode, body) {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

function sendHtml(res, html) {
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': Buffer.byteLength(html),
  });
  res.end(html);
}

function errorBody(error) {
  return {
    error: {
      code: error.code || 'FLOW_CONSUMER_PORTAL_ERROR',
      message: error.message || 'Portal request failed',
    },
  };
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

function readRequestBuffer(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('error', reject);
    req.on('end', () => resolve(Buffer.concat(chunks)));
  });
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
  if (IMAGE_EXTENSIONS.has(originalExt)) {
    return originalExt === '.jpeg' ? '.jpg' : originalExt;
  }
  const normalizedContentType = String(contentType || '').split(';')[0].trim().toLowerCase();
  return IMAGE_CONTENT_TYPES.get(normalizedContentType)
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

async function savePortalUpload({ file, uploadDir }) {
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

function isPortalImageUploadField(fieldName, file) {
  return [
    'image',
    'image[]',
    'images',
    'images[]',
    'file',
    'files',
    'files[]',
    'referenceImages',
    'referenceImages[]',
  ].includes(fieldName)
    || /^image\//i.test(String(file?.contentType || ''))
    || /\.(avif|bmp|gif|heic|heif|jpe?g|png|webp)$/i.test(String(file?.filename || ''));
}

function portalImageFiles(files) {
  const uploads = [];
  for (const [fieldName, value] of Object.entries(files || {})) {
    const list = Array.isArray(value) ? value : [value];
    for (const file of list) {
      if (file && isPortalImageUploadField(fieldName, file)) {
        uploads.push(file);
      }
    }
  }
  return uploads;
}

async function savePortalUploads({ files, uploadDir, maxFiles = 3 }) {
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
    saved.push(await savePortalUpload({ file, uploadDir }));
  }
  return saved;
}

async function proxyJson({ url, token, method = 'GET', body, fetchImpl = fetch }) {
  const response = await fetchImpl(url, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const payload = await response.json().catch(() => ({}));
  return {
    statusCode: response.status,
    payload,
  };
}

function assertPrompt(prompt) {
  if (!String(prompt || '').trim()) {
    const error = new Error('prompt is required');
    error.statusCode = 400;
    error.code = 'PROMPT_REQUIRED';
    throw error;
  }
}

function normalizePortalModel(value) {
  const model = String(value || 'veo3.1-fast').trim();
  if (
    model === 'veo3.1-lite'
    || model === 'veo3.1-lite-lower-priority'
    || model === 'veo3.1-fast'
    || model === 'veo3.1-quality'
    || model === 'omni-flash'
  ) {
    return model;
  }

  const error = new Error('model must be one of: veo3.1-lite, veo3.1-lite-lower-priority, veo3.1-fast, veo3.1-quality, omni-flash');
  error.statusCode = 400;
  error.code = 'INVALID_MODEL';
  throw error;
}

function normalizePortalDuration(value) {
  return normalizeFlowDuration(value);
}

function lastFieldValue(value) {
  return Array.isArray(value) ? value[value.length - 1] : value;
}

export function createFlowConsumerPortalHandler({
  flowProxyBaseUrl = `http://${DEFAULT_FLOW_PROXY_HOST}:${DEFAULT_FLOW_PROXY_PORT}`,
  flowProxyToken = process.env.GOOGLE_FLOW_PROXY_TOKEN || '',
  uploadDir = path.join(projectRoot, 'uploads', 'flow-consumer'),
  portalPath = defaultPortalPath,
  fetchImpl = fetch,
} = {}) {
  return async function flowConsumerPortalHandler(req, res) {
    const url = new URL(req.url, 'http://127.0.0.1');

    try {
      if (req.method === 'GET' && url.pathname === '/') {
        sendHtml(res, await fs.readFile(portalPath, 'utf8'));
        return;
      }

      if (req.method === 'GET' && url.pathname === '/health') {
        const proxyHealth = await proxyJson({
          url: `${flowProxyBaseUrl}/health`,
          token: '',
          fetchImpl,
        }).catch((error) => ({
          statusCode: 502,
          payload: { error: { message: error.message } },
        }));
        sendJson(res, 200, {
          status: 'ok',
          service: 'google-flow-consumer-portal',
          flowProxyBaseUrl,
          proxy: proxyHealth.payload,
        });
        return;
      }

      if (req.method === 'POST' && url.pathname === '/portal/flow/videos/from-image') {
        const body = await readRequestBuffer(req);
        const { fields, files } = parseMultipart(body, req.headers['content-type']);
        const prompt = String(lastFieldValue(fields.prompt) || '').trim();
        const model = normalizePortalModel(lastFieldValue(fields.model));
        const duration = normalizePortalDuration(lastFieldValue(fields.duration));
        assertPrompt(prompt);
        const imageFiles = portalImageFiles(files);
        const imagePaths = await savePortalUploads({
          files: imageFiles,
          uploadDir,
        });

        const proxyResponse = await proxyJson({
          url: `${flowProxyBaseUrl}/v1/flow/videos/from-image`,
          token: flowProxyToken,
          method: 'POST',
          body: {
            imagePaths,
            image_count: imagePaths.length,
            prompt,
            model,
            duration,
          },
          fetchImpl,
        });

        sendJson(res, proxyResponse.statusCode, {
          ...proxyResponse.payload,
          portal: {
            uploadedImagePath: imagePaths[0],
            uploadedImagePaths: imagePaths,
            uploadedImageCount: imagePaths.length,
            requestedModel: model,
            requestedDuration: duration,
          },
        });
        return;
      }

      if (req.method === 'GET' && url.pathname.startsWith('/portal/flow/jobs/')) {
        const jobId = encodeURIComponent(decodeURIComponent(url.pathname.split('/').pop() || ''));
        const proxyResponse = await proxyJson({
          url: `${flowProxyBaseUrl}/v1/flow/jobs/${jobId}`,
          token: flowProxyToken,
          fetchImpl,
        });
        sendJson(res, proxyResponse.statusCode, proxyResponse.payload);
        return;
      }

      sendJson(res, 404, errorBody({
        code: 'NOT_FOUND',
        message: 'Portal route not found',
      }));
    } catch (error) {
      sendJson(res, error.statusCode || 500, errorBody(error));
    }
  };
}

export async function startFlowConsumerPortalServer({
  host = process.env.GOOGLE_FLOW_CONSUMER_HOST || DEFAULT_FLOW_CONSUMER_HOST,
  port = Number.parseInt(process.env.GOOGLE_FLOW_CONSUMER_PORT || String(DEFAULT_FLOW_CONSUMER_PORT), 10),
  handler = createFlowConsumerPortalHandler(),
  logger = console,
} = {}) {
  const server = http.createServer(handler);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });
  logger.info?.(`Google Flow consumer portal listening on http://${host}:${port}`);
  return server;
}

export default {
  DEFAULT_FLOW_CONSUMER_HOST,
  DEFAULT_FLOW_CONSUMER_PORT,
  createFlowConsumerPortalHandler,
  startFlowConsumerPortalServer,
};
