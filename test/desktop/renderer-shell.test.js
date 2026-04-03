import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..', '..');

async function readRendererFiles() {
  const rendererRoot = path.join(projectRoot, 'frontend', 'desktop', 'renderer');
  const [appJs, stylesCss] = await Promise.all([
    fs.readFile(path.join(rendererRoot, 'app.js'), 'utf-8'),
    fs.readFile(path.join(rendererRoot, 'styles.css'), 'utf-8'),
  ]);

  return { appJs, stylesCss };
}

test('renderer shell keeps one authoritative settings/detail implementation', async () => {
  const { appJs } = await readRendererFiles();

  assert.equal((appJs.match(/function field\(/g) || []).length, 1);
  assert.equal((appJs.match(/function renderSettings\(/g) || []).length, 1);
  assert.equal((appJs.match(/function renderDetail\(/g) || []).length, 1);
  assert.equal((appJs.match(/function bindInteractions\(/g) || []).length, 1);
  assert.doesNotMatch(appJs, /data-detail-action="output-file"/);
  assert.match(appJs, /data-testid="settings-save-header"/);
});

test('settings, proxy, and tunnel views claim the full workspace shell', async () => {
  const { stylesCss } = await readRendererFiles();

  for (const selector of [
    'body[data-view="settings"] .content-grid',
    'body[data-view="proxy"] .content-grid',
    'body[data-view="tunnel"] .content-grid',
    'body[data-view="settings"] #detail-panel',
    'body[data-view="proxy"] #detail-panel',
    'body[data-view="tunnel"] #detail-panel',
    'body[data-view="settings"] .hero',
    'body[data-view="proxy"] .hero',
    'body[data-view="tunnel"] .hero',
  ]) {
    assert.match(stylesCss, new RegExp(selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  }
});
