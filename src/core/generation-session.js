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
    this.profileDir = profileDir || path.join(cacheDir, 'worker-profile');
    this.ownsProfileDir = ownsProfileDir ?? !profileDir;

    this.context = null;
    this.browser = null;
    this.page = null;
    this.generator = null;
    this.postProcessor = null;
    this._sharedReleaseDone = false;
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
    try {
      await this.page.waitForSelector(selectors.PROMPT_INPUT, { timeout });
    } catch (error) {
      await hideBlockingInteractionOverlays(this.page, this.logger, 'Ready UI prompt wait');
      await this.page.waitForSelector(selectors.PROMPT_INPUT, { timeout });
    }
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
    const promptInput = await this.page.$(selectors.PROMPT_INPUT);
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
    await this.page.waitForFunction(() => {
      const bodyText = document.body?.innerText || '';
      return /(?:\b6s\b|\b10s\b|\b480p\b|\b720p\b)/i.test(bodyText);
    }, undefined, {
      timeout: 2000,
    }).catch(() => null);
  }

  async _waitForImageModeReady() {
    await this.page.waitForSelector(selectors.PROMPT_INPUT, {
      timeout: 1000,
    }).catch(() => null);
  }

  async _waitForUploadReady() {
    await this.page.waitForFunction((selector) => {
      const inputs = [...document.querySelectorAll(selector)];
      return inputs.some((input) => input.files && input.files.length > 0);
    }, selectors.UPLOAD_FILE_INPUT, {
      timeout: 5000,
    }).catch(() => null);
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
      if (!alreadySelected) {
        await this._waitForVideoModeReady();
      }
      return;
    }

    if (!alreadySelected) {
      await this._waitForImageModeReady();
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
    let uploadInput = await this.page.$(selectors.UPLOAD_FILE_INPUT);
    if (!uploadInput) {
      await this._focusPrompt();
      const uploadButton = await this.page.$(selectors.UPLOAD_BUTTON);
      if (uploadButton) {
        await clickWithInterceptionRecovery({
          page: this.page,
          target: uploadButton,
          logger: this.logger,
          description: 'Upload button',
        });
      }

      uploadInput = await this.page.waitForSelector(selectors.UPLOAD_FILE_INPUT, {
        timeout: 1000,
      }).catch(() => null);
    }

    if (!uploadInput) {
      throw new Error('Upload input not found');
    }

    await uploadInput.setInputFiles(filePath);
    await this._waitForUploadReady();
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
