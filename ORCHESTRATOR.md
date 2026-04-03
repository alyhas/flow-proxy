# ORCHESTRATOR

This file is the durable, living summary for recovering context after compaction.

## Repo Identity

- Project: `grok-batch-video-generator`
- Worktree: `d:/proxy/candidates/imagine-batch-runner/.worktrees/grok-rest-api`
- Branch: `feature/grok-rest-api`

## What This Repo Does

Automates Grok Imagine generation workflows with Playwright and saved Chrome profiles, then exposes the same workflows through a trusted-client REST API, including an async public multimodal generation API.

## Major Boundaries

### CLI and operator flows

- `src/cli.js`
- `src/core/accounts.js`
- `src/core/auto-runner.js`
- `src/core/cli-run-options.js`

### Browser automation core

- `src/core/run-service.js`
- `src/core/parallel-runner.js`
- `src/core/worker.js`
- `src/core/generator.js`
- `src/core/post-processor.js`
- `src/core/manifest.js`
- `src/utils/lock.js`
- `src/utils/logger.js`

### REST API layer

- `src/api/settings.js`
- `src/api/generations.js`
- `src/api/auth.js`
- `src/api/admission.js`
- `src/api/job-store.js`
- `src/api/source-files.js`
- `src/api/output-janitor.js`
- `src/api/http.js`
- `src/api/server.js`

### Public multimodal runtime

- `src/core/generation-executor.js`
- `src/core/generation-session.js`
- `src/core/generation-controllers.js`

## Important Runtime Contracts

- Accounts are local browser-profile assets and are set up through the CLI, not the API
- Shared run orchestration goes through `src/core/run-service.js`
- API job metadata persists under `api-data/jobs/<jobId>.json`
- API routes under `/v1/*` require bearer auth
- Public multimodal routes are:
  - `POST /v1/images/generations`
  - `POST /v1/videos/generations`
  - `POST /v1/images/edits`
  - `POST /v1/videos/from-image`
- Shared polling route is `GET /v1/jobs/:jobId`
- Public multimodal jobs use `GROK_BATCH_API_DEFAULT_ACCOUNT`
- Public image inputs may come from `image_url` or direct multipart upload
- Generated outputs are proxy-hosted only and retained for 24 hours by default
- Only one active run per account alias is allowed at a time
- Global active runs are capped by API settings
- Job log/file access must stay scoped to the job-owned paths

## Conventions

- Node ESM only
- No heavy framework
- Test with Node's built-in runner
- Prefer dependency injection in tests
- Keep selectors centralized in `src/config.js`
- `npm test` is smoke only
- `npm run test:api` is the real regression suite

## Fragile Areas

- Grok UI selectors and timing in `src/core/generator.js` and `src/core/generation-session.js`
- Manifest locking and concurrency behavior
- Server path parsing, auth enforcement, and artifact path safety
- Any code that infers file locations from runner metadata

## Orchestrator Rules

- Use subagents for implementation tasks
- Give each subagent:
  - a concrete goal
  - owned files
  - forbidden files
  - conventions to follow
  - verification steps
- If tasks are independent, use multiple subagents
- Review subagent output against the actual repo before accepting it
- Update `Memory/memory.md` and this file as the repo evolves

## Source Of Truth

Detailed evolving state lives in `Memory/memory.md`.
