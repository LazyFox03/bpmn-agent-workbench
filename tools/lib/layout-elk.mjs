// ELK-based layout for BPMN processes: layered left-to-right placement with orthogonal
// routing, expanded sub-processes, boundary events, pools with message flows, annotations
// and data references.
//
// The layout is fully regenerated from the semantic model. Document order is the only
// "knob": the first outgoing sequence flow of a node is treated as the happy path and
// continues straight; later flows branch off below and above.
import ELK from 'elkjs/lib/elk.bundled.js';

import {
  is, isAny, labelSize, taskSize, isExpandedSubProcess, segmentHitsRect, rectsOverlap
} from './util.mjs';

const elk = new ELK();

const EVENT = 36;
const GATEWAY = 50;
const TASK = { width: 100, height: 80 };
const DATA_OBJECT = { width: 36, height: 50 };
const DATA_STORE = { width: 50, height: 50 };
const SUB_PADDING = { top: 40, left: 30, right: 30, bottom: 30 };
const POOL_HEADER = 30;
const POOL_PADDING = { top: 30, left: 50, right: 50, bottom: 30 };
const BLACK_BOX_POOL_HEIGHT = 60;
const POOL_GAP = 60;

const LAYOUT_OPTIONS = {
  'elk.algorithm': 'layered',
  'elk.direction': 'RIGHT',
  'elk.edgeRouting': 'ORTHOGONAL',
  'elk.layered.spacing.nodeNodeBetweenLayers': '60',
  'elk.layered.spacing.edgeNodeBetweenLayers': '30',
  'elk.layered.spacing.edgeEdgeBetweenLayers': '20',
  'elk.spacing.nodeNode': '50',
  'elk.spacing.edgeNode': '30',
  'elk.spacing.edgeEdge': '20',
  'elk.spacing.componentComponent': '60',
  'elk.layered.nodePlacement.strategy': 'NETWORK_SIMPLEX',
  'elk.layered.nodePlacement.favorStraightEdges': 'true',
  'elk.layered.cycleBreaking.strategy': 'MODEL_ORDER',
  'elk.layered.considerModelOrder.strategy': 'NODES_AND_EDGES',
  'elk.layered.crossingMinimization.forceNodeModelOrder': 'false',
  'elk.layered.feedbackEdges': 'true',
  'elk.layered.mergeEdges': 'false',
  'elk.separateConnectedComponents': 'true',
  'elk.padding': '[top=0,left=0,bottom=0,right=0]'
};

// second pass for lanes: positions are given, ELK only routes
const PINNED_OPTIONS = {
  'elk.layered.cycleBreaking.strategy': 'INTERACTIVE',
  'elk.layered.layering.strategy': 'INTERACTIVE',
  'elk.layered.crossingMinimization.strategy': 'INTERACTIVE',
  'elk.layered.nodePlacement.strategy': 'INTERACTIVE',
  'elk.layered.considerModelOrder.strategy': 'NONE',
  'elk.layered.interactiveReferencePoint': 'TOP_LEFT'
};
const LANE_PADDING = 45;
const LANE_ROW_GAP = 60;
const LANE_MARGIN = 30;
const LANE_HEADER = 30;

/** Flat list of lanes of a process, or null. Nested lane sets are not handled here. */
function lanesOf(container) {
  const lanes = (container.laneSets || []).flatMap(set => set.lanes || []);
  if (!lanes.length) return null;
  if (lanes.some(lane => lane.childLaneSet && (lane.childLaneSet.lanes || []).length)) return null;
  return lanes;
}

/**
 * Can this definitions tree be handled by the ELK engine? Lanes must be flat and live
 * in a pool; anything else goes to the grid engine.
 */
export function elkSupports(definitions) {
  const processes = definitions.rootElements.filter(e => is(e, 'bpmn:Process'));
  const collaboration = definitions.rootElements.find(e => is(e, 'bpmn:Collaboration'));

  for (const process of processes) {
    const lanes = (process.laneSets || []).flatMap(set => set.lanes || []);
    if (!lanes.length) continue;
    if (!lanesOf(process)) return { supported: false, reason: 'nested lanes' };
    const pooled = collaboration && (collaboration.participants || []).some(p => p.processRef === process);
    if (!pooled) return { supported: false, reason: 'lanes without a pool' };
  }
  return { supported: true };
}

/**
 * Compute a fresh layout. Returns absolute geometry, the caller writes the DI.
 *
 * @returns {Promise<{ plane: object, shapes: Array, edges: Array }>}
 */
export async function layoutWithElk(definitions) {
  const processes = definitions.rootElements.filter(e => is(e, 'bpmn:Process'));
  const collaboration = definitions.rootElements.find(e => is(e, 'bpmn:Collaboration'));

  const out = { plane: collaboration || processes[0], shapes: [], edges: [] };

  if (!collaboration) {
    const scope = await layoutScope(processes[0]);
    emitScope(scope, 150, 80, out);
    return out;
  }

  const participants = collaboration.participants || [];
  const whiteBoxes = participants.filter(p => p.processRef);
  const blackBoxes = participants.filter(p => !p.processRef);

  // white-box pools are stacked in document order
  const scopes = [];
  for (const participant of whiteBoxes) {
    scopes.push({ participant, scope: await layoutScope(participant.processRef) });
  }
  const headerOf = scope => POOL_HEADER + (scope.lanes ? LANE_HEADER : 0);
  const poolWidth = Math.max(600, ...scopes.map(({ scope }) =>
    headerOf(scope) + POOL_PADDING.left + scope.width + POOL_PADDING.right));

  let whiteY = 0;
  for (const entry of scopes) {
    // lanes bring their own vertical padding
    const padTop = entry.scope.lanes ? 0 : POOL_PADDING.top;
    const padBottom = entry.scope.lanes ? 0 : POOL_PADDING.bottom;
    entry.y = whiteY;
    entry.height = padTop + entry.scope.height + padBottom;
    emitScope(entry.scope, headerOf(entry.scope) + POOL_PADDING.left, whiteY + padTop, out);
    for (const lane of entry.scope.lanes || []) {
      out.shapes.push({
        element: lane.element,
        isHorizontal: true,
        lane: true,
        bounds: {
          x: POOL_HEADER, y: whiteY + lane.top,
          width: poolWidth - POOL_HEADER, height: lane.bottom - lane.top
        }
      });
    }
    whiteY += entry.height + POOL_GAP;
  }
  const whiteHeight = Math.max(0, whiteY - POOL_GAP);

  const sides = choosePoolSides(collaboration, participants, whiteBoxes, blackBoxes, out);
  const above = blackBoxes.filter(p => sides.get(p) === 'above');
  const below = blackBoxes.filter(p => sides.get(p) === 'below');

  // stack: black boxes above, white-box pools, black boxes below
  const offset = above.length * (BLACK_BOX_POOL_HEIGHT + POOL_GAP);
  for (const shape of out.shapes) {
    shape.bounds.y += offset;
    if (shape.label) shape.label.y += offset;
  }
  for (const edge of out.edges) {
    edge.waypoints.forEach(p => { p.y += offset; });
    if (edge.label) edge.label.y += offset;
  }

  const poolBounds = new Map();
  above.forEach((participant, index) => {
    poolBounds.set(participant, {
      x: 0, y: index * (BLACK_BOX_POOL_HEIGHT + POOL_GAP),
      width: poolWidth, height: BLACK_BOX_POOL_HEIGHT
    });
  });
  for (const entry of scopes) {
    poolBounds.set(entry.participant, {
      x: 0, y: offset + entry.y, width: poolWidth, height: entry.height
    });
  }
  below.forEach((participant, index) => {
    poolBounds.set(participant, {
      x: 0,
      y: offset + whiteHeight + (scopes.length ? POOL_GAP : 0) + index * (BLACK_BOX_POOL_HEIGHT + POOL_GAP),
      width: poolWidth, height: BLACK_BOX_POOL_HEIGHT
    });
  });

  // containers first: pools, then lanes, then everything inside
  const laneShapes = out.shapes.filter(shape => shape.lane);
  out.shapes = [
    ...[ ...poolBounds ].map(([ participant, bounds ]) => ({ element: participant, bounds, isHorizontal: true })),
    ...laneShapes,
    ...out.shapes.filter(shape => !shape.lane)
  ];

  routeMessageFlows(collaboration, out);
  moveLabelsOffMessageFlows(collaboration, out);
  return out;
}

/** Labels placed before the message flows were routed may now lie under one of them. */
function moveLabelsOffMessageFlows(collaboration, out) {
  const messageEdges = out.edges.filter(e => is(e.element, 'bpmn:MessageFlow'));
  const segments = edge => edge.waypoints.slice(1).map((p, i) => [ edge.waypoints[i], p ]);
  const hits = (edges, rect) => edges.some(edge =>
    segments(edge).some(([ a, b ]) => segmentHitsRect(a, b, rect, 1)));
  const isFree = (rect, owner) =>
    !hits(out.edges, rect) &&
    !out.shapes.some(s => s !== owner && !isAny(s.element, [ 'bpmn:Participant', 'bpmn:Lane' ]) &&
      !isExpandedSubProcess(s.element) && rectsOverlap(rect, s.bounds, 4)) &&
    !out.shapes.some(s => s !== owner && s.label && rectsOverlap(rect, s.label, 3)) &&
    !out.edges.some(e => e.label && rectsOverlap(rect, e.label, 3));

  for (const shape of out.shapes) {
    if (!shape.label || !hits(messageEdges, shape.label)) continue;
    const crossing = messageEdges.find(edge => hits([ edge ], shape.label));
    const x = crossing.waypoints[0].x;
    const box = shape.bounds;
    const size = { width: shape.label.width, height: shape.label.height };
    const candidates = [
      ...nodeLabelCandidates(box, size, is(shape.element, 'bpmn:BoundaryEvent')),
      // right next to the message flow, on either side
      { x: x + 6, y: shape.label.y, ...size },
      { x: x - 6 - size.width, y: shape.label.y, ...size }
    ].map(roundRect);
    shape.label = candidates.find(rect => isFree(rect, shape)) || shape.label;
  }
}

/**
 * Black-box pools go above or below the main pool. Prefer the side where their message
 * flows reach the pool border without running through other elements; document order
 * (before / after the main participant) breaks ties.
 */
function choosePoolSides(collaboration, participants, whiteBoxes, blackBoxes, out) {
  const firstWhite = whiteBoxes.length ? participants.indexOf(whiteBoxes[0]) : -1;
  const preferred = pool => (firstWhite >= 0 && participants.indexOf(pool) > firstWhite ? 'below' : 'above');
  const flows = collaboration.messageFlows || [];
  const shapeOf = element => out.shapes.find(s => s.element === element);

  const blockedCount = (pool, side) => {
    let count = 0;
    for (const flow of flows) {
      const other = flow.sourceRef === pool ? flow.targetRef : (flow.targetRef === pool ? flow.sourceRef : null);
      const shape = other && shapeOf(other);
      if (!shape) continue;
      if (!messageDock(shape, side, out, [])) count++;
      // every white-box pool between the element and the black box is crossed
      const home = whiteBoxes.findIndex(p => containsElement(p.processRef, other));
      if (home >= 0) count += 0.5 * (side === 'above' ? home : whiteBoxes.length - 1 - home);
    }
    return count;
  };

  let best = null;
  const pools = blackBoxes.slice(0, 8);
  for (let mask = 0; mask < (1 << pools.length); mask++) {
    const assignment = new Map(pools.map((pool, i) => [ pool, mask & (1 << i) ? 'below' : 'above' ]));
    let cost = 0;
    for (const side of [ 'above', 'below' ]) {
      const onSide = pools.filter(pool => assignment.get(pool) === side);
      onSide.forEach(pool => {
        cost += blockedCount(pool, side) * 10;
        if (assignment.get(pool) !== preferred(pool)) cost += 1;
      });
      // message flows of outer pools have to cross the inner ones
      cost += Math.max(0, onSide.length - 1) * 15;
    }
    if (!best || cost < best.cost) best = { cost, assignment };
  }
  const sides = best ? best.assignment : new Map();
  blackBoxes.forEach(pool => { if (!sides.has(pool)) sides.set(pool, preferred(pool)); });
  return sides;
}

function containsElement(container, element) {
  for (let parent = element && element.$parent; parent; parent = parent.$parent) {
    if (parent === container) return true;
  }
  return false;
}

/**
 * Where a message flow leaves a shape towards a pool above / below: an x on the shape
 * border from which a vertical line reaches the pool border unobstructed.
 */
function messageDock(shape, side, out, usedX) {
  const box = shape.bounds;
  const center = box.x + box.width / 2;
  const offsets = box.width >= 80 ? [ 0, -20, 20, -35, 35 ] : [ 0 ];
  const y = side === 'above' ? box.y : box.y + box.height;
  const far = side === 'above' ? y - 100000 : y + 100000;
  const contains = (outer, inner) => outer.x <= inner.x && outer.y <= inner.y &&
    outer.x + outer.width >= inner.x + inner.width && outer.y + outer.height >= inner.y + inner.height;
  const obstacles = out.shapes.filter(s =>
    s !== shape && !isAny(s.element, [ 'bpmn:Participant', 'bpmn:Lane' ]) && !contains(s.bounds, box)
  );
  const labels = [
    ...out.shapes.filter(s => s.label).map(s => s.label),
    ...(out.edges || []).filter(e => e.label).map(e => e.label)
  ];
  const clear = (x, rects, margin) => !rects.some(rect => segmentHitsRect({ x, y }, { x, y: far }, rect, margin));
  const candidates = offsets.map(offset => Math.round(center + offset)).filter(x => !usedX.includes(x));
  const free = candidates.filter(x => clear(x, obstacles.map(s => s.bounds), 4));
  // best: touches neither shapes nor labels; acceptable: runs through a label (it is moved later)
  const x = free.find(candidate => clear(candidate, labels, 2)) ?? free[0];
  return x === undefined ? null : { x, y };
}

// ---------------------------------------------------------------------------------------
// scope layout (process or sub-process)
// ---------------------------------------------------------------------------------------

async function layoutScope(container) {
  const flowElements = container.flowElements || [];
  const boundaries = flowElements.filter(e => is(e, 'bpmn:BoundaryEvent'));
  const nodes = flowElements.filter(e => is(e, 'bpmn:FlowNode') && !is(e, 'bpmn:BoundaryEvent'));
  const flows = flowElements.filter(e => is(e, 'bpmn:SequenceFlow') && e.sourceRef && e.targetRef);
  const dataRefs = flowElements.filter(
    e => isAny(e, [ 'bpmn:DataObjectReference', 'bpmn:DataStoreReference' ])
  );
  const artifacts = container.artifacts || [];

  // nested scopes first, their size is needed for the parent layout
  const children = new Map();
  for (const node of nodes) {
    if (isExpandedSubProcess(node)) {
      children.set(node, await layoutScope(node));
    }
  }

  const sizeOf = node => {
    if (children.has(node)) {
      const child = children.get(node);
      return {
        width: Math.max(TASK.width, child.width + SUB_PADDING.left + SUB_PADDING.right),
        height: Math.max(TASK.height, child.height + SUB_PADDING.top + SUB_PADDING.bottom)
      };
    }
    if (is(node, 'bpmn:Event')) return { width: EVENT, height: EVENT };
    if (is(node, 'bpmn:Gateway')) return { width: GATEWAY, height: GATEWAY };
    // tasks grow in standard steps so that no name is cut or runs into the type icon
    return taskSize(node.name);
  };

  const boundariesOf = new Map();
  for (const boundary of boundaries) {
    if (!boundary.attachedToRef) continue;
    if (!boundariesOf.has(boundary.attachedToRef)) boundariesOf.set(boundary.attachedToRef, []);
    boundariesOf.get(boundary.attachedToRef).push(boundary);
  }

  const hostOf = element => (is(element, 'bpmn:BoundaryEvent') ? element.attachedToRef : element);

  // outgoing flows per node in preference order: own flows (document order), then
  // flows of attached boundary events (exception paths)
  const outgoing = new Map(nodes.map(n => [ n, [] ]));
  const incoming = new Map(nodes.map(n => [ n, [] ]));
  for (const flow of flows.filter(f => !is(f.sourceRef, 'bpmn:BoundaryEvent'))) {
    outgoing.get(flow.sourceRef)?.push(flow);
  }
  for (const flow of flows.filter(f => is(f.sourceRef, 'bpmn:BoundaryEvent'))) {
    outgoing.get(hostOf(flow.sourceRef))?.push(flow);
  }
  for (const flow of flows) {
    incoming.get(flow.targetRef)?.push(flow);
  }

  const order = topologicalOrder(nodes, outgoing, incoming);
  const rank = new Map(order.map((n, i) => [ n, i ]));

  // --- build ELK graph -----------------------------------------------------------------
  // tip a gateway branch leaves through, when the default choice was corrected (flow -> 'N' | 'S')
  const tipOf = new Map();

  const runElk = async (pinned = null) => {
  const elkNodes = [];
  const portOf = new Map(); // `${flow.id}:source|target` -> port id

  for (const node of order) {
    const size = sizeOf(node);
    const elkNode = { id: node.id, ...size, ports: [], layoutOptions: {} };
    if (pinned && pinned.has(node)) Object.assign(elkNode, pinned.get(node));
    const out = outgoing.get(node).filter(f => f.sourceRef === node);
    const inc = incoming.get(node);
    const attached = boundariesOf.get(node) || [];

    if (isAny(node, [ 'bpmn:Event', 'bpmn:Gateway' ])) {
      // circles and diamonds: dock at the tips only
      elkNode.layoutOptions['elk.portConstraints'] = 'FIXED_POS';
      const tips = {
        W: { x: 0, y: size.height / 2 },
        E: { x: size.width, y: size.height / 2 },
        S: { x: size.width / 2, y: size.height },
        N: { x: size.width / 2, y: 0 }
      };
      const used = new Set();
      const dock = (flow, end, tip) => {
        used.add(tip);
        portOf.set(`${flow.id}:${end}`, `${node.id}__${tip}`);
      };
      inc.forEach(flow => dock(flow, 'target', 'W'));
      out.forEach((flow, index) => {
        // first branch straight on, second below, third above, then alternating
        const split = is(node, 'bpmn:Gateway') && out.length > 1;
        const tip = split && index > 0 ? (tipOf.get(flow) || (index % 2 ? 'S' : 'N')) : 'E';
        if (tip !== 'E') tipOf.set(flow, tip);
        dock(flow, 'source', tip);
      });
      for (const tip of used) {
        elkNode.ports.push({
          id: `${node.id}__${tip}`, width: 0, height: 0, ...tips[tip],
          layoutOptions: { 'elk.port.side': { W: 'WEST', E: 'EAST', S: 'SOUTH', N: 'NORTH' }[tip] }
        });
      }
    } else {
      // rectangles: flows dock at the middle of the left / right border, boundary
      // events sit on the bottom border, lined up from the right
      elkNode.layoutOptions['elk.portConstraints'] = 'FIXED_POS';
      if (inc.length) {
        const id = `${node.id}__W`;
        inc.forEach(flow => portOf.set(`${flow.id}:target`, id));
        elkNode.ports.push({
          id, width: 0, height: 0, x: 0, y: size.height / 2,
          layoutOptions: { 'elk.port.side': 'WEST' }
        });
      }
      if (out.length) {
        const id = `${node.id}__E`;
        out.forEach(flow => portOf.set(`${flow.id}:source`, id));
        elkNode.ports.push({
          id, width: 0, height: 0, x: size.width, y: size.height / 2,
          layoutOptions: { 'elk.port.side': 'EAST' }
        });
      }
      attached.forEach((boundary, index) => {
        const id = `${node.id}__boundary__${boundary.id}`;
        const centerX = Math.max(EVENT / 2 + 2, size.width - 30 - index * (EVENT + 10));
        elkNode.ports.push({
          id, width: EVENT, height: EVENT,
          x: centerX - EVENT / 2, y: size.height - EVENT / 2,
          layoutOptions: { 'elk.port.side': 'SOUTH' }
        });
        flows.filter(f => f.sourceRef === boundary).forEach(flow => {
          portOf.set(`${flow.id}:source`, id);
        });
      });
    }
    elkNodes.push(elkNode);
  }

  const elkEdges = [];
  const orderedFlows = [ ...flows ].sort((a, b) => {
    const byRank = rank.get(hostOf(a.sourceRef)) - rank.get(hostOf(b.sourceRef));
    if (byRank) return byRank;
    const list = outgoing.get(hostOf(a.sourceRef));
    return list.indexOf(a) - list.indexOf(b);
  });
  // the happy path: from the first start node along the first outgoing flow of each node
  const happy = new Set();
  for (let node = order[0], seen = new Set(); node && !seen.has(node);) {
    seen.add(node);
    const next = outgoing.get(node).find(f => f.sourceRef === node);
    if (!next) break;
    happy.add(next);
    node = next.targetRef;
  }

  for (const flow of orderedFlows) {
    const source = portOf.get(`${flow.id}:source`);
    const target = portOf.get(`${flow.id}:target`);
    if (!source || !target) continue;
    const first = outgoing.get(hostOf(flow.sourceRef))[0] === flow;
    const priority = happy.has(flow) ? '20' : (first ? '4' : '1');
    elkEdges.push({
      id: flow.id,
      sources: [ source ],
      targets: [ target ],
      layoutOptions: {
        'elk.layered.priority.straightness': priority,
        'elk.layered.priority.shortness': priority
      }
    });
  }

  return elk.layout({
    id: `scope_${container.id}`,
    layoutOptions: pinned ? { ...LAYOUT_OPTIONS, ...PINNED_OPTIONS } : LAYOUT_OPTIONS,
    children: elkNodes,
    edges: elkEdges
  });
  };

  // A branch leaving through the top tip whose target ended up below the gateway (or
  // the reverse) would loop around it: flip those tips and lay out once more.
  let graph = await runElk();
  const centerY = id => {
    const node = graph.children.find(child => child.id === id);
    return node ? node.y + node.height / 2 : 0;
  };
  let flipped = false;
  for (const [ flow, tip ] of tipOf) {
    const delta = centerY(flow.targetRef.id) - centerY(flow.sourceRef.id);
    if ((tip === 'N' && delta > 10) || (tip === 'S' && delta < -10)) {
      tipOf.set(flow, tip === 'N' ? 'S' : 'N');
      flipped = true;
    }
  }
  if (flipped) graph = await runElk();

  // Lanes: keep the columns ELK found, move every node into the band of its lane and
  // let ELK route the flows around the pinned nodes.
  const lanes = lanesOf(container);
  const laneIndex = new Map();
  if (lanes) {
    lanes.forEach((lane, index) => (lane.flowNodeRef || []).forEach(node => laneIndex.set(node, index)));
    const placed = graph.children.map(child => {
      const node = nodes.find(n => n.id === child.id);
      return { node, child, lane: laneIndex.get(node) ?? 0, center: child.y + child.height / 2, row: 0 };
    });
    const sameColumn = (a, b) => a.child.x < b.child.x + b.child.width && b.child.x < a.child.x + a.child.width;

    for (let index = 0; index < lanes.length; index++) {
      // row of a node = how many nodes of the same lane and column sit above it
      const members = placed.filter(p => p.lane === index).sort((a, b) => a.center - b.center);
      members.forEach((member, i) => {
        const above = members.slice(0, i).filter(other => sameColumn(member, other));
        member.row = above.length ? Math.max(...above.map(other => other.row)) + 1 : 0;
      });
    }

    // Rows are stacked lane by lane. Flows that pass between two rows need room there;
    // when ELK had to push a pinned node down to make that room, the whole row (and
    // everything below it) is moved down by the same amount and the pass is repeated,
    // so the nodes of a row always stay on one line.
    const rows = [];
    for (let index = 0; index < lanes.length; index++) {
      const members = placed.filter(p => p.lane === index);
      const rowCount = Math.max(1, ...members.map(m => m.row + 1));
      for (let row = 0; row < rowCount; row++) {
        const inRow = members.filter(m => m.row === row);
        rows.push({
          members: inRow,
          height: Math.max(40, ...inRow.map(m => m.child.height)),
          // distance to the row above: a lane border needs more room than a row border
          gap: row === 0 ? 2 * LANE_PADDING : LANE_ROW_GAP,
          extra: 0
        });
      }
    }
    const pin = () => {
      const pinned = new Map();
      let y = -LANE_PADDING;
      for (const row of rows) {
        y += row.gap + row.extra;
        for (const member of row.members) {
          pinned.set(member.node, { x: member.child.x, y: y + (row.height - member.child.height) / 2 });
        }
        y += row.height;
      }
      return pinned;
    };
    let pinned = pin();
    for (let attempt = 0; attempt < 6; attempt++) {
      graph = await runElk(pinned);
      // ELK moves the whole drawing to its own origin: compare relative positions
      const drift = member => graph.children.find(c => c.id === member.node.id).y - pinned.get(member.node).y;
      const origin = Math.min(...rows.flatMap(row => row.members.map(drift)));
      let moved = false;
      for (const row of rows) {
        const push = Math.max(0, ...row.members.map(member => drift(member) - origin));
        if (push >= 1) {
          row.extra += Math.ceil(push);
          moved = true;
        }
      }
      if (!moved) break;
      pinned = pin();
    }
    // with the nodes in their lanes a branch may now point the other way
    let turned = false;
    for (const [ flow, tip ] of tipOf) {
      const delta = centerY(flow.targetRef.id) - centerY(flow.sourceRef.id);
      if ((tip === 'N' && delta > 10) || (tip === 'S' && delta < -10)) {
        tipOf.set(flow, tip === 'N' ? 'S' : 'N');
        turned = true;
      }
    }
    if (turned) graph = await runElk(pinned);
  }

  // --- read back -----------------------------------------------------------------------
  const scope = {
    container, shapes: [], edges: [], children: [], width: 0, height: 0
  };
  const boundsOf = new Map();

  for (const elkNode of graph.children) {
    const node = nodes.find(n => n.id === elkNode.id);
    const bounds = { x: elkNode.x, y: elkNode.y, width: elkNode.width, height: elkNode.height };
    boundsOf.set(node, bounds);
    scope.shapes.push({ element: node, bounds, isExpanded: children.has(node) ? true : undefined });
    if (children.has(node)) {
      scope.children.push({
        scope: children.get(node),
        dx: bounds.x + SUB_PADDING.left,
        dy: bounds.y + SUB_PADDING.top
      });
    }
    for (const port of elkNode.ports || []) {
      const match = /__boundary__(.+)$/.exec(port.id);
      if (!match) continue;
      const boundary = boundaries.find(b => b.id === match[1]);
      // centered on the bottom border of the host
      const portBounds = {
        x: elkNode.x + port.x, y: elkNode.y + elkNode.height - EVENT / 2, width: EVENT, height: EVENT
      };
      boundsOf.set(boundary, portBounds);
      scope.shapes.push({ element: boundary, bounds: portBounds });
    }
  }

  for (const elkEdge of graph.edges) {
    const flow = flows.find(f => f.id === elkEdge.id);
    const section = elkEdge.sections && elkEdge.sections[0];
    if (!section) continue;
    const waypoints = [ section.startPoint, ...(section.bendPoints || []), section.endPoint ]
      .map(p => ({ x: Math.round(p.x), y: Math.round(p.y) }));
    if (is(flow.sourceRef, 'bpmn:BoundaryEvent')) {
      // leave from the bottom of the boundary event
      const box = boundsOf.get(flow.sourceRef);
      if (box && waypoints[0].x === waypoints[1].x) {
        waypoints[0].y = Math.round(box.y + box.height);
      }
    }
    scope.edges.push({ element: flow, waypoints: simplify(removeKinks(waypoints)) });
  }

  for (const shape of scope.shapes) {
    const b = shape.bounds;
    b.x = Math.round(b.x); b.y = Math.round(b.y);
  }

  dockJoins(scope, boundsOf);
  placeLabels(scope, boundsOf);
  placeSatellites(scope, boundsOf, dataRefs, artifacts, flowElements);
  if (lanes) scope.lanes = laneBands(scope, lanes, laneIndex);
  normalize(scope);

  return scope;
}

/**
 * Horizontal bands of the lanes, derived from where their nodes (and labels) ended up.
 * Consecutive lanes meet halfway between their contents.
 */
function laneBands(scope, lanes, laneIndex) {
  const extents = lanes.map(() => ({ top: Infinity, bottom: -Infinity }));
  for (const shape of scope.shapes) {
    const owner = is(shape.element, 'bpmn:BoundaryEvent') ? shape.element.attachedToRef : shape.element;
    if (!laneIndex.has(owner)) continue;
    const extent = extents[laneIndex.get(owner)];
    for (const rect of [ shape.bounds, shape.label ].filter(Boolean)) {
      extent.top = Math.min(extent.top, rect.y);
      extent.bottom = Math.max(extent.bottom, rect.y + rect.height);
    }
  }
  const all = extentOf(scope);
  // empty lanes get a slot between their neighbours
  let cursor = all.minY;
  for (const extent of extents) {
    if (extent.top === Infinity) {
      extent.top = cursor + 20;
      extent.bottom = extent.top + 60;
    }
    cursor = Math.max(cursor, extent.bottom);
  }
  const edges = [ Math.min(all.minY, extents[0].top) - LANE_MARGIN ];
  for (let i = 1; i < extents.length; i++) {
    edges.push(Math.round((extents[i - 1].bottom + extents[i].top) / 2));
  }
  edges.push(Math.max(all.maxY, extents[extents.length - 1].bottom) + LANE_MARGIN);
  return lanes.map((lane, i) => ({ element: lane, top: edges[i], bottom: edges[i + 1] }));
}

/**
 * Topological order that keeps the happy path first: depth-first search from the start
 * nodes, following the first outgoing flow first. Flows closing a loop are back edges
 * and end up pointing "backwards" in the returned order.
 */
function topologicalOrder(nodes, outgoing, incoming) {
  const visited = new Set();
  const postorder = [];

  const visit = node => {
    if (visited.has(node)) return;
    visited.add(node);
    const targets = outgoing.get(node).map(f => f.targetRef).filter(t => outgoing.has(t));
    for (const target of [ ...targets ].reverse()) {
      visit(target);
    }
    postorder.push(node);
  };

  const starts = nodes.filter(n => incoming.get(n).length === 0);
  starts.sort((a, b) => Number(is(b, 'bpmn:StartEvent')) - Number(is(a, 'bpmn:StartEvent')));
  // event sub-processes and other detached parts go last
  starts.sort((a, b) => Number(Boolean(a.triggeredByEvent)) - Number(Boolean(b.triggeredByEvent)));

  for (const start of [ ...starts ].reverse()) visit(start);
  for (const node of [ ...nodes ].reverse()) visit(node);

  return postorder.reverse();
}

// ---------------------------------------------------------------------------------------
// post-processing
// ---------------------------------------------------------------------------------------

/** Remove tiny Z-shaped kinks (a few pixels) that rounding leaves in orthogonal routes. */
function removeKinks(points, tolerance = 6) {
  const result = points.map(p => ({ ...p }));
  for (let i = 1; i < result.length - 2; i++) {
    const b = result[i];
    const c = result[i + 1];
    const vertical = b.x === c.x && Math.abs(b.y - c.y) > 0 && Math.abs(b.y - c.y) < tolerance;
    const horizontal = b.y === c.y && Math.abs(b.x - c.x) > 0 && Math.abs(b.x - c.x) < tolerance;
    if (!vertical && !horizontal) continue;
    const axis = vertical ? 'y' : 'x';
    if (i - 1 > 0) {
      // move the run before the kink
      result[i - 1][axis] = c[axis];
      b[axis] = c[axis];
    } else if (i + 2 < result.length - 1) {
      // move the run after the kink
      result[i + 2][axis] = b[axis];
      c[axis] = b[axis];
    }
  }
  return result;
}

/** Remove duplicate and collinear points. */
function simplify(points) {
  const result = [];
  for (const point of points) {
    const last = result[result.length - 1];
    if (last && last.x === point.x && last.y === point.y) continue;
    const beforeLast = result[result.length - 2];
    if (beforeLast && (
      (beforeLast.x === last.x && last.x === point.x) ||
      (beforeLast.y === last.y && last.y === point.y)
    )) {
      result.pop();
    }
    result.push(point);
  }
  return result;
}

/**
 * Flows that reach a gateway from another row enter at the top / bottom tip instead of
 * bending into the left tip, as long as the shortcut is free of obstacles.
 */
function dockJoins(scope, boundsOf) {
  const obstacles = scope.shapes.filter(s => !is(s.element, 'bpmn:BoundaryEvent'));

  for (const edge of scope.edges) {
    const target = edge.element.targetRef;
    if (!is(target, 'bpmn:Gateway')) continue;
    const box = boundsOf.get(target);
    const points = edge.waypoints;
    if (points.length < 3) continue;

    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    const d = points[points.length - 1];
    const c = points[points.length - 2];
    const b = points[points.length - 3];
    const a = points[points.length - 4];
    // the flow ends with: b --vertical--> c --horizontal--> d (left tip)
    if (!(b.x === c.x && c.y === d.y && d.x === box.x && d.y === cy)) continue;
    if (Math.abs(b.y - cy) < box.height / 2 + 20) continue;

    const tip = { x: cx, y: b.y < cy ? box.y : box.y + box.height };
    const corner = { x: cx, y: b.y };
    let head;
    if (a && a.y === b.y) {
      // a --horizontal--> b: extend (or shorten) the horizontal run up to the gateway axis
      head = [ ...points.slice(0, -3), corner, tip ];
    } else if (!a) {
      continue;
    } else {
      head = [ ...points.slice(0, -2), corner, tip ];
    }
    const candidate = simplify(head);
    const tail = candidate.slice(-3);

    const others = obstacles
      .filter(s => s.element !== target && s.element !== edge.element.sourceRef)
      .map(s => s.bounds);
    const blocked = others.some(rect =>
      tail.some((p, i) => i > 0 && segmentHitsRect(tail[i - 1], p, rect, 10))
    );
    // do not share a tip with a flow that leaves through it
    const taken = scope.edges.some(other => {
      const start = other.waypoints[0];
      return other !== edge && start.x === tip.x && start.y === tip.y;
    });
    if (blocked || taken) continue;

    edge.waypoints = candidate;
  }
}

function placeLabels(scope, boundsOf) {
  const placed = [];
  const segmentsOf = edge => edge.waypoints.slice(1).map((p, i) => [ edge.waypoints[i], p ]);

  // a label position is free when it covers no shape, no flow and no other label
  const isFree = (rect, owner) => {
    for (const shape of scope.shapes) {
      if (shape.element === owner) continue;
      if (rectsOverlap(rect, shape.bounds, 4)) return false;
    }
    for (const edge of scope.edges) {
      if (segmentsOf(edge).some(([ a, b ]) => segmentHitsRect(a, b, rect, 1))) return false;
    }
    return !placed.some(other => rectsOverlap(rect, other, 3));
  };
  // when nothing is free: the position that collides with the least
  const damage = (rect, owner) => {
    let score = 0;
    for (const shape of scope.shapes) {
      if (shape.element !== owner && rectsOverlap(rect, shape.bounds, 0)) score += 5;
    }
    for (const edge of scope.edges) {
      if (segmentsOf(edge).some(([ a, b ]) => segmentHitsRect(a, b, rect, 0))) score += 3;
    }
    return score + 2 * placed.filter(other => rectsOverlap(rect, other, 0)).length;
  };
  const choose = (candidates, owner) => {
    const rects = candidates.map(roundRect);
    let rect = rects.find(candidate => isFree(candidate, owner));
    if (!rect) {
      const scored = rects.map(candidate => ({ candidate, score: damage(candidate, owner) }));
      rect = scored.reduce((best, entry) => (entry.score < best.score ? entry : best)).candidate;
    }
    placed.push(rect);
    return rect;
  };

  // does another flow run along the same line (branches leaving through one tip)?
  const isShared = (edge, a, b) => scope.edges.some(other => other !== edge &&
    segmentsOf(other).some(([ c, d ]) => {
      if (a.x === b.x && c.x === d.x && a.x === c.x) {
        return Math.min(Math.max(a.y, b.y), Math.max(c.y, d.y)) - Math.max(Math.min(a.y, b.y), Math.min(c.y, d.y)) > 4;
      }
      if (a.y === b.y && c.y === d.y && a.y === c.y) {
        return Math.min(Math.max(a.x, b.x), Math.max(c.x, d.x)) - Math.max(Math.min(a.x, b.x), Math.min(c.x, d.x)) > 4;
      }
      return false;
    }));

  // flow labels: next to the first segment close to the source; when that spot is taken
  // (several branches leave through the same tip) further along the flow
  for (const edge of scope.edges) {
    if (!edge.element.name) continue;
    const size = labelSize(edge.element.name);
    const candidates = [];
    const [ p0, p1 ] = edge.waypoints;
    if (p0.y === p1.y) {
      const x = p1.x >= p0.x ? p0.x + 8 : p0.x - 8 - size.width;
      candidates.push({ x, y: p0.y - size.height - 4, ...size });
    } else {
      const y = p1.y >= p0.y ? p0.y + 6 : p0.y - 6 - size.height;
      candidates.push({ x: p0.x + 6, y, ...size });
    }
    for (const [ a, b ] of segmentsOf(edge).slice(1)) {
      if (isShared(edge, a, b)) continue;
      if (a.y === b.y && Math.abs(a.x - b.x) >= 24) {
        const left = Math.min(a.x, b.x);
        const right = Math.max(a.x, b.x);
        const start = a.x < b.x ? left + 8 : right - 8 - size.width;
        const end = a.x < b.x ? right - 8 - size.width : left + 8;
        candidates.push({ x: start, y: a.y - size.height - 4, ...size });
        candidates.push({ x: start, y: a.y + 4, ...size });
        candidates.push({ x: end, y: a.y - size.height - 4, ...size });
        candidates.push({ x: end, y: a.y + 4, ...size });
      } else if (a.x === b.x && Math.abs(a.y - b.y) >= 24) {
        const middle = (a.y + b.y) / 2 - size.height / 2;
        candidates.push({ x: a.x + 6, y: middle, ...size });
        candidates.push({ x: a.x - 6 - size.width, y: middle, ...size });
      }
    }
    edge.label = choose(candidates, null);
  }

  // external labels of events and gateways: below, else above, else beside
  for (const shape of scope.shapes) {
    const element = shape.element;
    if (!element.name || !isAny(element, [ 'bpmn:Event', 'bpmn:Gateway' ])) continue;
    const box = shape.bounds;
    // every position with the usual label width first, then with a narrower, taller box
    const boundary = is(element, 'bpmn:BoundaryEvent');
    const sizes = [ labelSize(element.name), labelSize(element.name, 60) ];
    const candidates = sizes
      .filter((size, index) => index === 0 || size.width < sizes[0].width)
      .flatMap(size => nodeLabelCandidates(box, size, boundary));
    // the host of a boundary event is an obstacle like any other shape
    shape.label = choose(candidates, element);
  }
}

/** Positions for the external label of an event / gateway, most conventional first. */
function nodeLabelCandidates(box, size, isBoundary) {
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  const right = box.x + box.width;
  const bottom = box.y + box.height;

  const below = { x: cx - size.width / 2, y: bottom + 5, ...size };
  const above = { x: cx - size.width / 2, y: box.y - size.height - 5, ...size };
  const lowerLeft = { x: box.x - size.width - 4, y: bottom - 2, ...size };
  const lowerRight = { x: right + 4, y: bottom - 2, ...size };
  const upperRight = { x: right + 2, y: box.y - size.height + 4, ...size };
  const upperLeft = { x: box.x - size.width - 2, y: box.y - size.height + 4, ...size };
  const beside = { x: right + 6, y: cy - size.height / 2, ...size };
  const before = { x: box.x - size.width - 6, y: cy - size.height / 2, ...size };
  // next to a flow that leaves through the top / bottom tip
  const aboveLeft = { x: cx - 6 - size.width, y: box.y - size.height - 2, ...size };
  const aboveRight = { x: cx + 6, y: box.y - size.height - 2, ...size };
  const belowLeft = { x: cx - 6 - size.width, y: bottom + 2, ...size };
  const belowRight = { x: cx + 6, y: bottom + 2, ...size };

  return isBoundary
    ? [ lowerLeft, lowerRight, belowLeft, belowRight, beside, before ]
    : [ below, above, aboveLeft, belowLeft, aboveRight, belowRight,
      upperRight, upperLeft, lowerRight, lowerLeft, beside, before ];
}

/** Text annotations, data objects and data stores are placed around the laid out flow. */
function placeSatellites(scope, boundsOf, dataRefs, artifacts, flowElements) {
  const occupied = () => [
    ...scope.shapes.map(s => s.bounds),
    ...scope.shapes.filter(s => s.label).map(s => s.label),
    ...scope.edges.filter(e => e.label).map(e => e.label)
  ];
  const extent = () => extentOf(scope);

  const findSpot = (size, anchor, side, linkFrom) => {
    // search outwards from the anchor, preferred side first
    const other = side === 'above' ? 'below' : 'above';
    for (let distance = 0; distance < 14; distance++) {
      for (const where of [ side, other ]) {
        for (const shift of [ 0, 1, -1, 2, -2, 3, -3, 4, -4 ]) {
          const x = anchor.x - size.width / 2 + shift * 50;
          const y = where === 'above'
            ? anchor.top - 30 - size.height - distance * 25
            : anchor.bottom + 30 + distance * 25;
          const rect = { x, y, ...size };
          const hitsShape = occupied().some(taken => rectsOverlap(rect, taken, 12));
          const hitsEdge = scope.edges.some(e => e.waypoints.some((p, i) =>
            i > 0 && segmentHitsRect(e.waypoints[i - 1], p, rect, 8)
          ));
          // the connecting line must not run through other shapes or labels
          const link = linkFrom && [ linkFrom.point(rect), linkFrom.dock(rect) ];
          const hitsLink = link && occupied().some(taken =>
            taken !== linkFrom.box && segmentHitsRect(link[0], link[1], taken, 2)
          );
          if (!hitsShape && !hitsEdge && !hitsLink) return roundRect(rect);
        }
      }
    }
    const box = extent();
    return roundRect({ x: anchor.x, y: box.maxY + 30, ...size });
  };

  const anchorOf = element => {
    const box = boundsOf.get(element);
    if (!box) return null;
    return { x: box.x + box.width / 2, top: box.y, bottom: box.y + box.height, box };
  };

  const connect = (from, to) => {
    const a = boundsOf.get(from);
    const b = boundsOf.get(to);
    if (!a || !b) return null;
    return straightLink(a, b);
  };

  // data objects / stores: near the first activity that reads or writes them
  const activities = flowElements.filter(e => is(e, 'bpmn:Activity') || is(e, 'bpmn:Event'));
  const dataLinks = [];
  for (const activity of activities) {
    for (const association of activity.dataInputAssociations || []) {
      for (const source of association.sourceRef || []) {
        dataLinks.push({ association, data: source, activity, input: true });
      }
    }
    for (const association of activity.dataOutputAssociations || []) {
      if (association.targetRef) {
        dataLinks.push({ association, data: association.targetRef, activity, input: false });
      }
    }
  }
  for (const ref of dataRefs) {
    const size = is(ref, 'bpmn:DataStoreReference') ? DATA_STORE : DATA_OBJECT;
    const link = dataLinks.find(l => l.data === ref);
    const anchor = (link && anchorOf(link.activity)) ||
      { x: extent().minX + 40, top: extent().minY, bottom: extent().maxY };
    const side = is(ref, 'bpmn:DataStoreReference') ? 'below' : 'above';
    const text = ref.name ? labelSize(ref.name) : { width: 0, height: 0 };
    // reserve room for the label below the symbol
    const room = findSpot({
      width: Math.max(size.width, text.width),
      height: size.height + (ref.name ? 4 + text.height : 0)
    }, anchor, side);
    const bounds = roundRect({
      x: room.x + room.width / 2 - size.width / 2, y: room.y, width: size.width, height: size.height
    });
    boundsOf.set(ref, bounds);
    const shape = { element: ref, bounds };
    if (ref.name) {
      shape.label = roundRect({
        x: bounds.x + bounds.width / 2 - text.width / 2, y: bounds.y + bounds.height + 4, ...text
      });
    }
    scope.shapes.push(shape);
  }
  for (const link of dataLinks) {
    const waypoints = link.input ? connect(link.data, link.activity) : connect(link.activity, link.data);
    if (waypoints) scope.edges.push({ element: link.association, waypoints });
  }

  // text annotations: to the upper right of the element they are associated with
  const associations = artifacts.filter(a => is(a, 'bpmn:Association'));
  const bracket = rect => ({ x: Math.round(rect.x), y: Math.round(rect.y + rect.height / 2) });
  const corner = (box, rect) => {
    // leave through the corner region facing the annotation
    const element = [ ...boundsOf ].find(([ , b ]) => b === box)[0];
    const up = rect.y + rect.height / 2 < box.y + box.height / 2 ? -1 : 1;
    if (isAny(element, [ 'bpmn:Event', 'bpmn:Gateway' ])) {
      const factor = is(element, 'bpmn:Gateway') ? 0.25 : 0.354;
      return {
        x: Math.round(box.x + box.width / 2 + box.width * factor),
        y: Math.round(box.y + box.height / 2 + up * box.height * factor)
      };
    }
    return { x: Math.round(box.x + box.width * 0.75), y: up < 0 ? box.y : box.y + box.height };
  };
  const annotationLinks = new Map();
  for (const annotation of artifacts.filter(a => is(a, 'bpmn:TextAnnotation'))) {
    const association = associations.find(
      a => a.sourceRef === annotation || a.targetRef === annotation
    );
    const other = association &&
      (association.sourceRef === annotation ? association.targetRef : association.sourceRef);
    const text = labelSize(annotation.text || '', 150);
    const size = { width: Math.max(100, text.width + 16), height: Math.max(30, text.height + 12) };
    const anchor = (other && anchorOf(other)) ||
      { x: extent().minX + 60, top: extent().minY, bottom: extent().maxY };
    const linkFrom = anchor.box && {
      box: anchor.box, point: rect => corner(anchor.box, rect), dock: bracket
    };
    const spot = findSpot(
      size, { ...anchor, x: anchor.x + 40 + size.width / 2 }, 'above', linkFrom
    );
    boundsOf.set(annotation, spot);
    scope.shapes.push({ element: annotation, bounds: spot });
    if (linkFrom) {
      annotationLinks.set(association, { from: other, point: linkFrom.point(spot), dock: bracket(spot) });
    }
  }
  for (const association of associations) {
    const link = annotationLinks.get(association);
    let waypoints;
    if (link) {
      waypoints = association.sourceRef === link.from ? [ link.point, link.dock ] : [ link.dock, link.point ];
    } else {
      waypoints = connect(association.sourceRef, association.targetRef);
    }
    if (waypoints) scope.edges.push({ element: association, waypoints });
  }

  for (const group of artifacts.filter(a => is(a, 'bpmn:Group'))) {
    const box = extent();
    scope.shapes.push({
      element: group,
      bounds: roundRect({
        x: box.minX - 20, y: box.minY - 20,
        width: box.maxX - box.minX + 40, height: box.maxY - box.minY + 40
      })
    });
  }
}

/** Straight connection between the facing sides of two boxes (associations). */
function straightLink(a, b) {
  const center = box => ({ x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) });
  const ca = center(a);
  const cb = center(b);
  if (b.y + b.height <= a.y) {
    return [ { x: ca.x, y: a.y }, { x: cb.x, y: b.y + b.height } ];
  }
  if (b.y >= a.y + a.height) {
    return [ { x: ca.x, y: a.y + a.height }, { x: cb.x, y: b.y } ];
  }
  if (b.x >= a.x + a.width) {
    return [ { x: a.x + a.width, y: ca.y }, { x: b.x, y: cb.y } ];
  }
  return [ { x: a.x, y: ca.y }, { x: b.x + b.width, y: cb.y } ];
}

function roundRect(rect) {
  return {
    x: Math.round(rect.x), y: Math.round(rect.y),
    width: Math.round(rect.width), height: Math.round(rect.height)
  };
}

function extentOf(scope) {
  const box = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  const add = rect => {
    box.minX = Math.min(box.minX, rect.x);
    box.minY = Math.min(box.minY, rect.y);
    box.maxX = Math.max(box.maxX, rect.x + rect.width);
    box.maxY = Math.max(box.maxY, rect.y + rect.height);
  };
  for (const shape of scope.shapes) {
    add(shape.bounds);
    if (shape.label) add(shape.label);
  }
  for (const edge of scope.edges) {
    for (const p of edge.waypoints) add({ x: p.x, y: p.y, width: 0, height: 0 });
    if (edge.label) add(edge.label);
  }
  if (box.minX === Infinity) return { minX: 0, minY: 0, maxX: TASK.width, maxY: TASK.height };
  return box;
}

/** Shift the scope so that its content starts at 0,0 and record its size. */
function normalize(scope) {
  const box = extentOf(scope);
  if (scope.lanes) {
    box.minY = scope.lanes[0].top;
    box.maxY = scope.lanes[scope.lanes.length - 1].bottom;
  }
  const dx = -box.minX;
  const dy = -box.minY;
  for (const lane of scope.lanes || []) {
    lane.top += dy;
    lane.bottom += dy;
  }
  for (const shape of scope.shapes) {
    shape.bounds.x += dx; shape.bounds.y += dy;
    if (shape.label) { shape.label.x += dx; shape.label.y += dy; }
  }
  for (const edge of scope.edges) {
    edge.waypoints = edge.waypoints.map(p => ({ x: p.x + dx, y: p.y + dy }));
    if (edge.label) { edge.label.x += dx; edge.label.y += dy; }
  }
  for (const child of scope.children) {
    child.dx += dx; child.dy += dy;
  }
  scope.width = box.maxX - box.minX;
  scope.height = box.maxY - box.minY;
}

/** Translate a scope (and nested scopes) to absolute coordinates. */
function emitScope(scope, dx, dy, out) {
  const move = rect => ({ ...rect, x: rect.x + dx, y: rect.y + dy });
  for (const shape of scope.shapes) {
    out.shapes.push({
      ...shape, bounds: move(shape.bounds), label: shape.label && move(shape.label)
    });
  }
  for (const edge of scope.edges) {
    out.edges.push({
      ...edge,
      waypoints: edge.waypoints.map(p => ({ x: p.x + dx, y: p.y + dy })),
      label: edge.label && move(edge.label)
    });
  }
  for (const child of scope.children) {
    emitScope(child.scope, dx + child.dx, dy + child.dy, out);
  }
}

// ---------------------------------------------------------------------------------------
// collaboration
// ---------------------------------------------------------------------------------------

function routeMessageFlows(collaboration, out) {
  const shapeOf = element => out.shapes.find(s => s.element === element);
  const usedX = [];

  for (const flow of collaboration.messageFlows || []) {
    const source = shapeOf(flow.sourceRef);
    const target = shapeOf(flow.targetRef);
    if (!source || !target) continue;

    const sourceIsPool = is(flow.sourceRef, 'bpmn:Participant');
    const targetIsPool = is(flow.targetRef, 'bpmn:Participant');
    let waypoints;

    if (sourceIsPool === targetIsPool) {
      // element to element in another pool (or pool to pool): straight down / up when
      // the shapes overlap horizontally, otherwise bend in the gap between the pools
      const a = source.bounds;
      const b = target.bounds;
      const down = b.y > a.y;
      const from = { x: Math.round(a.x + a.width / 2), y: down ? a.y + a.height : a.y };
      const to = { x: Math.round(b.x + b.width / 2), y: down ? b.y : b.y + b.height };
      const overlap = [ Math.max(a.x, b.x) + 8, Math.min(a.x + a.width, b.x + b.width) - 8 ];
      if (sourceIsPool || overlap[0] <= overlap[1]) {
        const x = sourceIsPool ? from.x : Math.round((overlap[0] + overlap[1]) / 2);
        waypoints = [ { x, y: from.y }, { x, y: to.y } ];
      } else {
        const pool = out.shapes.find(s => is(s.element, 'bpmn:Participant') &&
          s.bounds.y <= a.y && s.bounds.y + s.bounds.height >= a.y + a.height);
        const gapY = pool
          ? Math.round(down ? pool.bounds.y + pool.bounds.height + POOL_GAP / 2 : pool.bounds.y - POOL_GAP / 2)
          : Math.round((from.y + to.y) / 2);
        waypoints = [ from, { x: from.x, y: gapY }, { x: to.x, y: gapY }, to ];
      }
    } else {
      const node = sourceIsPool ? target : source;
      const pool = (sourceIsPool ? source : target).bounds;
      const side = pool.y > node.bounds.y ? 'below' : 'above';
      const dock = messageDock(node, side, out, usedX) || messageDock(node, side, { shapes: [] }, usedX) ||
        messageDock(node, side, { shapes: [] }, []);
      usedX.push(dock.x);
      const atPool = { x: dock.x, y: side === 'below' ? pool.y : pool.y + pool.height };
      waypoints = sourceIsPool ? [ atPool, dock ] : [ dock, atPool ];
    }

    const edge = { element: flow, waypoints };
    if (flow.name) {
      const size = labelSize(flow.name);
      const poolEnd = sourceIsPool ? waypoints[0] : waypoints[waypoints.length - 1];
      const nodeEnd = sourceIsPool ? waypoints[waypoints.length - 1] : waypoints[0];
      const y = poolEnd.y < nodeEnd.y ? poolEnd.y + 10 : poolEnd.y - 10 - size.height;
      edge.label = roundRect({ x: poolEnd.x + 8, y, ...size });
    }
    out.edges.push(edge);
  }
}
