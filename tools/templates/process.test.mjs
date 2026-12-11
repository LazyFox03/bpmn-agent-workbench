import test from 'node:test';
import assert from 'node:assert/strict';

import { startProcess, bpmnFile } from '../../tools/testing.mjs';

const file = bpmnFile(import.meta.url);

test('happy path', async () => {
  const run = await startProcess(file, { variables: {} });

  assert.equal(run.state, 'completed');
  assert.deepEqual(run.endEvents, [ 'EndEvent_Finished' ]);
  assert.equal(run.variables.done, true);
});
