import fs from 'node:fs/promises';
import path from 'node:path';

export const SUPPORTED_DOWNLOAD_IMAGE_EXTENSIONS = new Set([
  '.jpg',
  '.jpeg',
  '.png',
  '.webp',
]);

export function isSupportedDownloadImage(filePath) {
  return SUPPORTED_DOWNLOAD_IMAGE_EXTENSIONS.has(path.extname(filePath).toLowerCase());
}

export async function listDownloadImages(downloadsDir, { fsImpl = fs } = {}) {
  let entries;
  try {
    entries = await fsImpl.readdir(downloadsDir, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') {
      throw new Error(`Downloads directory not found: ${downloadsDir}`);
    }
    throw error;
  }

  const images = [];
  for (const entry of entries) {
    if (!entry.isFile()) {
      continue;
    }

    const filePath = path.join(downloadsDir, entry.name);
    if (!isSupportedDownloadImage(filePath)) {
      continue;
    }

    const stat = await fsImpl.stat(filePath);
    images.push({
      filePath,
      name: entry.name,
      mtimeMs: stat.mtimeMs,
      size: stat.size,
    });
  }

  return images.sort((a, b) => {
    if (b.mtimeMs !== a.mtimeMs) {
      return b.mtimeMs - a.mtimeMs;
    }
    return a.name.localeCompare(b.name);
  });
}

export async function selectNewestImageFromDownloads(downloadsDir, options = {}) {
  const images = await listDownloadImages(downloadsDir, options);
  if (images.length === 0) {
    throw new Error(
      `No supported image files found in ${downloadsDir}. Supported extensions: ${[
        ...SUPPORTED_DOWNLOAD_IMAGE_EXTENSIONS,
      ].join(', ')}`,
    );
  }

  return images[0].filePath;
}
