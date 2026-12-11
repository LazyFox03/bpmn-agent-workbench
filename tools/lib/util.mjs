// Small shared helpers: moddle type checks, text metrics, geometry.
import fs from 'node:fs';

export function is(element, type) {
  return Boolean(element) && typeof element.$instanceOf === 'function' && element.$instanceOf(type);
}

export function isAny(element, types) {
  return types.some(type => is(element, type));
}

/** Local type name without namespace prefix, e.g. `userTask` -> `UserTask`. */
export function typeName(element) {
  return element.$type.replace(/^bpmn:/, '');
}

/** Sub-processes are always drawn expanded when they have content. */
export function isExpandedSubProcess(element) {
  return is(element, 'bpmn:SubProcess') && (element.flowElements || []).length > 0;
}

const metrics = JSON.parse(fs.readFileSync(new URL('./font-metrics.json', import.meta.url), 'utf8'));

// bpmn-js draws task names with 12px Arial inside the box (7px padding) and
// external labels (events, gateways, flows) with 11px Arial
export const TASK_FONT = 12;
export const LABEL_FONT = 11;
const TASK_PADDING = 7;
const LINE_HEIGHT = 1.2;

/** Width of a text in pixels, from measured advance widths of the label font. */
export function textWidth(text, fontSize) {
  let em = 0;
  for (const char of String(text)) {
    em += metrics.chars[char] ?? metrics.fallback;
  }
  return em * fontSize;
}

/**
 * Wrap a text the way bpmn-js does: greedily by words (a hyphen is a break opportunity);
 * a word that is wider than the box is cut in the middle.
 *
 * @returns {{ lines: number, width: number, broken: string[] }} broken = words cut in the middle
 */
export function wrapText(text, maxWidth, fontSize) {
  const words = String(text).trim().split(/\s+/).flatMap(word => word.split(/(?<=-)/)).filter(Boolean);
  const space = textWidth(' ', fontSize);
  const broken = [];
  let lines = 0;
  let current = 0; // width of the line being filled, 0 = empty
  let widest = 0;
  let glue = false; // previous piece ended with a hyphen: no space before the next one

  for (const word of words) {
    const width = textWidth(word, fontSize);
    if (width > maxWidth) {
      if (current) lines++;
      broken.push(word);
      // every full line of the cut word, the rest starts a new line
      const full = Math.floor(width / maxWidth);
      lines += full;
      current = width - full * maxWidth;
      widest = Math.max(widest, maxWidth);
    } else {
      const joined = current ? current + (glue ? 0 : space) + width : width;
      if (current && joined > maxWidth) {
        lines++;
        current = width;
      } else {
        current = joined;
      }
      widest = Math.max(widest, current);
    }
    glue = word.endsWith('-');
  }
  if (current) lines++;
  return { lines: Math.max(lines, 1), width: widest, broken };
}

/** Box of an external label (event, gateway, flow name). Never cuts a word. */
export function labelSize(text, maxWidth = 90) {
  const longestWord = Math.max(
    ...String(text).trim().split(/\s+/).map(word => textWidth(word, LABEL_FONT)), 0
  );
  const limit = Math.max(maxWidth, Math.ceil(longestWord) + 2);
  const wrapped = wrapText(text, limit - 2, LABEL_FONT);
  return {
    width: Math.max(20, Math.min(limit, Math.ceil(wrapped.width) + 6)),
    height: Math.ceil(wrapped.lines * LABEL_FONT * LINE_HEIGHT) + 1
  };
}

/** How a name fits into a task box of the given size. */
export function taskLabelFit(name, width = 100, height = 80) {
  const wrapped = wrapText(name, width - 2 * TASK_PADDING, TASK_FONT);
  const textHeight = wrapped.lines * TASK_FONT * LINE_HEIGHT;
  const top = (height - textHeight) / 2;
  return {
    lines: wrapped.lines,
    broken: wrapped.broken,
    overflows: textHeight > height - 8,
    // the type icon (and markers) sit in the top left corner of the box
    hitsIcon: top < 22 && (width - wrapped.width) / 2 < 26
  };
}

/**
 * Smallest standard box a task name fits into: two lines when possible, never a cut
 * word, three lines only in a taller box so the type icon stays clear of the text.
 */
export function taskSize(name) {
  const text = String(name || '');
  const sizes = [
    [ 100, 80, 2 ], [ 120, 80, 2 ], [ 140, 80, 2 ], [ 120, 100, 3 ], [ 140, 100, 3 ], [ 160, 100, 3 ]
  ];
  for (const [ width, height, maxLines ] of sizes) {
    const fit = taskLabelFit(text, width, height);
    if (!fit.broken.length && fit.lines <= maxLines) return { width, height };
  }
  return { width: 160, height: 100 };
}

export function rectsOverlap(a, b, margin = 0) {
  return a.x < b.x + b.width + margin && b.x < a.x + a.width + margin &&
    a.y < b.y + b.height + margin && b.y < a.y + a.height + margin;
}

/** Does the axis-aligned or diagonal segment p-q pass through the (grown) rectangle? */
export function segmentHitsRect(p, q, rect, margin = 0) {
  const minX = rect.x - margin;
  const minY = rect.y - margin;
  const maxX = rect.x + rect.width + margin;
  const maxY = rect.y + rect.height + margin;

  // Liang-Barsky clipping
  let t0 = 0;
  let t1 = 1;
  const dx = q.x - p.x;
  const dy = q.y - p.y;
  const checks = [
    [ -dx, p.x - minX ], [ dx, maxX - p.x ],
    [ -dy, p.y - minY ], [ dy, maxY - p.y ]
  ];
  for (const [ direction, distance ] of checks) {
    if (direction === 0) {
      if (distance <= 0) return false;
      continue;
    }
    const t = distance / direction;
    if (direction < 0) {
      if (t > t1) return false;
      if (t > t0) t0 = t;
    } else {
      if (t < t0) return false;
      if (t < t1) t1 = t;
    }
  }
  return t0 < t1;
}

/** Proper intersection of two segments (shared end points do not count). */
export function segmentsCross(a, b, c, d) {
  const orientation = (p, q, r) => Math.sign((q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x));
  const o1 = orientation(a, b, c);
  const o2 = orientation(a, b, d);
  const o3 = orientation(c, d, a);
  const o4 = orientation(c, d, b);
  return o1 !== 0 && o2 !== 0 && o3 !== 0 && o4 !== 0 && o1 !== o2 && o3 !== o4;
}

/** Walk every element of a container tree (process, sub-processes). */
export function walkFlowElements(container, visit, depth = 0) {
  for (const element of container.flowElements || []) {
    visit(element, container, depth);
    if (is(element, 'bpmn:SubProcess')) {
      walkFlowElements(element, visit, depth + 1);
    }
  }
}
