function toDate(value) {
  if (!value) {
    return null;
  }

  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function joinCompact(parts) {
  return parts.filter(Boolean).join(' | ');
}

export function formatHealthLabel(value) {
  if (value && typeof value === 'object') {
    return String(value.status || value.state || value.label || 'healthy');
  }

  return String(value || 'healthy');
}

export function formatRelativeTime(value) {
  const date = toDate(value);
  if (!date) {
    return 'Unknown';
  }

  const diffMs = date.getTime() - Date.now();
  const diffAbs = Math.abs(diffMs);
  const minutes = Math.round(diffAbs / 60000);
  const hours = Math.round(diffAbs / 3600000);
  const days = Math.round(diffAbs / 86400000);

  if (diffAbs < 60000) {
    return diffMs < 0 ? 'Just now' : 'In a moment';
  }

  if (minutes < 60) {
    return diffMs < 0 ? `${minutes}m ago` : `In ${minutes}m`;
  }

  if (hours < 24) {
    return diffMs < 0 ? `${hours}h ago` : `In ${hours}h`;
  }

  return diffMs < 0 ? `${days}d ago` : `In ${days}d`;
}

export function formatTimestamp(value) {
  const date = toDate(value);
  if (!date) {
    return 'Unknown';
  }

  return date.toLocaleString([], {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}

export function formatDurationMs(value) {
  if (value === null || value === undefined || Number.isNaN(Number(value))) {
    return 'n/a';
  }

  const duration = Math.max(0, Math.round(Number(value)));
  if (duration < 1000) {
    return `${duration}ms`;
  }

  if (duration < 60000) {
    const seconds = duration / 1000;
    return `${seconds < 10 ? seconds.toFixed(1) : Math.round(seconds)}s`;
  }

  const minutes = Math.floor(duration / 60000);
  const seconds = Math.round((duration % 60000) / 1000);
  return `${minutes}m ${String(seconds).padStart(2, '0')}s`;
}

export function filterJobsForView(jobs = [], filter = 'all') {
  return [...jobs]
    .filter((job) => {
      if (filter === 'all') {
        return true;
      }

      return String(job.status || '').toLowerCase() === filter;
    })
    .sort((left, right) => {
      const leftStamp = new Date(left.updatedAt || left.createdAt || 0).getTime();
      const rightStamp = new Date(right.updatedAt || right.createdAt || 0).getTime();
      return rightStamp - leftStamp;
    });
}

export function buildDashboardViewModel(snapshot = {}) {
  const jobs = snapshot.jobs || [];
  const proxy = snapshot.proxy || {};
  const tunnel = snapshot.tunnel || {};
  const accounts = snapshot.accounts || [];
  const activeJobs = jobs.filter((job) => String(job.status).toLowerCase() === 'running').length;
  const failedJobs = jobs.filter((job) => String(job.status).toLowerCase() === 'failed').length;
  const succeededJobs = jobs.filter((job) => String(job.status).toLowerCase() === 'succeeded').length;
  const runtimeMode = proxy.runtimeMode || (proxy.headless === false ? 'headed' : 'headless');
  const warmSessionEnabled = Boolean(proxy.warmSessionsEnabled);
  const warmSessionState = proxy.warmSession?.state || (warmSessionEnabled ? (proxy.running ? 'warm' : 'idle') : 'disabled');

  return {
    bridgeLabel: snapshot.bridgeLabel || (snapshot.connected ? 'Connected' : 'Demo mode'),
    proxy: {
      label: proxy.running ? 'Online' : 'Offline',
      tone: proxy.running ? 'ok' : 'warn',
      note: proxy.running
        ? joinCompact([
            `${formatHealthLabel(proxy.health)} at ${proxy.host || '127.0.0.1'}:${proxy.port || 8787}`,
            runtimeMode,
            warmSessionEnabled ? `warm session ${warmSessionState}` : 'warm sessions off',
          ])
        : 'Ready to start locally.',
    },
    runtimeMode: {
      label: runtimeMode,
      tone: proxy.headless ? 'ok' : 'warn',
      note: proxy.headless ? 'Headless runtime is active.' : 'Headed debugging is active.',
    },
    warmSession: {
      label: warmSessionEnabled ? 'Enabled' : 'Disabled',
      tone: warmSessionEnabled ? 'ok' : 'warn',
      note: proxy.warmSession?.lastResetAt
        ? joinCompact([
            `Last reset ${formatRelativeTime(proxy.warmSession.lastResetAt)}`,
            proxy.warmSession.lastResetReason || null,
          ])
        : 'Warm session reset has not been requested yet.',
    },
    tunnel: {
      label: tunnel.running ? 'Live' : 'Idle',
      tone: tunnel.running ? 'ok' : 'warn',
      note: tunnel.running
        ? `${tunnel.hostname || 'Hostname not set'}`
        : 'Waiting for a tunnel connection.',
    },
    defaultAccount: {
      label: snapshot.settings?.proxy?.defaultAccountAlias || accounts[0]?.alias || 'Not set',
      tone: snapshot.settings?.proxy?.defaultAccountAlias ? 'ok' : 'warn',
      note: accounts.length ? `${accounts.length} saved account${accounts.length === 1 ? '' : 's'} ready for login.` : 'No accounts stored yet.',
    },
    activeJobs: {
      value: String(activeJobs),
      note: `${succeededJobs} completed, ${failedJobs} failed`,
    },
    failedJobs: {
      value: String(failedJobs),
      note: failedJobs > 0 ? `${failedJobs} job${failedJobs === 1 ? '' : 's'} need attention` : 'No failed jobs in view',
    },
    recentJob: jobs[0]
      ? {
          label: jobs[0].mode || jobs[0].model || 'Job',
          note: joinCompact([
            statusLabel(jobs[0].status),
            statusLabel(jobs[0].stage || 'finished'),
            formatRelativeTime(jobs[0].updatedAt || jobs[0].createdAt),
          ]),
        }
      : {
          label: 'No jobs yet',
          note: 'Queued and finished jobs will appear here.',
        },
  };
}

export function getStatusTone(status) {
  const normalized = String(status || '').toLowerCase();
  if (['succeeded', 'ready', 'online', 'ok', 'live', 'running'].includes(normalized)) {
    return 'ok';
  }

  if (['queued', 'pending', 'idle', 'warn', 'offline'].includes(normalized)) {
    return 'warn';
  }

  if (['failed', 'error', 'stopped', 'bad'].includes(normalized)) {
    return 'bad';
  }

  return 'warn';
}

export function statusLabel(status) {
  const normalized = String(status || '').toLowerCase();
  if (!normalized) {
    return 'Unknown';
  }

  return normalized.replace(/_/g, ' ');
}

export function buildJobSummary(job) {
  if (!job) {
    return null;
  }

  const input = job.input || {};
  const prompt = input.prompt ? String(input.prompt) : 'Untitled request';
  const media = joinCompact([input.ratio, input.duration ? `${input.duration}s` : null, input.quality]);
  const context = job.mode || job.model || 'Job';
  const updatedLabel = formatRelativeTime(job.updatedAt || job.createdAt);
  const timing = buildJobTimingSummary(job);

  return {
    id: job.id,
    title: prompt,
    context,
    media,
    updatedLabel,
    subtitle: joinCompact([context, media, timing.available ? timing.totalLabel : null, updatedLabel]),
    status: statusLabel(job.status),
    tone: getStatusTone(job.status),
    progress: job.progress || { percent: null },
    timing,
  };
}

export function formatPercent(value) {
  if (value === null || value === undefined || Number.isNaN(Number(value))) {
    return 'n/a';
  }

  return `${Math.max(0, Math.min(100, Math.round(Number(value))))}%`;
}

export function buildCapabilityRow(label, value, tone = 'warn') {
  return { label, value, tone };
}

export function buildJobTimingSummary(job = {}) {
  const timing = job.timing || {};
  const rows = [
    { label: 'Setup', value: formatDurationMs(timing.setupMs) },
    { label: 'Generation', value: formatDurationMs(timing.generationMs) },
    { label: 'Post-process', value: formatDurationMs(timing.postProcessMs) },
    { label: 'Total', value: formatDurationMs(timing.totalMs) },
  ];
  const available = rows.some((row) => row.value !== 'n/a');

  return {
    available,
    rows,
    label: available ? rows.map((row) => `${row.label.toLowerCase()} ${row.value}`).join(' | ') : 'Timing unavailable yet.',
    totalLabel: rows[3].value,
    setupLabel: rows[0].value,
    generationLabel: rows[1].value,
    postProcessLabel: rows[2].value,
    queuedAt: timing.queuedAt || job.createdAt || null,
    generationStartedAt: timing.generationStartedAt || null,
    generationReadyAt: timing.generationReadyAt || null,
    completedAt: timing.completedAt || job.updatedAt || job.createdAt || null,
  };
}
