import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createDesktopSettingsStore } from './config-store.js';
import { createProxyService } from './proxy-service.js';
import { createTunnelService } from './tunnel-service.js';
import { createAccountsService } from './accounts-service.js';
import { createJobsService } from './jobs-service.js';
import { createDesktopController } from './controller.js';
import { registerDesktopIpc } from './ipc.js';
import { resolveDesktopLaunchOptions } from './launch-options.js';
import { runDesktopStartupSequence } from './startup.js';

const require = createRequire(import.meta.url);
const { app, BrowserWindow, dialog, ipcMain } = require('electron');

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..', '..');

let mainWindow = null;
let proxyService = null;
let tunnelService = null;

async function createMainWindow() {
  const launchOptions = resolveDesktopLaunchOptions({
    env: process.env,
    projectRoot,
  });

  const settingsStore = createDesktopSettingsStore({
    projectRoot,
    configPath: launchOptions.configPath,
    secretsPath: launchOptions.secretsPath,
  });
  proxyService = createProxyService({ projectRoot, settingsStore });
  tunnelService = createTunnelService({ settingsStore });
  const accountsService = createAccountsService();
  const jobsService = createJobsService({ settingsStore });
  const controller = createDesktopController({
    settingsStore,
    proxyService,
    tunnelService,
    accountsService,
    jobsService,
    launchOptions,
  });

  registerDesktopIpc(ipcMain, controller);

  mainWindow = new BrowserWindow({
    width: launchOptions.window.width,
    height: launchOptions.window.height,
    minWidth: launchOptions.window.minWidth,
    minHeight: launchOptions.window.minHeight,
    backgroundColor: launchOptions.window.backgroundColor,
    title: launchOptions.window.title,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
  });

  await mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  void runDesktopStartupSequence({
    launchOptions,
    proxyService,
    tunnelService,
    async reportStartupError({ service, error }) {
      console.error(`Desktop auto-start failed for ${service}`, error);
      if (mainWindow && !mainWindow.isDestroyed()) {
        await dialog.showMessageBox(mainWindow, {
          type: 'error',
          title: 'Startup Error',
          message: `Unable to auto-start the ${service}.`,
          detail: error?.message || 'Unknown startup error.',
        });
      }
    },
  });
}

app.whenReady().then(createMainWindow);

app.on('window-all-closed', () => {
  app.quit();
});

app.on('before-quit', () => {
  void Promise.allSettled([
    proxyService?.stop?.(),
    tunnelService?.stop?.(),
  ]);
});
