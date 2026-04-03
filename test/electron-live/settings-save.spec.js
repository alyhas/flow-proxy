import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect, _electron as electron } from '@playwright/test';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..', '..');

async function prepareTempDesktopFiles() {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'grok-desktop-save-'));
  const configPath = path.join(tempDir, 'console-config.json');
  const secretsPath = path.join(tempDir, 'console-secrets.json');

  await fs.copyFile(
    path.join(projectRoot, 'api-data', 'desktop', 'console-config.json'),
    configPath,
  );
  await fs.copyFile(
    path.join(projectRoot, 'api-data', 'desktop', 'console-secrets.json'),
    secretsPath,
  );

  return { tempDir, configPath, secretsPath };
}

test('settings save persists edited numeric values through the UI', async () => {
  const files = await prepareTempDesktopFiles();

  const electronApp = await electron.launch({
    args: ['frontend/desktop/main.js'],
    cwd: projectRoot,
    env: {
      ...process.env,
      GROK_DESKTOP_CONFIG_PATH: files.configPath,
      GROK_DESKTOP_SECRETS_PATH: files.secretsPath,
      GROK_DESKTOP_AUTO_START: '',
    },
  });

  const window = await electronApp.firstWindow();

  try {
    await window.getByTestId('nav-settings').click();
    await expect(window.getByTestId('settings-view')).toBeVisible({ timeout: 30000 });

    const parallelField = window.getByTestId('settings-proxy-defaultparallelperrun');
    const maxActiveField = window.getByTestId('settings-proxy-maxactiverunsglobal');

    await parallelField.click();
    await parallelField.press('Control+A');
    await parallelField.type('10', { delay: 40 });
    await expect(parallelField).toHaveValue('10');

    await maxActiveField.click();
    await maxActiveField.press('Control+A');
    await maxActiveField.type('10', { delay: 40 });
    await expect(maxActiveField).toHaveValue('10');

    await window.getByTestId('settings-save-header').click();
    await expect.poll(async () => await window.locator('.toast-title').textContent()).toBe('Settings saved');

    const saved = JSON.parse(await fs.readFile(files.configPath, 'utf-8'));
    expect(saved.proxy.defaultParallelPerRun).toBe(10);
    expect(saved.proxy.maxActiveRunsGlobal).toBe(10);
  } finally {
    await electronApp.close().catch(() => {});
    await fs.rm(files.tempDir, { recursive: true, force: true }).catch(() => {});
  }
});
