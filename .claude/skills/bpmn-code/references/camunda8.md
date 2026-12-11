# Camunda 8 (Zeebe) profile

A diagram is treated as Camunda 8 when its root element declares
`xmlns:zeebe="http://camunda.org/schema/zeebe/1.0"` (or
`modeler:executionPlatform="Camunda Cloud"`). The checker then adds
`bpmnlint-plugin-camunda-compat` for the version in `bpmn.config.json`
(`camunda8.version`), which validates Zeebe extensions and FEEL syntax.

Start with `npm run bpmn -- new <id> --profile camunda8`: it scaffolds a Zeebe diagram
and a static test. Then the same loop as always — model, `layout`, `check`, `render`,
look. What differs:

- **No local execution.** `npm test` skips these diagrams for coverage, and `mutate` does
  not apply. Behaviour is tested on a Camunda 8 runtime (Camunda Process Test in Java, or
  a dev cluster) and deployed with the Camunda tooling; this repository does neither. Say
  so in your report instead of claiming the process was executed or is deployable.
- **The test file is static**: it asserts what the XML must contain (job types, FEEL
  conditions, correlation keys, error codes) so a later edit cannot silently drop it.
  Use `parseBpmn` from `tools/lib/model.mjs`, as the scaffold shows.
- **Code inside the diagram is FEEL**, not JavaScript.
- **What `check` verifies about FEEL**: syntax; operators that do not exist in FEEL
  (`==`, `&&`, `||`); unknown functions (`maks(...)`); a variable used once whose name is
  nearly that of another one (`amout` / `amount`). It cannot know which variables exist
  at runtime or what a worker returns: list the variables each step reads and writes in
  your report.

## Root element

```xml
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL"
                  xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
                  xmlns:zeebe="http://camunda.org/schema/zeebe/1.0"
                  xmlns:modeler="http://camunda.org/schema/modeler/1.0"
                  id="Definitions_Payment" targetNamespace="http://bpmn.io/schema/bpmn"
                  modeler:executionPlatform="Camunda Cloud" modeler:executionPlatformVersion="8.8.0">
```

## Elements

```xml
<!-- job worker: code lives outside, bound by job type -->
<bpmn:serviceTask id="Task_ChargeCard" name="Charge card">
  <bpmn:extensionElements>
    <zeebe:taskDefinition type="charge-card" retries="3" />
    <zeebe:ioMapping>
      <zeebe:input source="=order.total" target="amount" />
      <zeebe:output source="=paymentId" target="paymentId" />
    </zeebe:ioMapping>
  </bpmn:extensionElements>
</bpmn:serviceTask>

<!-- code inside: a FEEL expression evaluated by the engine -->
<bpmn:scriptTask id="Task_CalculateFee" name="Calculate fee">
  <bpmn:extensionElements>
    <zeebe:script expression="=amount * 0.02" resultVariable="fee" />
  </bpmn:extensionElements>
</bpmn:scriptTask>

<!-- condition: FEEL, starts with "=" -->
<bpmn:sequenceFlow id="Flow_LargeAmount" name="Yes" sourceRef="Gateway_LargeAmount" targetRef="Task_CheckFraud">
  <bpmn:conditionExpression xsi:type="bpmn:tFormalExpression"><![CDATA[=amount > 1000]]></bpmn:conditionExpression>
</bpmn:sequenceFlow>

<bpmn:userTask id="Task_ReviewPayment" name="Review payment">
  <bpmn:extensionElements>
    <zeebe:userTask />
    <zeebe:formDefinition formId="review-payment" />
    <zeebe:assignmentDefinition candidateGroups="finance" />
  </bpmn:extensionElements>
</bpmn:userTask>

<!-- message catch: correlation key is required -->
<bpmn:message id="Message_PaymentReceived" name="payment-received">
  <bpmn:extensionElements>
    <zeebe:subscription correlationKey="=orderId" />
  </bpmn:extensionElements>
</bpmn:message>

<!-- wait for whichever comes first: the message or the timeout -->
<bpmn:eventBasedGateway id="Gateway_AwaitConfirmation" />
<bpmn:intermediateCatchEvent id="Event_ConfirmationReceived" name="Confirmation received">
  <bpmn:messageEventDefinition messageRef="Message_Confirmation" />
</bpmn:intermediateCatchEvent>
<bpmn:intermediateCatchEvent id="Event_ConfirmationTimedOut" name="5 minutes">
  <bpmn:timerEventDefinition>
    <bpmn:timeDuration xsi:type="bpmn:tFormalExpression">PT5M</bpmn:timeDuration>
  </bpmn:timerEventDefinition>
</bpmn:intermediateCatchEvent>
<!-- flows from the gateway to both events carry no conditions and no default -->

<bpmn:callActivity id="CallActivity_CheckIdentity" name="Identity check">
  <bpmn:extensionElements>
    <zeebe:calledElement processId="identity-check" propagateAllChildVariables="false" />
  </bpmn:extensionElements>
</bpmn:callActivity>
```

`extensionElements` is always the first child of its element.

## FEEL in thirty seconds

- Expressions start with `=`; without it the value is a static string.
- Variables are referenced directly: `=order.total`, not `environment.variables…`.
- Comparison `=`, `!=`, `<`, `>=`; logic `and`, `or`, `not(x)`; `if a then b else c`.
- Lists: `=count(items)`, `=sum(items.price)`, `=some i in items satisfies i.qty > 10`,
  `=items[price > 100]`.
- Null-safe: comparing with a missing variable yields `null`, which is not `true` — give
  every exclusive gateway a default flow.
- Durations: `=duration("PT15M")`; plain timer values may also be ISO 8601 strings.

## Errors and retries

- Workers report expected problems with a BPMN error (`errorCode`); catch it with an error
  boundary event whose `bpmn:error` has the same `errorCode`.
- Technical failures are retried by the engine (`retries` on the task definition) and
  become incidents; do not draw them.

All conventions of the style guide (ids, names, gateways, layout) apply unchanged.
