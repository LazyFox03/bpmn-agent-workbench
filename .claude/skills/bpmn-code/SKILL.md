---
name: bpmn-code
description: Write and debug the code embedded in BPMN diagrams of this repository — script tasks, gateway conditions, service task bindings, process variables, BPMN errors, timers, multi-instance loops. Use when a .bpmn file needs logic, a condition evaluates wrongly, a script task hangs, or a process must exchange data with services. Covers the default `node` profile (JavaScript on bpmn-engine) and points to the Camunda 8 (FEEL / Zeebe) variant.
---

# Code inside BPMN diagrams

Check the profile first: `npm run bpmn -- check <file>` prints it. This page is the `node`
profile (default). For diagrams with the `zeebe` namespace read
[references/camunda8.md](references/camunda8.md) instead.

## The data model

- A process instance has **variables**: a flat object. Scripts and conditions read them as
  `environment.variables.<name>`.
- **Results become variables.** An object returned by a service, passed to `next(null, {…})`
  by a script, or submitted for a user task / message is merged into the variables. Any
  other value (number, string, array) is stored under the id of the activity.
- Variables set inside a sub-process or a called process are visible to the caller.
- Document inputs in `<bpmn:documentation>` of the process ("Input: order { items, customerId }").
- Name variables by meaning in camelCase (`orderTotal`, `creditScore`); booleans as
  statements (`orderValid`). Do not reuse one name for two meanings.

## Script tasks

```xml
<bpmn:scriptTask id="Task_CalculateOffer" name="Calculate offer" scriptFormat="javascript">
  <bpmn:script><![CDATA[
const { amount, creditScore } = environment.variables;
const rate = creditScore >= 750 ? 4.5 : 7.9;
next(null, { offer: { amount, rate } });
]]></bpmn:script>
</bpmn:scriptTask>
```

The contract (the checker enforces the first four):

1. Always `scriptFormat="javascript"`; write the body inside `<![CDATA[ … ]]>`
   (`layout` / `format` keep all code in CDATA, so `<`, `>` and `&` are never a problem).
2. The script is a plain script, not a function body: no top-level `return`, no `await`.
3. **Finish every path with `next()`** — `next(null, { result })` on success,
   `next(error)` on failure. A script that does not call `next` hangs the process.
4. The sandbox contains only `environment` (`variables`, `services`), `content`, `next`
   and JavaScript built-ins. No `console`, `require`, `import`, `process`, `fetch`,
   `setInterval`. Anything else belongs in a service.
5. Return results through `next(null, {…})` rather than mutating `environment.variables`;
   never replace `environment.variables` itself.
6. Pure and deterministic: no dates "now", no randomness, no I/O. Pass such values in as
   variables or get them from a service. That is what makes the script testable.
7. Defend against missing input at the start of the script and produce a clear result
   (`{ orderValid: false, rejectionReason: 'order has no items' }`) instead of throwing.
8. Keep scripts under ~25 lines. Longer logic → a service function with its own unit tests.

Raise a BPMN error (caught by an error boundary event with that `errorCode`):

```js
const error = new Error('stock missing');
error.code = 'Err_StockMissing';
next(error);
```

## Conditions on sequence flows

Two forms, nothing else:

```xml
<!-- 1. "is this variable truthy" / call a service: a ${…} path expression -->
<bpmn:conditionExpression xsi:type="bpmn:tFormalExpression">${environment.variables.orderValid}</bpmn:conditionExpression>

<!-- 2. everything else: a script that calls next(null, <boolean>) -->
<bpmn:conditionExpression xsi:type="bpmn:tFormalExpression" language="javascript"><![CDATA[next(null, environment.variables.amount > 1000 && environment.variables.region === 'EU');]]></bpmn:conditionExpression>
```

`${…}` resolves property paths and service calls only. **Operators inside `${…}`
(`>`, `==`, `!`, `&&`, `+`) silently evaluate to `undefined`**, so the branch is never
taken. The checker rejects them; use form 2.

Rules for decisions:

- Prefer computing a named boolean / enum in the task before the gateway and testing that
  (`orderValid`, `riskLevel`), so the gateway reads like its label.
- Exactly one branch is the `default` and has no condition. Make it the branch that is
  safe when data is missing.
- Make the conditions of one gateway mutually exclusive; never rely on evaluation order.

## Service tasks

```xml
<bpmn:serviceTask id="Task_ChargePayment" name="Charge payment" implementation="${environment.services.chargePayment}" />
```

The binding is a name. The function is supplied when the engine starts (tests: mocks).

```js
// async (variables, context) => result
async function chargePayment(variables, context) {
  // variables: snapshot of the process variables; context: { id, name, index, service }
  const payment = await gateway.charge(variables.order.customerId, variables.orderTotal);
  if (payment.declined) throw bpmnError('Err_PaymentDeclined', payment.reason);
  return { paymentId: payment.id };          // merged into the variables
}
```

- Send tasks and business rule tasks are bound the same way.
- A thrown `bpmnError(code, message)` goes to the matching error boundary event; the
  handling path finds `{ code, message, source }` in `environment.variables.lastError`.
  Any other throw fails the instance (a technical fault: let it fail, do not model it).
- One service = one business capability, named verb-first (`chargePayment`). List the
  services a diagram needs with `npm run bpmn -- describe <file>`.

## User tasks, messages, timers

- A user task waits until it is completed with a result object; the result is merged into
  the variables (`{ approved: true }` → `environment.variables.approved`). State in the
  process documentation which fields each user task must deliver.
- A message catch event / receive task waits for its message; the payload is merged too.
- Timers use ISO 8601 (`PT15M`, `P2D`). A dynamic duration is a path expression:
  `${environment.variables.reminderDelay}`. Durations are calendar time: "two working
  days" has no native form — model `P2D` and state the assumption, or let a service
  compute the due date from a business calendar and pass it in as a variable.
- A call activity can only start a process of the **same file** (in its own pool, with
  `isExecutable="false"`). A process that several diagrams share cannot be executed from
  a separate file locally: say so, and keep the shared part as a service or copy it.

## Multi-instance

```xml
<bpmn:multiInstanceLoopCharacteristics isSequential="true">
  <bpmn:loopCardinality xsi:type="bpmn:tFormalExpression">${environment.variables.order.items.length}</bpmn:loopCardinality>
</bpmn:multiInstanceLoopCharacteristics>
```

The service gets `context.index` (0-based) and picks its item:
`variables.order.items[context.index]`. All results arrive as an array in the variable
named like the task id (`environment.variables.Task_ReserveItem`).

## Trying it out

```bash
npm run bpmn -- run <file> --vars '{"order":{"items":[{"price":10,"quantity":2}]}}'
npm run bpmn -- run <file> --vars '{...}' --service chargePayment='{"paymentId":"p1"}' \
    --do 'complete:Task_PackItems={"packedBy":"kim"}' --do timer:BoundaryEvent_PackingOverdue
npm run bpmn -- run <file> --fail chargePayment=Err_PaymentDeclined     # service raises a BPMN error
npm run bpmn -- run <file> --service-each checkQuality='[{"ok":true},{"ok":false}]'   # one answer per instance of a multi-instance task
npm run bpmn -- run <file> --do 'message:Msg_LoanApplication={"amount":1000}' --auto
```

It prints the path taken, what the process waits for, the variables and the failure, if
any. Unlisted services are stubbed to return `{}`. `--do` steps run in the given order;
`--auto` afterwards completes every waiting user task and delivers every awaited
message with `{}` until only timers (or nothing) wait — handy for a first smoke run.
A process with a message start event begins `waiting` on that event: start it with
`--do 'message:<Msg name>={...}'`. Then pin the behaviour down in
scenario tests (skill `bpmn-test`).

## When something is wrong

| Symptom | Usual cause |
| --- | --- |
| run ends with `state: failed` and "x is not defined" | script uses something outside the sandbox or a misspelled variable |
| "process did not settle" | a script path without `next()`, or a service mock that never resolves |
| the default branch is always taken | operator inside `${…}`, or the variable is produced under another name (see `variables:` in the run output) |
| variable is `undefined` after a service | the service returned a non-object, so the value sits under the task id |
| error not caught by the boundary event | `errorCode` of the `bpmn:error` differs from the thrown `code` |
| XML parse error near a script | code not wrapped in CDATA |
