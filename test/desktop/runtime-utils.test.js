import test from 'node:test';
import assert from 'node:assert/strict';

async function loadRuntimeUtilsModule() {
  try {
    return await import('../../frontend/desktop/runtime-utils.js');
  } catch (error) {
    if (error.code === 'ERR_MODULE_NOT_FOUND') {
      return {};
    }

    throw error;
  }
}

test('sanitizeSpawnEnv removes unsupported Windows env entries before child process launch', async () => {
  const { sanitizeSpawnEnv } = await loadRuntimeUtilsModule();

  assert.equal(typeof sanitizeSpawnEnv, 'function', 'sanitizeSpawnEnv should be exported');

  const sanitized = sanitizeSpawnEnv({
    Path: 'C:\\Windows\\System32',
    '=C:': 'C:\\Users\\r',
    EMPTY: '',
    NULLISH: null,
    PORT: 8787,
  });

  assert.deepEqual(sanitized, {
    Path: 'C:\\Windows\\System32',
    EMPTY: '',
    PORT: '8787',
  });
});
