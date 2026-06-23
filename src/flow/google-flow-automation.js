import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import config from '../config.js';
import { FlowEvidenceWriter } from './evidence-writer.js';

export const GOOGLE_FLOW_URL = 'https://labs.google/fx/tools/flow';

export const flowSelectors = {
  uploadInput: 'input[type="file"][accept*="image"]',
  promptEditor: '[contenteditable="true"][role="textbox"], [contenteditable="true"].ProseMirror, [contenteditable="true"].tiptap',
  video: 'video',
};

export const defaultSimpleVideoSettings = {
  sourceMode: 'Ingredients',
  ratio: '9:16',
  count: '1x',
  model: 'Veo 3.1 - Fast',
};

const retainedFlowContexts = new Map();

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function formatRunTimestamp(date = new Date()) {
  const year = String(date.getFullYear()).slice(-2);
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  const seconds = String(date.getSeconds()).padStart(2, '0');
  return `${year}${month}${day}-${hours}${minutes}${seconds}`;
}

function toPositiveInteger(value, fallback) {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function createNoopLogger() {
  return {
    info() {},
    warn() {},
    debug() {},
    error() {},
  };
}

function elementActionTimeout(timeoutMs) {
  return Math.min(
    toPositiveInteger(timeoutMs, config.ELEMENT_WAIT_TIMEOUT),
    config.ELEMENT_WAIT_TIMEOUT,
  );
}

function profileContextKey(profileDir) {
  const resolved = path.resolve(profileDir);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function getRetainedFlowContext(profileDir) {
  return retainedFlowContexts.get(profileContextKey(profileDir)) || null;
}

function retainFlowContext(context, profileDir) {
  const key = profileContextKey(profileDir);
  retainedFlowContexts.set(key, context);
  context.once?.('close', () => {
    if (retainedFlowContexts.get(key) === context) {
      retainedFlowContexts.delete(key);
    }
  });
}

function releaseFlowContext(context, profileDir) {
  const key = profileContextKey(profileDir);
  if (retainedFlowContexts.get(key) === context) {
    retainedFlowContexts.delete(key);
  }
}

async function getReusableFlowPage(context) {
  const existingPage = context.pages()
    .find((candidate) => !candidate.isClosed?.());
  return existingPage || await context.newPage();
}

export function buildDefaultFlowProfileDir(profileName = 'default') {
  const safeName = String(profileName || 'default').replace(/[^a-z0-9._-]+/gi, '-');
  return path.join(config.PROFILES_DIR, `google-flow-${safeName}-chrome`);
}

export function buildFlowLaunchOptions({
  viewport = config.VIEWPORT,
  args = [],
} = {}) {
  return {
    channel: 'chrome',
    headless: false,
    viewport,
    args: [
      '--disable-blink-features=AutomationControlled',
      ...args,
    ],
  };
}

async function locatorCount(locator) {
  try {
    return await locator.count();
  } catch {
    return 0;
  }
}

async function locatorCandidates(locator, { fromEnd = false } = {}) {
  const count = await locatorCount(locator);
  if (count === 0) {
    return [];
  }

  if (count === 1 || typeof locator.all !== 'function') {
    return [locator];
  }

  const all = await locator.all();
  return fromEnd ? all.reverse() : all;
}

async function isVisible(locator) {
  return locator.isVisible ? locator.isVisible().catch(() => false) : true;
}

async function isEnabled(locator) {
  if (locator.isDisabled && await locator.isDisabled().catch(() => false)) {
    return false;
  }

  return locator.isEnabled ? locator.isEnabled().catch(() => true) : true;
}

async function clickVisibleEnabled(locator, { fromEnd = false, timeoutMs = config.ELEMENT_WAIT_TIMEOUT } = {}) {
  const candidates = await locatorCandidates(locator, { fromEnd });

  for (const candidate of candidates) {
    if (!await isVisible(candidate) || !await isEnabled(candidate)) {
      continue;
    }

    try {
      await candidate.click({ timeout: timeoutMs });
      return true;
    } catch {
      // Flow often detaches transient menu/panel buttons while they are being clicked.
      // Treat that as a missed optional candidate and let the caller try the next path.
    }
  }

  return false;
}

async function waitForVisible(locator, timeoutMs) {
  if (locator.waitFor) {
    await locator.waitFor({
      state: 'visible',
      timeout: timeoutMs,
    });
    return;
  }

  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    if (await locatorCount(locator) > 0 && await isVisible(locator)) {
      return;
    }
    await sleep(250);
  }

  throw new Error('Timed out waiting for visible locator');
}

export class GoogleFlowAutomation {
  constructor({
    page,
    evidenceWriter,
    logger = createNoopLogger(),
    now = () => new Date(),
  }) {
    this.page = page;
    this.evidenceWriter = evidenceWriter;
    this.logger = logger;
    this.now = now;
    this.evidence = [];
  }

  async runImageToVideo({
    imagePath,
    prompt,
    flowUrl = GOOGLE_FLOW_URL,
    timeoutMs = config.VIDEO_GENERATION_TIMEOUT,
    authWaitMs = 10 * 60 * 1000,
    simpleVideoSettings = defaultSimpleVideoSettings,
  }) {
    if (!imagePath) {
      throw new Error('imagePath is required');
    }
    if (!prompt || !String(prompt).trim()) {
      throw new Error('prompt is required');
    }

    await this.page.goto(flowUrl, {
      waitUntil: 'domcontentloaded',
      timeout: config.PAGE_LOAD_TIMEOUT,
    });
    await this._waitForLoadSettled();
    await this._waitForFlowReady(authWaitMs);
    await this._capture('01-flow-home');

    await this._createProjectIfPossible(timeoutMs);
    await this._capture('02-project-opened');

    await this._disableAgentMode(timeoutMs);
    await this._closeAgentPanelIfOpen(timeoutMs);
    await this._capture('03-agent-disabled');

    await this._selectSimpleVideoMode(simpleVideoSettings, timeoutMs);
    await this._closeAgentPanelIfOpen(timeoutMs);
    await this._capture('04-simple-video-mode');

    await this._uploadSourceImage(imagePath, timeoutMs);
    await this._capture('05-image-uploaded');

    await this._setPrompt(prompt, timeoutMs);
    await this._capture('06-prompt-ready');

    const readyMediaBaseline = await this._countReadyMediaTiles();
    await this._submitCreate(timeoutMs);
    await this._capture('07-submitted');

    await this._waitForVideoReady(timeoutMs, readyMediaBaseline);
    const videoSources = await this._collectVideoSources();
    if (videoSources.length === 0) {
      throw new Error('Video generation completed wait, but no video source was found');
    }
    const downloadedVideos = await this._downloadGeneratedVideos(videoSources);
    await this._capture('08-video-ready');

    const result = {
      status: 'completed',
      createdAt: this.now().toISOString(),
      flowUrl,
      projectUrl: typeof this.page.url === 'function' ? this.page.url() : null,
      pageTitle: typeof this.page.title === 'function' ? await this.page.title().catch(() => null) : null,
      sourceImagePath: imagePath,
      sourceImageName: path.basename(imagePath),
      promptCharacters: String(prompt).length,
      simpleVideoSettings,
      videoSources,
      downloadedVideos,
      evidence: this.evidence,
    };
    result.resultPath = await this.evidenceWriter.writeResult(result);
    return result;
  }

  async _waitForLoadSettled() {
    if (!this.page.waitForLoadState) {
      return;
    }

    await this.page.waitForLoadState('domcontentloaded').catch(() => null);
  }

  async _waitForFlowReady(timeoutMs) {
    const startedAt = Date.now();
    while (Date.now() - startedAt < timeoutMs) {
      const ready = await Promise.all([
        locatorCount(this.page.getByRole('button', { name: /New project/i })),
        locatorCount(this.page.getByRole('button', { name: /Add Media/i })),
        locatorCount(this.page.getByRole('button', { name: /^add_2 Create$/i })),
        locatorCount(this.page.locator(flowSelectors.promptEditor)),
      ]);

      if (ready.some((count) => count > 0)) {
        return;
      }

      await this.page.waitForTimeout?.(1000);
    }

    throw new Error(
      'AUTH_REQUIRED: Google Flow did not become ready. Complete Google login in the headed browser and rerun the command.',
    );
  }

  async _createProjectIfPossible(timeoutMs) {
    const newProject = this.page.getByRole('button', { name: /New project/i });
    const clicked = await clickVisibleEnabled(newProject, { timeoutMs });
    if (clicked) {
      await this._waitForProjectEditorReady(timeoutMs);
      return;
    }

    if (await locatorCount(this.page.getByRole('button', { name: /Add Media/i })) > 0) {
      return;
    }
    if (await locatorCount(this.page.getByRole('button', { name: /^add_2 Create$/i })) > 0) {
      return;
    }
    if (await locatorCount(this.page.locator(flowSelectors.promptEditor)) > 0) {
      return;
    }

    throw new Error('New project button not found and no Flow project editor is open');
  }

  async _waitForProjectEditorReady(timeoutMs) {
    const startedAt = Date.now();
    while (Date.now() - startedAt < timeoutMs) {
      const loading = await this._pageTextIncludes('Loading');
      const readyCounts = await Promise.all([
        locatorCount(this.page.getByRole('button', { name: /Add Media/i })),
        locatorCount(this.page.getByRole('button', { name: /^add_2 Create$/i })),
        locatorCount(this.page.locator(flowSelectors.promptEditor)),
      ]);

      if (!loading && readyCounts.some((count) => count > 0)) {
        await this.page.waitForTimeout?.(500);
        return;
      }

      await this.page.waitForTimeout?.(500);
    }

    throw new Error('Flow project editor did not finish loading');
  }

  async _disableAgentMode(timeoutMs) {
    const actionTimeout = Math.min(elementActionTimeout(timeoutMs), 3000);
    if (await this._agentPanelVisible()) {
      await this._closeAgentPanelIfOpen(timeoutMs);
    }

    const agentToggle = this.page.getByRole('button', { name: /^Agent$/i });
    const candidates = await locatorCandidates(agentToggle);
    if (candidates.length === 0) {
      return false;
    }
    const activeAgentToggleVisible = await this._activeAgentToggleVisible();

    for (const candidate of candidates) {
      if (!await isVisible(candidate)) {
        continue;
      }

      const ariaPressed = candidate.getAttribute
        ? await candidate.getAttribute('aria-pressed').catch(() => null)
        : null;
      const pressed = ariaPressed === 'true' || activeAgentToggleVisible;
      if (pressed) {
        try {
          await candidate.click({ timeout: actionTimeout });
        } catch {
          try {
            await candidate.click({ timeout: actionTimeout, force: true });
          } catch {
            return false;
          }
        }
        await this.page.waitForTimeout?.(500);
        return true;
      }
    }

    return false;
  }

  async _activeAgentToggleVisible() {
    return this.page.evaluate(() => {
      function rgbBrightness(value) {
        const match = String(value || '').match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/i);
        if (!match) {
          return null;
        }
        const [, red, green, blue] = match.map(Number);
        return (red * 299 + green * 587 + blue * 114) / 1000;
      }

      const buttons = [...document.querySelectorAll('button')].reverse();
      const agentButton = buttons.find((button) => {
        const text = (button.innerText || button.textContent || '').replace(/\s+/g, ' ').trim();
        const rect = button.getBoundingClientRect();
        return text === 'Agent' && rect.width > 0 && rect.height > 0;
      });
      if (!agentButton) {
        return false;
      }

      if (
        agentButton.getAttribute('aria-pressed') === 'true'
        || agentButton.getAttribute('aria-selected') === 'true'
      ) {
        return true;
      }

      const style = window.getComputedStyle(agentButton);
      const background = rgbBrightness(style.backgroundColor);
      const foreground = rgbBrightness(style.color);
      return background !== null
        && foreground !== null
        && background > 180
        && foreground < 120;
    }).catch(() => false);
  }

  async _closeAgentPanelIfOpen(timeoutMs) {
    const actionTimeout = Math.min(elementActionTimeout(timeoutMs), 3000);
    const closeButtons = [
      this.page.getByRole('button', { name: /^Close$/i }),
      this.page.getByRole('button', { name: /close/i }),
      this.page.getByRole('button', { name: /^\u00d7$/i }),
    ];

    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (!await this._agentPanelVisible()) {
        return true;
      }

      for (const locator of closeButtons) {
        if (await clickVisibleEnabled(locator, { fromEnd: true, timeoutMs: actionTimeout })) {
          await this.page.waitForTimeout?.(300);
          if (!await this._agentPanelVisible()) {
            return true;
          }
        }
      }

      if (await this._clickAgentPanelCloseByDom()) {
        await this.page.waitForTimeout?.(300);
        if (!await this._agentPanelVisible()) {
          return true;
        }
      }

      await this.page.keyboard?.press?.('Escape').catch(() => null);
      await this.page.waitForTimeout?.(300);
    }

    return !await this._agentPanelVisible();
  }

  async _agentPanelVisible() {
    return this.page.evaluate(() => {
      const bodyText = document.body?.innerText || '';
      return bodyText.includes('Untitled session')
        || bodyText.includes('What would you like to do?');
    }).catch(() => false);
  }

  async _clickAgentPanelCloseByDom() {
    const target = await this.page.evaluate(() => {
      const buttons = [...document.querySelectorAll('button')];
      const candidate = buttons.find((button) => {
        const text = (button.innerText || button.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase();
        const rect = button.getBoundingClientRect();
        const isRightPanelButton = rect.width > 0
          && rect.height > 0
          && rect.left > window.innerWidth * 0.65;
        return isRightPanelButton && (text === 'close' || text === 'close close' || text.endsWith(' close'));
      });

      if (!candidate) {
        return null;
      }

      const rect = candidate.getBoundingClientRect();
      return {
        x: rect.left + rect.width / 2,
        y: rect.top + rect.height / 2,
      };
    }).catch(() => false);

    if (!target || !Number.isFinite(target.x) || !Number.isFinite(target.y)) {
      return false;
    }

    if (this.page.mouse?.click) {
      await this.page.mouse.click(target.x, target.y);
      return true;
    }

    return this.page.evaluate(({ x, y }) => {
      const element = document.elementFromPoint(x, y);
      if (!element) {
        return false;
      }
      element.click();
      return true;
    }, target).catch(() => false);
  }

  async _closeAgentPanelIfOpenLegacy(timeoutMs) {
    const actionTimeout = Math.min(elementActionTimeout(timeoutMs), 3000);
    const closeButtons = [
      this.page.getByRole('button', { name: /close/i }),
      this.page.getByRole('button', { name: /^\u00d7$/i }),
      this.page.getByRole('button', { name: /^×$/i }),
    ];

    for (const locator of closeButtons) {
      if (await clickVisibleEnabled(locator, { fromEnd: true, timeoutMs: actionTimeout })) {
        await this.page.waitForTimeout?.(300);
        return true;
      }
    }

    await this.page.keyboard?.press?.('Escape').catch(() => null);
    await this.page.waitForTimeout?.(300);
    return false;
  }

  async _selectSimpleVideoMode(settings = defaultSimpleVideoSettings, timeoutMs) {
    const actionTimeout = elementActionTimeout(timeoutMs);
    const merged = {
      ...defaultSimpleVideoSettings,
      ...(settings || {}),
    };

    const settingsButton = this.page.getByRole('button', { name: /(Nano Banana|Video|Veo|Omni|Settings)/i });
    await this._clickRequired(
      settingsButton,
      'Simple generation settings button not found',
      timeoutMs,
    );
    await this.page.waitForTimeout?.(500);

    const selectedLegacyVideoTab = await this._clickOptional(
      this.page.getByRole('tab', { name: /Video/i }),
      Math.min(actionTimeout, 3000),
    );
    const currentSettingsPanel = !selectedLegacyVideoTab
      && await this._pageTextIncludes('Video generation default');
    if (!selectedLegacyVideoTab && !currentSettingsPanel) {
      throw new Error('Video tab not found in simple generation settings');
    }

    if (merged.sourceMode && selectedLegacyVideoTab) {
      await this._clickRequired(
        this.page.getByRole('tab', { name: new RegExp(escapeRegExp(merged.sourceMode), 'i') }),
        `Source mode "${merged.sourceMode}" not found`,
        actionTimeout,
      );
    }

    if (merged.ratio) {
      await this._clickRequired(
        this.page.getByRole('tab', { name: new RegExp(escapeRegExp(merged.ratio), 'i') }),
        `Ratio "${merged.ratio}" not found`,
        actionTimeout,
      );
    }

    if (merged.count) {
      await this._clickRequired(
        this.page.getByRole('tab', { name: new RegExp(`^${escapeRegExp(merged.count)}$`, 'i') }),
        `Generation count "${merged.count}" not found`,
        actionTimeout,
      );
    }

    if (merged.model) {
      await this._clickRequired(
        this.page.getByRole('button', { name: /(Omni|Veo 3\.1|Nano Banana).*arrow_drop_down/i }),
        'Model dropdown not found',
        actionTimeout,
      );
      await this.page.waitForTimeout?.(300);
      await this._clickRequired(
        this.page.getByRole('menuitem', { name: new RegExp(escapeRegExp(merged.model), 'i') }),
        `Model "${merged.model}" not found`,
        actionTimeout,
      );
    }

    if (currentSettingsPanel) {
      await this._clickRequired(
        this.page.getByRole('button', { name: /^Save$/i }),
        'Settings save button not found',
        actionTimeout,
      );
    } else {
      await this.page.keyboard?.press?.('Escape').catch(() => null);
    }
    await this.page.waitForTimeout?.(500);
  }

  async _clickOptional(locator, timeoutMs) {
    const startedAt = Date.now();
    const actionTimeout = Math.min(elementActionTimeout(timeoutMs), 3000);

    while (Date.now() - startedAt < timeoutMs) {
      if (await clickVisibleEnabled(locator, { fromEnd: true, timeoutMs: actionTimeout })) {
        return true;
      }
      await this.page.waitForTimeout?.(250);
    }

    return false;
  }

  async _clickRequired(locator, message, timeoutMs) {
    const startedAt = Date.now();
    const actionTimeout = Math.min(elementActionTimeout(timeoutMs), 3000);

    while (Date.now() - startedAt < timeoutMs) {
      if (await clickVisibleEnabled(locator, { fromEnd: true, timeoutMs: actionTimeout })) {
        return;
      }
      await this.page.waitForTimeout?.(250);
    }

    throw new Error(message);
  }

  async _uploadSourceImage(imagePath, timeoutMs) {
    const actionTimeout = elementActionTimeout(timeoutMs);
    const mainComposerCreate = this.page.getByRole('button', { name: /^add_2 Create$/i });
    if (!await clickVisibleEnabled(mainComposerCreate, { fromEnd: false, timeoutMs: actionTimeout })) {
      throw new Error('Composer Create/Add button not found');
    }
    await this.page.waitForTimeout?.(500);

    let fileChooser = null;
    const fileChooserPromise = this.page.waitForEvent
      ? this.page.waitForEvent('filechooser', { timeout: Math.min(timeoutMs, 5000) }).catch(() => null)
      : Promise.resolve(null);
    const clickedUpload = await clickVisibleEnabled(
      this.page.getByRole('button', { name: /Upload media/i }),
      { timeoutMs: actionTimeout },
    ) || await clickVisibleEnabled(
      this.page.getByRole('menuitem', { name: /Upload media/i }),
      { timeoutMs: actionTimeout },
    );
    if (clickedUpload) {
      fileChooser = await fileChooserPromise;
    } else {
      await fileChooserPromise;
    }

    if (fileChooser) {
      await fileChooser.setFiles(imagePath);
    } else {
      const uploadInput = this.page.locator(flowSelectors.uploadInput).last();
      await waitForVisible(uploadInput, Math.min(timeoutMs, 10000)).catch(() => null);
      await uploadInput.setInputFiles(imagePath);
    }

    await this.page.waitForTimeout?.(1000);
    let sourceAttached = await this._sourceMediaAttachedToPrompt(Math.min(timeoutMs, 30000));
    if (!sourceAttached) {
      await this._attachUploadedMediaToPrompt(imagePath, timeoutMs);
      sourceAttached = await this._sourceMediaAttachedToPrompt(1000);
    }
    if (sourceAttached) {
      return;
    }

    await this._waitForUploadReady(Math.min(timeoutMs, 30000));
  }

  async _sourceMediaAttachedToPrompt(timeoutMs) {
    const clearPrompt = this.page.getByRole('button', { name: /Clear prompt/i });
    const startedAt = Date.now();

    while (Date.now() - startedAt < timeoutMs) {
      const candidates = await locatorCandidates(clearPrompt);
      for (const candidate of candidates) {
        if (await isVisible(candidate)) {
          return true;
        }
      }

      await this.page.waitForTimeout?.(250);
    }

    return false;
  }

  async _attachUploadedMediaToPrompt(imagePath, timeoutMs) {
    const actionTimeout = elementActionTimeout(timeoutMs);
    const addToPrompt = this.page.getByRole('button', { name: /Add to Prompt/i });
    await waitForVisible(addToPrompt, Math.min(timeoutMs, 30000)).catch(() => null);

    if (await clickVisibleEnabled(addToPrompt, { timeoutMs: actionTimeout })) {
      await this.page.waitForTimeout?.(500);
      return;
    }

    await this._selectUploadedMediaInPicker(imagePath, actionTimeout);
    if (await this._sourceMediaAttachedToPrompt(1000)) {
      return;
    }
    await this._clickRequired(
      addToPrompt,
      'Add to Prompt button not found after image upload',
      actionTimeout,
    );
    await this.page.waitForTimeout?.(500);
  }

  async _selectUploadedMediaInPicker(imagePath, timeoutMs) {
    const fileName = path.basename(imagePath);
    const optionCandidates = [
      this.page.getByRole('option', { name: new RegExp(escapeRegExp(fileName), 'i') }),
      this.page.getByRole('button', { name: new RegExp(escapeRegExp(fileName), 'i') }),
      this.page.getByRole('option', { name: /Image/i }),
      this.page.getByRole('button', { name: /Image/i }),
    ];

    for (const locator of optionCandidates) {
      if (await clickVisibleEnabled(locator, { fromEnd: true, timeoutMs })) {
        await this.page.waitForTimeout?.(300);
        return true;
      }
    }

    return false;
  }

  async _waitForUploadReady(timeoutMs) {
    await this.page.waitForFunction(
      ({ uploadInputSelector, promptEditorSelector }) => {
        const inputs = [...document.querySelectorAll(uploadInputSelector)];
        if (inputs.some((input) => input.files && input.files.length > 0)) {
          return true;
        }

        const promptEditor = document.querySelector(promptEditorSelector);
        const mediaRoot = promptEditor?.closest('form, [role="form"], .query-bar, main') || document.body;
        return [...mediaRoot.querySelectorAll('img, video, canvas')].some((node) => {
          const rect = node.getBoundingClientRect();
          const source = node.currentSrc || node.src || '';
          return rect.width > 20 && rect.height > 20 && (node.tagName === 'CANVAS' || source.startsWith('blob:') || source.startsWith('data:'));
        });
      },
      {
        uploadInputSelector: flowSelectors.uploadInput,
        promptEditorSelector: flowSelectors.promptEditor,
      },
      {
        timeout: timeoutMs,
      },
    );
  }

  async _setPrompt(prompt, timeoutMs) {
    const promptEditor = this.page.locator(flowSelectors.promptEditor).last();
    await waitForVisible(promptEditor, Math.min(timeoutMs, 10000));
    if (this.page.keyboard?.type && promptEditor.click) {
      if (!await this._focusPromptEditorByPoint()) {
        await promptEditor.click();
      }
      await this.page.keyboard.press(process.platform === 'darwin' ? 'Meta+A' : 'Control+A');
      await this.page.keyboard.press('Backspace').catch(() => null);
      await this.page.keyboard.type(prompt, { delay: 8 });
      await this.page.keyboard.press('End').catch(() => null);
      await this.page.keyboard.type(' ', { delay: 10 });
      await this.page.keyboard.press('Backspace').catch(() => null);
      await this.page.waitForTimeout?.(2000);
      return;
    }

    try {
      await promptEditor.fill(prompt, { timeout: timeoutMs });
    } catch (error) {
      if (!this.page.keyboard || !promptEditor.click) {
        throw error;
      }

      await promptEditor.click();
      await this.page.keyboard.press(process.platform === 'darwin' ? 'Meta+A' : 'Control+A');
      await this.page.keyboard.type(prompt);
    }
    await this._dispatchPromptInput(prompt);
  }

  async _focusPromptEditorByPoint() {
    if (!this.page.mouse?.click) {
      return false;
    }

    const point = await this.page.evaluate((promptEditorSelector) => {
      const candidates = [...document.querySelectorAll(promptEditorSelector)].map((node) => {
        const rect = node.getBoundingClientRect();
        return {
          x: rect.left,
          y: rect.top,
          width: rect.width,
          height: rect.height,
          visible: rect.width > 0 && rect.height > 0,
        };
      }).filter((rect) => rect.visible && rect.y > window.innerHeight * 0.45);
      const rect = candidates[candidates.length - 1];
      if (!rect) {
        return null;
      }

      return {
        x: rect.x + Math.min(24, rect.width / 2),
        y: rect.y + Math.min(18, rect.height / 2),
      };
    }, flowSelectors.promptEditor).catch(() => null);

    if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) {
      return false;
    }

    await this.page.mouse.click(point.x, point.y);
    await this.page.waitForTimeout?.(150);
    return true;
  }

  async _pastePromptFromClipboard(prompt) {
    try {
      const origin = new URL(this.page.url()).origin;
      await this.page.context?.().grantPermissions?.(['clipboard-read', 'clipboard-write'], { origin });
      await this.page.evaluate((value) => navigator.clipboard.writeText(value), prompt);
      await this.page.keyboard.press(process.platform === 'darwin' ? 'Meta+V' : 'Control+V');
      return true;
    } catch {
      return false;
    }
  }

  async _dispatchPromptInput(prompt) {
    await this.page.evaluate(({ promptEditorSelector, prompt }) => {
      const isVisible = (node) => {
        const rect = node.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      };
      const editors = [...document.querySelectorAll(promptEditorSelector)].filter(isVisible);
      const editor = editors[editors.length - 1] || document.activeElement;
      if (editor) {
        editor.focus?.();
        const selection = window.getSelection?.();
        if (selection && document.createRange) {
          const range = document.createRange();
          range.selectNodeContents(editor);
          selection.removeAllRanges();
          selection.addRange(range);
        }
        if (document.execCommand) {
          document.execCommand('insertText', false, prompt);
        } else if (!(editor.innerText || editor.textContent || '').includes(prompt)) {
          editor.textContent = prompt;
        }
        editor.dispatchEvent(new InputEvent('input', {
          bubbles: true,
          composed: true,
          inputType: 'insertText',
          data: prompt,
        }));
        editor.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
        editor.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, composed: true, key: 'Enter' }));
      }

      const setNativeValue = (node, value) => {
        const prototype = node instanceof HTMLTextAreaElement
          ? HTMLTextAreaElement.prototype
          : HTMLInputElement.prototype;
        const descriptor = Object.getOwnPropertyDescriptor(prototype, 'value');
        descriptor?.set?.call(node, value);
      };

      for (const field of document.querySelectorAll('textarea')) {
        setNativeValue(field, prompt);
        field.dispatchEvent(new InputEvent('input', {
          bubbles: true,
          composed: true,
          inputType: 'insertText',
          data: prompt,
        }));
        field.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
      }
    }, {
      promptEditorSelector: flowSelectors.promptEditor,
      prompt,
    }).catch(() => null);
  }

  async _submitCreate(timeoutMs) {
    const actionTimeout = elementActionTimeout(timeoutMs);
    const createButton = this.page.getByRole('button', { name: /Create/i });
    const clicked = await clickVisibleEnabled(createButton, {
      fromEnd: true,
      timeoutMs: actionTimeout,
    });
    if (!clicked) {
      throw new Error('Enabled Create button not found');
    }
    await this.page.waitForTimeout?.(1000);
    if (await this._pageTextIncludes('Prompt must be provided')) {
      throw new Error('Flow rejected the prompt: prompt was not committed to the editor');
    }
  }

  async _pageTextIncludes(text) {
    return this.page.evaluate((needle) => {
      return (document.body?.innerText || '').includes(needle);
    }, text).catch(() => false);
  }

  async _waitForVideoReady(timeoutMs, readyMediaBaseline = 0) {
    let settled = false;
    const waitForReady = this.page.waitForFunction(
      ({ videoSelector, readyMediaBaseline }) => {
        const videos = [...document.querySelectorAll(videoSelector)];
        if (videos.some((video) => {
          const rect = video.getBoundingClientRect();
          return rect.width > 20
            && rect.height > 20
            && (video.currentSrc || video.src || video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA);
        })) {
          return true;
        }

        const bodyText = document.body?.innerText || '';
        const stillGenerating = /\b(?:[0-9]|[1-9][0-9])%/.test(bodyText)
          || /generating|processing|queued|creating/i.test(bodyText);
        if (stillGenerating) {
          return false;
        }

        const readyMedia = [...document.querySelectorAll('img, canvas')].filter((node) => {
          const rect = node.getBoundingClientRect();
          return rect.width >= 120
            && rect.height >= 120
            && rect.left >= 60
            && rect.top >= 60
            && rect.left < window.innerWidth * 0.7;
        });
        return readyMedia.length > readyMediaBaseline;
      },
      {
        videoSelector: flowSelectors.video,
        readyMediaBaseline,
      },
      {
        timeout: timeoutMs,
      },
    ).catch(async (error) => {
      const failureMessage = await this._readFlowGenerationFailureMessage();
      if (failureMessage) {
        throw new Error(`Flow generation failed: ${failureMessage}`);
      }
      throw error;
    });

    try {
      await Promise.race([
        waitForReady,
        this._waitForFlowGenerationFailure(timeoutMs, () => settled),
      ]);
    } finally {
      settled = true;
    }
  }

  async _waitForFlowGenerationFailure(timeoutMs, shouldStop = () => false) {
    const startedAt = Date.now();
    while (!shouldStop() && Date.now() - startedAt < timeoutMs) {
      const failureMessage = await this._readFlowGenerationFailureMessage();
      if (failureMessage) {
        throw new Error(`Flow generation failed: ${failureMessage}`);
      }
      await this.page.waitForTimeout?.(1000);
    }
  }

  async _readFlowGenerationFailureMessage() {
    const bodyText = await this.page.evaluate(() => document.body?.innerText || '').catch(() => '');
    const normalized = String(bodyText || '').replace(/\s+/g, ' ').trim();
    if (!normalized) {
      return null;
    }

    if (/Audio generation failed/i.test(normalized)) {
      const audioStart = normalized.search(/Audio generation failed/i);
      const audioText = normalized.slice(audioStart);
      const sentences = audioText.match(/[^.!?]*(?:Audio generation failed|Please try a different prompt|You have not been charged|return silent videos)[^.!?]*[.!?]?/gi)
        ?.map((sentence) => sentence.trim())
        .filter(Boolean);
      return sentences?.join(' ') || 'Audio generation failed';
    }

    if (/(?:Video|Image|Generation) generation failed/i.test(normalized)) {
      const failureStart = normalized.search(/(?:Video|Image|Generation) generation failed/i);
      const failureText = normalized.slice(Math.max(0, failureStart));
      const match = failureText.match(/[^.!?]*(?:(?:Video|Image|Generation) generation failed|Please try a different prompt)[^.!?]*[.!?]?/i);
      return match?.[0]?.trim() || 'Generation failed';
    }

    return null;
  }

  async _countReadyMediaTiles() {
    return this.page.evaluate(() => {
      return [...document.querySelectorAll('img, canvas')].filter((node) => {
        const rect = node.getBoundingClientRect();
        return rect.width >= 120
          && rect.height >= 120
          && rect.left >= 60
          && rect.top >= 60
          && rect.left < window.innerWidth * 0.7;
      }).length;
    }).catch(() => 0);
  }

  async _collectVideoSources() {
    return this.page.evaluate(() => {
      const videos = [...document.querySelectorAll('video')].map((video, index) => ({
        kind: 'video',
        index,
        src: video.src || null,
        currentSrc: video.currentSrc || null,
        readyState: video.readyState,
        duration: Number.isFinite(video.duration) ? video.duration : null,
        width: video.videoWidth || null,
        height: video.videoHeight || null,
      })).filter((video) => video.src || video.currentSrc || video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA);
      const visualMedia = [...document.querySelectorAll('img, canvas')].map((node, index) => {
        const rect = node.getBoundingClientRect();
        return {
          kind: node.tagName.toLowerCase(),
          index,
          src: node.src || null,
          currentSrc: node.currentSrc || null,
          readyState: null,
          duration: null,
          width: Math.round(rect.width),
          height: Math.round(rect.height),
          rect: {
            x: Math.round(rect.left),
            y: Math.round(rect.top),
            width: Math.round(rect.width),
            height: Math.round(rect.height),
          },
        };
      }).filter((node) => (
        node.width >= 120
        && node.height >= 120
        && node.rect.x >= 60
        && node.rect.y >= 60
        && node.rect.x < window.innerWidth * 0.7
      ));

      return [...videos, ...visualMedia];
    });
  }

  async _downloadGeneratedVideos(videoSources) {
    const request = this.page.context?.()?.request;
    if (!request?.get || !this.evidenceWriter.writeBinaryArtifact) {
      return [];
    }

    const downloadableSources = videoSources
      .filter((source) => source.kind === 'video' && (source.currentSrc || source.src));
    const downloads = [];

    for (let index = 0; index < downloadableSources.length; index += 1) {
      const source = downloadableSources[index];
      const url = source.currentSrc || source.src;
      const response = await request.get(url, { timeout: 120000 });
      const statusCode = typeof response.status === 'function' ? response.status() : response.status;
      const headers = typeof response.headers === 'function' ? response.headers() : {};
      const contentType = headers['content-type'] || headers['Content-Type'] || 'application/octet-stream';
      if (typeof response.ok === 'function' && !response.ok()) {
        throw new Error(`Generated video download failed with HTTP ${statusCode}`);
      }

      const body = await response.body();
      if (!body?.length) {
        throw new Error('Generated video download returned an empty body');
      }

      const fileName = `generated-video-${index + 1}${videoExtensionFromContentType(contentType)}`;
      const filePath = await this.evidenceWriter.writeBinaryArtifact(fileName, body);
      downloads.push({
        sourceIndex: source.index,
        url,
        statusCode,
        contentType,
        filePath,
        sizeBytes: body.length,
      });
    }

    return downloads;
  }

  async _capture(label) {
    const evidence = await this.evidenceWriter.capture(this.page, label);
    this.evidence.push(evidence);
    return evidence;
  }
}

export async function runGoogleFlowImageToVideo({
  imagePath,
  prompt,
  profileDir = buildDefaultFlowProfileDir(),
  outputDir = path.join(config.PROJECT_ROOT, 'output', 'google-flow'),
  flowUrl = GOOGLE_FLOW_URL,
  timeoutMs = config.VIDEO_GENERATION_TIMEOUT,
  authWaitMs = 10 * 60 * 1000,
  simpleVideoSettings = defaultSimpleVideoSettings,
  keepOpenMs = 0,
  keepOpen = false,
  waitForCloseSignal = keepOpen,
  logger = console,
  now = () => new Date(),
  chromiumImpl = chromium,
} = {}) {
  if (!imagePath) {
    throw new Error('imagePath is required');
  }
  if (!prompt || !String(prompt).trim()) {
    throw new Error('prompt is required');
  }

  await fs.access(imagePath);
  await fs.mkdir(profileDir, { recursive: true });

  const runId = `flow_${formatRunTimestamp(now())}`;
  const runOutputDir = path.join(outputDir, runId);
  const evidenceWriter = new FlowEvidenceWriter({ outputDir: runOutputDir });
  const retainedContext = getRetainedFlowContext(profileDir);
  const context = retainedContext || await chromiumImpl.launchPersistentContext(
    profileDir,
    buildFlowLaunchOptions(),
  );
  const contextWasReused = Boolean(retainedContext);
  const page = await getReusableFlowPage(context);
  page.setDefaultTimeout?.(config.ELEMENT_WAIT_TIMEOUT);
  page.setDefaultNavigationTimeout?.(config.PAGE_LOAD_TIMEOUT);

  let shouldCloseContext = !keepOpen && !contextWasReused;
  if (keepOpen && !contextWasReused) {
    retainFlowContext(context, profileDir);
  }

  try {
    const automation = new GoogleFlowAutomation({
      page,
      evidenceWriter,
      logger,
      now,
    });

    const result = await automation.runImageToVideo({
      imagePath,
      prompt,
      flowUrl,
      timeoutMs: toPositiveInteger(timeoutMs, config.VIDEO_GENERATION_TIMEOUT),
      authWaitMs: toPositiveInteger(authWaitMs, 10 * 60 * 1000),
      simpleVideoSettings,
    });

    if (keepOpen && waitForCloseSignal) {
      logger.info?.('Keeping the Google Flow browser open. Press Ctrl+C to close it.');
      await new Promise((resolve) => {
        process.once('SIGINT', resolve);
        process.once('SIGTERM', resolve);
      });
      shouldCloseContext = true;
      releaseFlowContext(context, profileDir);
    } else if (keepOpen) {
      logger.info?.('Leaving the Google Flow browser open for inspection.');
    } else if (keepOpenMs > 0) {
      await sleep(keepOpenMs);
    }

    return result;
  } catch (error) {
    await evidenceWriter.capture(page, 'failure-state').catch(() => null);
    const failureResult = {
      status: 'failed',
      createdAt: now().toISOString(),
      flowUrl,
      projectUrl: typeof page.url === 'function' ? page.url() : null,
      sourceImagePath: imagePath,
      sourceImageName: path.basename(imagePath),
      error: {
        message: error.message,
        code: error.code || null,
      },
    };
    await evidenceWriter.writeResult(failureResult).catch(() => null);
    throw error;
  } finally {
    if (shouldCloseContext) {
      await context.close().catch(() => null);
    }
  }
}

export async function openGoogleFlowLoginSession({
  profileDir = buildDefaultFlowProfileDir(),
  flowUrl = GOOGLE_FLOW_URL,
  logger = console,
} = {}) {
  await fs.mkdir(profileDir, { recursive: true });
  const context = await chromium.launchPersistentContext(
    profileDir,
    buildFlowLaunchOptions(),
  );
  const page = context.pages()[0] || await context.newPage();
  await page.goto(flowUrl, {
    waitUntil: 'domcontentloaded',
    timeout: config.PAGE_LOAD_TIMEOUT,
  });
  logger.info?.(`Google Flow login browser opened with profile: ${profileDir}`);
  logger.info?.('Log in, then close the browser window to finish profile setup.');
  await new Promise((resolve) => context.on('close', resolve));
}

export function defaultDownloadsDir() {
  return path.join(os.homedir(), 'Downloads');
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function videoExtensionFromContentType(contentType) {
  const normalized = String(contentType || '').toLowerCase();
  if (normalized.includes('webm')) return '.webm';
  if (normalized.includes('quicktime')) return '.mov';
  if (normalized.includes('mp4') || normalized.includes('mpeg')) return '.mp4';
  return '.mp4';
}

export default {
  GoogleFlowAutomation,
  buildDefaultFlowProfileDir,
  buildFlowLaunchOptions,
  defaultDownloadsDir,
  openGoogleFlowLoginSession,
  runGoogleFlowImageToVideo,
};
