import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './test/electron-live',
  timeout: 180000,
  fullyParallel: false,
  workers: 1,
  reporter: 'list',
  use: {
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'off',
  },
  outputDir: 'output/playwright/desktop-live',
});
