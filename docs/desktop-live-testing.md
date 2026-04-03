# Desktop Live Testing

This repo supports two live-only desktop automation paths for the Electron operator console:

- `npm run desktop:start:live`
  Starts the real Electron app in live automation mode with reproducible config overrides.
- `npm run desktop:test:live`
  Runs the Playwright Electron suite against the real app and real local runtime.

These flows are manual-only. They are designed for the Windows operator machine and should not be wired into unattended CI.

## Live Launch Contract

The live scripts prepare explicit override files under `api-data/desktop-automation/` and launch Electron with:

- `GROK_DESKTOP_AUTOMATION=live`
- `GROK_DESKTOP_CONFIG_PATH=<repo>/api-data/desktop-automation/console-config.live.json`
- `GROK_DESKTOP_SECRETS_PATH=<repo>/api-data/desktop-automation/console-secrets.live.json`

The app uses those files instead of the default `api-data/desktop/` config while the live automation session is running.

## Preflight

Run this first:

```bash
npm run desktop:preflight
```

Preflight checks:

- Electron dependency is installed
- Playwright dependency is installed
- `cloudflared` exists at the configured path
- live config and secrets override files resolve
- at least one saved Grok account exists
- a default account is configured
- a tunnel name or tunnel id is available
- the proxy is not already running outside the live session
- the Cloudflare tunnel is not already running outside the live session

If preflight says the proxy or tunnel is already running externally, stop those existing processes first. The live Electron suite needs to own start/stop lifecycle itself.

## Start The Live App

```bash
npm run desktop:start:live
```

This launches the real Electron console with:

- fixed live automation window sizing
- live bridge metadata exposed to the renderer
- the same real controller stack used by the desktop app

Use this when you want to inspect or drive the desktop UI manually without running the full Playwright suite.

## Run The Live Electron Suite

```bash
npm run desktop:test:live
```

The live suite covers:

- app launch in live bridge mode
- all six nav views
- refresh behavior
- proxy start then stop
- tunnel start then stop
- jobs view and detail panel
- accounts list rendering
- settings rendering from the live store

Current scope intentionally excludes:

- Grok auth window automation
- Cloudflare tunnel setup automation

## Enable Codex Interactive Electron Control

To let future Codex sessions remote-drive the Electron app directly through Playwright, enable `js_repl` in your local Codex config:

File:

- `C:\Users\r\.codex\config.toml`

Add this under `[features]`:

```toml
js_repl = true
```

Then restart Codex and begin a fresh session. The tool list is loaded at session start, so the current session will not gain `js_repl` retroactively.

## Interactive Playwright Recipe

After `js_repl` is enabled and Codex has been restarted, use the same live launch contract inside the new session and launch Electron from Playwright:

```javascript
var electronLauncher;
var electronApp;
var appWindow;

({ _electron: electronLauncher } = await import("playwright"));

electronApp = await electronLauncher.launch({
  args: ["."],
  cwd: process.cwd(),
});

appWindow = await electronApp.firstWindow();
console.log(await appWindow.title());
```

For this repo, launch from the workspace root after running `npm run desktop:preflight` or `npm run desktop:start:live`.

## Cleanup And Known Risks

- The live suite stops the proxy and tunnel after the start/stop checks, so restart them manually if you want the public endpoint running afterward.
- Output from the live automation scripts is tied to the real machine state. If Grok auth expires or the Cloudflare files drift, preflight or the UI lifecycle actions will fail.
- The live override files are reproducible copies, not mock data. They still point at your real local account profiles, Cloudflare config, and runtime paths.
