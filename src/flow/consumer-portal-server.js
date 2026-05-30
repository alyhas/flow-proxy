import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_FLOW_PROXY_HOST,
  DEFAULT_FLOW_PROXY_PORT,
} from './flow-proxy-server.js';

export const DEFAULT_FLOW_CONSUMER_HOST = '127.0.0.1';
export const DEFAULT_FLOW_CONSUMER_PORT = 8798;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..', '..');
const defaultPortalPath = path.join(projectRoot, 'frontend', 'flow-consumer-portal', 'index.html');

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

  for (const rawPart of rawParts) {
    let part = trimMultipartBody(rawPart);
    if (part.length === 0 || part.subarray(0, 2).toString('utf8') === '--') {
      continue;
    }

    const headerEnd = part.indexOf(Buffer.from('\r\n\r\n'));
    if (headerEnd === -1) {
      continue;
    }

    const headerText = part.subarray(0, headerEnd).toString('utf8');
    let content = trimMultipartBody(part.subarray(headerEnd + 4));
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
      files[fieldName] = {
        filename: disposition.filename,
        contentType: headers['content-type'] || 'application/octet-stream',
        buffer: content,
      };
    } else {
      fields[fieldName] = content.toString('utf8');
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

function sanitizeFileName(value) {
  const ext = path.extname(String(value || '')).toLowerCase() || '.jpg';
  const base = path.basename(String(value || 'upload'), ext)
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
  const filePath = path.join(uploadDir, sanitizeFileName(file.filename));
  await fs.writeFile(filePath, file.buffer);
  return filePath;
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
  if (model === 'veo3.1-fast' || model === 'omni-flash') {
    return model;
  }

  const error = new Error('model must be either veo3.1-fast or omni-flash');
  error.statusCode = 400;
  error.code = 'INVALID_MODEL';
  throw error;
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
        const prompt = String(fields.prompt || '').trim();
        const model = normalizePortalModel(fields.model);
        assertPrompt(prompt);
        const imagePath = await savePortalUpload({
          file: files.image,
          uploadDir,
        });

        const proxyResponse = await proxyJson({
          url: `${flowProxyBaseUrl}/v1/flow/videos/from-image`,
          token: flowProxyToken,
          method: 'POST',
          body: {
            imagePath,
            prompt,
            model,
          },
          fetchImpl,
        });

        sendJson(res, proxyResponse.statusCode, {
          ...proxyResponse.payload,
          portal: {
            uploadedImagePath: imagePath,
            requestedModel: model,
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
