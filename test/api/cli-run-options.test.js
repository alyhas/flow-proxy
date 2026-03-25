import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mergeStartRunOptionsWithConfig,
  mergeMaxExtendOptionsWithConfig,
} from '../../src/core/cli-run-options.js';

test('mergeStartRunOptionsWithConfig maps config defaults and cleanup alias for CLI handoff', () => {
  const merged = mergeStartRunOptionsWithConfig({
    options: {
      parallel: '1',
      count: '10',
      autoDownload: true,
      autoUpscale: true,
      autoDelete: false,
      autoExtend: false,
      extendFromTime: undefined,
    },
    configData: {
      parallel: 4,
      count: 7,
      autoDownload: false,
      autoUpscale: false,
      autoDelete: true,
      autoExtend: true,
      extendFromTime: 5.5,
      downloadAndDeleteRemainingVideos: true,
    },
    defaultBatchSize: 10,
  });

  assert.deepEqual(merged, {
    parallel: 4,
    count: 7,
    autoDownload: false,
    autoUpscale: false,
    autoDelete: true,
    autoExtend: true,
    extendFromTime: 5.5,
    downloadAndDeleteRemaining: true,
  });
});

test('mergeMaxExtendOptionsWithConfig preserves explicit CLI values', () => {
  const merged = mergeMaxExtendOptionsWithConfig({
    options: {
      parallel: '3',
      count: '2',
      autoDownload: false,
      autoUpscale: false,
      autoDelete: true,
      extendFromTime: 7,
    },
    configData: {
      parallel: 9,
      count: 8,
      autoDownload: true,
      autoUpscale: true,
      autoDelete: false,
      extendFromTime: 1.5,
    },
  });

  assert.deepEqual(merged, {
    parallel: '3',
    count: '2',
    autoDownload: false,
    autoUpscale: false,
    autoDelete: true,
    extendFromTime: 7,
  });
});

test('mergeStartRunOptionsWithConfig keeps explicit cleanup flag over config defaults', () => {
  const merged = mergeStartRunOptionsWithConfig({
    options: {
      parallel: '1',
      count: '10',
      autoDownload: true,
      autoUpscale: true,
      autoDelete: false,
      autoExtend: false,
      downloadAndDeleteRemaining: true,
    },
    configData: {
      downloadAndDeleteRemainingVideos: false,
    },
    defaultBatchSize: 10,
  });

  assert.equal(merged.downloadAndDeleteRemaining, true);
});
