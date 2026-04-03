import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..', '..');

test('renderer exposes stable automation hooks for the live Electron suite', async () => {
  const [indexHtml, appJs] = await Promise.all([
    fs.readFile(path.join(projectRoot, 'frontend', 'desktop', 'renderer', 'index.html'), 'utf-8'),
    fs.readFile(path.join(projectRoot, 'frontend', 'desktop', 'renderer', 'app.js'), 'utf-8'),
  ]);

  for (const hook of [
    'data-testid="nav-dashboard"',
    'data-testid="nav-jobs"',
    'data-testid="nav-accounts"',
    'data-testid="nav-proxy"',
    'data-testid="nav-tunnel"',
    'data-testid="nav-settings"',
    'data-testid="bridge-connection"',
    'data-testid="refresh-button"',
  ]) {
    assert.match(indexHtml, new RegExp(hook.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  }

  for (const hook of [
    'data-testid="proxy-view"',
    'data-testid="tunnel-view"',
    'data-testid="jobs-view"',
    'data-testid="accounts-view"',
    'data-testid="settings-view"',
    'data-testid="job-row"',
    'data-testid="account-row"',
    'data-testid="settings-save-bar"',
    'data-testid="job-detail-sections"',
    'data-testid="job-detail-output-list"',
    "field('proxy.host'",
    "field('tunnel.hostname'",
    'data-testid="settings-${slugify(name)}"',
    'dataset.automationMode',
    'dataset.liveAutomation',
    'document.body.dataset.view',
  ]) {
    assert.match(appJs, new RegExp(hook.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  }
});
