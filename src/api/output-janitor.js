import fs from 'node:fs/promises';

export async function sweepExpiredGenerationOutputs({
  jobStore,
  now = new Date(),
} = {}) {
  const jobs = await jobStore.list();
  let cleaned = 0;

  for (const job of jobs) {
    if (job.jobType !== 'generation' || !job.downloadDir || !job.expiresAt) {
      continue;
    }

    const expiresAt = new Date(job.expiresAt);
    if (Number.isNaN(expiresAt.getTime()) || expiresAt > now) {
      continue;
    }

    await fs.rm(job.downloadDir, { recursive: true, force: true });
    await jobStore.update(job.jobId, {
      downloadDir: null,
    });
    cleaned += 1;
  }

  return { cleaned };
}

export default {
  sweepExpiredGenerationOutputs,
};
