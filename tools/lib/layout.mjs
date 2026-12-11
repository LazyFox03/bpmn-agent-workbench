// Layout orchestration: pick an engine, regenerate BPMNDI, return canonical XML.
import { layoutProcess as gridLayout } from 'bpmn-auto-layout';

import {
  parseBpmn, normalizeFlowRefs, serializeBpmn, writeDiagram
} from './model.mjs';
import { elkSupports, layoutWithElk } from './layout-elk.mjs';
import { checkLayout } from './check/layout-rules.mjs';
import { is } from './util.mjs';

function hasLanes(definitions) {
  return definitions.rootElements.some(root =>
    is(root, 'bpmn:Process') && (root.laneSets || []).some(set => (set.lanes || []).length));
}

/**
 * Regenerate the diagram interchange of a BPMN file from its semantic model.
 *
 * Engines:
 *  - `elk`  (default): layered layout with orthogonal routing. Handles expanded
 *            sub-processes, boundary events, pools, lanes, message flows.
 *  - `grid` (fallback): bpmn-auto-layout, used for nested lanes and lanes without a pool.
 *
 * @param {string} xml
 * @param {{ engine?: 'auto'|'elk'|'grid' }} [options]
 * @returns {Promise<{ xml: string, engine: string, reason?: string, warnings: string[] }>}
 */
export async function layoutXml(xml, options = {}) {
  const { definitions, moddle, modelWarnings: warnings } = await parseBpmn(xml);
  normalizeFlowRefs(definitions);

  let engine = options.engine || 'auto';
  let reason;
  const support = elkSupports(definitions);
  if (engine === 'auto') {
    engine = support.supported ? 'elk' : 'grid';
    reason = support.reason;
  } else if (engine === 'elk' && !support.supported) {
    throw new Error(`the elk engine does not support ${support.reason}; use --engine grid`);
  }

  if (engine === 'elk') {
    const layout = await layoutWithElk(definitions);
    writeDiagram(definitions, moddle, layout);
    // the lane pass pins nodes and lets ELK route around them; if that ever produces
    // a broken drawing, fall back to the simpler grid engine instead of shipping it
    const broken = hasLanes(definitions) && options.engine !== 'elk' &&
      checkLayout(definitions).some(issue => issue.severity === 'error');
    if (!broken) {
      return { xml: await serializeBpmn(definitions, moddle), engine, warnings };
    }
    engine = 'grid';
    reason = 'lane layout failed its own geometry check';
  }

  // grid engine works on XML; hand it the normalised model without stale DI
  definitions.diagrams = [];
  const input = await serializeBpmn(definitions, moddle);
  const result = await gridLayout(input);
  const reparsed = await parseBpmn(result.xml);
  normalizeFlowRefs(reparsed.definitions);
  return {
    xml: await serializeBpmn(reparsed.definitions, reparsed.moddle),
    engine,
    reason,
    warnings: [ ...warnings, ...(result.warnings || []).map(w => String(w.message || w)) ]
  };
}

/**
 * Canonical formatting without touching the layout: derived `incoming` / `outgoing`
 * references, stable indentation, scripts as CDATA.
 */
export async function formatXml(xml) {
  const { definitions, moddle } = await parseBpmn(xml);
  normalizeFlowRefs(definitions);
  return serializeBpmn(definitions, moddle);
}
