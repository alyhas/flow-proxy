import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import config from '../config.js';
import { normalizeImageContentType } from './generations.js';

const CONTENT_TYPE_TO_EXTENSION = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
};

function resolveDataDir(dataDir) {
  return path.resolve(dataDir || path.join(config.PROJECT_ROOT, 'api-data'));
}

function sanitizeFilename(filename) {
  const baseName = path.basename(filename || 'upload');
  return baseName.replace(/[^A-Za-z0-9._-]+/g, '-');
}

function inferExtension(contentType, originalFilename) {
  const byType = CONTENT_TYPE_TO_EXTENSION[String(contentType || '').trim().toLowerCase()];
  if (byType) {
    return byType;
  }

  const fromName = path.extname(originalFilename || '').toLowerCase();
  if (fromName) {
    return fromName;
  }

  return '.bin';
}

async function writeTempFile({ dataDir, contentType, originalFilename, bytes }) {
  const rootDir = path.join(resolveDataDir(dataDir), 'source-files');
  await fs.mkdir(rootDir, { recursive: true });

  const safeName = sanitizeFilename(originalFilename);
  const extension = inferExtension(contentType, safeName);
  const stem = safeName.replace(new RegExp(`${extension.replace('.', '\\.')}$`, 'i'), '') || 'source';
  const filePath = path.join(rootDir, `${stem}-${randomUUID().slice(0, 8)}${extension}`);

  await fs.writeFile(filePath, bytes);

  return filePath;
}

function buildMultipartBody(formData) {
  const body = {
    model: formData.get('model'),
    input: {
      prompt: formData.get('prompt'),
    },
  };

  for (const key of ['ratio', 'duration', 'quality']) {
    const value = formData.get(key);
    if (typeof value === 'string' && value.trim()) {
      body.input[key] = value.trim();
    }
  }

  return body;
}

export async function readMultipartGenerationRequest(req, { dataDir } = {}) {
  const request = new Request('http://127.0.0.1/upload', {
    method: req.method,
    headers: req.headers,
    body: req,
    duplex: 'half',
  });
  const formData = await request.formData();
  const image = formData.get('image');

  if (!(image instanceof File)) {
    throw new Error('image file is required');
  }

  const filePath = await writeTempFile({
    dataDir,
    contentType: image.type,
    originalFilename: image.name,
    bytes: Buffer.from(await image.arrayBuffer()),
  });

  return {
    body: buildMultipartBody(formData),
    uploadedSource: {
      type: 'upload',
      filePath,
      contentType: image.type,
      originalFilename: image.name,
    },
  };
}

export async function downloadRemoteSourceFile(imageUrl, { dataDir, fetchImpl = fetch } = {}) {
  const response = await fetchImpl(imageUrl);
  if (!response.ok) {
    throw new Error(`Failed to download source image (${response.status})`);
  }

  const contentType = normalizeImageContentType(response.headers.get('content-type'));
  if (!CONTENT_TYPE_TO_EXTENSION[contentType]) {
    throw new Error('Remote source content type is not supported');
  }

  const originalFilename = path.basename(new URL(imageUrl).pathname) || 'source';
  const bytes = Buffer.from(await response.arrayBuffer());
  const filePath = await writeTempFile({
    dataDir,
    contentType,
    originalFilename,
    bytes,
  });

  return {
    type: 'upload',
    filePath,
    contentType,
    originalFilename,
  };
}

export async function cleanupSourceFile(filePath) {
  if (!filePath) {
    return;
  }

  await fs.rm(filePath, { force: true });
}

export default {
  readMultipartGenerationRequest,
  downloadRemoteSourceFile,
  cleanupSourceFile,
};
