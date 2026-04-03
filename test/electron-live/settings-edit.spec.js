import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect, _electron as electron } from '@playwright/test';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..', '..');

function requireLiveEnv(name) {
  const value = String(process.env[name] || '').trim();
  if (!value) {
    throw new Error(`${name} must be set for live Electron automation`);
  }

  return value;
}

test('settings inputs stay editable across live refreshes', async () => {
  requireLiveEnv('GROK_DESKTOP_AUTOMATION');
  requireLiveEnv('GROK_DESKTOP_CONFIG_PATH');
  requireLiveEnv('GROK_DESKTOP_SECRETS_PATH');

  const electronApp = await electron.launch({
    args: ['frontend/desktop/main.js'],
    cwd: projectRoot,
  });

  const window = await electronApp.firstWindow();

  try {
    await expect(window.getByTestId('nav-settings')).toBeVisible();
    await window.getByTestId('nav-settings').click();
    await expect(window.getByTestId('settings-view')).toBeVisible();

    const hostField = window.getByTestId('settings-proxy-host');
    await expect(hostField).toBeVisible();

    await hostField.click();
    await expect.poll(async () => window.evaluate(() => document.activeElement?.getAttribute('data-testid'))).toBe('settings-proxy-host');

    await hostField.press('Control+A');
    await hostField.type('127.0.0.9', { delay: 40 });
    await expect(hostField).toHaveValue('127.0.0.9');

    await window.waitForTimeout(5500);
    await expect(hostField).toHaveValue('127.0.0.9');
  } finally {
    await electronApp.close().catch(() => {});
  }
});
