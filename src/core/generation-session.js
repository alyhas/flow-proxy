import { chromium } from 'playwright';
import fs from 'node:fs/promises';
import path from 'node:path';
import config, { selectors } from '../config.js';
import { VideoGenerator } from './generator.js';
import { PostProcessor } from './post-processor.js';
import { clickWithInterceptionRecovery, hideBlockingInteractionOverlays } from './ui-click.js';
import { Logger } from '../utils/logger.js';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function formatTimestamp(date = new Date()) {
  const year = String(date.getFullYear()).slice(-2);
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  const seconds = String(date.getSeconds()).padStart(2, '0');
  return `${year}${month}${day}-${hours}${minutes}${seconds}`;
}

function decodeDataUrlToBuffer(dataUrl) {
  const match = /^data:([^,]*?),(.*)$/i.exec(dataUrl);
  if (!match) {
    throw new Error('Invalid data URL');
  }

  const metadata = match[1] || '';
  const payload = match[2] || '';
  const isBase64 = /;base64/i.test(metadata);

  if (isBase64) {
    return Buffer.from(payload, 'base64');
  }

  return Buffer.from(decodeURIComponent(payload), 'utf8');
}

function sanitizeModeLabel(mode) {
  return mode === 'video' ? 'Video' : 'Image';
}

export function buildAccountProfileDir(accountAlias) {
  return path.join(config.PROFILES_DIR, `${accountAlias}-chrome`);
}

async function copyAccountProfile(accountAlias, workerProfileDir) {
  await fs.mkdir(workerProfileDir, { recursive: true });

  const sourceProfileDir = buildAccountProfileDir(accountAlias);
  try {
    await fs.access(sourceProfileDir);
    await fs.cp(sourceProfileDir, workerProfileDir, {
      recursive: true,
      force: true,
    });
  } catch (error) {
    if (error.code !== 'ENOENT') {
      throw error;
    }
  }
}

export class GrokGenerationSession {
  constructor({
    accountAlias,
    cacheDir,
    downloadDir,
    jobId,
    headless = !config.HEADED_MODE,
    profileDir = null,
    ownsProfileDir = null,
    onTiming = async () => {},
    sharedState = null,
    bootstrapState = null,
    launchPersistentContext = (...args) => chromium.launchPersistentContext(...args),
    launchBrowser = (...args) => chromium.launch(...args),
    copyProfile = copyAccountProfile,
    uploadInputTimeoutMs = 5000,
    logger = new Logger(path.join(config.SINGLE_RUN_LOGS_DIR, `${jobId}.log`)),
  }) {
    this.accountAlias = accountAlias;
    this.cacheDir = cacheDir;
    this.downloadDir = downloadDir;
    this.jobId = jobId;
    this.headless = headless;
    this.logger = logger;
    this.onTiming = onTiming;
    this.sharedState = sharedState;
    this.bootstrapState = bootstrapState;
    this.launchPersistentContext = launchPersistentContext;
    this.launchBrowser = launchBrowser;
    this.copyProfile = copyProfile;
    this.uploadInputTimeoutMs = uploadInputTimeoutMs;
    this.profileDir = profileDir || path.join(cacheDir, 'worker-profile');
    this.ownsProfileDir = ownsProfileDir ?? !profileDir;

    this.context = null;
    this.browser = null;
    this.page = null;
    this.generator = null;
    this.postProcessor = null;
    this._sharedReleaseDone = false;
    this.sourceImagePath = null;
    this.sourceImageUploadInput = null;
  }

  get logFilePath() {
    return this.logger.logFile;
  }

  async recordTiming(name, value = new Date().toISOString()) {
    await this.onTiming?.(name, value);
  }

  async configureJob({
    jobId,
    downloadDir,
    logger,
    onTiming,
  } = {}) {
    if (jobId) {
      this.jobId = jobId;
    }

    if (downloadDir) {
      this.downloadDir = downloadDir;
    }

    if (logger) {
      this.logger = logger;
    } else if (jobId) {
      this.logger = new Logger(path.join(config.SINGLE_RUN_LOGS_DIR, `${jobId}.log`));
    }

    if (onTiming) {
      this.onTiming = onTiming;
    }

    if (this.generator) {
      this.generator.logger = this.logger;
      this.generator.setRuntimeHooks(this._buildGeneratorRuntimeHooks());
    }

    if (this.postProcessor) {
      if (typeof this.postProcessor.configureRun === 'function') {
        this.postProcessor.configureRun({
          logger: this.logger,
          downloadDir: this.downloadDir,
          jobName: this.jobId,
        });
      } else {
        this.postProcessor.logger = this.logger;
        this.postProcessor.downloadDir = this.downloadDir;
        this.postProcessor.jobName = this.jobId;
      }
    }
  }

  async initialize() {
    await fs.mkdir(this.cacheDir, { recursive: true });
    await this._prepareProfileDir(this.profileDir, this.ownsProfileDir);

    try {
      this.context = await this._launchContext(this.profileDir);
    } catch (error) {
      if (!this._shouldFallbackToIsolatedProfile(error)) {
        throw error;
      }

      if (this.bootstrapState && typeof this.launchBrowser === 'function') {
        this.logger.debug('Shared profile launch failed, falling back to bootstrap storage state');
        this.browser = await this.launchBrowser({
          channel: 'chrome',
          headless: this.headless,
          args: [
            '--disable-blink-features=AutomationControlled',
          ],
        });
        this.context = await this.browser.newContext({
          viewport: config.VIEWPORT,
          storageState: this.bootstrapState,
        });
      } else {
        const workerProfileDir = path.join(this.cacheDir, `worker-profile-${this.jobId || formatTimestamp()}`);
        await fs.rm(workerProfileDir, { recursive: true, force: true }).catch(() => {});
        await this._prepareProfileDir(workerProfileDir, true);
        this.profileDir = workerProfileDir;
        this.ownsProfileDir = true;
        this.logger.debug(`Shared profile launch failed, falling back to isolated worker profile at ${this.profileDir}`);
        this.context = await this._launchContext(this.profileDir);
      }
    }

    this.sharedState ||= {
      context: this.context,
      browser: this.browser,
      refCount: 1,
      profileDir: this.profileDir,
      ownsProfileDir: this.ownsProfileDir,
    };

    const page = this.context.pages()[0] || await this.context.newPage();
    await this._attachPage(page);
  }

  async _attachPage(page) {
    this.page = page;
    this.page.setDefaultTimeout(config.ELEMENT_WAIT_TIMEOUT);
    this.page.setDefaultNavigationTimeout(config.PAGE_LOAD_TIMEOUT);
    await this.page.goto('https://grok.com/imagine', {
      waitUntil: 'domcontentloaded',
      timeout: config.PAGE_LOAD_TIMEOUT,
    });
    await this._waitForReadyUI();

    if (!(await this._isAuthenticated())) {
      throw new Error('AUTH_REQUIRED: Not authenticated');
    }

    this.generator = new VideoGenerator(this.page, this.logger);
    this.generator.setRuntimeHooks(this._buildGeneratorRuntimeHooks());
    this.postProcessor = new PostProcessor(this.page, this.logger, {
      autoDownload: true,
      autoUpscale: false,
      autoDelete: false,
      downloadDir: this.downloadDir,
      jobName: this.jobId,
    });
  }

  async createSiblingSession({
    jobId,
    downloadDir,
    logger,
    onTiming,
  } = {}) {
    const sharedContext = this.sharedState?.context || this.context;
    if (!sharedContext) {
      throw new Error('Cannot create a sibling session without an active browser context');
    }

    const sharedState = this.sharedState || {
      context: sharedContext,
      browser: this.browser,
      refCount: 1,
      profileDir: this.profileDir,
      ownsProfileDir: this.ownsProfileDir,
    };
    this.sharedState = sharedState;

    const sibling = new GrokGenerationSession({
      accountAlias: this.accountAlias,
      cacheDir: this.cacheDir,
      downloadDir: downloadDir || this.downloadDir,
      jobId: jobId || this.jobId,
      headless: this.headless,
      profileDir: sharedState.profileDir || this.profileDir,
      ownsProfileDir: false,
      onTiming: onTiming || this.onTiming,
      sharedState,
      launchPersistentContext: this.launchPersistentContext,
      copyProfile: this.copyProfile,
      logger: logger || new Logger(path.join(config.SINGLE_RUN_LOGS_DIR, `${jobId || this.jobId}.log`)),
    });

    sibling.context = sharedContext;
    sibling.sharedState.refCount += 1;
    const siblingPage = await sharedContext.newPage();
    await sibling._attachPage(siblingPage);
    return sibling;
  }

  async _prepareProfileDir(profileDir, ownsProfileDir) {
    if (ownsProfileDir) {
      await this.copyProfile(this.accountAlias, profileDir);
      this.logger.debug(`Using isolated worker profile at ${profileDir}`);
      return;
    }

    await fs.mkdir(profileDir, { recursive: true });
    this.logger.debug(`Using shared account profile at ${profileDir}`);
  }

  async _launchContext(profileDir) {
    const chromeProfileName = config.CHROME_PROFILE_NAME || 'Default';
    return this.launchPersistentContext(profileDir, {
      channel: 'chrome',
      headless: this.headless,
      viewport: config.VIEWPORT,
      args: [
        '--disable-blink-features=AutomationControlled',
        `--profile-directory=${chromeProfileName}`,
      ],
    });
  }

  _shouldFallbackToIsolatedProfile(error) {
    if (this.ownsProfileDir) {
      return false;
    }

    const message = error?.message || String(error || '');
    return /launchPersistentContext|user data directory|profile|Target page, context or browser has been closed|Opening in existing browser session/i.test(message);
  }

  _buildGeneratorRuntimeHooks() {
    return {
      onSubmitted: async () => {
        await this.recordTiming('submittedAt');
      },
      onGenerationStarted: async () => {
        await this.recordTiming('generationStartedAt');
      },
      onGenerationReady: async () => {
        await this.recordTiming('generationReadyAt');
      },
    };
  }

  async _isAuthenticated() {
    try {
      const loginButton = await this.page.$(selectors.LOGIN_BUTTON);
      return !loginButton;
    } catch {
      return false;
    }
  }

  async _waitForReadyUI() {
    const timeout = Math.max(5000, config.ELEMENT_WAIT_TIMEOUT);
    const canQueryPrompt = typeof this.page.$ === 'function' || typeof this.page.$$ === 'function';
    const resolvePromptInput = async () => {
      let resolvedPrompt = canQueryPrompt
        ? await this._waitForVisiblePromptInput(Math.min(timeout, 2000))
        : null;

      if (!resolvedPrompt && typeof this.page.waitForSelector === 'function') {
        await this.page.waitForSelector(selectors.PROMPT_INPUT, { timeout });
        resolvedPrompt = canQueryPrompt ? await this._getVisiblePromptInput() : null;
        if (!resolvedPrompt) {
          resolvedPrompt = { ready: true };
        }
      }

      return resolvedPrompt;
    };

    try {
      const promptInput = await resolvePromptInput();
      if (!promptInput) {
        throw new Error(`Prompt input not found after ${timeout}ms`);
      }
      return;
    } catch (error) {
      await hideBlockingInteractionOverlays(this.page, this.logger, 'Ready UI prompt wait');
    }

    const promptInput = await resolvePromptInput();
    if (!promptInput) {
      throw new Error(`Prompt input not found after ${timeout}ms`);
    }
  }

  async _getVisiblePromptInput() {
    const queryBar = typeof this.page.$ === 'function'
      ? await this.page.$('.query-bar').catch(() => null)
      : null;
    if (queryBar) {
      let scopedInputs = [];
      if (typeof queryBar.$$ === 'function') {
        scopedInputs = await queryBar.$$(selectors.PROMPT_INPUT).catch(() => []);
      }
      if (scopedInputs.length === 0 && typeof queryBar.$ === 'function') {
        const input = await queryBar.$(selectors.PROMPT_INPUT).catch(() => null);
        if (input) {
          scopedInputs = [input];
        }
      }

      for (const input of scopedInputs) {
        const isVisible = typeof input.isVisible === 'function'
          ? await input.isVisible().catch(() => true)
          : true;
        if (isVisible) {
          return input;
        }
      }
    }

    let promptInputs = [];
    if (typeof this.page.$$ === 'function') {
      promptInputs = await this.page.$$(selectors.PROMPT_INPUT).catch(() => []);
    }
    if (promptInputs.length === 0 && typeof this.page.$ === 'function') {
      const input = await this.page.$(selectors.PROMPT_INPUT).catch(() => null);
      if (input) {
        promptInputs = [input];
      }
    }

    for (const input of promptInputs) {
      const isVisible = typeof input.isVisible === 'function'
        ? await input.isVisible().catch(() => true)
        : true;
      if (isVisible) {
        return input;
      }
    }

    return null;
  }

  async _waitForVisiblePromptInput(timeoutMs) {
    const startedAt = Date.now();

    while (Date.now() - startedAt < timeoutMs) {
      const promptInput = await this._getVisiblePromptInput();
      if (promptInput) {
        return promptInput;
      }

      await sleep(100);
    }

    return null;
  }

  async _isPromptFocused(promptInput) {
    return promptInput.evaluate((element) => {
      const activeElement = document.activeElement;
      if (element === activeElement) {
        return true;
      }

      if (typeof element.contains === 'function' && element.contains(activeElement)) {
        return true;
      }

      const selection = window.getSelection?.();
      return Boolean(selection?.anchorNode && typeof element.contains === 'function' && element.contains(selection.anchorNode));
    }).catch(() => false);
  }

  async _focusPrompt() {
    const promptInput = await this._getVisiblePromptInput();
    if (!promptInput) {
      throw new Error('Prompt input not found');
    }

    const alreadyFocused = await this._isPromptFocused(promptInput);
    if (!alreadyFocused) {
      await clickWithInterceptionRecovery({
        page: this.page,
        target: promptInput,
        logger: this.logger,
        description: 'Prompt focus',
        timeout: 5000,
      });
      await this.page.waitForFunction((element) => {
        const activeElement = document.activeElement;
        if (element === activeElement) {
          return true;
        }

        if (typeof element.contains === 'function' && element.contains(activeElement)) {
          return true;
        }

        const selection = window.getSelection?.();
        return Boolean(selection?.anchorNode && typeof element.contains === 'function' && element.contains(selection.anchorNode));
      }, promptInput, {
        timeout: 1000,
      }).catch(() => null);
    }

    return promptInput;
  }

  async _waitForOptionSelection(target) {
    await this.page.waitForFunction((element) => {
      if (!element || !element.isConnected) {
        return true;
      }

      const ariaPressed = element.getAttribute?.('aria-pressed');
      const ariaSelected = element.getAttribute?.('aria-selected');
      const dataState = element.getAttribute?.('data-state');
      const className = typeof element.className === 'string' ? element.className : '';

      return ariaPressed === 'true'
        || ariaSelected === 'true'
        || dataState === 'checked'
        || dataState === 'active'
        || /\bselected\b|\bactive\b/.test(className);
    }, target, {
      timeout: 1000,
    }).catch(() => sleep(Math.min(150, config.UI_ACTION_DELAY)));
  }

  async _isControlSelected(target) {
    return target.evaluate((element) => {
      const ariaPressed = element.getAttribute?.('aria-pressed');
      const ariaSelected = element.getAttribute?.('aria-selected');
      const dataState = element.getAttribute?.('data-state');
      const className = typeof element.className === 'string' ? element.className : '';

      return ariaPressed === 'true'
        || ariaSelected === 'true'
        || dataState === 'checked'
        || dataState === 'active'
        || /\bselected\b|\bactive\b|\bcurrent\b/.test(className);
    }).catch(() => false);
  }

  async _waitForVideoModeReady() {
    return this.page.waitForFunction(() => {
      const isVisible = (element) => {
        if (!element) return false;
        const rect = element.getBoundingClientRect?.();
        return Boolean(rect && rect.width > 0 && rect.height > 0);
      };

      const queryBar = [...document.querySelectorAll('.query-bar')].find(isVisible);
      if (!queryBar) {
        return false;
      }

      const getLabel = (element) => {
        const text = element.innerText || element.textContent || '';
        const ariaLabel = element.getAttribute?.('aria-label') || '';
        const title = element.getAttribute?.('title') || '';
        return `${text} ${ariaLabel} ${title}`.trim();
      };

      const prompt = [...queryBar.querySelectorAll('[contenteditable="true"], textarea, input[type="text"], input:not([type])')]
        .find(isVisible);
      if (!prompt) {
        return false;
      }

      const visibleButtons = [...queryBar.querySelectorAll('button, [role="button"], [role="radio"]')]
        .filter(isVisible);
      if (visibleButtons.some((element) => /(make|generate|create)\s+video/i.test(getLabel(element)))) {
        return true;
      }

      if (visibleButtons.some((element) => /\bupload\b/i.test(getLabel(element)))) {
        return true;
      }

      const nearbyText = queryBar.innerText || prompt.parentElement?.innerText || '';
      const hasDuration = /\b(?:6s|10s)\b/i.test(nearbyText);
      const hasQuality = /\b(?:480p|720p)\b/i.test(nearbyText);
      return hasDuration && hasQuality;
    }, {
      timeout: 5000,
    }).then(() => true).catch(() => false);
  }

  async _waitForImageModeReady() {
    return this.page.waitForFunction(() => {
      const isVisible = (element) => {
        if (!element) return false;
        const rect = element.getBoundingClientRect?.();
        return Boolean(rect && rect.width > 0 && rect.height > 0);
      };

      const queryBar = [...document.querySelectorAll('.query-bar')].find(isVisible);
      if (!queryBar) {
        return false;
      }

      return [...queryBar.querySelectorAll('[contenteditable="true"], textarea, input[type="text"], input:not([type])')]
        .some(isVisible);
    }, {
      timeout: 1000,
    }).then(() => true).catch(() => false);
  }

  async _getBestUploadInput() {
    if (typeof this.page.$$ === 'function') {
      const inputs = await this.page.$$(selectors.UPLOAD_FILE_INPUT);
      for (let index = inputs.length - 1; index >= 0; index -= 1) {
        const input = inputs[index];
        const state = await input.evaluate((candidate) => ({
          connected: Boolean(candidate?.isConnected),
          disabled: Boolean(candidate?.disabled),
        })).catch(() => null);

        if (state?.connected && !state.disabled) {
          return input;
        }
      }

      for (let index = inputs.length - 1; index >= 0; index -= 1) {
        const input = inputs[index];
        const connected = await input.evaluate((candidate) => Boolean(candidate?.isConnected)).catch(() => false);
        if (connected) {
          return input;
        }
      }
    }

    if (typeof this.page.$ === 'function') {
      return this.page.$(selectors.UPLOAD_FILE_INPUT);
    }

    return null;
  }

  async _waitForUploadReady(uploadInput = null) {
    const ready = await this.page.waitForFunction(({ input, uploadSelector, removeSelector }) => {
      const inputReady = input && input.isConnected && input.files && input.files.length > 0;
      if (inputReady) {
        return true;
      }

      const inputs = [...document.querySelectorAll(uploadSelector)];
      if (inputs.some((candidate) => candidate.files && candidate.files.length > 0)) {
        return true;
      }

      const removeButtons = [...document.querySelectorAll(removeSelector)];
      if (removeButtons.some((button) => button && button.isConnected)) {
        return true;
      }

      const queryBar = document.querySelector('.query-bar');
      if (!queryBar) {
        return false;
      }

      const mediaNodes = [...queryBar.querySelectorAll('img, video, canvas')];
      return mediaNodes.some((node) => {
        const source = node.currentSrc || node.src || '';
        return node.tagName === 'CANVAS' || source.startsWith('blob:');
      });
    }, {
      input: uploadInput,
      uploadSelector: selectors.UPLOAD_FILE_INPUT,
      removeSelector: selectors.REMOVE_UPLOADED_IMAGE_BUTTON,
    }, {
      timeout: 5000,
    }).then(() => true).catch(() => false);

    if (ready) {
      // Give Grok a short settle window to ingest the selected file.
      await sleep(500);
      return true;
    }

    return false;
  }

  async _setUploadInputFiles(uploadInput, filePath) {
    return Promise.race([
      uploadInput.setInputFiles(filePath),
      sleep(this.uploadInputTimeoutMs).then(() => {
        throw new Error(`Upload input did not accept the file within ${this.uploadInputTimeoutMs}ms`);
      }),
    ]);
  }

  async _hasUploadSelection() {
    return this.page.evaluate(({ uploadSelector, removeSelector }) => {
      const inputs = [...document.querySelectorAll(uploadSelector)];
      if (inputs.some((input) => Boolean(input && input.isConnected && input.files && input.files.length > 0))) {
        return true;
      }

      const removeButtons = [...document.querySelectorAll(removeSelector)];
      if (removeButtons.some((button) => Boolean(button && button.isConnected))) {
        return true;
      }

      const queryBar = document.querySelector('.query-bar');
      if (!queryBar) {
        return false;
      }

      const mediaNodes = [...queryBar.querySelectorAll('img, video, canvas')];
      return mediaNodes.some((node) => {
        const source = node.currentSrc || node.src || '';
        return node.tagName === 'CANVAS' || source.startsWith('blob:');
      });
    }, {
      uploadSelector: selectors.UPLOAD_FILE_INPUT,
      removeSelector: selectors.REMOVE_UPLOADED_IMAGE_BUTTON,
    }).catch(() => false);
  }

  async selectMode(mode) {
    const label = sanitizeModeLabel(mode);
    let target = await this._findClickableByExactLabel(label);
    if (!target) {
      await this._focusPrompt();
      target = await this._findClickableByExactLabel(label);
    }
    if (!target) {
      throw new Error(`Mode button "${label}" not found`);
    }

    const alreadySelected = await this._isControlSelected(target);
    if (!alreadySelected) {
      await clickWithInterceptionRecovery({
        page: this.page,
        target,
        logger: this.logger,
        description: `Mode select (${label})`,
      });
    }

    if (mode === 'video') {
      const ready = await this._waitForVideoModeReady();
      if (!ready) {
        throw new Error('Video mode did not become ready');
      }
      return;
    }

    const ready = await this._waitForImageModeReady();
    if (!ready) {
      throw new Error('Image mode did not become ready');
    }
  }

  async selectRatio(ratio) {
    let toggle = await this.page.$(selectors.ASPECT_RATIO_BUTTON);
    if (!toggle) {
      await this._focusPrompt();
      toggle = await this.page.$(selectors.ASPECT_RATIO_BUTTON);
    }
    if (!toggle) {
      throw new Error('Aspect ratio button not found');
    }

    await toggle.click();

    let target = await this._findClickableByExactLabel(ratio);
    if (!target) {
      await sleep(100);
      target = await this._findClickableByExactLabel(ratio);
    }
    if (!target) {
      throw new Error(`Aspect ratio "${ratio}" not found`);
    }

    const alreadySelected = await this._isControlSelected(target);
    if (!alreadySelected) {
      await clickWithInterceptionRecovery({
        page: this.page,
        target,
        logger: this.logger,
        description: `Aspect ratio select (${ratio})`,
      });
      await this._waitForOptionSelection(target);
    }
  }

  async selectDuration(durationLabel) {
    let target = await this._findClickableByExactLabel(durationLabel);
    if (!target) {
      await this._focusPrompt();
      target = await this._findClickableByExactLabel(durationLabel);
    }
    if (!target) {
      throw new Error(`Duration "${durationLabel}" not found`);
    }

    const alreadySelected = await this._isControlSelected(target);
    if (!alreadySelected) {
      await clickWithInterceptionRecovery({
        page: this.page,
        target,
        logger: this.logger,
        description: `Duration select (${durationLabel})`,
      });
      await this._waitForOptionSelection(target);
    }
  }

  async selectQuality(qualityLabel) {
    let target = await this._findClickableByExactLabel(qualityLabel);
    if (!target) {
      await this._focusPrompt();
      target = await this._findClickableByExactLabel(qualityLabel);
    }
    if (!target) {
      throw new Error(`Quality "${qualityLabel}" not found`);
    }

    const alreadySelected = await this._isControlSelected(target);
    if (!alreadySelected) {
      await clickWithInterceptionRecovery({
        page: this.page,
        target,
        logger: this.logger,
        description: `Quality select (${qualityLabel})`,
      });
      await this._waitForOptionSelection(target);
    }
  }

  async uploadSourceImage(filePath) {
    await this.logger?.logToFileOnly?.(`UPLOAD: start (${path.basename(filePath)})`);
    let uploadInput = await this._getBestUploadInput();
    await this.logger?.logToFileOnly?.(`UPLOAD: initial input ${uploadInput ? 'found' : 'missing'}`);
    if (!uploadInput) {
      const uploadButton = await this.page.$(selectors.UPLOAD_BUTTON);
      if (uploadButton) {
        await this.logger?.logToFileOnly?.('UPLOAD: clicking upload button');
        await clickWithInterceptionRecovery({
          page: this.page,
          target: uploadButton,
          logger: this.logger,
          description: 'Upload button',
        });
      } else {
        await this.logger?.logToFileOnly?.('UPLOAD: upload button missing, waiting for ready UI');
        await this._waitForReadyUI().catch(() => null);
      }

      const revealedInput = await this.page.waitForSelector(selectors.UPLOAD_FILE_INPUT, {
        timeout: 1000,
      }).catch(() => null);
      uploadInput = await this._getBestUploadInput() ?? revealedInput;
      await this.logger?.logToFileOnly?.(`UPLOAD: revealed input ${uploadInput ? 'found' : 'missing'}`);
    }

    if (!uploadInput) {
      await this.logger?.logToFileOnly?.('UPLOAD: failed - input not found');
      throw new Error('Upload input not found');
    }

    let lastUploadError = null;
    let attachedAtLeastOnce = false;
    const tryAttachToInput = async (candidate) => {
      if (!candidate) {
        return false;
      }

      try {
        await this.logger?.logToFileOnly?.('UPLOAD: attaching file to input');
        await this._setUploadInputFiles(candidate, filePath);
        attachedAtLeastOnce = true;
        this.sourceImagePath = filePath;
        this.sourceImageUploadInput = candidate;
        await this.logger?.logToFileOnly?.('UPLOAD: file attached, waiting for readiness');
        await this._waitForUploadReady(candidate);
        await this.logger?.logToFileOnly?.('UPLOAD: readiness check finished');
        return true;
      } catch (error) {
        lastUploadError = error;
        await this.logger?.logToFileOnly?.(`UPLOAD: attach failed (${error.message})`);
        return false;
      }
    };

    if (await tryAttachToInput(uploadInput)) {
      return;
    }

    const refreshedInput = await this._getBestUploadInput();
    if (refreshedInput && refreshedInput !== uploadInput) {
      await this.logger?.logToFileOnly?.('UPLOAD: retrying with refreshed input');
    }
    if (refreshedInput && refreshedInput !== uploadInput && await tryAttachToInput(refreshedInput)) {
      return;
    }

    if (!attachedAtLeastOnce && lastUploadError) {
      await this.logger?.logToFileOnly?.('UPLOAD: failed - no input retained after retries');
      throw new Error(`UPLOAD_NOT_CONFIRMED: Failed to attach source image (${lastUploadError.message})`);
    }
  }

  async ensureSourceImageReady() {
    if (await this._hasUploadSelection()) {
      await sleep(250);
      return;
    }

    if (!this.sourceImagePath) {
      throw new Error('Source image upload is not ready');
    }

    for (let attempt = 0; attempt < 2; attempt += 1) {
      await this.uploadSourceImage(this.sourceImagePath);
      if (await this._hasUploadSelection()) {
        await sleep(250);
        return;
      }
    }

    throw new Error('UPLOAD_NOT_CONFIRMED: Grok did not retain the source image before submit');
  }

  async setPrompt(prompt) {
    if (!this.generator || typeof this.generator._enterPrompt !== 'function') {
      throw new Error('Prompt generator is not initialized');
    }

    await this.generator._enterPrompt(prompt, 0);
  }

  async generateImage(prompt, { onStage = async () => {}, promptAlreadySet = false } = {}) {
    await onStage('generating');
    if (!promptAlreadySet) {
      await this.generator._enterPrompt(prompt, 0);
    }
    await this._clickPromptSubmitButton();
    const image = await this._waitForImageCompletion(prompt);
    await onStage('downloading');
    await this.recordTiming('downloadStartedAt');
    const filePath = await this._downloadImageResult(image);

    return {
      downloadDir: this.downloadDir,
      files: [filePath],
    };
  }

  async _clickPromptSubmitButton() {
    await this._focusPrompt();

    const exactSubmit = await this.page.$(selectors.SUBMIT_BUTTON);
    if (exactSubmit && await exactSubmit.isVisible().catch(() => false)) {
      const isDisabled = await exactSubmit.isDisabled().catch(() => false);
      if (isDisabled) {
        throw new Error('Image submit button is disabled');
      }

      await clickWithInterceptionRecovery({
        page: this.page,
        target: exactSubmit,
        logger: this.logger,
        description: 'Image submit button',
      });
      await this.recordTiming('submittedAt');
      return;
    }

    const target = await this._findButtonByLabelPatterns([
      /^submit$/i,
      /^send$/i,
      /make\s+image/i,
      /create\s+image/i,
      /generate\s+image/i,
      /redo/i,
    ]);
    if (!target) {
      throw new Error('Image submit button not found');
    }

    const isDisabled = await target.isDisabled().catch(() => false);
    if (isDisabled) {
      throw new Error('Image submit button is disabled');
    }

    await clickWithInterceptionRecovery({
      page: this.page,
      target,
      logger: this.logger,
      description: 'Image submit button',
    });
    await this.recordTiming('submittedAt');
  }

  async generateVideo(prompt, { onStage = async () => {}, promptAlreadySet = false } = {}) {
    await onStage('generating');
    const result = await this.generator.generate(0, prompt, {
      skipPromptEntry: promptAlreadySet,
      runtimeHooks: this._buildGeneratorRuntimeHooks(),
    });

    if (result.rateLimited) {
      const error = new Error(result.error || 'Rate limit detected');
      error.code = 'rate_limited';
      throw error;
    }

    if (!result.success) {
      throw new Error(result.error || 'Video generation failed');
    }

    await onStage('downloading');
    await this.postProcessor.captureVisibleVideoSource?.();
    await this.recordTiming('downloadStartedAt');
    const downloadResult = await this.postProcessor.process(0);
    if (!downloadResult.downloaded || !downloadResult.downloadPath) {
      throw new Error(downloadResult.downloadError || 'Video download failed');
    }

    return {
      downloadDir: this.downloadDir,
      files: [downloadResult.downloadPath],
    };
  }

  async _waitForImageCompletion(prompt = '') {
    const startTime = Date.now();
    let sawProgress = false;
    const timeoutMs = config.IMAGE_GENERATION_TIMEOUT || config.VIDEO_GENERATION_TIMEOUT;

    while (Date.now() - startTime < timeoutMs) {
      const progress = await this.generator._detectProgressPercentage();
      if (progress.detected && progress.percentage > 0) {
        if (!sawProgress) {
          await this.recordTiming('generationStartedAt');
        }
        sawProgress = true;
      }

      const image = await this._findLargestVisibleImage();
      const promptVisible = prompt
        ? await this._hasVisiblePromptResult(prompt)
        : false;
      if (image && (sawProgress || promptVisible || this.page.url().includes('/imagine/post/'))) {
        if (!sawProgress) {
          await this.recordTiming('generationStartedAt');
        }
        await this.recordTiming('generationReadyAt');
        return image;
      }

      if (!sawProgress) {
        const rateLimit = await this.generator._detectRateLimit();
        if (rateLimit.detected) {
          const error = new Error(rateLimit.message || 'Rate limit detected');
          error.code = 'rate_limited';
          throw error;
        }
      }

      const moderation = await this.generator._detectContentModeration();
      if (moderation.detected) {
        throw new Error(`CONTENT_MODERATED: ${moderation.message}`);
      }

      const networkError = await this.generator._detectNetworkError();
      if (networkError.detected) {
        throw new Error(`NETWORK_ERROR: ${networkError.message}`);
      }

      const generationError = await this.generator._detectGenerationError();
      if (generationError.detected) {
        throw new Error(`GENERATION_ERROR: ${generationError.message}`);
      }

      await sleep(500);
    }

    throw new Error(`TIMEOUT: Image generation exceeded ${timeoutMs / 1000}s`);
  }

  async _hasVisiblePromptResult(prompt) {
    const trimmedPrompt = String(prompt || '').trim();
    if (!trimmedPrompt) {
      return false;
    }

    return this.page.evaluate((value) => {
      const bodyText = document.body?.innerText || '';
      return bodyText.includes(value);
    }, trimmedPrompt).catch(() => false);
  }

  async _findLargestVisibleImage() {
    const elements = await this.page.$$('img, canvas');
    let best = null;

    for (const element of elements) {
      const box = await element.boundingBox().catch(() => null);
      if (!box || box.width <= 200 || box.height <= 200) {
        continue;
      }

      const tagName = await element.evaluate((node) => node.tagName).catch(() => '');
      const src = await element.evaluate((node) => node.currentSrc || node.getAttribute('src') || '').catch(() => '');
      const candidate = {
        handle: element,
        tagName,
        src,
        area: box.width * box.height,
      };

      if (!best || candidate.area > best.area) {
        best = candidate;
      }
    }

    return best;
  }

  async _downloadImageResult(image) {
    await fs.mkdir(this.downloadDir, { recursive: true });

    let fallbackExt = '.png';
    if (image.src) {
      try {
        fallbackExt = path.extname(new URL(image.src).pathname || '') || '.png';
      } catch {
        fallbackExt = '.png';
      }
    }
    const filename = `${formatTimestamp()}_${this.jobId}_image${fallbackExt}`;
    const filePath = path.join(this.downloadDir, filename);

    if (image.tagName === 'CANVAS' || !image.src) {
      await image.handle.screenshot({ path: filePath });
      return filePath;
    }

    let buffer;
    if (image.src.startsWith('blob:')) {
      const base64 = await this.page.evaluate(async (src) => {
        const response = await fetch(src);
        const arrayBuffer = await response.arrayBuffer();
        let binary = '';
        const bytes = new Uint8Array(arrayBuffer);
        for (const byte of bytes) {
          binary += String.fromCharCode(byte);
        }
        return btoa(binary);
      }, image.src);
      buffer = Buffer.from(base64, 'base64');
    } else if (image.src.startsWith('data:')) {
      buffer = decodeDataUrlToBuffer(image.src);
    } else {
      const response = await this.context.request.get(image.src);
      if (!response.ok()) {
        throw new Error(`Image download failed (${response.status()})`);
      }

      buffer = Buffer.from(await response.body());
    }

    await fs.writeFile(filePath, buffer);
    return filePath;
  }

  async _findClickableByExactLabel(label) {
    const queryBar = await this.page.$('.query-bar').catch(() => null);
    if (queryBar) {
      const scopedElements = await queryBar.$$('button, [role="button"], [role="menuitem"], [role="radio"]');
      for (const element of scopedElements) {
        const isVisible = await element.isVisible().catch(() => false);
        if (!isVisible) {
          continue;
        }

        const text = (await element.innerText().catch(() => '')).trim();
        if (text === label) {
          return element;
        }
      }
    }

    const elements = await this.page.$$('button, [role="button"], [role="menuitem"]');
    for (const element of elements) {
      const isVisible = await element.isVisible().catch(() => false);
      if (!isVisible) {
        continue;
      }

      const text = (await element.innerText().catch(() => '')).trim();
      if (text === label) {
        return element;
      }
    }

    return null;
  }

  async _findButtonByLabelPatterns(matchers) {
    const elements = await this.page.$$('button, [role="button"]');
    for (const element of elements) {
      const isVisible = await element.isVisible().catch(() => false);
      if (!isVisible) {
        continue;
      }

      const text = (await element.innerText().catch(() => '')).trim();
      const ariaLabel = (await element.getAttribute('aria-label').catch(() => '')).trim();
      const title = (await element.getAttribute('title').catch(() => '')).trim();
      const label = `${text} ${ariaLabel} ${title}`.trim();
      if (!label) {
        continue;
      }

      if (matchers.some((pattern) => pattern.test(label))) {
        return element;
      }
    }

    return null;
  }

  async isReusable() {
    if (!this.context || !this.page) {
      return false;
    }

    if (typeof this.page.isClosed === 'function' && this.page.isClosed()) {
      return false;
    }

    return this._isAuthenticated();
  }

  async resetForReuse(reason = 'completed') {
    try {
      this.logger.debug(`Resetting warm session for reuse (${reason})`);
      await this.page.goto('https://grok.com/imagine', {
        waitUntil: 'domcontentloaded',
        timeout: config.PAGE_LOAD_TIMEOUT,
      });
      await this._waitForReadyUI();

      if (!(await this._isAuthenticated())) {
        this.logger.debug('Warm session reset failed: authentication lost');
        return false;
      }

      await this._focusPrompt().catch(() => null);
      return true;
    } catch (error) {
      this.logger.debug(`Warm session reset failed: ${error.message}`);
      return false;
    }
  }

  async close() {
    if (this.sharedState?.context && this.context === this.sharedState.context) {
      const shouldClosePage = this.page && (
        typeof this.page.isClosed !== 'function' || !this.page.isClosed()
      );
      if (shouldClosePage) {
        await this.page.close?.().catch(() => {});
      }

      if (!this._sharedReleaseDone) {
        this._sharedReleaseDone = true;
        this.sharedState.refCount = Math.max(0, (this.sharedState.refCount || 1) - 1);
      }

      if (this.sharedState.refCount === 0) {
        await this.context.close().catch(() => {});
        if (this.sharedState.browser) {
          await this.sharedState.browser.close().catch(() => {});
        }
        if (this.sharedState.ownsProfileDir && this.sharedState.profileDir) {
          await fs.rm(this.sharedState.profileDir, { recursive: true, force: true }).catch(() => {});
        }
      }
      return;
    }

    if (this.context) {
      await this.context.close().catch(() => {});
    }

    if (this.browser) {
      await this.browser.close().catch(() => {});
    }

    if (this.ownsProfileDir) {
      await fs.rm(this.profileDir, { recursive: true, force: true }).catch(() => {});
    }
  }
}

export default GrokGenerationSession;
