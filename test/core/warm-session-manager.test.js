import test from 'node:test';
import assert from 'node:assert/strict';

async function loadWarmSessionManagerModule() {
  try {
    return await import('../../src/core/warm-session-manager.js');
  } catch (error) {
    if (error.code === 'ERR_MODULE_NOT_FOUND') {
      return {};
    }

    throw error;
  }
}

function createSessionHarness({ alias }) {
  const calls = [];
  let closed = false;
  let resetHealthy = true;

  return {
    alias,
    calls,
    get closed() {
      return closed;
    },
    set resetHealthy(value) {
      resetHealthy = value;
    },
    async initialize() {
      calls.push(['initialize']);
    },
    async configureJob(payload) {
      calls.push(['configureJob', payload.jobId]);
    },
    async isReusable() {
      calls.push(['isReusable']);
      return !closed;
    },
    async resetForReuse(reason) {
      calls.push(['resetForReuse', reason]);
      return resetHealthy;
    },
    async close() {
      calls.push(['close']);
      closed = true;
    },
  };
}

function createSiblingCapableSessionHarness({ alias }) {
  const session = createSessionHarness({ alias });

  session.createSiblingSession = async ({ jobId }) => {
    session.calls.push(['createSiblingSession', jobId]);
    const sibling = createSessionHarness({ alias });
    sibling.calls.push(['createdAsSibling', jobId]);
    return sibling;
  };

  return session;
}

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((promiseResolve, promiseReject) => {
    resolve = promiseResolve;
    reject = promiseReject;
  });

  return { promise, resolve, reject };
}

test('warm session manager reuses a session for the same account and resets it on release', async () => {
  const { createWarmSessionManager } = await loadWarmSessionManagerModule();

  assert.equal(typeof createWarmSessionManager, 'function', 'createWarmSessionManager should be exported');

  const created = [];
  const manager = createWarmSessionManager({
    enabled: true,
    idleTtlMs: 60_000,
    now: () => Date.now(),
    createSession: async ({ accountAlias }) => {
      const session = createSessionHarness({ alias: accountAlias });
      created.push(session);
      return session;
    },
  });

  const first = await manager.acquire({
    accountAlias: 'demo',
    jobId: 'job-1',
    downloadDir: 'D:/tmp/job-1',
  });
  await first.release({ reason: 'completed' });

  const second = await manager.acquire({
    accountAlias: 'demo',
    jobId: 'job-2',
    downloadDir: 'D:/tmp/job-2',
  });

  assert.equal(created.length, 1);
  assert.equal(second.session, first.session);
  assert.deepEqual(created[0].calls, [
    ['initialize'],
    ['configureJob', 'job-1'],
    ['resetForReuse', 'completed'],
    ['isReusable'],
    ['configureJob', 'job-2'],
  ]);
});

test('warm session manager creates a second session when the same account already has one in use', async () => {
  const { createWarmSessionManager } = await loadWarmSessionManagerModule();

  const created = [];
  const manager = createWarmSessionManager({
    enabled: true,
    idleTtlMs: 60_000,
    now: () => Date.now(),
    createSession: async ({ accountAlias }) => {
      const session = createSessionHarness({ alias: accountAlias });
      created.push(session);
      return session;
    },
  });

  const first = await manager.acquire({
    accountAlias: 'demo',
    jobId: 'job-1',
    downloadDir: 'D:/tmp/job-1',
  });

  const second = await manager.acquire({
    accountAlias: 'demo',
    jobId: 'job-2',
    downloadDir: 'D:/tmp/job-2',
  });

  assert.equal(created.length, 2);
  assert.notEqual(first.session, second.session);
  assert.equal(manager.getStatus().sessions.length, 2);
  assert.equal(manager.getStatus().sessions.every((entry) => entry.accountAlias === 'demo'), true);

  await first.release({ reason: 'completed' });
  await second.release({ reason: 'completed' });
});

test('warm session manager creates a sibling session from the first account session when that session is already in use', async () => {
  const { createWarmSessionManager } = await loadWarmSessionManagerModule();

  const created = [];
  const siblings = [];
  const manager = createWarmSessionManager({
    enabled: true,
    idleTtlMs: 60_000,
    now: () => Date.now(),
    createSession: async ({ accountAlias }) => {
      const session = createSessionHarness({ alias: accountAlias });
      session.createSiblingSession = async (payload) => {
        const sibling = createSessionHarness({ alias: accountAlias });
        siblings.push(sibling);
        sibling.calls.push(['createSiblingSession', payload.jobId]);
        return sibling;
      };
      created.push(session);
      return session;
    },
  });

  const first = await manager.acquire({
    accountAlias: 'demo',
    jobId: 'job-1',
    downloadDir: 'D:/tmp/job-1',
  });

  const second = await manager.acquire({
    accountAlias: 'demo',
    jobId: 'job-2',
    downloadDir: 'D:/tmp/job-2',
  });

  assert.equal(created.length, 1);
  assert.equal(siblings.length, 1);
  assert.notEqual(first.session, second.session);
  assert.equal(manager.getStatus().sessions.length, 2);

  await first.release({ reason: 'completed' });
  await second.release({ reason: 'completed' });
});

test('warm session manager prefers a sibling session from an in-use account context before creating a new root session', async () => {
  const { createWarmSessionManager } = await loadWarmSessionManagerModule();

  const created = [];
  const manager = createWarmSessionManager({
    enabled: true,
    idleTtlMs: 60_000,
    now: () => Date.now(),
    createSession: async ({ accountAlias }) => {
      const session = createSiblingCapableSessionHarness({ alias: accountAlias });
      created.push(session);
      return session;
    },
  });

  const first = await manager.acquire({
    accountAlias: 'demo',
    jobId: 'job-1',
    downloadDir: 'D:/tmp/job-1',
  });

  const second = await manager.acquire({
    accountAlias: 'demo',
    jobId: 'job-2',
    downloadDir: 'D:/tmp/job-2',
  });

  assert.equal(created.length, 1);
  assert.notEqual(first.session, second.session);
  assert.deepEqual(created[0].calls, [
    ['initialize'],
    ['configureJob', 'job-1'],
    ['isReusable'],
    ['createSiblingSession', 'job-2'],
  ]);

  await first.release({ reason: 'completed' });
  await second.release({ reason: 'completed' });
});

test('warm session manager waits for an in-flight root session creation before attaching a sibling session', async () => {
  const { createWarmSessionManager } = await loadWarmSessionManagerModule();

  const created = [];
  const initGate = createDeferred();
  const manager = createWarmSessionManager({
    enabled: true,
    idleTtlMs: 60_000,
    now: () => Date.now(),
    createSession: async ({ accountAlias }) => {
      const session = createSiblingCapableSessionHarness({ alias: accountAlias });
      const originalInitialize = session.initialize;
      session.initialize = async () => {
        await initGate.promise;
        await originalInitialize.call(session);
      };
      created.push(session);
      return session;
    },
  });

  const firstAcquire = manager.acquire({
    accountAlias: 'demo',
    jobId: 'job-1',
    downloadDir: 'D:/tmp/job-1',
  });

  const secondAcquire = manager.acquire({
    accountAlias: 'demo',
    jobId: 'job-2',
    downloadDir: 'D:/tmp/job-2',
  });

  initGate.resolve();

  const first = await firstAcquire;
  const second = await secondAcquire;

  assert.equal(created.length, 1);
  assert.notEqual(first.session, second.session);
  assert.deepEqual(created[0].calls, [
    ['initialize'],
    ['configureJob', 'job-1'],
    ['isReusable'],
    ['createSiblingSession', 'job-2'],
  ]);

  await first.release({ reason: 'completed' });
  await second.release({ reason: 'completed' });
});

test('warm session manager evicts sessions whose reset fails', async () => {
  const { createWarmSessionManager } = await loadWarmSessionManagerModule();

  const created = [];
  const manager = createWarmSessionManager({
    enabled: true,
    idleTtlMs: 60_000,
    now: () => Date.now(),
    createSession: async ({ accountAlias }) => {
      const session = createSessionHarness({ alias: accountAlias });
      created.push(session);
      return session;
    },
  });

  const first = await manager.acquire({
    accountAlias: 'demo',
    jobId: 'job-1',
    downloadDir: 'D:/tmp/job-1',
  });
  created[0].resetHealthy = false;
  await first.release({ reason: 'failed' });

  const second = await manager.acquire({
    accountAlias: 'demo',
    jobId: 'job-2',
    downloadDir: 'D:/tmp/job-2',
  });

  assert.equal(created.length, 2);
  assert.notEqual(second.session, first.session);
  assert.equal(created[0].closed, true);
});

test('warm session manager evicts idle sessions', async () => {
  const { createWarmSessionManager } = await loadWarmSessionManagerModule();

  let now = 0;
  const created = [];
  const manager = createWarmSessionManager({
    enabled: true,
    idleTtlMs: 1000,
    now: () => now,
    createSession: async ({ accountAlias }) => {
      const session = createSessionHarness({ alias: accountAlias });
      created.push(session);
      return session;
    },
  });

  const handle = await manager.acquire({
    accountAlias: 'demo',
    jobId: 'job-1',
    downloadDir: 'D:/tmp/job-1',
  });
  await handle.release({ reason: 'completed' });

  now = 1500;
  await manager.evictIdleSessions();

  assert.equal(created[0].closed, true);
  assert.equal(manager.getStatus().sessions.length, 0);
});
