import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..', '..');

test('renderer includes dense layout hooks for settings and job detail views', async () => {
  const [indexHtml, appJs, stylesCss] = await Promise.all([
    fs.readFile(path.join(projectRoot, 'frontend', 'desktop', 'renderer', 'index.html'), 'utf-8'),
    fs.readFile(path.join(projectRoot, 'frontend', 'desktop', 'renderer', 'app.js'), 'utf-8'),
    fs.readFile(path.join(projectRoot, 'frontend', 'desktop', 'renderer', 'styles.css'), 'utf-8'),
  ]);

  for (const hook of [
    'data-testid="job-card-header"',
    'data-testid="job-card-meta"',
    'data-testid="settings-save-bar"',
    'data-testid="settings-save-inline"',
    'data-testid="job-detail-sections"',
    'data-testid="job-detail-output-list"',
  ]) {
    assert.match(appJs, new RegExp(hook.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  }

  assert.match(appJs, /document\.body\.dataset\.currentView = state\.view/);
  assert.match(indexHtml, /data-testid="detail-panel"/);
  assert.match(stylesCss, /body\[data-current-view="settings"\]\s+\.content-grid/);
  assert.match(stylesCss, /body\[data-current-view="settings"\]\s+#detail-panel/);
  assert.match(stylesCss, /\.hero-copy\s*\{\s*display:\s*none;/);
  assert.match(stylesCss, /\.hero-metrics\s*\{[\s\S]*grid-template-columns:\s*repeat\(4,\s*minmax\(0,\s*1fr\)\)/);
});
