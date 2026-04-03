# REST API

This project can run as a trusted-client REST API while continuing to use the same saved Grok browser profiles as the CLI workflow.

It now exposes two API families:

- internal runner endpoints such as `POST /v1/runs`
- public async multimodal generation endpoints for text-to-image, text-to-video, image-to-image, and image-to-video

## Prerequisites

Install dependencies:

```bash
npm install
npx playwright install chromium
```

Add at least one Grok account locally:

```bash
npm start accounts add my-account
```

Account setup remains local. The API never exposes a remote login flow or any public account-selection field.

## Required Environment Variables

Windows `cmd.exe` example:

```bash
set GROK_BATCH_API_HOST=0.0.0.0
set GROK_BATCH_API_PORT=8787
set GROK_BATCH_API_TOKENS=replace-me
set GROK_BATCH_API_DEFAULT_ACCOUNT=my-account
set GROK_BATCH_API_DEFAULT_PARALLEL=2
set GROK_BATCH_API_MAX_ACTIVE_RUNS=1
```

Optional:

```bash
set GROK_BATCH_API_DATA_DIR=api-data
set GROK_BATCH_API_OUTPUT_RETENTION_HOURS=24
set GROK_BATCH_API_JANITOR_SWEEP_MS=300000
```

`GROK_BATCH_API_DEFAULT_ACCOUNT` is required for the public multimodal generation endpoints.

## Start Command

```bash
npm run api:start
```

Available routes:

- `GET /health`
- `GET /v1/accounts`
- `POST /v1/runs`
- `POST /v1/runs/max-extend`
- `POST /v1/images/generations`
- `POST /v1/videos/generations`
- `POST /v1/images/edits`
- `POST /v1/videos/from-image`
- `GET /v1/jobs/:jobId`
- `GET /v1/jobs/:jobId/log`
- `GET /v1/jobs/:jobId/files`
- `GET /v1/jobs/:jobId/files/:name`

All `/v1/*` routes require `Authorization: Bearer <token>`.

## Public Multimodal Endpoints

All public generation endpoints:

- return `202 Accepted` immediately
- create an async job with one shared polling shape at `GET /v1/jobs/:jobId`
- store generated outputs locally and expose proxy-hosted download URLs
- retain outputs for 24 hours by default

Shared job envelope:

```json
{
  "id": "api_123",
  "object": "generation_job",
  "mode": "text-to-video",
  "created": 1775001600,
  "status": "running",
  "stage": "generating",
  "model": "grok-imagine-video",
  "input": {
    "prompt": "slow dolly push through neon alley",
    "ratio": "9:16",
    "duration": "6",
    "quality": "480p"
  },
  "progress": {
    "completed": 0,
    "failed": 0,
    "remaining": 1,
    "percent": null
  },
  "output": [],
  "error": null,
  "poll_url": "/v1/jobs/api_123"
}
```

Status model:

- `queued`
- `running`
- `succeeded`
- `failed`

Stage model:

- `preparing`
- `uploading`
- `submitting`
- `generating`
- `downloading`

### `POST /v1/images/generations`

JSON only.

```json
{
  "model": "grok-imagine-image",
  "input": {
    "prompt": "misty mountain range at sunrise",
    "ratio": "1:1"
  }
}
```

Rules:

- `model` must be `grok-imagine-image`
- `input.prompt` is required
- `input.ratio` is optional

### `POST /v1/videos/generations`

JSON only.

```json
{
  "model": "grok-imagine-video",
  "input": {
    "prompt": "slow dolly push through neon alley",
    "ratio": "9:16",
    "duration": "6",
    "quality": "480p"
  }
}
```

Rules:

- `model` must be `grok-imagine-video`
- `input.prompt` is required
- `input.ratio` is optional
- `input.duration` defaults to `10` and must be `6` or `10`
- `input.quality` defaults to `720p` and must be `480p` or `720p`

### `POST /v1/images/edits`

Either JSON with `input.image_url` or `multipart/form-data` with file field `image`.

JSON example:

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

Multipart fields:

- `model`
- `prompt`
- optional `ratio`
- file field `image`

### `POST /v1/videos/from-image`

Either JSON with `input.image_url` or `multipart/form-data` with file field `image`.

JSON example:

```json
{
  "model": "grok-imagine-video",
  "input": {
    "prompt": "gentle breeze moves the hair",
    "image_url": "https://example.com/source.png",
    "ratio": "9:16",
    "duration": "6",
    "quality": "480p"
  }
}
```

Multipart fields:

- `model`
- `prompt`
- optional `ratio`
- optional `duration`
- optional `quality`
- file field `image`

For both image-input endpoints:

- supported source types are `image/png`, `image/jpeg`, and `image/webp`
- `image_url` must use `http` or `https`
- direct uploads and remote URLs are normalized into temporary local files before browser upload
- temporary source files are deleted on success and on failure

## Sample Calls

```bash
curl http://127.0.0.1:8787/health
```

```bash
curl -X GET http://127.0.0.1:8787/v1/accounts ^
  -H "Authorization: Bearer replace-me"
```

```bash
curl -X POST http://127.0.0.1:8787/v1/videos/generations ^
  -H "Authorization: Bearer replace-me" ^
  -H "Content-Type: application/json" ^
  -d "{\"model\":\"grok-imagine-video\",\"input\":{\"prompt\":\"camera slowly pushes in\",\"ratio\":\"9:16\",\"duration\":\"6\",\"quality\":\"480p\"}}"
```

```bash
curl -X POST http://127.0.0.1:8787/v1/images/edits ^
  -H "Authorization: Bearer replace-me" ^
  -H "Content-Type: application/json" ^
  -d "{\"model\":\"grok-imagine-image\",\"input\":{\"prompt\":\"turn this into watercolor\",\"image_url\":\"https://example.com/source.png\",\"ratio\":\"1:1\"}}"
```

```bash
curl -X GET http://127.0.0.1:8787/v1/jobs/api_example ^
  -H "Authorization: Bearer replace-me"
```

## Operational Notes

- Concurrency is still server-owned through `GROK_BATCH_API_DEFAULT_PARALLEL` and `GROK_BATCH_API_MAX_ACTIVE_RUNS`.
- Only one active run per account alias is allowed at a time.
- The public multimodal API is backed by local browser automation against `https://grok.com/imagine`; it is not a direct upstream xAI proxy.
- The local machine must remain online, authenticated, and able to run Playwright Chrome sessions.
- Proxy-hosted file URLs are public-facing through your own hostname or tunnel, but the files are still stored and served from your local machine.
