---
name: bpmn-test
description: Write and run scenario tests for BPMN processes in this repository — execute a .bpmn file step by step with mocked services, virtual timers, user task completion and messages, assert the path, end event and variables, and reach full element coverage. Use after creating or changing a diagram, when `npm test` reports uncovered elements, or to reproduce and pin down wrong process behaviour.
---

# Scenario tests for BPMN processes

Every executable diagram (`node` profile) has `processes/<id>/<id>.test.mjs` next to it.
A scenario starts an instance, drives it through its wait states and asserts the outcome.
`npm test` runs all scenarios and fails when a flow node or sequence flow was never
visited.

```bash
npm test                 # all processes + coverage report
npm test -- loan         # only tests whose path contains "loan"
npm run bpmn -- test --json                  # machine-readable result (CI)
npm run bpmn -- mutate <file>                # do the tests check the decisions?
npm run bpmn -- run <file> --vars '{...}'    # explore a run interactively first
```

## Shape of a test file

```js
import test from 'node:test';
import assert from 'node:assert/strict';

import { startProcess, bpmnError, bpmnFile } from '../../tools/testing.mjs';

const file = bpmnFile(import.meta.url);          // the .bpmn next to this test

function services(overrides = {}) {              // one place for the default mocks
  return {
    chargePayment: async variables => ({ paymentId: `pay-${variables.orderTotal}` }),
    notifyCustomer: async () => ({ customerNotified: true }),
    ...overrides
  };
}

test('declined payment rejects the order', async () => {
  const run = await startProcess(file, {
    variables: { order: { customerId: 'C-1', items: [ { price: 20, quantity: 1 } ] } },
    services: services({
      chargePayment: async () => { throw bpmnError('Err_PaymentDeclined'); }
    })
  });

  assert.equal(run.state, 'completed');
  assert.deepEqual(run.endEvents, [ 'EndEvent_OrderRejected' ]);
  assert.ok(run.passed('Task_ChargePayment', 'BoundaryEvent_PaymentDeclined', 'Task_NotifyRejection'));
  assert.ok(!run.path.includes('Task_PackItems'));
});
```

## API

`startProcess(file, { variables, services })` runs until the instance completes, fails or
waits, and returns a `run`:

| Member | Meaning |
| --- | --- |
| `run.state` | `'completed'`, `'waiting'`, `'failed'` (unhandled error, see `run.error`) or `'stuck'` (tokens left, nothing to wait for) |
| `run.path` | ids of flow nodes in the order entered; boundary events appear when they fire |
| `run.passed(a, b, c)` | did the run go through these ids in this order (gaps allowed) |
| `run.flows` | ids of sequence flows taken |
| `run.endEvents` | end events of the process reached so far |
| `run.variables` | snapshot of the process variables |
| `run.waiting` | `[{ id, kind, name }]`, kind: `userTask`, `manualTask`, `message`, `signal`, `timer` |
| `run.serviceCalls` | `[{ service, task, variables }]` in call order |
| `await run.complete(taskId, result)` | complete a user / manual task; `result` is merged into the variables |
| `await run.sendMessage(target, payload)` | deliver a message; target = element id, message id or message name |
| `await run.sendSignal(target, payload)` | same for signals |
| `await run.fireTimer(eventId)` | let a timer event elapse (timers never fire on their own) |
| `run.stop()` | call at the end of a test that leaves the instance waiting |

Wait states to expect:

- A process with a **message start event** comes back `waiting` on that event; nothing has
  run yet. Start it with `await run.sendMessage('Msg_ReturnRequest', { …payload })`
  (the payload becomes the initial variables).
- A waiting task with a **timer boundary event** shows up as two entries in
  `run.waiting`: the task (`userTask` / `message`) and the timer (`timer`, id of the
  boundary event). Completing the task removes both; firing an interrupting timer too.
- Parallel **multi-instance** user tasks appear once per instance; call `complete` once
  per instance.

Service mocks are `async (variables, context) => result`. Throw `bpmnError('Err_Code')`
to trigger an error boundary event; throw anything else to simulate a technical fault
(`run.state === 'failed'`). A service used by the diagram but not mocked fails the run
with a message naming it.

## What to test

Derive scenarios from the **requirements**, then use coverage to find what you missed —
not the other way round. A test that only mirrors the diagram proves nothing.

1. The happy path, asserting the business result (variables, services called), not just
   the end event.
2. One scenario per decision outcome, including the default branch and boundary values
   of each condition (`amount` exactly at the limit, empty list, missing field).
3. One per exception path: each error boundary event, each timer (interrupting: the task
   is gone; non-interrupting: the task is still in `run.waiting`).
4. Loops: once around and out.
5. Parallel blocks: completion in both orders when user tasks are involved.
6. Negative assertions where it matters: "nothing is charged for a rejected order"
   (`run.serviceCalls`), "the manager never sees it" (`!run.path.includes(…)`).

Assert on ids and data, never on labels. Keep input data minimal and realistic; put the
default order / application in a constant at the top of the file.

## Reading the coverage report

```
element coverage (flow nodes + sequence flows visited by scenario tests)
  FAIL  processes/order-fulfillment/order-fulfillment.bpmn  94% (36/38)
        not covered: BoundaryEvent_PaymentDeclined, Flow_PaymentDeclinedToRejectionMerge
```

For each id decide: is there a real scenario that reaches it? Write that scenario. If
no input can reach the element, the model is wrong (dead branch, impossible condition):
fix the model rather than the test. Never lower the threshold or delete elements to get
to 100 %.

## Coverage is not proof: mutation testing

Coverage says an element was *visited*. It does not say anybody checked what a condition
decides: change `>=` to `>` and coverage is still 100 %. After coverage is complete run

```bash
npm run bpmn -- mutate processes/<id>/<id>.bpmn
```

It changes one operator, boolean or constant in a script or condition at a time and
re-runs this diagram's tests against the changed copy:

```
processes/leave-request/leave-request.bpmn: 1 of 4 code changes were caught by the tests
  NOT CAUGHT  Task_CheckBalance  [boundary]
      was:  next(null, { balanceSufficient: days > 0 && days <= remainingDays });
      now:  next(null, { balanceSufficient: days > 0 && days < remainingDays });
```

Each "NOT CAUGHT" names a behaviour no scenario pins down — here: nobody tests a request
for exactly the remaining balance. Add that scenario (one assertion per boundary: the
value on the edge and its neighbour). A change that truly cannot alter behaviour for any
input is "equivalent": leave it and say so in your report. Give assertions a message
when the value alone does not explain itself:
`assert.equal(run.variables.fee, 500, 'minimum fee applies at a price of 5000')`.

## Limits of the local runtime (say so in reports when relevant)

- It is lenient about split/join mismatches: a parallel join after an exclusive split
  does not deadlock locally. `check` catches that statically (`model/gateway-mismatch`).
- Event-based gateways, event sub-processes and complex gateways are not executable.
- Timers are virtual: durations are not measured, you decide when one fires.
- `camunda8` diagrams are not executed at all.

## Debugging a failing scenario

1. Print `run.state`, `run.path`, `run.waiting`, `run.variables`, `run.error`.
2. Re-run the same input with `npm run bpmn -- run <file> --vars '…' --do …` to see the
   path in one line.
3. The path stops at a gateway's default branch → inspect the variable the condition
   reads (name, type) — see the symptom table in skill `bpmn-code`.
4. A wrong expectation in the test and a wrong model look the same. Go back to the
   requirement before changing either.
