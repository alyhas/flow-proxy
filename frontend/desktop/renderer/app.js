import { cloneDemoSnapshot } from './demo-data.js';
import {
  buildCapabilityRow,
  buildDashboardViewModel,
  buildJobSummary,
  buildJobTimingSummary,
  filterJobsForView,
  formatPercent,
  formatRelativeTime,
  formatTimestamp,
  getStatusTone,
  statusLabel,
} from './view-model.js';
import { createDesktopRuntime } from './runtime.js';

const runtime = createDesktopRuntime();
const demoSnapshot = cloneDemoSnapshot();

const state = {
  snapshot: demoSnapshot,
  view: 'dashboard',
  jobFilter: 'all',
  selectedJobId: demoSnapshot.jobs[0]?.id || null,
  selectedJobDetail: demoSnapshot.jobs[0] || null,
  selectedAccountAlias: demoSnapshot.accounts[0]?.alias || null,
  toastTimer: null,
  busy: false,
  formDraft: null,
};

const els = {
  connectionBadge: document.getElementById('connection-badge'),
  bridgeNote: document.getElementById('bridge-note'),
  runtimePill: document.getElementById('runtime-pill'),
  refreshButton: document.getElementById('refresh-button'),
  viewEyebrow: document.getElementById('view-eyebrow'),
  viewTitle: document.getElementById('view-title'),
  heroTitle: document.getElementById('hero-title'),
  heroDescription: document.getElementById('hero-description'),
  heroMetrics: document.getElementById('hero-metrics'),
  mainPanelKicker: document.getElementById('main-panel-kicker'),
  mainPanelTitle: document.getElementById('main-panel-title'),
  panelTools: document.getElementById('panel-tools'),
  viewRoot: document.getElementById('view-root'),
  detailRoot: document.getElementById('detail-root'),
  sidebarActions: document.getElementById('sidebar-actions'),
};

const VIEWS = {
  dashboard: {
    eyebrow: 'Dashboard',
    title: 'Control center',
    kicker: 'Overview',
    subtitle: 'The proxy, tunnel, and queue at a glance.',
    heroTitle: 'See the runtime, tunnel, and queue without losing the thread.',
    heroDescription: 'A compact control surface for the local Grok runtime and the public bridge.',
  },
  jobs: {
    eyebrow: 'Jobs',
    title: 'Queue and history',
    kicker: 'Generation jobs',
    subtitle: 'Status, progress, artifacts, and the raw payload behind each job.',
    heroTitle: 'Inspect every generation job from one dense, readable queue.',
    heroDescription: 'Click any job to inspect its input, output files, progress, and failure details.',
  },
  accounts: {
    eyebrow: 'Accounts',
    title: 'Saved Grok profiles',
    kicker: 'Authentication',
    subtitle: 'Managed login sessions and profile readiness without exposing internal machinery.',
    heroTitle: 'Keep local Grok profiles ready without exposing the internal account model.',
    heroDescription: 'Saved profiles stay on this machine and can be opened or promoted when needed.',
  },
  proxy: {
    eyebrow: 'Proxy',
    title: 'Local API runtime',
    kicker: 'Server',
    subtitle: 'Start, stop, and inspect the local HTTP proxy that fronts the worker runtime.',
    heroTitle: 'Run the local API with clear health, limits, and retention controls.',
    heroDescription: 'Use this view when you want the runtime state without digging through logs first.',
  },
  tunnel: {
    eyebrow: 'Tunnel',
    title: 'Cloudflare bridge',
    kicker: 'Network',
    subtitle: 'Hostname, config, and lifecycle for the public tunnel that exposes the local machine.',
    heroTitle: 'Expose the machine intentionally, with the public bridge status always visible.',
    heroDescription: 'Hostname, config readiness, and tunnel lifecycle stay in one compact place.',
  },
  settings: {
    eyebrow: 'Settings',
    title: 'Runtime configuration',
    kicker: 'Environment',
    subtitle: 'Structured env-style controls with a compact preview instead of a raw dotenv wall.',
    heroTitle: 'Edit runtime values without fighting a giant env screen.',
    heroDescription: 'Use the structured form, keep secrets masked, and save changes from the form itself.',
  },
};

function setBusy(nextBusy) {
  state.busy = nextBusy;
  els.refreshButton.textContent = nextBusy ? 'Refreshing...' : 'Refresh';
  els.refreshButton.disabled = nextBusy;
}

function showToast(title, body = '') {
  let toast = document.querySelector('.toast');
  if (!toast) {
    toast = document.createElement('div');
    toast.className = 'toast';
    toast.innerHTML = '<div class="toast-title"></div><p class="toast-body"></p>';
    document.body.appendChild(toast);
  }

  toast.querySelector('.toast-title').textContent = title;
  toast.querySelector('.toast-body').textContent = body;
  toast.classList.add('is-visible');

  window.clearTimeout(state.toastTimer);
  state.toastTimer = window.setTimeout(() => {
    toast.classList.remove('is-visible');
  }, 3200);
}

function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function slugify(value) {
  return String(value)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function testId(prefix, value) {
  return `${prefix}-${slugify(value)}`;
}

function displayScalar(value, fallback = 'Not set') {
  if (value === null || value === undefined || value === '') {
    return fallback;
  }

  return String(value);
}

function formatHealthValue(value) {
  if (value && typeof value === 'object') {
    return String(value.status || value.state || value.label || 'unknown');
  }

  return displayScalar(value, 'unknown');
}

function getSnapshotJobs(snapshot) {
  return Array.isArray(snapshot?.jobs) ? snapshot.jobs : [];
}

function getSnapshotAccounts(snapshot) {
  return Array.isArray(snapshot?.accounts) ? snapshot.accounts : [];
}

function getVisibleJobs(snapshot) {
  const jobs = getSnapshotJobs(snapshot);
  return state.view === 'jobs' ? filterJobsForView(jobs, state.jobFilter) : jobs;
}

function getSelectedJob(snapshot) {
  const jobs = getVisibleJobs(snapshot);
  const selectedFromSnapshot = jobs.find((entry) => entry.id === state.selectedJobId) || jobs[0] || null;

  if (state.selectedJobDetail?.id && state.selectedJobDetail.id === state.selectedJobId) {
    return {
      ...selectedFromSnapshot,
      ...state.selectedJobDetail,
    };
  }

  return selectedFromSnapshot;
}

function getSelectedAccount(snapshot) {
  const accounts = getSnapshotAccounts(snapshot);
  return accounts.find((entry) => entry.alias === state.selectedAccountAlias) || accounts[0] || null;
}

function syncSelections(snapshot) {
  const jobs = getSnapshotJobs(snapshot);
  if (!jobs.some((job) => job.id === state.selectedJobId)) {
    state.selectedJobId = jobs[0]?.id || null;
    state.selectedJobDetail = jobs[0] || null;
  }

  const accounts = getSnapshotAccounts(snapshot);
  if (!accounts.some((account) => account.alias === state.selectedAccountAlias)) {
    state.selectedAccountAlias = accounts[0]?.alias || null;
  }
}

async function loadSelectedJobDetail(jobId, { silent = true } = {}) {
  if (!jobId || !runtime.hasBridge || typeof runtime.actions.getJob !== 'function') {
    state.selectedJobDetail = getSnapshotJobs(state.snapshot).find((job) => job.id === jobId) || null;
    return state.selectedJobDetail;
  }

  try {
    const detail = await runtime.actions.getJob({ jobId });
    if (state.selectedJobId === jobId && detail?.id === jobId) {
      state.selectedJobDetail = detail;
      renderDetail(state.snapshot);
      highlightSelection();
    }
    return detail;
  } catch (error) {
    if (!silent) {
      showToast('Job detail unavailable', error?.message || 'Unable to load the selected job.');
    }
    return state.selectedJobDetail;
  }
}

function queueSelectedJobDetailRefresh(options = {}) {
  if (!state.selectedJobId || !['dashboard', 'jobs'].includes(state.view)) {
    return;
  }

  void loadSelectedJobDetail(state.selectedJobId, options);
}

function metricCard(label, value, copy, testIdValue) {
  return `
    <article class="metric-card" data-testid="${testIdValue || testId('hero-card', label)}">
      <div class="metric-label">${label}</div>
      <div class="metric-value">${value}</div>
      <div class="metric-copy">${escapeHtml(copy)}</div>
    </article>
  `;
}

function buildEmptyState(title, body, testIdValue = 'detail-empty-state') {
  return `
    <div class="empty-state" data-testid="${testIdValue}">
      <div class="empty-illustration">[]</div>
      <div>
        <h4>${escapeHtml(title)}</h4>
        <p>${escapeHtml(body)}</p>
      </div>
    </div>
  `;
}

function renderBridgeStatus(snapshot) {
  const connected = Boolean(snapshot?.connected);
  const mode = snapshot?.bridgeMode || (connected ? 'live' : 'demo');
  document.body.dataset.bridgeMode = mode;
  document.body.dataset.view = state.view;
  document.body.dataset.currentView = state.view;
  document.body.dataset.automationMode = snapshot?.runtime?.automationMode || 'manual';
  document.body.dataset.liveAutomation = String(Boolean(snapshot?.runtime?.isLiveAutomation));
  els.connectionBadge.className = `status-badge ${connected ? 'is-online' : 'is-warn'}`;
  els.connectionBadge.dataset.mode = mode;
  els.connectionBadge.dataset.connected = String(connected);
  els.connectionBadge.textContent = connected ? 'Live bridge' : 'Demo mode';
  els.bridgeNote.textContent = connected
    ? 'Desktop bridge is active. Actions target the local Electron main process.'
    : 'The UI is running in demo mode until the preload bridge is wired in.';
  els.runtimePill.textContent = connected
    ? `${snapshot?.runtime?.apiUrl || 'Local bridge'} | ${snapshot?.runtime?.runtimeMode || 'headless'} | Live`
    : 'Local demo';
  els.runtimePill.className = `pill ${connected ? 'is-online' : 'is-warn'}`;
  els.runtimePill.dataset.mode = mode;
}

function applyViewMeta() {
  const meta = VIEWS[state.view] || VIEWS.dashboard;
  els.viewEyebrow.textContent = meta.eyebrow;
  els.viewTitle.textContent = meta.title;
  els.mainPanelKicker.textContent = meta.kicker;
  els.mainPanelTitle.textContent = meta.subtitle;
  els.heroTitle.textContent = meta.heroTitle || meta.title;
  els.heroDescription.textContent = meta.heroDescription || meta.subtitle;
}

function renderHero(snapshot) {
  const vm = buildDashboardViewModel(snapshot);
  const jobsTone = Number(vm.activeJobs.value) > 0 ? 'ok' : 'warn';
  els.heroMetrics.innerHTML = [
    metricCard('Proxy', `<span class="status-chip is-${vm.proxy.tone}">${vm.proxy.label}</span>`, vm.proxy.note, 'hero-card-proxy'),
    metricCard('Tunnel', `<span class="status-chip is-${vm.tunnel.tone}">${vm.tunnel.label}</span>`, vm.tunnel.note, 'hero-card-tunnel'),
    metricCard('Account', `<span class="status-chip is-${vm.defaultAccount.tone}">${vm.defaultAccount.label}</span>`, vm.defaultAccount.note, 'hero-card-account'),
    metricCard('Jobs', `<span class="status-chip is-${jobsTone}">${vm.activeJobs.value} running</span>`, vm.activeJobs.note, 'hero-card-jobs'),
  ].join('');
}

function renderSidebarActions(snapshot) {
  const proxyOnline = Boolean(snapshot?.proxy?.running);
  const tunnelOnline = Boolean(snapshot?.tunnel?.running);
  const actions = [
    {
      label: proxyOnline ? 'Stop proxy' : 'Start proxy',
      tone: proxyOnline ? 'danger' : 'primary',
      action: proxyOnline ? 'stop-proxy' : 'start-proxy',
      testId: proxyOnline ? 'sidebar-stop-proxy' : 'sidebar-start-proxy',
    },
    {
      label: tunnelOnline ? 'Stop tunnel' : 'Start tunnel',
      tone: tunnelOnline ? 'danger' : 'primary',
      action: tunnelOnline ? 'stop-tunnel' : 'start-tunnel',
      testId: tunnelOnline ? 'sidebar-stop-tunnel' : 'sidebar-start-tunnel',
    },
    {
      label: 'Open Grok auth',
      tone: 'ghost',
      action: 'add-account',
      testId: 'sidebar-open-grok-auth',
    },
  ];

  els.sidebarActions.innerHTML = actions.map((action) => `
    <button class="button ${action.tone === 'primary' ? 'button-primary' : action.tone === 'danger' ? 'button-danger' : 'button-ghost'}" data-action="${action.action}" data-testid="${action.testId}" type="button">${action.label}</button>
  `).join('');
}

function renderJobCard(job) {
  const summary = buildJobSummary(job);
  if (!summary) {
    return '';
  }

  const artifacts = Array.isArray(job.files) ? job.files.length : Array.isArray(job.output) ? job.output.length : 0;
  const stage = statusLabel(job.stage || (job.status === 'running' ? 'generating' : 'completed'));
  const progress = summary.progress?.percent == null ? 'Tracking' : formatPercent(summary.progress.percent);

  return `
    <button class="job-card job-row ${state.selectedJobId === job.id ? 'is-selected' : ''}" data-job-id="${job.id}" data-testid="job-row" type="button">
      <div class="job-row-main">
        <div class="job-card-header" data-testid="job-card-header">
          <div class="job-title-group">
            <div class="job-row-kicker">${escapeHtml(summary.context || 'Job')}</div>
            <div class="job-name">${escapeHtml(summary.title)}</div>
          </div>
          <div class="job-chip-stack">
            <div class="status-chip is-${summary.tone}" data-testid="job-row-status">${summary.status}</div>
            <span class="chip chip-muted" data-testid="job-row-stage">${escapeHtml(stage)}</span>
          </div>
        </div>
        <div class="job-row-subtitle">${escapeHtml(summary.media || summary.updatedLabel || 'Awaiting activity')}</div>
        <div class="job-card-meta" data-testid="job-card-meta">
          <span class="chip chip-muted">${escapeHtml(summary.updatedLabel || 'Unknown')}</span>
          <span class="chip chip-muted">${artifacts} file${artifacts === 1 ? '' : 's'}</span>
          <span class="chip chip-muted">${escapeHtml(progress)}</span>
          ${summary.timing?.available ? `<span class="chip chip-muted" data-testid="job-row-timing">${escapeHtml(summary.timing.totalLabel)}</span>` : ''}
        </div>
        <div class="job-card-footer">
          <span class="job-card-hint">Open input, output, progress, and logs</span>
          <span class="job-card-chevron">Inspect</span>
        </div>
      </div>
    </button>
  `;
}

function jobFilterButtons() {
  return ['all', 'running', 'queued', 'succeeded', 'failed'].map((filter) => `
    <button class="filter-chip ${state.jobFilter === filter ? 'is-active' : ''}" data-job-filter="${filter}" data-testid="job-filter-${filter}" type="button">${filter}</button>
  `).join('');
}

function renderDashboard(snapshot) {
  const vm = buildDashboardViewModel(snapshot);
  const jobs = filterJobsForView(getSnapshotJobs(snapshot), 'all');
  const running = jobs.filter((job) => String(job.status).toLowerCase() === 'running').length;

  els.panelTools.innerHTML = `
    <button class="button button-ghost button-small" data-action="open-jobs" data-testid="dashboard-open-jobs" type="button">Open jobs</button>
    <button class="button button-primary button-small" data-action="refresh" data-testid="dashboard-refresh" type="button">Refresh all</button>
  `;

  els.viewRoot.innerHTML = `
    <section class="section" data-testid="dashboard-summary">
      <div class="metric-strip">
        <article class="micro-card" data-testid="dashboard-active-jobs">
          <div class="label">Active jobs</div>
          <div class="value">${running}</div>
          <div class="note">${vm.failedJobs.value} failed across the visible queue.</div>
        </article>
        <article class="micro-card" data-testid="dashboard-default-account">
          <div class="label">Default account</div>
          <div class="value">${escapeHtml(snapshot.settings?.proxy?.defaultAccountAlias || 'Not set')}</div>
          <div class="note">${getSnapshotAccounts(snapshot).length} saved account${getSnapshotAccounts(snapshot).length === 1 ? '' : 's'} ready for login.</div>
        </article>
        <article class="micro-card" data-testid="dashboard-public-hostname">
          <div class="label">Public hostname</div>
          <div class="value">${escapeHtml(snapshot.tunnel?.hostname || 'Unset')}</div>
          <div class="note">${snapshot.tunnel?.running ? 'Tunnel is live.' : 'Tunnel is idle.'}</div>
        </article>
        <article class="micro-card" data-testid="dashboard-retention">
          <div class="label">Retention</div>
          <div class="value">${snapshot.settings?.proxy?.outputRetentionHours ?? 24}h</div>
          <div class="note">Generated files stay available for a day.</div>
        </article>
      </div>
    </section>

    <section class="section" data-testid="dashboard-jobs-section">
      <div class="section-header">
        <div>
          <h4>Queue snapshot</h4>
          <p>Recent jobs sorted newest first.</p>
        </div>
      </div>
      <div class="jobs-list" data-testid="dashboard-jobs-list">${jobs.slice(0, 4).map(renderJobCard).join('') || '<div class="empty-inline">No jobs available.</div>'}</div>
    </section>
  `;
}

function renderJobs(snapshot) {
  const jobs = filterJobsForView(getSnapshotJobs(snapshot), state.jobFilter);
  if (!jobs.length) {
    state.selectedJobId = null;
    state.selectedJobDetail = null;
  } else if (!jobs.some((job) => job.id === state.selectedJobId)) {
    state.selectedJobId = jobs[0].id;
    state.selectedJobDetail = jobs[0];
  }
  const queued = jobs.filter((job) => String(job.status).toLowerCase() === 'queued').length;
  const running = jobs.filter((job) => String(job.status).toLowerCase() === 'running').length;
  const failed = jobs.filter((job) => String(job.status).toLowerCase() === 'failed').length;

  els.panelTools.innerHTML = `
    <button class="button button-primary button-small" data-action="refresh" data-testid="jobs-refresh" type="button">Refresh queue</button>
  `;

  els.viewRoot.innerHTML = `
    <section class="section" data-testid="jobs-view">
      <div class="metric-strip metric-strip-compact" data-testid="jobs-summary-strip">
        <article class="micro-card micro-card-compact">
          <div class="label">Visible</div>
          <div class="value">${jobs.length}</div>
          <div class="note">Jobs in the active filter.</div>
        </article>
        <article class="micro-card micro-card-compact">
          <div class="label">Running</div>
          <div class="value">${running}</div>
          <div class="note">Currently generating.</div>
        </article>
        <article class="micro-card micro-card-compact">
          <div class="label">Queued</div>
          <div class="value">${queued}</div>
          <div class="note">Waiting for a worker slot.</div>
        </article>
        <article class="micro-card micro-card-compact">
          <div class="label">Failed</div>
          <div class="value">${failed}</div>
          <div class="note">Needs review or retry.</div>
        </article>
      </div>
      <div class="jobs-toolbar" data-testid="jobs-toolbar">
        <div class="subtle" data-testid="jobs-count">${jobs.length} job${jobs.length === 1 ? '' : 's'} visible.</div>
        <div class="filter-row" data-testid="jobs-filters">${jobFilterButtons()}</div>
      </div>
      <div class="jobs-list" data-testid="jobs-list">${jobs.map(renderJobCard).join('') || '<div class="empty-list" data-testid="jobs-empty-state"><strong>No jobs in view.</strong><span>When the real queue is empty, this list stays empty instead of showing demo history.</span></div>'}</div>
    </section>
  `;
}

function renderAccounts(snapshot) {
  const accounts = getSnapshotAccounts(snapshot);
  els.panelTools.innerHTML = `
    <button class="button button-primary button-small" data-action="add-account" data-testid="accounts-add" type="button">Add account</button>
  `;

  els.viewRoot.innerHTML = `
    <section class="section" data-testid="accounts-view">
      <div class="section-header">
        <div>
          <h4>Saved accounts</h4>
          <p>Managed browser profiles are kept local to the operator machine.</p>
        </div>
        <span class="chip" data-testid="accounts-count">${accounts.length} account${accounts.length === 1 ? '' : 's'}</span>
      </div>
      <div class="accounts-list" data-testid="accounts-list">${accounts.map((account) => renderAccountCard(account)).join('') || '<div class="subtle">No accounts configured yet.</div>'}</div>
    </section>
  `;
}

function renderAccountCard(account) {
  const ready = String(account.status || '').toLowerCase() === 'ready' || Boolean(account.lastUsed);
  return `
    <article class="account-card ${state.selectedAccountAlias === account.alias ? 'is-selected' : ''}" data-account-alias="${account.alias}" data-testid="account-row">
      <div class="section-header">
        <div>
          <h4>${escapeHtml(account.alias)}</h4>
          <p>${ready ? 'Ready for login and job runs.' : 'Needs attention before use.'}</p>
        </div>
        <span class="status-chip is-${ready ? 'ok' : 'warn'}">${ready ? 'ready' : 'pending'}</span>
      </div>
      <div class="detail-grid">
        <div class="detail-row"><span>Created</span><span>${formatTimestamp(account.createdAt)}</span></div>
        <div class="detail-row"><span>Last used</span><span>${formatRelativeTime(account.lastUsed)}</span></div>
      </div>
      <div class="account-footer">
        <div class="actions-row">
          <button class="button button-ghost button-small" data-account-action="auth" data-account-alias="${escapeHtml(account.alias)}" data-testid="account-open-auth" type="button">Open auth</button>
          <button class="button button-ghost button-small" data-account-action="select" data-account-alias="${escapeHtml(account.alias)}" data-testid="account-select" type="button">Select</button>
        </div>
      </div>
    </article>
  `;
}

function renderProxy(snapshot) {
  const proxy = snapshot.proxy || {};
  els.panelTools.innerHTML = `
    <button class="button ${proxy.running ? 'button-danger' : 'button-primary'} button-small" data-action="${proxy.running ? 'stop-proxy' : 'start-proxy'}" data-testid="${proxy.running ? 'proxy-stop' : 'proxy-start'}" type="button">${proxy.running ? 'Stop proxy' : 'Start proxy'}</button>
    <button class="button button-ghost button-small" data-action="reset-warm-session" data-testid="proxy-reset-warm-session" type="button">Reset warm session</button>
  `;

  els.viewRoot.innerHTML = `
    <section class="section" data-testid="proxy-view">
      <div class="section-header">
        <div>
          <h4>Server health</h4>
          <p>The local API that fronts generation requests.</p>
        </div>
        <span class="status-chip is-${getStatusTone(proxy.running ? 'online' : 'offline')}">${proxy.running ? 'online' : 'offline'}</span>
      </div>
      <div class="subgrid" data-testid="proxy-stats">
        ${[
          buildCapabilityRow('Host', proxy.host || '127.0.0.1'),
          buildCapabilityRow('Port', String(proxy.port || 8787)),
          buildCapabilityRow('Health', formatHealthValue(proxy.health), proxy.running ? 'ok' : 'warn'),
          buildCapabilityRow('Active runs', String(proxy.activeRuns ?? 0)),
          buildCapabilityRow('Max active', String(proxy.maxActiveRunsGlobal ?? 1)),
          buildCapabilityRow('Retention', `${snapshot.settings?.proxy?.outputRetentionHours ?? 24}h`),
          buildCapabilityRow('Runtime mode', proxy.runtimeMode || 'headless', proxy.headless ? 'ok' : 'warn'),
          buildCapabilityRow('Warm sessions', proxy.warmSessionsEnabled ? 'Enabled' : 'Disabled', proxy.warmSessionsEnabled ? 'ok' : 'warn'),
          buildCapabilityRow('Warm TTL', `${Math.round((proxy.warmSessionIdleTtlMs ?? 1800000) / 60000)}m`),
          buildCapabilityRow('Default account', proxy.warmSession?.defaultAccountAlias || snapshot.settings?.proxy?.defaultAccountAlias || 'Unset'),
          buildCapabilityRow('Warm state', proxy.warmSession?.state || 'idle', getStatusTone(proxy.warmSession?.state || 'idle')),
          buildCapabilityRow('Last reset', proxy.warmSession?.lastResetAt ? formatRelativeTime(proxy.warmSession.lastResetAt) : 'Never'),
        ].map((entry) => `<div class="subpanel"><div class="detail-row"><span>${entry.label}</span><span>${entry.value}</span></div></div>`).join('')}
      </div>

      <details class="subpanel" open data-testid="proxy-events-panel">
        <summary>Recent server events</summary>
        <div class="event-list">
          ${(proxy.events || []).map((event) => `
            <div class="detail-row">
              <span>${event.level || 'info'}</span>
              <span>${event.message || ''}</span>
            </div>
          `).join('') || '<div class="subtle">No recent events.</div>'}
        </div>
      </details>
    </section>
  `;
}

function renderTunnel(snapshot) {
  const tunnel = snapshot.tunnel || {};
  const readiness = tunnel.readiness || {};
  els.panelTools.innerHTML = `
    <button class="button ${tunnel.running ? 'button-danger' : 'button-primary'} button-small" data-action="${tunnel.running ? 'stop-tunnel' : 'start-tunnel'}" data-testid="${tunnel.running ? 'tunnel-stop' : 'tunnel-start'}" type="button">${tunnel.running ? 'Stop tunnel' : 'Start tunnel'}</button>
    <button class="button button-ghost button-small" data-action="setup-tunnel" data-testid="tunnel-setup" type="button">Setup tunnel</button>
  `;

  els.viewRoot.innerHTML = `
    <section class="section" data-testid="tunnel-view">
      <div class="section-header">
        <div>
          <h4>Bridge status</h4>
          <p>Public hostname and local tunnel readiness.</p>
        </div>
        <span class="status-chip is-${tunnel.running ? 'ok' : 'warn'}">${tunnel.running ? 'connected' : 'idle'}</span>
      </div>
      <div class="subgrid" data-testid="tunnel-stats">
        ${[
          buildCapabilityRow('Hostname', tunnel.hostname || 'Unset'),
          buildCapabilityRow('Tunnel', tunnel.tunnelName || 'Unset'),
          buildCapabilityRow('Config', readiness.configPresent ? 'Present' : 'Missing', readiness.configPresent ? 'ok' : 'warn'),
          buildCapabilityRow('Credentials', readiness.credentialsPresent ? 'Present' : 'Missing', readiness.credentialsPresent ? 'ok' : 'warn'),
          buildCapabilityRow('Cert', readiness.certPresent ? 'Present' : 'Missing', readiness.certPresent ? 'ok' : 'warn'),
        ].map((entry) => `<div class="subpanel"><div class="detail-row"><span>${entry.label}</span><span>${entry.value}</span></div></div>`).join('')}
      </div>

      <details class="subpanel" open data-testid="tunnel-events-panel">
        <summary>Recent tunnel events</summary>
        <div class="event-list">
          ${(tunnel.events || []).map((event) => `
            <div class="detail-row">
              <span>${event.level || 'info'}</span>
              <span>${event.message || ''}</span>
            </div>
          `).join('') || '<div class="subtle">No tunnel events yet.</div>'}
        </div>
      </details>
    </section>
  `;
}

function field(name, label, value, type = 'text') {
  return `
    <div class="field">
      <label for="${name}">${label}</label>
      <input id="${name}" name="${name}" type="${type}" value="${escapeHtml(String(value ?? ''))}" autocomplete="off" data-testid="settings-${slugify(name)}" />
    </div>
  `;
}

function toggleField(name, label, checked, description = '') {
  return `
    <label class="field field-toggle" data-testid="settings-toggle-${slugify(name)}">
      <input id="${name}" name="${name}" type="checkbox" ${checked ? 'checked' : ''} />
      <span>
        <span class="field-toggle-label">${escapeHtml(label)}</span>
        ${description ? `<span class="field-toggle-copy">${escapeHtml(description)}</span>` : ''}
      </span>
    </label>
  `;
}

function preserveSettingsView(forceRender = false) {
  return state.view === 'settings' && !forceRender;
}

function renderSettings(snapshot) {
  const settingsSource = state.formDraft || snapshot.settings || {};
  const proxy = settingsSource.proxy || {};
  const tunnel = settingsSource.tunnel || {};
  els.panelTools.innerHTML = `
    <button class="button button-ghost button-small" data-action="refresh" data-testid="settings-reload-header" type="button">Reload</button>
    <button class="button button-primary button-small" data-testid="settings-save-header" type="submit" form="settings-form">Save changes</button>
  `;

  els.viewRoot.innerHTML = `
    <section class="section settings-shell" data-testid="settings-view">
      <form id="settings-form" data-testid="settings-form">
        <div class="setting-group" data-testid="settings-proxy-group">
          <div class="section-header">
            <div>
              <h4>Proxy runtime</h4>
              <p>Host, concurrency, retention, and token values for the local API process.</p>
            </div>
          </div>
          <div class="field-grid" data-testid="settings-proxy-fields">
            ${field('proxy.host', 'Host', proxy.host || '127.0.0.1')}
            ${field('proxy.port', 'Port', proxy.port ?? 8787, 'number')}
            ${field('proxy.defaultAccountAlias', 'Default account', proxy.defaultAccountAlias || '')}
            ${field('proxy.defaultParallelPerRun', 'Parallel per run', proxy.defaultParallelPerRun ?? 2, 'number')}
            ${field('proxy.maxActiveRunsGlobal', 'Max active runs', proxy.maxActiveRunsGlobal ?? 1, 'number')}
            ${field('proxy.outputRetentionHours', 'Output retention (hours)', proxy.outputRetentionHours ?? 24, 'number')}
            ${field('proxy.warmSessionIdleTtlMs', 'Warm session TTL (ms)', proxy.warmSessionIdleTtlMs ?? 1800000, 'number')}
            ${field('proxy.videoGenerationTimeoutMs', 'Video timeout (ms)', proxy.videoGenerationTimeoutMs ?? 300000, 'number')}
            ${field('proxy.apiToken', 'Bearer token', proxy.apiToken || '', 'password')}
            ${field('proxy.dataDir', 'Data dir', proxy.dataDir || 'api-data')}
            ${toggleField('proxy.headless', 'Headless runtime', Boolean(proxy.headless ?? true), 'Keep the proxy browser lean and hidden for normal operation.')}
            ${toggleField('proxy.warmSessionsEnabled', 'Warm sessions', Boolean(proxy.warmSessionsEnabled ?? true), 'Reuse the browser context between jobs for lower setup latency.')}
          </div>
        </div>

        <div class="setting-group" data-testid="settings-tunnel-group">
          <div class="section-header">
            <div>
              <h4>Tunnel settings</h4>
              <p>Cloudflare path, hostname, config, and credential references.</p>
            </div>
          </div>
          <div class="field-grid" data-testid="settings-tunnel-fields">
            ${field('tunnel.cloudflaredPath', 'Cloudflared path', tunnel.cloudflaredPath || '')}
            ${field('tunnel.tunnelName', 'Tunnel name', tunnel.tunnelName || '')}
            ${field('tunnel.hostname', 'Hostname', tunnel.hostname || 'api.ycjgt.com')}
            ${field('tunnel.configPath', 'Config path', tunnel.configPath || '')}
            ${field('tunnel.credentialsFile', 'Credentials file', tunnel.credentialsFile || '')}
            ${field('tunnel.certPath', 'Cert path', tunnel.certPath || '')}
          </div>
        </div>

        <details class="subpanel" data-testid="settings-env-preview-panel">
          <summary>Raw env preview</summary>
          <pre class="code-block" data-testid="settings-env-preview">${escapeHtml(JSON.stringify({
            GROK_BATCH_API_HOST: proxy.host || '127.0.0.1',
            GROK_BATCH_API_PORT: String(proxy.port ?? 8787),
            GROK_BATCH_API_DEFAULT_ACCOUNT: proxy.defaultAccountAlias || '',
            GROK_BATCH_API_DEFAULT_PARALLEL: String(proxy.defaultParallelPerRun ?? 2),
            GROK_BATCH_API_MAX_ACTIVE_RUNS: String(proxy.maxActiveRunsGlobal ?? 1),
            GROK_BATCH_API_OUTPUT_RETENTION_HOURS: String(proxy.outputRetentionHours ?? 24),
            GROK_BATCH_API_HEADLESS: String(Boolean(proxy.headless ?? true)),
            GROK_BATCH_API_WARM_SESSIONS_ENABLED: String(Boolean(proxy.warmSessionsEnabled ?? true)),
            GROK_BATCH_API_WARM_SESSION_IDLE_TTL_MS: String(proxy.warmSessionIdleTtlMs ?? 1800000),
            GROK_BATCH_API_VIDEO_GENERATION_TIMEOUT_MS: String(proxy.videoGenerationTimeoutMs ?? 300000),
            GROK_BATCH_API_TOKENS: proxy.apiToken || '',
            GROK_BATCH_API_DATA_DIR: proxy.dataDir || 'api-data',
          }, null, 2))}</pre>
        </details>

        <div class="settings-save-bar" data-testid="settings-save-bar">
          <div class="settings-save-copy">
            <strong>Save changes deliberately.</strong>
            <span>Saved values apply to the next proxy or tunnel lifecycle action.</span>
          </div>
          <div class="actions-row">
            <button class="button button-ghost button-small" data-action="refresh" data-testid="settings-reload" type="button">Reload</button>
            <button class="button button-primary" data-testid="settings-save-inline" type="submit">Save changes</button>
          </div>
        </div>
      </form>
    </section>
  `;
}

function renderEmptyDetail(title, message) {
  els.detailRoot.innerHTML = `
    <div class="empty-state" data-testid="detail-empty-state">
      <div class="empty-illustration">[]</div>
      <div>
        <h4>${escapeHtml(title)}</h4>
        <p>${escapeHtml(message)}</p>
      </div>
    </div>
  `;
}

function renderDetail(snapshot) {
  const job = getSelectedJob(snapshot);
  const account = getSelectedAccount(snapshot);

  if (state.view === 'settings' || state.view === 'proxy' || state.view === 'tunnel') {
    renderEmptyDetail('Focus mode', 'This view uses the full workspace so the controls stay readable and in-bounds.');
    return;
  }

  if (state.view === 'accounts') {
    if (!account) {
      renderEmptyDetail('No accounts yet', 'Add a Grok profile to inspect its local status and timestamps.');
      return;
    }

    state.selectedAccountAlias = account.alias;
    els.detailRoot.innerHTML = `
      <div class="detail-card" data-testid="account-detail-card">
        <h4>${escapeHtml(account.alias)}</h4>
        <div class="detail-grid">
          <div class="detail-row" data-testid="account-detail-status"><span>Status</span><span>${escapeHtml(account.status || 'ready')}</span></div>
          <div class="detail-row" data-testid="account-detail-created"><span>Created</span><span>${formatTimestamp(account.createdAt)}</span></div>
          <div class="detail-row" data-testid="account-detail-last-used"><span>Last used</span><span>${formatRelativeTime(account.lastUsed)}</span></div>
        </div>
        <div class="job-footer">
          <button class="button button-ghost button-small" data-detail-action="auth" data-account-alias="${escapeHtml(account.alias)}" data-testid="account-detail-open-auth" type="button">Open auth window</button>
          <button class="button button-primary button-small" data-detail-action="select-account" data-account-alias="${escapeHtml(account.alias)}" data-testid="account-detail-select" type="button">Use as default</button>
        </div>
      </div>
    `;
    return;
  }

  if (!job) {
    renderEmptyDetail(
      state.view === 'jobs' ? 'No jobs yet' : 'No selection yet',
      state.view === 'jobs'
        ? 'The real queue is currently empty. New jobs will appear here as soon as the proxy receives them.'
        : 'Choose a job or account to inspect more detail here.',
    );
    return;
  }

  const input = job.input || {};
  const progress = job.progress || {};
  const output = Array.isArray(job.files) && job.files.length ? job.files : (job.output || []);
  const progressWidth = progress.percent == null ? 14 : Math.max(0, Math.min(100, progress.percent));
  const timing = buildJobTimingSummary(job);
  const inputRows = [
    ['Prompt', displayScalar(input.prompt)],
    ['Ratio', displayScalar(input.ratio)],
    ['Duration', input.duration ? `${input.duration}s` : 'Not set'],
    ['Quality', displayScalar(input.quality)],
    ['Image URL', displayScalar(input.image_url)],
    ['Created', formatTimestamp(job.createdAt)],
    ['Updated', formatTimestamp(job.updatedAt || job.createdAt)],
  ];

  els.detailRoot.innerHTML = `
    <div class="detail-card" data-testid="job-detail-card">
      <div class="section-header">
        <div>
          <h4>${escapeHtml(job.mode || job.model || 'Job')}</h4>
          <p>${escapeHtml(job.id)}</p>
        </div>
        <span class="status-chip is-${getStatusTone(job.status)}" data-testid="job-detail-status">${statusLabel(job.status)}</span>
      </div>
      <div class="detail-chip-row">
        <span class="chip chip-muted">${escapeHtml(statusLabel(job.stage || 'final state'))}</span>
        <span class="chip chip-muted">${escapeHtml(job.model || 'No model')}</span>
        <span class="chip chip-muted">${output.length} output file${output.length === 1 ? '' : 's'}</span>
      </div>
      <div class="progress" aria-label="Job progress" data-testid="job-detail-progress"><div class="progress-bar" style="width: ${progressWidth}%"></div></div>
      <div class="detail-row" data-testid="job-detail-progress-text"><span>Progress</span><span>${formatPercent(progress.percent)}</span></div>
      <div class="detail-row" data-testid="job-detail-remaining"><span>Remaining</span><span>${displayScalar(progress.remaining, 'Unknown')}</span></div>
      <div class="actions-row">
        <button class="button button-ghost button-small" data-detail-action="log" data-job-id="${escapeHtml(job.id)}" data-testid="job-detail-open-log" type="button">Open log</button>
        <button class="button button-ghost button-small" data-detail-action="output" data-job-id="${escapeHtml(job.id)}" data-testid="job-detail-open-output" type="button">Open output</button>
        <button class="button button-ghost button-small" data-detail-action="folder" data-job-id="${escapeHtml(job.id)}" data-testid="job-detail-open-folder" type="button">Open folder</button>
      </div>
    </div>

    <div class="detail-sections" data-testid="job-detail-sections">
      <section class="detail-card detail-section" data-testid="job-detail-timing-section">
        <div class="section-header">
          <div>
            <h5>Timing</h5>
            <p>Setup, render, and post-process breakdown for this job.</p>
          </div>
        </div>
        <div class="detail-grid" data-testid="job-detail-timing-grid">
          ${timing.rows.map((row) => `<div class="detail-row" data-testid="job-detail-timing-${slugify(row.label)}"><span>${escapeHtml(row.label)}</span><span class="detail-text">${escapeHtml(row.value)}</span></div>`).join('')}
        </div>
      </section>

      <section class="detail-card detail-section" data-testid="job-detail-input-section">
        <div class="section-header">
          <div>
            <h5>Input</h5>
            <p>Prompt and request parameters sent into the job.</p>
          </div>
        </div>
        <div class="detail-grid">
          ${inputRows.map(([label, value]) => `<div class="detail-row"><span>${escapeHtml(label)}</span><span class="detail-text">${escapeHtml(value)}</span></div>`).join('')}
        </div>
      </section>

      <section class="detail-card detail-section" data-testid="job-detail-output-section">
        <div class="section-header">
          <div>
            <h5>Output</h5>
            <p>Artifacts exposed by the proxy for this job.</p>
          </div>
        </div>
        <div class="output-list" data-testid="job-detail-output-list">
          ${output.length ? output.map((file) => `
            <div class="output-item">
              <div>
                <div class="output-name">${escapeHtml(file.name || 'artifact')}</div>
                <div class="output-url">${escapeHtml(file.url || file.path || 'Local file')}</div>
              </div>
              <button class="button button-ghost button-small" data-detail-action="output" data-job-id="${escapeHtml(job.id)}" data-file-name="${escapeHtml(file.name || '')}" type="button">Open</button>
            </div>
          `).join('') : '<div class="subtle">No output files are attached yet.</div>'}
        </div>
      </section>
    </div>

    <details class="subpanel" data-testid="job-detail-raw-panel">
      <summary>Raw payload</summary>
      <pre class="code-block" data-testid="job-detail-raw-payload">${escapeHtml(JSON.stringify(job, null, 2))}</pre>
    </details>

    ${job.error ? `
      <div class="detail-card" data-testid="job-detail-error-card">
        <h5>Error</h5>
        <div class="detail-row" data-testid="job-detail-error-code"><span>Code</span><span>${escapeHtml(job.error.code || 'unknown')}</span></div>
        <div class="detail-row" data-testid="job-detail-error-message"><span>Message</span><span class="detail-text">${escapeHtml(job.error.message || 'No message')}</span></div>
      </div>
    ` : ''}
  `;
}

function render() {
  syncSelections(state.snapshot);
  renderBridgeStatus(state.snapshot);
  applyViewMeta();
  renderHero(state.snapshot);
  renderSidebarActions(state.snapshot);

  if (state.view === 'dashboard') {
    renderDashboard(state.snapshot);
  } else if (state.view === 'jobs') {
    renderJobs(state.snapshot);
  } else if (state.view === 'accounts') {
    renderAccounts(state.snapshot);
  } else if (state.view === 'proxy') {
    renderProxy(state.snapshot);
  } else if (state.view === 'tunnel') {
    renderTunnel(state.snapshot);
  } else if (state.view === 'settings') {
    renderSettings(state.snapshot);
  }

  renderDetail(state.snapshot);
  highlightSelection();
}

function highlightSelection() {
  document.querySelectorAll('[data-job-id]').forEach((node) => {
    node.classList.toggle('is-selected', node.dataset.jobId === state.selectedJobId);
  });

  document.querySelectorAll('[data-account-alias]').forEach((node) => {
    node.classList.toggle('is-selected', node.dataset.accountAlias === state.selectedAccountAlias);
  });
}

function setView(view) {
  state.view = view;
  if (view !== 'settings') {
    state.formDraft = null;
  }
  document.body.dataset.view = view;
  document.body.dataset.currentView = view;
  document.querySelectorAll('.nav-item').forEach((button) => {
    button.classList.toggle('is-active', button.dataset.view === view);
  });
}

function collectSettingsForm() {
  const form = document.getElementById('settings-form');
  if (!(form instanceof HTMLFormElement)) {
    return null;
  }

  const data = new FormData(form);
  const checkboxValue = (name, fallback = false) => {
    const element = form.elements.namedItem(name);
    if (element instanceof HTMLInputElement) {
      return element.checked;
    }

    return fallback;
  };

  return {
    proxy: {
      host: String(data.get('proxy.host') || '').trim(),
      port: Number(data.get('proxy.port') || 0),
      defaultAccountAlias: String(data.get('proxy.defaultAccountAlias') || '').trim(),
      defaultParallelPerRun: Number(data.get('proxy.defaultParallelPerRun') || 0),
      maxActiveRunsGlobal: Number(data.get('proxy.maxActiveRunsGlobal') || 0),
      outputRetentionHours: Number(data.get('proxy.outputRetentionHours') || 0),
      warmSessionIdleTtlMs: Number(data.get('proxy.warmSessionIdleTtlMs') || 0),
      videoGenerationTimeoutMs: Number(data.get('proxy.videoGenerationTimeoutMs') || 0),
      headless: checkboxValue('proxy.headless', true),
      warmSessionsEnabled: checkboxValue('proxy.warmSessionsEnabled', true),
      apiToken: String(data.get('proxy.apiToken') || '').trim(),
      dataDir: String(data.get('proxy.dataDir') || '').trim(),
    },
    tunnel: {
      cloudflaredPath: String(data.get('tunnel.cloudflaredPath') || '').trim(),
      tunnelName: String(data.get('tunnel.tunnelName') || '').trim(),
      hostname: String(data.get('tunnel.hostname') || '').trim(),
      configPath: String(data.get('tunnel.configPath') || '').trim(),
      credentialsFile: String(data.get('tunnel.credentialsFile') || '').trim(),
      certPath: String(data.get('tunnel.certPath') || '').trim(),
    },
  };
}

async function saveSettings() {
  const payload = collectSettingsForm();
  if (!payload) {
    showToast('Settings unavailable', 'The settings form is not mounted.');
    return;
  }

  try {
    setBusy(true);
    const validation = await runtime.actions.validateSettings(payload);
    if (validation && validation.error) {
      showToast('Validation failed', validation.error.message || 'Fix the highlighted settings.');
      return;
    }

    const result = await runtime.actions.updateSettings(payload);
    if (result && result.error) {
      showToast('Save failed', result.error.message || 'Unable to persist settings.');
      return;
    }

    state.snapshot.settings = { ...state.snapshot.settings, ...payload };
    state.formDraft = null;
    showToast('Settings saved', 'The local runtime configuration has been updated.');
    await refresh();
  } catch (error) {
    showToast('Save failed', error?.message || 'Unexpected settings error.');
  } finally {
    setBusy(false);
  }
}

async function runAction(action, successLabel) {
  try {
    setBusy(true);
    const result = await action();
    if (result && result.error) {
      showToast(`${successLabel} failed`, result.error.message || 'The bridge returned an error.');
      return;
    }

    showToast(successLabel, runtime.hasBridge ? 'Request accepted by the desktop bridge.' : 'Demo mode only.');
    await refresh();
  } catch (error) {
    showToast(`${successLabel} failed`, error?.message || 'Unexpected error.');
  } finally {
    setBusy(false);
  }
}

async function refresh(options = {}) {
  const forceRender = Boolean(options.forceRender);
  setBusy(true);
  try {
    const next = await runtime.refresh();
    state.snapshot = next;
    syncSelections(next);
    if (preserveSettingsView(forceRender)) {
      renderBridgeStatus(state.snapshot);
      renderSidebarActions(state.snapshot);
      applyViewMeta();
      return;
    }
    render();
    queueSelectedJobDetailRefresh({ silent: true });
  } catch (error) {
    showToast('Refresh failed', error?.message || 'Unable to load the latest state.');
  } finally {
    setBusy(false);
  }
}

function bindInteractions() {
  document.addEventListener('submit', (event) => {
    const target = event.target;
    if (!(target instanceof HTMLFormElement)) {
      return;
    }

    if (target.id === 'settings-form') {
      event.preventDefault();
      void saveSettings();
    }
  });

  document.addEventListener('pointerdown', (event) => {
    const target = event.target;
    if (!(target instanceof Element)) {
      return;
    }

    const field = target.closest('.field');
    if (!field) {
      return;
    }

    const control = field.querySelector('input, textarea, select');
    if (control instanceof HTMLInputElement || control instanceof HTMLTextAreaElement || control instanceof HTMLSelectElement) {
      window.requestAnimationFrame(() => {
        control.focus({ preventScroll: true });
      });
    }
  });

  document.addEventListener('click', async (event) => {
    const target = event.target;
    if (!(target instanceof HTMLElement)) {
      return;
    }

    const settingsSaveButton = target.closest('[data-testid="settings-save-header"], [data-testid="settings-save-inline"]');
    if (settingsSaveButton) {
      event.preventDefault();
      await saveSettings();
      return;
    }

    const field = target.closest('.field');
    if (field) {
      const control = field.querySelector('input, textarea, select');
      if (control instanceof HTMLInputElement || control instanceof HTMLTextAreaElement || control instanceof HTMLSelectElement) {
        control.focus({ preventScroll: true });
      }
      return;
    }

    const viewButton = target.closest('[data-view]');
    if (viewButton) {
      setView(viewButton.dataset.view);
      render();
      return;
    }

    const filterButton = target.closest('[data-job-filter]');
    if (filterButton) {
      state.jobFilter = filterButton.dataset.jobFilter;
      render();
      queueSelectedJobDetailRefresh({ silent: true });
      return;
    }

    const jobButton = target.closest('[data-job-id]');
    if (jobButton && !target.closest('[data-detail-action]')) {
      state.selectedJobId = jobButton.dataset.jobId;
      state.selectedJobDetail = getSnapshotJobs(state.snapshot).find((job) => job.id === state.selectedJobId) || null;
      if (state.view === 'dashboard') {
        state.view = 'jobs';
      }
      render();
      queueSelectedJobDetailRefresh({ silent: true });
      return;
    }

    const accountAction = target.closest('[data-account-action]');
    if (accountAction) {
      const accountAlias = accountAction.dataset.accountAlias;
      if (accountAction.dataset.accountAction === 'auth') {
        await runAction(() => runtime.actions.addAccount({ alias: accountAlias }), 'Open auth');
        return;
      }

      if (accountAction.dataset.accountAction === 'select') {
        state.selectedAccountAlias = accountAlias;
        render();
        showToast('Account selected', `${accountAlias} is now highlighted in the console.`);
        return;
      }
    }

    const accountButton = target.closest('[data-account-alias]');
    if (accountButton && !target.closest('[data-detail-action]')) {
      state.selectedAccountAlias = accountButton.dataset.accountAlias;
      if (state.view === 'dashboard') {
        state.view = 'accounts';
      }
      render();
      return;
    }

    const actionButton = target.closest('[data-action]');
    if (actionButton) {
      const actionMap = {
        refresh: () => refresh({ forceRender: state.view === 'settings' }),
        'open-jobs': () => { setView('jobs'); render(); },
        'start-proxy': () => runAction(() => runtime.actions.startProxy(), 'Start proxy'),
        'stop-proxy': () => runAction(() => runtime.actions.stopProxy(), 'Stop proxy'),
        'start-tunnel': () => runAction(() => runtime.actions.startTunnel(), 'Start tunnel'),
        'stop-tunnel': () => runAction(() => runtime.actions.stopTunnel(), 'Stop tunnel'),
        'reset-warm-session': () => runAction(() => runtime.actions.resetWarmSession({
          reason: `desktop reset for ${state.snapshot?.settings?.proxy?.defaultAccountAlias || 'default account'}`,
        }), 'Reset warm session'),
        'setup-tunnel': () => runAction(() => runtime.actions.setupTunnel({
          tunnelName: state.snapshot?.settings?.tunnel?.tunnelName || 'grok-local-proxy',
          hostname: state.snapshot?.settings?.tunnel?.hostname || 'api.ycjgt.com',
        }), 'Setup tunnel'),
        'add-account': () => runAction(() => runtime.actions.addAccount({ alias: `account-${Date.now()}` }), 'Add account'),
        'save-settings': () => saveSettings(),
      };

      const handler = actionMap[actionButton.dataset.action];
      if (handler) {
        await handler();
      }
      return;
    }

    const detailButton = target.closest('[data-detail-action]');
    if (detailButton) {
      const detailAction = detailButton.dataset.detailAction;
      const jobId = detailButton.dataset.jobId;
      const accountAlias = detailButton.dataset.accountAlias;
      const fileName = detailButton.dataset.fileName;

      const detailMap = {
        log: () => runtime.actions.openJobLog({ jobId }),
        output: () => runtime.actions.openJobOutput({ jobId, fileName }),
        folder: () => runtime.actions.openJobFolder({ jobId }),
        auth: () => runtime.actions.addAccount({ alias: accountAlias }),
        'select-account': () => {
          state.selectedAccountAlias = accountAlias;
          if (state.snapshot?.settings?.proxy) {
            state.snapshot.settings.proxy.defaultAccountAlias = accountAlias;
          }
          render();
          showToast('Account selected', `${accountAlias} is now highlighted in the console.`);
          return Promise.resolve();
        },
      };

      const handler = detailMap[detailAction];
      if (handler) {
        await runAction(handler, detailButton.textContent.trim());
      }
    }
  });

  document.addEventListener('input', (event) => {
    const target = event.target;
    if (!(target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement)) {
      return;
    }

    if (target.closest('#settings-form')) {
      state.formDraft = collectSettingsForm();
    }
  });

  els.refreshButton.addEventListener('click', () => refresh());
}

function boot() {
  bindInteractions();
  render();
  refresh().finally(() => {
    window.setInterval(async () => {
      if (!runtime.hasBridge) {
        return;
      }

      try {
        state.snapshot = await runtime.refresh();
        syncSelections(state.snapshot);
        if (preserveSettingsView()) {
          renderBridgeStatus(state.snapshot);
          renderSidebarActions(state.snapshot);
          applyViewMeta();
          return;
        }
        render();
        queueSelectedJobDetailRefresh({ silent: true });
      } catch {
        // keep quiet
      }
    }, 5000);
  });
}

boot();

/* Disabled duplicate renderer block. The authoritative implementation lives above.
blockedField(name, label, value, type = 'text') {
  return `
    <div class="field">
      <label for="${name}">${label}</label>
      <input id="${name}" name="${name}" type="${type}" value="${escapeHtml(String(value ?? ''))}" autocomplete="off" data-testid="settings-${slugify(name)}" />
    </div>
  `;
}

blockedRenderSettings(snapshot) {
  const proxy = snapshot.settings?.proxy || {};
  const tunnel = snapshot.settings?.tunnel || {};
  els.panelTools.innerHTML = '';

  els.viewRoot.innerHTML = `
    <section class="section settings-shell" data-testid="settings-view">
      <form id="settings-form" class="settings-form-shell" data-testid="settings-form">
        <div class="settings-save-bar" data-testid="settings-save-bar">
          <div>
            <div class="section-label">Ready to save</div>
            <div class="settings-save-copy">Saved values stay local to this machine and apply to the next proxy or tunnel lifecycle action.</div>
          </div>
          <button class="button button-primary" data-action="save-settings" data-testid="settings-save-inline" type="button">Save changes</button>
        </div>
        <div class="setting-group" data-testid="settings-proxy-group">
          <div class="section-header">
            <div><h4>Proxy runtime</h4><p>Host, concurrency, retention, and token values for the local API process.</p></div>
          </div>
          <div class="field-grid" data-testid="settings-proxy-fields">
            ${field('proxy.host', 'Host', proxy.host || '127.0.0.1')}
            ${field('proxy.port', 'Port', proxy.port ?? 8787, 'number')}
            ${field('proxy.defaultAccountAlias', 'Default account', proxy.defaultAccountAlias || '')}
            ${field('proxy.defaultParallelPerRun', 'Parallel per run', proxy.defaultParallelPerRun ?? 2, 'number')}
            ${field('proxy.maxActiveRunsGlobal', 'Max active runs', proxy.maxActiveRunsGlobal ?? 1, 'number')}
            ${field('proxy.outputRetentionHours', 'Output retention (hours)', proxy.outputRetentionHours ?? 24, 'number')}
            ${field('proxy.apiToken', 'Bearer token', proxy.apiToken || '', 'password')}
            ${field('proxy.dataDir', 'Data dir', proxy.dataDir || 'api-data')}
          </div>
        </div>
        <div class="setting-group" data-testid="settings-tunnel-group">
          <div class="section-header">
            <div><h4>Tunnel settings</h4><p>Cloudflare path, hostname, config, and credential references.</p></div>
          </div>
          <div class="field-grid" data-testid="settings-tunnel-fields">
            ${field('tunnel.cloudflaredPath', 'Cloudflared path', tunnel.cloudflaredPath || '')}
            ${field('tunnel.tunnelName', 'Tunnel name', tunnel.tunnelName || '')}
            ${field('tunnel.hostname', 'Hostname', tunnel.hostname || 'api.ycjgt.com')}
            ${field('tunnel.configPath', 'Config path', tunnel.configPath || '')}
            ${field('tunnel.credentialsFile', 'Credentials file', tunnel.credentialsFile || '')}
            ${field('tunnel.certPath', 'Cert path', tunnel.certPath || '')}
          </div>
        </div>
        <details class="subpanel" data-testid="settings-env-preview-panel">
          <summary>Raw env preview</summary>
          <pre class="code-block" data-testid="settings-env-preview">${escapeHtml(JSON.stringify({
            GROK_BATCH_API_HOST: proxy.host || '127.0.0.1',
            GROK_BATCH_API_PORT: String(proxy.port ?? 8787),
            GROK_BATCH_API_DEFAULT_ACCOUNT: proxy.defaultAccountAlias || '',
            GROK_BATCH_API_DEFAULT_PARALLEL: String(proxy.defaultParallelPerRun ?? 2),
            GROK_BATCH_API_MAX_ACTIVE_RUNS: String(proxy.maxActiveRunsGlobal ?? 1),
            GROK_BATCH_API_OUTPUT_RETENTION_HOURS: String(proxy.outputRetentionHours ?? 24),
            GROK_BATCH_API_TOKENS: proxy.apiToken || '',
            GROK_BATCH_API_DATA_DIR: proxy.dataDir || 'api-data',
          }, null, 2))}</pre>
        </details>
      </form>
    </section>
  `;
}

function renderEmptyDetail(title, message) {
  els.detailRoot.innerHTML = `
    <div class="empty-state" data-testid="detail-empty-state">
      <div class="empty-illustration">[]</div>
      <div>
        <h4>${escapeHtml(title)}</h4>
        <p>${escapeHtml(message)}</p>
      </div>
    </div>
  `;
}

blockedRenderDetail(snapshot) {
  const job = getSelectedJob(snapshot);
  const account = getSelectedAccount(snapshot);

  if (state.view === 'settings' || state.view === 'proxy' || state.view === 'tunnel') {
    renderEmptyDetail('Focus mode', 'This view uses the full workspace so the controls stay readable and in bounds.');
    return;
  }

  if (state.view === 'accounts') {
    if (!account) {
      renderEmptyDetail('No accounts yet', 'Add a Grok profile to inspect its local status and timestamps.');
      return;
    }

    state.selectedAccountAlias = account.alias;
    els.detailRoot.innerHTML = `
      <div class="detail-card" data-testid="account-detail-card">
        <h4>${escapeHtml(account.alias)}</h4>
        <div class="detail-grid">
          <div class="detail-row" data-testid="account-detail-status"><span>Status</span><span>${escapeHtml(account.status || 'ready')}</span></div>
          <div class="detail-row" data-testid="account-detail-created"><span>Created</span><span>${formatTimestamp(account.createdAt)}</span></div>
          <div class="detail-row" data-testid="account-detail-last-used"><span>Last used</span><span>${formatRelativeTime(account.lastUsed)}</span></div>
        </div>
        <div class="job-footer">
          <button class="button button-ghost button-small" data-detail-action="auth" data-account-alias="${escapeHtml(account.alias)}" data-testid="account-detail-open-auth" type="button">Open auth window</button>
          <button class="button button-primary button-small" data-detail-action="select-account" data-account-alias="${escapeHtml(account.alias)}" data-testid="account-detail-select" type="button">Use as default</button>
        </div>
      </div>
    `;
    return;
  }

  if (!job) {
    renderEmptyDetail(state.view === 'jobs' ? 'No jobs yet' : 'No selection yet', state.view === 'jobs' ? 'The real queue is currently empty. New jobs will appear here as soon as the proxy receives them.' : 'Choose a job or account to inspect more detail here.');
    return;
  }

  const input = job.input || {};
  const progress = job.progress || {};
  const output = Array.isArray(job.files) && job.files.length ? job.files : (job.output || []);
  const progressWidth = progress.percent == null ? 14 : Math.max(0, Math.min(100, progress.percent));
  const inputRows = [
    ['Prompt', formatScalar(input.prompt)],
    ['Ratio', formatScalar(input.ratio)],
    ['Duration', input.duration ? `${input.duration}s` : 'Not set'],
    ['Quality', formatScalar(input.quality)],
    ['Image URL', formatScalar(input.image_url)],
    ['Created', formatTimestamp(job.createdAt)],
    ['Updated', formatTimestamp(job.updatedAt || job.createdAt)],
  ];

  els.detailRoot.innerHTML = `
    <div class="detail-card" data-testid="job-detail-card">
      <div class="section-header">
        <div><h4>${escapeHtml(job.mode || job.model || 'Job')}</h4><p>${escapeHtml(job.id)}</p></div>
        <span class="status-chip is-${getStatusTone(job.status)}" data-testid="job-detail-status">${statusLabel(job.status)}</span>
      </div>
      <div class="detail-chip-row">
        <span class="chip chip-muted">${escapeHtml(statusLabel(job.stage || 'final state'))}</span>
        <span class="chip chip-muted">${escapeHtml(job.model || 'No model')}</span>
        <span class="chip chip-muted">${output.length} output file${output.length === 1 ? '' : 's'}</span>
      </div>
      <div class="progress" aria-label="Job progress" data-testid="job-detail-progress"><div class="progress-bar" style="width: ${progressWidth}%"></div></div>
      <div class="detail-row" data-testid="job-detail-progress-text"><span>Progress</span><span>${formatPercent(progress.percent)}</span></div>
      <div class="detail-row" data-testid="job-detail-remaining"><span>Remaining</span><span>${formatScalar(progress.remaining, 'Unknown')}</span></div>
      <div class="actions-row">
        <button class="button button-ghost button-small" data-detail-action="log" data-job-id="${escapeHtml(job.id)}" data-testid="job-detail-open-log" type="button">Open log</button>
        <button class="button button-ghost button-small" data-detail-action="output" data-job-id="${escapeHtml(job.id)}" data-testid="job-detail-open-output" type="button">Open output</button>
        <button class="button button-ghost button-small" data-detail-action="folder" data-job-id="${escapeHtml(job.id)}" data-testid="job-detail-open-folder" type="button">Open folder</button>
      </div>
    </div>

    <div class="detail-sections job-detail-sections" data-testid="job-detail-sections">
      <section class="detail-card detail-section" data-testid="job-detail-input-section">
        <div class="section-header"><div><h5>Input</h5><p>Prompt and request parameters sent into the job.</p></div></div>
        <div class="detail-grid">${inputRows.map(([label, value]) => `<div class="detail-row"><span>${escapeHtml(label)}</span><span class="detail-text">${escapeHtml(value)}</span></div>`).join('')}</div>
      </section>
      <section class="detail-card detail-section" data-testid="job-detail-output-section">
        <div class="section-header"><div><h5>Output</h5><p>Artifacts exposed by the proxy for this job.</p></div></div>
        <div class="output-list" data-testid="job-detail-output-list">
          ${output.length ? output.map((file) => `
            <div class="output-item">
              <div>
                <div class="output-name">${escapeHtml(file.name || 'artifact')}</div>
                <div class="output-url">${escapeHtml(file.url || file.path || 'Local file')}</div>
              </div>
              <button class="button button-ghost button-small" data-disabled-detail-action="output-file" data-job-id="${escapeHtml(job.id)}" data-file-name="${escapeHtml(file.name || '')}" type="button">Open</button>
            </div>
          `).join('') : '<div class="subtle">No output files are attached yet.</div>'}
        </div>
      </section>
    </div>

    <details class="subpanel" data-testid="job-detail-raw-panel">
      <summary>Raw payload</summary>
      <pre class="code-block" data-testid="job-detail-raw-payload">${escapeHtml(JSON.stringify(job, null, 2))}</pre>
    </details>
    ${job.error ? `<div class="detail-card" data-testid="job-detail-error-card"><h5>Error</h5><div class="detail-row" data-testid="job-detail-error-code"><span>Code</span><span>${escapeHtml(job.error.code || 'unknown')}</span></div><div class="detail-row" data-testid="job-detail-error-message"><span>Message</span><span class="detail-text">${escapeHtml(job.error.message || 'No message')}</span></div></div>` : ''}
  `;
}

function render() {
  syncSelections(state.snapshot);
  renderBridgeStatus(state.snapshot);
  applyViewMeta();
  renderHero(state.snapshot);
  renderSidebarActions(state.snapshot);

  if (state.view === 'dashboard') {
    renderDashboard(state.snapshot);
  } else if (state.view === 'jobs') {
    renderJobs(state.snapshot);
  } else if (state.view === 'accounts') {
    renderAccounts(state.snapshot);
  } else if (state.view === 'proxy') {
    renderProxy(state.snapshot);
  } else if (state.view === 'tunnel') {
    renderTunnel(state.snapshot);
  } else if (state.view === 'settings') {
    renderSettings(state.snapshot);
  }

  renderDetail(state.snapshot);
  highlightSelection();
}

function highlightSelection() {
  document.querySelectorAll('[data-job-id]').forEach((node) => {
    node.classList.toggle('is-selected', node.dataset.jobId === state.selectedJobId);
  });
  document.querySelectorAll('[data-account-alias]').forEach((node) => {
    node.classList.toggle('is-selected', node.dataset.accountAlias === state.selectedAccountAlias);
  });
}

function setView(view) {
  state.view = view;
  document.body.dataset.currentView = view;
  document.querySelectorAll('.nav-item').forEach((button) => {
    button.classList.toggle('is-active', button.dataset.view === view);
  });
}

function collectSettingsForm() {
  const form = document.getElementById('settings-form');
  if (!(form instanceof HTMLFormElement)) {
    return null;
  }

  const data = new FormData(form);
  return {
    proxy: {
      host: String(data.get('proxy.host') || '').trim(),
      port: Number(data.get('proxy.port') || 0),
      defaultAccountAlias: String(data.get('proxy.defaultAccountAlias') || '').trim(),
      defaultParallelPerRun: Number(data.get('proxy.defaultParallelPerRun') || 0),
      maxActiveRunsGlobal: Number(data.get('proxy.maxActiveRunsGlobal') || 0),
      outputRetentionHours: Number(data.get('proxy.outputRetentionHours') || 0),
      apiToken: String(data.get('proxy.apiToken') || '').trim(),
      dataDir: String(data.get('proxy.dataDir') || '').trim(),
    },
    tunnel: {
      cloudflaredPath: String(data.get('tunnel.cloudflaredPath') || '').trim(),
      tunnelName: String(data.get('tunnel.tunnelName') || '').trim(),
      hostname: String(data.get('tunnel.hostname') || '').trim(),
      configPath: String(data.get('tunnel.configPath') || '').trim(),
      credentialsFile: String(data.get('tunnel.credentialsFile') || '').trim(),
      certPath: String(data.get('tunnel.certPath') || '').trim(),
    },
  };
}

async function saveSettings() {
  const payload = collectSettingsForm();
  if (!payload) {
    showToast('Settings unavailable', 'The settings form is not mounted.');
    return;
  }

  try {
    setBusy(true);
    const validation = await runtime.actions.validateSettings(payload);
    if (validation && validation.error) {
      showToast('Validation failed', validation.error.message || 'Fix the highlighted settings.');
      return;
    }
    const result = await runtime.actions.updateSettings(payload);
    if (result && result.error) {
      showToast('Save failed', result.error.message || 'Unable to persist settings.');
      return;
    }
    state.snapshot.settings = { ...state.snapshot.settings, ...payload };
    state.formDraft = null;
    showToast('Settings saved', 'The local runtime configuration has been updated.');
    await refresh();
  } catch (error) {
    showToast('Save failed', error?.message || 'Unexpected settings error.');
  } finally {
    setBusy(false);
  }
}

async function runAction(action, successLabel) {
  try {
    setBusy(true);
    const result = await action();
    if (result && result.error) {
      showToast(`${successLabel} failed`, result.error.message || 'The bridge returned an error.');
      return;
    }
    showToast(successLabel, runtime.hasBridge ? 'Request accepted by the desktop bridge.' : 'Demo mode only.');
    await refresh();
  } catch (error) {
    showToast(`${successLabel} failed`, error?.message || 'Unexpected error.');
  } finally {
    setBusy(false);
  }
}

async function refresh() {
  setBusy(true);
  try {
    const next = await runtime.refresh();
    state.snapshot = next;
    syncSelections(next);
    render();
  } catch (error) {
    showToast('Refresh failed', error?.message || 'Unable to load the latest state.');
  } finally {
    setBusy(false);
  }
}

blockedBindInteractions() {
  document.addEventListener('click', async (event) => {
    const target = event.target;
    if (!(target instanceof HTMLElement)) {
      return;
    }

    const viewButton = target.closest('[data-view]');
    if (viewButton) {
      setView(viewButton.dataset.view);
      render();
      return;
    }

    const filterButton = target.closest('[data-job-filter]');
    if (filterButton) {
      state.jobFilter = filterButton.dataset.jobFilter;
      const visibleJobs = filterJobsForView(getSnapshotJobs(state.snapshot), state.jobFilter);
      if (!visibleJobs.some((job) => job.id === state.selectedJobId)) {
        state.selectedJobId = visibleJobs[0]?.id || null;
      }
      render();
      return;
    }

    const jobButton = target.closest('[data-job-id]');
    if (jobButton && !target.closest('[data-detail-action]')) {
      state.selectedJobId = jobButton.dataset.jobId;
      if (state.view === 'dashboard') {
        state.view = 'jobs';
      }
      render();
      return;
    }

    const accountAction = target.closest('[data-account-action]');
    if (accountAction) {
      const accountAlias = accountAction.dataset.accountAlias;
      if (accountAction.dataset.accountAction === 'auth') {
        await runAction(() => runtime.actions.addAccount({ alias: accountAlias }), 'Open auth');
        return;
      }
      if (accountAction.dataset.accountAction === 'select') {
        state.selectedAccountAlias = accountAlias;
        render();
        showToast('Account selected', `${accountAlias} is now highlighted in the console.`);
        return;
      }
    }

    const accountButton = target.closest('[data-account-alias]');
    if (accountButton && !target.closest('[data-detail-action]')) {
      state.selectedAccountAlias = accountButton.dataset.accountAlias;
      if (state.view === 'dashboard') {
        state.view = 'accounts';
      }
      render();
      return;
    }

    const actionButton = target.closest('[data-action]');
    if (actionButton) {
      const actionMap = {
        refresh: () => refresh(),
        'open-jobs': () => { setView('jobs'); render(); },
        'start-proxy': () => runAction(() => runtime.actions.startProxy(), 'Start proxy'),
        'stop-proxy': () => runAction(() => runtime.actions.stopProxy(), 'Stop proxy'),
        'start-tunnel': () => runAction(() => runtime.actions.startTunnel(), 'Start tunnel'),
        'stop-tunnel': () => runAction(() => runtime.actions.stopTunnel(), 'Stop tunnel'),
        'setup-tunnel': () => runAction(() => runtime.actions.setupTunnel({
          tunnelName: state.snapshot?.settings?.tunnel?.tunnelName || 'grok-local-proxy',
          hostname: state.snapshot?.settings?.tunnel?.hostname || 'api.ycjgt.com',
        }), 'Setup tunnel'),
        'add-account': () => runAction(() => runtime.actions.addAccount({ alias: `account-${Date.now()}` }), 'Add account'),
        'save-settings': () => saveSettings(),
      };
      const handler = actionMap[actionButton.dataset.action];
      if (handler) {
        await handler();
      }
      return;
    }

    const detailButton = target.closest('[data-detail-action]');
    if (detailButton) {
      const detailAction = detailButton.dataset.detailAction;
      const jobId = detailButton.dataset.jobId;
      const accountAlias = detailButton.dataset.accountAlias;
      const fileName = detailButton.dataset.fileName;
      const detailMap = {
        log: () => runtime.actions.openJobLog({ jobId }),
        output: () => runtime.actions.openJobOutput({ jobId, fileName }),
        'output-file': () => runtime.actions.openJobOutput({ jobId, fileName }),
        folder: () => runtime.actions.openJobFolder({ jobId }),
        auth: () => runtime.actions.addAccount({ alias: accountAlias }),
        'select-account': () => {
          state.selectedAccountAlias = accountAlias;
          if (state.snapshot?.settings?.proxy) {
            state.snapshot.settings.proxy.defaultAccountAlias = accountAlias;
          }
          render();
          showToast('Account selected', `${accountAlias} is now highlighted in the console.`);
          return Promise.resolve();
        },
      };
      const handler = detailMap[detailAction];
      if (handler) {
        await runAction(handler, detailButton.textContent.trim());
      }
    }
  });

  document.addEventListener('input', (event) => {
    const target = event.target;
    if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) {
      if (target.closest('#settings-form')) {
        state.formDraft = collectSettingsForm();
      }
    }
  });

  els.refreshButton.addEventListener('click', () => refresh());
}

function boot() {
  bindInteractions();
  render();
  refresh().finally(() => {
    window.setInterval(async () => {
      if (!runtime.hasBridge) {
        return;
      }
      try {
        state.snapshot = await runtime.refresh();
        syncSelections(state.snapshot);
        render();
      } catch {
        // keep quiet
      }
    }, 5000);
  });
}

boot();
*/
