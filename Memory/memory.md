# Memory

This file is the source of truth for orchestrator state in this worktree.

## Repo

- Name: `grok-batch-video-generator`
- Worktree path: `d:/proxy/candidates/imagine-batch-runner/.worktrees/grok-rest-api`
- Branch: `feature/grok-rest-api`
- Base branch in this worktree: `main`

## Purpose

Node.js + Playwright automation for Grok Imagine generation, with:

- local CLI workflows
- parallel worker execution
- saved browser-profile accounts
- autorun support
- a trusted-client synchronous REST API wrapper
- a public async multimodal REST API for text-to-image, text-to-video, image-to-image, and image-to-video backed by the same browser automation

## Architecture Summary

### Entry points

- `src/cli.js`: CLI entry point for accounts, runs, max-extend, and autorun
- `src/api/server.js`: REST API entry point
- `src/config.js`: shared runtime config and Grok UI selectors

### Core automation modules

- `src/core/accounts.js`: account profile persistence and local login setup
- `src/core/run-service.js`: shared validation and runner bootstrapping for CLI and API
- `src/core/cli-run-options.js`: config/CLI option merge helpers
- `src/core/parallel-runner.js`: multi-worker orchestration, logs, cleanup, manifest coordination
- `src/core/worker.js`: per-worker browser session behavior
- `src/core/generator.js`: Grok UI interaction state machine
- `src/core/manifest.js`: file-locked progress/state persistence
- `src/core/post-processor.js`: download, upscale, delete flows
- `src/core/auto-runner.js`: scheduled batch execution

### API modules

- `src/api/settings.js`: environment-backed API configuration
- `src/api/generations.js`: multimodal request normalization and shared generation-job serialization
- `src/api/auth.js`: bearer token parsing and auth enforcement
- `src/api/admission.js`: global/per-account run gate
- `src/api/job-store.js`: persisted API job records in `api-data/jobs`
- `src/api/source-files.js`: multipart parsing, remote source download, and temp-file cleanup
- `src/api/output-janitor.js`: expired output cleanup for generation jobs
- `src/api/http.js`: JSON/text/file HTTP helpers and route matching
- `src/api/server.js`: synchronous run endpoints plus async multimodal public generation routes

### Public multimodal runtime

- `src/core/generation-executor.js`: async generation job executor, source-file handling, stage updates, and terminal status mapping
- `src/core/generation-session.js`: blank-page Grok Imagine browser session for prompt-first and upload-first flows
- `src/core/generation-controllers.js`: mode-specific controllers for text-to-image, text-to-video, image-to-image, and image-to-video

### Utility modules

- `src/utils/lock.js`: file lock primitive
- `src/utils/logger.js`: log writer used by runner/workers

## Conventions And Patterns

- Node ESM project, no framework
- Built-in Node test runner with `assert/strict`
- Dependency injection preferred for API/server tests
- Grok UI selectors belong in `src/config.js`, not inline
- Favor targeted fixes over broad refactors
- Validate with real commands, not assumptions
- Update docs when behavior changes
- `npm test` is only an import smoke check
- `npm run test:api` is the meaningful behavior suite

## Fragile Areas

- `src/core/generator.js` and Grok UI selectors: highly brittle to upstream UI changes
- `src/core/manifest.js` and `src/utils/lock.js`: correctness-critical for concurrent worker state
- `src/api/server.js` path/auth logic: easy place for security regressions
- API job artifacts depend on runner path conventions from `src/core/parallel-runner.js`
- Browser-profile account setup is local/operator-only and should stay that way unless explicitly redesigned
- Blank-page and upload-first browser automation depends on brittle Grok UI selectors and may drift as Grok changes
- Public multimodal jobs depend on `GROK_BATCH_API_DEFAULT_ACCOUNT`; requests should fail fast if it is not configured

## Decisions

- Orchestrator mode is enabled for this worktree
- Future implementation tasks should be delegated to subagents first
- `Memory/memory.md` is the source of truth for accumulated repo context
- `ORCHESTRATOR.md` should hold the durable living summary for compaction recovery
- Recommended memory layout was chosen:
  - `Memory/memory.md`
  - `Memory/AGENT.md`
  - `ORCHESTRATOR.md`

## Current State

- REST API work exists on this branch
- Public multimodal async API work exists on this branch
- Branch includes commits after `main`
- Latest known recent commits:
  - `423d43c docs: add grok rest api usage guide`
  - `a53a5c1 fix: harden api auth and admission cleanup`
  - `83a64b9 feat: add sync rest api server for grok runs`
  - `55b98a7 feat: add persistent api job store`
  - `084cc70 fix: read api settings from process env by default`

## Workflow Rules

- Do not start by implementing directly when given a task
- Spawn subagents with explicit ownership and constraints
- Review subagent outputs against the real code
- Update this file whenever architecture, decisions, conventions, risks, or codebase state change

## New Runtime Contracts

- Public multimodal routes:
  - `POST /v1/images/generations`
  - `POST /v1/videos/generations`
  - `POST /v1/images/edits`
  - `POST /v1/videos/from-image`
- Shared polling route: `GET /v1/jobs/:jobId`
- All public generation routes require `GROK_BATCH_API_DEFAULT_ACCOUNT`
- Public jobs use shared status values `queued`, `running`, `succeeded`, `failed`
- Public jobs use shared stage values `preparing`, `uploading`, `submitting`, `generating`, `downloading`
- Image-input routes accept either `image_url` or direct multipart upload
- Supported input source types in v1: `image/png`, `image/jpeg`, `image/webp`
- Uploaded or fetched source temp files are deleted after terminal state
- Generated outputs are retained for 24 hours by default and served through `/v1/jobs/:jobId/files/:name`
