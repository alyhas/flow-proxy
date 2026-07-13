# Grok Batch Video Generator

Local batch image-to-video generator for Grok Imagine.

AI generation is inherently random, so to get the best results, you often need to run jobs in batches. This tool automates that process using browser automation (Playwright).

Demo: https://youtu.be/FT3I99cdwpE
![20260125grokimaginebatchrunnerdemo-ezgif com-optimize](https://github.com/user-attachments/assets/60bbf135-59da-4c1d-811e-fcf95ea1ac26)


## Features

- **Parallel generation**: Up to 100 simultaneous workers
- **Persistent sessions**: Set up accounts once, reuse without re-login
- **Rate-limit aware**: Automatic detection and graceful stopping
- **Auto-download**: Optionally download and upscale videos
- **Config files**: Save settings in JSON for easy reuse

## Installation

```bash
npm install
npx playwright install chromium
```

## Quick Start

### 1. Add an Account

```bash
npm start accounts add my-account
```

A browser opens. Log in to Grok, then close it.

### 2. Run a Batch

```bash
npm start run start \
  --account my-account \
  --permalink "https://grok.com/imagine/post/YOUR_POST_ID" \
  --prompt "camera pans slowly over the landscape" \
  --count 20 \
  --parallel 10
```

Or use a config file:

```bash
node src/cli.js run start --config batch-config.json
```

### 3. View Results

Videos appear in Grok UI at your permalink. Downloads go to `./downloads/<job-name>/` if enabled.

## Documentation

For detailed guides:

- **[Quick Start Guide](docs/quickstart.md)** — Installation and first run
- **[Architecture](docs/architecture.md)** — Technical deep-dive for contributors
- **[Usage Examples](docs/examples.md)** — Config files, parallel execution, auto-run

See [docs/rest-api.md](docs/rest-api.md) for trusted-client API setup and request examples.
See [docs/google-flow-api-reference.md](docs/google-flow-api-reference.md) for the Google Flow API contract, request examples, polling, job status, and error handling.

The Google Flow proxy's default local origin is `http://127.0.0.1:8797`.
Use that default for the desktop app, local proxy, and Cloudflare Tunnel origin; do not move it to another port unless there is a specific one-off debugging reason.
It runs up to 20 Flow generation jobs concurrently and queues additional requests.

```powershell
npm run flow:proxy:tunnel -- --token <FLOW_API_TOKEN>
```

## Google Flow Simple Video Automation

The CLI can also run a headed, non-agent Google Flow image-to-video smoke run:

```bash
npm run flow:auth
npm run flow:run -- --keep-open-ms 15000
```

It creates a Flow project, disables `Agent`, keeps `Ingredients`, selects the requested ratio, count, model, and duration, uploads the newest supported image from your Downloads folder through the bottom composer picker, and writes evidence under `output/google-flow/`.

To prove the proxy contract from outside the runner, start the Flow desktop/proxy and the local consumer portal:

```powershell
$env:GOOGLE_FLOW_PROXY_TOKEN = 'flow-local-dev'
npm run flow:desktop
npm run flow:portal
```

Open `http://127.0.0.1:8798`, upload a product photo, enter a prompt, choose a model (`veo3.1-lite`, `veo3.1-lite-lower-priority`, `veo3.1-fast`, `veo3.1-quality`, or `omni-flash`) and duration (`4s`, `6s`, `8s`, or `10s`), and submit. The portal saves the uploaded file locally, calls `POST /v1/flow/videos/from-image` on the standalone Flow proxy, polls the returned job through `GET /portal/flow/jobs/:jobId`, and stores the downloaded generated video as `generated-video-1.mp4` inside the run evidence directory. See [docs/google-flow.md](docs/google-flow.md).
The `veo3.1-lite` API value routes to `Veo 3.1 - Lite [Lower Priority]` by default.

For consumer-side API integration details, including create-job requests, multipart uploads, polling, response schemas, and error handling, see [docs/google-flow-api-reference.md](docs/google-flow-api-reference.md).

## Commands

```bash
# Account management
npm start accounts add <alias>      # Add account
npm start accounts list             # List accounts

# Batch runs
npm start run start --config <file> # Start from config
npm start run start --account <alias> --permalink <url> --prompt "<text>" --count <n>

# Auto-run (scheduled)
npm start autorun start --interval 3h --config-dir ./autorun-configs
```

## Configuration

See `batch-config.example.json` for config file format.

Edit `src/config.js` for timeouts, rate limits, and browser settings.

## REST API

The project can also run as a trusted-client REST API using the same saved Grok account profiles as the CLI.

Set:

```bash
GROK_BATCH_API_HOST=127.0.0.1
GROK_BATCH_API_PORT=8787
GROK_BATCH_API_TOKENS=replace-me
GROK_BATCH_API_DEFAULT_ACCOUNT=my-account
GROK_BATCH_API_DEFAULT_PARALLEL=2
GROK_BATCH_API_MAX_ACTIVE_RUNS=1
GROK_BATCH_API_OUTPUT_RETENTION_HOURS=24
```

Then start it with:

```bash
npm run api:start
```

Public async generation endpoints:

- `POST /v1/images/generations` for text-to-image
- `POST /v1/videos/generations` for text-to-video
- `POST /v1/images/edits` for image-to-image
- `POST /v1/videos/from-image` for image-to-video
- `GET /v1/jobs/:jobId` for shared polling
- `GET /v1/jobs/:jobId/files/:name` for proxy-hosted outputs

Example text-to-video request:

```json
{
  "model": "grok-imagine-video",
  "input": {
    "prompt": "camera slowly pushes in",
    "ratio": "9:16",
    "duration": "6",
    "quality": "480p"
  }
}
```

Example image-to-image JSON request:

```json
{
  "model": "grok-imagine-image",
  "input": {
    "prompt": "turn this into watercolor",
    "image_url": "https://example.com/source.png",
    "ratio": "1:1"
  }
}
```

Image-input routes also accept `multipart/form-data` with file field `image`.

See [docs/rest-api.md](docs/rest-api.md) for setup steps, route details, and polling examples.

## Electron Operator Console

The repo now includes a Windows-first Electron operator console under `frontend/desktop/` for managing the local Grok runtime.

What it covers:

- Grok account auth from the desktop UI
- proxy start/stop and health
- Cloudflare tunnel login, setup, and lifecycle
- structured settings editing for the local runtime
- jobs, progress, artifacts, and log/file shortcuts

Install Electron with the regular project install, then launch the app with:

```bash
npm install
npm run desktop:start
```

The app reuses the same local profiles, `api-data`, logs, and downloads as the CLI/API runtime. Desktop settings are stored in `api-data/desktop/`.

For a true double-click launcher on Windows, use [Launch-Grok-Console.cmd](Launch-Grok-Console.cmd). It opens the Electron console and auto-starts both the local proxy and the Cloudflare tunnel.

For live-only operator automation and Playwright Electron checks, see [docs/desktop-live-testing.md](docs/desktop-live-testing.md). The live tooling adds:

- `npm run desktop:preflight`
- `npm run desktop:start:live`
- `npm run desktop:test:live`

Those scripts are meant for the real Windows operator machine, not CI, and they intentionally fail if the proxy or tunnel is already running outside the live session.

For a client-facing guide to the public Cloudflare Tunnel API, see [docs/external-client-integration.md](docs/external-client-integration.md).

## Troubleshooting

| Problem | Solution |
|---------|----------|
| `AUTH_REQUIRED` | Re-run `npm start accounts add <alias>` |
| Flow videos timing out | Increase `GOOGLE_FLOW_VIDEO_GENERATION_TIMEOUT_MS` or `FLOW_VIDEO_GENERATION_TIMEOUT` in `src/config.js` |
| Rate limited | Wait ~3 hours, then rerun |

## License

MIT
