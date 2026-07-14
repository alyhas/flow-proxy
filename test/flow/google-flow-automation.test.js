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
  let agentPressed = true;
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
  const agentToggle = createFakeLocator({
    label: 'agent toggle',
    calls,
    attrs: {
      'aria-pressed': 'true',
    },
    onClick() {
      agentPressed = false;
    },
  });
  agentToggle.getAttribute = async (name) => (
    name === 'aria-pressed' ? String(agentPressed) : null
  );

  const locators = {
    'role:button:/New project/i': createFakeLocator({ label: 'new project', calls }),
    'role:button:/^Agent$/i': agentToggle,
    'role:button:/(Nano Banana|Video|Veo|Omni|Settings)/i': createFakeLocator({ label: 'simple settings', calls }),
    'role:tab:/Video/i': createFakeLocator({ label: 'video tab', calls }),
    'role:tab:/Ingredients/i': createFakeLocator({ label: 'ingredients tab', calls }),
    'role:tab:/9:16/i': createFakeLocator({ label: '9:16 tab', calls }),
    'role:tab:/^1x$/i': createFakeLocator({ label: '1x tab', calls }),
    'role:button:/(Omni|Veo 3\\.1|Nano Banana).*arrow_drop_down/i': createFakeLocator({ label: 'model dropdown', calls }),
    'role:menuitem:/Veo\\s*3\\.1\\s*-?\\s*Fast/i': createFakeLocator({ label: 'veo fast model', calls }),
    'role:tab:/^8s$/i': createFakeLocator({ label: '8s tab', calls }),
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
    context: () => ({
      request: {
        async get(url) {
          calls.push(['request.get', url]);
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
              return Buffer.from('fake video bytes');
            },
          };
        },
      },
    }),
    async evaluate(callback) {
      const source = callback.toString();
      if (source.includes('composerModeProbe')) {
        return { imageMode: false, videoMode: true, composerText: 'Video 8s crop_9_16 1x' };
      }
      if (source.includes('composerMediaAttachmentProbe')) {
        return true;
      }
      if (source.includes('getComputedStyle') && source.includes('Agent')) {
        return false;
      }
      if (source.includes('Untitled session') || source.includes('What would you like to do?')) {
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
      if (role === 'button' && name === '/^(?:arrow_forward|Create|arrow_forward Create)$/i') {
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
    'role:menuitem:/Veo\\s*3\\.1\\s*-?\\s*Fast/i': createFakeLocator({ label: 'veo fast model', calls }),
    'role:tab:/^8s$/i': createFakeLocator({ label: 'video 8s tab', calls }),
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

test('Flow model menu patterns distinguish normal Lite from Lower Priority Lite', async () => {
  const { flowModelMenuPattern } = await loadGoogleFlowModule();

  assert.equal(typeof flowModelMenuPattern, 'function');

  const normalLite = flowModelMenuPattern('Veo 3.1 - Lite');
  const lowerPriorityLite = flowModelMenuPattern('Veo 3.1 - Lite [Lower Priority]');

  assert.match('Veo 3.1 - Lite', normalLite);
  assert.doesNotMatch('Veo 3.1 - Lite [Lower Priority]', normalLite);
  assert.match('Veo 3.1 - Lite [Lower Priority]', lowerPriorityLite);
  assert.doesNotMatch('Veo 3.1 - Lite', lowerPriorityLite);
});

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
      async writeBinaryArtifact(fileName, data) {
        evidenceLabels.push(`artifact:${fileName}:${data.length}`);
        return `C:/evidence/${fileName}`;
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
      ['click', '8s tab'],
      ['fill', 'prompt editor', 'make the fabric move subtly'],
      ['click', 'composer plus'],
      ['click', 'dialog upload media'],
      ['setInputFiles', 'file input', 'C:/Users/r/Downloads/product.png'],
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
    'artifact:generated-video-1.mp4:16',
    '08-video-ready',
    'result:completed',
  ]);
});

test('GoogleFlowAutomation refuses to submit when source image is not attached to the prompt', async () => {
  const { GoogleFlowAutomation } = await loadGoogleFlowModule();

  assert.equal(typeof GoogleFlowAutomation, 'function');

  const page = {
    async evaluate(callback) {
      const source = callback.toString();
      if (source.includes('composerMediaAttachmentProbe')) {
        return false;
      }
      throw new Error(`unexpected evaluate: ${source.slice(0, 80)}`);
    },
    async waitForTimeout() {},
  };
  const automation = new GoogleFlowAutomation({
    page,
    evidenceWriter: {
      async capture() {
        return {};
      },
    },
    logger: { info() {} },
  });

  await assert.rejects(
    () => automation._assertSourceMediaAttachedToPrompt('C:/tmp/source-image.jpg', 1),
    /Source image was not attached to the prompt; refusing to submit text-only Flow job \(source-image\.jpg\)/,
  );
});

test('GoogleFlowAutomation does not treat asset picker empty-state art as a prompt attachment', async () => {
  const { GoogleFlowAutomation } = await loadGoogleFlowModule();

  assert.equal(typeof GoogleFlowAutomation, 'function');

  const previousDocument = globalThis.document;
  const previousWindow = globalThis.window;
  const rect = ({ left, top, width, height }) => ({
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
  });
  const makeNode = ({
    tagName = 'DIV',
    text = '',
    box,
    promptEditor = false,
    backgroundImage = 'none',
  }) => ({
    tagName,
    innerText: text,
    textContent: text,
    __backgroundImage: backgroundImage,
    getAttribute() {
      return '';
    },
    getBoundingClientRect() {
      return box;
    },
    matches(selector) {
      return promptEditor && selector.includes('[contenteditable="true"]');
    },
    querySelector() {
      return null;
    },
  });

  const anchors = [
    makeNode({
      text: 'prompt text',
      box: rect({ left: 340, top: 356, width: 600, height: 270 }),
      promptEditor: true,
    }),
    makeNode({
      text: 'Video - 8s',
      box: rect({ left: 790, top: 648, width: 110, height: 32 }),
    }),
    makeNode({
      text: 'arrow_forward Create',
      box: rect({ left: 900, top: 646, width: 40, height: 40 }),
    }),
  ];
  const pickerEmptyStateArt = [
    makeNode({
      tagName: 'CANVAS',
      box: rect({ left: 490, top: 168, width: 44, height: 72 }),
    }),
  ];

  globalThis.window = {
    innerWidth: 1280,
    innerHeight: 720,
    getComputedStyle(node) {
      return {
        display: 'block',
        visibility: 'visible',
        opacity: '1',
        backgroundImage: node.__backgroundImage || 'none',
      };
    },
  };
  globalThis.document = {
    body: {
      innerText: 'Start creating or drop media No results found Clear prompt Video - 8s crop_9_16 1x',
    },
    querySelectorAll(selector) {
      if (selector.startsWith('button,')) {
        return anchors;
      }
      return pickerEmptyStateArt;
    },
  };

  try {
    const automation = new GoogleFlowAutomation({
      page: {
        async evaluate(callback, arg) {
          return callback(arg);
        },
      },
      evidenceWriter: {
        async capture() {
          return {};
        },
      },
      logger: { info() {} },
    });

    assert.equal(await automation._hasComposerMediaAttachment(), false);
  } finally {
    globalThis.document = previousDocument;
    globalThis.window = previousWindow;
  }
});

test('GoogleFlowAutomation accepts a real media thumbnail inside the prompt composer', async () => {
  const { GoogleFlowAutomation } = await loadGoogleFlowModule();

  assert.equal(typeof GoogleFlowAutomation, 'function');

  const previousDocument = globalThis.document;
  const previousWindow = globalThis.window;
  const rect = ({ left, top, width, height }) => ({
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
  });
  const makeNode = ({
    tagName = 'DIV',
    text = '',
    box,
    promptEditor = false,
    backgroundImage = 'none',
  }) => ({
    tagName,
    innerText: text,
    textContent: text,
    __backgroundImage: backgroundImage,
    getAttribute() {
      return '';
    },
    getBoundingClientRect() {
      return box;
    },
    matches(selector) {
      return promptEditor && selector.includes('[contenteditable="true"]');
    },
    querySelector() {
      return null;
    },
  });

  const anchors = [
    makeNode({
      text: 'prompt text',
      box: rect({ left: 340, top: 356, width: 600, height: 270 }),
      promptEditor: true,
    }),
    makeNode({
      text: 'Video - 8s',
      box: rect({ left: 790, top: 648, width: 110, height: 32 }),
    }),
    makeNode({
      text: 'arrow_forward Create',
      box: rect({ left: 900, top: 646, width: 40, height: 40 }),
    }),
  ];
  const composerThumbnail = [
    makeNode({
      tagName: 'IMG',
      box: rect({ left: 360, top: 380, width: 64, height: 64 }),
    }),
  ];

  globalThis.window = {
    innerWidth: 1280,
    innerHeight: 720,
    getComputedStyle(node) {
      return {
        display: 'block',
        visibility: 'visible',
        opacity: '1',
        backgroundImage: node.__backgroundImage || 'none',
      };
    },
  };
  globalThis.document = {
    body: {
      innerText: 'Clear prompt Video - 8s crop_9_16 1x',
    },
    querySelectorAll(selector) {
      if (selector.startsWith('button,')) {
        return anchors;
      }
      return composerThumbnail;
    },
  };

  try {
    const automation = new GoogleFlowAutomation({
      page: {
        async evaluate(callback, arg) {
          return callback(arg);
        },
      },
      evidenceWriter: {
        async capture() {
          return {};
        },
      },
      logger: { info() {} },
    });

    assert.equal(await automation._hasComposerMediaAttachment(), true);
  } finally {
    globalThis.document = previousDocument;
    globalThis.window = previousWindow;
  }
});

test('GoogleFlowAutomation accepts a composer thumbnail above a tall prompt editor', async () => {
  const { GoogleFlowAutomation } = await loadGoogleFlowModule();

  assert.equal(typeof GoogleFlowAutomation, 'function');

  const previousDocument = globalThis.document;
  const previousWindow = globalThis.window;
  const rect = ({ left, top, width, height }) => ({
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
  });
  const makeNode = ({
    tagName = 'DIV',
    text = '',
    box,
    promptEditor = false,
  }) => ({
    tagName,
    innerText: text,
    textContent: text,
    getAttribute() {
      return '';
    },
    getBoundingClientRect() {
      return box;
    },
    matches(selector) {
      return promptEditor && selector.includes('[contenteditable="true"]');
    },
    querySelector() {
      return null;
    },
  });

  const promptEditor = makeNode({
    text: 'long prompt',
    box: rect({ left: 350, top: 273, width: 564, height: 860 }),
    promptEditor: true,
  });
  const controls = [
    promptEditor,
    makeNode({
      text: 'add_2 Create',
      box: rect({ left: 350, top: 647, width: 32, height: 32 }),
    }),
    makeNode({
      text: 'Video - 10s crop_9_16 1x',
      box: rect({ left: 781, top: 646, width: 114, height: 34 }),
    }),
    makeNode({
      text: 'arrow_forward Create',
      box: rect({ left: 900, top: 647, width: 32, height: 32 }),
    }),
  ];
  const composerThumbnail = makeNode({
    tagName: 'IMG',
    box: rect({ left: 358, top: 240, width: 48, height: 48 }),
  });

  globalThis.window = {
    innerWidth: 1280,
    innerHeight: 720,
    getComputedStyle() {
      return {
        display: 'block',
        visibility: 'visible',
        opacity: '1',
        backgroundImage: 'none',
      };
    },
  };
  globalThis.document = {
    body: {
      innerText: 'Clear prompt Video - 10s crop_9_16 1x',
    },
    querySelectorAll(selector) {
      if (selector.startsWith('button,')) {
        return controls;
      }
      if (selector.includes('[contenteditable="true"]')) {
        return [promptEditor];
      }
      if (selector.includes('img')) {
        return [composerThumbnail];
      }
      return [];
    },
  };

  try {
    const automation = new GoogleFlowAutomation({
      page: {
        async evaluate(callback, arg) {
          return callback(arg);
        },
      },
      evidenceWriter: {
        async capture() {
          return {};
        },
      },
      logger: { info() {} },
    });

    assert.equal(await automation._hasComposerMediaAttachment(), true);
    assert.equal(await automation._countComposerMediaAttachments(), 1);
  } finally {
    globalThis.document = previousDocument;
    globalThis.window = previousWindow;
  }
});

test('GoogleFlowAutomation flattens multiline prompts before submitting to Flow', async () => {
  const { GoogleFlowAutomation } = await loadGoogleFlowModule();

  assert.equal(typeof GoogleFlowAutomation, 'function');

  const page = createFakePage();
  const automation = new GoogleFlowAutomation({
    page,
    evidenceWriter: {
      async capture(_page, label) {
        return { screenshotPath: `${label}.png`, domPath: `${label}.txt` };
      },
      async writeResult() {
        return 'result.json';
      },
      async writeBinaryArtifact(fileName) {
        return `C:/evidence/${fileName}`;
      },
    },
    logger: { info() {} },
  });

  const result = await automation.runImageToVideo({
    imagePath: 'C:/Users/r/Downloads/product.png',
    prompt: 'Opening scene:\n@Image 1 - First action\n- Second action\n\nNo text overlays',
    timeoutMs: 12345,
  });

  assert.deepEqual(
    page.calls.filter(([name]) => name === 'fill'),
    [[
      'fill',
      'prompt editor',
      'Opening scene: Image 1 - First action - Second action No text overlays',
    ]],
  );
  assert.equal(result.promptNormalizedForSingleGeneration, true);
  assert.equal(result.submittedPromptCharacters, 'Opening scene: Image 1 - First action - Second action No text overlays'.length);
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

test('GoogleFlowAutomation refuses to continue when Agent mode remains active', async () => {
  const { GoogleFlowAutomation } = await loadGoogleFlowModule();

  assert.equal(typeof GoogleFlowAutomation, 'function');

  const page = {
    async waitForTimeout() {},
    async evaluate(callback) {
      const source = callback.toString();
      if (source.includes('Untitled session') || source.includes('What would you like to do?')) {
        return false;
      }
      if (source.includes('getComputedStyle') && source.includes('Agent')) {
        return true;
      }
      return false;
    },
    keyboard: {
      async press() {},
    },
    getByRole(role, options = {}) {
      const name = options.name?.toString?.() ?? String(options.name);
      return createFakeLocator({ label: `role:${role}:${name}`, calls: [], count: 0, visible: false });
    },
  };
  const automation = new GoogleFlowAutomation({
    page,
    evidenceWriter: {
      async capture() {
        return {};
      },
    },
    logger: { info() {} },
  });

  await assert.rejects(
    () => automation._assertAgentModeDisabled(50),
    /Agent mode is active; refusing to submit Flow job/,
  );
});

test('GoogleFlowAutomation dismisses blocking Flow announcement modals before clicking editor controls', async () => {
  const { GoogleFlowAutomation } = await loadGoogleFlowModule();

  assert.equal(typeof GoogleFlowAutomation, 'function');

  const calls = [];
  let modalVisible = true;
  const page = {
    async evaluate(callback) {
      const source = callback.toString();
      if (source.includes('blockingFlowAnnouncementVisibleProbe')) {
        return modalVisible;
      }
      if (source.includes('blockingFlowAnnouncementClickProbe')) {
        return modalVisible ? { x: 794, y: 608 } : null;
      }
      return false;
    },
    mouse: {
      async click(x, y) {
        calls.push(['click', x, y]);
        modalVisible = false;
      },
    },
    async waitForTimeout(timeoutMs) {
      calls.push(['waitForTimeout', timeoutMs]);
    },
  };
  const automation = new GoogleFlowAutomation({
    page,
    evidenceWriter: {
      async capture() {
        return {};
      },
    },
    logger: { info() {} },
  });

  const dismissed = await automation._dismissBlockingFlowAnnouncements(1000);

  assert.equal(dismissed, true);
  assert.deepEqual(calls, [
    ['click', 794, 608],
    ['waitForTimeout', 500],
  ]);
});

test('GoogleFlowAutomation dismisses the Google account profile popup before attaching media', async () => {
  const { GoogleFlowAutomation } = await loadGoogleFlowModule();

  assert.equal(typeof GoogleFlowAutomation, 'function');

  const previousDocument = globalThis.document;
  const previousWindow = globalThis.window;
  const calls = [];
  let dialogVisible = true;
  const box = ({ left, top, width, height }) => ({
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
  });
  const closeButton = {
    innerText: 'close',
    textContent: 'close',
    getAttribute() {
      return 'Close';
    },
    getBoundingClientRect() {
      return box({ left: 1216, top: 38, width: 28, height: 28 });
    },
    querySelectorAll() {
      return [];
    },
    click() {
      calls.push(['click', 'profile close']);
      dialogVisible = false;
    },
  };
  const profileDialog = {
    innerText: 'Google Ahmad R 23575 Google Flow credits Get AI credits Manage membership Sign out',
    textContent: 'Google Ahmad R 23575 Google Flow credits Get AI credits Manage membership Sign out',
    getAttribute() {
      return '';
    },
    getBoundingClientRect() {
      return box({ left: 904, top: 16, width: 360, height: 484 });
    },
    querySelectorAll() {
      return dialogVisible ? [closeButton] : [];
    },
  };
  const body = {
    get innerText() {
      return dialogVisible
        ? 'Google Ahmad R 23575 Google Flow credits Get AI credits Manage membership Sign out'
        : '';
    },
    querySelectorAll() {
      return dialogVisible ? [closeButton] : [];
    },
  };

  globalThis.window = {
    innerWidth: 1280,
    innerHeight: 720,
    getComputedStyle() {
      return {
        display: 'block',
        visibility: 'visible',
        opacity: '1',
      };
    },
  };
  globalThis.document = {
    body,
    querySelectorAll() {
      return dialogVisible ? [profileDialog] : [];
    },
  };

  try {
    const automation = new GoogleFlowAutomation({
      page: {
        async evaluate(callback) {
          return callback();
        },
        async waitForTimeout(timeoutMs) {
          calls.push(['waitForTimeout', timeoutMs]);
        },
      },
      evidenceWriter: {
        async capture() {
          return {};
        },
      },
      logger: { info() {} },
    });

    const dismissed = await automation._dismissGoogleAccountProfileDialog(1000);

    assert.equal(dismissed, true);
    assert.deepEqual(calls, [
      ['click', 'profile close'],
      ['waitForTimeout', 300],
    ]);
  } finally {
    globalThis.document = previousDocument;
    globalThis.window = previousWindow;
  }
});

test('GoogleFlowAutomation refuses to submit from Nano Banana image edit mode', async () => {
  const { GoogleFlowAutomation } = await loadGoogleFlowModule();

  assert.equal(typeof GoogleFlowAutomation, 'function');

  const automation = new GoogleFlowAutomation({
    page: {
      async evaluate(callback) {
        const source = callback.toString();
        if (source.includes('composerModeProbe')) {
          return {
            imageMode: true,
            videoMode: false,
            composerText: 'What do you want to change? Nano Banana Pro crop_square',
          };
        }
        return null;
      },
      async waitForTimeout() {},
    },
    evidenceWriter: {
      async capture() {
        return {};
      },
    },
    logger: { info() {} },
  });

  await assert.rejects(
    () => automation._assertVideoComposerMode(50),
    /Flow composer is in image mode/,
  );
});

test('GoogleFlowAutomation does not treat uploaded image card crop_square text as image mode', async () => {
  const { GoogleFlowAutomation } = await loadGoogleFlowModule();

  assert.equal(typeof GoogleFlowAutomation, 'function');

  const previousDocument = globalThis.document;
  const previousWindow = globalThis.window;
  const makeNode = (text, top) => ({
    innerText: text,
    textContent: text,
    getAttribute() {
      return '';
    },
    getBoundingClientRect() {
      return {
        top,
        width: 120,
        height: 24,
      };
    },
  });

  globalThis.window = {
    innerHeight: 720,
    getComputedStyle() {
      return {
        display: 'block',
        visibility: 'visible',
      };
    },
  };
  globalThis.document = {
    body: {
      innerText: 'download Download Created Jun 28, 2026 crop_square 1:1 Uploaded image',
    },
    querySelectorAll() {
      return [
        makeNode('crop_square 1:1 Uploaded image', 240),
        makeNode('Video - 10s crop_9_16 1x', 650),
      ];
    },
  };

  try {
    const automation = new GoogleFlowAutomation({
      page: {
        async evaluate(callback) {
          return callback();
        },
      },
      evidenceWriter: {
        async capture() {
          return {};
        },
      },
      logger: { info() {} },
    });

    assert.deepEqual(await automation._readComposerMode(), {
      composerText: 'Video - 10s crop_9_16 1x',
      imageMode: false,
      videoMode: true,
    });
    await automation._assertVideoComposerMode(50);
  } finally {
    globalThis.document = previousDocument;
    globalThis.window = previousWindow;
  }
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
      ['click', 'video 8s tab'],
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
  assert.equal(options.acceptDownloads, true);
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

test('runGoogleFlowImageToVideo closes job tabs while retaining proxy context', async () => {
  const { runGoogleFlowImageToVideo } = await loadGoogleFlowModule();

  assert.equal(typeof runGoogleFlowImageToVideo, 'function');

  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-retained-context-close-tab-test-'));
  const imagePath = path.join(tempDir, 'product.png');
  const profileDir = path.join(tempDir, 'profile');
  const outputDir = path.join(tempDir, 'output');
  await fs.writeFile(imagePath, 'fake image bytes');

  const pages = [];
  let launchCount = 0;
  let closeCount = 0;

  const context = {
    pages() {
      return [];
    },
    async newPage() {
      const page = createFakePage();
      page.setDefaultTimeout = () => {};
      page.setDefaultNavigationTimeout = () => {};
      let closed = false;
      page.isClosed = () => closed;
      page.close = async () => {
        closed = true;
        page.calls.push(['close']);
      };
      pages.push(page);
      return page;
    },
    once() {},
    async close() {
      closeCount += 1;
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
      prompt: 'first proxy request',
      profileDir,
      outputDir,
      keepOpen: true,
      closePageAfterRun: true,
      waitForCloseSignal: false,
      logger: { info() {} },
      chromiumImpl,
    });

    await runGoogleFlowImageToVideo({
      imagePath,
      prompt: 'second proxy request',
      profileDir,
      outputDir,
      keepOpen: true,
      closePageAfterRun: true,
      waitForCloseSignal: false,
      logger: { info() {} },
      chromiumImpl,
    });

    assert.equal(launchCount, 1);
    assert.equal(closeCount, 0);
    assert.equal(pages.length, 2);
    assert.equal(pages[0].calls.filter(([name]) => name === 'close').length, 1);
    assert.equal(pages[1].calls.filter(([name]) => name === 'close').length, 1);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test('runGoogleFlowImageToVideo opens separate tabs on one profile for concurrent runs', async () => {
  const { runGoogleFlowImageToVideo } = await loadGoogleFlowModule();

  assert.equal(typeof runGoogleFlowImageToVideo, 'function');

  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-concurrent-tabs-test-'));
  const imagePath = path.join(tempDir, 'product.png');
  const profileDir = path.join(tempDir, 'profile');
  const outputDir = path.join(tempDir, 'output');
  await fs.writeFile(imagePath, 'fake image bytes');

  const pages = [];
  let launchCount = 0;
  let newPageCount = 0;
  let closeCount = 0;

  const context = {
    pages() {
      return [];
    },
    async newPage() {
      newPageCount += 1;
      const page = createFakePage();
      page.setDefaultTimeout = () => {};
      page.setDefaultNavigationTimeout = () => {};
      let closed = false;
      page.isClosed = () => closed;
      page.close = async () => {
        closed = true;
        page.calls.push(['close']);
      };
      pages.push(page);
      return page;
    },
    once() {},
    async close() {
      closeCount += 1;
    },
  };
  const chromiumImpl = {
    async launchPersistentContext() {
      launchCount += 1;
      await new Promise((resolve) => setTimeout(resolve, 25));
      return context;
    },
  };

  try {
    const first = runGoogleFlowImageToVideo({
      imagePath,
      prompt: 'first concurrent request',
      profileDir,
      outputDir,
      logger: { info() {} },
      chromiumImpl,
    });
    const second = runGoogleFlowImageToVideo({
      imagePath,
      prompt: 'second concurrent request',
      profileDir,
      outputDir,
      logger: { info() {} },
      chromiumImpl,
    });

    await Promise.all([first, second]);

    assert.equal(launchCount, 1);
    assert.equal(newPageCount, 2);
    assert.equal(pages.length, 2);
    assert.notEqual(pages[0], pages[1]);
    assert.equal(closeCount, 1);
    assert.equal(pages[0].calls.filter(([name]) => name === 'goto').length, 1);
    assert.equal(pages[1].calls.filter(([name]) => name === 'goto').length, 1);
    assert.equal(pages[0].calls.filter(([name]) => name === 'close').length, 1);
    assert.equal(pages[1].calls.filter(([name]) => name === 'close').length, 1);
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
    /Generation failed: Audio generation failed/,
  );
});

test('GoogleFlowAutomation surfaces Flow policy violation failures without waiting for timeout', async () => {
  const { GoogleFlowAutomation } = await loadGoogleFlowModule();

  assert.equal(typeof GoogleFlowAutomation, 'function');

  const automation = new GoogleFlowAutomation({
    page: {
      async waitForFunction() {
        throw new Error('page.waitForFunction: Timeout 100ms exceeded.');
      },
      async evaluate() {
        return 'warning Failed This prompt might violate our policies about generating harmful content. Please try a different prompt or send feedback. Retry Reuse Prompt';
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
    (error) => {
      assert.equal(error.code, 'FLOW_POLICY_VIOLATION');
      assert.match(
        error.message,
        /Generation failed: This prompt might violate our policies about generating harmful content\. Please try a different prompt or send feedback\./,
      );
      return true;
    },
  );
});

test('GoogleFlowAutomation ignores bare failed gallery text without an explicit provider message', async () => {
  const { GoogleFlowAutomation } = await loadGoogleFlowModule();

  assert.equal(typeof GoogleFlowAutomation, 'function');

  const automation = new GoogleFlowAutomation({
    page: {
      async evaluate() {
        return 'warning Failed undo Reuse Prompt delete Move to trash download Download Created Jun 28, 2026 Omni Flash Video length: 10s';
      },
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

  assert.equal(await automation._readFlowGenerationFailureMessage(), null);
});

test('GoogleFlowAutomation surfaces a newly failed generation tile after submit', async () => {
  const { GoogleFlowAutomation } = await loadGoogleFlowModule();

  assert.equal(typeof GoogleFlowAutomation, 'function');

  const automation = new GoogleFlowAutomation({
    page: {
      async evaluate(callback) {
        const source = callback.toString();
        if (source.includes('failedGenerationTileProbe')) {
          return 1;
        }
        return 'warning Failed undo Reuse Prompt delete Move to trash download Download Created Jun 28, 2026 Omni Flash Video length: 10s';
      },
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

  assert.equal(await automation._readFlowGenerationFailureMessage({ failedTileBaseline: 0 }), null);
  assert.equal(
    await automation._readFlowGenerationFailureMessage({
      failedTileBaseline: 0,
      detectBareFailedTile: true,
    }),
    'Generation failed. Please try a different prompt.',
  );
});

test('GoogleFlowAutomation surfaces a visible failed tile even when failed tile count is not newer than baseline', async () => {
  const { GoogleFlowAutomation } = await loadGoogleFlowModule();

  assert.equal(typeof GoogleFlowAutomation, 'function');

  const automation = new GoogleFlowAutomation({
    page: {
      async evaluate(callback) {
        const source = callback.toString();
        if (source.includes('failedGenerationTileProbe')) {
          return 1;
        }
        return 'warning Failed undo Reuse Prompt delete_forever Delete play_circle Product prompt text download Download';
      },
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

  assert.equal(
    await automation._readFlowGenerationFailureMessage({
      failedTileBaseline: 1,
      detectBareFailedTile: true,
    }),
    'Generation failed. Please try a different prompt.',
  );
});

test('GoogleFlowAutomation waits before treating a bare failed tile as final', async () => {
  const { GoogleFlowAutomation } = await loadGoogleFlowModule();

  assert.equal(typeof GoogleFlowAutomation, 'function');

  let now = 0;
  const originalNow = Date.now;
  Date.now = () => now;

  const automation = new GoogleFlowAutomation({
    page: {
      async evaluate(callback) {
        const source = callback.toString();
        if (source.includes('failedGenerationTileProbe')) {
          return 1;
        }
        return 'warning Failed undo Reuse Prompt delete Move to trash';
      },
      async waitForTimeout(timeoutMs) {
        now += timeoutMs;
      },
    },
    evidenceWriter: {
      async capture() {
        return {};
      },
    },
    logger: { info() {} },
  });

  try {
    await assert.rejects(
      () => automation._waitForFlowGenerationFailure(5000, () => false, {
        failedTileBaseline: 0,
        bareFailedTileGraceMs: 2500,
      }),
      /Generation failed\. Please try a different prompt\./,
    );
    assert.equal(now, 3000);
  } finally {
    Date.now = originalNow;
  }
});

test('GoogleFlowAutomation recovers when uploaded media opens in the detail view', async () => {
  const { GoogleFlowAutomation } = await loadGoogleFlowModule();

  assert.equal(typeof GoogleFlowAutomation, 'function');

  const page = createFakePage();
  const calls = page.calls;
  const originalEvaluate = page.evaluate.bind(page);
  page.evaluate = async (callback, expectedName) => {
    const source = callback.toString();
    if (source.includes('uploadedMediaDetailViewProbe')) {
      assert.equal(expectedName, 'product.jpg');
      return true;
    }
    return originalEvaluate(callback, expectedName);
  };
  const originalGetByRole = page.getByRole.bind(page);
  page.getByRole = (role, options = {}) => {
    const name = options.name?.toString?.() ?? String(options.name);
    if (role === 'button' && name === '/^Done$/i') {
      return createFakeLocator({ label: 'detail done', calls });
    }
    if (role === 'option' && name === '/product\\.jpg/i') {
      return createFakeLocator({ label: 'uploaded product option', calls });
    }
    return originalGetByRole(role, options);
  };
  const automation = new GoogleFlowAutomation({
    page,
    evidenceWriter: {
      async capture() {
        return {};
      },
    },
    logger: { info() {} },
  });

  const recovered = await automation._recoverFromUploadedMediaDetailView('C:/tmp/product.jpg', 1000);

  assert.equal(recovered, true);
  assert.deepEqual(
    calls.filter(([name]) => name === 'click'),
    [
      ['click', 'detail done'],
      ['click', 'simple settings'],
      ['click', 'video tab'],
      ['click', 'ingredients tab'],
      ['click', '9:16 tab'],
      ['click', '1x tab'],
      ['click', 'model dropdown'],
      ['click', 'veo fast model'],
      ['click', '8s tab'],
      ['click', 'uploaded product option'],
    ],
  );
});

test('GoogleFlowAutomation refuses to click Create twice if submit does not start', async () => {
  const { GoogleFlowAutomation } = await loadGoogleFlowModule();

  assert.equal(typeof GoogleFlowAutomation, 'function');

  const calls = [];
  let composerChecks = 0;
  const page = {
    async waitForTimeout(timeoutMs) {
      calls.push(['waitForTimeout', timeoutMs]);
    },
    async evaluate(callback, arg) {
      const source = callback.toString();
      if (source.includes('includes(needle)')) {
        assert.equal(arg, 'Prompt must be provided');
        return false;
      }
      if (source.includes('Search assets|Upload media')) {
        return true;
      }
      if (source.includes('candidate.node.click()') && source.includes('arrow_forward')) {
        calls.push(['domClick']);
        return false;
      }
      if (source.includes('hasPrompt') && source.includes('Clear prompt')) {
        composerChecks += 1;
        return composerChecks === 1;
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
      if (role === 'button' && name === '/^(?:arrow_forward|Create|arrow_forward Create)$/i') {
        return createFakeLocator({ label: 'composer create', calls });
      }
      return createFakeLocator({ label: `role:${role}:${name}`, calls, count: 0, visible: false });
    },
  };
  const automation = new GoogleFlowAutomation({
    page,
    evidenceWriter: {
      async capture() {
        return {};
      },
    },
    logger: { info() {} },
  });

  await assert.rejects(
    () => automation._submitCreate(30_000),
    /Flow Create click did not start generation; composer is still ready to submit/,
  );

  assert.equal(composerChecks, 1);
  assert.equal(calls.some(([name]) => name === 'domClick'), false);
  assert.deepEqual(
    calls.filter(([name]) => name === 'waitForTimeout'),
    [
      ['waitForTimeout', 500],
      ['waitForTimeout', 5000],
    ],
  );
  assert.deepEqual(
    calls.filter(([name]) => ['press', 'click'].includes(name)),
    [
      ['press', 'Escape'],
      ['click', 'composer create'],
    ],
  );
});

test('GoogleFlowAutomation opens a ready generated video tile before collecting sources', async () => {
  const { GoogleFlowAutomation } = await loadGoogleFlowModule();

  assert.equal(typeof GoogleFlowAutomation, 'function');

  const calls = [];
  let hasVideoSource = false;
  const automation = new GoogleFlowAutomation({
    page: {
      async evaluate(callback) {
        const source = callback.toString();
        if (source.includes('document.querySelectorAll(videoSelector)')) {
          return hasVideoSource;
        }
        if (source.includes('button, [role="button"]')) {
          return { x: 192.5, y: 276 };
        }
        return false;
      },
      mouse: {
        async click(x, y) {
          calls.push(['click', x, y]);
          hasVideoSource = true;
        },
      },
      async waitForFunction() {
        calls.push(['waitForFunction']);
      },
      async waitForTimeout(timeoutMs) {
        calls.push(['waitForTimeout', timeoutMs]);
      },
    },
    evidenceWriter: {
      async capture() {
        return {};
      },
    },
    logger: { info() {} },
  });

  const opened = await automation._openGeneratedVideoIfNeeded(12345);

  assert.equal(opened, true);
  assert.deepEqual(calls, [
    ['click', 192.5, 276],
    ['waitForFunction'],
    ['waitForTimeout', 1000],
  ]);
});

test('GoogleFlowAutomation reloads a completed project to hydrate its direct MP4 source', async () => {
  const { GoogleFlowAutomation } = await loadGoogleFlowModule();

  assert.equal(typeof GoogleFlowAutomation, 'function');

  const calls = [];
  let hydrated = false;
  const automation = new GoogleFlowAutomation({
    page: {
      url() {
        return 'https://labs.google/fx/tools/flow/project/project-id';
      },
      async waitForFunction(_callback, _arg, options) {
        calls.push(['waitForFunction', options.timeout]);
        if (!hydrated) {
          throw new Error('video source not hydrated');
        }
      },
      async reload(options) {
        calls.push(['reload', options.waitUntil]);
        hydrated = true;
      },
    },
    evidenceWriter: {
      async capture() {
        return {};
      },
    },
    logger: { info() {} },
  });
  automation._collectVideoSources = async () => (hydrated
    ? [{
        kind: 'video',
        index: 0,
        src: 'https://labs.google/fx/api/trpc/media.getMediaUrlRedirect?name=direct-mp4',
        currentSrc: null,
      }]
    : [{ kind: 'img', index: 0, src: 'https://labs.google/thumbnail' }]);
  automation._openGeneratedVideoIfNeeded = async () => {
    calls.push(['openGeneratedVideo']);
    return false;
  };

  const sources = await automation._resolveDirectGeneratedVideoSources(30_000);

  assert.equal(sources.length, 1);
  assert.equal(sources[0].kind, 'video');
  assert.match(sources[0].src, /media\.getMediaUrlRedirect/);
  assert.deepEqual(calls, [
    ['waitForFunction', 5000],
    ['reload', 'domcontentloaded'],
    ['waitForFunction', 30000],
  ]);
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

test('GoogleFlowAutomation downloads only one video source per Flow API job', async () => {
  const { GoogleFlowAutomation } = await loadGoogleFlowModule();

  assert.equal(typeof GoogleFlowAutomation, 'function');

  const requestedUrls = [];
  const automation = new GoogleFlowAutomation({
    page: {
      context: () => ({
        request: {
          async get(url) {
            requestedUrls.push(url);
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
                return Buffer.from(`bytes:${url}`);
              },
            };
          },
        },
      }),
    },
    evidenceWriter: {
      async writeBinaryArtifact(fileName, data) {
        return `C:/evidence/${fileName}:${data.length}`;
      },
    },
    logger: { info() {} },
  });

  const downloads = await automation._downloadGeneratedVideos([
    { kind: 'video', index: 0, currentSrc: 'blob:https://labs.google/new-video' },
    { kind: 'video', index: 1, currentSrc: 'blob:https://labs.google/old-gallery-video' },
  ]);

  assert.deepEqual(requestedUrls, ['blob:https://labs.google/new-video']);
  assert.equal(downloads.length, 1);
  assert.equal(downloads[0].sourceIndex, 0);
});

test('GoogleFlowAutomation rejects ZIP bytes returned by a supposed direct video URL', async () => {
  const { GoogleFlowAutomation } = await loadGoogleFlowModule();

  assert.equal(typeof GoogleFlowAutomation, 'function');

  const automation = new GoogleFlowAutomation({
    page: {
      context: () => ({
        request: {
          async get() {
            return {
              ok: () => true,
              status: () => 200,
              headers: () => ({ 'content-type': 'application/zip' }),
              body: async () => Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00]),
            };
          },
        },
      }),
    },
    evidenceWriter: {
      async writeBinaryArtifact() {
        throw new Error('ZIP bytes must not be written as a video artifact');
      },
    },
    logger: { info() {} },
  });

  await assert.rejects(
    () => automation._downloadGeneratedVideos([{
      kind: 'video',
      index: 0,
      src: 'https://labs.google/fx/api/trpc/media.getMediaUrlRedirect?name=zip',
    }]),
    /direct URL returned a ZIP bundle/,
  );
});

test('GoogleFlowAutomation downloads the selected video from the Flow UI when no video src is exposed', async () => {
  const { GoogleFlowAutomation } = await loadGoogleFlowModule();

  assert.equal(typeof GoogleFlowAutomation, 'function');

  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-ui-download-test-'));
  const downloadedPath = path.join(tempDir, 'flow-download.mp4');
  await fs.writeFile(downloadedPath, Buffer.from('fake ui video'));

  const clicks = [];
  const written = [];
  const automation = new GoogleFlowAutomation({
    page: {
      async evaluate(callback) {
        const source = callback.toString();
        if (source.includes('download')) {
          return { x: 890, y: 94 };
        }
        return null;
      },
      mouse: {
        async click(x, y) {
          clicks.push([x, y]);
        },
      },
      async waitForEvent(eventName) {
        assert.equal(eventName, 'download');
        return {
          url() {
            return 'blob:https://labs.google/generated-video';
          },
          async path() {
            return downloadedPath;
          },
          async suggestedFilename() {
            return 'flow-video.mp4';
          },
        };
      },
    },
    evidenceWriter: {
      async writeBinaryArtifact(fileName, data) {
        written.push({ fileName, data: data.toString() });
        return `C:/evidence/${fileName}`;
      },
    },
    logger: { info() {} },
  });

  try {
    const downloads = await automation._downloadSelectedGeneratedVideoFromUi(1000);

    assert.deepEqual(clicks, [[890, 94]]);
    assert.deepEqual(written, [{ fileName: 'flow-video.mp4', data: 'fake ui video' }]);
    assert.equal(downloads.length, 1);
    assert.equal(downloads[0].filePath, 'C:/evidence/flow-video.mp4');
    assert.equal(downloads[0].sizeBytes, 'fake ui video'.length);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test('GoogleFlowAutomation saves a UI download when the browser exposes no temp path', async () => {
  const { GoogleFlowAutomation } = await loadGoogleFlowModule();

  assert.equal(typeof GoogleFlowAutomation, 'function');

  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-ui-saveas-test-'));
  const clicks = [];
  const automation = new GoogleFlowAutomation({
    page: {
      async evaluate(callback) {
        const source = callback.toString();
        if (source.includes('download')) {
          return { x: 980, y: 38 };
        }
        return null;
      },
      mouse: {
        async click(x, y) {
          clicks.push([x, y]);
        },
      },
      async waitForTimeout() {},
      async waitForEvent(eventName) {
        assert.equal(eventName, 'download');
        return {
          url() {
            return 'blob:https://labs.google/veo-fast-video';
          },
          async path() {
            return null;
          },
          suggestedFilename() {
            return 'veo-fast-video.mp4';
          },
          async saveAs(filePath) {
            await fs.writeFile(filePath, Buffer.from('saved veo video'));
          },
        };
      },
    },
    evidenceWriter: {
      outputDir: tempDir,
      async writeBinaryArtifact() {
        throw new Error('saveAs path should be preferred');
      },
    },
    logger: { info() {} },
  });

  try {
    const downloads = await automation._downloadSelectedGeneratedVideoFromUi(1000);

    assert.deepEqual(clicks, [[980, 38]]);
    assert.equal(downloads.length, 1);
    assert.equal(downloads[0].filePath, path.join(tempDir, 'veo-fast-video.mp4'));
    assert.equal(downloads[0].sizeBytes, 'saved veo video'.length);
    assert.equal(await fs.readFile(downloads[0].filePath, 'utf8'), 'saved veo video');
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test('GoogleFlowAutomation refuses Flow ZIP bundles instead of exposing them as MP4 video', async () => {
  const { GoogleFlowAutomation } = await loadGoogleFlowModule();

  assert.equal(typeof GoogleFlowAutomation, 'function');

  const automation = new GoogleFlowAutomation({
    page: {},
    evidenceWriter: {
      outputDir: 'C:/evidence',
      async capture() {
        return {};
      },
    },
    logger: { info() {} },
  });

  await assert.rejects(
    () => automation._saveUiDownloadArtifact({
      suggestedFilename() {
        return 'download.zip';
      },
    }),
    /ZIP bundle; a direct generated-video MP4 is required/,
  );
});

test('GoogleFlowAutomation recovers a late visible generated video after ready wait timeout', async () => {
  const { GoogleFlowAutomation } = await loadGoogleFlowModule();

  assert.equal(typeof GoogleFlowAutomation, 'function');

  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-timeout-recovery-test-'));
  const downloadedPath = path.join(tempDir, 'late-download.mp4');
  await fs.writeFile(downloadedPath, Buffer.from('late generated video'));

  const clicks = [];
  const written = [];
  let directSourceReady = false;
  const automation = new GoogleFlowAutomation({
    page: {
      async evaluate(callback) {
        const source = callback.toString();
        if (source.includes('document.body?.innerText')) {
          return '';
        }
        if (source.includes('hasVideoDetailDownload')) {
          return true;
        }
        if (source.includes('document.querySelectorAll(videoSelector)')) {
          return false;
        }
        if (source.includes("document.querySelectorAll('video')")) {
          return directSourceReady
            ? [{
                kind: 'video',
                index: 0,
                src: 'https://labs.google/fx/api/trpc/media.getMediaUrlRedirect?name=late-video',
                currentSrc: null,
              }]
            : [];
        }
        if (source.includes('/download/i')) {
          return { x: 890, y: 94 };
        }
        if (source.includes('/play_circle|play/i')) {
          return { x: 192.5, y: 276 };
        }
        return null;
      },
      context() {
        return {
          request: {
            async get(url) {
              assert.match(url, /media\.getMediaUrlRedirect/);
              return {
                ok: () => true,
                status: () => 200,
                headers: () => ({ 'content-type': 'video/mp4' }),
                body: async () => Buffer.from('late generated video'),
              };
            },
          },
        };
      },
      mouse: {
        async click(x, y) {
          clicks.push([x, y]);
        },
      },
      async waitForFunction() {
        directSourceReady = true;
      },
      async waitForTimeout() {},
      async waitForEvent(eventName) {
        assert.equal(eventName, 'download');
        return {
          url() {
            return 'blob:https://labs.google/late-video';
          },
          async path() {
            return downloadedPath;
          },
          async suggestedFilename() {
            return 'late-video.mp4';
          },
        };
      },
    },
    evidenceWriter: {
      async writeBinaryArtifact(fileName, data) {
        written.push({ fileName, data: data.toString() });
        return `C:/evidence/${fileName}`;
      },
    },
    logger: { info() {} },
  });

  try {
    const recovered = await automation._recoverGeneratedVideoAfterReadyTimeout(
      new Error('page.waitForFunction: Timeout 900000ms exceeded.'),
      1000,
      { failedTileBaseline: 0 },
    );

    assert.deepEqual(clicks, []);
    assert.deepEqual(written, [{ fileName: 'generated-video-1.mp4', data: 'late generated video' }]);
    assert.equal(recovered.downloadedVideos.length, 1);
    assert.equal(recovered.downloadedVideos[0].filePath, 'C:/evidence/generated-video-1.mp4');
    assert.equal(recovered.downloadedVideos[0].sizeBytes, 'late generated video'.length);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test('GoogleFlowAutomation recovers when timeout lands on generated video editor detail', async () => {
  const { GoogleFlowAutomation } = await loadGoogleFlowModule();

  assert.equal(typeof GoogleFlowAutomation, 'function');

  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-editor-download-test-'));
  const downloadedPath = path.join(tempDir, 'editor-download.mp4');
  await fs.writeFile(downloadedPath, Buffer.from('editor generated video'));

  const clicks = [];
  const written = [];
  const automation = new GoogleFlowAutomation({
    page: {
      async evaluate(callback) {
        const source = callback.toString();
        if (source.includes('generatedVideoDetailDownloadProbe')) {
          return true;
        }
        if (source.includes('document.body?.innerText ||')) {
          return '';
        }
        if (source.includes('hasVideoDetailDownload')) {
          return true;
        }
        if (source.includes('document.querySelectorAll(videoSelector)')) {
          return false;
        }
        if (source.includes("document.querySelectorAll('video')")) {
          return [{
            kind: 'video',
            index: 0,
            src: 'https://labs.google/fx/api/trpc/media.getMediaUrlRedirect?name=editor-video',
            currentSrc: null,
          }];
        }
        if (source.includes('/download/i')) {
          return { x: 1022, y: 38 };
        }
        if (source.includes('/play_circle|play/i')) {
          throw new Error('should not try to reopen a tile when already in generated video detail');
        }
        return null;
      },
      context() {
        return {
          request: {
            async get(url) {
              assert.match(url, /media\.getMediaUrlRedirect/);
              return {
                ok: () => true,
                status: () => 200,
                headers: () => ({ 'content-type': 'video/mp4' }),
                body: async () => Buffer.from('editor generated video'),
              };
            },
          },
        };
      },
      mouse: {
        async click(x, y) {
          clicks.push([x, y]);
        },
      },
      async waitForTimeout() {},
      async waitForEvent(eventName) {
        assert.equal(eventName, 'download');
        return {
          url() {
            return 'blob:https://labs.google/editor-video';
          },
          async path() {
            return downloadedPath;
          },
          async suggestedFilename() {
            return 'editor-video.mp4';
          },
        };
      },
    },
    evidenceWriter: {
      async writeBinaryArtifact(fileName, data) {
        written.push({ fileName, data: data.toString() });
        return `C:/evidence/${fileName}`;
      },
    },
    logger: { info() {} },
  });

  try {
    const recovered = await automation._recoverGeneratedVideoAfterReadyTimeout(
      new Error('page.waitForFunction: Timeout 900000ms exceeded.'),
      1000,
      { failedTileBaseline: 0 },
    );

    assert.deepEqual(clicks, []);
    assert.deepEqual(written, [{ fileName: 'generated-video-1.mp4', data: 'editor generated video' }]);
    assert.equal(recovered.downloadedVideos.length, 1);
    assert.equal(recovered.downloadedVideos[0].filePath, 'C:/evidence/generated-video-1.mp4');
    assert.equal(recovered.downloadedVideos[0].sizeBytes, 'editor generated video'.length);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test('GoogleFlowAutomation treats the video detail toolbar download as a downloadable output', async () => {
  const { GoogleFlowAutomation } = await loadGoogleFlowModule();

  assert.equal(typeof GoogleFlowAutomation, 'function');

  let checks = 0;
  let waits = 0;
  const automation = new GoogleFlowAutomation({
    page: {
      async evaluate(callback) {
        const source = callback.toString();
        if (source.includes('hasVideoDetailDownload')) {
          checks += 1;
          return checks >= 2;
        }
        return false;
      },
      async waitForTimeout(timeoutMs) {
        waits += timeoutMs;
      },
    },
    evidenceWriter: {
      async capture() {
        return {};
      },
    },
    logger: { info() {} },
  });

  const ready = await automation._waitForDownloadableGeneratedVideo(5000);

  assert.equal(ready, true);
  assert.equal(checks, 2);
  assert.equal(waits, 1000);
});

test('GoogleFlowAutomation treats generated video detail as ready despite stale processing text', async () => {
  const { GoogleFlowAutomation } = await loadGoogleFlowModule();

  assert.equal(typeof GoogleFlowAutomation, 'function');

  const previousDocument = globalThis.document;
  const previousWindow = globalThis.window;
  const previousHtmlMediaElement = globalThis.HTMLMediaElement;
  const rect = ({ left, top, width, height }) => ({
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
  });
  const makeNode = ({ tagName = 'BUTTON', text = '', box }) => ({
    tagName,
    innerText: text,
    textContent: text,
    getAttribute() {
      return '';
    },
    getBoundingClientRect() {
      return box;
    },
  });

  const video = makeNode({
    tagName: 'VIDEO',
    box: rect({ left: 422, top: 92, width: 144, height: 256 }),
  });
  video.currentSrc = '';
  video.src = '';
  video.readyState = 0;

  const downloadButton = makeNode({
    text: 'download Download',
    box: rect({ left: 1008, top: 24, width: 28, height: 28 }),
  });

  globalThis.window = {
    innerWidth: 1280,
    innerHeight: 720,
  };
  globalThis.HTMLMediaElement = {
    HAVE_CURRENT_DATA: 2,
  };
  globalThis.document = {
    body: {
      innerText: 'creating Hide history Done Save Frame',
    },
    querySelectorAll(selector) {
      if (selector === 'video') {
        return [video];
      }
      if (selector === 'button, [role="button"]') {
        return [downloadButton];
      }
      return [];
    },
  };

  try {
    const automation = new GoogleFlowAutomation({
      page: {
        async waitForFunction(callback, arg) {
          const ready = callback(arg);
          assert.equal(ready, true);
        },
        async evaluate() {
          return '';
        },
        async waitForTimeout() {},
      },
      evidenceWriter: {
        async capture() {
          return {};
        },
      },
      logger: { info() {} },
    });

    await automation._waitForVideoReady(1000, 0, { failedTileBaseline: 0 });
  } finally {
    globalThis.document = previousDocument;
    globalThis.window = previousWindow;
    globalThis.HTMLMediaElement = previousHtmlMediaElement;
  }
});
