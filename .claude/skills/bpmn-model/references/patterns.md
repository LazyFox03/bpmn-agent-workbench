# Patterns

Each pattern is a fragment to adapt: rename ids and labels to the domain. All fragments
pass the checker and run on the local runtime. Element syntax: [elements.md](elements.md).

## Decision with a prepared result

The task produces the data, the gateway only routes on it.

```xml
<bpmn:scriptTask id="Task_ValidateOrder" name="Validate order" scriptFormat="javascript">
  <bpmn:script><![CDATA[
const items = (environment.variables.order || {}).items || [];
next(null, { orderValid: items.length > 0 });
]]></bpmn:script>
</bpmn:scriptTask>
<bpmn:exclusiveGateway id="Gateway_OrderValid" name="Order valid?" default="Flow_OrderInvalid" />
<bpmn:sequenceFlow id="Flow_ValidateOrderToOrderValid" sourceRef="Task_ValidateOrder" targetRef="Gateway_OrderValid" />
<bpmn:sequenceFlow id="Flow_OrderValid" name="Yes" sourceRef="Gateway_OrderValid" targetRef="Task_ChargePayment">
  <bpmn:conditionExpression xsi:type="bpmn:tFormalExpression">${environment.variables.orderValid}</bpmn:conditionExpression>
</bpmn:sequenceFlow>
<bpmn:sequenceFlow id="Flow_OrderInvalid" name="No" sourceRef="Gateway_OrderValid" targetRef="Task_NotifyRejection" />
```

## Approval with rework loop

Review → approved? → yes: continue / needs changes: rework and review again / no: reject.
The loop re-enters through a merge gateway placed before the review.

```xml
<bpmn:exclusiveGateway id="Gateway_ReviewMerge" />
<bpmn:userTask id="Task_ReviewDocument" name="Review document" />
<bpmn:exclusiveGateway id="Gateway_DocumentApproved" name="Document approved?" default="Flow_DocumentRejected" />
<bpmn:userTask id="Task_ReviseDocument" name="Revise document" />

<bpmn:sequenceFlow id="Flow_ReviewMergeToReviewDocument" sourceRef="Gateway_ReviewMerge" targetRef="Task_ReviewDocument" />
<bpmn:sequenceFlow id="Flow_ReviewDocumentToDocumentApproved" sourceRef="Task_ReviewDocument" targetRef="Gateway_DocumentApproved" />
<bpmn:sequenceFlow id="Flow_DocumentApproved" name="Yes" sourceRef="Gateway_DocumentApproved" targetRef="Task_PublishDocument">
  <bpmn:conditionExpression xsi:type="bpmn:tFormalExpression" language="javascript"><![CDATA[next(null, environment.variables.decision === 'approve');]]></bpmn:conditionExpression>
</bpmn:sequenceFlow>
<bpmn:sequenceFlow id="Flow_DocumentNeedsChanges" name="Needs changes" sourceRef="Gateway_DocumentApproved" targetRef="Task_ReviseDocument">
  <bpmn:conditionExpression xsi:type="bpmn:tFormalExpression" language="javascript"><![CDATA[next(null, environment.variables.decision === 'revise');]]></bpmn:conditionExpression>
</bpmn:sequenceFlow>
<bpmn:sequenceFlow id="Flow_DocumentRejected" name="No" sourceRef="Gateway_DocumentApproved" targetRef="EndEvent_DocumentRejected" />
<bpmn:sequenceFlow id="Flow_ReviseDocumentToReviewMerge" sourceRef="Task_ReviseDocument" targetRef="Gateway_ReviewMerge" />
```

The user task is completed with `{ decision: 'approve' | 'revise' | 'reject' }`.

## Step that can fail in a known way

```xml
<bpmn:serviceTask id="Task_ChargePayment" name="Charge payment" implementation="${environment.services.chargePayment}" />
<bpmn:boundaryEvent id="BoundaryEvent_PaymentDeclined" name="Payment declined" attachedToRef="Task_ChargePayment">
  <bpmn:errorEventDefinition errorRef="Error_PaymentDeclined" />
</bpmn:boundaryEvent>
<bpmn:sequenceFlow id="Flow_PaymentDeclinedToNotifyRejection" sourceRef="BoundaryEvent_PaymentDeclined" targetRef="Task_NotifyRejection" />
<!-- after </bpmn:process> -->
<bpmn:error id="Error_PaymentDeclined" name="Payment declined" errorCode="Err_PaymentDeclined" />
```

The service raises it with `throw bpmnError('Err_PaymentDeclined')`; a script with
`const e = new Error('…'); e.code = 'Err_PaymentDeclined'; next(e);`. Errors without a
matching boundary event fail the process instance — that is right for technical faults.

## Timeout: give up waiting

Interrupting timer on the waiting task; the timeout path has its own outcome.

```xml
<bpmn:receiveTask id="Task_AwaitPayment" name="Await payment" messageRef="Message_PaymentReceived" />
<bpmn:boundaryEvent id="BoundaryEvent_PaymentOverdue" name="14 days" attachedToRef="Task_AwaitPayment">
  <bpmn:timerEventDefinition>
    <bpmn:timeDuration xsi:type="bpmn:tFormalExpression">P14D</bpmn:timeDuration>
  </bpmn:timerEventDefinition>
</bpmn:boundaryEvent>
<bpmn:sequenceFlow id="Flow_PaymentOverdueToCancelOrder" sourceRef="BoundaryEvent_PaymentOverdue" targetRef="Task_CancelOrder" />
```

## Reminder / escalation while work continues

Same shape with `cancelActivity="false"`; the reminder path ends in its own end event and
never rejoins the main flow.

```xml
<bpmn:boundaryEvent id="BoundaryEvent_PackingOverdue" name="2 days" cancelActivity="false" attachedToRef="Task_PackItems">
  <bpmn:timerEventDefinition>
    <bpmn:timeDuration xsi:type="bpmn:tFormalExpression">P2D</bpmn:timeDuration>
  </bpmn:timerEventDefinition>
</bpmn:boundaryEvent>
<bpmn:serviceTask id="Task_RemindWarehouse" name="Remind warehouse" implementation="${environment.services.remindWarehouse}" />
<bpmn:endEvent id="EndEvent_WarehouseReminded" name="Warehouse reminded" />
```

## Parallel work

```xml
<bpmn:parallelGateway id="Gateway_FulfillmentSplit" />
<bpmn:parallelGateway id="Gateway_FulfillmentJoin" />
<bpmn:sequenceFlow id="Flow_SplitToPackItems" sourceRef="Gateway_FulfillmentSplit" targetRef="Task_PackItems" />
<bpmn:sequenceFlow id="Flow_SplitToCreateInvoice" sourceRef="Gateway_FulfillmentSplit" targetRef="Task_CreateInvoice" />
<bpmn:sequenceFlow id="Flow_PackItemsToJoin" sourceRef="Task_PackItems" targetRef="Gateway_FulfillmentJoin" />
<bpmn:sequenceFlow id="Flow_CreateInvoiceToJoin" sourceRef="Task_CreateInvoice" targetRef="Gateway_FulfillmentJoin" />
```

Only parallelise steps that are independent: neither needs the other's result, and a
failure in one does not make the other pointless. Otherwise sequence them.

## Failure inside a phase aborts the phase

Wrap the phase in a sub-process; an error end event inside, an error boundary event
outside. Everything still running inside is cancelled.

```xml
<bpmn:subProcess id="SubProcess_ReserveStock" name="Stock reservation">
  <!-- … -->
  <bpmn:endEvent id="EndEvent_StockMissing" name="Stock missing">
    <bpmn:errorEventDefinition errorRef="Error_StockMissing" />
  </bpmn:endEvent>
</bpmn:subProcess>
<bpmn:boundaryEvent id="BoundaryEvent_StockMissing" name="Stock missing" attachedToRef="SubProcess_ReserveStock">
  <bpmn:errorEventDefinition errorRef="Error_StockMissing" />
</bpmn:boundaryEvent>
```

## Same step for every item of a list

Multi-instance marker on the task (or on a sub-process when several steps repeat).
See [elements.md](elements.md#sub-process-call-activity-multi-instance). The service
receives `context.index`; results arrive as an array in the variable named like the task.

## Talking to another party

Inside the process: a message start / catch event or receive task to wait, a send task
(service binding) to send. Around it: a black-box pool per party and a message flow per
exchange. See the `loan-application` example for a complete collaboration.
