const GENERATION_JOB_TYPE = 'generation';
const GENERATION_JOB_OBJECT = 'generation_job';
const SUPPORTED_UPLOAD_CONTENT_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
]);

export function normalizeImageContentType(value) {
  const normalized = String(value || '').trim().toLowerCase();
  if (!normalized) {
    return '';
  }

  return normalized.split(';', 1)[0].trim();
}

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value ?? null));
}

function toEpochSeconds(value) {
  const parsed = new Date(value).getTime();
  if (Number.isNaN(parsed)) {
    return 0;
  }

  return Math.floor(parsed / 1000);
}

function computeDurationMs(start, end) {
  if (!start || !end) {
    return null;
  }

  const startMs = new Date(start).getTime();
  const endMs = new Date(end).getTime();
  if (Number.isNaN(startMs) || Number.isNaN(endMs)) {
    return null;
  }

  return Math.max(0, endMs - startMs);
}

function serializeTiming(timing = {}) {
  if (!timing || typeof timing !== 'object') {
    return null;
  }

  const result = {
    queued_at: timing.queuedAt ?? null,
    started_at: timing.startedAt ?? null,
    source_ready_at: timing.sourceReadyAt ?? null,
    session_ready_at: timing.sessionReadyAt ?? null,
    submitted_at: timing.submittedAt ?? null,
    generation_started_at: timing.generationStartedAt ?? null,
    generation_ready_at: timing.generationReadyAt ?? null,
    download_started_at: timing.downloadStartedAt ?? null,
    completed_at: timing.completedAt ?? null,
    setup_ms: computeDurationMs(
      timing.startedAt ?? timing.queuedAt ?? null,
      timing.generationStartedAt ?? timing.generationReadyAt ?? timing.downloadStartedAt ?? timing.completedAt ?? null,
    ),
    generation_ms: computeDurationMs(timing.generationStartedAt, timing.generationReadyAt),
    post_process_ms: computeDurationMs(
      timing.generationReadyAt ?? timing.downloadStartedAt ?? null,
      timing.completedAt,
    ),
    total_ms: computeDurationMs(timing.queuedAt ?? timing.startedAt ?? null, timing.completedAt),
  };

  if (Object.values(result).every((value) => value === null)) {
    return null;
  }

  return result;
}

function readInput(body) {
  const input = body?.input;
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('input is required');
  }

  return input;
}

function readPrompt(input) {
  const prompt = typeof input.prompt === 'string' ? input.prompt.trim() : '';
  if (!prompt) {
    throw new Error('input.prompt is required');
  }

  return prompt;
}

function readOptionalRatio(input) {
  if (input?.ratio === undefined || input?.ratio === null) {
    return null;
  }

  if (typeof input.ratio !== 'string' || !input.ratio.trim()) {
    throw new Error('input.ratio must be a non-empty string when provided');
  }

  return input.ratio.trim();
}

function readAccountAlias(settings) {
  return (settings?.defaultAccountAlias || '').trim();
}

function assertModel(body, expectedModel) {
  if (body?.model !== expectedModel) {
    throw new Error(`model must be "${expectedModel}"`);
  }
}

function parseDuration(value) {
  const normalized = String(value ?? '10').trim();

  if (normalized !== '6' && normalized !== '10') {
    throw new Error('input.duration must be 6 or 10');
  }

  return Number.parseInt(normalized, 10);
}

function parseQuality(value) {
  const normalized = String(value ?? '720p').trim().toLowerCase();

  if (normalized !== '480p' && normalized !== '720p') {
    throw new Error('input.quality must be 480p or 720p');
  }

  return normalized;
}

function parseImageUrl(input) {
  if (input?.image_url === undefined || input?.image_url === null) {
    return null;
  }

  if (typeof input.image_url !== 'string' || !input.image_url.trim()) {
    throw new Error('input.image_url must be a non-empty string');
  }

  let parsed;
  try {
    parsed = new URL(input.image_url.trim());
  } catch {
    throw new Error('input.image_url must be a valid URL');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('input.image_url must use http or https');
  }

  return parsed.toString();
}

function normalizeUploadedSource(uploadedSource) {
  if (!uploadedSource) {
    return null;
  }

  const contentType = normalizeImageContentType(uploadedSource.contentType);
  if (!SUPPORTED_UPLOAD_CONTENT_TYPES.has(contentType)) {
    throw new Error('Uploaded source content type is not supported');
  }

  const filePath = typeof uploadedSource.filePath === 'string' ? uploadedSource.filePath.trim() : '';
  if (!filePath) {
    throw new Error('Uploaded source filePath is required');
  }

  const originalFilename = typeof uploadedSource.originalFilename === 'string'
    ? uploadedSource.originalFilename.trim()
    : '';

  return {
    type: 'upload',
    filePath,
    contentType,
    originalFilename,
  };
}

function normalizeSourceInput(input, uploadedSource) {
  const imageUrl = parseImageUrl(input);
  const upload = normalizeUploadedSource(uploadedSource);

  if (imageUrl && upload) {
    throw new Error('Provide either input.image_url or an uploaded source, not both');
  }

  if (imageUrl) {
    return {
      type: 'image_url',
      imageUrl,
    };
  }

  if (upload) {
    return upload;
  }

  throw new Error('An input image is required');
}

function normalizeCommonRequest(body, settings) {
  const input = readInput(body);

  return {
    prompt: readPrompt(input),
    ratio: readOptionalRatio(input),
    accountAlias: readAccountAlias(settings),
    input,
  };
}

export function normalizeTextToImageRequest(body, settings = {}) {
  assertModel(body, 'grok-imagine-image');
  const { prompt, ratio, accountAlias } = normalizeCommonRequest(body, settings);

  return {
    mode: 'text-to-image',
    model: 'grok-imagine-image',
    prompt,
    ratio,
    accountAlias,
  };
}

export function normalizeTextToVideoRequest(body, settings = {}) {
  assertModel(body, 'grok-imagine-video');
  const { prompt, ratio, accountAlias, input } = normalizeCommonRequest(body, settings);

  return {
    mode: 'text-to-video',
    model: 'grok-imagine-video',
    prompt,
    ratio,
    duration: parseDuration(input.duration),
    quality: parseQuality(input.quality),
    accountAlias,
  };
}

export function normalizeImageEditRequest(body, settings = {}, options = {}) {
  assertModel(body, 'grok-imagine-image');
  const { prompt, ratio, accountAlias, input } = normalizeCommonRequest(body, settings);

  return {
    mode: 'image-to-image',
    model: 'grok-imagine-image',
    prompt,
    ratio,
    accountAlias,
    source: normalizeSourceInput(input, options.uploadedSource),
  };
}

export function normalizeVideoFromImageRequest(body, settings = {}, options = {}) {
  assertModel(body, 'grok-imagine-video');
  const { prompt, ratio, accountAlias, input } = normalizeCommonRequest(body, settings);

  return {
    mode: 'image-to-video',
    model: 'grok-imagine-video',
    prompt,
    ratio,
    duration: parseDuration(input.duration),
    quality: parseQuality(input.quality),
    accountAlias,
    source: normalizeSourceInput(input, options.uploadedSource),
  };
}

export function buildGenerationRequestInput(normalizedRequest) {
  const input = {
    prompt: normalizedRequest.prompt,
  };

  if (normalizedRequest.ratio) {
    input.ratio = normalizedRequest.ratio;
  }

  if (normalizedRequest.duration != null) {
    input.duration = String(normalizedRequest.duration);
  }

  if (normalizedRequest.quality) {
    input.quality = normalizedRequest.quality;
  }

  if (normalizedRequest.source?.type === 'image_url') {
    input.image_url = normalizedRequest.source.imageUrl;
  } else if (normalizedRequest.source?.type === 'upload') {
    input.image_source = 'upload';
    if (normalizedRequest.source.originalFilename) {
      input.image_filename = normalizedRequest.source.originalFilename;
    }
  }

  return {
    model: normalizedRequest.model,
    input,
  };
}

export function mapGenerationJobStatus(status) {
  switch (status) {
    case 'PENDING':
      return 'queued';
    case 'IN_PROGRESS':
      return 'running';
    case 'COMPLETED':
      return 'succeeded';
    case 'STOPPED_RATE_LIMIT':
    case 'FAILED':
      return 'failed';
    default:
      return 'failed';
  }
}

function mapGenerationStage(status, stage) {
  if (status === 'PENDING' || status === 'IN_PROGRESS') {
    return stage ?? null;
  }

  return null;
}

export function buildGenerationJobProgress(job) {
  const status = job?.status;
  const summary = job?.summary || {};
  const total = Number(summary.totalOutputs ?? summary.totalVideos ?? 1) || 1;

  let completed = Number(summary.successful ?? 0) || 0;
  let failed = Number(summary.failed ?? 0) || 0;
  let remaining = Number(summary.remaining ?? Math.max(0, total - completed - failed)) || 0;

  if (status === 'PENDING') {
    completed = 0;
    failed = 0;
    remaining = total;
  } else if (status === 'COMPLETED') {
    completed = Math.max(completed, total);
    failed = 0;
    remaining = 0;
  } else if ((status === 'FAILED' || status === 'STOPPED_RATE_LIMIT')
    && completed === 0
    && failed === 0
    && remaining === 0) {
    failed = total;
  }

  let percent = null;
  if (status === 'COMPLETED') {
    percent = 100;
  } else if (typeof summary.percent === 'number' && Number.isFinite(summary.percent)) {
    percent = Math.max(0, Math.min(100, Math.round(summary.percent)));
  }

  return {
    completed,
    failed,
    remaining,
    percent,
  };
}

export function buildGenerationJobError(job) {
  if (!job) {
    return null;
  }

  if (job.error && typeof job.error === 'object') {
    return cloneJson(job.error);
  }

  if (job.status === 'STOPPED_RATE_LIMIT') {
    return {
      code: 'rate_limited',
      message: job.errorMessage || 'Rate limit detected',
    };
  }

  if (job.status === 'FAILED' && job.errorMessage) {
    return {
      code: 'job_failed',
      message: job.errorMessage,
    };
  }

  return null;
}

export function serializeGenerationJob(job, {
  pollUrl = null,
  output = null,
} = {}) {
  if (!job || job.jobType !== GENERATION_JOB_TYPE) {
    throw new Error('Generation job not found');
  }

  const timing = serializeTiming(job.timing);
  const resolvedOutput = output ?? job.output ?? [];

  return {
    id: job.jobId,
    object: GENERATION_JOB_OBJECT,
    mode: job.mode ?? null,
    created: toEpochSeconds(job.createdAt),
    status: mapGenerationJobStatus(job.status),
    stage: mapGenerationStage(job.status, job.stage),
    model: job.request?.model ?? null,
    input: cloneJson(job.request?.input ?? {}),
    progress: buildGenerationJobProgress(job),
    output: cloneJson(resolvedOutput),
    error: buildGenerationJobError(job),
    ...(timing ? { timing } : {}),
    poll_url: pollUrl,
  };
}

export default {
  SUPPORTED_UPLOAD_CONTENT_TYPES,
  normalizeImageContentType,
  normalizeTextToImageRequest,
  normalizeTextToVideoRequest,
  normalizeImageEditRequest,
  normalizeVideoFromImageRequest,
  buildGenerationRequestInput,
  mapGenerationJobStatus,
  buildGenerationJobProgress,
  buildGenerationJobError,
  serializeGenerationJob,
};
