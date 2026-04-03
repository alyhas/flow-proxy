import fs from 'node:fs/promises';
import { spawn } from 'node:child_process';

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function deepMerge(base, patch) {
  if (!isPlainObject(base)) {
    return isPlainObject(patch) ? deepMerge({}, patch) : patch;
  }

  if (!isPlainObject(patch)) {
    return patch === undefined ? { ...base } : patch;
  }

  const merged = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    if (isPlainObject(value) && isPlainObject(base[key])) {
      merged[key] = deepMerge(base[key], value);
      continue;
    }

    merged[key] = value;
  }

  return merged;
}

export function appendRecentEvent(events, event, maxEntries = 80) {
  events.push({
    timestamp: new Date().toISOString(),
    ...event,
  });

  if (events.length > maxEntries) {
    events.splice(0, events.length - maxEntries);
  }
}

export function attachProcessLogger(stream, source, events, maxEntries = 80) {
  if (!stream?.on) {
    return;
  }

  stream.on('data', (chunk) => {
    const text = String(chunk ?? '');
    const lines = text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);

    if (lines.length === 0 && text.trim()) {
      appendRecentEvent(events, { source, message: text.trim() }, maxEntries);
      return;
    }

    for (const message of lines) {
      appendRecentEvent(events, { source, message }, maxEntries);
    }
  });
}

export async function pathExists(filePath, access = fs.access) {
  if (!filePath) {
    return false;
  }

  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

export function sanitizeSpawnEnv(env = process.env) {
  const sanitized = {};

  for (const [key, value] of Object.entries(env || {})) {
    if (!key || key.startsWith('=')) {
      continue;
    }

    if (value === undefined || value === null) {
      continue;
    }

    sanitized[key] = String(value);
  }

  return sanitized;
}

export async function runBufferedCommand(command, args, options = {}) {
  const spawned = spawn(command, args, {
    cwd: options.cwd,
    env: sanitizeSpawnEnv(options.env || process.env),
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

  let stdout = '';
  let stderr = '';

  spawned.stdout?.on('data', (chunk) => {
    stdout += String(chunk ?? '');
  });

  spawned.stderr?.on('data', (chunk) => {
    stderr += String(chunk ?? '');
  });

  const exitCode = await new Promise((resolve, reject) => {
    spawned.on('error', reject);
    spawned.on('close', resolve);
  });

  if (exitCode !== 0) {
    const error = new Error(stderr.trim() || stdout.trim() || `Command failed with exit code ${exitCode}`);
    error.exitCode = exitCode;
    error.stdout = stdout;
    error.stderr = stderr;
    throw error;
  }

  return stdout.trim();
}
