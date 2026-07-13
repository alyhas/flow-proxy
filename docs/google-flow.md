# Google Flow Simple Video Automation

This repo includes a headed Google Flow automation path for a single image-to-video run. It uses Flow's plain generation bar, not the Agent panel.

## What It Does

`flow run` opens a persistent Chrome profile, waits for Google Flow to be ready, creates a new project, disables `Agent` when it is pressed, switches the simple settings to video, keeps `Ingredients`, selects `9:16`, selects `1x`, selects the requested model and duration, uploads an image through the bottom composer `+` asset picker, attaches it with `Add to Prompt`, submits the prompt, waits for a video element, and writes evidence.

Evidence is written to:

```bash
output/google-flow/flow_<timestamp>-<suffix>/
```

Each run stores screenshots, DOM summaries, and `result.json` with the project URL, source image name, selected settings, and detected video sources. The prompt text is not printed to the terminal; `result.json` stores only its character count.

## First-Time Login

Use a dedicated Flow profile so the browser can stay headed and logged in across runs:

```bash
npm run flow:auth
```

Log in to Google Flow in the opened browser, then close that browser window. The profile is stored under `profiles/google-flow-default-chrome` by default.

## Run From Downloads

By default, the command uses the newest top-level `.jpg`, `.jpeg`, `.png`, or `.webp` in your Windows Downloads folder:

```bash
npm run flow:run -- --keep-open-ms 15000
```

The default simple generation settings are:

- source mode: `Ingredients`
- ratio: `9:16`
- count: `1x`
- model: `Veo 3.1 - Fast`
- duration: `8s`

To pin an exact image:

```bash
npm run flow:run -- --image "C:\Users\r\Downloads\product.png" --keep-open-ms 15000
```

To keep the headed browser open after generation until you press `Ctrl+C`:

```bash
npm run flow:run -- --keep-open
```

## Useful Options

```bash
node src/cli.js flow run ^
  --image "C:\Users\r\Downloads\product.png" ^
  --prompt "cinematic vertical product video, gentle camera push in, natural motion" ^
  --ratio "9:16" ^
  --count "1x" ^
  --model "Veo 3.1 - Fast" ^
  --duration "8s" ^
  --keep-open-ms 15000
```

The automation intentionally does not change Flow's Agent settings panel. It only toggles the `Agent` button off in the simple prompt bar for the current project before running the plain video flow.

Google's [Flow model support guide](https://support.google.com/flow/answer/16352836?hl=en) lists model and duration support by feature. The proxy exposes all configured model and duration choices, but Flow can still reject combinations that are unavailable for the current account, feature, or credit state.

## External Consumer Portal

The local consumer portal proves the Flow proxy can be called from an API-style client that is separate from the browser automation. Start the headed Flow desktop app/proxy first, then start the portal:

For the consumer-side API contract, including request schemas, multipart uploads, polling, job statuses, and error handling, see [google-flow-api-reference.md](google-flow-api-reference.md).

The Flow proxy default local origin is `http://127.0.0.1:8797`. Keep the desktop app, local proxy, portal, and Cloudflare Tunnel origin on that port unless a one-off debugging task explicitly requires otherwise.

Google Flow jobs wait up to `GOOGLE_FLOW_VIDEO_GENERATION_TIMEOUT_MS` before the proxy marks provider generation as timed out. The default is 15 minutes.

```powershell
$env:GOOGLE_FLOW_PROXY_TOKEN = 'flow-local-dev'
npm run flow:desktop
npm run flow:portal
```

Open:

```text
http://127.0.0.1:8798
```

The portal accepts:

- a local product photo upload
- a prompt
- a model choice: `veo3.1-lite`, `veo3.1-lite-lower-priority`, `veo3.1-fast`, `veo3.1-quality`, or `omni-flash`
- a duration choice: `4s`, `6s`, `8s`, or `10s`

Both Lite values select `Veo 3.1 - Lite [Lower Priority]`; `veo3.1-lite` is retained as the backward-compatible default Lite alias.

On submit, it saves the upload under `uploads/flow-consumer/`, sends a JSON request to the Flow proxy at `POST /v1/flow/videos/from-image`, and polls `GET /portal/flow/jobs/:jobId` until the proxy reports a terminal job status. The proxy keeps the actual Google Flow browser automation isolated behind `http://127.0.0.1:8797`.

The Flow proxy runs up to 20 generation jobs concurrently. Requests above that limit remain queued and are promoted in FIFO order as slots become available.

Completed jobs write the full lifecycle evidence under `output/google-flow/flow_<timestamp>-<suffix>/`:

- `result.json` with the source image path, Flow project URL, selected model, detected media URLs, and `downloadedVideos`
- `generated-video-1.mp4` for the downloaded generated video
- step screenshots and DOM captures from Flow project creation through video readiness

For a direct API-equivalent request without the browser page:

```powershell
curl.exe -X POST http://127.0.0.1:8798/portal/flow/videos/from-image `
  -F "image=@C:\Users\r\Downloads\product.png" `
  -F "prompt=cinematic vertical product video, gentle camera push in, premium lighting" `
  -F "model=veo3.1-quality" `
  -F "duration=10s"
```
