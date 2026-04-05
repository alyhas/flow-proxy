function overlaySelectors() {
  return [
    '#turnstile-widget',
    '[id="turnstile-widget"]',
    '[class*="turnstile"]',
    'iframe[src*="challenges.cloudflare.com"]',
    '#onetrust-consent-sdk',
    '#onetrust-banner-sdk',
    '#onetrust-button-group',
    '#onetrust-button-group-parent',
    '.onetrust-pc-dark-filter',
  ];
}

export function isPointerInterceptError(error) {
  const message = error?.message || String(error || '');
  return /intercepts pointer events|another element would receive|is not receiving pointer events/i.test(message);
}

export async function hideBlockingInteractionOverlays(page, logger = null, description = 'UI action') {
  try {
    await page.keyboard?.press?.('Escape');
  } catch {
    // Best-effort only.
  }

  try {
    const hiddenCount = await page.evaluate((selectors) => {
      const hidden = new Set();

      const markHidden = (element) => {
        if (!(element instanceof HTMLElement) || hidden.has(element)) {
          return;
        }

        element.style.setProperty('pointer-events', 'none', 'important');
        element.style.setProperty('visibility', 'hidden', 'important');
        element.style.setProperty('opacity', '0', 'important');
        hidden.add(element);
      };

      for (const selector of selectors) {
        for (const element of document.querySelectorAll(selector)) {
          markHidden(element);
          markHidden(element.parentElement);
          markHidden(element.parentElement?.parentElement);
        }
      }

      return hidden.size;
    }, overlaySelectors());

    if (hiddenCount > 0) {
      logger?.warn?.(`${description} blocked by overlay, hid ${hiddenCount} overlay element(s) and retrying`);
    }

    return hiddenCount;
  } catch (error) {
    logger?.debug?.(`${description} overlay hide step failed: ${error.message}`);
    return 0;
  }
}

export async function clickWithInterceptionRecovery({
  page,
  target,
  logger = null,
  description = 'UI action',
  timeout = 5000,
}) {
  try {
    await target.click({ timeout });
    return 'normal';
  } catch (error) {
    if (!isPointerInterceptError(error)) {
      throw error;
    }

    await hideBlockingInteractionOverlays(page, logger, description);

    try {
      await target.click({ force: true, timeout: Math.min(timeout, 3000) });
      return 'force';
    } catch {
      await target.evaluate((element) => {
        element.scrollIntoView?.({ block: 'center', inline: 'center' });
        element.click?.();
      });
      return 'dom';
    }
  }
}
