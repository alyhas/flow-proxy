import fs from 'node:fs/promises';
import crypto from 'node:crypto';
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
  duration: '8s',
};

const BARE_FAILED_TILE_GRACE_MS = 90 * 1000;
const flowContextSessions = new Map();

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

function createRunId(now = () => new Date()) {
  return `flow_${formatRunTimestamp(now())}-${crypto.randomBytes(4).toString('hex')}`;
}

function normalizeSourceImagePaths({ imagePath, imagePaths } = {}) {
  const sourcePaths = [];
  const append = (value) => {
    if (typeof value === 'string' && value.trim()) {
      sourcePaths.push(value.trim());
    }
  };

  if (Array.isArray(imagePaths) && imagePaths.length > 0) {
    for (const candidate of imagePaths) {
      append(candidate);
    }
  } else {
    append(imagePath);
  }

  const uniquePaths = [...new Set(sourcePaths)];
  if (uniquePaths.length === 0) {
    throw new Error('imagePath is required');
  }
  if (uniquePaths.length > 3) {
    throw new Error('at most 3 source images can be provided');
  }
  return uniquePaths;
}

function toPositiveInteger(value, fallback) {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function sanitizeFlowPromptForComposer(prompt) {
  return String(prompt || '')
    .replace(/@/g, '');
}

function normalizePromptForSingleFlowGeneration(prompt) {
  return sanitizeFlowPromptForComposer(prompt)
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function createFlowGenerationFailureError(failureMessage) {
  const message = String(failureMessage || '').trim() || 'Generation failed';
  const errorMessage = /^Generation failed\b/i.test(message)
    ? message
    : `Generation failed: ${message}`;
  const error = new Error(errorMessage);
  if (/This prompt might violate our policies|harmful content|send feedback/i.test(message)) {
    error.code = 'FLOW_POLICY_VIOLATION';
  } else if (/Audio generation failed/i.test(message)) {
    error.code = 'FLOW_AUDIO_GENERATION_FAILED';
  } else {
    error.code = 'FLOW_GENERATION_FAILED';
  }
  return error;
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

function deleteFlowContextSession(key, session) {
  if (flowContextSessions.get(key) === session) {
    flowContextSessions.delete(key);
  }
}

async function acquireFlowContext({ profileDir, chromiumImpl }) {
  const key = profileContextKey(profileDir);
  let session = flowContextSessions.get(key);

  if (!session) {
    session = {
      context: null,
      launchPromise: null,
      activeLeases: 0,
      keepAlive: false,
    };
    flowContextSessions.set(key, session);
  }

  if (!session.context) {
    if (!session.launchPromise) {
      session.launchPromise = chromiumImpl.launchPersistentContext(
        profileDir,
        buildFlowLaunchOptions(),
      )
        .then((context) => {
          session.context = context;
          session.launchPromise = null;
          context.once?.('close', () => deleteFlowContextSession(key, session));
          return context;
        })
        .catch((error) => {
          deleteFlowContextSession(key, session);
          throw error;
        });
    }

    await session.launchPromise;
  }

  session.activeLeases += 1;

  return {
    key,
    session,
    context: session.context,
  };
}

async function releaseFlowContextLease(lease, {
  keepAlive = false,
  forceClose = false,
} = {}) {
  const session = flowContextSessions.get(lease.key);
  if (!session || session !== lease.session || session.context !== lease.context) {
    return;
  }

  if (keepAlive) {
    session.keepAlive = true;
  }
  if (forceClose) {
    session.keepAlive = false;
  }

  session.activeLeases = Math.max(0, session.activeLeases - 1);
  if (session.activeLeases > 0 || session.keepAlive) {
    return;
  }

  deleteFlowContextSession(lease.key, session);
  await lease.context.close().catch(() => null);
}

async function closeFlowJobPage(page) {
  if (page && !page.isClosed?.() && typeof page.close === 'function') {
    await page.close().catch(() => null);
  }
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
    acceptDownloads: true,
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
    imagePaths,
    prompt,
    flowUrl = GOOGLE_FLOW_URL,
    timeoutMs = config.FLOW_VIDEO_GENERATION_TIMEOUT,
    authWaitMs = 10 * 60 * 1000,
    simpleVideoSettings = defaultSimpleVideoSettings,
  }) {
    const sourceImagePaths = normalizeSourceImagePaths({ imagePath, imagePaths });
    const primaryImagePath = sourceImagePaths[0];
    const submittedPrompt = normalizePromptForSingleFlowGeneration(prompt);
    if (!submittedPrompt) {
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
    await this._dismissBlockingFlowAnnouncements(timeoutMs);
    await this._capture('02-project-opened');

    await this._dismissBlockingFlowAnnouncements(timeoutMs);
    await this._disableAgentMode(timeoutMs);
    await this._closeAgentPanelIfOpen(timeoutMs);
    await this._capture('03-agent-disabled');

    await this._dismissBlockingFlowAnnouncements(timeoutMs);
    await this._selectSimpleVideoMode(simpleVideoSettings, timeoutMs);
    await this._assertVideoComposerMode(timeoutMs);
    await this._closeAgentPanelIfOpen(timeoutMs);
    await this._assertAgentModeDisabled(timeoutMs);
    await this._capture('04-simple-video-mode');

    await this._setPrompt(submittedPrompt, timeoutMs);
    await this._uploadSourceImages(sourceImagePaths, timeoutMs, simpleVideoSettings);
    await this._assertVideoComposerMode(Math.min(timeoutMs, 10000));
    await this._assertSourceImagesAttachedToPrompt(sourceImagePaths, Math.min(timeoutMs, 10000));
    await this._capture('05-image-uploaded');
    await this._capture('06-prompt-ready');

    const readyMediaBaseline = await this._countReadyMediaTiles();
    const failedTileBaseline = await this._countFailedGenerationTiles();
    await this._assertSourceImagesAttachedToPrompt(sourceImagePaths, Math.min(timeoutMs, 5000));
    await this._assertVideoComposerMode(Math.min(timeoutMs, 5000));
    await this._assertAgentModeDisabled(Math.min(timeoutMs, 5000));
    await this._submitCreate(timeoutMs);
    await this._capture('07-submitted');

    let videoSources = [];
    let downloadedVideos = [];
    try {
      await this._waitForVideoReady(timeoutMs, readyMediaBaseline, { failedTileBaseline });
    } catch (error) {
      const recovered = await this._recoverGeneratedVideoAfterReadyTimeout(error, timeoutMs, {
        failedTileBaseline,
      });
      if (!recovered) {
        throw error;
      }
      videoSources = recovered.videoSources;
      downloadedVideos = recovered.downloadedVideos;
    }

    if (downloadedVideos.length === 0) {
      await this._openGeneratedVideoIfNeeded(timeoutMs);
      videoSources = await this._collectVideoSources();
      if (!videoSources.some((source) => source.kind === 'video' && (source.currentSrc || source.src))) {
        await this._openGeneratedVideoIfNeeded(timeoutMs, { force: true });
        videoSources = await this._collectVideoSources();
      }
      downloadedVideos = await this._downloadGeneratedVideos(videoSources);
      if (downloadedVideos.length === 0) {
        downloadedVideos = await this._downloadSelectedGeneratedVideoFromUi(timeoutMs);
      }
    }
    if (downloadedVideos.length === 0) {
      throw new Error('Generated video was not downloaded; refusing to return a completed Flow job without an output file');
    }
    await this._capture('08-video-ready');

    const result = {
      status: 'completed',
      createdAt: this.now().toISOString(),
      flowUrl,
      projectUrl: typeof this.page.url === 'function' ? this.page.url() : null,
      pageTitle: typeof this.page.title === 'function' ? await this.page.title().catch(() => null) : null,
      sourceImagePath: primaryImagePath,
      sourceImageName: path.basename(primaryImagePath),
      sourceImagePaths,
      sourceImageNames: sourceImagePaths.map((sourceImagePath) => path.basename(sourceImagePath)),
      promptCharacters: String(prompt).length,
      submittedPromptCharacters: submittedPrompt.length,
      promptNormalizedForSingleGeneration: submittedPrompt !== String(prompt),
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

  async _assertAgentModeDisabled(timeoutMs) {
    await this._closeAgentPanelIfOpen(timeoutMs);
    await this._disableAgentMode(timeoutMs);
    await this._closeAgentPanelIfOpen(timeoutMs);

    const [panelVisible, activeToggleVisible] = await Promise.all([
      this._agentPanelVisible(),
      this._activeAgentToggleVisible(),
    ]);

    if (panelVisible || activeToggleVisible) {
      throw new Error('Agent mode is active; refusing to submit Flow job because it can fan out into multiple credit-consuming generations');
    }
  }

  async _assertVideoComposerMode(timeoutMs) {
    const startedAt = Date.now();

    while (Date.now() - startedAt < timeoutMs) {
      const mode = await this._readComposerMode();
      if (mode.imageMode) {
        throw new Error(`Flow composer is in image mode (${mode.composerText || 'unknown'}); refusing to submit image-generation job`);
      }
      if (mode.videoMode) {
        return;
      }
      await this.page.waitForTimeout?.(250);
    }

    throw new Error('Flow composer is not in video mode; refusing to submit job');
  }

  async _readComposerMode() {
    return this.page.evaluate(() => {
      const composerModeProbe = true;
      void composerModeProbe;
      const visible = (node) => {
        const rect = node.getBoundingClientRect();
        const style = window.getComputedStyle(node);
        return rect.width > 0
          && rect.height > 0
          && style.visibility !== 'hidden'
          && style.display !== 'none';
      };
      const textOf = (node) => `${node.innerText || node.textContent || node.getAttribute('aria-label') || ''}`
        .replace(/\s+/g, ' ')
        .trim();
      const composerText = [...document.querySelectorAll('button, [role="button"], [role="textbox"], textarea, [contenteditable="true"]')]
        .filter(visible)
        .filter((node) => node.getBoundingClientRect().top > window.innerHeight * 0.5)
        .map(textOf)
        .filter(Boolean)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();
      return {
        composerText: composerText.slice(0, 300),
        imageMode: /What do you want to change\?|Nano Banana|crop_square/i.test(composerText)
          && !/\bVideo\b.*\b1x\b|crop_9_16/i.test(composerText),
        videoMode: /Video\s*[Â·.-]\s*\d+s|crop_9_16|\bVideo\b.*\b1x\b/i.test(composerText),
      };
    }).catch(() => ({
      composerText: '',
      imageMode: false,
      videoMode: false,
    }));
  }

  async _dismissBlockingFlowAnnouncements(timeoutMs) {
    let sawAnnouncement = false;

    for (let attempt = 0; attempt < 6; attempt += 1) {
      const visible = await this._blockingFlowAnnouncementVisible();
      if (!visible) {
        return sawAnnouncement;
      }
      sawAnnouncement = true;

      const target = await this.page.evaluate(() => {
        const blockingFlowAnnouncementClickProbe = true;
        void blockingFlowAnnouncementClickProbe;
        const bodyText = document.body?.innerText || '';
        if (!/Latest Flow Update|Apply to be Featured|Tools Community Gallery|Introducing Gemini Omni Flash/i.test(bodyText)) {
          return null;
        }
        const visibleNode = (node) => {
          const rect = node.getBoundingClientRect();
          const style = window.getComputedStyle(node);
          return rect.width > 0
            && rect.height > 0
            && style.visibility !== 'hidden'
            && style.display !== 'none'
            && Number(style.opacity || 1) > 0.01;
        };
        const textOf = (node) => `${node.innerText || node.textContent || ''} ${node.getAttribute('aria-label') || ''}`
          .replace(/\s+/g, ' ')
          .trim();
        const candidates = [...document.querySelectorAll('button, [role="button"]')]
          .filter(visibleNode)
          .map((node) => ({
            node,
            text: textOf(node),
            rect: node.getBoundingClientRect(),
          }))
          .filter(({ text, rect }) => {
            const centered = rect.left > window.innerWidth * 0.2
              && rect.right < window.innerWidth * 0.8
              && rect.top > window.innerHeight * 0.45;
            return centered
              && /arrow_forward|next|continue|got it|done|close/i.test(text);
          })
          .sort((left, right) => (
            right.rect.top - left.rect.top
            || right.rect.width - left.rect.width
          ));
        const candidate = candidates[0];
        if (!candidate) {
          return null;
        }
        return {
          x: candidate.rect.left + candidate.rect.width / 2,
          y: candidate.rect.top + candidate.rect.height / 2,
        };
      }).catch(() => null);

      if (target && Number.isFinite(target.x) && Number.isFinite(target.y)) {
        if (this.page.mouse?.click) {
          await this.page.mouse.click(target.x, target.y);
        } else {
          await this.page.evaluate(({ x, y }) => {
            const element = document.elementFromPoint(x, y);
            element?.click?.();
          }, target).catch(() => null);
        }
      } else {
        await this.page.keyboard?.press?.('Escape').catch(() => null);
      }

      await this.page.waitForTimeout?.(500);
    }

    return sawAnnouncement && !await this._blockingFlowAnnouncementVisible();
  }

  async _blockingFlowAnnouncementVisible() {
    return this.page.evaluate(() => {
      const blockingFlowAnnouncementVisibleProbe = true;
      void blockingFlowAnnouncementVisibleProbe;
      const bodyText = document.body?.innerText || '';
      if (!/Latest Flow Update|Apply to be Featured|Tools Community Gallery|Introducing Gemini Omni Flash/i.test(bodyText)) {
        return false;
      }
      const visibleNode = (node) => {
        const rect = node.getBoundingClientRect();
        const style = window.getComputedStyle(node);
        return rect.width > window.innerWidth * 0.25
          && rect.height > window.innerHeight * 0.25
          && rect.left > window.innerWidth * 0.1
          && rect.right < window.innerWidth * 0.9
          && rect.top < window.innerHeight * 0.35
          && style.visibility !== 'hidden'
          && style.display !== 'none'
          && Number(style.opacity || 1) > 0.01;
      };
      return [...document.querySelectorAll('div, section, [role="dialog"]')].some((node) => (
        visibleNode(node)
        && /Latest Flow Update|Apply to be Featured|Tools Community Gallery|Introducing Gemini Omni Flash/i.test(node.innerText || node.textContent || '')
      ));
    }).catch(() => false);
  }

  async _activeAgentToggleVisible() {
    return this.page.evaluate(() => {
      const bodyText = document.body?.innerText || '';
      if (/Your agent is active|Agent Instructions|Ask it to brainstorm/i.test(bodyText)) {
        return true;
      }

      function rgbBrightness(value) {
        const match = String(value || '').match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?/i);
        if (!match) {
          return null;
        }
        const red = Number(match[1]);
        const green = Number(match[2]);
        const blue = Number(match[3]);
        const alpha = match[4] == null ? 1 : Number(match[4]);
        return {
          alpha,
          value: (red * 299 + green * 587 + blue * 114) / 1000,
        };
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
        && background.alpha >= 0.5
        && background.value > 180
        && foreground.value < 140;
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
        || bodyText.includes('What would you like to do?')
        || bodyText.includes('Your agent is active')
        || bodyText.includes('Agent Instructions');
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
        this.page.getByRole('menuitem', { name: flowModelMenuPattern(merged.model) }),
        `Model "${merged.model}" not found`,
        actionTimeout,
      );
    }

    if (merged.duration) {
      await this._clickRequired(
        this.page.getByRole('tab', { name: new RegExp(`^${escapeRegExp(merged.duration)}$`, 'i') }),
        `Duration "${merged.duration}" not found`,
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

  async _uploadSourceImages(imagePaths, timeoutMs, simpleVideoSettings = defaultSimpleVideoSettings) {
    if (imagePaths.length === 1) {
      await this._uploadSourceImage(imagePaths[0], timeoutMs, simpleVideoSettings);
      return;
    }

    const actionTimeout = elementActionTimeout(timeoutMs);
    const initialAttachmentCount = await this._countComposerMediaAttachments();
    if (!await this._clickComposerAddButton(actionTimeout)) {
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
      await fileChooser.setFiles(imagePaths);
    } else {
      const uploadInput = this.page.locator(flowSelectors.uploadInput).last();
      await waitForVisible(uploadInput, Math.min(timeoutMs, 10000)).catch(() => null);
      await uploadInput.setInputFiles(imagePaths);
    }

    const imageNames = imagePaths.map((sourceImagePath) => path.basename(sourceImagePath));
    await this._waitForUploadedMediaNames(imageNames, Math.min(timeoutMs, 120000)).catch(() => null);
    await this.page.waitForTimeout?.(1000);

    for (let index = 0; index < imagePaths.length; index += 1) {
      const expectedAttachmentCount = initialAttachmentCount + index + 1;
      if (await this._waitForComposerAttachmentCountAtLeast(expectedAttachmentCount, 1000)) {
        continue;
      }

      await this._openAssetPickerIfNeeded(actionTimeout);
      await this._clearAssetSearch();
      await this._selectUploadedMediaInPicker(imagePaths[index], actionTimeout, { fallbackToAnyImage: false });
      await this.page.waitForTimeout?.(500);
      await this._clickAddToPromptIfReady(Math.min(timeoutMs, 30000));
      if (!await this._waitForComposerAttachmentCountAtLeast(expectedAttachmentCount, Math.min(timeoutMs, 30000))) {
        throw new Error(`Source image ${index + 1} was not attached to the prompt; refusing to submit partial multi-image Flow job (${imageNames[index]})`);
      }
    }
  }

  async _uploadSourceImage(imagePath, timeoutMs, simpleVideoSettings = defaultSimpleVideoSettings) {
    const actionTimeout = elementActionTimeout(timeoutMs);
    if (!await this._clickComposerAddButton(actionTimeout)) {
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
      await this._attachUploadedMediaToPrompt(imagePath, timeoutMs, simpleVideoSettings);
      sourceAttached = await this._sourceMediaAttachedToPrompt(1000);
    }
    if (sourceAttached) {
      return;
    }

    await this._waitForUploadReady(Math.min(timeoutMs, 30000)).catch(() => null);
  }

  async _clickComposerAddButton(timeoutMs) {
    const clickedByDom = await this.page.evaluate(() => {
      const visible = (node) => {
        const rect = node.getBoundingClientRect();
        const style = window.getComputedStyle(node);
        return rect.width > 0
          && rect.height > 0
          && style.visibility !== 'hidden'
          && style.display !== 'none';
      };
      const textOf = (node) => `${node.innerText || node.textContent || ''} ${node.getAttribute('aria-label') || ''}`
        .replace(/\s+/g, ' ')
        .trim();
      const candidates = [...document.querySelectorAll('button, [role="button"]')]
        .filter(visible)
        .map((node) => ({
          node,
          text: textOf(node),
          rect: node.getBoundingClientRect(),
          disabled: Boolean(node.disabled) || node.getAttribute('aria-disabled') === 'true',
        }))
        .filter((candidate) => (
          !candidate.disabled
          && candidate.rect.top > window.innerHeight * 0.5
          && candidate.rect.left < window.innerWidth * 0.55
          && /(?:add_2\s*)?Create|^\+|^add$/i.test(candidate.text)
        ))
        .sort((left, right) => (
          right.rect.top - left.rect.top
          || left.rect.left - right.rect.left
        ));

      const candidate = candidates[0];
      if (!candidate) {
        return false;
      }
      candidate.node.click();
      return true;
    }).catch(() => false);

    if (clickedByDom === true) {
      return true;
    }

    const mainComposerCreate = this.page.getByRole('button', { name: /^add_2 Create$/i });
    return clickVisibleEnabled(mainComposerCreate, { fromEnd: false, timeoutMs });
  }

  async _sourceMediaAttachedToPrompt(timeoutMs) {
    const startedAt = Date.now();

    while (Date.now() - startedAt < timeoutMs) {
      if (await this._hasComposerMediaAttachment()) {
        return true;
      }

      await this.page.waitForTimeout?.(250);
    }

    return false;
  }

  async _waitForComposerAttachmentCountAtLeast(expectedCount, timeoutMs) {
    const startedAt = Date.now();

    while (Date.now() - startedAt < timeoutMs) {
      if (await this._countComposerMediaAttachments() >= expectedCount) {
        return true;
      }
      await this.page.waitForTimeout?.(250);
    }

    return false;
  }

  async _countComposerMediaAttachments() {
    return this.page.evaluate((promptEditorSelector) => {
      const composerMediaAttachmentCountProbe = true;
      void composerMediaAttachmentCountProbe;
      const bodyText = document.body?.innerText || '';
      const inImageEditComposer = /What do you want to change\?|Nano Banana|crop_square/i.test(bodyText)
        && !/Video\s*[Ã‚Â·.-]\s*\d+s|crop_9_16/i.test(bodyText);
      if (inImageEditComposer) {
        return 0;
      }

      const visible = (node) => {
        const rect = node.getBoundingClientRect();
        const style = window.getComputedStyle(node);
        return rect.width > 0
          && rect.height > 0
          && style.visibility !== 'hidden'
          && style.display !== 'none'
          && Number(style.opacity || 1) > 0.01;
      };
      const textOf = (node) => `${node.innerText || node.textContent || ''} ${node.getAttribute('aria-label') || ''}`
        .replace(/\s+/g, ' ')
        .trim();
      let anchorRects = [...document.querySelectorAll('button, [role="button"], textarea, input, [contenteditable="true"], [role="textbox"]')]
        .filter(visible)
        .filter((node) => {
          const text = textOf(node);
          const rect = node.getBoundingClientRect();
          return rect.top > window.innerHeight * 0.45
            && (
              node.matches(promptEditorSelector)
              || /Clear prompt|add_2\s*Create|arrow_forward\s*Create|^Create$|Video\s*[Â·-]/i.test(text)
            );
        })
        .map((node) => node.getBoundingClientRect());
      const promptEditorRects = [...document.querySelectorAll(promptEditorSelector)]
        .filter(visible)
        .map((node) => node.getBoundingClientRect())
        .filter((rect) => (
          rect.bottom > window.innerHeight * 0.45
          && rect.top > window.innerHeight * 0.2
        ));
      if (promptEditorRects.length > 0) {
        anchorRects = [...anchorRects, ...promptEditorRects];
      }
      if (anchorRects.length === 0) {
        return 0;
      }

      const bounds = {
        left: Math.max(0, Math.min(...anchorRects.map((rect) => rect.left)) - 120),
        top: Math.max(0, Math.min(...anchorRects.map((rect) => rect.top)) - 80),
        right: Math.min(window.innerWidth, Math.max(...anchorRects.map((rect) => rect.right)) + 120),
        bottom: Math.min(window.innerHeight, Math.max(...anchorRects.map((rect) => rect.bottom)) + 120),
      };
      const inComposer = (rect) => {
        const centerX = rect.left + rect.width / 2;
        const centerY = rect.top + rect.height / 2;
        return centerX >= bounds.left
          && centerX <= bounds.right
          && centerY >= bounds.top
          && centerY <= bounds.bottom;
      };

      const attachmentRects = [...document.querySelectorAll('img, canvas, video')]
        .filter(visible)
        .map((node) => node.getBoundingClientRect())
        .filter((rect) => inComposer(rect))
        .filter((rect) => rect.width >= 24 && rect.height >= 24 && rect.width <= 140 && rect.height <= 140);
      const unique = new Set(attachmentRects.map((rect) => (
        `${Math.round(rect.left / 4) * 4}:${Math.round(rect.top / 4) * 4}:${Math.round(rect.width / 4) * 4}:${Math.round(rect.height / 4) * 4}`
      )));
      return unique.size;
    }, flowSelectors.promptEditor).catch(() => 0);
  }

  async _assertSourceMediaAttachedToPrompt(imagePath, timeoutMs) {
    if (await this._sourceMediaAttachedToPrompt(timeoutMs)) {
      return;
    }

    throw new Error(`Source image was not attached to the prompt; refusing to submit text-only Flow job (${path.basename(imagePath)})`);
  }

  async _assertSourceImagesAttachedToPrompt(imagePaths, timeoutMs) {
    if (imagePaths.length === 1) {
      await this._assertSourceMediaAttachedToPrompt(imagePaths[0], timeoutMs);
      return;
    }

    const attachedCount = await this._countComposerMediaAttachments();
    if (attachedCount >= imagePaths.length) {
      return;
    }

    throw new Error(`Only ${attachedCount} of ${imagePaths.length} source images were attached to the prompt; refusing to submit partial multi-image Flow job`);
  }

  async _hasComposerMediaAttachment() {
    return this.page.evaluate((promptEditorSelector) => {
      const composerMediaAttachmentProbe = true;
      void composerMediaAttachmentProbe;
      const bodyText = document.body?.innerText || '';
      const inImageEditComposer = /What do you want to change\?|Nano Banana|crop_square/i.test(bodyText)
        && !/Video\s*[Â·.-]\s*\d+s|crop_9_16/i.test(bodyText);
      if (inImageEditComposer) {
        return false;
      }
      const visible = (node) => {
        const rect = node.getBoundingClientRect();
        const style = window.getComputedStyle(node);
        return rect.width > 0
          && rect.height > 0
          && style.visibility !== 'hidden'
          && style.display !== 'none'
          && Number(style.opacity || 1) > 0.01;
      };
      const textOf = (node) => `${node.innerText || node.textContent || ''} ${node.getAttribute('aria-label') || ''}`
        .replace(/\s+/g, ' ')
        .trim();
      const visibleNodes = [...document.querySelectorAll('button, [role="button"], textarea, input, [contenteditable="true"], [role="textbox"]')]
        .filter(visible);
      let anchorRects = visibleNodes
        .filter((node) => {
          const text = textOf(node);
          const rect = node.getBoundingClientRect();
          return rect.top > window.innerHeight * 0.45
            && (
              node.matches(promptEditorSelector)
              || /Clear prompt|add_2\s*Create|arrow_forward\s*Create|^Create$|Video\s*[·-]/i.test(text)
            );
        })
        .map((node) => node.getBoundingClientRect());
      const promptEditorRects = [...document.querySelectorAll(promptEditorSelector)]
        .filter(visible)
        .map((node) => node.getBoundingClientRect())
        .filter((rect) => (
          rect.bottom > window.innerHeight * 0.45
          && rect.top > window.innerHeight * 0.2
        ));
      if (promptEditorRects.length > 0) {
        anchorRects = [...anchorRects, ...promptEditorRects];
      }

      if (anchorRects.length === 0) {
        return false;
      }

      const bounds = {
        left: Math.max(0, Math.min(...anchorRects.map((rect) => rect.left)) - 80),
        top: Math.max(0, Math.min(...anchorRects.map((rect) => rect.top)) - 80),
        right: Math.min(window.innerWidth, Math.max(...anchorRects.map((rect) => rect.right)) + 80),
        bottom: Math.min(window.innerHeight, Math.max(...anchorRects.map((rect) => rect.bottom)) + 80),
      };

      const isInComposer = (rect) => {
        const centerX = rect.left + rect.width / 2;
        const centerY = rect.top + rect.height / 2;
        return centerX >= bounds.left
          && centerX <= bounds.right
          && centerY >= bounds.top
          && centerY <= bounds.bottom;
      };

      const mediaCandidates = [...document.querySelectorAll('img, canvas, video, [style], div, span')]
        .filter(visible)
        .filter((node) => {
          const rect = node.getBoundingClientRect();
          if (!isInComposer(rect)) {
            return false;
          }
          if (rect.width < 24 || rect.height < 24 || rect.width > 180 || rect.height > 180) {
            return false;
          }

          const text = textOf(node);
          if (/^(?:add_2|arrow_forward|Create|Agent|Video|1x|close|Clear prompt|\+)$/.test(text)) {
            return false;
          }

          const style = window.getComputedStyle(node);
          const backgroundImage = style.backgroundImage || '';
          const tagName = node.tagName.toLowerCase();
          return ['img', 'canvas', 'video'].includes(tagName)
            || backgroundImage.includes('url(')
            || Boolean(node.querySelector?.('img, canvas, video'));
        });

      if (mediaCandidates.length > 0) {
        return true;
      }

      return false;
    }, flowSelectors.promptEditor).catch(() => false);
  }

  async _attachUploadedMediaToPrompt(imagePath, timeoutMs, simpleVideoSettings = defaultSimpleVideoSettings) {
    const actionTimeout = elementActionTimeout(timeoutMs);
    const addToPrompt = this.page.getByRole('button', { name: /Add to Prompt/i });

    await this._dismissGoogleAccountProfileDialog(actionTimeout);
    await this._recoverFromUploadedMediaDetailView(imagePath, actionTimeout, simpleVideoSettings);
    await this._dismissGoogleAccountProfileDialog(actionTimeout);
    await waitForVisible(addToPrompt, Math.min(timeoutMs, 30000)).catch(() => null);

    if (!await this._waitForAddToPromptReady(imagePath, Math.min(timeoutMs, 120000))) {
      await this._dismissGoogleAccountProfileDialog(actionTimeout);
      await this._selectUploadedMediaInPicker(imagePath, actionTimeout);
    }
    if (await this._sourceMediaAttachedToPrompt(1000)) {
      return;
    }

    if (await this._recoverFromUploadedMediaDetailView(imagePath, actionTimeout, simpleVideoSettings)) {
      await this._dismissGoogleAccountProfileDialog(actionTimeout);
      if (await this._sourceMediaAttachedToPrompt(3000)) {
        return;
      }
      if (await this._waitForAddToPromptReady(imagePath, Math.min(timeoutMs, 30000))) {
        await this._clickRequired(
          addToPrompt,
          'Add to Prompt button not found after image upload',
          actionTimeout,
        );
        await this.page.waitForTimeout?.(500);
        return;
      }
    }

    await this._dismissGoogleAccountProfileDialog(actionTimeout);
    await this._clickRequired(
      addToPrompt,
      'Add to Prompt button not found after image upload',
      actionTimeout,
    );
    await this.page.waitForTimeout?.(500);
  }

  async _recoverFromUploadedMediaDetailView(
    imagePath,
    timeoutMs,
    simpleVideoSettings = defaultSimpleVideoSettings,
  ) {
    const fileName = path.basename(imagePath);
    const inDetailView = await this.page.evaluate((expectedName) => {
      const uploadedMediaDetailViewProbe = true;
      void uploadedMediaDetailViewProbe;
      const bodyText = document.body?.innerText || '';
      const detailUrl = /\/edit\//i.test(location.href);
      const detailText = /What do you want to change\?|Nano Banana|Hide history|Done|Get more info about this media/i
        .test(bodyText);
      return detailText && (bodyText.includes(expectedName) || detailUrl || /What do you want to change\?/i.test(bodyText));
    }, fileName).catch(() => false);

    if (inDetailView !== true) {
      return false;
    }

    for (const locator of [
      this.page.getByRole('button', { name: /^Done$/i }),
      this.page.getByRole('button', { name: /^Back$/i }),
      this.page.getByRole('button', { name: /Go Back|arrow_back/i }),
    ]) {
      if (await clickVisibleEnabled(locator, { fromEnd: true, timeoutMs })) {
        await this.page.waitForTimeout?.(500);
        break;
      }
    }

    await this._waitForProjectEditorReady(Math.min(timeoutMs, 10000)).catch(() => null);
    await this._selectSimpleVideoMode(simpleVideoSettings, timeoutMs);
    await this._assertVideoComposerMode(timeoutMs);

    if (!await this._sourceMediaAttachedToPrompt(1000)) {
      await this._clickComposerAddButton(timeoutMs);
      await this.page.waitForTimeout?.(500);
    }

    if (await this._selectUploadedMediaInPicker(imagePath, timeoutMs)) {
      await this.page.waitForTimeout?.(300);
    }

    return true;
  }

  async _waitForUploadedMediaNames(imageNames, timeoutMs) {
    const startedAt = Date.now();
    while (Date.now() - startedAt < timeoutMs) {
      const state = await this.page.evaluate((names) => {
        const bodyText = document.body?.innerText || '';
        return {
          allVisible: names.every((name) => bodyText.includes(name)),
          progress: /\b(?:[0-9]|[1-9][0-9])%/.test(bodyText),
          failed: /\bFailed\b/i.test(bodyText),
        };
      }, imageNames).catch(() => ({ allVisible: false, progress: false, failed: false }));

      if (state.allVisible && !state.progress) {
        return true;
      }
      if (state.failed && !state.progress) {
        return false;
      }
      await this.page.waitForTimeout?.(1000);
    }
    return false;
  }

  async _openAssetPickerIfNeeded(timeoutMs) {
    const pickerOpen = await this.page.evaluate(() => {
      const bodyText = document.body?.innerText || '';
      return /Upload media|Search assets|Add to Prompt/i.test(bodyText);
    }).catch(() => false);
    if (pickerOpen) {
      return true;
    }
    if (!await this._clickComposerAddButton(timeoutMs)) {
      return false;
    }
    await this.page.waitForTimeout?.(500);
    return true;
  }

  async _clearAssetSearch() {
    await this.page.evaluate(() => {
      const visible = (node) => {
        const rect = node.getBoundingClientRect();
        const style = window.getComputedStyle(node);
        return rect.width > 0
          && rect.height > 0
          && style.visibility !== 'hidden'
          && style.display !== 'none';
      };
      const input = [...document.querySelectorAll('input, textarea, [contenteditable="true"], [role="textbox"]')]
        .filter(visible)
        .find((node) => /Search assets/i.test(`${node.getAttribute('placeholder') || ''} ${node.getAttribute('aria-label') || ''} ${node.innerText || ''}`));
      if (!input) {
        return false;
      }
      input.focus?.();
      if ('value' in input) {
        input.value = '';
      } else {
        input.textContent = '';
      }
      input.dispatchEvent(new InputEvent('input', {
        bubbles: true,
        composed: true,
        inputType: 'deleteContentBackward',
        data: null,
      }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    }).catch(() => false);
  }

  async _clickAddToPromptIfReady(timeoutMs) {
    const startedAt = Date.now();
    while (Date.now() - startedAt < timeoutMs) {
      const clicked = await this.page.evaluate(() => {
        const visible = (node) => {
          const rect = node.getBoundingClientRect();
          const style = window.getComputedStyle(node);
          return rect.width > 0
            && rect.height > 0
            && style.visibility !== 'hidden'
            && style.display !== 'none';
        };
        const textOf = (node) => `${node.innerText || node.textContent || ''} ${node.getAttribute('aria-label') || ''}`
          .replace(/\s+/g, ' ')
          .trim();
        const candidates = [...document.querySelectorAll('button, [role="button"]')]
          .filter(visible)
          .map((node) => ({
            node,
            text: textOf(node),
            rect: node.getBoundingClientRect(),
            disabled: Boolean(node.disabled) || node.getAttribute('aria-disabled') === 'true',
          }))
          .filter((candidate) => /Add to Prompt/i.test(candidate.text) && !candidate.disabled)
          .sort((left, right) => (
            right.rect.top - left.rect.top
            || right.rect.left - left.rect.left
          ));
        if (!candidates[0]) {
          return false;
        }
        candidates[0].node.click();
        return true;
      }).catch(() => false);
      if (clicked) {
        await this.page.waitForTimeout?.(500);
        return true;
      }
      await this.page.waitForTimeout?.(500);
    }
    return false;
  }

  async _dismissGoogleAccountProfileDialog(timeoutMs) {
    const startedAt = Date.now();
    let dismissed = false;

    while (Date.now() - startedAt < timeoutMs) {
      const state = await this.page.evaluate(() => {
        const googleAccountProfileDialogProbe = true;
        void googleAccountProfileDialogProbe;
        const bodyText = document.body?.innerText || '';
        const profileDialogVisible = /Google Flow credits|Get AI credits|Manage membership|Sign out/i.test(bodyText)
          && /Google/i.test(bodyText);
        if (!profileDialogVisible) {
          return { visible: false, clicked: false };
        }

        const visible = (node) => {
          const rect = node.getBoundingClientRect();
          const style = window.getComputedStyle(node);
          return rect.width > 0
            && rect.height > 0
            && style.visibility !== 'hidden'
            && style.display !== 'none'
            && Number(style.opacity || 1) > 0.01;
        };
        const textOf = (node) => `${node.innerText || node.textContent || ''} ${node.getAttribute('aria-label') || ''}`
          .replace(/\s+/g, ' ')
          .trim();
        const profileContainers = [...document.querySelectorAll('[role="dialog"], div, section')]
          .filter(visible)
          .map((node) => {
            const rect = node.getBoundingClientRect();
            return {
              node,
              rect,
              text: textOf(node),
              area: rect.width * rect.height,
            };
          })
          .filter((candidate) => (
            /Google Flow credits|Get AI credits|Manage membership|Sign out/i.test(candidate.text)
            && candidate.rect.left > window.innerWidth * 0.45
            && candidate.rect.top < window.innerHeight * 0.4
          ))
          .sort((left, right) => right.area - left.area);
        const root = profileContainers[0]?.node || document.body;
        const closeButtons = [...root.querySelectorAll('button, [role="button"]')]
          .filter(visible)
          .map((node) => ({
            node,
            rect: node.getBoundingClientRect(),
            text: textOf(node),
          }))
          .filter(({ rect, text }) => (
            /^(?:close|x|×)$/i.test(text)
            || /close/i.test(text)
            || (rect.left > window.innerWidth * 0.75 && rect.top < window.innerHeight * 0.18)
          ))
          .sort((left, right) => (
            left.rect.top - right.rect.top
            || right.rect.left - left.rect.left
          ));

        if (closeButtons[0]) {
          closeButtons[0].node.click();
          return { visible: true, clicked: true };
        }

        return { visible: true, clicked: false };
      }).catch(() => ({ visible: false, clicked: false }));

      if (!state.visible) {
        return dismissed;
      }

      dismissed = true;
      if (!state.clicked) {
        await this.page.keyboard?.press?.('Escape').catch(() => null);
      }
      await this.page.waitForTimeout?.(300);
    }

    return dismissed;
  }

  async _clickUploadedMediaByFileName(fileName, timeoutMs) {
    const startedAt = Date.now();
    while (Date.now() - startedAt < timeoutMs) {
      const clicked = await this.page.evaluate((expectedName) => {
        const visible = (node) => {
          const rect = node.getBoundingClientRect();
          const style = window.getComputedStyle(node);
          return rect.width > 0
            && rect.height > 0
            && style.visibility !== 'hidden'
            && style.display !== 'none';
        };
        const textOf = (node) => `${node.innerText || node.textContent || ''} ${node.getAttribute('aria-label') || ''}`
          .replace(/\s+/g, ' ')
          .trim();
        const candidates = [...document.querySelectorAll('button, [role="button"], [role="option"], div, span')]
          .filter(visible)
          .map((node) => {
            const rect = node.getBoundingClientRect();
            return {
              node,
              text: textOf(node),
              rect,
              area: rect.width * rect.height,
              disabled: Boolean(node.disabled) || node.getAttribute('aria-disabled') === 'true',
            };
          })
          .filter((candidate) => !candidate.disabled && candidate.text.includes(expectedName))
          .filter((candidate) => candidate.rect.left > window.innerWidth * 0.2 && candidate.rect.top > window.innerHeight * 0.1)
          .sort((left, right) => (
            left.area - right.area
            || right.rect.left - left.rect.left
            || left.rect.top - right.rect.top
          ));
        if (!candidates[0]) {
          return false;
        }
        candidates[0].node.click();
        return true;
      }, fileName).catch(() => false);

      if (clicked === true) {
        await this.page.waitForTimeout?.(300);
        return true;
      }
      await this.page.waitForTimeout?.(500);
    }
    return false;
  }

  async _selectUploadedMediaInPicker(imagePath, timeoutMs, { fallbackToAnyImage = true } = {}) {
    const fileName = path.basename(imagePath);
    const optionCandidates = [
      this.page.getByRole('option', { name: new RegExp(escapeRegExp(fileName), 'i') }),
      this.page.getByRole('button', { name: new RegExp(escapeRegExp(fileName), 'i') }),
    ];
    if (fallbackToAnyImage) {
      optionCandidates.push(
        this.page.getByRole('option', { name: /Image/i }),
        this.page.getByRole('button', { name: /Image/i }),
      );
    }

    for (const locator of optionCandidates) {
      if (await clickVisibleEnabled(locator, { fromEnd: true, timeoutMs })) {
        await this.page.waitForTimeout?.(300);
        return true;
      }
    }

    if (await this._clickUploadedMediaByFileName(fileName, Math.min(timeoutMs, 3000))) {
      return true;
    }

    return false;
  }

  async _waitForAddToPromptReady(imagePath, timeoutMs) {
    const addToPrompt = this.page.getByRole('button', { name: /Add to Prompt/i });
    const startedAt = Date.now();
    let selectedUpload = false;

    while (Date.now() - startedAt < timeoutMs) {
      await this._dismissGoogleAccountProfileDialog(Math.min(timeoutMs, 1000));
      const visibleCandidates = await locatorCandidates(addToPrompt);
      for (const candidate of visibleCandidates) {
        if (await isVisible(candidate) && await isEnabled(candidate)) {
          return true;
        }
      }

      const state = await this.page.evaluate(() => {
        const bodyText = document.body?.innerText || '';
        return {
          hasPicker: /Add to Prompt/i.test(bodyText) && /Upload media|Search assets/i.test(bodyText),
          progress: /\b(?:[0-9]|[1-9][0-9])%/.test(bodyText),
          failed: /\bFailed\b/i.test(bodyText),
        };
      }).catch(() => ({ hasPicker: false, progress: false, failed: false }));

      if (state.hasPicker && !state.progress && !state.failed && !selectedUpload) {
        selectedUpload = await this._selectUploadedMediaInPicker(imagePath, Math.min(elementActionTimeout(timeoutMs), 3000));
      }

      if (!state.hasPicker && await this._sourceMediaAttachedToPrompt(250)) {
        return true;
      }

      await this.page.waitForTimeout?.(1000);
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

    try {
      await promptEditor.fill(prompt, { timeout: Math.min(timeoutMs, 15000) });
      await this._dispatchPromptInput(prompt);
      await this.page.waitForTimeout?.(1000);
      return;
    } catch (error) {
      if (!this.page.keyboard || !promptEditor.click) {
        throw error;
      }
    }

    if (this.page.keyboard && promptEditor.click) {
      if (!await this._focusPromptEditorByPoint()) {
        await promptEditor.click();
      }
      await this.page.keyboard.press(process.platform === 'darwin' ? 'Meta+A' : 'Control+A');
      await this.page.keyboard.press('Backspace').catch(() => null);
      if (await this._pastePromptFromClipboard(prompt)) {
        await this._dispatchPromptInput(prompt);
        await this.page.waitForTimeout?.(1000);
        return;
      }

      await promptEditor.click();
      await this.page.keyboard.press(process.platform === 'darwin' ? 'Meta+A' : 'Control+A');
      await this.page.keyboard.press('Backspace').catch(() => null);
      if (this.page.keyboard.insertText) {
        await this.page.keyboard.insertText(prompt);
      } else {
        await this.page.keyboard.type(prompt, { delay: 0 });
      }
    }
    await this._dispatchPromptInput(prompt);
    await this.page.waitForTimeout?.(1000);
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
    await this._closeAssetDrawerIfOpen(actionTimeout);
    const clicked = await this._clickComposerCreateButton(actionTimeout);
    if (!clicked) {
      throw new Error('Enabled Create button not found');
    }
    await this.page.waitForTimeout?.(1000);
    if (await this._pageTextIncludes('Prompt must be provided')) {
      throw new Error('Flow rejected the prompt: prompt was not committed to the editor');
    }
    if (await this._composerStillReadyToSubmit() === true) {
      throw new Error('Flow Create click did not start generation; composer is still ready to submit');
    }
  }

  async _clickComposerCreateButton(timeoutMs) {
    const clickedByDom = await this.page.evaluate(() => {
      const visible = (node) => {
        const rect = node.getBoundingClientRect();
        const style = window.getComputedStyle(node);
        return rect.width > 0
          && rect.height > 0
          && style.visibility !== 'hidden'
          && style.display !== 'none';
      };
      const label = (node) => `${node.innerText || node.textContent || ''} ${node.getAttribute('aria-label') || ''}`
        .replace(/\s+/g, ' ')
        .trim();
      const candidates = [...document.querySelectorAll('button, [role="button"]')]
        .filter(visible)
        .map((node) => ({
          node,
          text: label(node),
          rect: node.getBoundingClientRect(),
          disabled: Boolean(node.disabled) || node.getAttribute('aria-disabled') === 'true',
        }))
        .filter((candidate) => (
          !candidate.disabled
          && candidate.rect.top > window.innerHeight * 0.45
          && candidate.rect.left > window.innerWidth * 0.45
          && candidate.rect.top < window.innerHeight - 12
          && /^(?:arrow_forward|Create|arrow_forward Create)$/i.test(candidate.text)
        ))
        .sort((left, right) => (
          right.rect.top - left.rect.top
          || right.rect.left - left.rect.left
        ));

      const candidate = candidates[0];
      if (!candidate) {
        return false;
      }
      candidate.node.click();
      return true;
    }).catch(() => false);

    if (clickedByDom === true) {
      return true;
    }

    return clickVisibleEnabled(this.page.getByRole('button', { name: /Create/i }), {
      fromEnd: true,
      timeoutMs,
    });
  }

  async _closeAssetDrawerIfOpen(timeoutMs) {
    const drawerOpen = await this.page.evaluate(() => {
      const bodyText = document.body?.innerText || '';
      return /Search assets|Upload media|No results found|All Media|View uploaded media/i.test(bodyText)
        && /Clear prompt|What do you want to create\?/i.test(bodyText);
    }).catch(() => false);

    if (drawerOpen !== true) {
      return false;
    }

    const closedByDom = await this.page.evaluate(() => {
      const visible = (node) => {
        const rect = node.getBoundingClientRect();
        const style = window.getComputedStyle(node);
        return rect.width > 0
          && rect.height > 0
          && style.visibility !== 'hidden'
          && style.display !== 'none';
      };
      const candidates = [...document.querySelectorAll('button, [role="button"]')]
        .filter(visible)
        .map((node) => ({
          node,
          text: `${node.innerText || node.textContent || ''} ${node.getAttribute('aria-label') || ''}`
            .replace(/\s+/g, ' ')
            .trim(),
          rect: node.getBoundingClientRect(),
        }))
        .filter((candidate) => (
          /^(?:cancel|close|Close)$/i.test(candidate.text)
          && candidate.rect.top < window.innerHeight * 0.6
          && candidate.rect.left > window.innerWidth * 0.35
        ))
        .sort((left, right) => (
          left.rect.top - right.rect.top
          || right.rect.left - left.rect.left
        ));
      const candidate = candidates[0];
      if (!candidate) {
        return false;
      }
      candidate.node.click();
      return true;
    }).catch(() => false);

    if (!closedByDom) {
      await this.page.keyboard?.press?.('Escape').catch(() => null);
    }

    await this.page.waitForTimeout?.(500);
    return true;
  }

  async _composerStillReadyToSubmit() {
    return this.page.evaluate(() => {
      const bodyText = document.body?.innerText || '';
      const hasPrompt = /Clear prompt/i.test(bodyText);
      if (!hasPrompt) {
        return false;
      }

      const visible = (node) => {
        const rect = node.getBoundingClientRect();
        const style = window.getComputedStyle(node);
        return rect.width > 0
          && rect.height > 0
          && style.visibility !== 'hidden'
          && style.display !== 'none';
      };
      return [...document.querySelectorAll('button, [role="button"]')]
        .filter(visible)
        .some((node) => {
          if (node.disabled || node.getAttribute('aria-disabled') === 'true') {
            return false;
          }
          const text = `${node.innerText || node.textContent || ''} ${node.getAttribute('aria-label') || ''}`
            .replace(/\s+/g, ' ')
            .trim();
          const rect = node.getBoundingClientRect();
          return /^(?:arrow_forward|Create|arrow_forward Create)$/i.test(text)
            && rect.top > window.innerHeight * 0.45
            && rect.left > window.innerWidth * 0.45;
        });
    }).catch(() => false);
  }

  async _pageTextIncludes(text) {
    return this.page.evaluate((needle) => {
      return (document.body?.innerText || '').includes(needle);
    }, text).catch(() => false);
  }

  async _waitForVideoReady(timeoutMs, readyMediaBaseline = 0, { failedTileBaseline = null } = {}) {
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
        const readyMedia = [...document.querySelectorAll('img, canvas')].filter((node) => {
          const rect = node.getBoundingClientRect();
          return rect.width >= 120
            && rect.height >= 120
            && rect.left >= 60
            && rect.top >= 60
            && rect.left < window.innerWidth * 0.7;
        });
        const readyVideoTile = [...document.querySelectorAll('button, [role="button"]')].some((node) => {
          const rect = node.getBoundingClientRect();
          const text = (node.innerText || node.textContent || node.getAttribute('aria-label') || '')
            .replace(/\s+/g, ' ')
            .trim();
          return /play_circle|play/i.test(text)
            && !/warning|failed|reuse prompt|delete/i.test(text)
            && rect.width >= 120
            && rect.height >= 120
            && rect.left >= 60
            && rect.top >= 60
            && rect.left < window.innerWidth * 0.7;
        });
        const visibleVideoPlayer = videos.some((video) => {
          const rect = video.getBoundingClientRect();
          return rect.width > 20 && rect.height > 20;
        });
        const detailDownloadReady = [...document.querySelectorAll('button, [role="button"]')].some((node) => {
          const rect = node.getBoundingClientRect();
          const text = (node.innerText || node.textContent || node.getAttribute('aria-label') || '')
            .replace(/\s+/g, ' ')
            .trim();
          return /download/i.test(text)
            && rect.top < window.innerHeight * 0.18
            && rect.left > window.innerWidth * 0.45;
        });
        const videoEditorDetailReady = detailDownloadReady
          && /Hide history|Done|Save Frame|crop_portrait/i.test(bodyText);
        const ready = readyMedia.length > readyMediaBaseline
          || readyVideoTile
          || (visibleVideoPlayer && detailDownloadReady)
          || videoEditorDetailReady;
        if (ready) {
          return true;
        }
        const stillGenerating = /\b(?:[0-9]|[1-9][0-9])%/.test(bodyText)
          || /generating|processing|queued|creating/i.test(bodyText);
        if (stillGenerating) {
          return false;
        }
      },
      {
        videoSelector: flowSelectors.video,
        readyMediaBaseline,
      },
      {
        timeout: timeoutMs,
      },
    ).catch(async (error) => {
      const failureMessage = await this._readFlowGenerationFailureMessage({
        failedTileBaseline,
        detectBareFailedTile: true,
      });
      if (failureMessage) {
        throw createFlowGenerationFailureError(failureMessage);
      }
      throw error;
    });

    try {
      await Promise.race([
        waitForReady,
        this._waitForFlowGenerationFailure(timeoutMs, () => settled, { failedTileBaseline }),
      ]);
    } finally {
      settled = true;
    }
  }

  async _recoverGeneratedVideoAfterReadyTimeout(error, timeoutMs, {
    failedTileBaseline = null,
  } = {}) {
    if (!/Timeout/i.test(String(error?.message || error || ''))) {
      return null;
    }

    const failureMessage = await this._readFlowGenerationFailureMessage({
      failedTileBaseline,
      detectBareFailedTile: true,
    });
    if (failureMessage) {
      throw createFlowGenerationFailureError(failureMessage);
    }

    if (!await this._hasGeneratedVideoDetailDownload()) {
      await this._openGeneratedVideoIfNeeded(timeoutMs, { force: true });
    }
    await this._waitForDownloadableGeneratedVideo(timeoutMs);
    let videoSources = await this._collectVideoSources();
    let downloadedVideos = [];

    try {
      downloadedVideos = await this._downloadGeneratedVideos(videoSources);
    } catch {
      downloadedVideos = [];
    }

    if (downloadedVideos.length === 0) {
      downloadedVideos = await this._downloadSelectedGeneratedVideoFromUi(timeoutMs);
    }
    if (downloadedVideos.length === 0) {
      return null;
    }

    if (!videoSources.some((source) => source.kind === 'video' && (source.currentSrc || source.src))) {
      videoSources = await this._collectVideoSources().catch(() => videoSources);
    }

    return {
      videoSources,
      downloadedVideos,
    };
  }

  async _waitForDownloadableGeneratedVideo(timeoutMs) {
    const startedAt = Date.now();
    const maxWaitMs = Math.min(toPositiveInteger(timeoutMs, config.DOWNLOAD_TIMEOUT), 120000);

    while (Date.now() - startedAt < maxWaitMs) {
      const ready = await this.page.evaluate((videoSelector) => {
        const visible = (node) => {
          const rect = node.getBoundingClientRect();
          const style = window.getComputedStyle(node);
          return rect.width > 0
            && rect.height > 0
            && style.visibility !== 'hidden'
            && style.display !== 'none';
        };
        const textOf = (node) => `${node.innerText || node.textContent || ''} ${node.getAttribute('aria-label') || ''}`
          .replace(/\s+/g, ' ')
          .trim();
        const videos = [...document.querySelectorAll(videoSelector)];
        const bodyText = document.body?.innerText || '';
        const hasVideoSource = videos.some((video) => Boolean(
          video.currentSrc
          || video.src
          || video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA,
        ));
        const hasVisibleVideoPlayer = videos.some((video) => {
          const rect = video.getBoundingClientRect();
          return rect.width > 20 && rect.height > 20;
        });
        const hasVideoDetailDownload = [...document.querySelectorAll('button, [role="button"]')]
          .filter(visible)
          .some((node) => {
            const rect = node.getBoundingClientRect();
            const text = textOf(node);
            return /download/i.test(text)
              && (
                (rect.top < window.innerHeight * 0.18 && rect.left > window.innerWidth * 0.45)
                || (rect.left > window.innerWidth * 0.55 && rect.top < window.innerHeight * 0.5)
              );
          });
        const hasEditorVideoDetail = hasVideoDetailDownload
          && /Hide history|Done|Save Frame|crop_portrait/i.test(bodyText);

        return hasVideoSource || (hasVisibleVideoPlayer && hasVideoDetailDownload) || hasEditorVideoDetail;
      }, flowSelectors.video).catch(() => false);

      if (ready) {
        return true;
      }

      await this.page.waitForTimeout?.(1000);
    }

    return false;
  }

  async _hasGeneratedVideoDetailDownload() {
    return this.page.evaluate(() => {
      const generatedVideoDetailDownloadProbe = true;
      void generatedVideoDetailDownloadProbe;
      const bodyText = document.body?.innerText || '';
      if (!/Hide history|Done|Save Frame|crop_portrait/i.test(bodyText)) {
        return false;
      }
      const visible = (node) => {
        const rect = node.getBoundingClientRect();
        const style = window.getComputedStyle(node);
        return rect.width > 0
          && rect.height > 0
          && style.visibility !== 'hidden'
          && style.display !== 'none';
      };
      const textOf = (node) => `${node.innerText || node.textContent || ''} ${node.getAttribute('aria-label') || ''}`
        .replace(/\s+/g, ' ')
        .trim();
      return [...document.querySelectorAll('button, [role="button"]')]
        .filter(visible)
        .some((node) => {
          const rect = node.getBoundingClientRect();
          return /download/i.test(textOf(node))
            && rect.top < window.innerHeight * 0.18
            && rect.left > window.innerWidth * 0.45;
        });
    }).catch(() => false);
  }

  async _waitForFlowGenerationFailure(timeoutMs, shouldStop = () => false, {
    failedTileBaseline = null,
    bareFailedTileGraceMs = BARE_FAILED_TILE_GRACE_MS,
  } = {}) {
    const startedAt = Date.now();
    while (!shouldStop() && Date.now() - startedAt < timeoutMs) {
      const elapsedMs = Date.now() - startedAt;
      const failureMessage = await this._readFlowGenerationFailureMessage({
        failedTileBaseline,
        detectBareFailedTile: elapsedMs >= bareFailedTileGraceMs,
      });
      if (failureMessage) {
        throw createFlowGenerationFailureError(failureMessage);
      }
      await this.page.waitForTimeout?.(1000);
    }
  }

  async _readFlowGenerationFailureMessage({
    failedTileBaseline = null,
    detectBareFailedTile = false,
  } = {}) {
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

    if (/This prompt might violate our policies/i.test(normalized)) {
      const policyStart = normalized.search(/This prompt might violate our policies/i);
      const policyText = normalized.slice(Math.max(0, policyStart));
      const match = policyText.match(/This prompt might violate our policies[^.]*\.\s*Please try a different prompt or send feedback\./i);
      return match?.[0]?.trim() || 'This prompt might violate Flow policies';
    }

    if (/(?:Video|Image|Generation) generation failed/i.test(normalized)) {
      const failureStart = normalized.search(/(?:Video|Image|Generation) generation failed/i);
      const failureText = normalized.slice(Math.max(0, failureStart));
      const match = failureText.match(/[^.!?]*(?:(?:Video|Image|Generation) generation failed|Please try a different prompt)[^.!?]*[.!?]?/i);
      return match?.[0]?.trim() || 'Generation failed';
    }

    if (detectBareFailedTile && Number.isFinite(failedTileBaseline)) {
      const failedTileCount = await this._countFailedGenerationTiles();
      if (failedTileCount > failedTileBaseline) {
        return 'Generation failed. Please try a different prompt.';
      }
    }

    if (detectBareFailedTile && /warning\s+Failed/i.test(normalized) && /Reuse Prompt|Retry/i.test(normalized)) {
      return 'Generation failed. Please try a different prompt.';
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

  async _countFailedGenerationTiles() {
    return this.page.evaluate(() => {
      const failedGenerationTileProbe = true;
      const visible = (node) => {
        const rect = node.getBoundingClientRect();
        const style = window.getComputedStyle(node);
        return rect.width > 0
          && rect.height > 0
          && style.visibility !== 'hidden'
          && style.display !== 'none';
      };
      const textOf = (node) => `${node.innerText || node.textContent || ''} ${node.getAttribute('aria-label') || ''}`
        .replace(/\s+/g, ' ')
        .trim();

      return [...document.querySelectorAll('button, [role="button"]')].filter((node) => {
        if (!visible(node)) {
          return false;
        }
        const rect = node.getBoundingClientRect();
        const text = textOf(node);
        return failedGenerationTileProbe
          && /\bFailed\b/i.test(text)
          && /warning|reuse prompt|delete|move to trash/i.test(text)
          && rect.width >= 120
          && rect.height >= 120
          && rect.left >= 60
          && rect.top >= 60
          && rect.left < window.innerWidth * 0.7;
      }).length;
    }).catch(() => 0);
  }

  async _hasVideoSource() {
    return this.page.evaluate((videoSelector) => {
      return [...document.querySelectorAll(videoSelector)].some((video) => {
        return Boolean(video.currentSrc || video.src || video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA);
      });
    }, flowSelectors.video).catch(() => false);
  }

  async _openGeneratedVideoIfNeeded(timeoutMs, { force = false } = {}) {
    if (!force && await this._hasVideoSource()) {
      return false;
    }

    const target = await this.page.evaluate(() => {
      const visible = (node) => {
        const rect = node.getBoundingClientRect();
        const style = window.getComputedStyle(node);
        return rect.width > 0
          && rect.height > 0
          && style.visibility !== 'hidden'
          && style.display !== 'none';
      };
      const textOf = (node) => `${node.innerText || node.textContent || ''} ${node.getAttribute('aria-label') || ''}`
        .replace(/\s+/g, ' ')
        .trim();
      const candidates = [...document.querySelectorAll('button, [role="button"]')]
        .filter(visible)
        .map((node) => ({
          node,
          text: textOf(node),
          rect: node.getBoundingClientRect(),
        }))
        .filter((candidate) => (
          /play_circle|play/i.test(candidate.text)
          && !/warning|failed|reuse prompt|delete/i.test(candidate.text)
          && candidate.rect.width >= 120
          && candidate.rect.height >= 120
          && candidate.rect.left >= 60
          && candidate.rect.top >= 60
          && candidate.rect.left < window.innerWidth * 0.7
          && candidate.rect.top < window.innerHeight - 120
        ))
        .sort((left, right) => (
          left.rect.top - right.rect.top
          || left.rect.left - right.rect.left
        ));

      const candidate = candidates[0];
      if (!candidate) {
        return null;
      }

      return {
        x: candidate.rect.left + candidate.rect.width / 2,
        y: candidate.rect.top + candidate.rect.height / 2,
      };
    }).catch(() => null);

    if (!target || !Number.isFinite(target.x) || !Number.isFinite(target.y)) {
      return false;
    }

    if (this.page.mouse?.click) {
      await this.page.mouse.click(target.x, target.y);
    } else {
      await this.page.evaluate(({ x, y }) => {
        const element = document.elementFromPoint(x, y);
        element?.click?.();
      }, target).catch(() => null);
    }

    await this.page.waitForFunction(
      (videoSelector) => {
        return [...document.querySelectorAll(videoSelector)].some((video) => {
          return Boolean(video.currentSrc || video.src || video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA);
        });
      },
      flowSelectors.video,
      {
        timeout: Math.min(toPositiveInteger(timeoutMs, config.ELEMENT_WAIT_TIMEOUT), 15000),
      },
    ).catch(() => null);
    await this.page.waitForTimeout?.(1000);
    return true;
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
      .filter((source) => source.kind === 'video' && (source.currentSrc || source.src))
      .slice(0, 1);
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

  async _downloadSelectedGeneratedVideoFromUi(timeoutMs) {
    if (!this.page.waitForEvent || !this.evidenceWriter.writeBinaryArtifact) {
      return [];
    }

    const target = await this.page.evaluate(() => {
      const visible = (node) => {
        const rect = node.getBoundingClientRect();
        const style = window.getComputedStyle(node);
        return rect.width > 0
          && rect.height > 0
          && style.visibility !== 'hidden'
          && style.display !== 'none';
      };
      const textOf = (node) => `${node.innerText || node.textContent || ''} ${node.getAttribute('aria-label') || ''}`
        .replace(/\s+/g, ' ')
        .trim();
      const candidates = [...document.querySelectorAll('button, [role="button"]')]
        .filter(visible)
        .map((node) => ({
          node,
          text: textOf(node),
          rect: node.getBoundingClientRect(),
        }))
        .filter((candidate) => (
          /download/i.test(candidate.text)
          && candidate.rect.left > window.innerWidth * 0.55
          && candidate.rect.top < window.innerHeight * 0.5
        ))
        .sort((left, right) => (
          left.rect.top - right.rect.top
          || left.rect.left - right.rect.left
        ));

      const candidate = candidates[0];
      if (!candidate) {
        return null;
      }

      return {
        x: candidate.rect.left + candidate.rect.width / 2,
        y: candidate.rect.top + candidate.rect.height / 2,
      };
    }).catch(() => null);

    if (!target || !Number.isFinite(target.x) || !Number.isFinite(target.y)) {
      return [];
    }

    const startedAt = Date.now();
    const maxWaitMs = Math.min(toPositiveInteger(timeoutMs, config.DOWNLOAD_TIMEOUT), 120000);
    const attempts = [
      'mouse',
      'dom',
      'mouse',
    ];

    for (const clickMode of attempts) {
      const remainingMs = maxWaitMs - (Date.now() - startedAt);
      if (remainingMs <= 0) {
        break;
      }

      const downloadPromise = this.page.waitForEvent('download', {
        timeout: Math.max(1000, Math.min(remainingMs, 45000)),
      }).catch(() => null);

      if (clickMode === 'mouse' && this.page.mouse?.click) {
        await this.page.mouse.click(target.x, target.y, { delay: 50 }).catch(() => null);
      } else {
        await this.page.evaluate(({ x, y }) => {
          const element = document.elementFromPoint(x, y);
          element?.click?.();
        }, target).catch(() => null);
      }

      const download = await downloadPromise;
      if (!download) {
        await this.page.waitForTimeout?.(750);
        continue;
      }

      const saved = await this._saveUiDownloadArtifact(download);
      if (saved) {
        return [saved];
      }
    }

    return [];
  }

  async _saveUiDownloadArtifact(download) {
    let suggestedName = '';
    if (typeof download.suggestedFilename === 'function') {
      try {
        suggestedName = await download.suggestedFilename();
      } catch {
        suggestedName = '';
      }
    }
    const safeSuggestedName = path.basename(suggestedName || 'generated-video-1.mp4');
    const sanitizedSuggestedName = safeSuggestedName.replace(/[^a-z0-9._-]+/gi, '-') || 'generated-video-1.mp4';
    const fileName = /\.[a-z0-9]+$/i.test(sanitizedSuggestedName)
      ? sanitizedSuggestedName
      : 'generated-video-1.mp4';

    if (typeof download.saveAs === 'function' && this.evidenceWriter.outputDir) {
      try {
        await fs.mkdir(this.evidenceWriter.outputDir, { recursive: true });
        const filePath = path.join(this.evidenceWriter.outputDir, fileName);
        await download.saveAs(filePath);
        const stat = await fs.stat(filePath);
        if (!stat.size) {
          throw new Error('Generated video UI download returned an empty body');
        }

        return {
          sourceIndex: 0,
          url: typeof download.url === 'function' ? download.url() : null,
          statusCode: null,
          contentType: 'video/mp4',
          filePath,
          sizeBytes: stat.size,
        };
      } catch {
        // Fall back to Playwright's temporary download path below.
      }
    }

    const tempPath = typeof download.path === 'function'
      ? await download.path().catch(() => null)
      : null;
    if (!tempPath) {
      return null;
    }

    const body = await fs.readFile(tempPath);
    if (!body?.length) {
      throw new Error('Generated video UI download returned an empty body');
    }
    const filePath = await this.evidenceWriter.writeBinaryArtifact(fileName, body);

    return {
      sourceIndex: 0,
      url: typeof download.url === 'function' ? download.url() : null,
      statusCode: null,
      contentType: 'video/mp4',
      filePath,
      sizeBytes: body.length,
    };
  }

  async _capture(label) {
    const evidence = await this.evidenceWriter.capture(this.page, label);
    this.evidence.push(evidence);
    return evidence;
  }
}

export async function runGoogleFlowImageToVideo({
  imagePath,
  imagePaths,
  prompt,
  profileDir = buildDefaultFlowProfileDir(),
  outputDir = path.join(config.PROJECT_ROOT, 'output', 'google-flow'),
  flowUrl = GOOGLE_FLOW_URL,
  timeoutMs = config.FLOW_VIDEO_GENERATION_TIMEOUT,
  authWaitMs = 10 * 60 * 1000,
  simpleVideoSettings = defaultSimpleVideoSettings,
  keepOpenMs = 0,
  keepOpen = false,
  closePageAfterRun = !keepOpen,
  waitForCloseSignal = keepOpen,
  logger = console,
  now = () => new Date(),
  chromiumImpl = chromium,
} = {}) {
  const sourceImagePaths = normalizeSourceImagePaths({ imagePath, imagePaths });
  const primaryImagePath = sourceImagePaths[0];
  if (!prompt || !String(prompt).trim()) {
    throw new Error('prompt is required');
  }

  for (const sourceImagePath of sourceImagePaths) {
    await fs.access(sourceImagePath);
  }
  await fs.mkdir(profileDir, { recursive: true });

  const runId = createRunId(now);
  const runOutputDir = path.join(outputDir, runId);
  const evidenceWriter = new FlowEvidenceWriter({ outputDir: runOutputDir });
  const lease = await acquireFlowContext({
    profileDir,
    chromiumImpl,
  });
  const { context } = lease;
  const page = await context.newPage();
  page.setDefaultTimeout?.(config.ELEMENT_WAIT_TIMEOUT);
  page.setDefaultNavigationTimeout?.(config.PAGE_LOAD_TIMEOUT);

  let leaseReleased = false;
  async function releaseLease(options = {}) {
    if (leaseReleased) {
      return;
    }
    leaseReleased = true;
    await releaseFlowContextLease(lease, options);
  }

  try {
    const automation = new GoogleFlowAutomation({
      page,
      evidenceWriter,
      logger,
      now,
    });

    const result = await automation.runImageToVideo({
      imagePath: primaryImagePath,
      imagePaths: sourceImagePaths,
      prompt,
      flowUrl,
      timeoutMs: toPositiveInteger(timeoutMs, config.FLOW_VIDEO_GENERATION_TIMEOUT),
      authWaitMs: toPositiveInteger(authWaitMs, 10 * 60 * 1000),
      simpleVideoSettings,
    });

    if (keepOpen && waitForCloseSignal) {
      logger.info?.('Keeping the Google Flow browser open. Press Ctrl+C to close it.');
      await new Promise((resolve) => {
        process.once('SIGINT', resolve);
        process.once('SIGTERM', resolve);
      });
      await releaseLease({ forceClose: true });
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
      sourceImagePath: primaryImagePath,
      sourceImageName: path.basename(primaryImagePath),
      sourceImagePaths,
      sourceImageNames: sourceImagePaths.map((sourceImagePath) => path.basename(sourceImagePath)),
      error: {
        message: error.message,
        code: error.code || null,
      },
    };
    await evidenceWriter.writeResult(failureResult).catch(() => null);
    throw error;
  } finally {
    if (closePageAfterRun) {
      await closeFlowJobPage(page);
    }
    await releaseLease({ keepAlive: keepOpen && !waitForCloseSignal });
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

export function flowModelMenuPattern(model) {
  const normalized = String(model || '').toLowerCase();
  if (normalized.includes('omni')) {
    return /(?:Gemini\s*)?Omni\s*Flash/i;
  }
  if (normalized.includes('lite') && /lower\s*priority/.test(normalized)) {
    return /Veo\s*3\.1\s*-?\s*Lite[\s\S]*\[\s*Lower\s+Priority\s*\]/i;
  }
  if (normalized.includes('lite')) {
    return /Veo\s*3\.1\s*-?\s*Lite(?![\s\S]*\bLower\s+Priority\b)/i;
  }
  if (normalized.includes('quality')) {
    return /Veo\s*3\.1\s*-?\s*Quality/i;
  }
  if (normalized.includes('fast')) {
    return /Veo\s*3\.1\s*-?\s*Fast/i;
  }
  return new RegExp(escapeRegExp(model), 'i');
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
