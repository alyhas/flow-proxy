import {
  getElectronBinaryPath,
  prepareLiveDesktopSession,
  runCommand,
} from '../live-runtime.js';

try {
  const session = await prepareLiveDesktopSession();
  await runCommand(getElectronBinaryPath(), ['frontend/desktop/main.js'], {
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
