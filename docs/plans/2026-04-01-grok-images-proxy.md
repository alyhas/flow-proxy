# Grok Images Proxy Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Add an async OpenAI-compatible `POST /v1/images/generations` facade that maps server-side ratio, duration, and quality settings onto the existing Grok browser automation flow and exposes pollable job status via `GET /v1/images/generations/:jobId`.

**Architecture:** Reuse the existing API auth, job store, and run service. Add images-proxy settings and request validation, start the run asynchronously in the server, and extend runner metadata so workers select exact duration and quality values instead of only maximum values.

**Tech Stack:** Node.js ESM, built-in `http`, Playwright, Node test runner, file-backed job store.

---

### Task 1: Settings And Validation Surface

**Files:**
- Modify: `src/api/settings.js`
- Create: `src/api/images.js`
- Test: `test/api/settings.test.js`
- Test: `test/api/images.test.js`

**Step 1: Write the failing settings tests**

Add tests that expect:

- `GROK_BATCH_API_DEFAULT_ACCOUNT` to be parsed
- `GROK_BATCH_API_RATIO_PERMALINKS` to be parsed from JSON
- invalid ratio-map JSON to throw a useful error

**Step 2: Run tests to verify they fail**

Run: `node --test test/api/settings.test.js`

Expected: failures because the new settings do not exist yet.

**Step 3: Write the failing images-validation tests**

Add tests for a new helper module that expect:

- valid canonical request body to normalize correctly
- missing prompt to throw
- unsupported model to throw
- unsupported ratio to throw
- unsupported duration/quality to throw
- missing duration/quality to default to `10` and `720p`

**Step 4: Run tests to verify they fail**

Run: `node --test test/api/images.test.js`

Expected: failures because the helper module does not exist yet.

**Step 5: Write minimal implementation**

Implement the settings parsing and request-normalization helper with the smallest possible API needed by the tests.

**Step 6: Run targeted tests**

Run: `node --test test/api/settings.test.js test/api/images.test.js`

Expected: pass.

### Task 2: Async Images Routes

**Files:**
- Modify: `src/api/server.js`
- Modify: `src/api/job-store.js`
- Test: `test/api/server.test.js`

**Step 1: Write the failing server tests**

Add tests that expect:

- `POST /v1/images/generations` requires bearer auth
- valid create requests return `202`
- create response contains `id`, `object`, `status`, `model`, and `poll_url`
- `GET /v1/images/generations/:jobId` returns normalized poll shape
- failed/rate-limited stored jobs map to expected API statuses/errors

**Step 2: Run tests to verify they fail**

Run: `node --test test/api/server.test.js`

Expected: failures because the images routes do not exist yet.

**Step 3: Write minimal implementation**

Implement:

- route handlers for create and poll
- response serializers for images jobs
- background execution kickoff without blocking the HTTP response
- new artifact URL field for images polling

**Step 4: Run targeted tests**

Run: `node --test test/api/server.test.js`

Expected: pass.

### Task 3: Duration And Quality Propagation

**Files:**
- Modify: `src/core/run-service.js`
- Modify: `src/core/parallel-runner.js`
- Modify: `src/core/worker.js`
- Test: `test/api/run-service.test.js`

**Step 1: Write the failing propagation tests**

Add tests that expect:

- normalized run metadata carries `selectedDuration` and `selectedQuality`
- images-originated runs can pass exact selection values through the run service

**Step 2: Run tests to verify they fail**

Run: `node --test test/api/run-service.test.js`

Expected: failures because those fields are not yet carried through.

**Step 3: Write minimal implementation**

Implement:

- run-service normalization for exact duration/quality selections
- runner storage/forwarding of those values
- worker selection helpers that choose exact matching duration/resolution pills before generation

**Step 4: Run targeted tests**

Run: `node --test test/api/run-service.test.js`

Expected: pass.

### Task 4: Documentation And Memory Updates

**Files:**
- Modify: `docs/rest-api.md`
- Modify: `README.md`
- Modify: `Memory/memory.md`
- Modify: `ORCHESTRATOR.md`

**Step 1: Update docs**

Document:

- new request body
- required env vars
- ratio-map config
- async create/poll flow

**Step 2: Update memory**

Capture:

- new images proxy routes
- server-side source selection model
- exact duration/quality propagation

**Step 3: Run full regression suite**

Run: `npm run test:api`

Expected: pass.
