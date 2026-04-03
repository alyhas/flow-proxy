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

async function toggleLifecycle(window, { startId, stopId }) {
  const startButton = window.locator(`[data-testid="${startId}"]`);
  const stopButton = window.locator(`[data-testid="${stopId}"]`);
  const initiallyRunning = await stopButton.isVisible().catch(() => false);

  if (initiallyRunning) {
    await stopButton.click();
    await expect(startButton).toBeVisible({ timeout: 60000 });
    await startButton.click();
    await expect(stopButton).toBeVisible({ timeout: 60000 });
    return;
  }

  await startButton.click();
  await expect(stopButton).toBeVisible({ timeout: 60000 });
  await stopButton.click();
  await expect(startButton).toBeVisible({ timeout: 60000 });
}

test.describe.configure({ mode: 'serial' });

test('live Electron operator console supports the core ops suite', async () => {
  requireLiveEnv('GROK_DESKTOP_AUTOMATION');
  requireLiveEnv('GROK_DESKTOP_CONFIG_PATH');
  requireLiveEnv('GROK_DESKTOP_SECRETS_PATH');

  const electronApp = await electron.launch({
    args: ['frontend/desktop/main.js'],
    cwd: projectRoot,
  });

  const window = await electronApp.firstWindow();

  try {
    await expect.poll(async () => window.evaluate(() => document.body.dataset.automationMode)).toBe('live');
    await expect.poll(async () => window.evaluate(() => document.body.dataset.liveAutomation)).toBe('true');
    await expect(window.getByTestId('bridge-connection')).toHaveText(/Live bridge|Connected/i, { timeout: 30000 });
    await expect(window.getByTestId('bridge-note')).not.toContainText(/demo/i);
    await expect(window.getByTestId('refresh-button')).toBeVisible();

    const views = [
      ['nav-dashboard', 'dashboard-jobs-section'],
      ['nav-jobs', 'jobs-view'],
      ['nav-accounts', 'accounts-view'],
      ['nav-proxy', 'proxy-view'],
      ['nav-tunnel', 'tunnel-view'],
      ['nav-settings', 'settings-view'],
    ];

    for (const [navId, viewId] of views) {
      await window.getByTestId(navId).click();
      await expect(window.getByTestId(viewId)).toBeVisible({ timeout: 30000 });
    }

    await window.getByTestId('refresh-button').click();
    await expect(window.getByTestId('bridge-connection')).toHaveText(/Live bridge|Connected/i, { timeout: 30000 });

    await window.getByTestId('nav-proxy').click();
    await expect(window.getByTestId('proxy-stats')).toBeVisible();
    await toggleLifecycle(window, { startId: 'proxy-start', stopId: 'proxy-stop' });

    await window.getByTestId('nav-tunnel').click();
    await expect(window.getByTestId('tunnel-stats')).toBeVisible();
    await toggleLifecycle(window, { startId: 'tunnel-start', stopId: 'tunnel-stop' });

    await window.getByTestId('nav-jobs').click();
    await expect(window.getByTestId('jobs-list')).toBeVisible();
    const firstJob = window.locator('[data-testid="job-row"]').first();
    if (await firstJob.count()) {
      await firstJob.click();
      await expect(window.getByTestId('detail-root')).toBeVisible();
    }

    await window.getByTestId('nav-accounts').click();
    await expect(window.getByTestId('accounts-list')).toBeVisible();
    await expect(window.locator('[data-testid="account-row"]').first()).toBeVisible();

    await window.getByTestId('nav-settings').click();
    await expect(window.getByTestId('settings-view')).toBeVisible();
    await expect(window.getByTestId('settings-proxy-host')).toBeVisible();
    await expect(window.getByTestId('settings-tunnel-hostname')).toBeVisible();
  } finally {
    await electronApp.close().catch(() => {});
  }
});
