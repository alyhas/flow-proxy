import fs from 'node:fs/promises';
import path from 'node:path';

function sanitizeEvidenceLabel(label) {
  return String(label || 'capture')
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    || 'capture';
}

async function readVisibleDom(page) {
  try {
    return await page.evaluate(() => {
      const text = document.body?.innerText || '';
      const controls = [...document.querySelectorAll('button, [role="button"], [role="menuitem"], input, textarea, [contenteditable="true"], video')]
        .map((node) => {
          const rect = node.getBoundingClientRect();
          return {
            tag: node.tagName,
            role: node.getAttribute('role'),
            ariaLabel: node.getAttribute('aria-label'),
            type: node.getAttribute('type'),
            text: (node.innerText || node.textContent || node.value || '').trim().slice(0, 160),
            visible: Boolean(rect.width && rect.height),
            rect: {
              x: Math.round(rect.x),
              y: Math.round(rect.y),
              width: Math.round(rect.width),
              height: Math.round(rect.height),
            },
          };
        });

      return JSON.stringify({
        url: location.href,
        title: document.title,
        text: text.slice(0, 12000),
        controls,
      }, null, 2);
    });
  } catch (error) {
    return `DOM capture failed: ${error.message}`;
  }
}

export class FlowEvidenceWriter {
  constructor({ outputDir }) {
    this.outputDir = outputDir;
  }

  async ensureOutputDir() {
    await fs.mkdir(this.outputDir, { recursive: true });
  }

  async capture(page, label) {
    await this.ensureOutputDir();
    const safeLabel = sanitizeEvidenceLabel(label);
    const screenshotPath = path.join(this.outputDir, `${safeLabel}.png`);
    const domPath = path.join(this.outputDir, `${safeLabel}.json`);

    await page.screenshot({
      path: screenshotPath,
      fullPage: false,
    });
    await fs.writeFile(domPath, await readVisibleDom(page));

    return {
      label,
      screenshotPath,
      domPath,
    };
  }

  async writeResult(result) {
    await this.ensureOutputDir();
    const resultPath = path.join(this.outputDir, 'result.json');
    await fs.writeFile(resultPath, JSON.stringify(result, null, 2));
    return resultPath;
  }

  async writeBinaryArtifact(fileName, data) {
    await this.ensureOutputDir();
    const safeName = path.basename(fileName || 'artifact.bin').replace(/[^a-z0-9._-]+/gi, '-') || 'artifact.bin';
    const filePath = path.join(this.outputDir, safeName);
    await fs.writeFile(filePath, data);
    return filePath;
  }
}

export default FlowEvidenceWriter;
