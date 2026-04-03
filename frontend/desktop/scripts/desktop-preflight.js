import { prepareLiveDesktopSession } from '../live-runtime.js';

try {
  const session = await prepareLiveDesktopSession();
  console.log(JSON.stringify({
    ok: session.report.ok,
    launchOptions: session.launchOptions,
    report: session.report,
  }, null, 2));
} catch (error) {
  console.error(error.message || error);
  if (error?.report) {
    console.error(JSON.stringify(error.report, null, 2));
  }
  process.exit(1);
}
