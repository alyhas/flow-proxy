# External Client Integration Guide

This document is for external integrators who need to call the public Grok proxy over the Cloudflare Tunnel hostname.

## Overview

Base URL:

```text
https://api.ycjgt.com
```

This API is asynchronous. Generation requests return a job immediately, and the client polls for status until the job finishes.

The public API currently supports:

- text-to-image
- text-to-video
- image-to-image
- image-to-video

## Authentication

All `/v1/*` endpoints require a bearer token.

Header:

```http
Authorization: Bearer YOUR_API_TOKEN
```

Content type depends on the endpoint:

- `application/json` for text-only requests and `image_url` requests
- `multipart/form-data` for direct file uploads

`GET /health` does not require authentication.

## Secrets And Credential Handling

External clients should treat the following values as secrets:

- `YOUR_API_TOKEN`
- any signed `image_url` values you send, such as signed R2 URLs

External clients do **not** need any of these internal credentials:

- Grok login credentials
- saved Grok browser profiles
- Cloudflare Tunnel credentials
- Cloudflare account credentials

### What secret do you receive from us

You only need one API secret from us for normal server-to-server usage:

- a bearer token used in the `Authorization` header

Example:

```http
Authorization: Bearer YOUR_API_TOKEN
```

### How to store it

Recommended:

- store the token in a backend environment variable or secret manager
- use it only from your server or trusted backend worker
- rotate it if you suspect exposure

Avoid:

- embedding the token in public browser JavaScript
- hard-coding it in mobile apps without a backend
- checking it into git
- sharing it in screenshots, logs, or client-side error messages

### Signed image URLs

If you use `image_url` with a signed R2 URL or any other signed URL:

- treat the URL itself as a secret while it is valid
- prefer short-lived signed URLs
- do not log the full URL in public logs
- do not expose it to untrusted clients unless that is intentional

### Postman and local testing

If you test in Postman, keep the bearer token in an environment variable such as:

- `api_token`

Then send:

```text
Authorization: Bearer {{api_token}}
```

### Summary

For external integration, the main secret is the API bearer token. The client does not need any Grok or Cloudflare credentials from our side.

## Request Flow

All generation endpoints follow the same pattern:

1. Submit a job with `POST`.
2. Receive `202 Accepted` with a job id and `poll_url`.
3. Poll `GET /v1/jobs/:jobId` until `status` becomes `succeeded` or `failed`.
4. Read the generated file URLs from `output`.
5. Download the result from the returned proxy-hosted file URL.

Recommended polling interval:

- every `3` to `5` seconds

Do not poll aggressively on sub-second intervals.

## Health Check

### `GET /health`

Use this to verify the public tunnel and local proxy are reachable.

Example:

```bash
curl https://api.ycjgt.com/health
```

Example response:

```json
{
  "status": "ok",
  "activeRuns": 0,
  "maxActiveRunsGlobal": 1
}
```

## Shared Job Model

All generation endpoints return a shared async job envelope.

Example create response:

```json
{
  "id": "api_1775001600_ab12cd34",
  "object": "generation_job",
  "mode": "text-to-video",
  "created": 1775001600,
  "status": "queued",
  "stage": "preparing",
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
  "poll_url": "/v1/jobs/api_1775001600_ab12cd34"
}
```

### Status values

- `queued`
- `running`
- `succeeded`
- `failed`

### Stage values

- `preparing`
- `uploading`
- `submitting`
- `generating`
- `downloading`

### Notes

- `progress.percent` is usually `null` unless a trustworthy percentage is available.
- Treat `status` and `stage` as the primary progress signals.
- `output` is empty until the job succeeds.
- `error` is `null` until the job fails.

## Endpoints

### 1. Text to Image

### `POST /v1/images/generations`

Content type:

```text
application/json
```

Request body:

```json
{
  "model": "grok-imagine-image",
  "input": {
    "prompt": "luxury perfume bottle on marble, soft editorial lighting",
    "ratio": "1:1"
  }
}
```

Rules:

- `model` must be `grok-imagine-image`
- `input.prompt` is required
- `input.ratio` is optional

Example:

```bash
curl -X POST https://api.ycjgt.com/v1/images/generations \
  -H "Authorization: Bearer YOUR_API_TOKEN" \
  -H "Content-Type: application/json" \
  -d "{\"model\":\"grok-imagine-image\",\"input\":{\"prompt\":\"luxury perfume bottle on marble, soft editorial lighting\",\"ratio\":\"1:1\"}}"
```

### 2. Text to Video

### `POST /v1/videos/generations`

Content type:

```text
application/json
```

Request body:

```json
{
  "model": "grok-imagine-video",
  "input": {
    "prompt": "camera slowly pushes in through a neon alley at night",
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
- `input.duration` is optional, default is `"10"`
- allowed `duration` values: `"6"`, `"10"`
- `input.quality` is optional, default is `"720p"`
- allowed `quality` values: `"480p"`, `"720p"`

Example:

```bash
curl -X POST https://api.ycjgt.com/v1/videos/generations \
  -H "Authorization: Bearer YOUR_API_TOKEN" \
  -H "Content-Type: application/json" \
  -d "{\"model\":\"grok-imagine-video\",\"input\":{\"prompt\":\"camera slowly pushes in through a neon alley at night\",\"ratio\":\"9:16\",\"duration\":\"6\",\"quality\":\"480p\"}}"
```

### 3. Image to Image

### `POST /v1/images/edits`

This endpoint supports two input modes:

- `image_url`
- direct file upload

#### Option A: JSON with `image_url`

Content type:

```text
application/json
```

Request body:

```json
{
  "model": "grok-imagine-image",
  "input": {
    "prompt": "turn this into a soft watercolor fashion editorial",
    "image_url": "https://example.com/source.jpg",
    "ratio": "1:1"
  }
}
```

Rules:

- `model` must be `grok-imagine-image`
- `input.prompt` is required
- `input.image_url` is required unless using multipart upload
- `input.image_url` must use `http` or `https`
- `input.ratio` is optional

Example:

```bash
curl -X POST https://api.ycjgt.com/v1/images/edits \
  -H "Authorization: Bearer YOUR_API_TOKEN" \
  -H "Content-Type: application/json" \
  -d "{\"model\":\"grok-imagine-image\",\"input\":{\"prompt\":\"turn this into a soft watercolor fashion editorial\",\"image_url\":\"https://example.com/source.jpg\",\"ratio\":\"1:1\"}}"
```

#### Option B: Multipart file upload

Content type:

```text
multipart/form-data
```

Fields:

- `model`
- `prompt`
- optional `ratio`
- file field `image`

Supported upload file types:

- `image/jpeg`
- `image/png`
- `image/webp`

Example:

```bash
curl -X POST https://api.ycjgt.com/v1/images/edits \
  -H "Authorization: Bearer YOUR_API_TOKEN" \
  -F "model=grok-imagine-image" \
  -F "prompt=turn this into a soft watercolor fashion editorial" \
  -F "ratio=1:1" \
  -F "image=@C:/path/to/source.jpg"
```

### 4. Image to Video

### `POST /v1/videos/from-image`

This endpoint also supports:

- `image_url`
- direct file upload

#### Option A: JSON with `image_url`

```json
{
  "model": "grok-imagine-video",
  "input": {
    "prompt": "a gentle breeze moves the fabric and hair",
    "image_url": "https://example.com/source.jpg",
    "ratio": "9:16",
    "duration": "6",
    "quality": "480p"
  }
}
```

Rules:

- `model` must be `grok-imagine-video`
- `input.prompt` is required
- `input.image_url` is required unless using multipart upload
- `input.image_url` must use `http` or `https`
- `input.ratio` is optional
- `input.duration` is optional, default is `"10"`
- `input.quality` is optional, default is `"720p"`

Example:

```bash
curl -X POST https://api.ycjgt.com/v1/videos/from-image \
  -H "Authorization: Bearer YOUR_API_TOKEN" \
  -H "Content-Type: application/json" \
  -d "{\"model\":\"grok-imagine-video\",\"input\":{\"prompt\":\"a gentle breeze moves the fabric and hair\",\"image_url\":\"https://example.com/source.jpg\",\"ratio\":\"9:16\",\"duration\":\"6\",\"quality\":\"480p\"}}"
```

#### Option B: Multipart file upload

Fields:

- `model`
- `prompt`
- optional `ratio`
- optional `duration`
- optional `quality`
- file field `image`

Example:

```bash
curl -X POST https://api.ycjgt.com/v1/videos/from-image \
  -H "Authorization: Bearer YOUR_API_TOKEN" \
  -F "model=grok-imagine-video" \
  -F "prompt=a gentle breeze moves the fabric and hair" \
  -F "ratio=9:16" \
  -F "duration=6" \
  -F "quality=480p" \
  -F "image=@C:/path/to/source.jpg"
```

## Polling

### `GET /v1/jobs/:jobId`

Use this endpoint until the job reaches a terminal state.

Example:

```bash
curl -X GET https://api.ycjgt.com/v1/jobs/api_1775001600_ab12cd34 \
  -H "Authorization: Bearer YOUR_API_TOKEN"
```

Example running response:

```json
{
  "id": "api_1775001600_ab12cd34",
  "object": "generation_job",
  "mode": "image-to-video",
  "created": 1775001600,
  "status": "running",
  "stage": "generating",
  "model": "grok-imagine-video",
  "input": {
    "prompt": "a gentle breeze moves the fabric and hair",
    "image_url": "https://example.com/source.jpg",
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
  "poll_url": "/v1/jobs/api_1775001600_ab12cd34"
}
```

Example success response:

```json
{
  "id": "api_1775001600_ab12cd34",
  "object": "generation_job",
  "mode": "image-to-video",
  "created": 1775001600,
  "status": "succeeded",
  "stage": null,
  "model": "grok-imagine-video",
  "input": {
    "prompt": "a gentle breeze moves the fabric and hair",
    "image_url": "https://example.com/source.jpg",
    "ratio": "9:16",
    "duration": "6",
    "quality": "480p"
  },
  "progress": {
    "completed": 1,
    "failed": 0,
    "remaining": 0,
    "percent": 100
  },
  "output": [
    {
      "name": "260401-042501_204230f9_6s.mp4",
      "url": "/v1/jobs/api_1775001600_ab12cd34/files/260401-042501_204230f9_6s.mp4"
    }
  ],
  "error": null,
  "poll_url": "/v1/jobs/api_1775001600_ab12cd34"
}
```

Example failed response:

```json
{
  "id": "api_1775001600_ab12cd34",
  "object": "generation_job",
  "mode": "text-to-video",
  "created": 1775001600,
  "status": "failed",
  "stage": null,
  "model": "grok-imagine-video",
  "input": {
    "prompt": "camera slowly pushes in through a neon alley at night",
    "ratio": "9:16",
    "duration": "6",
    "quality": "480p"
  },
  "progress": {
    "completed": 0,
    "failed": 1,
    "remaining": 0,
    "percent": null
  },
  "output": [],
  "error": {
    "code": "job_failed",
    "message": "Generation timed out"
  },
  "poll_url": "/v1/jobs/api_1775001600_ab12cd34"
}
```

## Files And Logs

### `GET /v1/jobs/:jobId/files`

Returns the available generated files for the job.

Example:

```bash
curl -X GET https://api.ycjgt.com/v1/jobs/api_1775001600_ab12cd34/files \
  -H "Authorization: Bearer YOUR_API_TOKEN"
```

### `GET /v1/jobs/:jobId/files/:name`

Downloads the generated file.

Example:

```bash
curl -L https://api.ycjgt.com/v1/jobs/api_1775001600_ab12cd34/files/260401-042501_204230f9_6s.mp4 \
  -H "Authorization: Bearer YOUR_API_TOKEN" \
  -o output.mp4
```

### `GET /v1/jobs/:jobId/log`

Returns the plain-text job log for debugging.

Example:

```bash
curl -X GET https://api.ycjgt.com/v1/jobs/api_1775001600_ab12cd34/log \
  -H "Authorization: Bearer YOUR_API_TOKEN"
```

## Error Handling

Common error cases:

- `401` or `403`
  invalid or missing bearer token
- `400`
  invalid payload, unsupported model, missing prompt, invalid upload type, invalid URL, unsupported duration, or unsupported quality
- `404`
  invalid job id or file name
- `500`
  local runtime or generation failure

Typical error body:

```json
{
  "error": "input.prompt is required"
}
```

For failed jobs, the structured failure details are returned on the polling response in `error`.

## Operational Notes

- This API is powered by a local machine behind Cloudflare Tunnel.
- Generated files are served by the proxy itself, not by Cloudflare storage.
- Generated outputs are retained for `24` hours by default.
- Uploaded or fetched source images are deleted automatically after the job finishes.
- Recommended client pattern is server-to-server integration, not exposing the bearer token in a public browser app.
- The service runs one local browser automation workflow per job, so long-running media requests are normal.
- If you need retries, only retry after reading the job status or an explicit HTTP failure.

## Postman Setup

Create a Postman environment with:

- `base_url = https://api.ycjgt.com`
- `api_token = YOUR_API_TOKEN`

Use this auth header in requests:

```text
Authorization: Bearer {{api_token}}
```

Example Postman URL:

```text
{{base_url}}/v1/videos/generations
```

## Recommended Client Behavior

- Validate payloads before submission.
- Poll no faster than every `3` to `5` seconds.
- Treat the file URL as short-lived, not permanent storage.
- Download and persist results on your side if you need long-term access.
- Surface both `status` and `stage` in your client UI.
- Log the returned `job id` in your system for support and debugging.
