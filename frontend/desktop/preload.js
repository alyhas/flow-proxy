import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { contextBridge, ipcRenderer } = require('electron');

function invoke(channel, payload) {
  return ipcRenderer.invoke(channel, payload);
}

const api = {
  app: {
    status: () => invoke('app.status'),
  },
  dashboard: {
    get: () => invoke('dashboard.get'),
  },
  accounts: {
    list: () => invoke('accounts.list'),
    add: (input) => invoke('accounts.add', typeof input === 'string' ? { alias: input } : input),
    remove: (input, options) => invoke('accounts.remove', typeof input === 'string' ? { alias: input, options } : input),
  },
  proxy: {
    status: () => invoke('proxy.status'),
    start: () => invoke('proxy.start'),
    stop: () => invoke('proxy.stop'),
    resetWarmSession: (payload) => invoke('proxy.resetWarmSession', payload),
  },
  tunnel: {
    status: () => invoke('tunnel.status'),
    login: () => invoke('tunnel.login'),
    setup: (payload) => invoke('tunnel.setup', payload),
    start: () => invoke('tunnel.start'),
    stop: () => invoke('tunnel.stop'),
  },
  settings: {
    get: () => invoke('settings.get'),
    update: (payload) => invoke('settings.update', payload),
    validate: (payload) => invoke('settings.validate', payload),
  },
  jobs: {
    list: (payload) => invoke('jobs.list', payload),
    get: (input) => invoke('jobs.get', typeof input === 'string' ? { jobId: input } : input),
    openLog: (input) => invoke('jobs.openLog', typeof input === 'string' ? { jobId: input } : input),
    openOutput: (input, fileName) => invoke('jobs.openOutput', typeof input === 'string' ? { jobId: input, fileName } : input),
    openFolder: (input) => invoke('jobs.openFolder', typeof input === 'string' ? { jobId: input } : input),
  },
};

contextBridge.exposeInMainWorld('grokDesktop', api);
