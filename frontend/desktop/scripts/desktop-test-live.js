import path from 'node:path';
import {
  getPlaywrightCliPath,
  prepareLiveDesktopSession,
  runCommand,
} from '../live-runtime.js';

try {
  const session = await prepareLiveDesktopSession();
  const extraArgs = process.argv.slice(2);

  await runCommand(process.execPath, [
    getPlaywrightCliPath(session.projectRoot),
    'test',
    '-c',
    path.join(session.projectRoot, 'playwright.desktop.config.js'),
    ...extraArgs,
  ], {
    cwd: session.projectRoot,
    env: {
      ...process.env,
      ...session.prepared.env,
    },
  });
} catch (error) {
  console.error(error.message || error);
  if (error?.report) {
    console.error(JSON.stringify(error.report, null, 2));
  }
  process.exit(typeof error.exitCode === 'number' ? error.exitCode : 1);
}
