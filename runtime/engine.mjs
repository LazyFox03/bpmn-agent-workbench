// Reference runtime for the `node` profile: bpmn-engine plus three small conventions
// that make diagrams with embedded code predictable.
//
//  1. Services are plain async functions:  async (variables, context) => result
//  2. Results flow into process variables: an object returned by a service, passed to
//     next(null, {...}) by a script, or submitted for a user task / message is merged
//     into the variables; any other value is stored under the activity id.
//  3. Variables set inside a sub-process or a called process (call activity) are
//     visible to the calling scope afterwards.
//  4. When an error boundary event catches a BPMN error, `lastError` holds
//     { code, message, source } for the path that handles it.
//
// Tests (tools/testing.mjs) run processes through exactly this runtime, so a diagram
// that passes its scenario tests behaves the same when you embed it:
//
//   import { createRuntime } from './runtime/engine.mjs';
//   const { engine, listener } = await createRuntime({ source: xml, services });
//   await engine.execute({ listener, variables: { order } });
import { EventEmitter } from 'node:events';
import { Engine } from 'bpmn-engine';
import { BpmnModdle } from 'bpmn-moddle';

// the engine keeps bookkeeping next to user variables
const INTERNAL_KEYS = new Set([ 'fields', 'content', 'properties' ]);

const MERGED_TYPES = new Set([
  'bpmn:ScriptTask', 'bpmn:ServiceTask', 'bpmn:SendTask', 'bpmn:BusinessRuleTask',
  'bpmn:UserTask', 'bpmn:ManualTask', 'bpmn:ReceiveTask', 'bpmn:Task',
  // catch events report the type of their event definition
  'bpmn:MessageEventDefinition', 'bpmn:SignalEventDefinition'
]);
const SERVICE_TYPES = new Set([ 'bpmn:ServiceTask', 'bpmn:SendTask', 'bpmn:BusinessRuleTask' ]);

/** An error that a BPMN error boundary event / error event sub-process can catch. */
export function bpmnError(code, message = code) {
  const error = new Error(message);
  error.name = 'BpmnError';
  error.code = code;
  return error;
}

/** Process variables without engine bookkeeping. */
export function publicVariables(variables = {}) {
  return Object.fromEntries(Object.entries(variables).filter(([ key ]) => !INTERNAL_KEYS.has(key)));
}

function adaptService(name, fn) {
  return function service(scope, callback) {
    const context = {
      id: scope.content.id,
      name: scope.content.name,
      index: scope.content.index,
      service: name
    };
    Promise.resolve()
      .then(() => fn(publicVariables(scope.environment.variables), context))
      .then(result => callback(null, result), error => callback(error));
  };
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Black-box pools and their message flows document the outside world; the engine cannot
 * resolve them. Strip them (and the diagram) from the executable source.
 */
export async function executableSource(xml) {
  if (!/messageFlow|participant/.test(xml)) return xml;
  const moddle = new BpmnModdle();
  const { rootElement: definitions } = await moddle.fromXML(xml);
  for (const root of definitions.rootElements || []) {
    if (root.$type !== 'bpmn:Collaboration') continue;
    const blackBoxes = new Set((root.participants || []).filter(p => !p.processRef));
    root.messageFlows = (root.messageFlows || []).filter(flow =>
      flow.sourceRef && flow.targetRef && !blackBoxes.has(flow.sourceRef) && !blackBoxes.has(flow.targetRef));
    root.participants = (root.participants || []).filter(p => !blackBoxes.has(p));
  }
  definitions.diagrams = [];
  const { xml: executable } = await moddle.toXML(definitions);
  return executable;
}

/**
 * @param {{ source: string, name?: string, services?: Record<string, Function>, timers?: object }} options
 * @returns {Promise<{ engine: Engine, listener: EventEmitter }>}
 */
export async function createRuntime({ source, name = 'process', services = {}, timers } = {}) {
  const adapted = Object.fromEntries(
    Object.entries(services).map(([ key, fn ]) => [ key, adaptService(key, fn) ])
  );
  source = await executableSource(source);
  const engine = new Engine({ name, source, services: adapted, ...(timers ? { timers } : {}) });
  const listener = new EventEmitter();

  // scope execution id -> environment of that scope (process or sub-process)
  const environments = new Map();
  const remember = api => {
    const parent = api.content && api.content.parent;
    if (parent && parent.executionId && !environments.has(parent.executionId)) {
      environments.set(parent.executionId, api.environment);
    }
  };

  // call activity execution id -> environment of the calling scope
  const callers = new Map();

  listener.on('activity.start', api => {
    remember(api);
    if (api.type === 'bpmn:CallActivity') callers.set(api.content.executionId, api.environment);
  });

  listener.on('activity.end', api => {
    remember(api);
    const variables = api.environment.variables;

    // convention 2: results become variables
    let output = api.content.output;
    if (output !== undefined && MERGED_TYPES.has(api.type)) {
      const unwrap = value => (Array.isArray(value) && value.length <= 1 ? value[0] : value);
      if (SERVICE_TYPES.has(api.type)) {
        output = api.content.isMultiInstance ? output.map(unwrap) : unwrap(output);
      }
      if (isPlainObject(output)) {
        Object.assign(variables, publicVariables(output));
      } else if (output !== undefined) {
        variables[api.id] = output;
      }
    }

    // convention 4: a caught BPMN error is available to the handling path
    if (api.type === 'bpmn:ErrorEventDefinition' && output && typeof output === 'object') {
      const inner = output.inner || {};
      variables.lastError = {
        code: output.code ?? inner.code ?? null,
        message: output.description ?? inner.message ?? output.name ?? null,
        source: (output.source && output.source.content && output.source.content.id) || null
      };
    }

    // convention 3: sub-process variables are visible in the enclosing scopes ...
    const parent = api.content.parent;
    for (const ancestor of (parent && parent.path) || []) {
      const outer = environments.get(ancestor.executionId);
      if (outer && outer !== api.environment) {
        Object.assign(outer.variables, publicVariables(variables));
      }
    }
    // ... and so are the variables of a process started by a call activity
    if (parent && parent.type === 'bpmn:Process') {
      for (const [ callId, caller ] of callers) {
        if (String(parent.executionId).endsWith(`_${callId}`) && caller !== api.environment) {
          Object.assign(caller.variables, publicVariables(variables));
        }
      }
    }
  });

  return { engine, listener };
}
