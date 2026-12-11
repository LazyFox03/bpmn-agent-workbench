// `describe`: a compact, DI-free outline of a diagram. Cheaper to read than the XML and
// the quickest way to review structure, conditions and embedded code.
import { is, isAny, typeName } from './util.mjs';
import { processesOf, collaborationOf } from './model.mjs';
import { SERVICE_EXPRESSION } from './check/code-rules.mjs';

function eventKind(element) {
  const definition = (element.eventDefinitions || [])[0];
  if (!definition) return '';
  const kind = definition.$type.replace(/^bpmn:|EventDefinition$/g, '').toLowerCase();
  const detail =
    (definition.messageRef && definition.messageRef.name) ||
    (definition.errorRef && (definition.errorRef.errorCode || definition.errorRef.name)) ||
    (definition.signalRef && definition.signalRef.name) ||
    (definition.timeDuration && definition.timeDuration.body) ||
    (definition.timeDate && definition.timeDate.body) ||
    (definition.timeCycle && definition.timeCycle.body) || '';
  return detail ? `${kind} ${detail}` : kind;
}

function orderNodes(nodes, flows) {
  const outgoing = new Map(nodes.map(n => [ n, [] ]));
  const hasIncoming = new Set();
  for (const flow of flows) {
    const source = is(flow.sourceRef, 'bpmn:BoundaryEvent') ? flow.sourceRef.attachedToRef : flow.sourceRef;
    if (outgoing.has(source)) outgoing.get(source).push(flow.targetRef);
    hasIncoming.add(flow.targetRef);
  }
  const visited = new Set();
  const postorder = [];
  const visit = node => {
    if (visited.has(node) || !outgoing.has(node)) return;
    visited.add(node);
    for (const target of [ ...outgoing.get(node) ].reverse()) visit(target);
    postorder.push(node);
  };
  const starts = nodes.filter(n => !hasIncoming.has(n) && !is(n, 'bpmn:BoundaryEvent'));
  for (const start of [ ...starts ].reverse()) visit(start);
  for (const node of [ ...nodes ].reverse()) visit(node);
  return postorder.reverse();
}

function indent(text, prefix) {
  return text.split('\n').map(line => prefix + line).join('\n');
}

function describeContainer(container, options, depth, lines) {
  const pad = '  '.repeat(depth);
  const elements = container.flowElements || [];
  const flows = elements.filter(e => is(e, 'bpmn:SequenceFlow'));
  const boundaries = elements.filter(e => is(e, 'bpmn:BoundaryEvent'));
  const nodes = orderNodes(
    elements.filter(e => is(e, 'bpmn:FlowNode') && !is(e, 'bpmn:BoundaryEvent')), flows
  );
  const laneOf = new Map();
  for (const set of container.laneSets || []) {
    for (const lane of set.lanes || []) {
      for (const ref of lane.flowNodeRef || []) laneOf.set(ref, lane.name || lane.id);
    }
  }

  const describeFlows = (element, prefix) => {
    const outgoing = flows.filter(f => f.sourceRef === element);
    for (const flow of outgoing) {
      const parts = [];
      if (flow.name) parts.push(`[${flow.name}]`);
      if (element.default === flow) parts.push('(default)');
      if (flow.conditionExpression) {
        const body = String(flow.conditionExpression.body || '').trim().replace(/\s+/g, ' ');
        const script = /^next\(\s*null\s*,\s*(.*)\)\s*;?$/.exec(body);
        parts.push(`if ${script ? script[1] : body}`);
      }
      lines.push(`${prefix}→ ${flow.targetRef ? flow.targetRef.id : '?'}${parts.length ? '  ' + parts.join(' ') : ''}  (${flow.id})`);
    }
  };

  for (const node of nodes) {
    const tags = [];
    const kind = is(node, 'bpmn:Event') ? eventKind(node) : '';
    if (kind) tags.push(kind);
    const service = SERVICE_EXPRESSION.exec(node.implementation || '');
    if (service) tags.push(`service=${service[1]}`);
    if (node.calledElement) tags.push(`calls=${node.calledElement}`);
    if (node.loopCharacteristics) {
      tags.push(node.loopCharacteristics.isSequential ? 'multi-instance sequential' : 'multi-instance');
    }
    if (node.triggeredByEvent) tags.push('event sub-process');
    if (laneOf.has(node)) tags.push(`lane=${laneOf.get(node)}`);
    const name = node.name ? ` "${node.name}"` : '';
    const first = typeName(node);
    lines.push(`${pad}${node.id}  ${first[0].toLowerCase()}${first.slice(1)}${name}${tags.length ? '  {' + tags.join(', ') + '}' : ''}`);

    for (const documentation of node.documentation || []) {
      const text = String(documentation.text || '').trim().replace(/\s+/g, ' ');
      if (text) lines.push(`${pad}    about: ${text}`);
    }
    if (is(node, 'bpmn:ScriptTask') && node.script) {
      const body = String(node.script).replace(/^\s*\n|\s+$/g, '');
      const count = body.split('\n').length;
      if (options.scripts) {
        lines.push(`${pad}    script (${node.scriptFormat || '?'}):`);
        lines.push(indent(dedent(body), `${pad}    | `));
      } else {
        lines.push(`${pad}    script: ${node.scriptFormat || '?'}, ${count} line(s)`);
      }
    }
    if (isAny(node, [ 'bpmn:SubProcess' ]) && (node.flowElements || []).length) {
      describeContainer(node, options, depth + 2, lines);
    }
    describeFlows(node, `${pad}    `);
    for (const boundary of boundaries.filter(b => b.attachedToRef === node)) {
      const interrupting = boundary.cancelActivity === false ? 'non-interrupting' : 'interrupting';
      lines.push(`${pad}    ⚑ ${boundary.id}  boundary${boundary.name ? ` "${boundary.name}"` : ''}  {${eventKind(boundary)}, ${interrupting}}`);
      describeFlows(boundary, `${pad}        `);
    }
  }

  for (const artifact of container.artifacts || []) {
    if (is(artifact, 'bpmn:TextAnnotation')) {
      const link = (container.artifacts || []).find(a =>
        is(a, 'bpmn:Association') && (a.sourceRef === artifact || a.targetRef === artifact));
      const other = link && (link.sourceRef === artifact ? link.targetRef : link.sourceRef);
      lines.push(`${pad}note${other ? ` on ${other.id}` : ''}: ${String(artifact.text || '').trim()}`);
    }
  }
}

function dedent(text) {
  const lines = text.split('\n');
  const indents = lines.filter(l => l.trim()).map(l => /^\s*/.exec(l)[0].length);
  const cut = indents.length ? Math.min(...indents) : 0;
  return lines.map(l => l.slice(cut)).join('\n');
}

export function describe(definitions, { profile, scripts = false } = {}) {
  const lines = [];
  const collaboration = collaborationOf(definitions);

  if (collaboration) {
    lines.push(`collaboration ${collaboration.id}`);
    for (const participant of collaboration.participants || []) {
      const kind = participant.processRef ? `process ${participant.processRef.id}` : 'black box';
      lines.push(`  pool ${participant.id} "${participant.name || ''}"  (${kind})`);
    }
    for (const flow of collaboration.messageFlows || []) {
      lines.push(`  message ${flow.sourceRef && flow.sourceRef.id} ⇢ ${flow.targetRef && flow.targetRef.id}${flow.name ? `  [${flow.name}]` : ''}  (${flow.id})`);
    }
    lines.push('');
  }

  for (const process of processesOf(definitions)) {
    const flags = [ process.isExecutable ? 'executable' : 'not executable' ];
    if (profile) flags.push(`profile ${profile}`);
    lines.push(`process ${process.id} "${process.name || ''}"  (${flags.join(', ')})`);
    for (const documentation of process.documentation || []) {
      const text = String(documentation.text || '').trim().replace(/\s+/g, ' ');
      if (text) lines.push(`  about: ${text}`);
    }
    const services = [ ...new Set((process.flowElements || []).flatMap(function collect(element) {
      const own = SERVICE_EXPRESSION.exec(element.implementation || '');
      return [ ...(own ? [ own[1] ] : []), ...(element.flowElements || []).flatMap(collect) ];
    })) ];
    if (services.length) lines.push(`  services: ${services.join(', ')}`);
    describeContainer(process, { scripts }, 1, lines);
    lines.push('');
  }

  const roots = definitions.rootElements.filter(e =>
    isAny(e, [ 'bpmn:Message', 'bpmn:Error', 'bpmn:Signal', 'bpmn:Escalation' ]));
  if (roots.length) {
    lines.push('declarations');
    for (const root of roots) {
      const code = root.errorCode ? `  code=${root.errorCode}` : '';
      lines.push(`  ${root.id}  ${typeName(root).toLowerCase()} "${root.name || ''}"${code}`);
    }
  }
  return lines.join('\n').replace(/\n+$/, '\n');
}
