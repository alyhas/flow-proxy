# Google Flow Video API

Use this API to create image-to-video jobs, poll job status, and download generated videos.

For multi-image requests, use the dedicated consumer handoff guide:
[google-flow-multi-image-consumer.md](google-flow-multi-image-consumer.md)

## Base URL

```text
https://api.ycjgt.com
```

All endpoints below are under the `/v1/flow` prefix.

## Authentication

Send the Flow API token on every request:

```http
Authorization: Bearer <FLOW_API_TOKEN>
```

Current consumer bearer token:

```text
flow_live_olZbesL1-2m9VEni-LtOqQswgfnb7sUNeWjP6w3VXtw
```

Requests without a valid token return `401 UNAUTHORIZED`.

Browser clients may use standard CORS preflight requests. `OPTIONS /v1/flow/*` returns `204 No Content`.

## Models

| Value | Model |
| --- | --- |
| `veo3.1-lite` | Veo 3.1 Lite [Lower Priority] (default Lite routing) |
| `veo3.1-lite-lower-priority` | Veo 3.1 Lite [Lower Priority] |
| `veo3.1-fast` | Veo 3.1 Fast |
| `veo3.1-quality` | Veo 3.1 Quality |
| `omni-flash` | Omni Flash |

If omitted, `model` defaults to `veo3.1-fast`.

`veo3.1-lite` and `veo3.1-lite-lower-priority` both select Flow's
`Veo 3.1 - Lite [Lower Priority]` model. This keeps existing Lite clients compatible while routing Lite work through the lower-priority provider tier.

## Durations

Supported values:

```text
4s, 6s, 8s, 10s
```

If omitted, `duration` defaults to `8s`.

## Health

```http
GET /v1/flow/health
Authorization: Bearer <FLOW_API_TOKEN>
```

Example:

```bash
curl "https://api.ycjgt.com/v1/flow/health" \
  -H "Authorization: Bearer <FLOW_API_TOKEN>"
```

Response:

```json
{
  "status": "ok",
  "service": "google-flow-proxy",
  "activeJobs": 0,
  "runningJobs": 0,
  "queuedJobs": 0,
  "maxConcurrentJobs": 20
}
```

The proxy runs at most `20` Flow jobs concurrently. Additional accepted requests return
`status: "queued"` and start automatically in FIFO order when a running job finishes.

## Create Video Job

Creates an asynchronous image-to-video job.

```http
POST /v1/flow/videos/from-image
Authorization: Bearer <FLOW_API_TOKEN>
Content-Type: multipart/form-data
```

Multipart fields:

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `image` | file | yes | Source image file. Repeat this field with `append()` for 2 or 3 reference images. |
| `image_count` | integer | recommended for multi-image jobs | Expected number of uploaded images, from `1` to `3`. Requests fail before job creation if the count does not match received files. |
| `prompt` | string | yes | Video prompt. |
| `model` | string | no | One of the supported model values. |
| `duration` | string | no | One of `4s`, `6s`, `8s`, `10s`. |

Preferred multi-image field name is repeated `image`. The API also accepts common aliases such as `images[]`, `files[]`, and `referenceImages[]`.

JSON requests may also provide up to 3 image references with `input.images`, `imageUrls`, `image_urls`, `referenceImages`, or `sourceImages`. Each reference can be an `http`/`https` image URL or a `data:image/...;base64,...` URL.

For multi-image multipart requests, call `form.append('image', file)` once per image. Do not call `form.set('image', file)` repeatedly, because `set()` replaces the previous file.

`image_count` is strongly recommended. If `image_count` is provided and the API receives fewer or more images, the request fails before generation starts.

Example:

```bash
curl -X POST "https://api.ycjgt.com/v1/flow/videos/from-image" \
  -H "Authorization: Bearer <FLOW_API_TOKEN>" \
  -F "image=@/path/to/product.jpg" \
  -F "image_count=1" \
  -F "prompt=Create a polished vertical product video with a slow camera push-in, glossy studio lighting, and no extra text." \
  -F "model=omni-flash" \
  -F "duration=10s"
```

Three-image example:

```bash
curl -X POST "https://api.ycjgt.com/v1/flow/videos/from-image" \
  -H "Authorization: Bearer <FLOW_API_TOKEN>" \
  -F "image=@/path/to/front.jpg" \
  -F "image=@/path/to/back.jpg" \
  -F "image=@/path/to/detail.jpg" \
  -F "image_count=3" \
  -F "prompt=Create one premium product video using all three references." \
  -F "model=veo3.1-fast" \
  -F "duration=10s"
```

JSON three-image example:

```bash
curl -X POST "https://api.ycjgt.com/v1/flow/videos/from-image" \
  -H "Authorization: Bearer <FLOW_API_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "omni-flash",
    "input": {
      "prompt": "Create a premium product video for the provided references.",
      "duration": "10s",
      "images": [
        "https://example.com/front.jpg",
        "https://example.com/back.jpg",
        "https://example.com/detail.jpg"
      ]
    }
  }'
```

`202 Accepted` response:

```json
{
  "id": "flow_1782530455451_631cdd4c",
  "object": "flow.generation.job",
  "status": "running",
  "createdAt": "2026-06-27T03:20:55.451Z",
  "updatedAt": "2026-06-27T03:20:55.451Z",
  "request": {
    "prompt": "Create a polished vertical product video with a slow camera push-in, glossy studio lighting, and no extra text.",
    "model": "Omni Flash",
    "duration": "10s",
    "imageCount": 1,
    "expectedImageCount": 1
  },
  "result": null,
  "error": null
}
```

Save the returned `id`. Use it to poll the job.

## Get Job Status

```http
GET /v1/flow/jobs/{jobId}
Authorization: Bearer <FLOW_API_TOKEN>
```

Example:

```bash
curl "https://api.ycjgt.com/v1/flow/jobs/flow_1782530455451_631cdd4c" \
  -H "Authorization: Bearer <FLOW_API_TOKEN>"
```

Poll every `3` to `5` seconds until `status` is `completed` or `failed`.

### Running Response

```json
{
  "id": "flow_1782530455451_631cdd4c",
  "object": "flow.generation.job",
  "status": "running",
  "createdAt": "2026-06-27T03:20:55.451Z",
  "updatedAt": "2026-06-27T03:21:10.000Z",
  "request": {
    "prompt": "Create a polished vertical product video with a slow camera push-in.",
    "model": "Omni Flash",
    "duration": "10s",
    "imageCount": 1,
    "expectedImageCount": 1
  },
  "result": null,
  "error": null
}
```

### Completed Response

```json
{
  "id": "flow_1782530455451_631cdd4c",
  "object": "flow.generation.job",
  "status": "completed",
  "createdAt": "2026-06-27T03:20:55.451Z",
  "updatedAt": "2026-06-27T03:22:20.928Z",
  "request": {
    "prompt": "Create a polished vertical product video with a slow camera push-in.",
    "model": "Omni Flash",
    "duration": "10s",
    "imageCount": 1,
    "expectedImageCount": 1
  },
  "result": {
    "status": "completed",
    "createdAt": "2026-06-27T03:22:20.928Z",
    "projectUrl": "https://labs.google/fx/tools/flow/project/72a22b98-6f73-4671-bbe8-9fd0f54aa5ba",
    "videos": [
      {
        "object": "flow.generation.video",
        "sourceIndex": 0,
        "name": "generated-video-1.mp4",
        "contentType": "video/mp4",
        "sizeBytes": 2156621,
        "url": "/v1/flow/jobs/flow_1782530455451_631cdd4c/files/generated-video-1.mp4"
      }
    ],
    "downloadedVideos": [
      {
        "object": "flow.generation.video",
        "sourceIndex": 0,
        "name": "generated-video-1.mp4",
        "contentType": "video/mp4",
        "sizeBytes": 2156621,
        "url": "/v1/flow/jobs/flow_1782530455451_631cdd4c/files/generated-video-1.mp4"
      }
    ],
    "output": [
      {
        "object": "flow.generation.video",
        "sourceIndex": 0,
        "name": "generated-video-1.mp4",
        "contentType": "video/mp4",
        "sizeBytes": 2156621,
        "url": "/v1/flow/jobs/flow_1782530455451_631cdd4c/files/generated-video-1.mp4"
      }
    ]
  },
  "error": null
}
```

`result.downloadedVideos` and `result.output` are compatibility aliases for `result.videos`.

## List Job Files

Returns downloadable videos for a completed job.

```http
GET /v1/flow/jobs/{jobId}/files
Authorization: Bearer <FLOW_API_TOKEN>
```

Example:

```bash
curl "https://api.ycjgt.com/v1/flow/jobs/flow_1782530455451_631cdd4c/files" \
  -H "Authorization: Bearer <FLOW_API_TOKEN>"
```

Response:

```json
{
  "object": "list",
  "data": [
    {
      "object": "flow.generation.video",
      "sourceIndex": 0,
      "name": "generated-video-1.mp4",
      "contentType": "video/mp4",
      "sizeBytes": 2156621,
      "url": "/v1/flow/jobs/flow_1782530455451_631cdd4c/files/generated-video-1.mp4"
    }
  ]
}
```

## Download Video

```http
GET /v1/flow/jobs/{jobId}/files/{fileName}
Authorization: Bearer <FLOW_API_TOKEN>
```

Example:

```bash
curl "https://api.ycjgt.com/v1/flow/jobs/flow_1782530455451_631cdd4c/files/generated-video-1.mp4" \
  -H "Authorization: Bearer <FLOW_API_TOKEN>" \
  --output generated-video-1.mp4
```

Successful responses return the video bytes with `Content-Type: video/mp4`.

## Job Status Values

| Status | Meaning |
| --- | --- |
| `queued` | The job is waiting for one of the 20 concurrent slots. Keep polling. |
| `running` | The job is still in progress. Keep polling. |
| `completed` | The job finished successfully. Download from `result.videos[*].url`. |
| `failed` | The job failed. Read `error.code` and `error.message`. |

Failed jobs are returned by the job status endpoint with `200 OK` and `status: "failed"`:

```json
{
  "id": "flow_1782530455451_631cdd4c",
  "object": "flow.generation.job",
  "status": "failed",
  "createdAt": "2026-06-27T03:20:55.451Z",
  "updatedAt": "2026-06-27T03:22:20.928Z",
  "request": {
    "prompt": "Create a polished vertical product video with a slow camera push-in.",
    "model": "Omni Flash",
    "duration": "10s",
    "imageCount": 1,
    "expectedImageCount": 1
  },
  "result": null,
  "error": {
    "code": "FLOW_POLICY_VIOLATION",
    "message": "Generation failed: This prompt might violate our policies about generating harmful content. Please try a different prompt or send feedback.",
    "retryable": false,
    "provider": "google_flow"
  },
  "failure": {
    "code": "FLOW_POLICY_VIOLATION",
    "message": "Generation failed: This prompt might violate our policies about generating harmful content. Please try a different prompt or send feedback.",
    "retryable": false,
    "provider": "google_flow"
  },
  "failureCode": "FLOW_POLICY_VIOLATION",
  "failureMessage": "Generation failed: This prompt might violate our policies about generating harmful content. Please try a different prompt or send feedback."
}
```

## Error Responses

Validation and authentication errors use non-2xx HTTP status codes.

```json
{
  "error": {
    "code": "INVALID_DURATION",
    "message": "duration must be one of: 4s, 6s, 8s, 10s"
  }
}
```

Common error codes:

| Code | HTTP status | Meaning |
| --- | --- | --- |
| `UNAUTHORIZED` | `401` | Missing or invalid bearer token. |
| `PROMPT_REQUIRED` | `400` | `prompt` is missing or empty. |
| `IMAGE_REQUIRED` | `400` | Multipart request is missing the `image` file. |
| `TOO_MANY_IMAGES` | `400` | More than 3 images were provided. |
| `INVALID_IMAGE_COUNT` | `400` | `image_count` is not one of `1`, `2`, or `3`. |
| `IMAGE_COUNT_MISMATCH` | `400` | `image_count` does not match the number of received image files. |
| `INVALID_MODEL` | `400` | `model` is not supported. |
| `INVALID_DURATION` | `400` | `duration` is not supported. |
| `JOB_NOT_FOUND` | `404` | No job exists for the requested job id. |
| `FILE_NOT_FOUND` | `404` | The requested output file is not attached to the job. |
| `FILE_NOT_AVAILABLE` | `404` | The requested output file is no longer available. |
| `INVALID_JSON` | `400` | JSON request body could not be parsed. |
| `FLOW_POLICY_VIOLATION` | `200` polling response | Flow rejected the generation because the prompt or media was flagged by provider policy. |
| `FLOW_AUDIO_GENERATION_FAILED` | `200` polling response | Flow rejected or failed the audio portion of the generation. |
| `FLOW_GENERATION_FAILED` | `200` polling response | Flow reported generation failure without a more specific category. |
| `FLOW_JOB_FAILED` | `200` polling response | The proxy job failed before a more specific automation error code was available. |

## JavaScript Example

```js
const apiBaseUrl = 'https://api.ycjgt.com';
const token = process.env.FLOW_API_TOKEN;

const form = new FormData();
form.append('image', imageFile);
form.set('image_count', '1');
form.set('prompt', 'Create a polished vertical product video with a slow camera push-in.');
form.set('model', 'veo3.1-fast');
form.set('duration', '8s');

const createResponse = await fetch(`${apiBaseUrl}/v1/flow/videos/from-image`, {
  method: 'POST',
  headers: {
    Authorization: `Bearer ${token}`
  },
  body: form
});

if (!createResponse.ok) {
  throw new Error(await createResponse.text());
}

let job = await createResponse.json();

while (['queued', 'running'].includes(job.status)) {
  await new Promise((resolve) => setTimeout(resolve, 5000));

  const pollResponse = await fetch(`${apiBaseUrl}/v1/flow/jobs/${encodeURIComponent(job.id)}`, {
    headers: {
      Authorization: `Bearer ${token}`
    }
  });

  if (!pollResponse.ok) {
    throw new Error(await pollResponse.text());
  }

  job = await pollResponse.json();
}

if (job.status !== 'completed') {
  throw new Error(job.failureMessage || job.error?.message || 'Generation job failed');
}

const firstVideo = job.result.videos[0];
const videoResponse = await fetch(`${apiBaseUrl}${firstVideo.url}`, {
  headers: {
    Authorization: `Bearer ${token}`
  }
});

if (!videoResponse.ok) {
  throw new Error(await videoResponse.text());
}

const videoBlob = await videoResponse.blob();
```

## Multi-Image Quick Example

```js
const form = new FormData();

form.append('image', frontImageFile);
form.append('image', backImageFile);
form.append('image', detailImageFile);
form.set('image_count', '3');
form.set('prompt', 'Create a premium product video using the provided reference images.');
form.set('model', 'omni-flash');
form.set('duration', '10s');

const createResponse = await fetch(`${apiBaseUrl}/v1/flow/videos/from-image`, {
  method: 'POST',
  headers: {
    Authorization: `Bearer ${token}`
  },
  body: form
});

const job = await createResponse.json();

if (job.request?.imageCount !== 3) {
  throw new Error(`Expected 3 images, API received ${job.request?.imageCount}`);
}
```
