import fs from 'node:fs/promises';

function cleanValue(value) {
  return String(value || '').trim().replace(/^['"]|['"]$/g, '');
}

function matchValue(configText, expression) {
  const match = String(configText || '').match(expression);
  return cleanValue(match?.[1] || '');
}

export function parseCloudflaredConfig(configText) {
  const normalized = String(configText || '');

  return {
    tunnelId: matchValue(normalized, /^\s*tunnel:\s*(.+)\s*$/m),
    credentialsFile: matchValue(normalized, /^\s*credentials-file:\s*(.+)\s*$/m),
    hostname: matchValue(normalized, /^\s*-\s*hostname:\s*(.+)\s*$/m),
  };
}

export async function loadCloudflaredConfig(configPath) {
  if (!configPath) {
    return null;
  }

  try {
    const configText = await fs.readFile(configPath, 'utf-8');
    return {
      ...parseCloudflaredConfig(configText),
      configPath,
    };
  } catch (error) {
    if (error.code === 'ENOENT') {
      return null;
    }

    throw error;
  }
}

export default {
  parseCloudflaredConfig,
  loadCloudflaredConfig,
};
