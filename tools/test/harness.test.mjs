import test from 'node:test';
import assert from 'node:assert/strict';

import { startProcess, bpmnError } from '../testing.mjs';

const xmlOf = body => `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" id="Definitions_T" targetNamespace="http://bpmn.io/schema/bpmn">
  <bpmn:process id="t" name="T" isExecutable="true">${body}</bpmn:process>
  <bpmn:error id="Error_Boom" name="Boom" errorCode="Err_Boom" />
</bpmn:definitions>`;

test('a service without a mock fails with a helpful message', async () => {
  const xml = xmlOf(`
    <bpmn:startEvent id="StartEvent_A" />
    <bpmn:serviceTask id="Task_Call" implementation="\${environment.services.lookup}" />
    <bpmn:endEvent id="EndEvent_A" />
    <bpmn:sequenceFlow id="Flow_1" sourceRef="StartEvent_A" targetRef="Task_Call" />
    <bpmn:sequenceFlow id="Flow_2" sourceRef="Task_Call" targetRef="EndEvent_A" />`);
  const run = await startProcess(null, { xml });
  assert.equal(run.state, 'failed');
  assert.match(run.error.message, /service "lookup" \(used by Task_Call\) has no mock/);
});

test('script errors fail the process; coded errors reach boundary events', async () => {
  const body = thrown => `
    <bpmn:startEvent id="StartEvent_A" />
    <bpmn:scriptTask id="Task_Script" scriptFormat="javascript"><bpmn:script><![CDATA[${thrown}]]></bpmn:script></bpmn:scriptTask>
    <bpmn:boundaryEvent id="BoundaryEvent_Boom" attachedToRef="Task_Script"><bpmn:errorEventDefinition errorRef="Error_Boom" /></bpmn:boundaryEvent>
    <bpmn:endEvent id="EndEvent_Ok" />
    <bpmn:endEvent id="EndEvent_Handled" />
    <bpmn:sequenceFlow id="Flow_1" sourceRef="StartEvent_A" targetRef="Task_Script" />
    <bpmn:sequenceFlow id="Flow_2" sourceRef="Task_Script" targetRef="EndEvent_Ok" />
    <bpmn:sequenceFlow id="Flow_3" sourceRef="BoundaryEvent_Boom" targetRef="EndEvent_Handled" />`;

  const crashed = await startProcess(null, { xml: xmlOf(body('undefinedFunction(); next();')) });
  assert.equal(crashed.state, 'failed');
  assert.match(crashed.error.message, /undefinedFunction is not defined/);

  const handled = await startProcess(null, {
    xml: xmlOf(body('const error = new Error("boom"); error.code = "Err_Boom"; next(error);'))
  });
  assert.equal(handled.state, 'completed');
  assert.deepEqual(handled.endEvents, [ 'EndEvent_Handled' ]);
  assert.ok(handled.path.includes('BoundaryEvent_Boom'));
});

test('results flow into variables and out of sub-processes', async () => {
  const xml = xmlOf(`
    <bpmn:startEvent id="StartEvent_A" />
    <bpmn:subProcess id="SubProcess_Inner">
      <bpmn:startEvent id="StartEvent_Inner" />
      <bpmn:serviceTask id="Task_Fetch" implementation="\${environment.services.fetchPrice}" />
      <bpmn:scriptTask id="Task_Double" scriptFormat="javascript"><bpmn:script>next(null, { doubled: environment.variables.price * 2 });</bpmn:script></bpmn:scriptTask>
      <bpmn:endEvent id="EndEvent_Inner" />
      <bpmn:sequenceFlow id="Flow_I1" sourceRef="StartEvent_Inner" targetRef="Task_Fetch" />
      <bpmn:sequenceFlow id="Flow_I2" sourceRef="Task_Fetch" targetRef="Task_Double" />
      <bpmn:sequenceFlow id="Flow_I3" sourceRef="Task_Double" targetRef="EndEvent_Inner" />
    </bpmn:subProcess>
    <bpmn:scriptTask id="Task_After" scriptFormat="javascript"><bpmn:script>next(null, environment.variables.doubled + 1);</bpmn:script></bpmn:scriptTask>
    <bpmn:endEvent id="EndEvent_A" />
    <bpmn:sequenceFlow id="Flow_1" sourceRef="StartEvent_A" targetRef="SubProcess_Inner" />
    <bpmn:sequenceFlow id="Flow_2" sourceRef="SubProcess_Inner" targetRef="Task_After" />
    <bpmn:sequenceFlow id="Flow_3" sourceRef="Task_After" targetRef="EndEvent_A" />`);
  const run = await startProcess(null, {
    xml, variables: { sku: 'A' }, services: { fetchPrice: async variables => ({ price: variables.sku === 'A' ? 21 : 0 }) }
  });
  assert.equal(run.state, 'completed');
  assert.deepEqual(run.variables, { sku: 'A', price: 21, doubled: 42, Task_After: 43 });
});

test('service mocks can raise BPMN errors', async () => {
  const xml = xmlOf(`
    <bpmn:startEvent id="StartEvent_A" />
    <bpmn:serviceTask id="Task_Call" implementation="\${environment.services.risky}" />
    <bpmn:boundaryEvent id="BoundaryEvent_Boom" attachedToRef="Task_Call"><bpmn:errorEventDefinition errorRef="Error_Boom" /></bpmn:boundaryEvent>
    <bpmn:endEvent id="EndEvent_Ok" />
    <bpmn:endEvent id="EndEvent_Handled" />
    <bpmn:sequenceFlow id="Flow_1" sourceRef="StartEvent_A" targetRef="Task_Call" />
    <bpmn:sequenceFlow id="Flow_2" sourceRef="Task_Call" targetRef="EndEvent_Ok" />
    <bpmn:sequenceFlow id="Flow_3" sourceRef="BoundaryEvent_Boom" targetRef="EndEvent_Handled" />`);
  const handled = await startProcess(null, {
    xml, services: { risky: async () => { throw bpmnError('Err_Boom'); } }
  });
  assert.deepEqual(handled.endEvents, [ 'EndEvent_Handled' ]);
  assert.deepEqual(handled.variables.lastError, { code: 'Err_Boom', message: 'Err_Boom', source: 'Task_Call' });

  const unhandled = await startProcess(null, {
    xml, services: { risky: async () => { throw bpmnError('Err_Other'); } }
  });
  assert.equal(unhandled.state, 'failed');
});
