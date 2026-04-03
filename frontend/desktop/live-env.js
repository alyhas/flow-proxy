import fs from 'node:fs/promises';
import path from 'node:path';

export async function prepareLiveAutomationFiles({
  projectRoot,
  sourceConfigPath = path.join(projectRoot, 'api-data', 'desktop', 'console-config.json'),
  sourceSecretsPath = path.join(projectRoot, 'api-data', 'desktop', 'console-secrets.json'),
  targetDir = path.join(projectRoot, 'api-data', 'desktop-automation'),
} = {}) {
  if (!projectRoot) {
    throw new Error('projectRoot is required');
  }

  const configPath = path.join(targetDir, 'console-config.live.json');
  const secretsPath = path.join(targetDir, 'console-secrets.live.json');

  const [configText, secretsText] = await Promise.all([
    fs.readFile(sourceConfigPath, 'utf-8').catch((error) => {
      throw new Error(`Source desktop config not found at ${sourceConfigPath}: ${error.message}`);
    }),
    fs.readFile(sourceSecretsPath, 'utf-8').catch((error) => {
      throw new Error(`Source desktop secrets not found at ${sourceSecretsPath}: ${error.message}`);
    }),
  ]);

  await fs.mkdir(targetDir, { recursive: true });
  await Promise.all([
    fs.writeFile(configPath, configText),
    fs.writeFile(secretsPath, secretsText),
  ]);

  return {
    configPath,
    secretsPath,
    env: {
      GROK_DESKTOP_AUTOMATION: 'live',
      GROK_DESKTOP_CONFIG_PATH: configPath,
      GROK_DESKTOP_SECRETS_PATH: secretsPath,
    },
  };
}

export default prepareLiveAutomationFiles;
