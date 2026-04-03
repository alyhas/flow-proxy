import test from 'node:test';
import assert from 'node:assert/strict';
import { createAdmissionController } from '../../src/api/admission.js';

test('admission allows multiple runs on the same account until global capacity is reached', async () => {
  const gate = createAdmissionController({ maxActiveRunsGlobal: 2 });
  const releaseFirst = await gate.acquire('acct-a');
  const releaseSecond = await gate.acquire('acct-a');

  assert.deepEqual(gate.snapshot(), {
    activeAccounts: ['acct-a'],
    activeRuns: 2,
    maxActiveRunsGlobal: 2,
  });

  await releaseFirst();
  await releaseSecond();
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
