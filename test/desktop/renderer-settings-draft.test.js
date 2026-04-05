import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..', '..');

test('settings renderer preserves local draft edits during refresh cycles', async () => {
  const appJs = await fs.readFile(path.join(projectRoot, 'frontend', 'desktop', 'renderer', 'app.js'), 'utf-8');

  assert.match(appJs, /const settingsSource = state\.formDraft \|\| snapshot\.settings \|\| \{\};/);
  assert.match(appJs, /function preserveSettingsView\(forceRender = false\)/);
  assert.match(appJs, /if \(preserveSettingsView\(forceRender\)\) \{\s*renderBridgeStatus\(state\.snapshot\);/);
  assert.match(appJs, /if \(preserveSettingsView\(\)\) \{\s*renderBridgeStatus\(state\.snapshot\);/);
  assert.match(appJs, /field\('proxy\.warmSessionIdleTtlMs'/);
  assert.match(appJs, /field\('proxy\.videoGenerationTimeoutMs'/);
  assert.match(appJs, /toggleField\('proxy\.headless'/);
  assert.match(appJs, /toggleField\('proxy\.warmSessionsEnabled'/);
  assert.match(appJs, /proxy-reset-warm-session/);
  assert.match(appJs, /job-detail-timing-section/);
});
