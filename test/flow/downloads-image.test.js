import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

async function loadDownloadsImageModule() {
  try {
    return await import('../../src/flow/downloads-image.js');
  } catch (error) {
    if (error.code === 'ERR_MODULE_NOT_FOUND') {
      return {};
    }

    throw error;
  }
}

test('selectNewestImageFromDownloads returns the newest supported top-level image', async () => {
  const { selectNewestImageFromDownloads } = await loadDownloadsImageModule();

  assert.equal(typeof selectNewestImageFromDownloads, 'function');

  const downloadsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-downloads-'));

  try {
    const oldImage = path.join(downloadsDir, 'old-product.jpg');
    const newestImage = path.join(downloadsDir, 'new-product.png');
    const ignoredText = path.join(downloadsDir, 'notes.txt');
    const nestedDir = path.join(downloadsDir, 'nested');

    await fs.mkdir(nestedDir);
    await fs.writeFile(oldImage, 'old');
    await fs.writeFile(newestImage, 'new');
    await fs.writeFile(ignoredText, 'not an image');
    await fs.writeFile(path.join(nestedDir, 'nested.webp'), 'nested');

    await fs.utimes(oldImage, new Date('2026-01-01T00:00:00Z'), new Date('2026-01-01T00:00:00Z'));
    await fs.utimes(newestImage, new Date('2026-02-01T00:00:00Z'), new Date('2026-02-01T00:00:00Z'));

    const selected = await selectNewestImageFromDownloads(downloadsDir);

    assert.equal(selected, newestImage);
  } finally {
    await fs.rm(downloadsDir, { recursive: true, force: true });
  }
});

test('selectNewestImageFromDownloads rejects empty image directories with a useful error', async () => {
  const { selectNewestImageFromDownloads } = await loadDownloadsImageModule();

  assert.equal(typeof selectNewestImageFromDownloads, 'function');

  const downloadsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-empty-downloads-'));

  try {
    await fs.writeFile(path.join(downloadsDir, 'notes.txt'), 'not an image');

    await assert.rejects(
      () => selectNewestImageFromDownloads(downloadsDir),
      /No supported image files found/,
    );
  } finally {
    await fs.rm(downloadsDir, { recursive: true, force: true });
  }
});
