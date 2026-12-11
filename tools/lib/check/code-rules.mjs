// Rules for the code embedded in a diagram: scripts, conditions, service bindings.
// `node` profile = executable with bpmn-engine (JavaScript inside the diagram).
import vm from 'node:vm';
import { evaluate as evaluateFeel } from 'feelin';

import { is, isAny, typeName } from '../util.mjs';
import { allFlowElements } from '../model.mjs';

// identifiers that do not exist inside the engine's script sandbox
const SANDBOX_MISSING = [
  [ /\bconsole\s*\./, 'console' ],
  [ /\brequire\s*\(/, 'require()' ],
  [ /\bimport\s*[({'"]/, 'import' ],
  [ /\bprocess\s*\./, 'process' ],
  [ /\bfetch\s*\(/, 'fetch()' ],
  [ /\bsetInterval\s*\(/, 'setInterval()' ],
  [ /\bglobalThis\b/, 'globalThis' ]
];

export const SERVICE_EXPRESSION = /^\$\{environment\.services\.([A-Za-z_$][\w$]*)\}$/;
const SIMPLE_EXPRESSION = /^\$\{\s*[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*|\[\d+\]|\[(['"])[^'"]*\2\])*(\((.*)\))?\s*\}$/s;

export function checkCode(definitions, { profile }) {
  const issues = [];
  const report = (severity, rule, element, message, hint) => {
    issues.push({ severity, rule, id: element.id || null, message, hint });
  };

  if (profile === 'camunda8') checkFeel(definitions, report);

  for (const { element } of allFlowElements(definitions)) {
    if (is(element, 'bpmn:ScriptTask')) {
      const body = String(element.script || '');
      if (!element.scriptFormat && profile !== 'camunda8') {
        report('error', 'code/script', element, 'Script task has no scriptFormat.',
          profile === 'node' ? 'add scriptFormat="javascript"' : undefined);
      }
      if (!body.trim() && profile !== 'camunda8') {
        report('error', 'code/script', element, 'Script task has an empty <bpmn:script>.');
      }
      if (profile === 'node' && body.trim()) {
        if (!/^(javascript|js)$/i.test(element.scriptFormat || '')) {
          report('error', 'code/script', element,
            `scriptFormat "${element.scriptFormat}" cannot be executed; the node profile runs JavaScript only.`);
        } else {
          checkNodeScript(element, body, 'script', report);
        }
      }
    }

    if (is(element, 'bpmn:SequenceFlow') && element.conditionExpression) {
      const condition = element.conditionExpression;
      const body = String(condition.body || '').trim();
      if (profile === 'node' && body) {
        if (condition.language) {
          if (!/^(javascript|js)$/i.test(condition.language)) {
            report('error', 'code/condition', element, `Condition language "${condition.language}" cannot be executed.`);
          } else {
            checkNodeScript(element, body, 'condition', report);
          }
        } else {
          checkNodeExpression(element, body, 'Condition', report);
        }
      }
    }

    if (profile === 'node' && isAny(element, [ 'bpmn:ServiceTask', 'bpmn:SendTask', 'bpmn:BusinessRuleTask' ])) {
      const implementation = element.implementation;
      if (!implementation) {
        report('error', 'code/service', element,
          `${typeName(element)} has no implementation.`,
          'bind it to a service function: implementation="${environment.services.<functionName>}"');
      } else if (!SERVICE_EXPRESSION.test(implementation)) {
        report('error', 'code/service', element,
          `implementation="${implementation}" is not a service binding.`,
          'use implementation="${environment.services.<functionName>}"');
      }
    }

    if (profile === 'node' && is(element, 'bpmn:EventBasedGateway')) {
      report('error', 'code/unsupported', element,
        'Event-based gateways cannot be executed by the local runtime.',
        'wait in a receive task (or user task) and attach an interrupting timer boundary event for the timeout');
    }
    if (profile === 'node' && is(element, 'bpmn:SubProcess') && element.triggeredByEvent) {
      report('error', 'code/unsupported', element,
        'Event sub-processes cannot be executed by the local runtime.',
        'wrap the guarded steps in a sub-process and attach a boundary event to it');
    }
    if (profile === 'node' && is(element, 'bpmn:ComplexGateway')) {
      report('error', 'code/unsupported', element, 'Complex gateways cannot be executed.');
    }

    if (profile === 'node' && is(element, 'bpmn:CallActivity')) {
      const called = element.calledElement;
      const known = definitions.rootElements.some(root => is(root, 'bpmn:Process') && root.id === called);
      if (!called) {
        report('error', 'code/call-activity', element, 'Call activity has no calledElement.');
      } else if (!known) {
        report('warn', 'code/call-activity', element,
          `calledElement "${called}" is not a process of this file; it cannot be executed in local tests.`);
      }
    }

    const loop = element.loopCharacteristics;
    if (profile === 'node' && loop && is(loop, 'bpmn:MultiInstanceLoopCharacteristics')) {
      const cardinality = loop.loopCardinality && String(loop.loopCardinality.body || '').trim();
      const collection = loop.$attrs && Object.keys(loop.$attrs).find(key => /collection$/.test(key));
      if (!cardinality && !collection) {
        report('error', 'code/multi-instance', element,
          'Multi-instance activity has no loopCardinality.',
          'add <bpmn:loopCardinality xsi:type="bpmn:tFormalExpression">${environment.variables.items.length}</bpmn:loopCardinality>');
      } else if (cardinality && !/^\d+$/.test(cardinality)) {
        checkNodeExpression(element, cardinality, 'loopCardinality', report);
      }
    }
  }

  return issues;
}

function checkNodeScript(element, body, kind, report) {
  const rule = kind === 'script' ? 'code/script' : 'code/condition';
  try {
    // the engine compiles the body as a classic script (no top-level return / await)
    new vm.Script(body, { filename: `${element.id}.js` });
  } catch (error) {
    const line = /:(\d+)\n/.exec(String(error.stack || ''));
    report('error', rule, element,
      `JavaScript syntax error${line ? ` (line ${line[1]})` : ''}: ${error.message}.`,
      /return/.test(error.message) ? 'scripts are not function bodies: finish with next(...) instead of return' : undefined);
    return;
  }

  const code = stripCommentsAndStrings(body);
  if (!/\bnext\s*\(/.test(code)) {
    report('error', rule, element,
      kind === 'script'
        ? 'Script never calls next(); the task would hang forever.'
        : 'Condition script never calls next(); the flow would never be evaluated.',
      kind === 'script' ? 'finish with next() or next(null, { key: value })' : 'finish with next(null, <boolean>)');
  }
  for (const [ pattern, name ] of SANDBOX_MISSING) {
    if (pattern.test(code)) {
      report('error', rule, element,
        `${name} does not exist inside the script sandbox.`,
        'scripts only see `environment` (variables, services), `content` and `next`; expose anything else as a service');
    }
  }
  if (/\bthis\s*\.\s*environment\b/.test(code)) {
    report('error', rule, element, 'Use `environment`, not `this.environment`, inside scripts.');
  }
  if (/\bawait\b/.test(code) && !/\basync\b/.test(code)) {
    report('error', rule, element, 'Top-level await is not available in scripts; use promise.then(...) and call next in it.');
  }
}

function checkNodeExpression(element, body, what, report) {
  const expressions = body.match(/\$\{[^}]*\}/g) || [];
  if (!expressions.length) {
    if (what === 'Condition') {
      report('error', 'code/condition', element,
        `Condition "${body}" is neither a \${...} expression nor a script.`,
        'use ${environment.variables.flag}, or add language="javascript" and call next(null, <boolean>)');
    }
    return;
  }
  for (const expression of expressions) {
    if (!SIMPLE_EXPRESSION.test(expression)) {
      report('error', what === 'Condition' ? 'code/condition' : 'code/expression', element,
        `${what} ${expression} uses operators; \${...} expressions only resolve property paths and service calls ` +
        '(anything else silently evaluates to undefined).',
        'use a script instead: <bpmn:conditionExpression xsi:type="bpmn:tFormalExpression" language="javascript">' +
        'next(null, environment.variables.amount > 100);</bpmn:conditionExpression>');
    }
  }
}

/** Good enough to keep `next(` inside comments or strings from satisfying the check. */
function stripCommentsAndStrings(code) {
  return code
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\/\/[^\n]*/g, ' ')
    .replace(/(['"])(?:\\.|(?!\1)[^\\\n])*\1/g, '""');
}

/** Names of the service functions a diagram binds to. */
export function requiredServices(definitions) {
  const services = new Map();
  for (const { element } of allFlowElements(definitions)) {
    const match = SERVICE_EXPRESSION.exec(element.implementation || '');
    if (match) {
      if (!services.has(match[1])) services.set(match[1], []);
      services.get(match[1]).push(element.id);
    }
  }
  return services;
}

// ---------------------------------------------------------------------------------------
// Camunda 8: FEEL expressions (what the syntax check of the compatibility linter misses)
// ---------------------------------------------------------------------------------------

/** Every FEEL expression ("=...") of an element, including its Zeebe extensions. */
function feelExpressionsOf(element) {
  const found = [];
  const seen = new Set();
  const visit = (value, depth) => {
    if (!value || depth > 6 || seen.has(value)) return;
    if (typeof value === 'string') {
      if (value.trim().startsWith('=')) found.push(value.trim().slice(1));
      return;
    }
    if (typeof value !== 'object') return;
    seen.add(value);
    if (Array.isArray(value)) {
      value.forEach(item => visit(item, depth + 1));
      return;
    }
    for (const [ key, child ] of Object.entries(value)) {
      if (key === '$parent' || key === '$model' || key === '$descriptor') continue;
      // do not wander into other flow elements
      if (child && child.$type && /^bpmn:(?!FormalExpression|Expression)/.test(child.$type) &&
          key !== 'extensionElements' && key !== 'loopCharacteristics' && key !== 'eventDefinitions' &&
          key !== 'conditionExpression' && key !== 'timeDuration' && key !== 'timeDate' && key !== 'timeCycle') {
        continue;
      }
      visit(child, depth + 1);
    }
    if (value.$attrs) visit(Object.values(value.$attrs), depth + 1);
  };
  for (const key of [ 'conditionExpression', 'extensionElements', 'loopCharacteristics', 'eventDefinitions' ]) {
    visit(element[key], 0);
  }
  return found;
}

function editDistance(a, b) {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let previous = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const current = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, previous + (a[i - 1] === b[j - 1] ? 0 : 1));
      previous = current;
    }
  }
  return row[b.length];
}

function checkFeel(definitions, report) {
  const uses = new Map(); // variable name -> [ element ]
  const targets = [
    ...allFlowElements(definitions).map(e => e.element),
    ...definitions.rootElements.filter(e => is(e, 'bpmn:Message'))
  ];

  for (const element of targets) {
    for (const expression of feelExpressionsOf(element)) {
      const operator = /===|==|!==|&&|\|\|/.exec(expression.replace(/"[^"]*"/g, '""'));
      if (operator) {
        report('error', 'code/feel', element,
          `FEEL has no "${operator[0]}" operator: =${expression}`,
          'FEEL compares with = and !=, and combines with "and" / "or"');
        continue;
      }
      let result;
      try {
        result = evaluateFeel(expression, {});
      } catch {
        continue; // syntax errors are reported by the compatibility linter
      }
      const warnings = result.warnings || [];
      const missing = warnings.filter(w => w.type === 'NO_VARIABLE_FOUND')
        .map(w => (/'([^']+)'/.exec(w.message) || [])[1]).filter(Boolean);
      const called = warnings.some(w => w.type === 'NO_FUNCTION_FOUND');
      // an unknown name followed by a failed call is a misspelled built-in function
      const unknownFunction = called && missing.find(name => new RegExp(`${name}\\s*\\(`).test(expression));
      if (unknownFunction) {
        report('error', 'code/feel', element,
          `Unknown FEEL function "${unknownFunction}" in =${expression}`,
          'check the spelling against the FEEL built-in functions (max, min, sum, count, string length, ...)');
      }
      for (const name of missing) {
        if (name === unknownFunction) continue;
        if (!uses.has(name)) uses.set(name, []);
        uses.get(name).push(element);
      }
    }
  }

  // a variable used once that is almost the name of another one is probably a typo
  const names = [ ...uses.keys() ];
  const reported = new Set();
  for (const name of names) {
    if (uses.get(name).length !== 1 || name.length < 4) continue;
    const twin = names.find(other => other !== name && uses.get(other).length >= uses.get(name).length &&
      editDistance(name, other) <= (name.length > 7 ? 2 : 1));
    if (!twin || reported.has(twin)) continue;
    reported.add(name);
    report('warn', 'code/feel', uses.get(name)[0],
      `Variable "${name}" is used only here and looks like a misspelling of "${twin}".`,
      'make the names agree, or accept the warning if both variables really exist');
  }
}
