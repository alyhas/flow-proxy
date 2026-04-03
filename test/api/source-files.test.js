import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

async function loadSourceFilesModule() {
  try {
    return await import('../../src/api/source-files.js');
  } catch (error) {
    if (error.code === 'ERR_MODULE_NOT_FOUND') {
      return {};
    }

    throw error;
  }
}

test('downloadRemoteSourceFile rejects unsupported remote content types', async () => {
  const { downloadRemoteSourceFile } = await loadSourceFilesModule();

  assert.equal(typeof downloadRemoteSourceFile, 'function', 'downloadRemoteSourceFile should be exported');

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'grok-source-files-'));

  try {
    await assert.rejects(
      () => downloadRemoteSourceFile('https://example.com/source.gif', {
        dataDir: tmpDir,
        fetchImpl: async () => new Response(Buffer.from('gif-bytes'), {
          status: 200,
          headers: {
            'content-type': 'image/gif',
          },
        }),
      }),
      /content type/i,
    );
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
