import { maskDesktopSettings } from './config-store.js';

export const DESKTOP_CHANNELS = [
  'app.status',
  'dashboard.get',
  'accounts.list',
  'accounts.add',
  'accounts.remove',
  'proxy.status',
  'proxy.start',
  'proxy.stop',
  'proxy.resetWarmSession',
  'tunnel.status',
  'tunnel.login',
  'tunnel.setup',
  'tunnel.start',
  'tunnel.stop',
  'settings.get',
  'settings.update',
  'settings.validate',
  'jobs.list',
  'jobs.get',
  'jobs.openLog',
  'jobs.openOutput',
  'jobs.openFolder',
];

function summarizeJobs(jobs) {
  const activeCount = jobs.filter((job) => job.status === 'queued' || job.status === 'running').length;
  const failedCount = jobs.filter((job) => job.status === 'failed').length;

  return {
    activeCount,
    failedCount,
    recent: jobs.slice(0, 5),
  };
}

export function createDesktopController({
  settingsStore,
  proxyService,
  tunnelService,
  accountsService,
  jobsService,
  launchOptions = {
    automationMode: 'manual',
    isLiveAutomation: false,
  },
} = {}) {
  if (!settingsStore || !proxyService || !tunnelService || !accountsService || !jobsService) {
    throw new Error('All desktop controller dependencies are required');
  }

  return {
    app: {
      async status() {
        const [settings, proxyStatus] = await Promise.all([
          settingsStore.getMasked(),
          proxyService.status(),
        ]);
        const host = settings.proxy.host || proxyStatus.host || '127.0.0.1';
        const port = settings.proxy.port || proxyStatus.port || 8787;

        return {
          bridgeLabel: 'Connected',
          runtime: {
            apiUrl: `http://${host}:${port}`,
            automationMode: launchOptions.automationMode,
            isLiveAutomation: Boolean(launchOptions.isLiveAutomation),
            runtimeMode: proxyStatus.runtimeMode || 'headless',
            warmSessionsEnabled: Boolean(proxyStatus.warmSessionsEnabled),
            warmSession: proxyStatus.warmSession || null,
          },
        };
      },
    },

    dashboard: {
      async get() {
        const [settings, proxy, tunnel, accounts, jobs] = await Promise.all([
          settingsStore.getMasked(),
          proxyService.status(),
          tunnelService.status(),
          accountsService.list(),
          jobsService.list(),
        ]);

        const defaultAccountAlias = settings.proxy.defaultAccountAlias || accounts[0]?.alias || '';
        return {
          proxy,
          tunnel,
          accounts,
          jobs: summarizeJobs(jobs),
          defaultAccount: {
            alias: defaultAccountAlias,
            ready: Boolean(defaultAccountAlias),
          },
          settings,
        };
      },
    },

    accounts: {
      async list() {
        return accountsService.list();
      },
      async add(input = {}) {
        return accountsService.add(input.alias);
      },
      async remove(input = {}) {
        return accountsService.remove(input.alias, input.options);
      },
    },

    proxy: {
      async status() {
        return proxyService.status();
      },
      async start() {
        return proxyService.start();
      },
      async stop() {
        return proxyService.stop();
      },
      async resetWarmSession(input = {}) {
        return proxyService.resetWarmSession(input.reason || 'manual reset');
      },
    },

    tunnel: {
      async status() {
        return tunnelService.status();
      },
      async login() {
        return tunnelService.login();
      },
      async setup(input = {}) {
        return tunnelService.setup(input);
      },
      async start() {
        return tunnelService.start();
      },
      async stop() {
        return tunnelService.stop();
      },
    },

    settings: {
      async get() {
        return settingsStore.getMasked();
      },
      async update(input = {}) {
        await settingsStore.update(input);
        return settingsStore.getMasked();
      },
      async validate(input = {}) {
        return maskDesktopSettings(await settingsStore.validate(input));
      },
    },

    jobs: {
      async list(input = {}) {
        return jobsService.list(input);
      },
      async get(input = {}) {
        return jobsService.get(input.jobId);
      },
      async openLog(input = {}) {
        return jobsService.openLog(input.jobId);
      },
      async openOutput(input = {}) {
        return jobsService.openOutput(input.jobId, input.fileName);
      },
      async openFolder(input = {}) {
        return jobsService.openFolder(input.jobId);
      },
    },
  };
}

export default createDesktopController;
