import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { selectors } from '../../src/config.js';
import { PostProcessor } from '../../src/core/post-processor.js';

function createLogger() {
  return {
    debug() {},
    warn() {},
  };
}

function createVideoHandle(sourceUrl) {
  return {
    async evaluate(callback) {
      return callback({
        currentSrc: sourceUrl,
        src: sourceUrl,
        querySelector() {
          return null;
        },
      });
    },
  };
}

test('post processor saves the visible video source without clicking the download button', async () => {
  const downloadDir = await fs.mkdtemp(path.join(os.tmpdir(), 'grok-post-processor-'));
  const sourceBytes = Buffer.from('video-bytes');
  const sourceUrl = `data:video/mp4;base64,${sourceBytes.toString('base64')}`;

  const pp = new PostProcessor(
    {
      async $() {
        return null;
      },
      async evaluate(callback, arg) {
        if (arg === selectors.VIDEO_CONTAINER) {
          return 6;
        }

        return callback(arg);
      },
      url() {
        return 'https://grok.com/imagine/post/123e4567-e89b-12d3-a456-426614174000';
      },
      context() {
        return {
          request: {
            async get() {
              throw new Error('network request should not be used for data URLs');
            },
          },
        };
      },
    },
    createLogger(),
    {
      autoDownload: true,
      downloadDir,
      jobName: 'api_test_download_source',
    },
  );

  pp.page = {
    async $(selector) {
      if (selector === selectors.ANNOUNCEMENT_BANNER_DISMISS) {
        return null;
      }

      if (selector === selectors.VIDEO_CONTAINER) {
        return createVideoHandle(sourceUrl);
      }

      return null;
    },
    async evaluate(callback, arg) {
      if (arg === selectors.VIDEO_CONTAINER) {
        return 6;
      }

      return callback(arg);
    },
    url() {
      return 'https://grok.com/imagine/post/123e4567-e89b-12d3-a456-426614174000';
    },
  };

  const filePath = path.join(downloadDir, 'direct-source.mp4');
  const result = await pp._downloadFromVisibleSource(filePath, 0);

  assert.equal(result.success, true, JSON.stringify(result));
  assert.equal(result.downloadSource, 'data-url');
  assert.equal(result.filePath, filePath);
  assert.deepEqual(await fs.readFile(result.filePath), sourceBytes);

  await fs.rm(downloadDir, { recursive: true, force: true });
});

test('post processor recovers the visible source from another matching video element when the first one is empty', async () => {
  const downloadDir = await fs.mkdtemp(path.join(os.tmpdir(), 'grok-post-processor-'));
  const sourceBytes = Buffer.from('video-bytes-from-second-video');
  const sourceUrl = `data:video/mp4;base64,${sourceBytes.toString('base64')}`;

  const pp = new PostProcessor(
    {},
    createLogger(),
    {
      autoDownload: true,
      downloadDir,
      jobName: 'api_test_download_second_visible_source',
    },
  );

  pp.page = {
    async $(selector) {
      if (selector === selectors.ANNOUNCEMENT_BANNER_DISMISS) {
        return null;
      }

      if (selector === selectors.VIDEO_CONTAINER) {
        return createVideoHandle('');
      }

      return null;
    },
    async $$(selector) {
      if (selector === selectors.VIDEO_CONTAINER) {
        return [
          createVideoHandle(''),
          createVideoHandle(sourceUrl),
        ];
      }

      return [];
    },
    async evaluate(callback, arg) {
      if (arg === selectors.VIDEO_CONTAINER) {
        return 6;
      }

      return callback(arg);
    },
    url() {
      return 'https://grok.com/imagine/post/123e4567-e89b-12d3-a456-426614174000';
    },
    context() {
      return {
        request: {
          async get() {
            throw new Error('network request should not be used for data URLs');
          },
        },
      };
    },
  };

  const filePath = path.join(downloadDir, 'second-visible-source.mp4');
  const result = await pp._downloadFromVisibleSource(filePath, 0);

  assert.equal(result.success, true, JSON.stringify(result));
  assert.equal(result.downloadSource, 'data-url');
  assert.equal(result.filePath, filePath);
  assert.deepEqual(await fs.readFile(result.filePath), sourceBytes);

  await fs.rm(downloadDir, { recursive: true, force: true });
});

test('post processor uses a remembered source URL when the current DOM no longer exposes a video source', async () => {
  const downloadDir = await fs.mkdtemp(path.join(os.tmpdir(), 'grok-post-processor-'));
  const sourceBytes = Buffer.from('remembered-video-bytes');
  const sourceUrl = `data:video/mp4;base64,${sourceBytes.toString('base64')}`;

  const pp = new PostProcessor(
    {},
    createLogger(),
    {
      autoDownload: true,
      downloadDir,
      jobName: 'api_test_download_remembered_source',
    },
  );

  pp.page = {
    async $(selector) {
      if (selector === selectors.ANNOUNCEMENT_BANNER_DISMISS) {
        return null;
      }

      if (selector === selectors.VIDEO_CONTAINER) {
        return createVideoHandle('');
      }

      return null;
    },
    async $$(selector) {
      if (selector === selectors.VIDEO_CONTAINER) {
        return [createVideoHandle('')];
      }

      return [];
    },
    async evaluate(callback, arg) {
      if (arg === selectors.VIDEO_CONTAINER) {
        return 6;
      }

      return callback(arg);
    },
    url() {
      return 'https://grok.com/imagine/post/123e4567-e89b-12d3-a456-426614174000';
    },
    context() {
      return {
        request: {
          async get() {
            throw new Error('network request should not be used for data URLs');
          },
        },
      };
    },
  };

  pp.rememberVideoSource(sourceUrl);

  const filePath = path.join(downloadDir, 'remembered-source.mp4');
  const result = await pp._downloadFromVisibleSource(filePath, 0);

  assert.equal(result.success, true, JSON.stringify(result));
  assert.equal(result.downloadSource, 'remembered-source');
  assert.equal(result.filePath, filePath);
  assert.deepEqual(await fs.readFile(result.filePath), sourceBytes);

  await fs.rm(downloadDir, { recursive: true, force: true });
});

test('post processor reuses a captured media response URL and headers when the DOM no longer exposes a source', async (t) => {
  const downloadDir = await fs.mkdtemp(path.join(os.tmpdir(), 'grok-post-processor-'));
  const sourceBytes = Buffer.from('captured-media-response');
  const originalFetch = global.fetch;

  t.after(async () => {
    global.fetch = originalFetch;
    await fs.rm(downloadDir, { recursive: true, force: true });
  });

  global.fetch = async (url, options = {}) => {
    assert.equal(url, 'https://imagine-public.x.ai/generated/video.mp4');
    assert.match(options.headers.Cookie, /session=abc/);
    assert.equal(options.headers['user-agent'], 'CapturedAgent/1.0');
    assert.equal(options.headers.accept, 'video/mp4,*/*');

    return {
      ok: true,
      status: 200,
      async arrayBuffer() {
        return sourceBytes;
      },
    };
  };

  const pp = new PostProcessor(
    {
      async on() {},
    },
    createLogger(),
    {
      autoDownload: true,
      downloadDir,
      jobName: 'api_test_download_captured_response',
    },
  );

  pp.page = {
    async $(selector) {
      if (selector === selectors.ANNOUNCEMENT_BANNER_DISMISS) {
        return null;
      }

      if (selector === selectors.VIDEO_CONTAINER) {
        return createVideoHandle('');
      }

      return null;
    },
    async $$(selector) {
      if (selector === selectors.VIDEO_CONTAINER) {
        return [createVideoHandle('')];
      }

      return [];
    },
    async evaluate(callback, arg) {
      if (arg === selectors.VIDEO_CONTAINER) {
        return 6;
      }

      return callback(arg);
    },
    url() {
      return 'https://grok.com/imagine';
    },
    context() {
      return {
        request: {
          async get() {
            return {
              ok() {
                return false;
              },
              status() {
                return 403;
              },
            };
          },
        },
        async cookies() {
          return [{ name: 'session', value: 'abc' }];
        },
      };
    },
  };

  await pp._rememberMediaResponse({
    url() {
      return 'https://imagine-public.x.ai/generated/video.mp4';
    },
    ok() {
      return true;
    },
    status() {
      return 200;
    },
    request() {
      return {
        resourceType() {
          return 'media';
        },
        async allHeaders() {
          return {
            'user-agent': 'CapturedAgent/1.0',
            accept: 'video/mp4,*/*',
          };
        },
      };
    },
    async allHeaders() {
      return {
        'content-type': 'video/mp4',
      };
    },
  });

  const filePath = path.join(downloadDir, 'captured-response.mp4');
  const result = await pp._downloadFromVisibleSource(filePath, 0);

  assert.equal(result.success, true, JSON.stringify(result));
  assert.equal(result.downloadSource, 'remembered-source');
  assert.deepEqual(await fs.readFile(result.filePath), sourceBytes);
});

test('post processor saves a captured media response body directly before attempting any refetch', async (t) => {
  const downloadDir = await fs.mkdtemp(path.join(os.tmpdir(), 'grok-post-processor-'));
  const sourceBytes = Buffer.from('captured-media-body');
  const originalFetch = global.fetch;

  t.after(async () => {
    global.fetch = originalFetch;
    await fs.rm(downloadDir, { recursive: true, force: true });
  });

  global.fetch = async () => {
    throw new Error('refetch should not be used when captured body is available');
  };

  const pp = new PostProcessor(
    {
      async on() {},
    },
    createLogger(),
    {
      autoDownload: true,
      downloadDir,
      jobName: 'api_test_download_captured_body',
    },
  );

  pp.page = {
    async $(selector) {
      if (selector === selectors.ANNOUNCEMENT_BANNER_DISMISS) {
        return null;
      }

      if (selector === selectors.VIDEO_CONTAINER) {
        return createVideoHandle('');
      }

      return null;
    },
    async $$(selector) {
      if (selector === selectors.VIDEO_CONTAINER) {
        return [createVideoHandle('')];
      }

      return [];
    },
    async evaluate(callback, arg) {
      if (arg === selectors.VIDEO_CONTAINER) {
        return 6;
      }

      return callback(arg);
    },
    url() {
      return 'https://grok.com/imagine';
    },
    context() {
      return {
        request: {
          async get() {
            throw new Error('context request should not be used when captured body is available');
          },
        },
        async cookies() {
          return [{ name: 'session', value: 'abc' }];
        },
      };
    },
  };

  await pp._rememberMediaResponse({
    url() {
      return 'https://imagine-public.x.ai/generated/video.mp4';
    },
    ok() {
      return true;
    },
    status() {
      return 200;
    },
    request() {
      return {
        resourceType() {
          return 'media';
        },
        async allHeaders() {
          return {
            'user-agent': 'CapturedAgent/1.0',
            accept: 'video/mp4,*/*',
          };
        },
      };
    },
    async allHeaders() {
      return {
        'content-type': 'video/mp4',
      };
    },
    async body() {
      return sourceBytes;
    },
  });

  const filePath = path.join(downloadDir, 'captured-body.mp4');
  const result = await pp._downloadFromVisibleSource(filePath, 0);

  assert.equal(result.success, true, JSON.stringify(result));
  assert.equal(result.downloadSource, 'remembered-source');
  assert.deepEqual(await fs.readFile(result.filePath), sourceBytes);
});

test('post processor reuses a captured media body when only the source query string changes', async (t) => {
  const downloadDir = await fs.mkdtemp(path.join(os.tmpdir(), 'grok-post-processor-'));
  const sourceBytes = Buffer.from('captured-body-query-variant');
  const originalFetch = global.fetch;

  t.after(async () => {
    global.fetch = originalFetch;
    await fs.rm(downloadDir, { recursive: true, force: true });
  });

  global.fetch = async () => {
    throw new Error('network fetch should not be used when a captured body already exists');
  };

  const pp = new PostProcessor(
    {},
    createLogger(),
    {
      autoDownload: true,
      downloadDir,
      jobName: 'api_test_captured_body_query_variant',
    },
  );

  pp.page = {
    url() {
      return 'https://grok.com/imagine';
    },
    context() {
      return {
        request: {
          async get() {
            throw new Error('context request should not be used when a captured body already exists');
          },
        },
        async cookies() {
          return [];
        },
      };
    },
  };

  pp._capturedMediaSource = {
    url: 'https://imagine-public.x.ai/generated/video.mp4?signature=one',
    requestHeaders: {
      accept: 'video/mp4,*/*',
    },
    bodyBuffer: sourceBytes,
    capturedAt: Date.now(),
  };

  const filePath = path.join(downloadDir, 'captured-query-variant.mp4');
  const result = await pp._downloadFromSourceUrl(
    'https://imagine-public.x.ai/generated/video.mp4?signature=two',
    filePath,
    0,
  );

  assert.equal(result.success, true, JSON.stringify(result));
  assert.equal(result.downloadSource, 'captured-body');
  assert.deepEqual(await fs.readFile(result.filePath), sourceBytes);
});

test('post processor listens for media responses on the browser context when available', async () => {
  const sourceBytes = Buffer.from('captured-from-context');
  let responseHandler = null;

  const context = {
    on(event, handler) {
      if (event === 'response') {
        responseHandler = handler;
      }
    },
  };

  const pp = new PostProcessor(
    {
      context() {
        return context;
      },
    },
    createLogger(),
    {},
  );

  assert.equal(typeof responseHandler, 'function');

  responseHandler({
    url() {
      return 'https://imagine-public.x.ai/generated/video.mp4?token=context';
    },
    request() {
      return {
        resourceType() {
          return 'media';
        },
        async allHeaders() {
          return {
            accept: 'video/mp4,*/*',
          };
        },
      };
    },
    async allHeaders() {
      return {
        'content-type': 'video/mp4',
      };
    },
    async body() {
      return sourceBytes;
    },
  });
  await new Promise(resolve => setImmediate(resolve));

  assert.equal(pp._capturedMediaSource.url, 'https://imagine-public.x.ai/generated/video.mp4?token=context');
  assert.deepEqual(pp._capturedMediaSource.bodyBuffer, sourceBytes);
});

test('post processor resets per-job download state when configured for a new run', () => {
  const logger = createLogger();
  const pp = new PostProcessor({}, logger, {
    downloadDir: 'D:/tmp/downloads/job-one',
    jobName: 'job-one',
  });

  pp.downloadDirCreated = true;
  pp._knownUUIDs.add('abc12345');
  pp._existingDownloadsByUuid = new Map([['abc12345', 'old.mp4']]);
  pp._rememberedVideoSourceUrl = 'https://imagine-public.x.ai/generated/video.mp4?token=old';
  pp._lastResolvedVideoSourceWasRemembered = true;
  pp._capturedMediaSource = {
    url: 'https://imagine-public.x.ai/generated/video.mp4?token=old',
    requestHeaders: {},
    bodyBuffer: Buffer.from('old'),
    capturedAt: Date.now(),
  };

  const nextLogger = createLogger();
  pp.configureRun({
    downloadDir: 'D:/tmp/downloads/job-two',
    jobName: 'job-two',
    logger: nextLogger,
  });

  assert.equal(pp.downloadDir, 'D:/tmp/downloads/job-two');
  assert.equal(pp.jobName, 'job-two');
  assert.equal(pp.logger, nextLogger);
  assert.equal(pp.downloadDirCreated, false);
  assert.equal(pp._knownUUIDs.size, 0);
  assert.equal(pp._existingDownloadsByUuid, null);
  assert.equal(pp._rememberedVideoSourceUrl, null);
  assert.equal(pp._lastResolvedVideoSourceWasRemembered, false);
  assert.equal(pp._capturedMediaSource, null);
});

test('post processor falls back to the UI click path when the source cannot be resolved', async () => {
  const downloadDir = await fs.mkdtemp(path.join(os.tmpdir(), 'grok-post-processor-'));
  const downloadedBytes = Buffer.from('clicked-download');
  let clicked = false;

  const pp = new PostProcessor(
    {
      async $() {
        return null;
      },
      async evaluate(callback, arg) {
        if (arg === selectors.VIDEO_CONTAINER) {
          return 10;
        }

        return callback(arg);
      },
      url() {
        return 'https://grok.com/imagine/post/123e4567-e89b-12d3-a456-426614174000';
      },
      context() {
        return {
          request: {
            async get() {
              throw new Error('network request should not be used in this test');
            },
          },
        };
      },
    },
    createLogger(),
    {
      autoDownload: true,
      downloadDir,
      jobName: 'api_test_download_fallback',
    },
  );

  pp.page = {
    async $(selector) {
      if (selector === selectors.ANNOUNCEMENT_BANNER_DISMISS) {
        return null;
      }

      if (selector === selectors.VIDEO_CONTAINER) {
        return createVideoHandle('');
      }

      if (selector === selectors.DOWNLOAD_BUTTON) {
        return { isVisible: async () => true };
      }

      return null;
    },
    async $$() {
      return [];
    },
    async evaluate(callback, arg) {
      if (arg === selectors.VIDEO_CONTAINER) {
        return 10;
      }

      return callback(arg);
    },
    url() {
      return 'https://grok.com/imagine/post/123e4567-e89b-12d3-a456-426614174000';
    },
    context() {
      return {
        request: {
          async get() {
            throw new Error('network request should not be used in this test');
          },
        },
      };
    },
    keyboard: {
      async press() {},
    },
  };

  pp._downloadFromVisibleSource = async () => ({
    success: false,
    filePath: null,
    fileSize: null,
    error: 'Video source not available',
  });
  pp._findDownloadButton = async () => ({ isVisible: async () => true });
  pp._clickAndWaitForDownload = async () => ({
    async saveAs(filePath) {
      await fs.writeFile(filePath, downloadedBytes);
    },
  });

  const result = await pp._performDownload(0);

  assert.equal(result.success, true);
  assert.equal(result.downloadSource, undefined);
  assert.deepEqual(await fs.readFile(result.filePath), downloadedBytes);

  await fs.rm(downloadDir, { recursive: true, force: true });
});

test('post processor prefers a direct source download before trying to click the button', async () => {
  const downloadDir = await fs.mkdtemp(path.join(os.tmpdir(), 'grok-post-processor-'));
  const downloadedBytes = Buffer.from('source-first');

  const pp = new PostProcessor(
    {
      async $() {
        return null;
      },
      async evaluate(callback, arg) {
        if (arg === selectors.VIDEO_CONTAINER) {
          return 6;
        }

        return callback(arg);
      },
      url() {
        return 'https://grok.com/imagine/post/123e4567-e89b-12d3-a456-426614174000';
      },
    },
    createLogger(),
    {
      autoDownload: true,
      downloadDir,
      jobName: 'api_test_download_preference',
    },
  );

  pp.page = {
    async $(selector) {
      if (selector === selectors.ANNOUNCEMENT_BANNER_DISMISS) {
        return null;
      }

      if (selector === selectors.VIDEO_CONTAINER) {
        return createVideoHandle('data:video/mp4;base64,ZXhhbXBsZQ==');
      }

      return null;
    },
    async evaluate(callback, arg) {
      if (arg === selectors.VIDEO_CONTAINER) {
        return 6;
      }

      return callback(arg);
    },
    url() {
      return 'https://grok.com/imagine/post/123e4567-e89b-12d3-a456-426614174000';
    },
  };

  pp._downloadFromVisibleSource = async (filePath) => {
    await fs.writeFile(filePath, downloadedBytes);
    return {
      success: true,
      filePath,
      fileSize: `${downloadedBytes.length}B`,
      error: null,
      downloadSource: 'data-url',
    };
  };
  pp._findDownloadButton = async () => {
    throw new Error('UI click should not be used when direct source download succeeds');
  };

  const result = await pp._performDownload(0);

  assert.equal(result.success, true);
  assert.equal(result.downloadSource, 'data-url');
  assert.deepEqual(await fs.readFile(result.filePath), downloadedBytes);

  await fs.rm(downloadDir, { recursive: true, force: true });
});

test('post processor waits briefly for a late direct source before falling back to the UI click path', async () => {
  const downloadDir = await fs.mkdtemp(path.join(os.tmpdir(), 'grok-post-processor-'));
  const downloadedBytes = Buffer.from('late-direct-source');
  let directAttempts = 0;

  const pp = new PostProcessor(
    {
      async $() {
        return null;
      },
      async evaluate(callback, arg) {
        if (arg === selectors.VIDEO_CONTAINER) {
          return 10;
        }

        return callback(arg);
      },
      url() {
        return 'https://grok.com/imagine/post/123e4567-e89b-12d3-a456-426614174000';
      },
    },
    createLogger(),
    {
      autoDownload: true,
      downloadDir,
      jobName: 'api_test_download_late_direct_source',
      directSourceSettleMs: 50,
      directSourcePollMs: 0,
    },
  );

  pp.page = {
    async $(selector) {
      if (selector === selectors.ANNOUNCEMENT_BANNER_DISMISS) {
        return null;
      }

      if (selector === selectors.VIDEO_CONTAINER) {
        return createVideoHandle('');
      }

      return null;
    },
    async evaluate(callback, arg) {
      if (arg === selectors.VIDEO_CONTAINER) {
        return 10;
      }

      return callback(arg);
    },
    url() {
      return 'https://grok.com/imagine/post/123e4567-e89b-12d3-a456-426614174000';
    },
  };

  pp._downloadFromVisibleSource = async (filePath) => {
    directAttempts += 1;
    if (directAttempts === 1) {
      return {
        success: false,
        filePath: null,
        fileSize: null,
        error: 'Video source not available',
      };
    }

    await fs.writeFile(filePath, downloadedBytes);
    return {
      success: true,
      filePath,
      fileSize: `${downloadedBytes.length}B`,
      error: null,
      downloadSource: 'late-source',
    };
  };
  pp._findDownloadButton = async () => {
    throw new Error('UI click should not be used when a direct source appears during settle');
  };

  const result = await pp._performDownload(0);

  assert.equal(result.success, true, JSON.stringify(result));
  assert.equal(result.downloadSource, 'late-source');
  assert.equal(directAttempts, 2);
  assert.deepEqual(await fs.readFile(result.filePath), downloadedBytes);

  await fs.rm(downloadDir, { recursive: true, force: true });
});

test('post processor skips banner dismissal when direct source download succeeds', async () => {
  const downloadDir = await fs.mkdtemp(path.join(os.tmpdir(), 'grok-post-processor-'));
  const downloadedBytes = Buffer.from('source-first-no-banner');
  let dismissCalls = 0;

  const pp = new PostProcessor(
    {},
    createLogger(),
    {
      autoDownload: true,
      downloadDir,
      jobName: 'api_test_download_no_banner_needed',
    },
  );

  pp._dismissBanners = async () => {
    dismissCalls += 1;
  };
  pp._downloadFromVisibleSource = async (filePath) => {
    await fs.writeFile(filePath, downloadedBytes);
    return {
      success: true,
      filePath,
      fileSize: `${downloadedBytes.length}B`,
      error: null,
      downloadSource: 'data-url',
    };
  };
  pp._findDownloadButton = async () => {
    throw new Error('UI click should not run');
  };

  const result = await pp._performDownload(0);

  assert.equal(result.success, true);
  assert.equal(dismissCalls, 0);

  await fs.rm(downloadDir, { recursive: true, force: true });
});

test('post processor bypasses overlay interception on the download click fallback', async () => {
  const clickCalls = [];
  let hiddenOverlayCount = 0;
  let escapePresses = 0;

  const button = {
    async click(options = {}) {
      clickCalls.push(options);
      if (clickCalls.length === 1) {
        throw new Error('elementHandle.click: Timeout 30000ms exceeded: <div class="group/current-files">…</div> subtree intercepts pointer events');
      }
    },
    async evaluate(callback) {
      return callback({
        click() {},
        scrollIntoView() {},
      });
    },
  };

  const pp = new PostProcessor({}, createLogger(), {
    autoDownload: true,
    downloadDir: os.tmpdir(),
    jobName: 'api_test_overlay_bypass',
  });

  pp.page = {
    async evaluate() {
      hiddenOverlayCount += 1;
      return 1;
    },
    keyboard: {
      async press(key) {
        assert.equal(key, 'Escape');
        escapePresses += 1;
      },
    },
  };

  const strategy = await pp._clickDownloadButton(button, 0);

  assert.equal(strategy, 'force');
  assert.equal(hiddenOverlayCount, 1);
  assert.equal(escapePresses, 1);
  assert.deepEqual(clickCalls, [
    { timeout: 5000 },
    { force: true, timeout: 3000 },
  ]);
});

test('post processor recovers when the click path never emits a download event', async () => {
  const downloadDir = await fs.mkdtemp(path.join(os.tmpdir(), 'grok-post-processor-'));
  const downloadedBytes = Buffer.from('recovered-download');
  const sourceUrl = `data:video/mp4;base64,${downloadedBytes.toString('base64')}`;

  const button = {
    async isVisible() {
      return true;
    },
    async evaluate(callback) {
      return callback({
        href: sourceUrl,
        getAttribute(name) {
          if (name === 'href') {
            return sourceUrl;
          }
          return '';
        },
        closest() {
          return {
            href: sourceUrl,
            getAttribute(name) {
              if (name === 'href') {
                return sourceUrl;
              }
              return '';
            },
          };
        },
        querySelector() {
          return null;
        },
        parentElement: null,
      });
    },
  };

  const pp = new PostProcessor(
    {},
    createLogger(),
    {
      autoDownload: true,
      downloadDir,
      jobName: 'api_test_download_event_recovery',
    },
  );

  pp.page = {
    async $(selector) {
      if (selector === selectors.ANNOUNCEMENT_BANNER_DISMISS) {
        return null;
      }

      if (selector === selectors.DOWNLOAD_BUTTON) {
        return button;
      }

      if (selector === selectors.VIDEO_CONTAINER) {
        return createVideoHandle('');
      }

      return null;
    },
    async $$() {
      return [];
    },
    async evaluate(callback, arg) {
      if (arg === selectors.VIDEO_CONTAINER) {
        return 10;
      }

      return callback(arg);
    },
    url() {
      return 'https://grok.com/imagine/post/123e4567-e89b-12d3-a456-426614174000';
    },
    context() {
      return {
        request: {
          async get() {
            throw new Error('network request should not be used for data URLs');
          },
        },
      };
    },
    keyboard: {
      async press() {},
    },
  };

  pp._downloadFromVisibleSource = async () => ({
    success: false,
    filePath: null,
    fileSize: null,
    error: 'Video source not available',
  });
  pp._findDownloadButton = async () => button;
  pp._clickAndWaitForDownload = async () => {
    throw new Error('page.waitForEvent: Timeout 60000ms exceeded while waiting for event "download"');
  };

  const result = await pp._performDownload(0);

  assert.equal(result.success, true, JSON.stringify(result));
  assert.equal(result.downloadSource, 'button-href');
  assert.deepEqual(await fs.readFile(result.filePath), downloadedBytes);

  await fs.rm(downloadDir, { recursive: true, force: true });
});

test('post processor returns the original direct-source error when source fetching fails', async () => {
  const downloadDir = await fs.mkdtemp(path.join(os.tmpdir(), 'grok-post-processor-'));

  const pp = new PostProcessor(
    {},
    createLogger(),
    {
      autoDownload: true,
      downloadDir,
      jobName: 'api_test_direct_source_error',
    },
  );

  pp.page = {
    async evaluate() {
      throw new Error('Video source fetch failed (500)');
    },
    context() {
      return {
        request: {
          async get() {
            throw new Error('context request failed');
          },
        },
      };
    },
  };

  const result = await pp._downloadFromSourceUrl('https://example.com/video.mp4', path.join(downloadDir, 'failed.mp4'), 0);

  assert.equal(result.success, false);
  assert.match(result.error, /Video source fetch failed \(500\)|context request failed|Video source download returned no data/);

  await fs.rm(downloadDir, { recursive: true, force: true });
});

test('post processor recovers https video sources with node fetch when browser-side fetch is unavailable', async (t) => {
  const downloadDir = await fs.mkdtemp(path.join(os.tmpdir(), 'grok-post-processor-'));
  const sourceBytes = Buffer.from('node-fetch-recovery');
  const originalFetch = global.fetch;

  t.after(async () => {
    global.fetch = originalFetch;
    await fs.rm(downloadDir, { recursive: true, force: true });
  });

  global.fetch = async (url, options = {}) => {
    assert.equal(url, 'https://imagine-public.x.ai/generated/video.mp4');
    assert.match(options.headers.Cookie, /session=abc/);
    assert.equal(options.headers.Referer, 'https://grok.com/imagine');

    return {
      ok: true,
      async arrayBuffer() {
        return sourceBytes.buffer.slice(
          sourceBytes.byteOffset,
          sourceBytes.byteOffset + sourceBytes.byteLength,
        );
      },
    };
  };

  const pp = new PostProcessor(
    {},
    createLogger(),
    {
      autoDownload: true,
      downloadDir,
      jobName: 'api_test_node_fetch_recovery',
    },
  );

  pp.page = {
    async evaluate() {
      throw new Error('page fetch should not be used when node fetch succeeds');
    },
    url() {
      return 'https://grok.com/imagine';
    },
    context() {
      return {
        request: {
          async get() {
            return {
              ok() {
                return false;
              },
              status() {
                return 403;
              },
            };
          },
        },
        async cookies() {
          return [
            { name: 'session', value: 'abc' },
          ];
        },
      };
    },
  };

  const result = await pp._downloadFromSourceUrl(
    'https://imagine-public.x.ai/generated/video.mp4',
    path.join(downloadDir, 'node-fetch.mp4'),
    0,
  );

  assert.equal(result.success, true, JSON.stringify(result));
  assert.equal(result.downloadSource, 'node-fetch');
  assert.deepEqual(await fs.readFile(result.filePath), sourceBytes);
});

test('post processor recovers https video sources with a browser context page when node fetch is unavailable', async (t) => {
  const downloadDir = await fs.mkdtemp(path.join(os.tmpdir(), 'grok-post-processor-'));
  const sourceBytes = Buffer.from('context-page-recovery');
  const originalFetch = global.fetch;
  let openedPage = false;
  let closedPage = false;

  t.after(async () => {
    global.fetch = originalFetch;
    await fs.rm(downloadDir, { recursive: true, force: true });
  });

  global.fetch = async () => {
    throw new Error('node fetch unavailable');
  };

  const childPage = {
    async goto(url, options = {}) {
      openedPage = true;
      assert.equal(url, 'https://imagine-public.x.ai/generated/video.mp4');
      assert.equal(options.referer, 'https://grok.com/imagine/post/123e4567-e89b-12d3-a456-426614174000');
      return {
        ok() {
          return true;
        },
        status() {
          return 200;
        },
        async body() {
          return sourceBytes;
        },
      };
    },
    async close() {
      closedPage = true;
    },
  };

  const context = {
    request: {
      async get() {
        return {
          ok() {
            return false;
          },
          status() {
            return 403;
          },
        };
      },
    },
    async cookies() {
      return [{ name: 'session', value: 'abc' }];
    },
    async newPage() {
      return childPage;
    },
  };

  const pp = new PostProcessor(
    {},
    createLogger(),
    {
      autoDownload: true,
      downloadDir,
      jobName: 'api_test_download_context_page',
    },
  );

  pp.page = {
    async evaluate() {
      throw new Error('page fetch should not be used when browser page navigation succeeds');
    },
    url() {
      return 'https://grok.com/imagine/post/123e4567-e89b-12d3-a456-426614174000';
    },
    context() {
      return context;
    },
  };

  const filePath = path.join(downloadDir, 'context-page-source.mp4');
  const result = await pp._downloadFromSourceUrl('https://imagine-public.x.ai/generated/video.mp4', filePath, 0);

  assert.equal(result.success, true, JSON.stringify(result));
  assert.equal(result.downloadSource, 'context-page');
  assert.equal(openedPage, true);
  assert.equal(closedPage, true);
  assert.deepEqual(await fs.readFile(result.filePath), sourceBytes);
});

test('post processor recovers when the original download control detaches from the DOM', async () => {
  const downloadDir = await fs.mkdtemp(path.join(os.tmpdir(), 'grok-post-processor-'));
  const downloadedBytes = Buffer.from('fresh-button-download');
  const sourceUrl = `data:video/mp4;base64,${downloadedBytes.toString('base64')}`;

  const staleButton = {
    async isVisible() {
      return true;
    },
    async evaluate() {
      throw new Error('Element is not attached to the DOM');
    },
  };

  const freshButton = {
    async isVisible() {
      return true;
    },
    async evaluate(callback) {
      return callback({
        href: sourceUrl,
        getAttribute(name) {
          if (name === 'href') {
            return sourceUrl;
          }
          return '';
        },
        closest() {
          return {
            href: sourceUrl,
            getAttribute(name) {
              if (name === 'href') {
                return sourceUrl;
              }
              return '';
            },
          };
        },
        querySelector() {
          return null;
        },
        parentElement: null,
      });
    },
  };

  const pp = new PostProcessor(
    {},
    createLogger(),
    {
      autoDownload: true,
      downloadDir,
      jobName: 'api_test_detached_button_recovery',
    },
  );

  pp.page = {
    async $(selector) {
      if (selector === selectors.ANNOUNCEMENT_BANNER_DISMISS) {
        return null;
      }

      if (selector === selectors.DOWNLOAD_BUTTON) {
        return staleButton;
      }

      if (selector === selectors.VIDEO_CONTAINER) {
        return createVideoHandle('');
      }

      return null;
    },
    async $$() {
      return [];
    },
    async evaluate(callback, arg) {
      if (arg === selectors.VIDEO_CONTAINER) {
        return 10;
      }

      return callback(arg);
    },
    url() {
      return 'https://grok.com/imagine/post/123e4567-e89b-12d3-a456-426614174000';
    },
    context() {
      return {
        request: {
          async get() {
            throw new Error('network request should not be used for data URLs');
          },
        },
      };
    },
    keyboard: {
      async press() {},
    },
  };

  pp._downloadFromVisibleSource = async () => ({
    success: false,
    filePath: null,
    fileSize: null,
    error: 'Video source not available',
  });
  let findCount = 0;
  pp._findDownloadButton = async () => {
    findCount += 1;
    return findCount === 1 ? staleButton : freshButton;
  };
  pp._clickAndWaitForDownload = async () => {
    throw new Error('elementHandle.click: Element is not attached to the DOM');
  };

  const result = await pp._performDownload(0);

  assert.equal(result.success, true, JSON.stringify(result));
  assert.equal(result.downloadSource, 'button-href');
  assert.deepEqual(await fs.readFile(result.filePath), downloadedBytes);

  await fs.rm(downloadDir, { recursive: true, force: true });
});

test('post processor recovers timed-out browser download clicks from captured media without needing the DOM source', async () => {
  const downloadDir = await fs.mkdtemp(path.join(os.tmpdir(), 'grok-post-processor-'));
  const downloadedBytes = Buffer.from('captured-after-timeout');

  const pp = new PostProcessor(
    {},
    createLogger(),
    {
      autoDownload: true,
      downloadDir,
      jobName: 'api_test_captured_media_timeout_recovery',
    },
  );

  pp.page = {
    url() {
      return 'https://grok.com/imagine';
    },
    context() {
      return {
        request: {
          async get() {
            throw new Error('context request should not be used when a captured body already exists');
          },
        },
        async cookies() {
          return [];
        },
      };
    },
  };

  pp._capturedMediaSource = {
    url: 'https://imagine-public.x.ai/generated/video.mp4?token=timeout',
    requestHeaders: {
      accept: 'video/mp4,*/*',
    },
    bodyBuffer: downloadedBytes,
    capturedAt: Date.now(),
  };

  const button = {
    async evaluate(callback) {
      return callback({
        href: '',
        getAttribute() {
          return '';
        },
        closest() {
          return null;
        },
        querySelector() {
          return null;
        },
        parentElement: null,
      });
    },
  };

  const filePath = path.join(downloadDir, 'captured-timeout.mp4');
  const result = await pp._recoverDownloadAfterClickFailure(
    button,
    filePath,
    0,
    new Error('page.waitForEvent: Timeout 60000ms exceeded while waiting for event "download"'),
  );

  assert.equal(result.success, true, JSON.stringify(result));
  assert.equal(result.downloadSource, 'captured-media');
  assert.deepEqual(await fs.readFile(result.filePath), downloadedBytes);

  await fs.rm(downloadDir, { recursive: true, force: true });
});

test('post processor stops waiting for a browser download event when fresh captured media appears after the click', async () => {
  let clickCalls = 0;

  const context = {
    waitForEvent() {
      return new Promise(() => {});
    },
  };

  const pp = new PostProcessor(
    {
      context() {
        return context;
      },
      waitForEvent() {
        return new Promise(() => {});
      },
    },
    createLogger(),
    {
      directSourcePollMs: 10,
    },
  );

  pp.page = {
    context() {
      return context;
    },
    waitForEvent() {
      return new Promise(() => {});
    },
  };

  const button = {
    async click() {
      clickCalls += 1;
      setTimeout(() => {
        pp._capturedMediaSource = {
          url: 'https://imagine-public.x.ai/generated/video.mp4?token=fresh',
          requestHeaders: {},
          bodyBuffer: Buffer.from('fresh'),
          capturedAt: Date.now(),
        };
      }, 20);
    },
  };

  await assert.rejects(
    pp._clickAndWaitForDownload(button, 0),
    (error) => error?.code === 'captured_media_available',
  );

  assert.equal(clickCalls, 1);
});
