import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

async function loadGoogleFlowModule() {
  try {
    return await import('../../src/flow/google-flow-automation.js');
  } catch (error) {
    if (error.code === 'ERR_MODULE_NOT_FOUND') {
      return {};
    }

    throw error;
  }
}

function createFakeLocator({ label, calls, visible = true, enabled = true, count = 1, attrs = {}, onClick = null }) {
  return {
    label,
    async count() {
      return count;
    },
    async click() {
      calls.push(['click', label]);
      await onClick?.();
    },
    async fill(value) {
      calls.push(['fill', label, value]);
    },
    async setInputFiles(filePath) {
      calls.push(['setInputFiles', label, filePath]);
    },
    async getAttribute(name) {
      return attrs[name] ?? null;
    },
    async isVisible() {
      return visible;
    },
    async isEnabled() {
      return enabled;
    },
    async isDisabled() {
      return !enabled;
    },
    async waitFor() {
      calls.push(['waitFor', label]);
    },
    async all() {
      return [this];
    },
    first() {
      return this;
    },
    last() {
      return this;
    },
    filter() {
      return this;
    },
  };
}

function createFakePage() {
  const calls = [];
  const disabledCreate = createFakeLocator({
    label: 'disabled create',
    calls,
    enabled: false,
  });
  const enabledCreate = createFakeLocator({
    label: 'enabled create',
    calls,
    enabled: true,
  });
  const locators = {
    'role:button:/New project/i': createFakeLocator({ label: 'new project', calls }),
    'role:button:/^Agent$/i': createFakeLocator({
      label: 'agent toggle',
      calls,
      attrs: {
        'aria-pressed': 'true',
      },
    }),
    'role:button:/(Nano Banana|Video|Veo|Omni|Settings)/i': createFakeLocator({ label: 'simple settings', calls }),
    'role:tab:/Video/i': createFakeLocator({ label: 'video tab', calls }),
    'role:tab:/Ingredients/i': createFakeLocator({ label: 'ingredients tab', calls }),
    'role:tab:/9:16/i': createFakeLocator({ label: '9:16 tab', calls }),
    'role:tab:/^1x$/i': createFakeLocator({ label: '1x tab', calls }),
    'role:button:/(Omni|Veo 3\\.1|Nano Banana).*arrow_drop_down/i': createFakeLocator({ label: 'model dropdown', calls }),
    'role:menuitem:/Veo 3\\.1 - Fast/i': createFakeLocator({ label: 'veo fast model', calls }),
    'role:button:/^add_2 Create$/i': createFakeLocator({ label: 'composer plus', calls }),
    'role:button:/Upload media/i': createFakeLocator({ label: 'dialog upload media', calls }),
    'role:button:/Clear prompt/i': createFakeLocator({ label: 'clear prompt', calls }),
    'role:button:/Add to Prompt/i': createFakeLocator({ label: 'add to prompt', calls }),
    'locator:input[type="file"][accept*="image"]': createFakeLocator({ label: 'file input', calls }),
    'locator:[contenteditable="true"][role="textbox"], [contenteditable="true"].ProseMirror, [contenteditable="true"].tiptap': createFakeLocator({ label: 'prompt editor', calls }),
  };

  return {
    calls,
    async goto(url) {
      calls.push(['goto', url]);
    },
    async waitForLoadState(state) {
      calls.push(['waitForLoadState', state]);
    },
    async waitForTimeout(timeoutMs) {
      calls.push(['waitForTimeout', timeoutMs]);
    },
    async waitForFunction(callback) {
      const source = String(callback);
      calls.push(['waitForFunction', source.includes('files && input.files.length') ? 'upload ready' : 'video ready']);
    },
    async screenshot() {
      calls.push(['screenshot']);
      return Buffer.from('png');
    },
    async title() {
      return 'Flow';
    },
    url() {
      return 'https://labs.google/fx/tools/flow/project/demo';
    },
    async evaluate(callback) {
      const source = callback.toString();
      if (source.includes('getComputedStyle') && source.includes('Agent')) {
        return false;
      }
      calls.push(['evaluate', source.includes('document.querySelectorAll') ? 'dom' : 'metadata']);
      if (source.includes('includes(needle)')) {
        return false;
      }
      if (source.includes('location.href') && source.includes('document.title')) {
        return JSON.stringify({ url: this.url(), title: 'Flow', controls: [] });
      }
      if (source.includes("document.querySelectorAll('img, canvas')") && !source.includes('const visualMedia')) {
        return 0;
      }
      return [
        {
          kind: 'video',
          index: 0,
          src: 'blob:https://labs.google/video',
          currentSrc: 'blob:https://labs.google/video',
          readyState: 4,
        },
      ];
    },
    keyboard: {
      async press(key) {
        calls.push(['press', key]);
      },
    },
    getByRole(role, options = {}) {
      const name = options.name?.toString?.() ?? String(options.name);
      if (role === 'button' && name === '/Create/i') {
        return {
          async count() {
            return 2;
          },
          async all() {
            return [disabledCreate, enabledCreate];
          },
        };
      }

      const key = `role:${role}:${name}`;
      return locators[key] || createFakeLocator({ label: key, calls, count: 0, visible: false });
    },
    locator(selector) {
      return locators[`locator:${selector}`] || createFakeLocator({ label: `locator:${selector}`, calls, count: 0, visible: false });
    },
  };
}

function createCurrentAgentStartupPage() {
  const calls = [];
  const state = {
    panelVisible: true,
    agentVisible: false,
    agentActive: true,
  };
  const closeButton = createFakeLocator({
    label: 'agent panel close',
    calls,
    onClick() {
      state.panelVisible = false;
      state.agentVisible = true;
    },
  });
  const agentButton = createFakeLocator({
    label: 'active agent toggle',
    calls,
    onClick() {
      state.agentActive = false;
    },
  });

  return {
    calls,
    async waitForTimeout(timeoutMs) {
      calls.push(['waitForTimeout', timeoutMs]);
    },
    async evaluate(callback) {
      const source = callback.toString();
      if (source.includes('Untitled session') || source.includes('What would you like to do?')) {
        return state.panelVisible;
      }
      if (source.includes('getComputedStyle') && source.includes('Agent')) {
        return state.agentVisible && state.agentActive;
      }
      return false;
    },
    keyboard: {
      async press(key) {
        calls.push(['press', key]);
      },
    },
    getByRole(role, options = {}) {
      const name = options.name?.toString?.() ?? String(options.name);
      if (role === 'button' && name === '/^Close$/i') {
        return closeButton;
      }
      if (role === 'button' && name === '/close/i') {
        return createFakeLocator({ label: 'secondary close', calls, count: 0, visible: false });
      }
      if (role === 'button' && name === '/^Agent$/i') {
        return state.agentVisible
          ? agentButton
          : createFakeLocator({ label: 'active agent toggle', calls, count: 0, visible: false });
      }
      return createFakeLocator({ label: `role:${role}:${name}`, calls, count: 0, visible: false });
    },
    locator(selector) {
      return createFakeLocator({ label: `locator:${selector}`, calls, count: 0, visible: false });
    },
  };
}

function createCurrentFlowSettingsPanelPage() {
  const calls = [];
  const locators = {
    'role:button:/(Nano Banana|Video|Veo|Omni|Settings)/i': createFakeLocator({ label: 'composer settings', calls }),
    'role:tab:/Video/i': createFakeLocator({ label: 'legacy video tab', calls, count: 0, visible: false }),
    'role:tab:/Ingredients/i': createFakeLocator({ label: 'legacy ingredients tab', calls, count: 0, visible: false }),
    'role:tab:/9:16/i': createFakeLocator({ label: 'video 9:16 tab', calls }),
    'role:tab:/^1x$/i': createFakeLocator({ label: 'video 1x tab', calls }),
    'role:button:/(Omni|Veo 3\\.1|Nano Banana).*arrow_drop_down/i': createFakeLocator({ label: 'video model dropdown', calls }),
    'role:menuitem:/Veo 3\\.1 - Fast/i': createFakeLocator({ label: 'veo fast model', calls }),
    'role:button:/^Save$/i': createFakeLocator({ label: 'settings save', calls }),
  };

  return {
    calls,
    async waitForTimeout(timeoutMs) {
      calls.push(['waitForTimeout', timeoutMs]);
    },
    async evaluate(callback, arg) {
      const source = callback.toString();
      if (source.includes('document.body?.innerText')) {
        return arg === 'Video generation default';
      }
      return false;
    },
    keyboard: {
      async press(key) {
        calls.push(['press', key]);
      },
    },
    getByRole(role, options = {}) {
      const name = options.name?.toString?.() ?? String(options.name);
      const key = `role:${role}:${name}`;
      return locators[key] || createFakeLocator({ label: key, calls, count: 0, visible: false });
    },
    locator(selector) {
      return locators[`locator:${selector}`] || createFakeLocator({ label: `locator:${selector}`, calls, count: 0, visible: false });
    },
  };
}

test('GoogleFlowAutomation disables Agent, selects simple video mode, uploads an image, submits, and captures evidence', async () => {
  const { GoogleFlowAutomation } = await loadGoogleFlowModule();

  assert.equal(typeof GoogleFlowAutomation, 'function');

  const page = createFakePage();
  const evidenceLabels = [];
  const automation = new GoogleFlowAutomation({
    page,
    evidenceWriter: {
      async capture(_page, label) {
        evidenceLabels.push(label);
        return { screenshotPath: `${label}.png`, domPath: `${label}.txt` };
      },
      async writeResult(result) {
        evidenceLabels.push(`result:${result.status}`);
        return 'result.json';
      },
    },
    logger: {
      info() {},
      warn() {},
      debug() {},
    },
  });

  const result = await automation.runImageToVideo({
    imagePath: 'C:/Users/r/Downloads/product.png',
    prompt: 'make the fabric move subtly',
    timeoutMs: 12345,
  });

  assert.equal(result.status, 'completed');
  assert.equal(result.videoSources.length, 1);
  assert.deepEqual(
    page.calls.filter(([name]) => ['goto', 'click', 'setInputFiles', 'fill', 'waitForFunction'].includes(name)),
    [
      ['goto', 'https://labs.google/fx/tools/flow'],
      ['click', 'new project'],
      ['click', 'agent toggle'],
      ['click', 'simple settings'],
      ['click', 'video tab'],
      ['click', 'ingredients tab'],
      ['click', '9:16 tab'],
      ['click', '1x tab'],
      ['click', 'model dropdown'],
      ['click', 'veo fast model'],
      ['click', 'composer plus'],
      ['click', 'dialog upload media'],
      ['setInputFiles', 'file input', 'C:/Users/r/Downloads/product.png'],
      ['fill', 'prompt editor', 'make the fabric move subtly'],
      ['click', 'enabled create'],
      ['waitForFunction', 'video ready'],
    ],
  );
  assert.deepEqual(evidenceLabels, [
    '01-flow-home',
    '02-project-opened',
    '03-agent-disabled',
    '04-simple-video-mode',
    '05-image-uploaded',
    '06-prompt-ready',
    '07-submitted',
    '08-video-ready',
    'result:completed',
  ]);
});

test('GoogleFlowAutomation closes the current Agent panel and disables the exposed active Agent toggle', async () => {
  const { GoogleFlowAutomation } = await loadGoogleFlowModule();

  assert.equal(typeof GoogleFlowAutomation, 'function');

  const page = createCurrentAgentStartupPage();
  const automation = new GoogleFlowAutomation({
    page,
    evidenceWriter: {
      async capture() {
        return {};
      },
    },
    logger: { info() {} },
  });

  const disabled = await automation._disableAgentMode(100);

  assert.equal(disabled, true);
  assert.deepEqual(
    page.calls.filter(([name]) => name === 'click'),
    [
      ['click', 'agent panel close'],
      ['click', 'active agent toggle'],
    ],
  );
});

test('GoogleFlowAutomation selects video defaults in the current Flow settings panel without a legacy Video tab', async () => {
  const { GoogleFlowAutomation } = await loadGoogleFlowModule();

  assert.equal(typeof GoogleFlowAutomation, 'function');

  const page = createCurrentFlowSettingsPanelPage();
  const automation = new GoogleFlowAutomation({
    page,
    evidenceWriter: {
      async capture() {
        return {};
      },
    },
    logger: { info() {} },
  });

  await automation._selectSimpleVideoMode(undefined, 50);

  assert.deepEqual(
    page.calls.filter(([name]) => ['click', 'press'].includes(name)),
    [
      ['click', 'composer settings'],
      ['click', 'video 9:16 tab'],
      ['click', 'video 1x tab'],
      ['click', 'video model dropdown'],
      ['click', 'veo fast model'],
      ['click', 'settings save'],
    ],
  );
});

test('buildFlowLaunchOptions always defaults to a headed persistent Chrome context', async () => {
  const { buildFlowLaunchOptions } = await loadGoogleFlowModule();

  assert.equal(typeof buildFlowLaunchOptions, 'function');

  const options = buildFlowLaunchOptions({
    viewport: { width: 1440, height: 900 },
  });

  assert.equal(options.channel, 'chrome');
  assert.equal(options.headless, false);
  assert.deepEqual(options.viewport, { width: 1440, height: 900 });
  assert.ok(options.args.includes('--disable-blink-features=AutomationControlled'));
});

test('runGoogleFlowImageToVideo reuses a retained headed context for repeated keep-open runs', async () => {
  const { runGoogleFlowImageToVideo } = await loadGoogleFlowModule();

  assert.equal(typeof runGoogleFlowImageToVideo, 'function');

  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-reuse-test-'));
  const imagePath = path.join(tempDir, 'product.png');
  const profileDir = path.join(tempDir, 'profile');
  const outputDir = path.join(tempDir, 'output');
  await fs.writeFile(imagePath, 'fake image bytes');

  const page = createFakePage();
  page.setDefaultTimeout = () => {};
  page.setDefaultNavigationTimeout = () => {};
  page.isClosed = () => false;

  let launchCount = 0;
  const context = {
    pages() {
      return [page];
    },
    async newPage() {
      return page;
    },
    once() {},
    async close() {
      throw new Error('retained context should stay open');
    },
  };
  const chromiumImpl = {
    async launchPersistentContext() {
      launchCount += 1;
      if (launchCount > 1) {
        throw new Error('profile is already in use');
      }
      return context;
    },
  };

  try {
    await runGoogleFlowImageToVideo({
      imagePath,
      prompt: 'first portal request',
      profileDir,
      outputDir,
      keepOpen: true,
      waitForCloseSignal: false,
      logger: { info() {} },
      chromiumImpl,
    });

    await runGoogleFlowImageToVideo({
      imagePath,
      prompt: 'second portal request',
      profileDir,
      outputDir,
      keepOpen: true,
      waitForCloseSignal: false,
      logger: { info() {} },
      chromiumImpl,
    });

    assert.equal(launchCount, 1);
    assert.equal(page.calls.filter(([name]) => name === 'goto').length, 2);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test('GoogleFlowAutomation surfaces Flow-side generation failure banners without waiting for timeout', async () => {
  const { GoogleFlowAutomation } = await loadGoogleFlowModule();

  assert.equal(typeof GoogleFlowAutomation, 'function');

  const automation = new GoogleFlowAutomation({
    page: {
      async waitForFunction() {
        throw new Error('page.waitForFunction: Timeout 100ms exceeded.');
      },
      async evaluate() {
        return 'arrow_back Go Back warning Failed Audio generation failed. Please try a different prompt or send feedback. You have not been charged for this generation. You can update your settings to return silent videos.';
      },
      async waitForTimeout() {},
    },
    evidenceWriter: {
      async capture() {
        return {};
      },
      async writeResult() {
        return 'result.json';
      },
    },
    logger: { info() {} },
  });

  await assert.rejects(
    () => automation._waitForVideoReady(100, 0),
    /Flow generation failed: Audio generation failed/,
  );
});

test('GoogleFlowAutomation downloads generated video media into the evidence directory', async () => {
  const { GoogleFlowAutomation } = await loadGoogleFlowModule();

  assert.equal(typeof GoogleFlowAutomation, 'function');

  const page = createFakePage();
  page.context = () => ({
    request: {
      async get(url) {
        assert.equal(url, 'blob:https://labs.google/video');
        return {
          ok() {
            return true;
          },
          status() {
            return 200;
          },
          headers() {
            return { 'content-type': 'video/mp4' };
          },
          async body() {
            return Buffer.from('video bytes');
          },
        };
      },
    },
  });

  const binaryWrites = [];
  const automation = new GoogleFlowAutomation({
    page,
    evidenceWriter: {
      async capture(_page, label) {
        return { screenshotPath: `${label}.png`, domPath: `${label}.txt` };
      },
      async writeBinaryArtifact(fileName, data) {
        binaryWrites.push({ fileName, data: data.toString('utf8') });
        return `C:/evidence/${fileName}`;
      },
      async writeResult() {
        return 'result.json';
      },
    },
    logger: { info() {} },
  });

  const result = await automation.runImageToVideo({
    imagePath: 'C:/Users/r/Downloads/product.png',
    prompt: 'download the generated video',
    timeoutMs: 12345,
  });

  assert.deepEqual(binaryWrites, [{
    fileName: 'generated-video-1.mp4',
    data: 'video bytes',
  }]);
  assert.deepEqual(result.downloadedVideos, [{
    sourceIndex: 0,
    url: 'blob:https://labs.google/video',
    statusCode: 200,
    contentType: 'video/mp4',
    filePath: 'C:/evidence/generated-video-1.mp4',
    sizeBytes: 11,
  }]);
});
