import test from 'node:test';
import assert from 'node:assert/strict';

import { startProcess, bpmnFile } from '../../tools/testing.mjs';

const file = bpmnFile(import.meta.url);

async function submit(variables) {
  const registered = [];
  const run = await startProcess(file, {
    variables: { employee: 'kim', ...variables },
    services: {
      registerLeave: async vars => {
        registered.push({ employee: vars.employee, days: vars.days });
        return { leaveId: 'L-1' };
      }
    }
  });
  await run.complete('Task_SubmitRequest');
  return { run, registered };
}

test('approved request is registered by HR', async () => {
  const { run, registered } = await submit({ days: 5, remainingDays: 12 });
  assert.deepEqual(run.waiting.map(w => w.id), [ 'Task_ReviewRequest' ]);

  await run.complete('Task_ReviewRequest', { approved: true });

  assert.equal(run.state, 'completed');
  assert.deepEqual(run.endEvents, [ 'EndEvent_LeaveRegistered' ]);
  assert.deepEqual(registered, [ { employee: 'kim', days: 5 } ]);
  assert.equal(run.variables.leaveId, 'L-1');
});

test('manager rejects the request', async () => {
  const { run, registered } = await submit({ days: 5, remainingDays: 12 });
  await run.complete('Task_ReviewRequest', { approved: false });

  assert.deepEqual(run.endEvents, [ 'EndEvent_RequestRejected' ]);
  assert.deepEqual(registered, []);
});

test('request beyond the remaining balance never reaches the manager', async () => {
  const { run } = await submit({ days: 15, remainingDays: 12 });

  assert.equal(run.state, 'completed');
  assert.deepEqual(run.endEvents, [ 'EndEvent_RequestDeclined' ]);
  assert.ok(!run.path.includes('Task_ReviewRequest'));
});

// --- boundaries of the balance rule ---------------------------------------------------

test('balance: one day and exactly the remaining balance are allowed, zero days are not', async () => {
  const oneDay = await submit({ days: 1, remainingDays: 12 });
  assert.deepEqual(oneDay.run.waiting.map(w => w.id), [ 'Task_ReviewRequest' ]);
  oneDay.run.stop();

  const wholeBalance = await submit({ days: 12, remainingDays: 12 });
  assert.deepEqual(wholeBalance.run.waiting.map(w => w.id), [ 'Task_ReviewRequest' ]);
  wholeBalance.run.stop();

  const noDays = await submit({ days: 0, remainingDays: 12 });
  assert.deepEqual(noDays.run.endEvents, [ 'EndEvent_RequestDeclined' ]);
});
