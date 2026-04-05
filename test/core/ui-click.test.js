import test from 'node:test';
import assert from 'node:assert/strict';

import { clickWithInterceptionRecovery, isPointerInterceptError } from '../../src/core/ui-click.js';

test('isPointerInterceptError recognizes pointer interception failures', () => {
  assert.equal(isPointerInterceptError(new Error('elementHandle.click: <div id="turnstile-widget"> intercepts pointer events')), true);
  assert.equal(isPointerInterceptError(new Error('some other error')), false);
});

test('clickWithInterceptionRecovery hides overlays and retries with force click', async () => {
  const events = [];
  const logger = {
    warn(message) {
      events.push(['warn', message]);
    },
    debug(message) {
      events.push(['debug', message]);
    },
  };

  let clickCount = 0;
  const target = {
    async click(options = {}) {
      clickCount += 1;
      events.push(['click', options]);
      if (clickCount === 1) {
        throw new Error('elementHandle.click: <div id="turnstile-widget"> intercepts pointer events');
      }
    },
    async evaluate() {
      events.push(['dom-click']);
    },
  };

  const page = {
    keyboard: {
      async press(key) {
        events.push(['press', key]);
      },
    },
    async evaluate(callback, selectors) {
      events.push(['hide', selectors]);
      const overlay = new globalThis.HTMLElement();
      overlay.style = { setProperty() {} };
      overlay.parentElement = null;
      const originalDocument = globalThis.document;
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
      }
    },
  };

  // Run the DOM code with a lightweight fake document.
  const originalHTMLElement = globalThis.HTMLElement;
  globalThis.HTMLElement = class HTMLElement {};
  try {
    const result = await clickWithInterceptionRecovery({
      page,
      target,
      logger,
      description: 'Generation button',
    });

    assert.equal(result, 'force');
    assert.equal(clickCount, 2);
    assert.deepEqual(events[0], ['click', { timeout: 5000 }]);
  } finally {
    globalThis.HTMLElement = originalHTMLElement;
  }
});

test('clickWithInterceptionRecovery also hides OneTrust consent overlays before retrying', async () => {
  const seenSelectors = [];
  const target = {
    async click(options = {}) {
      if (!options.force) {
        throw new Error('elementHandle.click: <div id="onetrust-button-group"> intercepts pointer events');
      }
    },
    async evaluate() {},
  };

  const page = {
    keyboard: {
      async press() {},
    },
    async evaluate(callback, selectors) {
      seenSelectors.push(...selectors);
      return 1;
    },
  };

  const result = await clickWithInterceptionRecovery({
    page,
    target,
    logger: null,
    description: 'Generation button',
  });

  assert.equal(result, 'force');
  assert.ok(seenSelectors.includes('#onetrust-consent-sdk'));
  assert.ok(seenSelectors.includes('#onetrust-button-group'));
});
