import { cloneDemoSnapshot } from './demo-data.js';

function getPath(root, path) {
  if (!root || !path) {
    return undefined;
  }

  return path.split('.').reduce((value, key) => (value == null ? undefined : value[key]), root);
}

function normalizeList(value) {
  return Array.isArray(value) ? value : [];
}

function settledValue(result, fallback) {
  return result?.status === 'fulfilled' ? result.value : fallback;
}

export function createDesktopRuntime() {
  const bridge = globalThis.window?.grokDesktop ?? null;
  const demoSnapshot = cloneDemoSnapshot();

  async function invoke(channel, payload) {
    if (!bridge) {
      return null;
    }

    const namespaced = getPath(bridge, channel);
    if (typeof namespaced === 'function') {
      return namespaced(payload);
    }

    for (const fnName of ['invoke', 'send', 'execute']) {
      if (typeof bridge[fnName] === 'function') {
        return bridge[fnName](channel, payload);
      }
    }

    return null;
  }

  async function readSnapshot() {
    if (!bridge) {
      return demoSnapshot;
    }

    const [proxyResult, tunnelResult, accountsResult, jobsResult, settingsResult, bridgeStatusResult] = await Promise.allSettled([
      invoke('proxy.status'),
      invoke('tunnel.status'),
      invoke('accounts.list'),
      invoke('jobs.list'),
      invoke('settings.get'),
      invoke('app.status'),
    ]);

    const proxy = settledValue(proxyResult, demoSnapshot.proxy);
    const tunnel = settledValue(tunnelResult, demoSnapshot.tunnel);
    const accounts = settledValue(accountsResult, []);
    const jobs = settledValue(jobsResult, []);
    const settings = settledValue(settingsResult, demoSnapshot.settings);
    const bridgeStatus = settledValue(bridgeStatusResult, null);

    return {
      connected: true,
      bridgeMode: 'live',
      bridgeLabel: bridgeStatus?.bridgeLabel || 'Connected',
      runtime: bridgeStatus?.runtime || demoSnapshot.runtime,
      proxy: proxy || demoSnapshot.proxy,
      tunnel: tunnel || demoSnapshot.tunnel,
      accounts: normalizeList(accounts),
      jobs: normalizeList(jobs),
      settings: settings || demoSnapshot.settings,
    };
  }

  async function callAction(channel, payload) {
    if (!bridge) {
      return { ok: true, demo: true };
    }

    const result = await invoke(channel, payload);
    return result ?? { ok: true };
  }

  return {
    bridge,
    hasBridge: Boolean(bridge),
    mode: bridge ? 'live' : 'demo',
    readSnapshot,
    refresh: readSnapshot,
    actions: {
      startProxy: () => callAction('proxy.start'),
      stopProxy: () => callAction('proxy.stop'),
      resetWarmSession: (input) => callAction('proxy.resetWarmSession', input),
      startTunnel: () => callAction('tunnel.start'),
      stopTunnel: () => callAction('tunnel.stop'),
      setupTunnel: (input) => callAction('tunnel.setup', input),
      loginTunnel: () => callAction('tunnel.login'),
      addAccount: (input) => callAction('accounts.add', input),
      removeAccount: (input) => callAction('accounts.remove', input),
      openJobLog: (input) => callAction('jobs.openLog', input),
      getJob: (input) => callAction('jobs.get', input),
      openJobOutput: (input) => callAction('jobs.openOutput', input),
      openJobFolder: (input) => callAction('jobs.openFolder', input),
      updateSettings: (input) => callAction('settings.update', input),
      validateSettings: (input) => callAction('settings.validate', input),
    },
  };
}
