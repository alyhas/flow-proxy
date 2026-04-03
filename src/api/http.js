import fs from 'node:fs/promises';
import path from 'node:path';

export function createHttpError(statusCode, message, extra = {}) {
  const error = new Error(message);
  error.statusCode = statusCode;
  Object.assign(error, extra);
  return error;
}

export async function readJsonBody(req) {
  let body = '';

  for await (const chunk of req) {
    body += chunk;
  }

  if (!body) {
    return {};
  }

  try {
    return JSON.parse(body);
  } catch {
    throw createHttpError(400, 'Invalid JSON body');
  }
}

export function sendJson(res, statusCode, payload, options = {}) {
  const { headOnly = false } = options;
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
  });
  res.end(headOnly ? undefined : body);
}

export function sendText(res, statusCode, text, contentType = 'text/plain; charset=utf-8', options = {}) {
  const { headOnly = false } = options;
  res.writeHead(statusCode, {
    'content-type': contentType,
    'content-length': Buffer.byteLength(text),
  });
  res.end(headOnly ? undefined : text);
}

function guessContentType(filePath) {
  switch (path.extname(filePath).toLowerCase()) {
    case '.json':
      return 'application/json; charset=utf-8';
    case '.log':
    case '.txt':
      return 'text/plain; charset=utf-8';
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.png':
      return 'image/png';
    case '.webp':
      return 'image/webp';
    case '.mp4':
      return 'video/mp4';
    default:
      return 'application/octet-stream';
  }
}

export async function sendFile(res, filePath, options = {}) {
  const { headOnly = false } = options;
  const stats = await fs.stat(filePath);
  res.writeHead(200, {
    'content-type': guessContentType(filePath),
    'content-length': stats.size,
  });

  if (headOnly) {
    res.end();
    return;
  }

  const content = await fs.readFile(filePath);
  res.end(content);
}

export function matchRoute(pathname, pattern) {
  const pathnameParts = pathname.split('/').filter(Boolean);
  const patternParts = pattern.split('/').filter(Boolean);

  if (pathnameParts.length !== patternParts.length) {
    return null;
  }

  const params = {};

  for (let index = 0; index < patternParts.length; index += 1) {
    const patternPart = patternParts[index];
    const pathnamePart = pathnameParts[index];

    if (patternPart.startsWith(':')) {
      params[patternPart.slice(1)] = decodeURIComponent(pathnamePart);
      continue;
    }

    if (patternPart !== pathnamePart) {
      return null;
    }
  }

  return params;
}
