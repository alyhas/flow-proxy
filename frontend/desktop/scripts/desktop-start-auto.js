import {
  getElectronBinaryPath,
  resolveDesktopProjectRoot,
} from '../live-runtime.js';
import { launchDesktopApp } from '../desktop-launcher.js';

try {
  const projectRoot = resolveDesktopProjectRoot();
  launchDesktopApp({
    electronPath: getElectronBinaryPath(),
    projectRoot,
    env: {
      ...process.env,
      GROK_DESKTOP_AUTO_START: process.env.GROK_DESKTOP_AUTO_START || 'proxy,tunnel',
    },
  });
} catch (error) {
  console.error(error.message || error);
  process.exit(typeof error.exitCode === 'number' ? error.exitCode : 1);
}
