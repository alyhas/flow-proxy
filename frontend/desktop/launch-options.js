import path from 'node:path';

function parseAutoStartTargets(value) {
  const allowedTargets = new Set(['proxy', 'tunnel']);

  return Array.from(new Set(
    String(value || '')
      .split(',')
      .map((entry) => entry.trim().toLowerCase())
      .filter((entry) => allowedTargets.has(entry)),
  ));
}

export function resolveDesktopLaunchOptions({
  env = process.env,
  projectRoot,
} = {}) {
  if (!projectRoot) {
    throw new Error('projectRoot is required');
  }

  const automationMode = String(env.GROK_DESKTOP_AUTOMATION || 'manual').trim().toLowerCase() === 'live'
    ? 'live'
    : 'manual';

  return {
    automationMode,
    isLiveAutomation: automationMode === 'live',
    autoStartTargets: parseAutoStartTargets(env.GROK_DESKTOP_AUTO_START),
    configPath: path.resolve(
      env.GROK_DESKTOP_CONFIG_PATH
        || path.join(projectRoot, 'api-data', 'desktop', 'console-config.json'),
    ),
    secretsPath: path.resolve(
      env.GROK_DESKTOP_SECRETS_PATH
        || path.join(projectRoot, 'api-data', 'desktop', 'console-secrets.json'),
    ),
    window: {
      width: 1440,
      height: 960,
      minWidth: 1180,
      minHeight: 760,
      title: 'Grok Operator Console',
      backgroundColor: '#0f1722',
    },
  };
}

export default resolveDesktopLaunchOptions;
