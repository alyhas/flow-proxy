import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { appendRecentEvent, attachProcessLogger, sanitizeSpawnEnv } from './runtime-utils.js';

async function defaultHealthCheck({ host, port }) {
  try {
    const response = await fetch(`http://${host}:${port}/health`);
    if (!response.ok) {
      return null;
    }

    return response.json();
  } catch {
    return null;
  }
}

export function createProxyService({
  projectRoot,
  settingsStore,
  spawnProcess = spawn,
  checkHealth = defaultHealthCheck,
  fetchImpl = fetch,
  maxEvents = 80,
} = {}) {
  if (!projectRoot) {
    throw new Error('projectRoot is required');
  }

  if (!settingsStore) {
    throw new Error('settingsStore is required');
  }

  let child = null;
  let startedAt = null;
  let lastExitCode = null;
  let lastResetAt = null;
  let lastResetReason = null;
  const events = [];

  function attachChild(nextChild) {
    attachProcessLogger(nextChild.stdout, 'stdout', events, maxEvents);
    attachProcessLogger(nextChild.stderr, 'stderr', events, maxEvents);
    nextChild.on('error', (error) => {
      appendRecentEvent(events, { source: 'error', message: error.message }, maxEvents);
    });
    nextChild.on('close', (code) => {
      lastExitCode = code;
      child = null;
    });
  }

  async function getRuntimeStatus() {
    const settings = await settingsStore.get();
    const runtimeMode = settings.proxy.headless ? 'headless' : 'headed';
    const warmSessionsEnabled = Boolean(settings.proxy.warmSessionsEnabled);
    const health = await checkHealth({
      host: settings.proxy.host,
      port: settings.proxy.port,
    });
    let runtimePayload = null;

    if (child && settings.proxy.apiToken) {
      try {
        const response = await fetchImpl(`http://${settings.proxy.host}:${settings.proxy.port}/v1/runtime`, {
          headers: {
            Authorization: `Bearer ${settings.proxy.apiToken}`,
          },
        });
        if (response.ok) {
          runtimePayload = await response.json();
        }
      } catch {
        runtimePayload = null;
      }
    }

    return {
      running: Boolean(child),
      pid: child?.pid ?? null,
      startedAt,
      lastExitCode,
      host: settings.proxy.host,
      port: settings.proxy.port,
      url: `http://${settings.proxy.host}:${settings.proxy.port}`,
      activeRuns: health?.activeRuns ?? 0,
      maxActiveRunsGlobal: health?.maxActiveRunsGlobal ?? settings.proxy.maxActiveRunsGlobal,
      runtimeMode,
      headless: settings.proxy.headless,
      warmSessionsEnabled,
      warmSessionIdleTtlMs: settings.proxy.warmSessionIdleTtlMs,
      warmSession: {
        enabled: runtimePayload?.warmSessionsEnabled ?? warmSessionsEnabled,
        active: Boolean(runtimePayload?.sessions?.some((session) => session.inUse)),
        state: !warmSessionsEnabled
          ? 'disabled'
          : (
            runtimePayload?.sessions?.some((session) => session.inUse)
              ? 'busy'
              : (runtimePayload?.sessions?.length ? 'ready' : (child ? 'ready' : 'idle'))
          ),
        defaultAccountAlias: runtimePayload?.defaultAccountAlias || settings.proxy.defaultAccountAlias || '',
        lastResetAt,
        lastResetReason,
        sessions: runtimePayload?.sessions || [],
      },
      health,
      events: events.slice(),
    };
  }

  return {
    async start() {
      if (child) {
        return getRuntimeStatus();
      }

      const env = await settingsStore.buildProxyEnv();
      child = spawnProcess(process.execPath, ['src/api/server.js'], {
        cwd: projectRoot,
        env: sanitizeSpawnEnv({
          ...process.env,
          ...env,
        }),
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
      startedAt = new Date().toISOString();
      lastExitCode = null;
      attachChild(child);

      return getRuntimeStatus();
    },

    async stop() {
      if (!child) {
        return getRuntimeStatus();
      }

      const currentChild = child;
      const closePromise = once(currentChild, 'close').catch(() => {});
      currentChild.kill('SIGTERM');
      await closePromise;

      return getRuntimeStatus();
    },

    async resetWarmSession(reason = 'manual reset') {
      lastResetAt = new Date().toISOString();
      lastResetReason = String(reason || 'manual reset');

      const settings = await settingsStore.get();
      const resetUrl = `http://${settings.proxy.host}:${settings.proxy.port}/v1/runtime/warm-sessions/reset`;
      let resetSucceeded = false;

      if (child && settings.proxy.apiToken) {
        try {
          const response = await fetchImpl(resetUrl, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${settings.proxy.apiToken}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              accountAlias: settings.proxy.defaultAccountAlias || null,
            }),
          });
          resetSucceeded = response.ok;
        } catch {
          resetSucceeded = false;
        }
      }

      if (!resetSucceeded) {
        const wasRunning = Boolean(child);
        if (wasRunning) {
          await this.stop();
        }

        await this.start();
      }

      appendRecentEvent(events, {
        source: 'runtime',
        message: `Warm session reset (${lastResetReason})${resetSucceeded ? '' : ' via proxy recycle'}`,
      }, maxEvents);

      return getRuntimeStatus();
    },

    async status() {
      return getRuntimeStatus();
    },
  };
}

export default createProxyService;
