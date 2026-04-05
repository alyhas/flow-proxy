import test from 'node:test';
import assert from 'node:assert/strict';

async function loadGenerationControllersModule() {
  try {
    return await import('../../src/core/generation-controllers.js');
  } catch (error) {
    if (error.code === 'ERR_MODULE_NOT_FOUND') {
      return {};
    }

    throw error;
  }
}

function createFakeSession() {
  const calls = [];

  return {
    calls,
    async setPrompt(prompt) {
      calls.push(['setPrompt', prompt]);
    },
    async selectMode(mode) {
      calls.push(['selectMode', mode]);
    },
    async uploadSourceImage(filePath) {
      calls.push(['uploadSourceImage', filePath]);
    },
    async ensureSourceImageReady() {
      calls.push(['ensureSourceImageReady']);
    },
    async selectRatio(ratio) {
      calls.push(['selectRatio', ratio]);
    },
    async selectDuration(durationLabel) {
      calls.push(['selectDuration', durationLabel]);
    },
    async selectQuality(qualityLabel) {
      calls.push(['selectQuality', qualityLabel]);
    },
    async generateImage(prompt, options = {}) {
      calls.push(['generateImage', prompt, options.promptAlreadySet ?? false]);
      if (options.onStage) {
        await options.onStage('generating');
        await options.onStage('downloading');
      }

      return { files: ['result.png'] };
    },
    async generateVideo(prompt, options = {}) {
      calls.push(['generateVideo', prompt, options.promptAlreadySet ?? false]);
      if (options.onStage) {
        await options.onStage('generating');
        await options.onStage('downloading');
      }

      return { files: ['result.mp4'] };
    },
  };
}

test('TextToVideoController selects mode, ratio, duration, and quality before generating', async () => {
  const { TextToVideoController } = await loadGenerationControllersModule();

  assert.equal(typeof TextToVideoController, 'function', 'TextToVideoController should be exported');

  const session = createFakeSession();
  const stages = [];
  const controller = new TextToVideoController({
    session,
    request: {
      prompt: 'slow dolly push through neon alley',
      ratio: '9:16',
      duration: 6,
      quality: '480p',
    },
    onStage(stage) {
      stages.push(stage);
    },
  });

  const result = await controller.run();

  assert.deepEqual(result.files, ['result.mp4']);
  assert.deepEqual(session.calls, [
    ['selectMode', 'video'],
    ['setPrompt', 'slow dolly push through neon alley'],
    ['selectRatio', '9:16'],
    ['selectDuration', '6s'],
    ['selectQuality', '480p'],
    ['generateVideo', 'slow dolly push through neon alley', true],
  ]);
  assert.deepEqual(stages, ['submitting', 'generating', 'downloading']);
});

test('ImageToVideoController uploads the source after prompt/options and then submits immediately', async () => {
  const { ImageToVideoController } = await loadGenerationControllersModule();

  assert.equal(typeof ImageToVideoController, 'function', 'ImageToVideoController should be exported');

  const session = createFakeSession();
  const stages = [];
  const controller = new ImageToVideoController({
    session,
    request: {
      prompt: 'gentle breeze moves the hair',
      ratio: '9:16',
      duration: 10,
      quality: '720p',
      source: {
        type: 'upload',
        filePath: 'D:/temp/source.png',
      },
    },
    onStage(stage) {
      stages.push(stage);
    },
  });

  await controller.run();

  assert.deepEqual(session.calls, [
    ['selectMode', 'video'],
    ['setPrompt', 'gentle breeze moves the hair'],
    ['selectRatio', '9:16'],
    ['selectDuration', '10s'],
    ['selectQuality', '720p'],
    ['uploadSourceImage', 'D:/temp/source.png'],
    ['generateVideo', 'gentle breeze moves the hair', true],
  ]);
  assert.deepEqual(stages, ['uploading', 'submitting', 'generating', 'downloading']);
});

test('ImageToImageController ignores missing aspect ratio controls and uploads last', async () => {
  const { ImageToImageController } = await loadGenerationControllersModule();

  assert.equal(typeof ImageToImageController, 'function', 'ImageToImageController should be exported');

  const session = createFakeSession();
  session.selectRatio = async () => {
    throw new Error('Aspect ratio button not found');
  };

  const stages = [];
  const controller = new ImageToImageController({
    session,
    request: {
      prompt: 'turn this into watercolor',
      ratio: '1:1',
      source: {
        type: 'upload',
        filePath: 'D:/temp/source.png',
      },
    },
    onStage(stage) {
      stages.push(stage);
    },
  });

  const result = await controller.run();

  assert.deepEqual(result.files, ['result.png']);
  assert.deepEqual(session.calls, [
    ['selectMode', 'image'],
    ['setPrompt', 'turn this into watercolor'],
    ['uploadSourceImage', 'D:/temp/source.png'],
    ['generateImage', 'turn this into watercolor', true],
  ]);
  assert.deepEqual(stages, ['uploading', 'submitting', 'generating', 'downloading']);
});
