export async function runDesktopStartupSequence({
  launchOptions = {},
  proxyService,
  tunnelService,
  reportStartupError = async () => {},
} = {}) {
  const autoStartTargets = Array.isArray(launchOptions.autoStartTargets)
    ? launchOptions.autoStartTargets
    : [];

  if (autoStartTargets.includes('proxy')) {
    try {
      await proxyService?.start?.();
    } catch (error) {
      await reportStartupError({
        service: 'proxy',
        error,
      });
      return;
    }
  }

  if (autoStartTargets.includes('tunnel')) {
    try {
      await tunnelService?.start?.();
    } catch (error) {
      await reportStartupError({
        service: 'tunnel',
        error,
      });
    }
  }
}

export default {
  runDesktopStartupSequence,
};
