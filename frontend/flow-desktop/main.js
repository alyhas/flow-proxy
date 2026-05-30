import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { buildFlowProxyEnv, resolveFlowDesktopSettings } from './config.js';
import { sanitizeSpawnEnv } from '../desktop/runtime-utils.js';

const require = createRequire(import.meta.url);
const { app, BrowserWindow } = require('electron');

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..', '..');

let proxyProcess = null;
let mainWindow = null;

function startFlowProxy(settings) {
  if (proxyProcess) {
    return proxyProcess;
  }

  proxyProcess = spawn(process.execPath, ['src/cli.js', 'flow', 'proxy'], {
    cwd: projectRoot,
    env: sanitizeSpawnEnv({
      ...process.env,
      ...buildFlowProxyEnv(settings),
    }),
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

  proxyProcess.stdout?.on('data', (chunk) => {
    console.log(`[flow-proxy] ${chunk.toString().trim()}`);
  });
  proxyProcess.stderr?.on('data', (chunk) => {
    console.error(`[flow-proxy] ${chunk.toString().trim()}`);
  });
  proxyProcess.on('close', () => {
    proxyProcess = null;
  });

  return proxyProcess;
}

async function createWindow() {
  const settings = resolveFlowDesktopSettings({ projectRoot });
  startFlowProxy(settings);

  mainWindow = new BrowserWindow({
    width: 980,
    height: 720,
    minWidth: 760,
    minHeight: 560,
    title: 'Google Flow Operator Console',
    backgroundColor: '#0b0b0c',
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.once('ready-to-show', () => mainWindow.show());
  await mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'), {
    query: {
      host: settings.host,
      port: String(settings.port),
    },
  });
}

app.whenReady().then(createWindow);

app.on('window-all-closed', () => {
  app.quit();
});

app.on('before-quit', () => {
  if (proxyProcess && !proxyProcess.killed) {
    proxyProcess.kill('SIGTERM');
  }
});
