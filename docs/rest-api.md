# REST API

This project can also run as a trusted-client REST API while continuing to use the same saved Grok browser profiles as the CLI workflow.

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

Account setup remains local. The API does not expose any remote login flow.

## Required Environment Variables

Windows `cmd.exe` example:

```bash
set GROK_BATCH_API_HOST=0.0.0.0
set GROK_BATCH_API_PORT=8787
set GROK_BATCH_API_TOKENS=replace-me
set GROK_BATCH_API_DEFAULT_PARALLEL=2
set GROK_BATCH_API_MAX_ACTIVE_RUNS=1
```

Optional:

```bash
set GROK_BATCH_API_DATA_DIR=api-data
```

## Start Command

```bash
npm run api:start
```

Available routes:

- `GET /health`
- `GET /v1/accounts`
- `POST /v1/runs`
- `POST /v1/runs/max-extend`
- `GET /v1/jobs/:jobId`
- `GET /v1/jobs/:jobId/log`
- `GET /v1/jobs/:jobId/files`
- `GET /v1/jobs/:jobId/files/:name`

All `/v1/*` routes require `Authorization: Bearer <token>`.

## Sample Calls

```bash
curl http://127.0.0.1:8787/health
```

```bash
curl -X GET http://127.0.0.1:8787/v1/accounts ^
  -H "Authorization: Bearer replace-me"
```

```bash
curl -X POST http://127.0.0.1:8787/v1/runs ^
  -H "Authorization: Bearer replace-me" ^
  -H "Content-Type: application/json" ^
  -d "{\"account\":\"my-account\",\"permalink\":\"https://grok.com/imagine/post/ID\",\"prompt\":\"camera pushes in\",\"count\":2}"
```

```bash
curl -X GET http://127.0.0.1:8787/v1/jobs/api_example ^
  -H "Authorization: Bearer replace-me"
```

## Operational Notes

- Concurrency is server-owned through `GROK_BATCH_API_DEFAULT_PARALLEL` and `GROK_BATCH_API_MAX_ACTIVE_RUNS`.
- Only one active run per account alias is allowed at a time.
- Keep the API behind your own TLS proxy if you expose it beyond your LAN.
- Download and log access stays scoped to the job-owned paths recorded by the server.
