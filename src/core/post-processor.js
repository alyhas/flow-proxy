import fs from 'fs/promises';
import path from 'path';
import config, { selectors } from '../config.js';

function decodeDataUrlToBuffer(dataUrl) {
  const match = /^data:([^,]*?),(.*)$/i.exec(dataUrl || '');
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

/**
 * Sleep utility
 */
function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * Format timestamp for filenames (YYMMDD-HHmmss)
 */
function formatTimestamp(date = new Date()) {
  const year = String(date.getFullYear()).slice(-2);
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  const seconds = String(date.getSeconds()).padStart(2, '0');
  return `${year}${month}${day}-${hours}${minutes}${seconds}`;
}

/**
 * Get video duration in whole seconds from the page's video element.
 * @param {import('playwright').Page} page
 * @returns {Promise<number>} Duration in seconds (rounded), or 0 if unavailable
 */
async function getVideoDurationSeconds(page) {
  try {
    const dur = await page.evaluate((sel) => {
      const videos = document.querySelectorAll(sel);
      for (const v of videos) {
        if ((v.currentSrc || v.src) && v.duration > 0) return v.duration;
      }
      return 0;
    }, selectors.VIDEO_CONTAINER);
    return Math.round(dur);
  } catch {
    return 0;
  }
}

/**
 * PostProcessor - handles download, upscale, and delete operations after successful video generation
 */
export class PostProcessor {
  /**
   * @param {import('playwright').Page} page - Playwright page instance
   * @param {import('../utils/logger.js').Logger} logger - Logger instance
   * @param {Object} options - Configuration options
   * @param {boolean} options.autoDownload - Whether to download videos
   * @param {boolean} options.autoUpscale - Whether to upscale videos to HD
   * @param {boolean} options.autoDelete - Whether to delete videos after download
   * @param {string} options.downloadDir - Directory to save downloads
   * @param {string} options.jobName - Job name for logging
   */
  constructor(page, logger, options = {}) {
    this.page = page;
    this.logger = logger;
    this.autoDownload = options.autoDownload || false;
    this.autoUpscale = options.autoUpscale || false;
    this.autoDelete = options.autoDelete || false;
    this.downloadDir = options.downloadDir || config.DOWNLOAD_DIR;
    this.jobName = options.jobName || 'unknown';
    this.downloadDirCreated = false;
    this._knownUUIDs = new Set(); // Track UUIDs seen in this session for faster dedup
    this._existingDownloadsByUuid = null;
    this._rememberedVideoSourceUrl = null;
    this._lastResolvedVideoSourceWasRemembered = false;
    this._capturedMediaSource = null;
    this._mediaResponseListener = null;
    this._mediaResponseTarget = null;
    this.directSourceSettleMs = Number.isFinite(options.directSourceSettleMs)
      ? Math.max(0, options.directSourceSettleMs)
      : 4000;
    this.directSourcePollMs = Number.isFinite(options.directSourcePollMs)
      ? Math.max(0, options.directSourcePollMs)
      : 250;
    this._attachMediaResponseCapture();
  }

  configureRun({
    downloadDir,
    jobName,
    logger,
  } = {}) {
    if (downloadDir) {
      this.downloadDir = downloadDir;
    }

    if (jobName) {
      this.jobName = jobName;
    }

    if (logger) {
      this.logger = logger;
    }

    this.downloadDirCreated = false;
    this._knownUUIDs = new Set();
    this._existingDownloadsByUuid = null;
    this._rememberedVideoSourceUrl = null;
    this._lastResolvedVideoSourceWasRemembered = false;
    this._capturedMediaSource = null;
  }

  /**
   * Process post-generation actions (download, upscale, and/or delete)
   * @param {number} index - Attempt index for logging
   * @returns {Promise<Object>} Result with download/upscale/delete status
   */
  async process(index) {
    const result = {
      downloaded: false,
      downloadPath: null,
      fileSize: null,
      upscaled: false,
      upscaleDownloadPath: null,
      upscaleFileSize: null,
      upscaleError: null,
      deleted: false,
      downloadError: null,
      deleteError: null,
    };

    // Step 1: Download original video if enabled
    if (this.autoDownload) {
      const downloadResult = await this._downloadWithRetry(index);
      result.downloaded = downloadResult.success;
      result.downloadPath = downloadResult.filePath;
      result.fileSize = downloadResult.fileSize;
      result.downloadError = downloadResult.error;
    }

    // Step 2: Upscale if enabled AND original download succeeded
    if (this.autoUpscale) {
      if (!this.autoDownload || result.downloaded) {
        await sleep(config.POST_DOWNLOAD_DELAY);
        const upscaleResult = await this._upscaleWithRetry(index, result.downloadPath);
        result.upscaled = upscaleResult.success;
        result.upscaleDownloadPath = upscaleResult.filePath;
        result.upscaleFileSize = upscaleResult.fileSize;
        result.upscaleError = upscaleResult.error;
      } else {
        result.upscaleError = 'Skipped - original download failed';
      }
    }

    // Step 3: Delete only if ALL enabled operations succeeded
    if (this.autoDelete) {
      const canDelete =
        (!this.autoDownload || result.downloaded) &&
        (!this.autoUpscale || result.upscaled);

      if (canDelete) {
        await sleep(config.POST_DOWNLOAD_DELAY);
        const deleteResult = await this._deleteWithRetry(index);
        result.deleted = deleteResult.success;
        result.deleteError = deleteResult.error;
      } else {
        if (!result.downloaded) {
          result.deleteError = 'Skipped - download failed';
        } else if (!result.upscaled) {
          result.deleteError = 'Skipped - upscale failed';
        }
      }
    }

    return result;
  }

  /**
   * Check if current video is already HD
   * @returns {Promise<boolean>} True if HD badge is detected
   */
  async isHD() {
    const result = await this._detectHDBadge();
    return result.detected;
  }

  /**
   * Process an existing video (for cleanup workflow)
   * Handles both HD and non-HD videos appropriately
   * @param {number} index - Index for logging
   * @returns {Promise<Object>} Result with download/upscale/delete status
   */
  async processExistingVideo(index) {
    const result = {
      downloaded: false,
      downloadPath: null,
      fileSize: null,
      upscaled: false,
      upscaleDownloadPath: null,
      upscaleFileSize: null,
      upscaleError: null,
      deleted: false,
      downloadError: null,
      deleteError: null,
      alreadyHD: false,
    };

    // Check if video is already HD
    const isAlreadyHD = await this.isHD();
    result.alreadyHD = isAlreadyHD;

    if (isAlreadyHD) {
      // Video is already HD - just download HD version and delete
      this.logger.debug(`[Cleanup ${index + 1}] Video already HD, downloading HD version`);
      
      const hdDownloadResult = await this._downloadHDVideo(index, null);
      result.downloaded = hdDownloadResult.success;
      result.downloadPath = hdDownloadResult.filePath;
      result.fileSize = hdDownloadResult.fileSize;
      result.downloadError = hdDownloadResult.error;
      result.upscaled = true; // Mark as upscaled since it was already HD
      result.upscaleDownloadPath = hdDownloadResult.filePath;
      result.upscaleFileSize = hdDownloadResult.fileSize;

      // Delete if enabled and download succeeded
      if (this.autoDelete && result.downloaded) {
        await sleep(config.POST_DOWNLOAD_DELAY);
        const deleteResult = await this._deleteWithRetry(index);
        result.deleted = deleteResult.success;
        result.deleteError = deleteResult.error;
      } else if (!result.downloaded) {
        result.deleteError = 'Skipped - download failed';
      }
    } else {
      // Video is not HD - use full process() flow (download original, upscale, download HD, delete)
      this.logger.debug(`[Cleanup ${index + 1}] Video not HD, running full download/upscale/delete flow`);
      const fullResult = await this.process(index);
      Object.assign(result, fullResult);
    }

    return result;
  }

  /**
   * Download with retry logic
   * @private
   */
  async _downloadWithRetry(index) {
    let lastError = null;

    for (let attempt = 1; attempt <= config.DOWNLOAD_RETRY_MAX; attempt++) {
      try {
        const result = await this._performDownload(index);
        if (result.success) {
          return result;
        }
        lastError = result.error;
      } catch (error) {
        lastError = error.message;
      }

      if (attempt < config.DOWNLOAD_RETRY_MAX) {
        this.logger.debug(`[Attempt ${index + 1}] Download retry ${attempt}/${config.DOWNLOAD_RETRY_MAX} failed, waiting ${config.DOWNLOAD_RETRY_DELAY}ms`);
        await sleep(config.DOWNLOAD_RETRY_DELAY);
      }
    }

    return {
      success: false,
      filePath: null,
      fileSize: null,
      error: `Download failed after ${config.DOWNLOAD_RETRY_MAX} retries - ${lastError}`,
    };
  }

  /**
   * Perform a single download attempt
   * @private
   */
  async _performDownload(index) {
    // Ensure download directory exists
    if (!this.downloadDirCreated) {
      await fs.mkdir(this.downloadDir, { recursive: true });
      this.downloadDirCreated = true;
    }

    // Extract video UUID for deduplication
    const uuid = await this._extractVideoUUID();
    const uuid8 = uuid ? uuid.substring(0, 8) : 'unknown';

    // Check for duplicates
    const duplicateCheck = await this._checkForDuplicate(uuid8);

    // Get video duration for filename
    const durationSec = await getVideoDurationSeconds(this.page);
    const durTag = durationSec > 0 ? `${durationSec}s` : 'unknown';

    // Generate filename: YYMMDD-HHmmss_UUID8_DURs.mp4
    const timestamp = formatTimestamp();
    const baseFilename = `${timestamp}_${uuid8}_${durTag}.mp4`;
    const filename = duplicateCheck.isDuplicate ? `DUPLICATE_${baseFilename}` : baseFilename;
    const filePath = path.join(this.downloadDir, filename);

    if (duplicateCheck.isDuplicate) {
      this.logger.warn(`[Attempt ${index + 1}] Duplicate detected (UUID ${uuid8} exists in ${duplicateCheck.existingFile}), saving as ${filename}`);
    }

    const directDownload = await this._downloadFromVisibleSourceWithSettle(filePath, index);
    if (directDownload.success) {
      if (uuid8 !== 'unknown') {
        this._rememberDownloadedUuid(uuid8, filename);
      }

      return {
        success: true,
        filePath,
        fileSize: directDownload.fileSize,
        error: null,
        isDuplicate: duplicateCheck.isDuplicate,
        downloadSource: directDownload.downloadSource,
      };
    }

    if (directDownload.error) {
      this.logger.debug(`[Attempt ${index + 1}] Direct source download unavailable, falling back to UI click: ${directDownload.error}`);
      await sleep(Math.min(250, config.POST_GENERATION_DELAY));
    }

    await this._dismissBanners();

    // Find download button only after source download is unavailable
    const downloadButton = await this._findDownloadButton();
    if (!downloadButton) {
      return {
        success: false,
        filePath: null,
        fileSize: null,
        error: 'Download button not found',
      };
    }

    try {
      // Click button and wait for download (handles both same-page and new-tab downloads)
      const download = await this._clickAndWaitForDownload(downloadButton, index);

      // Save the download to our target path
      await download.saveAs(filePath);
      const fileSize = await this._statDownloadedFile(filePath, 'Download verification failed - file empty or missing');

      // Track this UUID as downloaded
      if (uuid8 !== 'unknown') {
        this._rememberDownloadedUuid(uuid8, filename);
      }

      return {
        success: true,
        filePath,
        fileSize,
        error: null,
        isDuplicate: duplicateCheck.isDuplicate,
      };
    } catch (error) {
      const recovered = await this._recoverDownloadAfterClickFailure(downloadButton, filePath, index, error);
      if (recovered.success) {
        if (uuid8 !== 'unknown') {
          this._rememberDownloadedUuid(uuid8, filename);
        }

        return {
          success: true,
          filePath,
          fileSize: recovered.fileSize,
          error: null,
          isDuplicate: duplicateCheck.isDuplicate,
          downloadSource: recovered.downloadSource,
        };
      }

      return {
        success: false,
        filePath: null,
        fileSize: null,
        error: recovered.error,
      };
    }
  }

  /**
   * Resolve the visible video source URL from the page.
   * @private
   * @returns {Promise<string|null>}
   */
  async _resolveVideoSourceUrl() {
    try {
      this._lastResolvedVideoSourceWasRemembered = false;
      const videos = typeof this.page.$$ === 'function'
        ? await this.page.$$(selectors.VIDEO_CONTAINER).catch(() => [])
        : [];

      if (videos.length === 0 && typeof this.page.$ === 'function') {
        const singleVideo = await this.page.$(selectors.VIDEO_CONTAINER).catch(() => null);
        if (singleVideo) {
          videos.push(singleVideo);
        }
      }

      for (const video of videos) {
        const sourceUrl = await video.evaluate((node) => {
          const source = node.currentSrc || node.src || '';
          if (source) {
            return source;
          }

          const sourceChild = node.querySelector?.('source');
          return sourceChild?.src || sourceChild?.getAttribute?.('src') || '';
        }).catch(() => '');

        if (sourceUrl) {
          const normalized = sourceUrl.trim();
          this.rememberVideoSource(normalized);
          return normalized;
        }
      }

      if (this._rememberedVideoSourceUrl) {
        this._lastResolvedVideoSourceWasRemembered = true;
        return this._rememberedVideoSourceUrl;
      }

      return null;
    } catch (error) {
      this.logger.debug(`Video source resolution failed: ${error.message}`);
      if (this._rememberedVideoSourceUrl) {
        this._lastResolvedVideoSourceWasRemembered = true;
        return this._rememberedVideoSourceUrl;
      }
      return null;
    }
  }

  /**
   * Remember the last directly accessible video source URL for reuse if the DOM rerenders.
   * @param {string} sourceUrl
   */
  rememberVideoSource(sourceUrl) {
    const normalized = typeof sourceUrl === 'string' ? sourceUrl.trim() : '';
    if (!normalized) {
      return;
    }

    this._rememberedVideoSourceUrl = normalized;
  }

  _attachMediaResponseCapture() {
    if (!this.page || this._mediaResponseListener) {
      return;
    }

    const context = typeof this.page.context === 'function' ? this.page.context() : null;
    const target = context && typeof context.on === 'function'
      ? context
      : (typeof this.page.on === 'function' ? this.page : null);

    if (!target) {
      return;
    }

    this._mediaResponseListener = (response) => {
      this._rememberMediaResponse(response).catch((error) => {
        this.logger.debug(`Media response capture failed: ${error.message}`);
      });
    };

    this._mediaResponseTarget = target;
    target.on('response', this._mediaResponseListener);
  }

  _normalizeMediaIdentity(url) {
    const value = typeof url === 'string' ? url.trim() : '';
    if (!value) {
      return '';
    }

    try {
      const parsed = new URL(value);
      return `${parsed.origin}${parsed.pathname}`.toLowerCase();
    } catch {
      return value.split('#')[0].split('?')[0].toLowerCase();
    }
  }

  _matchesCapturedMediaSource(sourceUrl) {
    const capturedUrl = this._capturedMediaSource?.url || '';
    if (!capturedUrl || !sourceUrl) {
      return false;
    }

    if (capturedUrl === sourceUrl) {
      return true;
    }

    return this._normalizeMediaIdentity(capturedUrl) === this._normalizeMediaIdentity(sourceUrl);
  }

  _looksLikeVideoUrl(url) {
    return /^https?:\/\//i.test(url || '')
      && (
        /imagine-public\.x\.ai/i.test(url)
        || /\/generated\//i.test(url)
        || /\.(mp4|webm|mov)(?:$|[?#])/i.test(url)
      );
  }

  _selectReplayHeaders(headers = {}) {
    const selected = {};
    for (const [rawName, rawValue] of Object.entries(headers || {})) {
      const name = String(rawName || '').toLowerCase();
      const value = typeof rawValue === 'string' ? rawValue.trim() : '';
      if (!value) {
        continue;
      }

      if (['user-agent', 'accept', 'accept-language', 'referer', 'origin'].includes(name)) {
        selected[name] = value;
      }
    }
    return selected;
  }

  async _rememberMediaResponse(response) {
    const url = typeof response?.url === 'function' ? response.url() : '';
    if (!this._looksLikeVideoUrl(url)) {
      return;
    }

    let contentType = '';
    try {
      const responseHeaders = typeof response?.allHeaders === 'function'
        ? await response.allHeaders()
        : {};
      contentType = responseHeaders?.['content-type'] || responseHeaders?.['Content-Type'] || '';
    } catch {
      contentType = '';
    }

    const request = typeof response?.request === 'function' ? response.request() : null;
    const resourceType = typeof request?.resourceType === 'function' ? request.resourceType() : '';

    if (!(String(contentType).toLowerCase().startsWith('video/') || resourceType === 'media' || this._looksLikeVideoUrl(url))) {
      return;
    }

    const requestHeaders = typeof request?.allHeaders === 'function'
      ? await request.allHeaders().catch(() => ({}))
      : {};

    let bodyBuffer = null;
    try {
      if (typeof response?.body === 'function') {
        const body = await response.body();
        if (body && body.length) {
          bodyBuffer = Buffer.from(body);
        }
      }
    } catch (error) {
      this.logger.debug(`Media response body capture failed: ${error.message}`);
    }

    this._capturedMediaSource = {
      url: url.trim(),
      requestHeaders: this._selectReplayHeaders(requestHeaders),
      bodyBuffer,
      capturedAt: Date.now(),
    };
    this.rememberVideoSource(url);
  }

  async _buildSourceRequestHeaders(sourceUrl) {
    const context = this.page.context?.();
    const headers = {
      ...(this._matchesCapturedMediaSource(sourceUrl) ? this._capturedMediaSource.requestHeaders : {}),
    };

    const cookies = typeof context?.cookies === 'function'
      ? await context.cookies(sourceUrl).catch(() => [])
      : [];
    const cookieHeader = cookies
      .filter(cookie => cookie?.name)
      .map(cookie => `${cookie.name}=${cookie.value}`)
      .join('; ');

    if (cookieHeader) {
      headers.Cookie = cookieHeader;
    }

    const pageUrl = typeof this.page.url === 'function' ? this.page.url() : '';
    if (pageUrl && !headers.referer && !headers.Referer) {
      headers.Referer = pageUrl;
    }

    if (pageUrl && !headers.origin && !headers.Origin) {
      try {
        headers.Origin = new URL(pageUrl).origin;
      } catch {
        // Best-effort only.
      }
    }

    if (!headers.accept) {
      headers.accept = 'video/mp4,*/*';
    }

    return headers;
  }

  async captureVisibleVideoSource() {
    const sourceUrl = await this._resolveVideoSourceUrl();
    return sourceUrl || null;
  }

  /**
   * Download a specific source URL directly when possible.
   * @private
   */
  async _downloadFromSourceUrl(sourceUrl, filePath, index, sourceHint = null) {
    try {
      let buffer = null;
      let downloadSource = sourceHint || 'unknown';

      if (sourceUrl.startsWith('data:')) {
        buffer = decodeDataUrlToBuffer(sourceUrl);
        downloadSource = sourceHint || 'data-url';
      } else if (sourceUrl.startsWith('blob:')) {
        const payload = await this.page.evaluate(async (url) => {
          const response = await fetch(url);
          if (!response.ok) {
            throw new Error(`Blob fetch failed (${response.status})`);
          }

          const arrayBuffer = await response.arrayBuffer();
          const bytes = new Uint8Array(arrayBuffer);
          const chunkSize = 0x8000;
          let binary = '';

          for (let i = 0; i < bytes.length; i += chunkSize) {
            binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
          }

          return {
            base64: btoa(binary),
            contentType: response.headers.get('content-type') || '',
          };
        }, sourceUrl);

        buffer = Buffer.from(payload.base64, 'base64');
        downloadSource = sourceHint || payload.contentType || 'blob-url';
      } else if (/^https?:\/\//i.test(sourceUrl)) {
        if (this._matchesCapturedMediaSource(sourceUrl) && this._capturedMediaSource.bodyBuffer?.length) {
          buffer = Buffer.from(this._capturedMediaSource.bodyBuffer);
          downloadSource = sourceHint || 'captured-body';
        }

        const context = this.page.context?.();
        const request = context?.request;
        const requestHeaders = await this._buildSourceRequestHeaders(sourceUrl);

        if (!buffer && request) {
          try {
            const response = await request.get(sourceUrl, {
              headers: requestHeaders,
            });
            if (response.ok()) {
              buffer = Buffer.from(await response.body());
              downloadSource = sourceHint || 'context-request';
            } else {
              this.logger.debug(`[Attempt ${index + 1}] Context request for source returned ${response.status()}`);
            }
          } catch (error) {
            this.logger.debug(`[Attempt ${index + 1}] Context request for source failed: ${error.message}`);
          }
        }

        if (!buffer && typeof fetch === 'function') {
          try {
            const response = await fetch(sourceUrl, {
              headers: requestHeaders,
              redirect: 'follow',
            });

            if (response.ok) {
              buffer = Buffer.from(await response.arrayBuffer());
              downloadSource = sourceHint || 'node-fetch';
            } else {
              this.logger.debug(`[Attempt ${index + 1}] Node fetch for source returned ${response.status}`);
            }
          } catch (error) {
            this.logger.debug(`[Attempt ${index + 1}] Node fetch for source failed: ${error.message}`);
          }
        }

        if (!buffer && typeof context?.newPage === 'function') {
          let childPage = null;
          try {
            childPage = await context.newPage();
            if (typeof childPage.setExtraHTTPHeaders === 'function') {
              const extraHeaders = { ...requestHeaders };
              delete extraHeaders.Cookie;
              delete extraHeaders.cookie;
              await childPage.setExtraHTTPHeaders(extraHeaders).catch(() => {});
            }
            const pageUrl = typeof this.page.url === 'function' ? this.page.url() : '';
            const response = await childPage.goto(sourceUrl, {
              referer: requestHeaders.Referer || requestHeaders.referer || pageUrl || undefined,
              waitUntil: 'domcontentloaded',
              timeout: config.DOWNLOAD_TIMEOUT,
            });

            if (response?.ok?.()) {
              buffer = Buffer.from(await response.body());
              downloadSource = sourceHint || 'context-page';
            } else if (response) {
              this.logger.debug(`[Attempt ${index + 1}] Context page navigation for source returned ${response.status()}`);
            }
          } catch (error) {
            this.logger.debug(`[Attempt ${index + 1}] Context page navigation for source failed: ${error.message}`);
          } finally {
            await childPage?.close().catch(() => {});
          }
        }

        const pageUrl = typeof this.page.url === 'function' ? this.page.url() : '';
        const sameOriginPageFetch = (() => {
          try {
            return Boolean(pageUrl) && new URL(pageUrl).origin === new URL(sourceUrl).origin;
          } catch {
            return false;
          }
        })();

        if (!buffer && sameOriginPageFetch) {
          const payload = await this.page.evaluate(async (url) => {
            const response = await fetch(url, { credentials: 'include' });
            if (!response.ok) {
              throw new Error(`Video source fetch failed (${response.status})`);
            }

            const arrayBuffer = await response.arrayBuffer();
            const bytes = new Uint8Array(arrayBuffer);
            const chunkSize = 0x8000;
            let binary = '';

            for (let i = 0; i < bytes.length; i += chunkSize) {
              binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
            }

            return {
              base64: btoa(binary),
              contentType: response.headers.get('content-type') || '',
            };
          }, sourceUrl);

          buffer = Buffer.from(payload.base64, 'base64');
          downloadSource = sourceHint || 'page-fetch';
        } else if (!buffer) {
          this.logger.debug(`[Attempt ${index + 1}] Skipping page-context fetch for cross-origin source ${sourceUrl}`);
        }
      } else {
        return {
          success: false,
          filePath: null,
          fileSize: null,
          error: `Unsupported video source URL: ${sourceUrl.slice(0, 64)}`,
        };
      }

      if (!buffer || buffer.length === 0) {
        return {
          success: false,
          filePath: null,
          fileSize: null,
          error: 'Video source download returned no data',
        };
      }

      await fs.writeFile(filePath, buffer);
      const fileSize = this._formatFileSize(buffer.length);

      return {
        success: true,
        filePath,
        fileSize,
        error: null,
        downloadSource,
      };
    } catch (error) {
      return {
        success: false,
        filePath: null,
        fileSize: null,
        error: error.message,
      };
    }
  }

  /**
   * Download the visible video source directly when possible.
   * Falls back to the UI click path if no usable source is available.
   * @private
   */
  async _downloadFromVisibleSource(filePath, index) {
    const sourceUrl = await this._resolveVideoSourceUrl();
    if (!sourceUrl) {
      return {
        success: false,
        filePath: null,
        fileSize: null,
        error: 'Video source not available',
      };
    }

    const sourceHint = this._lastResolvedVideoSourceWasRemembered ? 'remembered-source' : null;
    return this._downloadFromSourceUrl(sourceUrl, filePath, index, sourceHint);
  }

  /**
   * Give the direct source a short settle window before falling back to UI clicks.
   * This reduces flakiness when Grok marks a video ready a moment before the media URL is stable.
   * @private
   */
  async _downloadFromVisibleSourceWithSettle(filePath, index) {
    let latestResult = null;
    const deadline = Date.now() + this.directSourceSettleMs;

    while (true) {
      latestResult = await this._downloadFromVisibleSource(filePath, index);
      if (latestResult?.success) {
        return latestResult;
      }

      if (Date.now() >= deadline) {
        return latestResult;
      }

      await sleep(this.directSourcePollMs);
    }
  }

  /**
   * Extract video UUID from the current video's src URL or the page URL.
   * Strategy 1: Video src pattern /generated/{UUID}/...
   * Strategy 2: Page URL pattern /imagine/post/{UUID}
   * @private
   * @returns {Promise<string|null>} UUID or null if not found
   */
  async _extractVideoUUID() {
    try {
      // Strategy 1: Extract from video element's src URL
      const video = await this.page.$(selectors.VIDEO_CONTAINER);
      if (video) {
        // Use currentSrc (handles dual video elements and programmatic src).
        // getAttribute('src') fails when src is set via <source> children or JS.
        const src = await video.evaluate(v => v.currentSrc || v.src || '').catch(() => '');
        if (src) {
          const match = src.match(/\/generated\/([a-f0-9-]+)\//i);
          if (match) return match[1];
          this.logger.debug(`Video src does not match /generated/UUID/ pattern: ${src.substring(0, 120)}`);
        }
      }

      // Strategy 2: Extract from page URL (/imagine/post/{UUID})
      const pageUrl = this.page.url();
      const pageMatch = pageUrl.match(/\/imagine\/post\/([a-f0-9-]+)/i);
      if (pageMatch) {
        this.logger.debug(`UUID extracted from page URL: ${pageMatch[1]}`);
        return pageMatch[1];
      }

      this.logger.debug(`UUID extraction: no video src match and page URL not a post permalink: ${pageUrl}`);
      return null;
    } catch (error) {
      this.logger.debug(`UUID extraction failed: ${error.message}`);
      return null;
    }
  }

  /**
   * Check if a video with the given UUID already exists in downloads
   * @private
   * @param {string} uuid8 - First 8 chars of UUID
   * @returns {Promise<{isDuplicate: boolean, existingFile: string|null}>}
   */
  async _checkForDuplicate(uuid8) {
    if (!uuid8 || uuid8 === 'unknown') {
      return { isDuplicate: false, existingFile: null };
    }

    const normalizedUuid = String(uuid8).toLowerCase();

    // Quick check against in-memory set first
    if (this._knownUUIDs.has(normalizedUuid)) {
      return { isDuplicate: true, existingFile: '(in current session)' };
    }

    try {
      await this._primeDuplicateIndex();
      const existingFile = this._existingDownloadsByUuid?.get(normalizedUuid) || null;
      return {
        isDuplicate: Boolean(existingFile),
        existingFile,
      };
    } catch (error) {
      // If we can't check, assume no duplicate to avoid blocking downloads
      return { isDuplicate: false, existingFile: null };
    }
  }

  async _primeDuplicateIndex() {
    if (this._existingDownloadsByUuid) {
      return;
    }

    const index = new Map();
    const files = await fs.readdir(this.downloadDir).catch(() => []);
    for (const file of files) {
      if (file.startsWith('DUPLICATE_')) {
        continue;
      }

      const match = file.match(/_([a-f0-9]{8})_/i);
      if (match) {
        index.set(match[1].toLowerCase(), file);
      }
    }

    this._existingDownloadsByUuid = index;
  }

  _rememberDownloadedUuid(uuid8, filename) {
    const normalizedUuid = String(uuid8 || '').toLowerCase();
    if (!normalizedUuid || normalizedUuid === 'unknown') {
      return;
    }

    this._knownUUIDs.add(normalizedUuid);
    if (!this._existingDownloadsByUuid) {
      this._existingDownloadsByUuid = new Map();
    }
    this._existingDownloadsByUuid.set(normalizedUuid, filename);
  }

  /**
   * Dismiss any announcement banners that may block UI elements
   * @private
   */
  async _dismissBanners() {
    try {
      const dismissButton = await this.page.$(selectors.ANNOUNCEMENT_BANNER_DISMISS);
      if (dismissButton) {
        const isVisible = await dismissButton.isVisible().catch(() => false);
        if (isVisible) {
          await dismissButton.click();
          this.logger.debug('Dismissed announcement banner');
          await sleep(config.UI_ACTION_DELAY);
        }
      }
    } catch (error) {
      // Silently ignore - banner dismissal is best-effort
    }
  }

  /**
   * Find the download button using multiple selector strategies
   * @private
   */
  async _findDownloadButton() {
    try {
      // Try the configured selector
      let button = await this.page.$(selectors.DOWNLOAD_BUTTON);
      if (button) {
        const isVisible = await button.isVisible().catch(() => false);
        if (isVisible) return button;
      }

      // Fallback: scan for buttons with download-related labels
      const candidates = await this.page.$$('button, [role="button"], a[download]');
      const matchers = [/download/i, /save/i];

      for (const candidate of candidates) {
        const isVisible = await candidate.isVisible().catch(() => false);
        if (!isVisible) continue;

        const aria = await candidate.getAttribute('aria-label').catch(() => '');
        const title = await candidate.getAttribute('title').catch(() => '');
        const text = await candidate.innerText().catch(() => '');
        const label = `${aria} ${title} ${text}`.trim();

        if (matchers.some(pattern => pattern.test(label))) {
          return candidate;
        }
      }

      return null;
    } catch (error) {
      this.logger.debug(`Download button search failed: ${error.message}`);
      return null;
    }
  }

  /**
   * Whether a download click failure looks like an overlay intercept.
   * @private
   * @param {unknown} error
   * @returns {boolean}
   */
  _isPointerInterceptError(error) {
    const message = error?.message || String(error || '');
    return /intercepts pointer events|another element would receive|is not receiving pointer events/i.test(message);
  }

  /**
   * Whether a click failure indicates the element was detached and needs reacquiring.
   * @private
   * @param {unknown} error
   * @returns {boolean}
   */
  _isDetachedElementError(error) {
    const message = error?.message || String(error || '');
    return /not attached to the DOM/i.test(message);
  }

  /**
   * Best-effort removal of overlays that can sit above the current files rail.
   * @private
   * @param {number} index
   * @returns {Promise<number>}
   */
  async _hideBlockingDownloadOverlays(index) {
    try {
      await this.page.keyboard?.press?.('Escape');
    } catch {
      // Best-effort only.
    }

    try {
      const hiddenCount = await this.page.evaluate((overlaySelectors) => {
        const hidden = new Set();

        for (const selector of overlaySelectors) {
          for (const element of document.querySelectorAll(selector)) {
            if (!(element instanceof HTMLElement) || hidden.has(element)) {
              continue;
            }

            element.style.setProperty('pointer-events', 'none', 'important');
            element.style.setProperty('visibility', 'hidden', 'important');
            element.style.setProperty('opacity', '0', 'important');
            hidden.add(element);
          }
        }

        return hidden.size;
      }, [
        '[class*="current-files"]',
        '[class*="left-0"][class*="bottom-0"][class*="z-10"]',
      ]);

      if (hiddenCount > 0) {
        this.logger.warn(`[Attempt ${index + 1}] Hid ${hiddenCount} blocking overlay(s) before download retry`);
      }

      return hiddenCount;
    } catch (error) {
      this.logger.debug(`[Attempt ${index + 1}] Overlay hide step failed: ${error.message}`);
      return 0;
    }
  }

  /**
   * Click a download control with recovery when Grok overlays intercept pointer events.
   * @private
   * @param {import('playwright').ElementHandle} button
   * @param {number} index
   * @returns {Promise<'normal'|'force'|'dom'>}
   */
  async _clickDownloadButton(button, index) {
    try {
      await button.click({ timeout: 5000 });
      return 'normal';
    } catch (error) {
      if (!this._isPointerInterceptError(error)) {
        throw error;
      }

      this.logger.warn(`[Attempt ${index + 1}] Download click blocked by overlay, retrying with bypass`);
      await this._hideBlockingDownloadOverlays(index);

      try {
        await button.click({ force: true, timeout: 3000 });
        return 'force';
      } catch {
        this.logger.warn(`[Attempt ${index + 1}] Forced download click failed, retrying with DOM click`);

        await button.evaluate((element) => {
          if (typeof element.scrollIntoView === 'function') {
            element.scrollIntoView({ block: 'center', inline: 'center' });
          }

          element.click();
        });

        return 'dom';
      }
    }
  }

  /**
   * Try to resolve a downloadable URL from the download control itself.
   * @private
   * @param {import('playwright').ElementHandle} button
   * @returns {Promise<string|null>}
   */
  async _resolveDownloadControlUrl(button) {
    try {
      const url = await button.evaluate((node) => {
        const pick = (...values) => values.find((value) => typeof value === 'string' && value.trim())?.trim() || '';
        const read = (element, name) => {
          if (!element || typeof element.getAttribute !== 'function') {
            return '';
          }
          return element.getAttribute(name) || '';
        };
        const parseDownloadUrl = (value) => {
          const match = /^([^:]+):([^:]+):(.+)$/.exec(value || '');
          return match ? match[3].trim() : '';
        };

        const anchor = node.closest?.('a[href]') || node.querySelector?.('a[href]') || node.parentElement?.closest?.('a[href]') || null;
        return pick(
          node.href,
          read(node, 'href'),
          read(node, 'data-href'),
          parseDownloadUrl(read(node, 'downloadurl')),
          anchor?.href,
          read(anchor, 'href'),
          read(anchor, 'data-href'),
          parseDownloadUrl(read(anchor, 'downloadurl')),
        ) || null;
      });

      return url ? url.trim() : null;
    } catch (error) {
      this.logger.debug(`Download control URL resolution failed: ${error.message}`);
      return null;
    }
  }

  /**
   * Recover from click paths that never emit a browser download event.
   * @private
   * @param {import('playwright').ElementHandle} button
   * @param {string} filePath
   * @param {number} index
   * @param {Error} error
   * @returns {Promise<{success:boolean,filePath:string|null,fileSize:string|null,error:string|null,downloadSource?:string}>}
   */
  async _recoverDownloadAfterClickFailure(button, filePath, index, error) {
    const originalError = error?.message || String(error || '');
    const wasTimeout = /waiting for event "download"/i.test(originalError);
    const wasDetached = this._isDetachedElementError(error);
    const wasCapturedMedia = error?.code === 'captured_media_available';

    if (!wasTimeout && !wasDetached && !wasCapturedMedia) {
      return {
        success: false,
        filePath: null,
        fileSize: null,
        error: originalError,
      };
    }

    let recoveryButton = button;
    if (wasTimeout) {
      this.logger.warn(`[Attempt ${index + 1}] Download event never fired, trying direct URL recovery`);
    }
    if (wasCapturedMedia) {
      this.logger.warn(`[Attempt ${index + 1}] Fresh media response captured after click, switching to direct media recovery`);
    }

    if (wasDetached) {
      this.logger.warn(`[Attempt ${index + 1}] Download control detached, reacquiring a fresh button`);
      const freshButton = await this._findDownloadButton();
      if (freshButton) {
        recoveryButton = freshButton;
      }
    }

    if (this._capturedMediaSource?.url) {
      const capturedDownload = await this._downloadFromSourceUrl(
        this._capturedMediaSource.url,
        filePath,
        index,
        'captured-media',
      );
      if (capturedDownload.success) {
        return capturedDownload;
      }

      if (capturedDownload.error) {
        this.logger.debug(`[Attempt ${index + 1}] Captured media recovery failed: ${capturedDownload.error}`);
      }
    }

    const controlUrl = await this._resolveDownloadControlUrl(recoveryButton);
    if (controlUrl) {
      const controlDownload = await this._downloadFromSourceUrl(controlUrl, filePath, index, 'button-href');
      if (controlDownload.success) {
        return controlDownload;
      }

      if (controlDownload.error) {
        this.logger.debug(`[Attempt ${index + 1}] Download control URL recovery failed: ${controlDownload.error}`);
      }
    }

    const visibleSourceDownload = await this._downloadFromVisibleSourceWithSettle(filePath, index);
    if (visibleSourceDownload.success) {
      return visibleSourceDownload;
    }

    return {
      success: false,
      filePath: null,
      fileSize: null,
      error: visibleSourceDownload.error ? `${originalError} | visible source recovery failed: ${visibleSourceDownload.error}` : originalError,
    };
  }

  /**
   * Click a download button and wait for the download, handling both same-page
   * downloads and new-tab downloads (Grok may use either).
   * @private
   * @param {import('playwright').ElementHandle} button - The download button to click
   * @param {number} index - Retry index for logging
   * @returns {Promise<import('playwright').Download>} The Playwright Download object
   */
  async _clickAndWaitForDownload(button, index = 0) {
    const context = this.page.context();
    let newPage = null;
    const clickStartedAt = Date.now();

    // Set up both listeners BEFORE clicking so we don't miss events
    const samePagePromise = this.page.waitForEvent('download', { timeout: config.DOWNLOAD_TIMEOUT })
      .then(download => ({ download, source: 'same-page' }));

    const newTabPromise = context.waitForEvent('page', { timeout: config.DOWNLOAD_TIMEOUT })
      .then(async (page) => {
        newPage = page;
        const download = await page.waitForEvent('download', { timeout: config.DOWNLOAD_TIMEOUT });
        return { download, source: 'new-tab' };
      });
    const capturedMediaPromise = this._waitForFreshCapturedMediaAfter(
      clickStartedAt,
      Math.min(config.DOWNLOAD_TIMEOUT, 8000),
    ).then(captured => ({ captured, source: 'captured-media' }));

    // Suppress unhandled rejections on the losing race promise
    samePagePromise.catch(() => {});
    newTabPromise.catch(() => {});
    capturedMediaPromise.catch(() => {});

    const clickStrategy = await this._clickDownloadButton(button, index);

    try {
      // Race: whichever download path fires first wins
      const result = await Promise.race([samePagePromise, newTabPromise, capturedMediaPromise]);
      if (result.captured) {
        const capturedError = new Error('Captured media source available without browser download event');
        capturedError.code = 'captured_media_available';
        capturedError.capturedMedia = result.captured;
        throw capturedError;
      }

      this.logger.debug(`Download initiated via ${result.source} using ${clickStrategy} click`);
      return result.download;
    } finally {
      // Always close the extra tab if one was opened
      if (newPage && !newPage.isClosed()) {
        await newPage.close().catch(() => {});
      }
    }
  }

  async _waitForFreshCapturedMediaAfter(afterTimestamp, timeoutMs) {
    const deadline = Date.now() + timeoutMs;

    while (Date.now() < deadline) {
      const captured = this._capturedMediaSource;
      if (captured?.url && Number.isFinite(captured.capturedAt) && captured.capturedAt >= afterTimestamp) {
        return captured;
      }

      await sleep(Math.min(this.directSourcePollMs, 200));
    }

    throw new Error('Timed out waiting for a fresh captured media response');
  }

  /**
   * Delete with retry logic
   * @private
   */
  async _deleteWithRetry(index) {
    let lastError = null;

    for (let attempt = 1; attempt <= config.DOWNLOAD_RETRY_MAX; attempt++) {
      try {
        const result = await this._performDelete(index);
        if (result.success) {
          return result;
        }
        lastError = result.error;
      } catch (error) {
        lastError = error.message;
      }

      if (attempt < config.DOWNLOAD_RETRY_MAX) {
        this.logger.debug(`[Attempt ${index + 1}] Delete retry ${attempt}/${config.DOWNLOAD_RETRY_MAX} failed, waiting ${config.DOWNLOAD_RETRY_DELAY}ms`);
        await sleep(config.DOWNLOAD_RETRY_DELAY);
      }
    }

    return {
      success: false,
      error: `Delete failed after ${config.DOWNLOAD_RETRY_MAX} retries - ${lastError}`,
    };
  }

  /**
   * Perform a single delete attempt
   * @private
   */
  async _performDelete(index) {
    await this._dismissBanners();

    try {
      // Step 1: Find and click the "More options" menu button
      const menuButton = await this._findMenuButton();
      if (!menuButton) {
        return { success: false, error: 'More options button not found' };
      }

      await menuButton.click();
      await sleep(config.UI_ACTION_DELAY); // Wait for menu to open

      // Step 2: Find and click "Delete video" menu item
      const deleteItem = await this.page.$(selectors.DELETE_MENU_ITEM);
      if (!deleteItem) {
        // Try to close menu by clicking elsewhere
        await this.page.keyboard.press('Escape');
        return { success: false, error: 'Delete menu item not found' };
      }

      await deleteItem.click();
      await sleep(config.UI_ACTION_DELAY); // Wait for confirmation modal

      // Step 3: Find and click confirm button in modal
      const confirmButton = await this.page.$(selectors.DELETE_CONFIRM_BUTTON);
      if (!confirmButton) {
        // Try to close modal
        await this.page.keyboard.press('Escape');
        return { success: false, error: 'Delete confirm button not found' };
      }

      await confirmButton.click();

      // Step 4: Wait for modal to close (indicates deletion completed)
      try {
        await this.page.waitForSelector(selectors.DELETE_MODAL, {
          state: 'hidden',
          timeout: 10000,
        });
      } catch (error) {
        // Modal might have closed quickly, check if video is gone
        this.logger.debug('Modal close wait timed out, checking if delete succeeded');
      }

      return { success: true, error: null };
    } catch (error) {
      return { success: false, error: error.message };
    }
  }

  /**
   * Find the menu button (three dots / "More options")
   * @private
   */
  async _findMenuButton() {
    try {
      // Try the configured selector
      let button = await this.page.$(selectors.VIDEO_MENU_BUTTON);
      if (button) {
        const isVisible = await button.isVisible().catch(() => false);
        if (isVisible) return button;
      }

      // Fallback: scan for buttons with more/options-related labels
      const candidates = await this.page.$$('button, [role="button"]');
      const matchers = [/more\s*options/i, /options/i, /menu/i];

      for (const candidate of candidates) {
        const isVisible = await candidate.isVisible().catch(() => false);
        if (!isVisible) continue;

        const aria = await candidate.getAttribute('aria-label').catch(() => '');
        const title = await candidate.getAttribute('title').catch(() => '');
        const label = `${aria} ${title}`.trim();

        if (matchers.some(pattern => pattern.test(label))) {
          return candidate;
        }
      }

      return null;
    } catch (error) {
      this.logger.debug(`Menu button search failed: ${error.message}`);
      return null;
    }
  }

  /**
   * Verify download succeeded (file exists and has content)
   * @private
   */
  async _verifyDownload(filePath) {
    try {
      const stats = await fs.stat(filePath);
      return stats.size > 0;
    } catch (error) {
      return false;
    }
  }

  async _statDownloadedFile(filePath, emptyFileMessage) {
    try {
      const stats = await fs.stat(filePath);
      if (stats.size <= 0) {
        throw new Error(emptyFileMessage);
      }

      return this._formatFileSize(stats.size);
    } catch (error) {
      if (error instanceof Error) {
        throw error;
      }

      throw new Error(emptyFileMessage);
    }
  }

  /**
   * Format file size for display
   * @private
   */
  _formatFileSize(bytes) {
    if (bytes < 1024) {
      return `${bytes}B`;
    } else if (bytes < 1024 * 1024) {
      return `${(bytes / 1024).toFixed(1)}KB`;
    } else if (bytes < 1024 * 1024 * 1024) {
      return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
    } else {
      return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)}GB`;
    }
  }

  // ============================================
  // UPSCALE METHODS
  // ============================================

  /**
   * Upscale with retry logic
   * @private
   */
  async _upscaleWithRetry(index, originalPath) {
    let lastError = null;

    for (let attempt = 1; attempt <= config.UPSCALE_RETRY_MAX; attempt++) {
      try {
        const result = await this._performUpscale(index, originalPath);
        if (result.success) {
          return result;
        }
        lastError = result.error;
      } catch (error) {
        lastError = error.message;
      }

      if (attempt < config.UPSCALE_RETRY_MAX) {
        this.logger.debug(`[Attempt ${index + 1}] Upscale retry ${attempt}/${config.UPSCALE_RETRY_MAX} failed, waiting ${config.UPSCALE_RETRY_DELAY}ms`);
        await sleep(config.UPSCALE_RETRY_DELAY);
      }
    }

    return {
      success: false,
      filePath: null,
      fileSize: null,
      error: `Upscale failed after ${config.UPSCALE_RETRY_MAX} retries - ${lastError}`,
    };
  }

  /**
   * Perform a single upscale attempt
   * @private
   */
  async _performUpscale(index, originalPath) {
    await this._dismissBanners();

    try {
      // Step 1: Click the "More options" menu button
      const menuButton = await this._findMenuButton();
      if (!menuButton) {
        return { success: false, filePath: null, fileSize: null, error: 'More options button not found' };
      }

      await menuButton.click();
      await sleep(500); // Wait for menu to open

      // Step 2: Find and click "Upscale video" menu item
      const upscaleItem = await this._findUpscaleMenuItem();
      if (!upscaleItem) {
        await this.page.keyboard.press('Escape'); // Close menu
        return { success: false, filePath: null, fileSize: null, error: 'Upscale menu item not found' };
      }

      await upscaleItem.click();
      this.logger.debug(`[Attempt ${index + 1}] Clicked Upscale video`);

      // Step 3: Wait for upscaling to complete
      const upscaleComplete = await this._waitForUpscaleCompletion(index);
      if (!upscaleComplete.success) {
        return { success: false, filePath: null, fileSize: null, error: upscaleComplete.error };
      }

      // Step 4: Wait for video to update after HD badge appears
      await sleep(config.UPSCALE_POST_COMPLETION_DELAY);

      // Step 5: Download the HD version
      const hdDownloadResult = await this._downloadHDVideo(index, originalPath);

      return hdDownloadResult;
    } catch (error) {
      return { success: false, filePath: null, fileSize: null, error: error.message };
    }
  }

  /**
   * Find the "Upscale video" menu item
   * @private
   */
  async _findUpscaleMenuItem() {
    try {
      // Try the configured selector
      let item = await this.page.$(selectors.UPSCALE_MENU_ITEM);
      if (item) {
        const isVisible = await item.isVisible().catch(() => false);
        if (isVisible) return item;
      }

      // Fallback: scan menu items for upscale text
      const menuItems = await this.page.$$('[role="menuitem"]');
      for (const menuItem of menuItems) {
        const isVisible = await menuItem.isVisible().catch(() => false);
        if (!isVisible) continue;

        const text = await menuItem.innerText().catch(() => '');
        if (/upscale/i.test(text)) {
          return menuItem;
        }
      }

      return null;
    } catch (error) {
      this.logger.debug(`Upscale menu item search failed: ${error.message}`);
      return null;
    }
  }

  /**
   * Wait for upscaling to complete (detect "Upscaling" indicator, then HD badge)
   * State machine:
   *   1. Look for "Upscaling" indicator to confirm upscale started
   *   2. Wait for "Upscaling" indicator to disappear
   *   3. Verify HD badge appears
   * @private
   */
  async _waitForUpscaleCompletion(index) {
    const startTime = Date.now();
    const checkInterval = 500; // Check every 500ms
    let sawUpscalingIndicator = false;

    this.logger.debug(`[Attempt ${index + 1}] Waiting for upscale to complete`);

    while (true) {
      const elapsed = Date.now() - startTime;

      // Check timeout
      if (elapsed > config.UPSCALE_TIMEOUT) {
        if (!sawUpscalingIndicator) {
          return { success: false, error: 'Upscale timeout - never saw upscaling indicator' };
        }
        return { success: false, error: `Upscale timeout after ${config.UPSCALE_TIMEOUT / 1000}s` };
      }

      // Detect "Upscaling" indicator
      const upscalingIndicator = await this._detectUpscalingIndicator();

      if (upscalingIndicator.detected) {
        if (!sawUpscalingIndicator) {
          sawUpscalingIndicator = true;
          this.logger.debug(`[Attempt ${index + 1}] Upscaling indicator detected`);
        }
      } else if (sawUpscalingIndicator) {
        // Upscaling indicator disappeared - check for HD badge
        const hdBadge = await this._detectHDBadge();
        if (hdBadge.detected) {
          this.logger.debug(`[Attempt ${index + 1}] HD badge detected - upscale complete`);
          return { success: true };
        }
      }

      // Also check for HD badge directly (in case we missed the upscaling indicator)
      if (!sawUpscalingIndicator) {
        const hdBadge = await this._detectHDBadge();
        if (hdBadge.detected) {
          this.logger.debug(`[Attempt ${index + 1}] HD badge detected (indicator may have been brief)`);
          return { success: true };
        }
      }

      await sleep(checkInterval);
    }
  }

  /**
   * Detect the "Upscaling" indicator
   * @private
   */
  async _detectUpscalingIndicator() {
    try {
      // Look for text containing "Upscaling"
      const indicator = await this.page.$(selectors.UPSCALING_INDICATOR);
      if (indicator) {
        const isVisible = await indicator.isVisible().catch(() => false);
        if (isVisible) {
          return { detected: true };
        }
      }

      // Fallback: search for any visible element with "Upscaling" text
      const elements = await this.page.$$('span, div');
      for (const el of elements.slice(0, 100)) { // Limit search for performance
        try {
          const text = await el.innerText().catch(() => '');
          if (/^upscaling$/i.test(text.trim())) {
            const isVisible = await el.isVisible().catch(() => false);
            if (isVisible) {
              return { detected: true };
            }
          }
        } catch {
          continue;
        }
      }

      return { detected: false };
    } catch (error) {
      return { detected: false };
    }
  }

  /**
   * Detect the HD badge indicating upscale is complete
   * @private
   */
  async _detectHDBadge() {
    try {
      const badge = await this.page.$(selectors.HD_BADGE);
      if (badge) {
        const isVisible = await badge.isVisible().catch(() => false);
        if (isVisible) {
          return { detected: true };
        }
      }

      // Fallback: search for "HD" text in likely badge locations
      const candidates = await this.page.$$('span, div, button');
      for (const candidate of candidates.slice(0, 100)) {
        try {
          const text = await candidate.innerText().catch(() => '');
          if (/^hd$/i.test(text.trim())) {
            const isVisible = await candidate.isVisible().catch(() => false);
            if (isVisible) {
              return { detected: true };
            }
          }
        } catch {
          continue;
        }
      }

      return { detected: false };
    } catch (error) {
      return { detected: false };
    }
  }

  /**
   * Download the HD version of the video
   * @private
   */
  async _downloadHDVideo(index, originalPath) {
    // Ensure download directory exists
    if (!this.downloadDirCreated) {
      await fs.mkdir(this.downloadDir, { recursive: true });
      this.downloadDirCreated = true;
    }

    // Generate HD filename from original path or create new one with UUID
    let hdFilename;
    let uuid8ForTracking = null; // Track UUID for standalone HD downloads
    
    if (originalPath) {
      // Derive from original: YYMMDD-HHmmss_UUID8_DURs.mp4 -> YYMMDD-HHmmss_UUID8_DURs_hd.mp4
      const originalFilename = path.basename(originalPath, '.mp4');
      // Remove DUPLICATE_ prefix if present for HD version naming
      const cleanFilename = originalFilename.replace(/^DUPLICATE_/, '');
      hdFilename = `${cleanFilename}_hd.mp4`;

      // Check if original was a duplicate - if so, HD should also be marked
      if (originalFilename.startsWith('DUPLICATE_')) {
        hdFilename = `DUPLICATE_${cleanFilename}_hd.mp4`;
      }
    } else {
      // No original path - extract UUID and create filename
      const uuid = await this._extractVideoUUID();
      const uuid8 = uuid ? uuid.substring(0, 8) : 'unknown';
      uuid8ForTracking = uuid8 !== 'unknown' ? uuid8 : null;
      const timestamp = formatTimestamp();
      const durationSec = await getVideoDurationSeconds(this.page);
      const durTag = durationSec > 0 ? `${durationSec}s` : 'unknown';

      // Check for duplicates (for HD-only downloads during cleanup)
      const duplicateCheck = await this._checkForDuplicate(uuid8);
      const baseFilename = `${timestamp}_${uuid8}_${durTag}_hd.mp4`;
      hdFilename = duplicateCheck.isDuplicate ? `DUPLICATE_${baseFilename}` : baseFilename;
      
      if (duplicateCheck.isDuplicate) {
        this.logger.warn(`[Attempt ${index + 1}] Duplicate HD detected (UUID ${uuid8} exists in ${duplicateCheck.existingFile}), saving as ${hdFilename}`);
      }
    }
    const hdFilePath = path.join(this.downloadDir, hdFilename);

    const directDownload = await this._downloadFromVisibleSource(hdFilePath, index);
    if (directDownload.success) {
      if (uuid8ForTracking) {
        this._rememberDownloadedUuid(uuid8ForTracking, hdFilename);
      }

      return {
        success: true,
        filePath: hdFilePath,
        fileSize: directDownload.fileSize,
        error: null,
        downloadSource: directDownload.downloadSource,
      };
    }

    if (directDownload.error) {
      this.logger.debug(`[Attempt ${index + 1}] Direct HD source download unavailable, falling back to UI click: ${directDownload.error}`);
      await sleep(Math.min(250, config.POST_GENERATION_DELAY));
    }

    await this._dismissBanners();

    // Find download button only after source download is unavailable
    const downloadButton = await this._findDownloadButton();
    if (!downloadButton) {
      return {
        success: false,
        filePath: null,
        fileSize: null,
        error: 'Download button not found for HD video',
      };
    }

    try {
      // Click button and wait for download (handles both same-page and new-tab downloads)
      const download = await this._clickAndWaitForDownload(downloadButton, index);

      // Save the download to our target path
      await download.saveAs(hdFilePath);
      const fileSize = await this._statDownloadedFile(hdFilePath, 'HD download verification failed - file empty or missing');

      // Track UUID for standalone HD downloads (no original path)
      if (uuid8ForTracking) {
        this._rememberDownloadedUuid(uuid8ForTracking, hdFilename);
      }

      return {
        success: true,
        filePath: hdFilePath,
        fileSize,
        error: null,
      };
    } catch (error) {
      const recovered = await this._recoverDownloadAfterClickFailure(downloadButton, hdFilePath, index, error);
      if (recovered.success) {
        if (uuid8ForTracking) {
          this._rememberDownloadedUuid(uuid8ForTracking, hdFilename);
        }

        return {
          success: true,
          filePath: hdFilePath,
          fileSize: recovered.fileSize,
          error: null,
          downloadSource: recovered.downloadSource,
        };
      }

      return {
        success: false,
        filePath: null,
        fileSize: null,
        error: recovered.error,
      };
    }
  }
}

export default PostProcessor;
