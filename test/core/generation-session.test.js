import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

async function loadGenerationSessionModule() {
  try {
    return await import('../../src/core/generation-session.js');
  } catch (error) {
    if (error.code === 'ERR_MODULE_NOT_FOUND') {
      return {};
    }

    throw error;
  }
}

test('generateImage uses the prompt submit path instead of the video generator button', async () => {
  const { GrokGenerationSession } = await loadGenerationSessionModule();

  assert.equal(typeof GrokGenerationSession, 'function', 'GrokGenerationSession should be exported');

  const calls = [];
  const session = new GrokGenerationSession({
    accountAlias: 'demo',
    cacheDir: 'D:/tmp/cache',
    downloadDir: 'D:/tmp/downloads',
    jobId: 'api_test_image',
    logger: {
      logFile: 'D:/tmp/log.txt',
    },
  });

  session.generator = {
    async _enterPrompt(prompt, index) {
      calls.push(['enterPrompt', prompt, index]);
    },
    async _clickGenerationButton(index) {
      calls.push(['videoButton', index]);
    },
  };
  session._clickPromptSubmitButton = async () => {
    calls.push(['submitImage']);
  };
  session._waitForImageCompletion = async () => ({
    tagName: 'CANVAS',
    src: '',
    handle: {
      async screenshot() {},
    },
  });
  session._downloadImageResult = async () => 'D:/tmp/downloads/result.png';

  const result = await session.generateImage('simple red apple');

  assert.deepEqual(calls, [
    ['enterPrompt', 'simple red apple', 0],
    ['submitImage'],
  ]);
  assert.deepEqual(result, {
    downloadDir: 'D:/tmp/downloads',
    files: ['D:/tmp/downloads/result.png'],
  });
});

test('_waitForImageCompletion recognizes finished results on /imagine when the submitted prompt is visible', async () => {
  const { GrokGenerationSession } = await loadGenerationSessionModule();

  const session = new GrokGenerationSession({
    accountAlias: 'demo',
    cacheDir: 'D:/tmp/cache',
    downloadDir: 'D:/tmp/downloads',
    jobId: 'api_test_wait',
    logger: {
      logFile: 'D:/tmp/log.txt',
    },
  });

  session.page = {
    url() {
      return 'https://grok.com/imagine';
    },
  };
  session.generator = {
    async _detectProgressPercentage() {
      return { detected: false, percentage: 0 };
    },
    async _detectRateLimit() {
      return { detected: false };
    },
    async _detectContentModeration() {
      return { detected: false };
    },
    async _detectNetworkError() {
      return { detected: false };
    },
    async _detectGenerationError() {
      return { detected: false };
    },
  };
  session._findLargestVisibleImage = async () => ({
    tagName: 'IMG',
    src: 'https://example.com/generated.png',
    handle: {},
    area: 640000,
  });
  session._hasVisiblePromptResult = async (prompt) => prompt === 'simple red apple';

  const image = await session._waitForImageCompletion('simple red apple');

  assert.equal(image.src, 'https://example.com/generated.png');
});

test('_downloadImageResult writes data URL images to disk', async () => {
  const { GrokGenerationSession } = await loadGenerationSessionModule();

  const downloadDir = await fs.mkdtemp(path.join(os.tmpdir(), 'grok-image-download-'));

  try {
    const session = new GrokGenerationSession({
      accountAlias: 'demo',
      cacheDir: 'D:/tmp/cache',
      downloadDir,
      jobId: 'api_test_data_url',
      logger: {
        logFile: 'D:/tmp/log.txt',
      },
    });

    const dataUrl = 'data:image/png;base64,' + Buffer.from('png-bytes').toString('base64');
    const filePath = await session._downloadImageResult({
      tagName: 'IMG',
      src: dataUrl,
      handle: {
        async screenshot() {},
      },
    });

    assert.equal(path.dirname(filePath), downloadDir);
    assert.deepEqual(await fs.readFile(filePath), Buffer.from('png-bytes'));
  } finally {
    await fs.rm(downloadDir, { recursive: true, force: true });
  }
});

test('buildAccountProfileDir resolves the saved Chrome profile path', async () => {
  const { buildAccountProfileDir } = await loadGenerationSessionModule();

  assert.equal(typeof buildAccountProfileDir, 'function');
  const profileDir = buildAccountProfileDir('local-smoke');
  assert.match(profileDir, /local-smoke-chrome$/);
});

test('generateVideo remembers the visible source before starting the download step', async () => {
  const { GrokGenerationSession } = await loadGenerationSessionModule();

  const calls = [];
  const session = new GrokGenerationSession({
    accountAlias: 'demo',
    cacheDir: 'D:/tmp/cache',
    downloadDir: 'D:/tmp/downloads',
    jobId: 'api_test_video_remember_source',
    logger: {
      logFile: 'D:/tmp/log.txt',
    },
  });

  session.generator = {
    async generate() {
      calls.push(['generate']);
      return { success: true };
    },
  };
  session.postProcessor = {
    async captureVisibleVideoSource() {
      calls.push(['captureVisibleVideoSource']);
    },
    async process() {
      calls.push(['process']);
      return {
        downloaded: true,
        downloadPath: 'D:/tmp/downloads/result.mp4',
      };
    },
  };
  session.recordTiming = async (name) => {
    calls.push(['recordTiming', name]);
  };

  const result = await session.generateVideo('slow cinematic push');

  assert.deepEqual(calls, [
    ['generate'],
    ['captureVisibleVideoSource'],
    ['recordTiming', 'downloadStartedAt'],
    ['process'],
  ]);
  assert.deepEqual(result, {
    downloadDir: 'D:/tmp/downloads',
    files: ['D:/tmp/downloads/result.mp4'],
  });
});

test('configureJob reconfigures the post processor for a reused warm session job', async () => {
  const { GrokGenerationSession } = await loadGenerationSessionModule();

  const session = new GrokGenerationSession({
    accountAlias: 'demo',
    cacheDir: 'D:/tmp/cache',
    downloadDir: 'D:/tmp/downloads/job-one',
    jobId: 'api_test_job_one',
    logger: {
      logFile: 'D:/tmp/log.txt',
    },
  });

  const calls = [];
  session.postProcessor = {
    configureRun(options) {
      calls.push(options);
    },
  };

  await session.configureJob({
    jobId: 'api_test_job_two',
    downloadDir: 'D:/tmp/downloads/job-two',
    logger: { logFile: 'D:/tmp/log-two.txt' },
  });

  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], {
    logger: session.logger,
    downloadDir: 'D:/tmp/downloads/job-two',
    jobName: 'api_test_job_two',
  });
});

test('_waitForReadyUI retries after a blocked prompt wait', async () => {
  const { GrokGenerationSession } = await loadGenerationSessionModule();

  const session = new GrokGenerationSession({
    accountAlias: 'demo',
    cacheDir: 'D:/tmp/cache',
    downloadDir: 'D:/tmp/downloads',
    jobId: 'api_test_ready_ui_retry',
    logger: {
      logFile: 'D:/tmp/log.txt',
      debug() {},
      warn() {},
    },
  });

  let waitCalls = 0;
  let hideCalls = 0;
  session.page = {
    async waitForSelector() {
      waitCalls += 1;
      if (waitCalls === 1) {
        throw new Error('Prompt blocked');
      }
      return true;
    },
    keyboard: {
      async press() {},
    },
    async evaluate(callback, selectors) {
      hideCalls += 1;
      const originalDocument = globalThis.document;
      const originalHTMLElement = globalThis.HTMLElement;
      globalThis.HTMLElement = class HTMLElement {};
      const overlay = new globalThis.HTMLElement();
      overlay.style = { setProperty() {} };
      overlay.parentElement = null;
      globalThis.document = {
        querySelectorAll(selector) {
          if (selector === '#turnstile-widget') {
            return [overlay];
          }
          return [];
        },
      };
      try {
        return callback(selectors);
      } finally {
        globalThis.document = originalDocument;
        globalThis.HTMLElement = originalHTMLElement;
      }
    },
  };

  await assert.doesNotReject(() => session._waitForReadyUI());
  assert.equal(waitCalls, 2);
  assert.equal(hideCalls, 1);
});

test('initialize falls back to an isolated worker profile when the shared Chrome profile is locked', async () => {
  const { GrokGenerationSession } = await loadGenerationSessionModule();

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'grok-session-fallback-'));
  const cacheDir = path.join(tmpDir, 'cache');
  const sharedProfileDir = path.join(tmpDir, 'profiles', 'local-smoke-chrome');
  const launchDirs = [];
  const copiedProfiles = [];

  try {
    const page = {
      setDefaultTimeout() {},
      setDefaultNavigationTimeout() {},
      async goto() {},
      async waitForSelector() {},
      async $() {
        return null;
      },
    };

    const session = new GrokGenerationSession({
      accountAlias: 'local-smoke',
      cacheDir,
      downloadDir: path.join(tmpDir, 'downloads'),
      jobId: 'api_test_profile_fallback',
      profileDir: sharedProfileDir,
      ownsProfileDir: false,
      logger: {
        logFile: path.join(tmpDir, 'log.txt'),
        debug() {},
      },
      launchPersistentContext: async (profileDir) => {
        launchDirs.push(profileDir);
        if (launchDirs.length === 1) {
          throw new Error('browserType.launchPersistentContext: Target page, context or browser has been closed');
        }

        return {
          pages() {
            return [page];
          },
          async newPage() {
            return page;
          },
        };
      },
      copyProfile: async (accountAlias, workerProfileDir) => {
        copiedProfiles.push([accountAlias, workerProfileDir]);
      },
    });

    await session.initialize();

    assert.equal(launchDirs.length, 2);
    assert.equal(launchDirs[0], sharedProfileDir);
    assert.notEqual(launchDirs[1], sharedProfileDir);
    assert.equal(copiedProfiles.length, 1);
    assert.equal(copiedProfiles[0][0], 'local-smoke');
    assert.equal(copiedProfiles[0][1], launchDirs[1]);
    assert.equal(session.ownsProfileDir, true);
    assert.equal(session.profileDir, launchDirs[1]);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('initialize uses bootstrap storage state instead of copying a locked profile when it is available', async () => {
  const { GrokGenerationSession } = await loadGenerationSessionModule();

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'grok-session-bootstrap-'));
  const cacheDir = path.join(tmpDir, 'cache');
  const sharedProfileDir = path.join(tmpDir, 'profiles', 'local-smoke-chrome');
  const bootstrapState = {
    cookies: [
      {
        name: 'session',
        value: 'abc123',
        domain: '.grok.com',
        path: '/',
        expires: -1,
        httpOnly: true,
        secure: true,
        sameSite: 'Lax',
      },
    ],
    origins: [],
  };
  let copiedProfile = false;
  let receivedStorageState = null;
  let browserClosed = false;

  try {
    const page = {
      setDefaultTimeout() {},
      setDefaultNavigationTimeout() {},
      async goto() {},
      async waitForSelector() {},
      async $() {
        return null;
      },
    };

    const session = new GrokGenerationSession({
      accountAlias: 'local-smoke',
      cacheDir,
      downloadDir: path.join(tmpDir, 'downloads'),
      jobId: 'api_test_bootstrap_state',
      profileDir: sharedProfileDir,
      ownsProfileDir: false,
      bootstrapState,
      logger: {
        logFile: path.join(tmpDir, 'log.txt'),
        debug() {},
      },
      launchPersistentContext: async () => {
        throw new Error('browserType.launchPersistentContext: Target page, context or browser has been closed');
      },
      launchBrowser: async () => ({
        async newContext(options) {
          receivedStorageState = options.storageState;
          return {
            pages() {
              return [];
            },
            async newPage() {
              return page;
            },
            async close() {},
          };
        },
        async close() {
          browserClosed = true;
        },
      }),
      copyProfile: async () => {
        copiedProfile = true;
      },
    });

    await session.initialize();

    assert.equal(copiedProfile, false);
    assert.deepEqual(receivedStorageState, bootstrapState);

    await session.close();
    assert.equal(browserClosed, true);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('close preserves a shared saved profile directory', async () => {
  const { GrokGenerationSession } = await loadGenerationSessionModule();

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'grok-shared-profile-'));
  const sharedProfileDir = path.join(tmpDir, 'local-smoke-chrome');
  await fs.mkdir(sharedProfileDir, { recursive: true });
  await fs.writeFile(path.join(sharedProfileDir, 'sentinel.txt'), 'keep-me');

  try {
    const session = new GrokGenerationSession({
      accountAlias: 'local-smoke',
      cacheDir: path.join(tmpDir, 'cache'),
      downloadDir: path.join(tmpDir, 'downloads'),
      jobId: 'api_test_shared_profile',
      profileDir: sharedProfileDir,
      ownsProfileDir: false,
      logger: {
        logFile: path.join(tmpDir, 'log.txt'),
        debug() {},
      },
    });

    session.context = {
      async close() {},
    };

    await session.close();

    await fs.access(path.join(sharedProfileDir, 'sentinel.txt'));
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('close removes an isolated worker profile directory', async () => {
  const { GrokGenerationSession } = await loadGenerationSessionModule();

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'grok-worker-profile-'));
  const cacheDir = path.join(tmpDir, 'cache');
  const workerProfileDir = path.join(cacheDir, 'worker-profile');
  await fs.mkdir(workerProfileDir, { recursive: true });
  await fs.writeFile(path.join(workerProfileDir, 'sentinel.txt'), 'remove-me');

  try {
    const session = new GrokGenerationSession({
      accountAlias: 'local-smoke',
      cacheDir,
      downloadDir: path.join(tmpDir, 'downloads'),
      jobId: 'api_test_worker_profile',
      logger: {
        logFile: path.join(tmpDir, 'log.txt'),
        debug() {},
      },
    });

    session.context = {
      async close() {},
    };

    await session.close();

    await assert.rejects(() => fs.access(workerProfileDir), /ENOENT/);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
