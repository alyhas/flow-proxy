import fs from 'node:fs';
import os from 'node:os';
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
const desktopLogPath = path.join(projectRoot, 'logs', 'flow-desktop.log');

let proxyProcess = null;
let mainWindow = null;

function isBrokenPipeError(error) {
  return error?.code === 'EPIPE' || /\bEPIPE\b|broken pipe/i.test(error?.message || '');
}

for (const stream of [process.stdout, process.stderr]) {
  stream?.on?.('error', (error) => {
    if (!isBrokenPipeError(error)) {
      process.nextTick(() => {
        throw error;
      });
    }
  });
}

function createProxySpawnOptions(settings) {
  const env = sanitizeSpawnEnv({
    ...process.env,
    ...buildFlowProxyEnv(settings),
  });
  const bundledNode = path.join(
    os.homedir(),
    '.cache',
    'codex-runtimes',
    'codex-primary-runtime',
    'dependencies',
    'node',
    'bin',
    process.platform === 'win32' ? 'node.exe' : 'node',
  );
  const command = [
    process.env.GOOGLE_FLOW_NODE_BINARY,
    process.env.FLOW_NODE_BINARY,
    process.env.npm_node_execpath,
    bundledNode,
    process.execPath,
  ].find((candidate) => {
    if (!candidate) {
      return false;
    }
    try {
      fs.accessSync(candidate);
      return true;
    } catch {
      return false;
    }
  }) || process.execPath;

  return { command, env };
}

function logProxyChunk(method, chunk) {
  const text = chunk.toString().trim();
  if (!text) {
    return;
  }

  try {
    fs.mkdirSync(path.dirname(desktopLogPath), { recursive: true });
    fs.appendFileSync(
      desktopLogPath,
      `[${new Date().toISOString()}] [flow-proxy:${method}] ${text}\n`,
    );
  } catch {
    // Electron can be launched without a stable stdout/stderr pipe on Windows.
    // Logging must never crash the operator console.
  }
}

function startFlowProxy(settings) {
  if (proxyProcess) {
    return proxyProcess;
  }

  const { command, env } = createProxySpawnOptions(settings);

  proxyProcess = spawn(command, ['src/cli.js', 'flow', 'proxy'], {
    cwd: projectRoot,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

  proxyProcess.stdout?.on('data', (chunk) => {
    logProxyChunk('log', chunk);
  });
  proxyProcess.stderr?.on('data', (chunk) => {
    logProxyChunk('error', chunk);
  });
  proxyProcess.on('error', (error) => {
    logProxyChunk('error', Buffer.from(error.message));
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
