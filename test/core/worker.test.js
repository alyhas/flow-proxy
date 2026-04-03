import test from 'node:test';
import assert from 'node:assert/strict';
import { ParallelWorker } from '../../src/core/worker.js';

function createButton(label) {
  return {
    label,
    clicked: false,
    async isVisible() {
      return true;
    },
    async getAttribute(name) {
      return name === 'aria-label' ? label : null;
    },
    async innerText() {
      return label;
    },
    async click() {
      this.clicked = true;
    },
  };
}

function createWorkerHarness(labels) {
  const buttons = labels.map(createButton);
  const promptClicks = [];
  const logger = {
    info() {},
    warn() {},
    debug() {},
    error() {},
    success() {},
  };

  const page = {
    async $() {
      return {
        async click() {
          promptClicks.push('prompt');
        },
      };
    },
    async $$() {
      return buttons;
    },
  };

  const worker = new ParallelWorker(0, 'demo', 'https://grok.com/imagine/post/example', 'prompt', null, logger, 'D:/cache', {});
  worker.page = page;
  worker.logger = logger;

  return { worker, buttons, promptClicks };
}

test('worker selects an exact duration pill when configured', async () => {
  const { worker, buttons, promptClicks } = createWorkerHarness(['6s', '10s']);

  await worker._selectDuration('6s');

  assert.equal(promptClicks.length, 1);
  assert.equal(buttons[0].clicked, true);
  assert.equal(buttons[1].clicked, false);
  assert.equal(worker.selectedDuration, '6s');
});

test('worker selects an exact resolution pill when configured', async () => {
  const { worker, buttons, promptClicks } = createWorkerHarness(['480p', '720p']);

  await worker._selectResolution('720p');

  assert.equal(promptClicks.length, 1);
  assert.equal(buttons[0].clicked, false);
  assert.equal(buttons[1].clicked, true);
  assert.equal(worker.selectedResolution, '720p');
});
