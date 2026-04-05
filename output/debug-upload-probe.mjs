import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs/promises';
import { GrokGenerationSession } from '../src/core/generation-session.js';

const filePath = process.argv[2];

if (!filePath) {
  console.error('Usage: node output/debug-upload-probe.mjs <image-file>');
  process.exit(1);
}

const cacheDir = path.join(os.tmpdir(), `grok-upload-probe-${Date.now()}`);
const downloadDir = path.join(cacheDir, 'downloads');
await fs.mkdir(downloadDir, { recursive: true });

const session = new GrokGenerationSession({
  accountAlias: 'local-smoke',
  cacheDir,
  downloadDir,
  jobId: `probe-${Date.now()}`,
  headless: true,
});

try {
  await session.initialize();
  await session.selectMode('video');
  await session.setPrompt('probe prompt');
  await session.selectDuration('6s');
  await session.selectQuality('480p');
  await session.uploadSourceImage(filePath);
  await session.page.waitForTimeout(2500);

  const snapshot = await session.page.evaluate(() => {
    const isVisible = (element) => {
      if (!element) return false;
      const rect = element.getBoundingClientRect?.();
      return Boolean(rect && rect.width > 0 && rect.height > 0);
    };

    const compactNode = (node) => ({
      tag: node.tagName,
      text: (node.innerText || node.textContent || '').trim().slice(0, 200),
      aria: node.getAttribute?.('aria-label') || '',
      title: node.getAttribute?.('title') || '',
      role: node.getAttribute?.('role') || '',
      className: typeof node.className === 'string' ? node.className : '',
    });

    const queryBar = [...document.querySelectorAll('.query-bar')].find(isVisible);
    const queryButtons = queryBar
      ? [...queryBar.querySelectorAll('button,[role="button"],[role="radio"]')]
          .filter(isVisible)
          .map(compactNode)
      : [];
    const queryImages = queryBar
      ? [...queryBar.querySelectorAll('img,video,canvas')]
          .filter(isVisible)
          .map((node) => ({
            ...compactNode(node),
            src: (node.currentSrc || node.src || '').slice(0, 250),
            alt: node.alt || '',
          }))
      : [];
    const fileInputs = [...document.querySelectorAll('input[type="file"]')].map((input, index) => ({
      index,
      accept: input.getAttribute('accept') || '',
      connected: Boolean(input.isConnected),
      disabled: Boolean(input.disabled),
      visible: isVisible(input),
      files: input.files ? input.files.length : -1,
      inQueryBar: Boolean(queryBar && queryBar.contains(input)),
    }));
    const visibleImages = [...document.querySelectorAll('img')]
      .filter(isVisible)
      .slice(0, 20)
      .map((img) => ({
        alt: img.alt || '',
        src: (img.currentSrc || img.src || '').slice(0, 250),
        className: typeof img.className === 'string' ? img.className : '',
        inQueryBar: Boolean(queryBar && queryBar.contains(img)),
        parentText: (img.parentElement?.innerText || '').trim().slice(0, 150),
      }));

    return {
      url: location.href,
      queryBarText: (queryBar?.innerText || '').trim().slice(0, 1000),
      queryButtons,
      queryImages,
      fileInputs,
      visibleImages,
      bodyText: (document.body?.innerText || '').trim().slice(0, 1500),
    };
  });

  console.log(JSON.stringify(snapshot, null, 2));
} finally {
  await session.close().catch(() => {});
  await fs.rm(cacheDir, { recursive: true, force: true }).catch(() => {});
}
