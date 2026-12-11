// Semantic rules that go beyond bpmnlint: conventions, gateway conditions, event
// references, reachability. All rules are engine neutral.
import path from 'node:path';

import { is, isAny, typeName } from '../util.mjs';
import { processesOf, collaborationOf, allFlowElements } from '../model.mjs';

const PASCAL = '[A-Z][A-Za-z0-9]*';

const ID_PREFIXES = [
  [ 'bpmn:StartEvent', 'StartEvent_' ],
  [ 'bpmn:EndEvent', 'EndEvent_' ],
  [ 'bpmn:BoundaryEvent', 'BoundaryEvent_' ],
  [ 'bpmn:IntermediateCatchEvent', 'Event_' ],
  [ 'bpmn:IntermediateThrowEvent', 'Event_' ],
  [ 'bpmn:CallActivity', 'CallActivity_' ],
  [ 'bpmn:SubProcess', 'SubProcess_' ],
  [ 'bpmn:Task', 'Task_' ],
  [ 'bpmn:Gateway', 'Gateway_' ],
  [ 'bpmn:SequenceFlow', 'Flow_' ],
  [ 'bpmn:MessageFlow', 'MessageFlow_' ],
  [ 'bpmn:Participant', 'Participant_' ],
  [ 'bpmn:Lane', 'Lane_' ],
  [ 'bpmn:DataObjectReference', 'DataObject_' ],
  [ 'bpmn:DataStoreReference', 'DataStore_' ],
  [ 'bpmn:TextAnnotation', 'TextAnnotation_' ],
  [ 'bpmn:Association', 'Association_' ],
  [ 'bpmn:Group', 'Group_' ],
  [ 'bpmn:Message', 'Message_' ],
  [ 'bpmn:Error', 'Error_' ],
  [ 'bpmn:Signal', 'Signal_' ],
  [ 'bpmn:Escalation', 'Escalation_' ],
  [ 'bpmn:Collaboration', 'Collaboration_' ]
];

const KEBAB = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;

function toPascal(text) {
  if (!text || /[^\x20-\x7e]/.test(text)) return null;
  const words = text.replace(/[^A-Za-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);
  if (!words.length) return null;
  return words.map(w => w[0].toUpperCase() + w.slice(1)).join('');
}

/**
 * @returns {Array<{ severity, rule, id, message, hint? }>}
 */
export function checkModel(definitions, { file, profile }) {
  const issues = [];
  const report = (severity, rule, element, message, hint) => {
    issues.push({ severity, rule, id: element && element.id ? element.id : null, message, hint });
  };

  const processes = processesOf(definitions);
  const collaboration = collaborationOf(definitions);
  const flowElements = allFlowElements(definitions);
  const executable = profile !== 'generic';

  const calledProcessIds = new Set(
    flowElements.map(e => e.element).filter(e => is(e, 'bpmn:CallActivity')).map(e => e.calledElement)
  );

  // --- process level ---------------------------------------------------------------------
  if (!processes.length) {
    report('error', 'model/process-required', definitions, 'The file contains no <bpmn:process>.');
  }
  const baseName = file ? path.basename(file, '.bpmn') : null;
  for (const process of processes) {
    if (!KEBAB.test(process.id || '')) {
      report('error', 'model/process-id', process,
        `Process id "${process.id}" must be kebab-case (e.g. "order-fulfillment").`);
    }
    if (!process.name) {
      report('error', 'model/process-name', process, 'The process has no name.',
        'add name="..." to <bpmn:process>');
    }
    const called = calledProcessIds.has(process.id);
    if (executable && process.isExecutable !== true && !called) {
      report('error', 'model/executable', process, 'The process is not marked executable.',
        'add isExecutable="true" to <bpmn:process>');
    }
    if (profile === 'node' && process.isExecutable === true && called) {
      report('error', 'model/executable', process,
        'A process started by a call activity of this file must not be executable itself, ' +
        'otherwise it also starts on its own.',
        'set isExecutable="false" on the called process');
    }
    const hasLanes = (process.laneSets || []).some(set => (set.lanes || []).length);
    const pool = collaboration && (collaboration.participants || []).find(p => p.processRef === process);
    if (!pool && (hasLanes || processes.length > 1)) {
      report('error', 'model/pool-required', process,
        hasLanes
          ? 'A process with lanes must be referenced by a pool.'
          : 'Several processes in one file must each be referenced by a pool.',
        'add <bpmn:collaboration> with <bpmn:participant id="Participant_X" name="..." processRef="' + process.id + '" />');
    }
  }
  if (!executable) {
    const withCode = flowElements.map(e => e.element).find(e =>
      (is(e, 'bpmn:ScriptTask') && String(e.script || '').trim()) || e.conditionExpression ||
      (e.implementation && /\$\{/.test(e.implementation)));
    if (withCode) {
      report('warn', 'model/executable', withCode,
        'The diagram contains code but no process is marked executable, so the code is neither validated nor tested.',
        'set isExecutable="true" on the process, or remove the code from a documentation-only diagram');
    }
  }
  if (baseName && processes.length && !processes.some(p => p.id === baseName)) {
    report('error', 'model/process-id', processes[0],
      `No process id matches the file name "${baseName}.bpmn".`,
      `name the (main) process id "${baseName}" or rename the file`);
  }
  if (collaboration) {
    for (const participant of collaboration.participants || []) {
      if (!participant.name) {
        report('error', 'model/naming', participant, 'Participant (pool) has no name.');
      }
    }
  }

  // --- ids ---------------------------------------------------------------------------------
  const idTargets = [
    ...flowElements.map(e => e.element),
    ...definitions.rootElements.filter(e => !is(e, 'bpmn:Process')),
    ...(collaboration ? [ ...(collaboration.participants || []), ...(collaboration.messageFlows || []) ] : []),
    ...processes.flatMap(p => (p.laneSets || []).flatMap(set => set.lanes || [])),
    ...processes.flatMap(p => p.artifacts || []),
    ...flowElements.filter(e => is(e.element, 'bpmn:SubProcess')).flatMap(e => e.element.artifacts || [])
  ];
  for (const element of idTargets) {
    const entry = ID_PREFIXES.find(([ type ]) => is(element, type));
    if (!entry || !element.id) continue;
    const [ , prefix ] = entry;
    if (new RegExp(`^${prefix}${PASCAL}$`).test(element.id)) continue;
    const label = element.name || element.text;
    const suggestion = toPascal(label);
    report('error', 'model/id-convention', element,
      `Id "${element.id}" of ${typeName(element)} must look like "${prefix}<PascalCaseMeaning>".`,
      suggestion ? `e.g. "${prefix}${suggestion}"` : 'derive the id from what the element means, in English');
  }

  // --- names -------------------------------------------------------------------------------
  const namesByScope = new Map();
  for (const { element, container } of flowElements) {
    const name = element.name;
    const outgoing = element.outgoing || [];
    const incoming = element.incoming || [];

    if (isAny(element, [ 'bpmn:Task', 'bpmn:SubProcess', 'bpmn:CallActivity' ]) && !name) {
      report('error', 'model/naming', element, `${typeName(element)} has no name.`,
        'name activities with object + verb, e.g. "Check invoice"');
    }
    if (is(element, 'bpmn:Event') && !name && !is(element.$parent, 'bpmn:SubProcess') &&
        !is(element, 'bpmn:BoundaryEvent')) {
      report('error', 'model/naming', element, `${typeName(element)} has no name.`,
        'name events with object + state, e.g. "Order received"');
    }
    if (isAny(element, [ 'bpmn:ExclusiveGateway', 'bpmn:InclusiveGateway' ]) && outgoing.length > 1) {
      if (!name) {
        report('error', 'model/naming', element, 'Splitting gateway has no name.',
          'name it with the question it decides, e.g. "Order valid?"');
      } else if (!/\?\s*$/.test(name)) {
        report('warn', 'model/naming', element, `Splitting gateway name "${name}" should be a question ending with "?".`);
      }
      for (const flow of outgoing) {
        if (!flow.name) {
          report('error', 'model/naming', flow, `Flow leaving gateway "${name || element.id}" has no name.`,
            'label each branch with the answer, e.g. "Yes" / "No"');
        }
      }
    }
    if (is(element, 'bpmn:Gateway') && outgoing.length <= 1 && incoming.length > 1 && name) {
      report('warn', 'model/naming', element, `Joining gateway should not be named ("${name}").`);
    }
    if (name && is(element, 'bpmn:FlowNode')) {
      if (/[a-z][A-Z]|_|\(\)|\w\.\w+\(/.test(name)) {
        report('warn', 'model/naming', element,
          `Name "${name}" looks technical.`, 'use a business label; technical details belong into ids and attributes');
      }
      if (name.length > 60) {
        report('warn', 'model/naming', element, `Name is ${name.length} characters long, keep labels under 60.`);
      }
      if (isAny(element, [ 'bpmn:Task', 'bpmn:EndEvent' ])) {
        const key = `${container.id}::${element.$type}::${name.trim().toLowerCase()}`;
        if (namesByScope.has(key)) {
          report('warn', 'model/naming', element,
            `Same name "${name}" as ${namesByScope.get(key)}; give distinct outcomes / steps distinct names.`);
        } else {
          namesByScope.set(key, element.id);
        }
      }
    }
  }

  // --- lanes -------------------------------------------------------------------------------
  for (const process of processes) {
    const lanes = (process.laneSets || []).flatMap(function collect(set) {
      return (set.lanes || []).flatMap(lane => (lane.childLaneSet ? collect(lane.childLaneSet) : [ lane ]));
    });
    if (!lanes.length) continue;
    const owners = new Map();
    for (const lane of lanes) {
      for (const node of lane.flowNodeRef || []) {
        if (owners.has(node)) {
          report('error', 'model/lane-membership', node,
            `Element is listed in two lanes (${owners.get(node).id}, ${lane.id}).`);
        }
        owners.set(node, lane);
      }
      if (!lane.name) report('error', 'model/naming', lane, 'Lane has no name.', 'name it after the role or system');
    }
    for (const element of process.flowElements || []) {
      if (is(element, 'bpmn:FlowNode') && !is(element, 'bpmn:BoundaryEvent') && !owners.has(element)) {
        report('error', 'model/lane-membership', element,
          `${typeName(element)} belongs to no lane.`,
          'add <bpmn:flowNodeRef>' + element.id + '</bpmn:flowNodeRef> to the lane of the role that performs it');
      }
    }
  }

  // --- size --------------------------------------------------------------------------------
  const activitiesByScope = new Map();
  for (const { element, container } of flowElements) {
    if (!is(element, 'bpmn:Activity')) continue;
    activitiesByScope.set(container, (activitiesByScope.get(container) || 0) + 1);
  }
  for (const [ container, count ] of activitiesByScope) {
    if (count > 12) {
      report('warn', 'model/size', container,
        `${count} activities in one scope; diagrams beyond about ten are hard to read.`,
        'group a cohesive phase into an embedded sub-process');
    }
  }

  // --- gateways ----------------------------------------------------------------------------
  for (const { element } of flowElements) {
    if (!is(element, 'bpmn:Gateway')) continue;
    const outgoing = element.outgoing || [];
    if (outgoing.length < 2) continue;

    if (executable && isAny(element, [ 'bpmn:ExclusiveGateway', 'bpmn:InclusiveGateway' ])) {
      const fallback = element.default;
      if (fallback && !outgoing.includes(fallback)) {
        report('error', 'model/gateway-conditions', element,
          `default="${fallback.id}" is not an outgoing flow of this gateway.`);
      }
      if (!fallback && is(element, 'bpmn:ExclusiveGateway')) {
        report('error', 'model/gateway-conditions', element,
          'Exclusive gateway has no default flow; the process fails at runtime when no condition matches.',
          'set default="<flow id>" on the gateway for the fallback branch and remove that flow\'s condition');
      }
      for (const flow of outgoing) {
        if (flow === fallback) {
          if (flow.conditionExpression) {
            report('warn', 'model/gateway-conditions', flow, 'Default flow must not carry a condition.');
          }
        } else if (!flow.conditionExpression || !String(flow.conditionExpression.body || '').trim()) {
          report('error', 'model/gateway-conditions', flow,
            `Flow leaving gateway "${element.name || element.id}" has no condition.`,
            'add a <bpmn:conditionExpression xsi:type="bpmn:tFormalExpression"> or make it the default flow');
        }
      }
    }
    if (isAny(element, [ 'bpmn:ParallelGateway', 'bpmn:EventBasedGateway' ])) {
      for (const flow of outgoing) {
        if (flow.conditionExpression) {
          report('error', 'model/gateway-conditions', flow,
            `${typeName(element)} ignores conditions; remove the condition or use an exclusive / inclusive gateway.`);
        }
      }
    }
  }

  // --- events and references -------------------------------------------------------------
  const referenced = new Set();
  const definitionsOf = element => element.eventDefinitions || [];

  for (const { element } of flowElements) {
    if (is(element, 'bpmn:BoundaryEvent')) {
      if (!element.attachedToRef) {
        report('error', 'model/boundary-event', element, 'Boundary event is not attached to an activity (attachedToRef).');
      }
      if (definitionsOf(element).length !== 1) {
        report('error', 'model/boundary-event', element, 'Boundary event needs exactly one event definition (timer, error, message, ...).');
      }
      const compensation = definitionsOf(element).some(d => is(d, 'bpmn:CompensateEventDefinition'));
      if (!compensation && (element.outgoing || []).length === 0) {
        report('error', 'model/boundary-event', element, 'Boundary event has no outgoing sequence flow.');
      }
      if ((element.incoming || []).length > 0) {
        report('error', 'model/boundary-event', element, 'Boundary event must not have incoming sequence flows.');
      }
    }

    if (is(element, 'bpmn:ReceiveTask') || is(element, 'bpmn:SendTask')) {
      if (element.messageRef) referenced.add(element.messageRef);
      else if (is(element, 'bpmn:ReceiveTask')) {
        report('error', 'model/event-reference', element, 'Receive task has no messageRef.');
      }
    }

    for (const definition of definitionsOf(element)) {
      const catching = isAny(element, [ 'bpmn:StartEvent', 'bpmn:IntermediateCatchEvent', 'bpmn:BoundaryEvent' ]);
      if (is(definition, 'bpmn:MessageEventDefinition')) {
        if (definition.messageRef) referenced.add(definition.messageRef);
        else if (catching) {
          report('error', 'model/event-reference', element, 'Message event has no messageRef.',
            'declare <bpmn:message id="Message_X" name="..."/> under definitions and reference it');
        }
      }
      if (is(definition, 'bpmn:ErrorEventDefinition')) {
        if (definition.errorRef) referenced.add(definition.errorRef);
        else if (!catching) {
          report('error', 'model/event-reference', element, 'Error end event has no errorRef.',
            'declare <bpmn:error id="Error_X" name="..." errorCode="..."/> under definitions and reference it');
        } else {
          report('warn', 'model/event-reference', element,
            'Error boundary event without errorRef catches every error; reference a specific <bpmn:error>.');
        }
      }
      if (is(definition, 'bpmn:SignalEventDefinition')) {
        if (definition.signalRef) referenced.add(definition.signalRef);
        else report('error', 'model/event-reference', element, 'Signal event has no signalRef.');
      }
      if (is(definition, 'bpmn:EscalationEventDefinition') && definition.escalationRef) {
        referenced.add(definition.escalationRef);
      }
      if (is(definition, 'bpmn:TimerEventDefinition')) {
        checkTimer(element, definition, report);
      }
    }
  }

  for (const root of definitions.rootElements) {
    if (!isAny(root, [ 'bpmn:Message', 'bpmn:Error', 'bpmn:Signal', 'bpmn:Escalation' ])) continue;
    if (!root.name) {
      report('error', 'model/event-reference', root, `${typeName(root)} has no name.`);
    }
    if (is(root, 'bpmn:Error') && !root.errorCode) {
      report('error', 'model/event-reference', root, 'Error has no errorCode; errors are matched by code.',
        'add errorCode="Err_<Meaning>"');
    }
    const usedByMessageFlow = collaboration &&
      (collaboration.messageFlows || []).some(flow => flow.messageRef === root);
    if (!referenced.has(root) && !usedByMessageFlow) {
      report('warn', 'model/unused', root, `${typeName(root)} "${root.id}" is declared but never referenced.`);
    }
  }

  // --- reachability ------------------------------------------------------------------------
  for (const process of processes) {
    checkReachability(process, report);
    checkGatewayPairs(process, report);
  }

  return issues;
}

const DURATION = /^P(?!$)(\d+Y)?(\d+M)?(\d+W)?(\d+D)?(T(?=\d)(\d+H)?(\d+M)?(\d+(\.\d+)?S)?)?$/;

function checkTimer(element, definition, report) {
  const parts = [
    [ 'timeDuration', definition.timeDuration ],
    [ 'timeDate', definition.timeDate ],
    [ 'timeCycle', definition.timeCycle ]
  ].filter(([ , value ]) => value);
  if (parts.length !== 1) {
    report('error', 'model/timer', element,
      'Timer needs exactly one of timeDuration, timeDate or timeCycle.',
      'e.g. <bpmn:timeDuration xsi:type="bpmn:tFormalExpression">PT15M</bpmn:timeDuration>');
    return;
  }
  const [ kind, expression ] = parts[0];
  const value = String(expression.body || '').trim();
  if (!value) {
    report('error', 'model/timer', element, `Timer ${kind} is empty.`);
    return;
  }
  if (/\$\{|^=/.test(value)) return; // dynamic expression
  const valid = {
    timeDuration: () => DURATION.test(value),
    timeDate: () => !Number.isNaN(Date.parse(value)),
    timeCycle: () => /^R\d*\/.+/.test(value) || /^(\S+\s+){4,5}\S+$/.test(value)
  }[kind]();
  if (!valid) {
    report('error', 'model/timer', element,
      `Timer ${kind} "${value}" is not a valid ISO 8601 value.`,
      'durations look like PT30S, PT15M, PT2H, P3D; cycles like R3/PT10M; dates like 2030-01-31T12:00:00Z');
  }
}

/** Every node must be reachable from a start and must be able to reach an end. */
function checkReachability(container, report) {
  const elements = container.flowElements || [];
  const nodes = elements.filter(e => is(e, 'bpmn:FlowNode'));
  if (!nodes.length) return;

  const next = new Map(nodes.map(n => [ n, [] ]));
  const previous = new Map(nodes.map(n => [ n, [] ]));
  const link = (from, to) => {
    if (!next.has(from) || !previous.has(to)) return;
    next.get(from).push(to);
    previous.get(to).push(from);
  };
  for (const flow of elements.filter(e => is(e, 'bpmn:SequenceFlow'))) {
    link(flow.sourceRef, flow.targetRef);
  }
  for (const node of nodes) {
    // a boundary event becomes active with its host
    if (is(node, 'bpmn:BoundaryEvent') && node.attachedToRef) link(node.attachedToRef, node);
  }
  // compensation handlers are reached through associations
  for (const association of container.artifacts || []) {
    if (is(association, 'bpmn:Association')) link(association.sourceRef, association.targetRef);
  }

  const walk = (seeds, edges) => {
    const seen = new Set(seeds);
    const queue = [ ...seeds ];
    while (queue.length) {
      for (const neighbour of edges.get(queue.shift()) || []) {
        if (!seen.has(neighbour)) {
          seen.add(neighbour);
          queue.push(neighbour);
        }
      }
    }
    return seen;
  };

  const starts = nodes.filter(n =>
    is(n, 'bpmn:StartEvent') || (is(n, 'bpmn:SubProcess') && n.triggeredByEvent) ||
    (previous.get(n).length === 0 && !is(n, 'bpmn:BoundaryEvent'))
  );
  const ends = nodes.filter(n =>
    is(n, 'bpmn:EndEvent') || (is(n, 'bpmn:SubProcess') && n.triggeredByEvent) ||
    n.isForCompensation || next.get(n).length === 0
  );
  const fromStart = walk(starts, next);
  const toEnd = walk(ends, previous);

  for (const node of nodes) {
    if (!fromStart.has(node)) {
      report('error', 'model/reachability', node, `${typeName(node)} can never be reached from a start event.`);
    } else if (!toEnd.has(node)) {
      report('error', 'model/reachability', node,
        `No path leads from ${typeName(node)} to an end event (endless loop or dead end).`);
    }
    if (is(node, 'bpmn:SubProcess')) checkReachability(node, report);
  }
}

/**
 * Split / join mismatches. The local engine is lenient about them, real engines are not:
 *  - exclusive split joined by a parallel gateway  -> the join waits forever (deadlock)
 *  - parallel split merged by an exclusive gateway -> everything after it runs twice
 */
function checkGatewayPairs(container, report) {
  const elements = container.flowElements || [];
  const nodes = elements.filter(e => is(e, 'bpmn:FlowNode'));
  for (const node of nodes) {
    if (is(node, 'bpmn:SubProcess')) checkGatewayPairs(node, report);
  }

  // edges: sequence flows plus host -> boundary event
  const edges = [];
  for (const flow of elements.filter(e => is(e, 'bpmn:SequenceFlow'))) {
    if (flow.sourceRef && flow.targetRef) edges.push({ from: flow.sourceRef, to: flow.targetRef, flow });
  }
  for (const node of nodes) {
    if (is(node, 'bpmn:BoundaryEvent') && node.attachedToRef) {
      edges.push({ from: node.attachedToRef, to: node, boundary: node });
    }
  }
  const out = new Map(nodes.map(n => [ n, [] ]));
  const inc = new Map(nodes.map(n => [ n, [] ]));
  for (const edge of edges) {
    if (!out.has(edge.from) || !inc.has(edge.to)) continue;
    out.get(edge.from).push(edge);
    inc.get(edge.to).push(edge);
  }

  // ignore loop-closing edges
  const state = new Map();
  const visit = node => {
    state.set(node, 'open');
    for (const edge of out.get(node)) {
      const seen = state.get(edge.to);
      if (seen === 'open') edge.back = true;
      else if (!seen) visit(edge.to);
    }
    state.set(node, 'done');
  };
  nodes.filter(n => inc.get(n).length === 0).forEach(visit);
  nodes.forEach(n => { if (!state.has(n)) visit(n); });
  const forward = node => out.get(node).filter(e => !e.back);

  const reachCache = new Map();
  const reach = node => {
    if (reachCache.has(node)) return reachCache.get(node);
    const set = new Set([ node ]);
    reachCache.set(node, set);
    for (const edge of forward(node)) reach(edge.to).forEach(n => set.add(n));
    return set;
  };

  // how two branches leaving the same node relate: taken together or one of them
  const pairKind = (node, x, y) => {
    if (is(node, 'bpmn:ParallelGateway')) return 'parallel';
    if (isAny(node, [ 'bpmn:ExclusiveGateway', 'bpmn:EventBasedGateway' ])) return 'exclusive';
    if (is(node, 'bpmn:Gateway')) return 'inclusive';
    // an activity: a non-interrupting boundary event runs beside everything else,
    // an interrupting one replaces the normal flow (and other interrupting ones)
    const beside = edge => edge.boundary && edge.boundary.cancelActivity === false;
    if (beside(x) || beside(y)) return 'parallel';
    if (x.boundary || y.boundary) return 'exclusive';
    return 'parallel';
  };
  const splits = nodes.filter(node => forward(node).length > 1);

  for (const join of nodes) {
    const parallelJoin = is(join, 'bpmn:ParallelGateway');
    const exclusiveMerge = is(join, 'bpmn:ExclusiveGateway');
    if (!parallelJoin && !exclusiveMerge) continue;
    const incoming = inc.get(join).filter(e => !e.back);
    if (incoming.length < 2) continue;

    const culprits = new Set();
    for (let i = 0; i < incoming.length; i++) {
      for (let j = i + 1; j < incoming.length; j++) {
        const a = incoming[i].from;
        const b = incoming[j].from;
        // splits that send the two branches down different outgoing edges
        const common = [];
        for (const node of splits) {
          const edgesOut = forward(node);
          const toA = edgesOut.filter(e => reach(e.to).has(a) || e.to === a);
          const toB = edgesOut.filter(e => reach(e.to).has(b) || e.to === b);
          const kinds = new Set();
          for (const x of toA) {
            for (const y of toB) {
              if (x !== y) kinds.add(pairKind(node, x, y));
            }
          }
          if (kinds.size) common.push({ node, kinds });
        }
        const nearest = common.filter(({ node }) =>
          !common.some(other => other.node !== node && reach(node).has(other.node)));
        for (const split of nearest) {
          // only certain when every way the branches part is of that kind
          if (parallelJoin && split.kinds.size === 1 && split.kinds.has('exclusive')) culprits.add(split.node);
          if (exclusiveMerge && split.kinds.size === 1 && split.kinds.has('parallel')) culprits.add(split.node);
        }
      }
    }
    for (const split of culprits) {
      if (parallelJoin) {
        report('error', 'model/gateway-mismatch', join,
          `Parallel join waits for all branches, but ${split.id} activates only one of them: the process deadlocks here.`,
          'join exclusive branches with an exclusive gateway (or split with a parallel gateway)');
      } else {
        report('warn', 'model/gateway-mismatch', join,
          `Exclusive gateway merges branches that ${split.id} runs in parallel: everything after it executes once per branch.`,
          'synchronize parallel branches with a parallel gateway');
      }
    }
  }
}
