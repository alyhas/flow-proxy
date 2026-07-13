# Google Flow Multi-Image Consumer Guide

Use this guide when creating a video job with 1, 2, or 3 reference images.

## Endpoint

```http
POST https://api.ycjgt.com/v1/flow/videos/from-image
Authorization: Bearer <FLOW_API_TOKEN>
```

## Required Rules

- Send **at least 1** image and **at most 3** images.
- For multipart uploads, use `append()` for every image. Do not call `set('image', ...)` more than once.
- Send `image_count` with the exact number of images you intend to submit.
- After creating the job, verify `request.imageCount` in the `202 Accepted` response.
- If `request.imageCount` is not the number you expected, treat the request as invalid and do not continue polling.

## Recommended Multipart Request

Use repeated `image` file fields.

```js
const form = new FormData();

form.append('image', frontImageFile);
form.append('image', backImageFile);
form.append('image', detailImageFile);

form.set('image_count', '3');
form.set('prompt', 'Create a premium product video using the provided reference images.');
form.set('model', 'omni-flash');
form.set('duration', '10s');

const response = await fetch('https://api.ycjgt.com/v1/flow/videos/from-image', {
  method: 'POST',
  headers: {
    Authorization: `Bearer ${FLOW_API_TOKEN}`
  },
  body: form
});

const job = await response.json();

if (!response.ok) {
  throw new Error(job.error?.message || 'Video job request failed');
}

if (job.request.imageCount !== 3) {
  throw new Error(`Expected 3 images, API received ${job.request.imageCount}`);
}
```

Important: do not set the `Content-Type` header yourself for `FormData`. The browser or HTTP client must add the multipart boundary.

## One-Image Multipart Example

```js
const form = new FormData();

form.append('image', imageFile);
form.set('image_count', '1');
form.set('prompt', 'Create a premium product video using the provided reference image.');
form.set('model', 'veo3.1-fast');
form.set('duration', '8s');
```

## Two-Image Multipart Example

```js
const form = new FormData();

form.append('image', firstImageFile);
form.append('image', secondImageFile);
form.set('image_count', '2');
form.set('prompt', 'Create a premium product video using the provided reference images.');
form.set('model', 'omni-flash');
form.set('duration', '10s');
```

## Supported Multipart Field Names

The preferred field name is repeated `image`.

The API also accepts common aliases:

```text
image
image[]
images
images[]
file
files
files[]
referenceImages
referenceImages[]
```

The safest option is still repeated `image`.

## JSON Image URL Request

If your images are already uploaded somewhere public or behind signed URLs, send them as `input.images`.

```js
const response = await fetch('https://api.ycjgt.com/v1/flow/videos/from-image', {
  method: 'POST',
  headers: {
    Authorization: `Bearer ${FLOW_API_TOKEN}`,
    'Content-Type': 'application/json'
  },
  body: JSON.stringify({
    model: 'omni-flash',
    image_count: 3,
    input: {
      prompt: 'Create a premium product video using the provided reference images.',
      duration: '10s',
      images: [
        'https://example.com/front.jpg',
        'https://example.com/back.jpg',
        'https://example.com/detail.jpg'
      ]
    }
  })
});
```

The API also accepts these JSON image fields:

```text
input.images
imageUrls
image_urls
referenceImages
sourceImages
image1, image2, image3
images[0], images[1], images[2]
referenceImage1, referenceImage2, referenceImage3
```

Prefer `input.images` for new integrations.

## JSON Base64 Data URL Request

Use this only when URLs or multipart files are not practical.

```js
const response = await fetch('https://api.ycjgt.com/v1/flow/videos/from-image', {
  method: 'POST',
  headers: {
    Authorization: `Bearer ${FLOW_API_TOKEN}`,
    'Content-Type': 'application/json'
  },
  body: JSON.stringify({
    model: 'omni-flash',
    image_count: 2,
    input: {
      prompt: 'Create a premium product video using the provided reference images.',
      duration: '10s',
      images: [
        `data:image/jpeg;base64,${frontBase64}`,
        `data:image/jpeg;base64,${backBase64}`
      ]
    }
  })
});
```

## Create Response

A successful create request returns `202 Accepted`.

```json
{
  "id": "flow_1783198095016_fc1c4c6e",
  "object": "flow.generation.job",
  "status": "running",
  "request": {
    "prompt": "Create a premium product video using the provided reference images.",
    "model": "Omni Flash",
    "duration": "10s",
    "imageCount": 3,
    "expectedImageCount": 3,
    "imageSourceCounts": {
      "multipartFiles": 3,
      "imageReferences": 0,
      "localPaths": 0
    },
    "imageSourceFields": {
      "multipartFiles": ["image", "image", "image"],
      "imageReferences": []
    }
  },
  "result": null,
  "error": null
}
```

For JSON URL requests, `imageSourceCounts.imageReferences` should equal the number of images.

## Poll Job Status

Poll every 3 to 5 seconds until `status` is `completed` or `failed`.

```js
let job = createBody;

while (['queued', 'running'].includes(job.status)) {
  await new Promise((resolve) => setTimeout(resolve, 5000));

  const pollResponse = await fetch(
    `https://api.ycjgt.com/v1/flow/jobs/${encodeURIComponent(job.id)}`,
    {
      headers: {
        Authorization: `Bearer ${FLOW_API_TOKEN}`
      }
    }
  );

  job = await pollResponse.json();
}
```

## Download Output

When `status` is `completed`, download the first video:

```js
const video = job.result.videos[0];

const videoResponse = await fetch(`https://api.ycjgt.com${video.url}`, {
  headers: {
    Authorization: `Bearer ${FLOW_API_TOKEN}`
  }
});

const videoBlob = await videoResponse.blob();
```

## Important Failure Cases

If the API receives fewer images than `image_count`, the job is rejected before generation starts:

```json
{
  "error": {
    "code": "IMAGE_COUNT_MISMATCH",
    "message": "expected 3 image upload(s), received 1"
  }
}
```

If more than 3 images are provided:

```json
{
  "error": {
    "code": "TOO_MANY_IMAGES",
    "message": "at most 3 images can be provided"
  }
}
```

## Common Mistake

This is wrong because each `set()` replaces the previous file:

```js
form.set('image', frontImageFile);
form.set('image', backImageFile);
form.set('image', detailImageFile);
```

Use this instead:

```js
form.append('image', frontImageFile);
form.append('image', backImageFile);
form.append('image', detailImageFile);
```
