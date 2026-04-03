import { spawn } from 'node:child_process';
import { sanitizeSpawnEnv } from './runtime-utils.js';

const DESKTOP_ENTRY = 'frontend/desktop/main.js';

export function launchDesktopApp({
  electronPath,
  projectRoot,
  env = process.env,
  spawnProcess = spawn,
} = {}) {
  if (!electronPath) {
    throw new Error('electronPath is required');
  }

  if (!projectRoot) {
    throw new Error('projectRoot is required');
  }

  const child = spawnProcess(electronPath, [DESKTOP_ENTRY], {
    cwd: projectRoot,
    env: sanitizeSpawnEnv(env),
    detached: true,
    stdio: 'ignore',
    windowsHide: false,
  });

  child.unref?.();
  return child;
}

export default {
  launchDesktopApp,
};
