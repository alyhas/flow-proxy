# Grok Images Proxy Design

## Goal

Add an OpenAI-compatible async proxy route at `POST /v1/images/generations` that accepts a Grok-oriented request body, resolves server-owned execution inputs, starts a background Grok browser-automation job, and exposes pollable job state at `GET /v1/images/generations/:jobId`.

## Public Request Contract

```json
{
  "model": "grok-imagine-video",
  "input": {
    "prompt": "camera slowly pushes in",
    "ratio": "16:9",
    "duration": "10",
    "quality": "720p"
  }
}
```

Rules:

- `model` must equal `grok-imagine-video`
- `input.prompt` is required
- `input.ratio` is required
- `input.duration` is optional and defaults to `10`
- `input.quality` is optional and defaults to `720p`

Allowed values:

- `duration`: `6`, `10`
- `quality`: `480p`, `720p`

## Core Constraint

This repo does not currently perform true prompt-to-video generation against a direct upstream API. The existing automation requires a saved Grok account profile plus a Grok Imagine permalink that already points at the source image/video page.

Because of that, the proxy will be implemented as a ratio-aware compatibility facade:

- the request body stays simple and OpenAI-style
- the server chooses the Grok account alias
- the server maps `ratio -> permalink`
- the existing Playwright runner performs the actual generation

## Route Design

### Create

- `POST /v1/images/generations`
- auth: same bearer token requirement as existing `/v1/*` routes
- behavior:
  - validate request
  - resolve configured account alias
  - resolve source permalink from ratio map
  - create job record immediately
  - start runner in background
  - return `202 Accepted`

Example response:

```json
{
  "id": "imggen_123",
  "object": "image_generation_job",
  "created": 1775000000,
  "status": "queued",
  "model": "grok-imagine-video",
  "poll_url": "/v1/images/generations/imggen_123"
}
```

### Poll

- `GET /v1/images/generations/:jobId`
- auth: same bearer token requirement
- behavior:
  - load job
  - map stored runner status to API job status
  - expose progress and output URLs

Example response:

```json
{
  "id": "imggen_123",
  "object": "image_generation_job",
  "created": 1775000000,
  "status": "running",
  "model": "grok-imagine-video",
  "input": {
    "prompt": "camera slowly pushes in",
    "ratio": "16:9",
    "duration": "10",
    "quality": "720p"
  },
  "progress": {
    "completed": 0,
    "failed": 0,
    "remaining": 1,
    "percent": 25
  },
  "output": [],
  "error": null
}
```

## Internal Architecture

### Settings

Add images-proxy-specific settings to the existing API settings reader:

- default Grok account alias
- ratio-to-permalink mapping
- optional defaults for duration and quality

These remain server-side only.

### Job Persistence

Reuse the existing API job store with:

- a new `jobType`, such as `image-generation`
- stored normalized input
- existing log and download artifact paths

### Background Execution

The existing `/v1/runs` path is synchronous. The new images route needs a background execution path that:

- creates the persisted job first
- returns immediately
- updates job status as the run advances
- stores success, failure, and rate-limit outcomes

### Worker Behavior

The worker currently knows how to select the maximum visible duration and resolution. It needs to support exact requested values:

- duration: select `6s` or `10s`
- quality: select `480p` or `720p`

The selection should continue to be best-effort only when the requested control is not present in the Grok UI, but the API should validate only supported requested values.

## Status Mapping

- `PENDING` -> `queued`
- `IN_PROGRESS` -> `running`
- `COMPLETED` -> `succeeded`
- `STOPPED_RATE_LIMIT` -> `failed` with `error.code = "rate_limited"`
- `FAILED` -> `failed`

## Testing Strategy

- settings parsing tests for default account and ratio map
- API route tests for auth, validation, immediate create response, and poll mapping
- execution tests for background job updates
- runner/worker option propagation tests for duration and quality

## Non-Goals

- no direct upstream xAI proxy
- no edits or variations endpoints
- no client-specified Grok permalink
- no remote Grok account login flow
