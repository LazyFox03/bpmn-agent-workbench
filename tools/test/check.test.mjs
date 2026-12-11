import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { checkFile, checkXml } from '../lib/check/index.mjs';
import { layoutXml, formatXml } from '../lib/layout.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = name => path.join(here, 'fixtures', name);
const root = path.resolve(here, '..', '..');

const has = (result, rule, id) => result.issues.some(i => i.rule === rule && (id === undefined || i.id === id));

test('broken fixture triggers every rule family', async () => {
  // the fixture is not marked executable; force the profile whose rules it breaks
  const result = await checkFile(fixture('broken.bpmn'), { layout: false, profile: 'node' });

  const expected = [
    [ 'model/process-id', 'BrokenProcess' ],
    [ 'model/process-name', 'BrokenProcess' ],
    [ 'model/executable', 'BrokenProcess' ],
    [ 'model/id-convention', 'Activity_0x1abcd' ],
    [ 'model/naming', 'Activity_0x1abcd' ],
    [ 'model/naming', 'Gateway_Amount' ],
    [ 'model/naming', 'Flow_Small' ],
    [ 'model/gateway-conditions', 'Gateway_Amount' ],
    [ 'model/gateway-conditions', 'Flow_Small' ],
    [ 'model/timer', 'Event_Wait' ],
    [ 'model/unused', 'Message_Unused' ],
    [ 'code/script', 'Activity_0x1abcd' ],
    [ 'code/script', 'Task_Syntax' ],
    [ 'code/condition', 'Flow_Big' ],
    [ 'code/service', 'Task_Charge' ],
    [ 'bpmnlint/no-disconnected', 'Task_Orphan' ]
  ];
  for (const [ rule, id ] of expected) {
    assert.ok(has(result, rule, id), `expected ${rule} on ${id}\n${JSON.stringify(result.issues, null, 1)}`);
  }
  const script = result.issues.filter(i => i.id === 'Activity_0x1abcd' && i.rule === 'code/script');
  assert.ok(script.some(i => /never calls next/.test(i.message)));
  assert.ok(script.some(i => /console/.test(i.message)));
});

test('unescaped code is reported with a CDATA hint', async () => {
  const xml = fs.readFileSync(fixture('deadlock.bpmn'), 'utf8')
    .replace('${environment.variables.fast}', 'a < b && c');
  const result = await checkXml(xml, { layout: false });
  assert.equal(result.errors, 1);
  assert.match(result.issues[0].hint, /CDATA/);
});

test('missing diagram is an error until layout runs; layout is deterministic', async () => {
  const xml = fs.readFileSync(fixture('deadlock.bpmn'), 'utf8');
  const before = await checkXml(xml, { file: fixture('deadlock.bpmn') });
  assert.ok(has(before, 'layout/missing-di'));

  const first = await layoutXml(xml);
  const second = await layoutXml(first.xml);
  assert.equal(first.engine, 'elk');
  assert.equal(first.xml, second.xml, 'laying out twice yields identical XML');

  const after = await checkXml(first.xml, { file: fixture('deadlock.bpmn') });
  assert.deepEqual(after.issues.filter(i => i.rule.startsWith('layout/')), []);
});

test('layout and format keep embedded code readable', async () => {
  const xml = fs.readFileSync(path.join(root, 'processes/loan-application/loan-application.bpmn'), 'utf8');
  const formatted = await formatXml(xml);
  assert.equal(formatted, xml, 'committed examples are in canonical format');
  assert.match(formatted, /<!\[CDATA\[next\(null, environment\.variables\.creditScore >= 650 &&/);
  assert.doesNotMatch(formatted, /&amp;&amp;|&gt;=/);
});

test('hand-edited flows make incoming/outgoing stale', async () => {
  const xml = fs.readFileSync(path.join(root, 'processes/leave-request/leave-request.bpmn'), 'utf8')
    .replace('sourceRef="Task_SubmitRequest" targetRef="Task_CheckBalance"',
      'sourceRef="Task_SubmitRequest" targetRef="Task_ReviewRequest"');
  const result = await checkXml(xml, { layout: false });
  assert.ok(has(result, 'xml/stale-flow-refs'));
});

test('exclusive split joined in parallel is a deadlock', async () => {
  const result = await checkFile(fixture('deadlock.bpmn'), { layout: false });
  assert.ok(has(result, 'model/gateway-mismatch', 'Gateway_Join'));
  assert.equal(result.errors, 1);
});

test('lanes: one band per lane in document order, nodes inside their lane', async () => {
  const xml = fs.readFileSync(path.join(root, 'processes/leave-request/leave-request.bpmn'), 'utf8');
  const result = await layoutXml(xml);
  assert.equal(result.engine, 'elk');
  const check = await checkXml(result.xml, { file: 'leave-request.bpmn' });
  assert.deepEqual(check.issues, []);

  const { parseBpmn, indexDiagram } = await import('../lib/model.mjs');
  const { definitions, elementsById } = await parseBpmn(result.xml);
  const { shapes } = indexDiagram(definitions);
  const bounds = id => shapes.get(elementsById[id]).bounds;
  const lanes = [ 'Lane_Employee', 'Lane_Manager', 'Lane_HumanResources' ].map(bounds);
  assert.ok(lanes[0].y < lanes[1].y && lanes[1].y < lanes[2].y, 'lanes are stacked in document order');
  assert.equal(lanes[0].y + lanes[0].height, lanes[1].y, 'lanes touch');
  for (const [ node, lane ] of [ [ 'Task_SubmitRequest', 0 ], [ 'Task_ReviewRequest', 1 ], [ 'Task_RegisterLeave', 2 ] ]) {
    const box = bounds(node);
    assert.ok(box.y >= lanes[lane].y && box.y + box.height <= lanes[lane].y + lanes[lane].height, `${node} is inside its lane`);
  }
  // nodes of one lane and row share a line
  assert.equal(
    bounds('Task_SubmitRequest').y + bounds('Task_SubmitRequest').height / 2,
    bounds('Task_CheckBalance').y + bounds('Task_CheckBalance').height / 2
  );
});

test('a flow node outside every lane is reported', async () => {
  const xml = fs.readFileSync(path.join(root, 'processes/leave-request/leave-request.bpmn'), 'utf8')
    .replace('<bpmn:flowNodeRef>Task_ReviewRequest</bpmn:flowNodeRef>', '');
  const result = await checkXml(xml, { layout: false });
  assert.ok(has(result, 'model/lane-membership', 'Task_ReviewRequest'));
});

test('committed example processes pass all checks', async () => {
  for (const name of [ 'order-fulfillment', 'loan-application', 'leave-request' ]) {
    const result = await checkFile(path.join(root, 'processes', name, `${name}.bpmn`));
    assert.deepEqual(result.issues, [], name);
  }
});

test('camunda8 profile: detected from the namespace, validated by the compat linter', async () => {
  const laidOut = await layoutXml(fs.readFileSync(fixture('camunda8.bpmn'), 'utf8'));
  assert.match(laidOut.xml, /<zeebe:taskDefinition type="charge-card" retries="3" \/>/, 'extensions survive layout');

  const ok = await checkXml(laidOut.xml, { file: fixture('camunda8.bpmn') });
  assert.equal(ok.profile, 'camunda8');
  assert.deepEqual(ok.issues, []);

  const brokenFeel = await checkXml(laidOut.xml.replace('=amount > 1000', '=amount >> 1000 +'), {
    file: fixture('camunda8.bpmn')
  });
  assert.ok(has(brokenFeel, 'bpmnlint/camunda-compat/feel', 'Flow_Large'));

  // what the syntax check of the linter does not see
  const wrongOperator = await checkXml(laidOut.xml.replace('=amount > 1000', '=amount == 1000'), {
    file: fixture('camunda8.bpmn')
  });
  assert.ok(has(wrongOperator, 'code/feel', 'Flow_Large'));
  const unknownFunction = await checkXml(laidOut.xml.replace('=amount * 0.02', '=maks(amount * 0.02, 1)'), {
    file: fixture('camunda8.bpmn')
  });
  assert.ok(unknownFunction.issues.some(i => i.rule === 'code/feel' && /Unknown FEEL function "maks"/.test(i.message)));
  const typo = await checkXml(laidOut.xml.replace('=amount > 1000', '=amout > 1000'), {
    file: fixture('camunda8.bpmn')
  });
  assert.ok(typo.issues.some(i => i.rule === 'code/feel' && /misspelling/.test(i.message)));

  const noWorker = await checkXml(
    laidOut.xml.replace('<zeebe:taskDefinition type="check-fraud" retries="3" />', ''),
    { file: fixture('camunda8.bpmn') }
  );
  assert.ok(has(noWorker, 'bpmnlint/camunda-compat/implementation', 'Task_CheckFraud'));
});

test('kitchen sink: every documented construct lays out, validates and runs', async () => {
  const { startProcess } = await import('../testing.mjs');
  const laidOut = await layoutXml(fs.readFileSync(fixture('kitchen-sink.bpmn'), 'utf8'));
  assert.equal(laidOut.engine, 'elk');
  const result = await checkXml(laidOut.xml, { file: fixture('kitchen-sink.bpmn') });
  assert.equal(result.errors, 0, JSON.stringify(result.issues, null, 1));

  const start = (channels, reserved = () => true) => startProcess(null, {
    xml: laidOut.xml,
    variables: { author: 'kim', confirmationTimeout: 'P3D' },
    services: {
      determineChannels: async () => ({ channels }),
      reserveSlot: async (variables, context) => ({ channel: variables.channels[context.index], reserved: reserved(context.index) }),
      publishOnWeb: async () => ({ url: 'https://example.test/doc' })
    }
  });

  // revise once, then publish on web and in print
  const run = await start([ 'web', 'print' ]);
  assert.equal(run.variables.authorVerified, true, 'result of the called process');
  await run.complete('Task_ReviewDocument', { decision: 'revise' });
  await run.complete('Task_ReviseDocument');
  await run.complete('Task_ReviewDocument', { decision: 'approve' });
  assert.equal(run.variables.slotsReserved, 2);
  assert.deepEqual(run.waiting.map(w => w.id), [ 'Task_PrintCopies' ]);
  await run.complete('Task_PrintCopies');
  assert.deepEqual(run.waiting.map(w => `${w.id}:${w.kind}`).sort(),
    [ 'BoundaryEvent_ConfirmationOverdue:timer', 'Task_AwaitConfirmation:message' ]);
  await run.sendMessage('Msg_Confirmation', { confirmedBy: 'kim' });
  await run.sendSignal('Sig_ArchiveReleased');
  assert.equal(run.state, 'completed');
  assert.deepEqual(run.endEvents, [ 'EndEvent_DocumentPublished' ]);
  assert.equal(run.variables.url, 'https://example.test/doc');

  // a missing slot cancels the publication through the error boundary event
  const cancelled = await start([ 'web' ], () => false);
  await cancelled.complete('Task_ReviewDocument', { decision: 'approve' });
  assert.ok(cancelled.passed('EndEvent_SlotsMissing', 'BoundaryEvent_SlotsMissing', 'EndEvent_PublicationCancelled'));
  assert.equal(cancelled.state, 'completed');

  // no channel at all, then the confirmation never arrives
  const overdue = await start([]);
  await overdue.complete('Task_ReviewDocument', { decision: 'approve' });
  await overdue.fireTimer('BoundaryEvent_ConfirmationOverdue');
  assert.deepEqual(overdue.endEvents, [ 'EndEvent_ConfirmationMissing' ]);

  // rejected right away
  const rejected = await start([ 'web' ]);
  await rejected.complete('Task_ReviewDocument', { decision: 'reject' });
  assert.deepEqual(rejected.endEvents, [ 'EndEvent_DocumentRejected' ]);
});

test('a drawing that no longer matches its model is stale', async () => {
  const file = path.join(root, 'processes/order-fulfillment/order-fulfillment.bpmn');
  const xml = fs.readFileSync(file, 'utf8');
  assert.deepEqual((await checkXml(xml, { file })).issues, []);

  // a longer name needs a bigger box, so the drawing has to change
  const edited = xml.replace('name="Pack items"', 'name="Pack all ordered items into a parcel"');
  const result = await checkXml(edited, { file });
  assert.ok(has(result, 'layout/stale'));
  assert.deepEqual((await checkXml((await layoutXml(edited)).xml, { file })).issues, []);
});

test('warnings are accepted only with a reason; errors never', async () => {
  const dir = fs.mkdtempSync(path.join(root, '.bpmn-out-test-'));
  try {
    const file = path.join(dir, 'kitchen-sink.bpmn');
    fs.writeFileSync(file, (await layoutXml(fs.readFileSync(fixture('kitchen-sink.bpmn'), 'utf8'))).xml);
    const accepted = path.join(dir, 'kitchen-sink.accepted.json');

    assert.equal((await checkFile(file)).warnings, 2);

    fs.writeFileSync(accepted, JSON.stringify({
      'bpmnlint/no-inclusive-gateway:Gateway_ChannelsNeeded': 'Several channels can apply at once, that is the point of this step.',
      'bpmnlint/no-inclusive-gateway:Gateway_ChannelsJoin': 'ok'
    }));
    const partly = await checkFile(file);
    assert.equal(partly.accepted, 1);
    assert.equal(partly.warnings, 1, 'a two-letter reason is not a reason');

    fs.writeFileSync(accepted, JSON.stringify({ 'model/id-convention:Task_Gone': 'This element was removed long ago.' }));
    assert.ok(has(await checkFile(file), 'config/accepted'), 'stale acceptance is reported');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('documentation-only diagrams: no code rules, no conditions required', async () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" id="Definitions_Doc" targetNamespace="http://bpmn.io/schema/bpmn">
  <bpmn:process id="doc" name="Office move" isExecutable="false">
    <bpmn:startEvent id="StartEvent_MoveDecided" name="Move decided" />
    <bpmn:exclusiveGateway id="Gateway_LeaseSigned" name="Lease signed?" />
    <bpmn:serviceTask id="Task_BookMovers" name="Book movers" />
    <bpmn:endEvent id="EndEvent_Moved" name="Office moved" />
    <bpmn:endEvent id="EndEvent_Cancelled" name="Move cancelled" />
    <bpmn:sequenceFlow id="Flow_DecidedToLease" sourceRef="StartEvent_MoveDecided" targetRef="Gateway_LeaseSigned" />
    <bpmn:sequenceFlow id="Flow_LeaseSigned" name="Yes" sourceRef="Gateway_LeaseSigned" targetRef="Task_BookMovers" />
    <bpmn:sequenceFlow id="Flow_LeaseNotSigned" name="No" sourceRef="Gateway_LeaseSigned" targetRef="EndEvent_Cancelled" />
    <bpmn:sequenceFlow id="Flow_BookMoversToMoved" sourceRef="Task_BookMovers" targetRef="EndEvent_Moved" />
  </bpmn:process>
</bpmn:definitions>`;
  const result = await checkXml((await layoutXml(xml)).xml, { file: 'doc.bpmn' });
  assert.equal(result.profile, 'generic');
  assert.deepEqual(result.issues, []);
});

test('an interrupting timer beside a non-interrupting one is not a parallel split', async () => {
  const xml = fs.readFileSync(fixture('deadlock.bpmn'), 'utf8')
    .replace('<bpmn:task id="Task_Fast" name="Handle fast" />', `<bpmn:userTask id="Task_Fast" name="Handle fast" />
    <bpmn:boundaryEvent id="BoundaryEvent_Remind" name="3 days" cancelActivity="false" attachedToRef="Task_Fast"><bpmn:timerEventDefinition><bpmn:timeDuration xsi:type="bpmn:tFormalExpression">P3D</bpmn:timeDuration></bpmn:timerEventDefinition></bpmn:boundaryEvent>
    <bpmn:boundaryEvent id="BoundaryEvent_GiveUp" name="5 days" attachedToRef="Task_Fast"><bpmn:timerEventDefinition><bpmn:timeDuration xsi:type="bpmn:tFormalExpression">P5D</bpmn:timeDuration></bpmn:timerEventDefinition></bpmn:boundaryEvent>
    <bpmn:task id="Task_Remind" name="Send reminder" />
    <bpmn:endEvent id="EndEvent_Reminded" name="Reminded" />
    <bpmn:sequenceFlow id="Flow_RemindToTask" sourceRef="BoundaryEvent_Remind" targetRef="Task_Remind" />
    <bpmn:sequenceFlow id="Flow_RemindToEnd" sourceRef="Task_Remind" targetRef="EndEvent_Reminded" />
    <bpmn:sequenceFlow id="Flow_GiveUpToJoin" sourceRef="BoundaryEvent_GiveUp" targetRef="Gateway_Join" />`)
    .replace('<bpmn:parallelGateway id="Gateway_Join" />', '<bpmn:exclusiveGateway id="Gateway_Join" />');
  const result = await checkXml(xml, { layout: false });
  assert.ok(!has(result, 'model/gateway-mismatch'), JSON.stringify(result.issues, null, 1));
});

test('task boxes fit their names: no cut words, no text over the icon', async () => {
  const { taskSize, taskLabelFit, labelSize, wrapText, LABEL_FONT } = await import('../lib/util.mjs');
  assert.deepEqual(taskSize('Check credit score'), { width: 100, height: 80 });
  assert.ok(taskLabelFit('Провести промежуточную беседу').broken.includes('промежуточную'));
  for (const name of [ 'Провести промежуточную беседу', 'Просканировать артефакт', 'Оформить заявку на оплату',
    'Согласовать у генерального директора', 'Notify customer about rejection' ]) {
    const size = taskSize(name);
    const fit = taskLabelFit(name, size.width, size.height);
    assert.deepEqual([ fit.broken, fit.overflows, fit.hitsIcon ], [ [], false, false ], name);
  }
  const label = labelSize('Клиент высокорисковый?');
  assert.deepEqual(wrapText('Клиент высокорисковый?', label.width, LABEL_FONT).broken, []);
});

test('mutation sites: operators, constants and booleans outside strings and comments', async () => {
  const { mutationSites, createMutants } = await import('../lib/mutate.mjs');
  const code = "const ok = total >= 500 && days < 3; // a > b\nconst s = 'x >= y'; next(null, { ok: true, f: () => 1 });";
  const kinds = mutationSites(code).map(site => `${site.kind}:${code.substr(site.at, site.length)}→${site.replacement}`);
  assert.deepEqual(kinds, [ 'boundary:>=→>', 'constant:500→501', 'logic:&&→||', 'boundary:<→<=', 'constant:3→4',
    'boolean:true→false', 'constant:1→2' ]);

  const xml = fs.readFileSync(path.join(root, 'processes/leave-request/leave-request.bpmn'), 'utf8');
  const { mutants } = await createMutants(xml);
  assert.equal(mutants.length, 4);
  assert.ok(mutants.every(m => m.element === 'Task_CheckBalance' && m.before !== m.after));
});

test('doctor: a working machine is reported ready, every check has a name and a detail', async () => {
  const { runDoctor } = await import('../lib/doctor.mjs');
  const report = await runDoctor();
  assert.equal(report.ok, true, JSON.stringify(report.checks.filter(c => c.status === 'fail'), null, 1));
  assert.deepEqual(report.checks.map(check => check.name), [
    'Node.js', 'npm packages', 'layout and checks', 'process engine', 'rendering browser', 'label font',
    'agent instructions', 'skills for other agents', 'Claude Code hooks', 'existing diagrams'
  ]);
  assert.ok(report.checks.every(check => check.detail && (check.status === 'ok' || check.fix)));
});
