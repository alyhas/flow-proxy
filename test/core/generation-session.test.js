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

test('selectMode rejects when video mode readiness is not confirmed', async () => {
  const { GrokGenerationSession } = await loadGenerationSessionModule();

  const session = new GrokGenerationSession({
    accountAlias: 'demo',
    cacheDir: 'D:/tmp/cache',
    downloadDir: 'D:/tmp/downloads',
    jobId: 'api_test_video_mode_not_ready',
    logger: {
      logFile: 'D:/tmp/log.txt',
    },
  });

  session._findClickableByExactLabel = async () => ({
    async evaluate() {
      return true;
    },
  });
  session._isControlSelected = async () => true;
  session._waitForVideoModeReady = async () => false;

  await assert.rejects(
    () => session.selectMode('video'),
    /Video mode did not become ready/,
  );
});

test('selectMode prefers the query-bar video control over page-wide matches', async () => {
  const { GrokGenerationSession } = await loadGenerationSessionModule();

  const calls = [];
  const outsideButton = {
    async isVisible() {
      return true;
    },
    async innerText() {
      return 'Video';
    },
    async click() {
      calls.push('outside');
    },
  };
  const queryBarButton = {
    async isVisible() {
      return true;
    },
    async innerText() {
      return 'Video';
    },
    async click() {
      calls.push('queryBar');
    },
  };
  const queryBar = {
    async $$(selector) {
      assert.match(selector, /button/);
      return [queryBarButton];
    },
  };

  const session = new GrokGenerationSession({
    accountAlias: 'demo',
    cacheDir: 'D:/tmp/cache',
    downloadDir: 'D:/tmp/downloads',
    jobId: 'api_test_video_mode_query_bar',
    logger: {
      logFile: 'D:/tmp/log.txt',
    },
  });

  session.page = {
    async $(selector) {
      if (selector === '.query-bar') {
        return queryBar;
      }
      return null;
    },
    async $$(selector) {
      assert.match(selector, /button/);
      return [outsideButton, queryBarButton];
    },
  };
  session._isControlSelected = async () => false;
  session._waitForVideoModeReady = async () => true;

  await session.selectMode('video');

  assert.deepEqual(calls, ['queryBar']);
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

test('generateVideo does not block on a pre-submit upload heuristic', async () => {
  const { GrokGenerationSession } = await loadGenerationSessionModule();

  const calls = [];
  const session = new GrokGenerationSession({
    accountAlias: 'demo',
    cacheDir: 'D:/tmp/cache',
    downloadDir: 'D:/tmp/downloads',
    jobId: 'api_test_video_revalidate_upload',
    logger: {
      logFile: 'D:/tmp/log.txt',
    },
  });

  session.sourceImagePath = 'D:/tmp/source.png';
  session.ensureSourceImageReady = async () => {
    calls.push(['ensureSourceImageReady']);
  };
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

  const result = await session.generateVideo('simple red apple', {
    promptAlreadySet: true,
  });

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
  const promptInput = { ready: true };
  session.page = {
    async $() {
      return null;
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
  session._waitForVisiblePromptInput = async () => {
    waitCalls += 1;
    return waitCalls === 1 ? null : promptInput;
  };

  await assert.doesNotReject(() => session._waitForReadyUI());
  assert.equal(waitCalls, 2);
  assert.equal(hideCalls, 1);
});

test('_focusPrompt prefers the query-bar prompt over a global input', async () => {
  const { GrokGenerationSession } = await loadGenerationSessionModule();

  const searchPrompt = {
    async evaluate() {
      return false;
    },
  };

  const queryBarPrompt = {
    async evaluate() {
      return true;
    },
  };

  const session = new GrokGenerationSession({
    accountAlias: 'demo',
    cacheDir: 'D:/tmp/cache',
    downloadDir: 'D:/tmp/downloads',
    jobId: 'api_test_focus_prompt_query_bar',
    logger: {
      logFile: 'D:/tmp/log.txt',
      debug() {},
      warn() {},
    },
  });

  session.page = {
    async $(selector) {
      if (selector === '.query-bar') {
        return {
          async $$(innerSelector) {
            if (innerSelector === '[contenteditable="true"].tiptap, [contenteditable="true"].ProseMirror, textarea[placeholder*="prompt"], input[placeholder*="prompt"], [contenteditable="true"], textarea, input[type="text"]') {
              return [queryBarPrompt];
            }
            return [];
          },
        };
      }

      if (selector === '[contenteditable="true"].tiptap, [contenteditable="true"].ProseMirror, textarea[placeholder*="prompt"], input[placeholder*="prompt"], [contenteditable="true"], textarea, input[type="text"]') {
        return searchPrompt;
      }

      return null;
    },
    async waitForFunction() {
      return true;
    },
  };

  session._isPromptFocused = async (promptInput) => promptInput === queryBarPrompt;

  const focused = await session._focusPrompt();
  assert.equal(focused, queryBarPrompt);
});

test('uploadSourceImage waits for the selected upload input to retain the file', async () => {
  const { GrokGenerationSession } = await loadGenerationSessionModule();

  const calls = [];
  const uploadInput = {
    async setInputFiles(filePath) {
      calls.push(['setInputFiles', filePath]);
    },
  };

  const session = new GrokGenerationSession({
    accountAlias: 'demo',
    cacheDir: 'D:/tmp/cache',
    downloadDir: 'D:/tmp/downloads',
    jobId: 'api_test_upload_wait',
    logger: {
      logFile: 'D:/tmp/log.txt',
    },
  });

  session.page = {
    async $(selector) {
      if (selector === 'input[type="file"][accept*="image"]') {
        return uploadInput;
      }
      return null;
    },
    async waitForFunction(callback, arg, options) {
      calls.push(['waitForFunction', arg, options]);
      return callback;
    },
  };

  await session.uploadSourceImage('D:/tmp/source.png');

  assert.deepEqual(calls, [
    ['setInputFiles', 'D:/tmp/source.png'],
    ['waitForFunction', {
      input: uploadInput,
      uploadSelector: 'input[type="file"][accept*="image"]',
      removeSelector: 'button[aria-label="Remove image"], button[title="Remove image"]',
    }, {
      timeout: 5000,
    }],
  ]);
});

test('_waitForUploadReady passes a structured arg object and the short timeout to Playwright', async () => {
  const { GrokGenerationSession } = await loadGenerationSessionModule();

  const uploadInput = { name: 'uploadInput' };
  const session = new GrokGenerationSession({
    accountAlias: 'demo',
    cacheDir: 'D:/tmp/cache',
    downloadDir: 'D:/tmp/downloads',
    jobId: 'api_test_upload_wait_signature',
    logger: {
      logFile: 'D:/tmp/log.txt',
    },
  });

  let receivedArg = null;
  let receivedOptions = null;
  session.page = {
    async waitForFunction(callback, arg, options) {
      receivedArg = arg;
      receivedOptions = options;
      return callback;
    },
  };

  await session._waitForUploadReady(uploadInput);

  assert.deepEqual(receivedArg, {
    input: uploadInput,
    uploadSelector: 'input[type="file"][accept*="image"]',
    removeSelector: 'button[aria-label="Remove image"], button[title="Remove image"]',
  });
  assert.deepEqual(receivedOptions, {
    timeout: 5000,
  });
});

test('_hasUploadSelection recognizes an attached image via the remove button even when the file input is empty', async () => {
  const { GrokGenerationSession } = await loadGenerationSessionModule();

  const session = new GrokGenerationSession({
    accountAlias: 'demo',
    cacheDir: 'D:/tmp/cache',
    downloadDir: 'D:/tmp/downloads',
    jobId: 'api_test_upload_selection_remove_button',
    logger: {
      logFile: 'D:/tmp/log.txt',
    },
  });

  session.page = {
    async evaluate(callback, selectorsArg) {
      const originalDocument = globalThis.document;
      globalThis.document = {
        querySelectorAll(selector) {
          if (selector === selectorsArg.uploadSelector) {
            return [{
              isConnected: true,
              files: { length: 0 },
            }];
          }
          if (selector === selectorsArg.removeSelector) {
            return [{ isConnected: true }];
          }
          return [];
        },
        querySelector() {
          return null;
        },
      };

      try {
        return callback(selectorsArg);
      } finally {
        globalThis.document = originalDocument;
      }
    },
  };

  const result = await session._hasUploadSelection();
  assert.equal(result, true);
});

test('uploadSourceImage can use the upload button without focusing the prompt first', async () => {
  const { GrokGenerationSession } = await loadGenerationSessionModule();

  const calls = [];
  const uploadInput = {
    async setInputFiles(filePath) {
      calls.push(['setInputFiles', filePath]);
    },
    async evaluate() {
      return {
        connected: true,
        disabled: false,
      };
    },
  };
  const uploadButton = {
    async click() {
      calls.push(['uploadButtonClick']);
    },
  };

  let inputQueryCount = 0;
  const session = new GrokGenerationSession({
    accountAlias: 'demo',
    cacheDir: 'D:/tmp/cache',
    downloadDir: 'D:/tmp/downloads',
    jobId: 'api_test_upload_without_prompt_focus',
    logger: {
      logFile: 'D:/tmp/log.txt',
    },
  });

  session._focusPrompt = async () => {
    throw new Error('Prompt focus should not be required for upload');
  };
  session._waitForUploadReady = async (handle) => {
    calls.push(['waitForUploadReady', handle === uploadInput]);
    return true;
  };
  session.page = {
    async $$(selector) {
      if (selector === 'input[type="file"][accept*="image"]') {
        inputQueryCount += 1;
        return inputQueryCount === 1 ? [] : [uploadInput];
      }
      return [];
    },
    async $(selector) {
      if (selector === 'button[aria-label="Upload"], button[title="Upload"]') {
        return uploadButton;
      }
      return null;
    },
    async waitForSelector(selector) {
      calls.push(['waitForSelector', selector]);
      return uploadInput;
    },
  };

  await session.uploadSourceImage('D:/tmp/source.png');

  assert.deepEqual(calls, [
    ['uploadButtonClick'],
    ['waitForSelector', 'input[type="file"][accept*="image"]'],
    ['setInputFiles', 'D:/tmp/source.png'],
    ['waitForUploadReady', true],
  ]);
});

test('uploadSourceImage retries with a refreshed upload input after the first handle fails', async () => {
  const { GrokGenerationSession } = await loadGenerationSessionModule();

  const calls = [];
  const staleInput = {
    async setInputFiles() {
      calls.push(['setInputFiles', 'stale']);
      throw new Error('Execution context was destroyed');
    },
    async evaluate() {
      return {
        connected: true,
        disabled: false,
      };
    },
  };
  const freshInput = {
    async setInputFiles(filePath) {
      calls.push(['setInputFiles', 'fresh', filePath]);
    },
    async evaluate() {
      return {
        connected: true,
        disabled: false,
      };
    },
  };

  let inputQueryCount = 0;
  const session = new GrokGenerationSession({
    accountAlias: 'demo',
    cacheDir: 'D:/tmp/cache',
    downloadDir: 'D:/tmp/downloads',
    jobId: 'api_test_upload_retry_fresh_input',
    logger: {
      logFile: 'D:/tmp/log.txt',
    },
  });

  session._waitForUploadReady = async (handle) => {
    calls.push(['waitForUploadReady', handle === freshInput ? 'fresh' : 'stale']);
    return true;
  };
  session.page = {
    async $$(selector) {
      assert.equal(selector, 'input[type="file"][accept*="image"]');
      inputQueryCount += 1;
      return inputQueryCount === 1 ? [staleInput] : [staleInput, freshInput];
    },
    async $(selector) {
      if (selector === 'button[aria-label="Upload"], button[title="Upload"]') {
        return null;
      }
      return null;
    },
  };

  await session.uploadSourceImage('D:/tmp/source.png');

  assert.deepEqual(calls, [
    ['setInputFiles', 'stale'],
    ['setInputFiles', 'fresh', 'D:/tmp/source.png'],
    ['waitForUploadReady', 'fresh'],
  ]);
});

test('ensureSourceImageReady re-uploads the remembered file when the current selection is gone', async () => {
  const { GrokGenerationSession } = await loadGenerationSessionModule();

  const calls = [];
  let selectionChecks = 0;
  const session = new GrokGenerationSession({
    accountAlias: 'demo',
    cacheDir: 'D:/tmp/cache',
    downloadDir: 'D:/tmp/downloads',
    jobId: 'api_test_upload_reassert',
    logger: {
      logFile: 'D:/tmp/log.txt',
    },
  });

  session.sourceImagePath = 'D:/tmp/source.png';
  session._hasUploadSelection = async () => {
    selectionChecks += 1;
    return selectionChecks >= 3;
  };
  session.uploadSourceImage = async (filePath) => {
    calls.push(['uploadSourceImage', filePath]);
  };

  await session.ensureSourceImageReady();

  assert.deepEqual(calls, [
    ['uploadSourceImage', 'D:/tmp/source.png'],
    ['uploadSourceImage', 'D:/tmp/source.png'],
  ]);
});

test('_getBestUploadInput prefers the newest enabled upload input', async () => {
  const { GrokGenerationSession } = await loadGenerationSessionModule();

  const handles = [
    {
      name: 'stale',
      async evaluate() {
        return {
          connected: true,
          disabled: false,
        };
      },
    },
    {
      name: 'disabled',
      async evaluate() {
        return {
          connected: true,
          disabled: true,
        };
      },
    },
    {
      name: 'fresh',
      async evaluate() {
        return {
          connected: true,
          disabled: false,
        };
      },
    },
  ];

  const session = new GrokGenerationSession({
    accountAlias: 'demo',
    cacheDir: 'D:/tmp/cache',
    downloadDir: 'D:/tmp/downloads',
    jobId: 'api_test_best_upload_input',
    logger: {
      logFile: 'D:/tmp/log.txt',
    },
  });

  session.page = {
    async $$(selector) {
      assert.equal(selector, 'input[type="file"][accept*="image"]');
      return handles;
    },
  };

  const uploadInput = await session._getBestUploadInput();

  assert.equal(uploadInput, handles[2]);
});

test('ensureSourceImageReady fails when Grok still has no retained upload after re-upload attempts', async () => {
  const { GrokGenerationSession } = await loadGenerationSessionModule();

  const session = new GrokGenerationSession({
    accountAlias: 'demo',
    cacheDir: 'D:/tmp/cache',
    downloadDir: 'D:/tmp/downloads',
    jobId: 'api_test_upload_not_confirmed',
    logger: {
      logFile: 'D:/tmp/log.txt',
    },
  });

  let selectionChecks = 0;
  const uploadCalls = [];
  session.sourceImagePath = 'D:/tmp/source.png';
  session._hasUploadSelection = async () => {
    selectionChecks += 1;
    return false;
  };
  session.uploadSourceImage = async (filePath) => {
    uploadCalls.push(filePath);
  };

  await assert.rejects(
    () => session.ensureSourceImageReady(),
    /UPLOAD_NOT_CONFIRMED: Grok did not retain the source image before submit/,
  );

  assert.equal(selectionChecks, 3);
  assert.deepEqual(uploadCalls, [
    'D:/tmp/source.png',
    'D:/tmp/source.png',
  ]);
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
