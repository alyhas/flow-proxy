import test from 'node:test';
import assert from 'node:assert/strict';

async function loadGeneratorModule() {
  try {
    return await import('../../src/core/generator.js');
  } catch (error) {
    if (error.code === 'ERR_MODULE_NOT_FOUND') {
      return {};
    }

    throw error;
  }
}

function createPromptElement({ initialValue = '', contenteditable = false, fillError = null } = {}) {
  const state = {
    value: initialValue,
    innerText: initialValue,
    pressSequentiallyCalls: 0,
  };

  const node = {
    getAttribute(name) {
      if (name === 'contenteditable') {
        return contenteditable ? 'true' : null;
      }

      return null;
    },
    value: initialValue,
    innerText: initialValue,
    textContent: initialValue,
    dispatchEvent() {
      return true;
    },
  };

  return {
    state,
    async evaluate(callback, value) {
      try {
        return callback(node, value);
      } finally {
        state.value = node.value ?? state.value;
        state.innerText = node.innerText ?? node.textContent ?? state.innerText;
      }
    },
    async innerText() {
      return node.innerText;
    },
    async inputValue() {
      return node.value;
    },
    async click() {},
    async fill(value) {
      if (fillError) {
        throw fillError;
      }

      state.value = value;
      state.innerText = value;
      node.value = value;
      node.innerText = value;
      node.textContent = value;
    },
    async pressSequentially(value) {
      state.pressSequentiallyCalls += 1;
      state.value = value;
      state.innerText = value;
      node.value = value;
      node.innerText = value;
      node.textContent = value;
    },
  };
}

function createButtonElement({ text = '', ariaLabel = '', title = '', disabled = false } = {}) {
  const state = {
    clickCalls: 0,
  };

  return {
    state,
    async isVisible() {
      return true;
    },
    async isDisabled() {
      return disabled;
    },
    async click() {
      state.clickCalls += 1;
    },
    async textContent() {
      return text;
    },
    async innerText() {
      return text;
    },
    async getAttribute(name) {
      if (name === 'aria-label') {
        return ariaLabel;
      }

      if (name === 'title') {
        return title;
      }

      return null;
    },
    async $(selector) {
      if (selector === 'svg') {
        return {};
      }

      return null;
    },
  };
}

test('_setPromptValueDirectly assigns long prompts without sequential typing', async () => {
  const { VideoGenerator } = await loadGeneratorModule();

  assert.equal(typeof VideoGenerator, 'function', 'VideoGenerator should be exported');

  const promptInput = createPromptElement({
    fillError: new Error('fill unavailable'),
  });

  const page = {
    async waitForSelector() {},
    async $(selector) {
      return selector ? promptInput : null;
    },
    keyboard: {
      async press() {},
    },
    url() {
      return 'https://grok.com/imagine';
    },
  };

  const generator = new VideoGenerator(page, {
    debug() {},
  });

  const prompt = 'A very long marketing prompt that should not be typed character by character.';
  const assigned = await generator._setPromptValueDirectly(promptInput, prompt, false);

  assert.equal(assigned, true);
  assert.equal(await promptInput.inputValue(), prompt);
  assert.equal(promptInput.state.pressSequentiallyCalls, 0);
});

test('_waitForCompletion does not treat the blank imagine page as drift before generation starts', async () => {
  const { VideoGenerator } = await loadGeneratorModule();

  assert.equal(typeof VideoGenerator, 'function', 'VideoGenerator should be exported');

  const originalSetTimeout = globalThis.setTimeout;
  let progressChecks = 0;

  globalThis.setTimeout = (callback) => {
    callback();
    return 0;
  };

  try {
    const page = {
      async $() {
        return {};
      },
      url() {
        return 'https://grok.com/imagine';
      },
    };

    const generator = new VideoGenerator(page, {
      debug() {},
      info() {},
      warn() {},
      error() {},
      success() {},
    });

    generator._detectProgressPercentage = async () => {
      progressChecks += 1;

      if (progressChecks === 1) {
        return { detected: false, percentage: null, text: null };
      }

      return { detected: true, percentage: 1, text: '1%' };
    };
    generator._detectResolutionDowngrade = async () => ({ detected: false, actualResolution: null, message: null });
    generator._verifyVideoPlayable = async () => progressChecks >= 2;
    generator._detectABTest = async () => ({ detected: false, videoCount: 1 });
    generator._detectRateLimit = async () => ({ detected: false, message: null });
    generator._detectContentModeration = async () => ({ detected: false, message: null });
    generator._detectNetworkError = async () => ({ detected: false, message: null });
    generator._detectGenerationError = async () => ({ detected: false, message: null });

    const result = await generator._waitForCompletion(0);

    assert.equal(result.success, true);
  } finally {
    globalThis.setTimeout = originalSetTimeout;
  }
});

test('_waitForCompletion still fails when the page leaves Grok Imagine entirely', async () => {
  const { VideoGenerator } = await loadGeneratorModule();

  assert.equal(typeof VideoGenerator, 'function', 'VideoGenerator should be exported');

  const originalSetTimeout = globalThis.setTimeout;
  globalThis.setTimeout = (callback) => {
    callback();
    return 0;
  };

  try {
    const page = {
      async $() {
        return null;
      },
      url() {
        return 'https://grok.com/';
      },
    };

    const generator = new VideoGenerator(page, {
      debug() {},
      info() {},
      warn() {},
      error() {},
      success() {},
    });

    generator._detectProgressPercentage = async () => ({ detected: false, percentage: null, text: null });
    generator._detectResolutionDowngrade = async () => ({ detected: false, actualResolution: null, message: null });
    generator._detectRateLimit = async () => ({ detected: false, message: null });
    generator._detectContentModeration = async () => ({ detected: false, message: null });
    generator._detectNetworkError = async () => ({ detected: false, message: null });
    generator._detectGenerationError = async () => ({ detected: false, message: null });

    await assert.rejects(
      () => generator._waitForCompletion(0),
      /PAGE_DRIFTED: Page navigated to https:\/\/grok\.com\//
    );
  } finally {
    globalThis.setTimeout = originalSetTimeout;
  }
});

test('_clickGenerationButton uses the prompt submit button when the video UI exposes it directly', async () => {
  const { VideoGenerator } = await loadGeneratorModule();

  assert.equal(typeof VideoGenerator, 'function', 'VideoGenerator should be exported');

  const promptInput = createPromptElement();
  const submitButton = createButtonElement({ ariaLabel: 'Submit' });

  const page = {
    async waitForSelector(selector) {
      if (selector) {
        return true;
      }

      return null;
    },
    async $(selector) {
      if (selector === 'button[aria-label="Submit"], button[title="Submit"]') {
        return submitButton;
      }

      if (selector) {
        if (selector.includes('[contenteditable="true"]') || selector.includes('textarea') || selector.includes('input')) {
          return promptInput;
        }
      }

      return null;
    },
    async $$() {
      return [];
    },
  };

  const generator = new VideoGenerator(page, {
    debug() {},
  });

  generator._dismissBanners = async () => {};
  generator._findGenerationButtonNearPrompt = async () => ({ element: null, label: null });

  await generator._clickGenerationButton(0);

  assert.equal(submitButton.state.clickCalls, 1);
});

test('_clickGenerationButton prefers an explicit make video button over a generic submit button', async () => {
  const { VideoGenerator } = await loadGeneratorModule();

  const makeVideoButton = createButtonElement({ ariaLabel: 'Make video' });
  const submitButton = createButtonElement({ ariaLabel: 'Submit' });

  const page = {
    async waitForSelector(selector) {
      return Boolean(selector);
    },
    async $(selector) {
      if (selector === 'button[aria-label*="make video" i], button[aria-label*="generate video" i], button[aria-label*="create video" i], button:has-text("Make video"), button:has-text("make video"), button:has-text("Create video"), button:has-text("create video"), button[title*="make video" i], button[title*="generate video" i], button[title*="create video" i]') {
        return makeVideoButton;
      }

      if (selector === 'button[aria-label="Submit"], button[title="Submit"]') {
        return submitButton;
      }

      return null;
    },
    async $$() {
      return [];
    },
  };

  const generator = new VideoGenerator(page, { debug() {} });
  generator._dismissBanners = async () => {};
  generator._findGenerationButtonNearPrompt = async () => ({ element: null, label: null });

  await generator._clickGenerationButton(0);

  assert.equal(makeVideoButton.state.clickCalls, 1);
  assert.equal(submitButton.state.clickCalls, 0);
});

test('_clickGenerationButton prefers the query-bar submit button over a disabled global submit button', async () => {
  const { VideoGenerator } = await loadGeneratorModule();

  const globalSubmitButton = createButtonElement({ ariaLabel: 'Submit', disabled: true });
  const queryBarSubmitButton = createButtonElement({ ariaLabel: 'Submit' });

  const page = {
    async waitForSelector(selector) {
      return Boolean(selector);
    },
    async $(selector) {
      if (selector === '.query-bar') {
        return {
          async $$(innerSelector) {
            if (
              innerSelector === 'button[aria-label="Submit"], button[title="Submit"]'
              || innerSelector === 'button, [role="button"], [role="menuitem"], [role="radio"]'
            ) {
              return [queryBarSubmitButton];
            }
            return [];
          },
        };
      }

      if (selector === 'button[aria-label*="make video" i], button[aria-label*="generate video" i], button[aria-label*="create video" i], button:has-text("Make video"), button:has-text("make video"), button:has-text("Create video"), button:has-text("create video"), button[title*="make video" i], button[title*="generate video" i], button[title*="create video" i]') {
        return null;
      }

      if (selector === 'button[aria-label="Submit"], button[title="Submit"]') {
        return globalSubmitButton;
      }

      return null;
    },
    async $$(selector) {
      if (selector === 'button[aria-label="Submit"], button[title="Submit"]') {
        return [globalSubmitButton, queryBarSubmitButton];
      }
      return [];
    },
  };

  const generator = new VideoGenerator(page, {
    debug() {},
    info() {},
    warn() {},
  });

  await generator._clickGenerationButton(0);

  assert.equal(queryBarSubmitButton.state.clickCalls, 1);
  assert.equal(globalSubmitButton.state.clickCalls, 0);
});

test('_clickGenerationButton prefers a prompt-adjacent composer button over a page-wide submit-like fallback', async () => {
  const { VideoGenerator } = await loadGeneratorModule();

  const globalSubmitButton = createButtonElement({ ariaLabel: 'Submit' });
  const composerButton = createButtonElement({ ariaLabel: 'Make video' });

  const page = {
    async waitForSelector(selector) {
      return Boolean(selector);
    },
    async $(selector) {
      if (selector === '.query-bar') {
        return {
          async $$(innerSelector) {
            if (
              innerSelector === 'button[aria-label="Submit"], button[title="Submit"]'
              || innerSelector === 'button[aria-label*="make video" i], button[aria-label*="generate video" i], button[aria-label*="create video" i], button:has-text("Make video"), button:has-text("make video"), button:has-text("Create video"), button:has-text("create video"), button[title*="make video" i], button[title*="generate video" i], button[title*="create video" i]'
            ) {
              return [];
            }
            return [];
          },
        };
      }

      if (selector === 'button[aria-label="Submit"], button[title="Submit"]') {
        return globalSubmitButton;
      }

      return null;
    },
    async $$(selector) {
      if (selector === 'button[aria-label="Submit"], button[title="Submit"]') {
        return [globalSubmitButton];
      }
      return [];
    },
  };

  const generator = new VideoGenerator(page, {
    debug() {},
    info() {},
    warn() {},
  });
  generator._findGenerationButtonNearPrompt = async () => ({ element: composerButton, label: 'Make video' });

  await generator._clickGenerationButton(0);

  assert.equal(composerButton.state.clickCalls, 1);
  assert.equal(globalSubmitButton.state.clickCalls, 0);
});

test('_clickGenerationButton waits briefly for the query-bar submit button to become enabled', async () => {
  const { VideoGenerator } = await loadGeneratorModule();

  const submitButton = createButtonElement({ ariaLabel: 'Submit' });
  let disabledChecks = 0;
  submitButton.isDisabled = async () => {
    disabledChecks += 1;
    return disabledChecks < 3;
  };

  const page = {
    async waitForSelector(selector) {
      return Boolean(selector);
    },
    async $(selector) {
      if (selector === '.query-bar') {
        return {
          async $$(innerSelector) {
            if (innerSelector === 'button[aria-label="Submit"], button[title="Submit"]') {
              return [submitButton];
            }
            return [];
          },
        };
      }
      return null;
    },
    async $$() {
      return [];
    },
  };

  const generator = new VideoGenerator(page, {
    debug() {},
    info() {},
    warn() {},
  });
  generator._detectRateLimit = async () => ({ detected: false, message: null });

  await generator._clickGenerationButton(0);

  assert.equal(submitButton.state.clickCalls, 1);
  assert.ok(disabledChecks >= 3);
});

test('_clickGenerationButton only labels a disabled button as rate limit when rate-limit UI is present', async () => {
  const { VideoGenerator } = await loadGeneratorModule();

  const submitButton = createButtonElement({ ariaLabel: 'Submit', disabled: true });
  const page = {
    async waitForSelector(selector) {
      return Boolean(selector);
    },
    async $(selector) {
      if (selector === 'button[aria-label="Submit"], button[title="Submit"]') {
        return submitButton;
      }
      return null;
    },
    async $$() {
      return [];
    },
  };

  const generator = new VideoGenerator(page, {
    debug() {},
    info() {},
    warn() {},
  });
  generator._detectRateLimit = async () => ({ detected: false, message: null });

  await assert.rejects(
    () => generator._clickGenerationButton(0),
    /SUBMIT_BLOCKED: Generation button stayed disabled/,
  );
});

test('_findGenerationButtonNearPrompt prefers the query-bar composer over a global contenteditable field', async () => {
  const { VideoGenerator } = await loadGeneratorModule();

  const searchPrompt = {
    async evaluateHandle(callback) {
      return {
        asElement() {
          return {
            async $$() {
              return [createButtonElement({ text: 'Search' })];
            },
          };
        },
      };
    },
  };

  const queryBarSubmitButton = createButtonElement({ ariaLabel: 'Make video' });
  const queryBarPrompt = {
    async evaluateHandle(callback) {
      return {
        asElement() {
          return {
            async $$() {
              return [queryBarSubmitButton];
            },
          };
        },
      };
    },
  };

  const page = {
    async $(selector) {
      if (selector === '.query-bar') {
        return {
          async $$(innerSelector) {
            if (innerSelector === '[contenteditable="true"].tiptap, [contenteditable="true"].ProseMirror, textarea[placeholder*="prompt"], input[placeholder*="prompt"], [contenteditable="true"], textarea, input[type="text"]') {
              return [queryBarPrompt];
            }

            return [];
          },
        };
      }

      if (selector === '[contenteditable="true"].tiptap, [contenteditable="true"].ProseMirror, textarea[placeholder*="prompt"], input[placeholder*="prompt"], [contenteditable="true"], textarea, input[type="text"]') {
        return searchPrompt;
      }

      return null;
    },
  };

  const generator = new VideoGenerator(page, {
    debug() {},
    info() {},
    warn() {},
  });

  const result = await generator._findGenerationButtonNearPrompt(0);
  assert.equal(result.element, queryBarSubmitButton);
});

test('generate skips duplicate prompt entry when skipPromptEntry is enabled', async () => {
  const { VideoGenerator } = await loadGeneratorModule();

  const page = {};
  const generator = new VideoGenerator(page, {
    debug() {},
    error() {},
  });

  let enterPromptCalls = 0;
  generator._enterPrompt = async () => {
    enterPromptCalls += 1;
  };
  generator._clickGenerationButton = async () => {};
  generator._waitForSubmissionAcknowledgement = async () => {};
  generator._waitForCompletion = async () => ({ actualResolution: null, abTestDetected: false });

  const result = await generator.generate(0, 'soft breeze', {
    skipPromptEntry: true,
  });

  assert.equal(enterPromptCalls, 0);
  assert.equal(result.success, true);
});

test('generate records submission only after Grok acknowledgement', async () => {
  const { VideoGenerator } = await loadGeneratorModule();

  const page = {};
  const generator = new VideoGenerator(page, {
    debug() {},
    error() {},
  });

  const sequence = [];
  generator._clickGenerationButton = async () => {
    sequence.push('clicked');
  };
  generator._waitForSubmissionAcknowledgement = async () => {
    sequence.push('acknowledged');
  };
  generator._waitForCompletion = async () => ({ actualResolution: null, abTestDetected: false });

  await generator.generate(0, 'soft breeze', {
    skipPromptEntry: true,
    runtimeHooks: {
      onSubmitted: async () => {
        sequence.push('submitted');
      },
    },
  });

  assert.deepEqual(sequence, ['clicked', 'acknowledged', 'submitted']);
});

test('_waitForCompletion treats a new /imagine/post route as generation start even without visible progress', async () => {
  const { VideoGenerator } = await loadGeneratorModule();

  const originalSetTimeout = globalThis.setTimeout;
  let urlIndex = 0;
  const urls = [
    'https://grok.com/imagine',
    'https://grok.com/imagine/post/abc-123',
    'https://grok.com/imagine/post/abc-123',
  ];
  let generationStartedCalls = 0;

  globalThis.setTimeout = (callback) => {
    callback();
    return 0;
  };

  try {
    const page = {
      async $() {
        return {};
      },
      url() {
        const value = urls[Math.min(urlIndex, urls.length - 1)];
        urlIndex += 1;
        return value;
      },
    };

    const generator = new VideoGenerator(page, {
      debug() {},
      info() {},
      warn() {},
      error() {},
      success() {},
    });

    generator._detectProgressPercentage = async () => ({ detected: false, percentage: null, text: null });
    generator._detectResolutionDowngrade = async () => ({ detected: false, actualResolution: null, message: null });
    generator._verifyVideoPlayable = async () => urlIndex >= 2;
    generator._detectABTest = async () => ({ detected: false, videoCount: 1 });
    generator._detectRateLimit = async () => ({ detected: false, message: null });
    generator._detectContentModeration = async () => ({ detected: false, message: null });
    generator._detectNetworkError = async () => ({ detected: false, message: null });
    generator._detectGenerationError = async () => ({ detected: false, message: null });

    const result = await generator._waitForCompletion(0, {
      onGenerationStarted: async () => {
        generationStartedCalls += 1;
      },
    });

    assert.equal(result.success, true);
    assert.equal(generationStartedCalls, 1);
  } finally {
    globalThis.setTimeout = originalSetTimeout;
  }
});

test('_enterPrompt accepts contenteditable whitespace normalization for structured prompts', async () => {
  const { VideoGenerator } = await loadGeneratorModule();

  assert.equal(typeof VideoGenerator, 'function', 'VideoGenerator should be exported');

  const expectedPrompt = '{\n  "reference_frame": "Use the reference image as the first frame."\n}';
  const normalizedEditorPrompt = '{\n\n  "reference_frame": "Use the reference image as the first frame."\n}';

  const promptInput = {
    async evaluate(callback) {
      return callback({
        getAttribute(name) {
          if (name === 'contenteditable') {
            return 'true';
          }

          return null;
        },
      });
    },
    async innerText() {
      return normalizedEditorPrompt;
    },
    async inputValue() {
      return normalizedEditorPrompt;
    },
    async click() {},
    async fill() {},
    async pressSequentially() {},
  };

  const page = {
    async waitForSelector() {
      return true;
    },
    async $(selector) {
      return selector ? promptInput : null;
    },
    keyboard: {
      async press() {},
    },
    url() {
      return 'https://grok.com/imagine';
    },
  };

  const generator = new VideoGenerator(page, {
    debug() {},
  });

  await assert.doesNotReject(() => generator._enterPrompt(expectedPrompt, 0));
});

test('_enterPrompt retries after the prompt is temporarily blocked by an overlay', async () => {
  const { VideoGenerator } = await loadGeneratorModule();

  const promptInput = createPromptElement();
  let waitCalls = 0;
  let hideCalls = 0;

  const page = {
    async waitForSelector() {
      waitCalls += 1;
      if (waitCalls === 1) {
        throw new Error('Prompt blocked');
      }
      return true;
    },
    async $(selector) {
      return selector ? promptInput : null;
    },
    keyboard: {
      async press() {},
    },
    async evaluate(callback, selectors) {
      hideCalls += 1;
      const originalDocument = globalThis.document;
      const originalHTMLElement = globalThis.HTMLElement;
      globalThis.HTMLElement = class HTMLElement {};
      const overlay = new globalThis.HTMLElement();
      overlay.style = { setProperty() {} };
      overlay.parentElement = null;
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
        globalThis.HTMLElement = originalHTMLElement;
      }
    },
    url() {
      return 'https://grok.com/imagine';
    },
  };

  const generator = new VideoGenerator(page, {
    debug() {},
    warn() {},
  });

  await assert.doesNotReject(() => generator._enterPrompt('retry prompt', 0));
  assert.equal(waitCalls, 2);
  assert.equal(hideCalls, 1);
});

test('_enterPrompt retries with direct assignment when verification is still empty after fill', async () => {
  const { VideoGenerator } = await loadGeneratorModule();

  let currentValue = '';
  let fillCalls = 0;
  const promptInput = {
    async evaluate(callback, value) {
      const node = {
        getAttribute(name) {
          if (name === 'contenteditable') {
            return null;
          }
          return null;
        },
        value: currentValue,
        innerText: currentValue,
        textContent: currentValue,
        dispatchEvent() {
          return true;
        },
      };

      const result = callback(node, value);
      currentValue = node.value ?? node.innerText ?? node.textContent ?? currentValue;
      return result;
    },
    async innerText() {
      return currentValue;
    },
    async inputValue() {
      return currentValue;
    },
    async click() {},
    async fill() {
      fillCalls += 1;
      return undefined;
    },
    async pressSequentially(value) {
      currentValue = value;
    },
    async isVisible() {
      return true;
    },
  };

  const page = {
    async $() {
      return promptInput;
    },
    async $$() {
      return [promptInput];
    },
    keyboard: {
      async press() {},
    },
    url() {
      return 'https://grok.com/imagine';
    },
  };

  const generator = new VideoGenerator(page, {
    debug() {},
    info() {},
    warn() {},
  });

  await assert.doesNotReject(() => generator._enterPrompt('retry prompt', 0));
  assert.equal(fillCalls, 1);
  assert.equal(currentValue, 'retry prompt');
});
