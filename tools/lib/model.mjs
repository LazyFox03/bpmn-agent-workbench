// Parsing, normalising and serialising BPMN 2.0 XML with bpmn-moddle.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { BpmnModdle } from 'bpmn-moddle';

import { is, walkFlowElements } from './util.mjs';

const require = createRequire(import.meta.url);
const zeebe = require('zeebe-bpmn-moddle/resources/zeebe.json');

export function createModdle() {
  return new BpmnModdle({ zeebe });
}

/**
 * Parse BPMN XML.
 *
 * @returns {Promise<{ definitions, elementsById, warnings: string[], moddle }>}
 */
export async function parseBpmn(xml) {
  const moddle = createModdle();
  const { rootElement, elementsById, warnings } = await moddle.fromXML(xml);
  if (!is(rootElement, 'bpmn:Definitions')) {
    throw new Error(`root element is <${rootElement.$type}>, expected <bpmn:definitions>`);
  }
  if (!rootElement.rootElements) rootElement.rootElements = [];
  // `incoming` / `outgoing` are derived data (see normalizeFlowRefs); dangling entries
  // are reported once by the stale-flow-refs rule instead of one warning per reference
  const relevant = warnings.filter(w => !/^bpmn:(incoming|outgoing)$/.test(w.property || ''));
  // problems inside the drawing (BPMNDI) vanish when the layout is regenerated
  const isDiagram = w => /^(bpmndi|dc|di):/.test((w.element && w.element.$type) || '');
  return {
    definitions: rootElement,
    elementsById,
    warnings: relevant.map(w => String(w.message || w)),
    modelWarnings: relevant.filter(w => !isDiagram(w)).map(w => String(w.message || w)),
    danglingFlowRefs: warnings.length - relevant.length,
    moddle
  };
}

export async function loadBpmn(file) {
  const xml = fs.readFileSync(file, 'utf8');
  return { xml, ...(await parseBpmn(xml)) };
}

export function processesOf(definitions) {
  return definitions.rootElements.filter(e => is(e, 'bpmn:Process'));
}

export function collaborationOf(definitions) {
  return definitions.rootElements.find(e => is(e, 'bpmn:Collaboration'));
}

/**
 * Rebuild `incoming` / `outgoing` of every flow node from the sequence flows, in
 * document order. Authors (agents) only write `sourceRef` / `targetRef`; the redundant
 * child elements are derived so they can never be out of sync.
 */
export function normalizeFlowRefs(definitions) {
  const stale = [];
  let written = 0;
  const same = (a, b) => a.length === b.length && a.every((item, index) => item === b[index]);

  for (const process of processesOf(definitions)) {
    const visitContainer = container => {
      const flows = (container.flowElements || []).filter(e => is(e, 'bpmn:SequenceFlow'));
      for (const element of container.flowElements || []) {
        if (is(element, 'bpmn:FlowNode')) {
          const incoming = flows.filter(f => f.targetRef === element);
          const outgoing = flows.filter(f => f.sourceRef === element);
          const before = [ element.incoming || [], element.outgoing || [] ];
          written += before[0].length + before[1].length;
          if (!same(before[0], incoming) || !same(before[1], outgoing)) stale.push(element.id);
          element.incoming = incoming;
          element.outgoing = outgoing;
        }
        if (is(element, 'bpmn:SubProcess')) visitContainer(element);
      }
    };
    visitContainer(process);
  }
  // a file without any incoming / outgoing children is simply not formatted yet
  return written > 0 ? stale : [];
}

/** All flow elements of all processes, depth first. */
export function allFlowElements(definitions) {
  const result = [];
  for (const process of processesOf(definitions)) {
    walkFlowElements(process, (element, container, depth) => {
      result.push({ element, container, process, depth });
    });
  }
  return result;
}

const ENTITIES = { '&lt;': '<', '&gt;': '>', '&amp;': '&', '&quot;': '"', '&apos;': '\'' };

const unescape = body => body.replace(/&(?:lt|gt|amp|quot|apos);/g, entity => ENTITIES[entity]);

/**
 * moddle escapes text bodies with entities, which makes embedded code unreadable
 * (`a &amp;&amp; b &lt; c`). Code always goes into CDATA sections: script bodies,
 * conditions written in a script language, and any other text that needed escaping.
 */
export function useCdata(xml) {
  const wrap = (open, body, close) => {
    const text = unescape(body);
    if (!text.trim() || text.includes(']]>')) return `${open}${body}${close}`;
    return `${open}<![CDATA[${text}]]>${close}`;
  };
  return xml
    .replace(/(<(?:\w+:)?script>)([^<>]+)(<\/(?:\w+:)?script>)/g, (m, open, body, close) => wrap(open, body, close))
    .replace(
      /(<(?:\w+:)?conditionExpression\b[^>]*\blanguage="[^"]*"[^>]*>)([^<>]+)(<\/(?:\w+:)?conditionExpression>)/g,
      (m, open, body, close) => wrap(open, body, close)
    )
    .replace(
      />([^<>]*&(?:lt|gt|amp|quot|apos);[^<>]*)<\//g,
      (m, body) => wrap('>', body, '</')
    );
}

export async function serializeBpmn(definitions, moddle = createModdle()) {
  const { xml } = await moddle.toXML(definitions, { format: true });
  return useCdata(xml).replace(/\r\n/g, '\n').replace(/\n*$/, '\n');
}

/**
 * Replace all diagrams with a single freshly generated one.
 *
 * @param {object} layout result of a layout engine: { plane, shapes, edges }
 */
export function writeDiagram(definitions, moddle, layout) {
  const bounds = rect => moddle.create('dc:Bounds', {
    x: rect.x, y: rect.y, width: rect.width, height: rect.height
  });
  const label = rect => (rect ? moddle.create('bpmndi:BPMNLabel', { bounds: bounds(rect) }) : undefined);

  const planeElements = [];
  for (const shape of layout.shapes) {
    const attrs = {
      id: `${shape.element.id}_di`,
      bpmnElement: shape.element,
      bounds: bounds(shape.bounds)
    };
    if (shape.isExpanded !== undefined) attrs.isExpanded = shape.isExpanded;
    if (shape.isHorizontal !== undefined) attrs.isHorizontal = shape.isHorizontal;
    if (is(shape.element, 'bpmn:ExclusiveGateway')) attrs.isMarkerVisible = true;
    if (shape.label) attrs.label = label(shape.label);
    planeElements.push(moddle.create('bpmndi:BPMNShape', attrs));
  }
  for (const edge of layout.edges) {
    const attrs = {
      id: `${edge.element.id}_di`,
      bpmnElement: edge.element,
      waypoint: edge.waypoints.map(p => moddle.create('dc:Point', { x: p.x, y: p.y }))
    };
    if (edge.label) attrs.label = label(edge.label);
    planeElements.push(moddle.create('bpmndi:BPMNEdge', attrs));
  }

  const plane = moddle.create('bpmndi:BPMNPlane', {
    id: `${layout.plane.id}_plane`,
    bpmnElement: layout.plane,
    planeElement: planeElements
  });
  const diagram = moddle.create('bpmndi:BPMNDiagram', {
    id: `${layout.plane.id}_diagram`,
    plane
  });
  for (const element of planeElements) element.$parent = plane;
  plane.$parent = diagram;
  diagram.$parent = definitions;
  definitions.diagrams = [ diagram ];
}

/** Index of DI by semantic element: { shapes: Map, edges: Map, planes: [], planeOf: Map } */
export function indexDiagram(definitions) {
  const shapes = new Map();
  const edges = new Map();
  const planes = [];
  const planeOf = new Map(); // semantic element -> plane it is drawn on
  for (const diagram of definitions.diagrams || []) {
    const plane = diagram.plane;
    if (!plane) continue;
    planes.push(plane);
    for (const di of plane.planeElement || []) {
      if (!di.bpmnElement) continue;
      if (is(di, 'bpmndi:BPMNShape')) shapes.set(di.bpmnElement, di);
      if (is(di, 'bpmndi:BPMNEdge')) edges.set(di.bpmnElement, di);
      planeOf.set(di.bpmnElement, plane);
    }
  }
  return { shapes, edges, planes, planeOf };
}
