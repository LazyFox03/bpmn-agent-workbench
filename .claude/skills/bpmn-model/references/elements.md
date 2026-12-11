# BPMN 2.0 XML cheat sheet

Copy these snippets. Attribute order is free; ids follow `<Prefix>_<PascalCase>`.
Everything here is verified against the checker and the local runtime (`node` profile).

## File skeleton

```xml
<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL"
                  xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
                  id="Definitions_OrderFulfillment" targetNamespace="http://bpmn.io/schema/bpmn">
  <bpmn:process id="order-fulfillment" name="Order fulfillment" isExecutable="true">
    <bpmn:documentation>What the process achieves and which variables it expects.</bpmn:documentation>
    <!-- flow nodes, then sequence flows -->
  </bpmn:process>
  <!-- declarations: bpmn:message, bpmn:error, bpmn:signal -->
</bpmn:definitions>
```

## Events

```xml
<bpmn:startEvent id="StartEvent_OrderReceived" name="Order received" />

<!-- started by a message -->
<bpmn:startEvent id="StartEvent_ApplicationReceived" name="Application received">
  <bpmn:messageEventDefinition messageRef="Message_LoanApplication" />
</bpmn:startEvent>

<bpmn:endEvent id="EndEvent_OrderFulfilled" name="Order fulfilled" />

<!-- ends this path with a BPMN error (caught by a boundary event on the enclosing sub-process) -->
<bpmn:endEvent id="EndEvent_StockMissing" name="Stock missing">
  <bpmn:errorEventDefinition errorRef="Error_StockMissing" />
</bpmn:endEvent>

<!-- ends the whole process instance immediately, cancelling parallel branches -->
<bpmn:endEvent id="EndEvent_OrderCancelled" name="Order cancelled">
  <bpmn:terminateEventDefinition />
</bpmn:endEvent>

<!-- wait for a message -->
<bpmn:intermediateCatchEvent id="Event_PaymentReceived" name="Payment received">
  <bpmn:messageEventDefinition messageRef="Message_PaymentReceived" />
</bpmn:intermediateCatchEvent>

<!-- wait for a duration -->
<bpmn:intermediateCatchEvent id="Event_CoolingOffPassed" name="14 days passed">
  <bpmn:timerEventDefinition>
    <bpmn:timeDuration xsi:type="bpmn:tFormalExpression">P14D</bpmn:timeDuration>
  </bpmn:timerEventDefinition>
</bpmn:intermediateCatchEvent>
```

Declarations go after `</bpmn:process>`:

```xml
<bpmn:message id="Message_LoanApplication" name="Msg_LoanApplication" />
<bpmn:error id="Error_PaymentDeclined" name="Payment declined" errorCode="Err_PaymentDeclined" />
<bpmn:signal id="Signal_PricesUpdated" name="Sig_PricesUpdated" />
```

## Boundary events (attached to an activity)

```xml
<!-- the step failed in an expected way: interrupting error -->
<bpmn:boundaryEvent id="BoundaryEvent_PaymentDeclined" name="Payment declined" attachedToRef="Task_ChargePayment">
  <bpmn:errorEventDefinition errorRef="Error_PaymentDeclined" />
</bpmn:boundaryEvent>

<!-- the step takes too long: interrupting timeout (cancels the task) -->
<bpmn:boundaryEvent id="BoundaryEvent_ReviewTimedOut" name="5 days" attachedToRef="Task_ReviewRequest">
  <bpmn:timerEventDefinition>
    <bpmn:timeDuration xsi:type="bpmn:tFormalExpression">P5D</bpmn:timeDuration>
  </bpmn:timerEventDefinition>
</bpmn:boundaryEvent>

<!-- reminder while the task stays open: non-interrupting -->
<bpmn:boundaryEvent id="BoundaryEvent_PackingOverdue" name="2 days" cancelActivity="false" attachedToRef="Task_PackItems">
  <bpmn:timerEventDefinition>
    <bpmn:timeDuration xsi:type="bpmn:tFormalExpression">P2D</bpmn:timeDuration>
  </bpmn:timerEventDefinition>
</bpmn:boundaryEvent>
```

A boundary event needs exactly one outgoing sequence flow and has no incoming one.
Durations are ISO 8601: `PT30S`, `PT15M`, `PT2H`, `P3D`, `P1W`.

## Tasks

```xml
<bpmn:userTask id="Task_ReviewRequest" name="Review leave request" />
<bpmn:manualTask id="Task_HandOverParcel" name="Hand over parcel" />

<!-- code inside the diagram -->
<bpmn:scriptTask id="Task_CalculateTotal" name="Calculate total" scriptFormat="javascript">
  <bpmn:script><![CDATA[
const items = environment.variables.order.items;
next(null, { orderTotal: items.reduce((sum, item) => sum + item.price * item.quantity, 0) });
]]></bpmn:script>
</bpmn:scriptTask>

<!-- code outside the diagram, bound by name -->
<bpmn:serviceTask id="Task_ChargePayment" name="Charge payment" implementation="${environment.services.chargePayment}" />
<bpmn:sendTask id="Task_SendOffer" name="Send offer" implementation="${environment.services.sendOffer}" />
<bpmn:businessRuleTask id="Task_DetermineDiscount" name="Determine discount" implementation="${environment.services.determineDiscount}" />

<bpmn:receiveTask id="Task_AwaitConfirmation" name="Await confirmation" messageRef="Message_Confirmation" />
```

Script and service contracts: skill `bpmn-code`.

## Gateways and conditions

```xml
<bpmn:exclusiveGateway id="Gateway_OrderValid" name="Order valid?" default="Flow_OrderInvalid" />

<!-- happy path first -->
<bpmn:sequenceFlow id="Flow_OrderValid" name="Yes" sourceRef="Gateway_OrderValid" targetRef="Task_ChargePayment">
  <bpmn:conditionExpression xsi:type="bpmn:tFormalExpression">${environment.variables.orderValid}</bpmn:conditionExpression>
</bpmn:sequenceFlow>
<bpmn:sequenceFlow id="Flow_OrderInvalid" name="No" sourceRef="Gateway_OrderValid" targetRef="Task_NotifyRejection" />

<!-- anything beyond "is this variable truthy" is a script condition -->
<bpmn:sequenceFlow id="Flow_RiskLow" name="Low" sourceRef="Gateway_RiskLevel" targetRef="Task_CalculateOffer">
  <bpmn:conditionExpression xsi:type="bpmn:tFormalExpression" language="javascript"><![CDATA[next(null, environment.variables.creditScore >= 650);]]></bpmn:conditionExpression>
</bpmn:sequenceFlow>

<bpmn:exclusiveGateway id="Gateway_RejectionMerge" />              <!-- merge: unnamed -->
<bpmn:parallelGateway id="Gateway_FulfillmentSplit" />             <!-- all branches -->
<bpmn:parallelGateway id="Gateway_FulfillmentJoin" />              <!-- waits for all -->
<bpmn:inclusiveGateway id="Gateway_ChannelsNeeded" name="Which channels?" default="Flow_NoChannel" />
```

Inclusive gateways (one or more branches) are hard to read and produce a checker
warning; prefer exclusive or parallel gateways and justify an inclusive one in your report.

Event-based gateways, complex gateways and event sub-processes are not executable in the
`node` profile; the checker rejects them and suggests the replacement.

## Sub-process, call activity, multi-instance

```xml
<bpmn:subProcess id="SubProcess_ShipParcel" name="Parcel shipment">
  <bpmn:startEvent id="StartEvent_ShipmentStarted" name="Shipment started" />
  <bpmn:serviceTask id="Task_BookShipment" name="Book shipment" implementation="${environment.services.bookShipment}" />
  <bpmn:endEvent id="EndEvent_ShipmentBooked" name="Shipment booked" />
  <bpmn:sequenceFlow id="Flow_ShipmentStartedToBookShipment" sourceRef="StartEvent_ShipmentStarted" targetRef="Task_BookShipment" />
  <bpmn:sequenceFlow id="Flow_BookShipmentToShipmentBooked" sourceRef="Task_BookShipment" targetRef="EndEvent_ShipmentBooked" />
</bpmn:subProcess>

<!-- another process of the same file: give it its own pool (participant) and
     isExecutable="false", otherwise it would also start on its own -->
<bpmn:callActivity id="CallActivity_CheckIdentity" name="Identity check" calledElement="identity-check" />

<!-- once per item; results are collected into the variable named like the task id -->
<bpmn:serviceTask id="Task_ReserveItem" name="Reserve item" implementation="${environment.services.reserveItem}">
  <bpmn:multiInstanceLoopCharacteristics isSequential="true">
    <bpmn:loopCardinality xsi:type="bpmn:tFormalExpression">${environment.variables.order.items.length}</bpmn:loopCardinality>
  </bpmn:multiInstanceLoopCharacteristics>
</bpmn:serviceTask>
```

Sequence flows never cross a sub-process border: connect to the sub-process itself.

## Collaboration: pools, lanes, message flows

```xml
<bpmn:collaboration id="Collaboration_LoanApplication">
  <bpmn:participant id="Participant_Customer" name="Customer" />                       <!-- black box -->
  <bpmn:participant id="Participant_Bank" name="Loan application" processRef="loan-application" />
  <bpmn:messageFlow id="MessageFlow_Application" name="Application" sourceRef="Participant_Customer" targetRef="StartEvent_ApplicationReceived" />
  <bpmn:messageFlow id="MessageFlow_Offer" name="Offer" sourceRef="Task_SendOffer" targetRef="Participant_Customer" />
</bpmn:collaboration>
```

The collaboration goes before the process. Message flows connect elements of different
pools only (or an element and a black-box pool) and document the exchange; they do not
replace message events / send tasks inside the process.

Lanes (inside the process, before the flow nodes; every flow node in exactly one lane):

```xml
<bpmn:laneSet id="LaneSet_Company">
  <bpmn:lane id="Lane_Employee" name="Employee">
    <bpmn:flowNodeRef>StartEvent_LeaveNeeded</bpmn:flowNodeRef>
    <bpmn:flowNodeRef>Task_SubmitRequest</bpmn:flowNodeRef>
  </bpmn:lane>
  <bpmn:lane id="Lane_Manager" name="Manager">
    <bpmn:flowNodeRef>Task_ReviewRequest</bpmn:flowNodeRef>
  </bpmn:lane>
</bpmn:laneSet>
```

A process with lanes needs a collaboration with a participant referencing it, and so
does every process of a file that contains more than one. Every flow node of the process
(not the content of sub-processes, not boundary events) is listed in exactly one lane;
`check` reports the ones you forgot. Lanes are drawn top to bottom in document order.

## Annotations and data

```xml
<!-- inside the process, after the sequence flows -->
<bpmn:textAnnotation id="TextAnnotation_RiskRule">
  <bpmn:text>Low risk: score of 650 or more</bpmn:text>
</bpmn:textAnnotation>
<bpmn:association id="Association_RiskRule" sourceRef="Gateway_RiskLevel" targetRef="TextAnnotation_RiskRule" />

<bpmn:dataStoreReference id="DataStore_Orders" name="Orders" />
<bpmn:serviceTask id="Task_SaveOrder" name="Save order" implementation="${environment.services.saveOrder}">
  <bpmn:dataOutputAssociation id="DataOutputAssociation_SaveOrder">
    <bpmn:targetRef>DataStore_Orders</bpmn:targetRef>
  </bpmn:dataOutputAssociation>
</bpmn:serviceTask>
```

Use both sparingly: one annotation for a rule that is not obvious from the labels.
