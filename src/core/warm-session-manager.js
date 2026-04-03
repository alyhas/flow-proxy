function createNow(now) {
  return typeof now === 'function' ? now : () => Date.now();
}

export function createWarmSessionManager({
  enabled = true,
  idleTtlMs = 30 * 60 * 1000,
  now = Date.now,
  createSession,
} = {}) {
  if (typeof createSession !== 'function') {
    throw new Error('createSession is required');
  }

  const entries = new Map();
  const pendingRootCreations = new Map();
  const accountLocks = new Map();
  const currentTime = createNow(now);

  function getEntries(accountAlias) {
    const accountEntries = entries.get(accountAlias);
    return Array.isArray(accountEntries) ? accountEntries : [];
  }

  function rememberEntry(entry) {
    const accountEntries = getEntries(entry.accountAlias);
    accountEntries.push(entry);
    entries.set(entry.accountAlias, accountEntries);
  }

  async function ensureEntryReady(entry) {
    if (!entry?.readyPromise) {
      return entry;
    }

    await entry.readyPromise;
    return entry;
  }

  async function destroyEntry(entry, reason = 'recycled') {
    if (!entry) {
      return false;
    }

    const accountEntries = getEntries(entry.accountAlias);
    const nextEntries = accountEntries.filter((candidate) => candidate !== entry);

    if (nextEntries.length > 0) {
      entries.set(entry.accountAlias, nextEntries);
    } else {
      entries.delete(entry.accountAlias);
    }

    entry.lastResetReason = reason;
    await entry.session.close?.().catch(() => {});
    return true;
  }

  async function destroyEntries(accountAlias, reason = 'recycled') {
    const accountEntries = [...getEntries(accountAlias)];
    if (accountEntries.length === 0) {
      return false;
    }

    await Promise.all(accountEntries.map((entry) => destroyEntry(entry, reason)));
    return true;
  }

  async function evictIdleSessions() {
    const cutoff = currentTime() - idleTtlMs;
    const idleEntries = [];

    for (const accountEntries of entries.values()) {
      for (const entry of accountEntries) {
        if (!entry.inUse && entry.lastUsedAt <= cutoff) {
          idleEntries.push(entry);
        }
      }
    }

    await Promise.all(idleEntries.map((entry) => destroyEntry(entry, 'idle_timeout')));
  }

  async function createFreshEntry(payload) {
    const session = await createSession(payload);
    const entry = {
      accountAlias: payload.accountAlias,
      createdAt: new Date(currentTime()).toISOString(),
      lastUsedAt: currentTime(),
      lastResetReason: 'created',
      lastJobId: payload.jobId ?? null,
      inUse: false,
      initializing: true,
      readyPromise: null,
      session,
    };
    rememberEntry(entry);

    entry.readyPromise = (async () => {
      await session.initialize?.();
      entry.initializing = false;
      return entry;
    })();

    try {
      await entry.readyPromise;
    } catch (error) {
      await destroyEntry(entry, 'initialization_failed');
      throw error;
    }

    return entry;
  }

  async function waitForPendingRootCreation(accountAlias) {
    const pending = pendingRootCreations.get(accountAlias);
    if (!pending) {
      return;
    }

    await pending.catch(() => {});
  }

  async function createRootEntry(payload) {
    const { accountAlias } = payload;
    let resolvePending;
    const pending = new Promise((resolve) => {
      resolvePending = resolve;
    });

    pendingRootCreations.set(accountAlias, pending);

    try {
      const session = await createSession(payload);
      await session.initialize?.();
      const entry = {
        accountAlias,
        createdAt: new Date(currentTime()).toISOString(),
        lastUsedAt: currentTime(),
        lastResetReason: 'created',
        lastJobId: payload.jobId ?? null,
        inUse: false,
        session,
      };
      rememberEntry(entry);
      return entry;
    } finally {
      if (pendingRootCreations.get(accountAlias) === pending) {
        pendingRootCreations.delete(accountAlias);
      }
      resolvePending?.();
    }
  }

  async function withAccountLock(accountAlias, callback) {
    const previous = accountLocks.get(accountAlias) || Promise.resolve();
    let releaseLock;
    const lock = new Promise((resolve) => {
      releaseLock = resolve;
    });

    accountLocks.set(accountAlias, lock);
    await previous.catch(() => {});

    try {
      return await callback();
    } finally {
      if (accountLocks.get(accountAlias) === lock) {
        accountLocks.delete(accountAlias);
      }
      releaseLock?.();
    }
  }

  async function createOrReuseEntry(payload) {
    const { accountAlias } = payload;
    let entry = null;
    let siblingSource = null;

    await waitForPendingRootCreation(accountAlias);

    for (const candidate of getEntries(accountAlias)) {
      const reusable = await candidate.session.isReusable?.().catch(() => false);
      if (!reusable) {
        await destroyEntry(candidate, 'unhealthy');
        continue;
      }

      if (candidate.inUse) {
        if (!siblingSource && typeof candidate.session.createSiblingSession === 'function') {
          siblingSource = candidate;
        }
        continue;
      }

      entry = candidate;
      break;
    }

    if (!entry) {
      if (siblingSource && typeof siblingSource.session.createSiblingSession === 'function') {
        const session = await siblingSource.session.createSiblingSession(payload);
        entry = {
          accountAlias,
          createdAt: new Date(currentTime()).toISOString(),
          lastUsedAt: currentTime(),
          lastResetReason: 'created',
          lastJobId: payload.jobId ?? null,
          inUse: false,
          session,
        };
        rememberEntry(entry);
      } else {
        entry = await createRootEntry(payload);
      }
    }

    if (typeof entry.session.configureJob === 'function') {
      await entry.session.configureJob(payload);
    }

    entry.inUse = true;
    entry.lastUsedAt = currentTime();
    entry.lastJobId = payload.jobId ?? entry.lastJobId;

    return entry;
  }

  return {
    async acquire(payload) {
      if (!enabled) {
        const session = await createSession(payload);
        await session.initialize?.();
        if (typeof session.configureJob === 'function') {
          await session.configureJob(payload);
        }

        return {
          session,
          reused: false,
          async release({ reason = 'completed' } = {}) {
            await session.resetForReuse?.(reason).catch(() => {});
            await session.close?.().catch(() => {});
          },
        };
      }

      const entry = await withAccountLock(payload.accountAlias, async () => {
        await evictIdleSessions();
        return createOrReuseEntry(payload);
      });

      return {
        session: entry.session,
        reused: entry.lastResetReason !== 'created',
        async release({ reason = 'completed', discard = false } = {}) {
          entry.inUse = false;
          entry.lastUsedAt = currentTime();
          entry.lastResetReason = reason;

          if (discard) {
            await destroyEntry(entry, reason);
            return;
          }

          const resetOk = await entry.session.resetForReuse?.(reason).catch(() => false);
          if (!resetOk) {
            await destroyEntry(entry, reason);
          }
        },
      };
    },

    async evictIdleSessions() {
      await evictIdleSessions();
    },

    getStatus() {
      return {
        enabled,
        idleTtlMs,
        sessions: [...entries.values()].flatMap((accountEntries) => accountEntries.map((entry) => ({
          accountAlias: entry.accountAlias,
          inUse: entry.inUse,
          createdAt: entry.createdAt,
          lastUsedAt: new Date(entry.lastUsedAt).toISOString(),
          lastResetReason: entry.lastResetReason,
          lastJobId: entry.lastJobId,
          headless: entry.session?.headless ?? null,
          status: entry.inUse ? 'busy' : 'ready',
        }))),
      };
    },

    async resetSession(accountAlias, reason = 'manual_reset') {
      await destroyEntries(accountAlias, reason);
      return this.getStatus();
    },

    async closeAll(reason = 'shutdown') {
      const aliases = [...entries.keys()];
      await Promise.all(aliases.map((accountAlias) => destroyEntries(accountAlias, reason)));
    },
  };
}

export default createWarmSessionManager;
