// Geometry rules on the diagram interchange (BPMNDI): completeness, docking,
// flows running through shapes, containment, crossings.
import {
  is, isAny, typeName, taskLabelFit, wrapText, LABEL_FONT, segmentHitsRect, segmentsCross, rectsOverlap
} from '../util.mjs';
import { processesOf, collaborationOf, allFlowElements, indexDiagram } from '../model.mjs';

const LAYOUT_HINT = 'run `npm run bpmn -- layout <file>` to regenerate the layout';

export function checkLayout(definitions) {
  const issues = [];
  const report = (severity, rule, element, message, hint) => {
    issues.push({ severity, rule, id: element && element.id ? element.id : null, message, hint });
  };

  const { shapes, edges, planeOf } = indexDiagram(definitions);
  // collapsed sub-processes are drawn on their own plane: only compare within a plane
  const samePlane = (a, b) => planeOf.get(a) === planeOf.get(b);
  const collaboration = collaborationOf(definitions);
  const flowElements = allFlowElements(definitions);

  // --- completeness ------------------------------------------------------------------------
  const needShape = [
    ...flowElements.map(e => e.element).filter(e =>
      isAny(e, [ 'bpmn:FlowNode', 'bpmn:DataObjectReference', 'bpmn:DataStoreReference' ])),
    ...(collaboration ? collaboration.participants || [] : []),
    ...processesOf(definitions).flatMap(p => (p.laneSets || []).flatMap(set => set.lanes || [])),
    ...artifactsOf(definitions).filter(a => is(a, 'bpmn:TextAnnotation'))
  ];
  const needEdge = [
    ...flowElements.map(e => e.element).filter(e => is(e, 'bpmn:SequenceFlow')),
    ...(collaboration ? collaboration.messageFlows || [] : [])
  ];
  const missing = [
    ...needShape.filter(e => !shapes.has(e)),
    ...needEdge.filter(e => !edges.has(e))
  ];
  if (missing.length) {
    const total = needShape.length + needEdge.length;
    if (missing.length === total) {
      report('error', 'layout/missing-di', null, 'The file has no diagram (BPMNDI).', LAYOUT_HINT);
      return issues;
    }
    const sample = missing.slice(0, 6).map(e => e.id).join(', ');
    report('error', 'layout/missing-di', missing[0],
      `${missing.length} element(s) have no shape / edge in the diagram: ${sample}${missing.length > 6 ? ', ...' : ''}.`,
      LAYOUT_HINT);
  }

  const boundsOf = element => {
    const di = shapes.get(element);
    const b = di && di.bounds;
    return b ? { x: b.x, y: b.y, width: b.width, height: b.height } : null;
  };
  const isContainer = element =>
    isAny(element, [ 'bpmn:Participant', 'bpmn:Lane' ]) ||
    (is(element, 'bpmn:SubProcess') && shapes.get(element) && shapes.get(element).isExpanded !== false);
  const ancestors = element => {
    const list = [];
    for (let parent = element.$parent; parent; parent = parent.$parent) list.push(parent);
    return list;
  };

  // --- containment -------------------------------------------------------------------------
  for (const { element } of flowElements) {
    const box = boundsOf(element);
    if (!box || !is(element, 'bpmn:FlowNode')) continue;

    if (is(element, 'bpmn:BoundaryEvent') && element.attachedToRef) {
      const host = boundsOf(element.attachedToRef);
      if (host) {
        const cx = box.x + box.width / 2;
        const cy = box.y + box.height / 2;
        const onBorder =
          cx >= host.x - 2 && cx <= host.x + host.width + 2 &&
          cy >= host.y - 2 && cy <= host.y + host.height + 2 &&
          (Math.abs(cx - host.x) <= 4 || Math.abs(cx - (host.x + host.width)) <= 4 ||
           Math.abs(cy - host.y) <= 4 || Math.abs(cy - (host.y + host.height)) <= 4);
        if (!onBorder) {
          report('error', 'layout/boundary-position', element,
            `Boundary event is not drawn on the border of ${element.attachedToRef.id}.`, LAYOUT_HINT);
        }
      }
      continue;
    }

    const parent = element.$parent;
    if (is(parent, 'bpmn:SubProcess')) {
      const outer = boundsOf(parent);
      if (outer && samePlane(parent, element) && shapes.get(parent).isExpanded !== false && !contains(outer, box)) {
        report('error', 'layout/outside-container', element,
          `${typeName(element)} is drawn outside its sub-process ${parent.id}.`, LAYOUT_HINT);
      }
    }
  }
  if (collaboration) {
    for (const participant of collaboration.participants || []) {
      const pool = boundsOf(participant);
      if (!pool || !participant.processRef) continue;
      for (const element of participant.processRef.flowElements || []) {
        const box = boundsOf(element);
        if (box && samePlane(participant, element) && is(element, 'bpmn:FlowNode') && !contains(pool, box)) {
          report('error', 'layout/outside-container', element,
            `${typeName(element)} is drawn outside its pool ${participant.id}.`, LAYOUT_HINT);
        }
      }
    }
  }

  // --- edges -------------------------------------------------------------------------------
  const nodeShapes = [ ...shapes.keys() ].filter(e => !isAny(e, [ 'bpmn:Participant', 'bpmn:Lane' ]));
  const sequenceSegments = [];

  for (const [ element, di ] of edges) {
    const points = (di.waypoint || []).map(p => ({ x: p.x, y: p.y }));
    if (points.length < 2) {
      report('error', 'layout/edge', element, 'Edge has fewer than two waypoints.', LAYOUT_HINT);
      continue;
    }
    const isSequence = is(element, 'bpmn:SequenceFlow');
    const isMessage = is(element, 'bpmn:MessageFlow');
    if (!isSequence && !isMessage) continue;

    const source = element.sourceRef;
    const target = element.targetRef;
    const sourceBox = source && boundsOf(source);
    const targetBox = target && boundsOf(target);

    if (sourceBox && !touches(points[0], sourceBox)) {
      report('error', 'layout/edge-docking', element,
        `${typeName(element)} does not start on its source ${source.id}.`, LAYOUT_HINT);
    }
    if (targetBox && !touches(points[points.length - 1], targetBox)) {
      report('error', 'layout/edge-docking', element,
        `${typeName(element)} does not end on its target ${target.id}.`, LAYOUT_HINT);
    }

    const skip = new Set([ source, target, ...ancestors(source || element), ...ancestors(target || element) ]);
    const hit = new Set();
    let diagonal = false;
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1];
      const b = points[i];
      if (a.x !== b.x && a.y !== b.y) diagonal = true;
      if (isSequence) sequenceSegments.push({ element, a, b });
      for (const other of nodeShapes) {
        if (skip.has(other) || isContainer(other) && (skip.has(other) || containsElement(other, source, target))) continue;
        if (is(other, 'bpmn:BoundaryEvent') && (other.attachedToRef === source || other.attachedToRef === target)) continue;
        if (isAny(other, [ 'bpmn:TextAnnotation' ]) || !samePlane(other, element)) continue;
        const box = boundsOf(other);
        if (box && segmentHitsRect(a, b, box, -3)) hit.add(other);
      }
    }
    if (hit.size) {
      const names = [ ...hit ].map(e => e.id).join(', ');
      report(isSequence ? 'error' : 'warn', 'layout/flow-through-shape', element,
        `${typeName(element)} runs through ${names}.`,
        isSequence ? LAYOUT_HINT
          : 'reorder the branches (first outgoing flow = top row) so the element faces its pool, then run layout again');
    }
    if (diagonal && isSequence) {
      report('warn', 'layout/not-orthogonal', element, 'Sequence flow has diagonal segments.', LAYOUT_HINT);
    }
  }

  // --- crossings ---------------------------------------------------------------------------
  let crossings = 0;
  for (let i = 0; i < sequenceSegments.length; i++) {
    for (let j = i + 1; j < sequenceSegments.length; j++) {
      const s = sequenceSegments[i];
      const t = sequenceSegments[j];
      if (s.element === t.element || !samePlane(s.element, t.element)) continue;
      if (segmentsCross(s.a, s.b, t.a, t.b)) crossings++;
    }
  }
  const flowCount = [ ...edges.keys() ].filter(e => is(e, 'bpmn:SequenceFlow')).length;
  if (crossings > Math.max(2, Math.floor(flowCount / 8))) {
    report('warn', 'layout/crossings', null,
      `${crossings} sequence flow crossings make the diagram hard to read.`,
      'reorder outgoing flows (the first one stays on the main row), or extract a sub-process');
  }

  // --- labels ------------------------------------------------------------------------------
  const flowSegments = [];
  for (const [ element, di ] of edges) {
    if (!isAny(element, [ 'bpmn:SequenceFlow', 'bpmn:MessageFlow' ])) continue;
    const points = (di.waypoint || []).map(p => ({ x: p.x, y: p.y }));
    for (let i = 1; i < points.length; i++) flowSegments.push({ element, a: points[i - 1], b: points[i] });
  }
  const labels = [];
  for (const [ element, di ] of [ ...shapes, ...edges ]) {
    const bounds = di.label && di.label.bounds;
    if (bounds) labels.push({ element, box: { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height } });
  }
  for (const { element, box } of labels) {
    for (const other of nodeShapes) {
      if (other === element || isContainer(other) || !samePlane(other, element)) continue;
      if (is(other, 'bpmn:BoundaryEvent') && other.attachedToRef === element) continue;
      const otherBox = boundsOf(other);
      if (otherBox && rectsOverlap(box, otherBox, -2)) {
        report('warn', 'layout/label-overlap', element, `Label of ${element.id} overlaps ${other.id}.`,
          'shorten the label, or reorder the branches and run layout again');
        break;
      }
    }
    const through = flowSegments.find(segment =>
      segment.element !== element && samePlane(segment.element, element) &&
      segmentHitsRect(segment.a, segment.b, box, -2));
    if (through) {
      report('warn', 'layout/label-overlap', element,
        `${through.element.id} runs through the label of ${element.id}.`,
        'shorten the label, or reorder the branches and run layout again');
    }
  }

  // names that do not fit their box: a word cut in the middle, text over the type icon
  for (const [ element, di ] of shapes) {
    if (!element.name || !di.bounds) continue;
    if (is(element, 'bpmn:Activity') && !isContainer(element)) {
      const fit = taskLabelFit(element.name, di.bounds.width, di.bounds.height);
      const problem =
        (fit.broken.length && `the word "${fit.broken[0]}" is cut in the middle`) ||
        (fit.overflows && `${fit.lines} lines do not fit the box`) ||
        (fit.hitsIcon && `${fit.lines} lines run into the task icon`);
      if (problem) {
        report('warn', 'layout/label-fit', element,
          `Name "${element.name}": ${problem}.`,
          'run layout (it sizes the box to the name); if the warning stays, shorten the name to object + verb');
      }
    }
    const labelBounds = di.label && di.label.bounds;
    if (labelBounds && isAny(element, [ 'bpmn:Event', 'bpmn:Gateway' ])) {
      const cut = wrapText(element.name, labelBounds.width, LABEL_FONT).broken;
      if (cut.length) {
        report('warn', 'layout/label-fit', element,
          `Label "${element.name}": the word "${cut[0]}" is cut in the middle.`,
          'run layout again; if the warning stays, shorten the label');
      }
    }
  }

  return issues;
}

function artifactsOf(definitions) {
  const result = [];
  const visit = container => {
    result.push(...(container.artifacts || []));
    for (const element of container.flowElements || []) {
      if (is(element, 'bpmn:SubProcess')) visit(element);
    }
  };
  processesOf(definitions).forEach(visit);
  const collaboration = collaborationOf(definitions);
  if (collaboration) result.push(...(collaboration.artifacts || []));
  return result;
}

function contains(outer, inner) {
  return inner.x >= outer.x - 1 && inner.y >= outer.y - 1 &&
    inner.x + inner.width <= outer.x + outer.width + 1 &&
    inner.y + inner.height <= outer.y + outer.height + 1;
}

function containsElement(container, ...elements) {
  return elements.some(element => {
    for (let parent = element && element.$parent; parent; parent = parent.$parent) {
      if (parent === container) return true;
    }
    return false;
  });
}

function touches(point, box, tolerance = 3) {
  return point.x >= box.x - tolerance && point.x <= box.x + box.width + tolerance &&
    point.y >= box.y - tolerance && point.y <= box.y + box.height + tolerance;
}
