import { DESKTOP_CHANNELS } from './controller.js';

function lookupHandler(controller, channel) {
  return channel
    .split('.')
    .reduce((current, key) => current?.[key], controller);
}

export function registerDesktopIpc(ipcMain, controller) {
  for (const channel of DESKTOP_CHANNELS) {
    const handler = lookupHandler(controller, channel);
    if (typeof handler !== 'function') {
      throw new Error(`IPC handler is missing for ${channel}`);
    }

    ipcMain.handle(channel, (_, payload) => handler(payload ?? {}));
  }
}

export default registerDesktopIpc;
