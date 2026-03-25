import test from 'node:test';
import assert from 'node:assert/strict';
import { createAdmissionController } from '../../src/api/admission.js';

test('admission rejects when account already active', async () => {
  const gate = createAdmissionController({ maxActiveRunsGlobal: 2 });
  const release = await gate.acquire('acct-a');

  await assert.rejects(
    () => gate.acquire('acct-a'),
    (error) => {
      assert.equal(error.name, 'BusyError');
      assert.equal(error.code, 'ACCOUNT_BUSY');
      assert.equal(error.statusCode, 409);
      assert.match(error.message, /account.*busy/i);
      return true;
    },
  );

  await release();
});

test('admission rejects when global capacity is reached', async () => {
  const gate = createAdmissionController({ maxActiveRunsGlobal: 1 });
  const release = await gate.acquire('acct-a');

  await assert.rejects(
    () => gate.acquire('acct-b'),
    (error) => {
      assert.equal(error.name, 'BusyError');
      assert.equal(error.code, 'GLOBAL_CAPACITY_REACHED');
      assert.equal(error.statusCode, 409);
      assert.match(error.message, /global.*busy/i);
      return true;
    },
  );

  await release();
});

test('admission release allows a later run on the same account', async () => {
  const gate = createAdmissionController({ maxActiveRunsGlobal: 1 });
  const releaseFirst = await gate.acquire('acct-a');

  await releaseFirst();

  const releaseSecond = await gate.acquire('acct-a');
  await releaseSecond();

  assert.deepEqual(gate.snapshot(), {
    activeAccounts: [],
    activeRuns: 0,
    maxActiveRunsGlobal: 1,
  });
});
