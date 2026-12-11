// Test harness: run a BPMN process step by step on the reference runtime, with virtual
// timers, mock services and a recorded execution path.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

import { createRuntime, publicVariables, bpmnError } from '../../runtime/engine.mjs';
import { parseBpmn, allFlowElements } from './model.mjs';
import { requiredServices } from './check/code-rules.mjs';
import { is } from './util.mjs';
import { PROJECT_ROOT } from './config.mjs';

export { bpmnError };

export const COVERAGE_DIR = path.join(PROJECT_ROOT, '.bpmn-out', 'coverage');

const WAIT_KINDS = {
  'bpmn:UserTask': 'userTask',
  'bpmn:ManualTask': 'manualTask',
  'bpmn:ReceiveTask': 'message',
  'bpmn:MessageEventDefinition': 'message',
  'bpmn:SignalEventDefinition': 'signal',
  'bpmn:ConditionalEventDefinition': 'condition'
};

/** BPMN timers never fire on their own; script timeouts run for real. */
class VirtualTimers {
  constructor(run) {
    this.run = run;
    this.pending = [];
    this.setTimeout = (callback, delay, ...args) => this.#set(null, callback, delay, args);
    this.clearTimeout = ref => this.#clear(ref);
  }

  get executing() {
    return this.pending;
  }

  register(owner) {
    return {
      setTimeout: (callback, delay, ...args) => this.#set(owner, callback, delay, args),
      clearTimeout: ref => this.#clear(ref)
    };
  }

  #set(owner, callback, delay, args) {
    const isBpmnTimer = owner && 'timeout' in owner &&
      (owner.timeDuration !== undefined || owner.timeDate !== undefined || owner.timeCycle !== undefined);
    if (isBpmnTimer) {
      const ref = { id: owner.id || (args[0] && args[0].id), callback, args, delay, owner };
      this.pending.push(ref);
      return ref;
    }
    this.run.inflight++;
    const ref = { native: null };
    ref.native = setTimeout(() => {
      this.run.inflight--;
      callback(...args);
    }, delay);
    return ref;
  }

  #clear(ref) {
    if (!ref) return;
    const index = this.pending.indexOf(ref);
    if (index >= 0) {
      this.pending.splice(index, 1);
    } else if (ref.native) {
      clearTimeout(ref.native);
      this.run.inflight = Math.max(0, this.run.inflight - 1);
    }
  }
}

export class ProcessRun {
  /** 'completed' | 'waiting' | 'failed' | 'stuck' ('running' only while stepping) */
  state = 'running';
  /** ids of flow nodes in the order they were entered (boundary events: when triggered) */
  path = [];
  /** ids of the sequence flows taken */
  flows = [];
  /** ids of end events reached */
  endEvents = [];
  /** results per activity id */
  outputs = {};
  /** [{ service, task, variables }] in call order */
  serviceCalls = [];
  /** error that terminated the process, if any */
  error = null;

  inflight = 0;
  #events = 0;
  #waiting = [];
  #engine;
  #environment = null;
  #info;
  #timers;
  #settleTimeout;

  constructor({ file, xml, info, settleTimeout }) {
    this.file = file;
    this.xml = xml;
    this.#info = info;
    this.#settleTimeout = settleTimeout;
    this.#timers = new VirtualTimers(this);
  }

  /** Snapshot of the current process variables (plain objects of this realm). */
  get variables() {
    return this.#environment ? snapshot(publicVariables(this.#environment.variables)) : {};
  }

  /** What the process is waiting for: [{ id, kind, name }] plus pending timers. */
  get waiting() {
    return [
      ...this.#waiting.map(w => ({ id: w.id, kind: w.kind, name: this.#info.names.get(w.id) || null })),
      ...this.#timers.pending.map(t => ({ id: t.id, kind: 'timer', name: this.#info.names.get(t.id) || null }))
    ];
  }

  get completed() {
    return this.state === 'completed';
  }

  /** @internal */
  async _start({ variables, services }) {
    const tracked = {};
    for (const [ name, fn ] of Object.entries(services)) {
      tracked[name] = async (vars, context) => {
        this.serviceCalls.push({ service: name, task: context.id, variables: snapshot(vars) });
        this.inflight++;
        try {
          return await fn(vars, context);
        } finally {
          this.inflight--;
        }
      };
    }
    for (const name of this.#info.services.keys()) {
      if (!tracked[name]) {
        tracked[name] = () => {
          throw new Error(
            `service "${name}" (used by ${this.#info.services.get(name).join(', ')}) has no mock; ` +
            `pass services: { ${name}: async (variables) => ({ ... }) }`
          );
        };
      }
    }

    const { engine, listener } = await createRuntime({
      source: this.xml, name: path.basename(this.file || 'process'), services: tracked, timers: this.#timers
    });
    this.#engine = engine;

    const mainProcess = this.#info.mainProcessId;
    listener.on('activity.start', api => {
      this.#events++;
      const parent = api.content.parent;
      if (!this.#environment && parent && parent.type === 'bpmn:Process' &&
          (!mainProcess || parent.id === mainProcess)) {
        this.#environment = api.environment;
      }
      if (!this.#info.boundaryEvents.has(api.id) && this.path[this.path.length - 1] !== api.id) {
        this.path.push(api.id);
      }
    });
    listener.on('flow.take', api => {
      this.#events++;
      this.flows.push(api.id);
    });
    listener.on('activity.wait', api => {
      this.#events++;
      const kind = WAIT_KINDS[api.type];
      if (!kind) return;
      this.#waiting.push({ id: api.id, kind, api, executionId: api.executionId });
    });
    const release = api => {
      this.#events++;
      this.#waiting = this.#waiting.filter(w => !(w.id === api.id && (
        w.executionId === api.executionId || w.executionId === api.content.executionId ||
        !api.content.isMultiInstance
      )));
    };
    listener.on('activity.end', api => {
      release(api);
      if (api.content.output !== undefined) this.outputs[api.id] = snapshot(api.content.output);
      if (this.#info.boundaryEvents.has(api.id)) this.path.push(api.id);
      if (this.#info.endEvents.has(api.id)) this.endEvents.push(api.id);
    });
    listener.on('activity.leave', release);
    listener.on('activity.discard', release);

    engine.once('end', () => {
      this.#events++;
      this.state = 'completed';
    });
    engine.once('error', error => {
      this.#events++;
      this.state = 'failed';
      this.error = error;
    });

    try {
      await engine.execute({ listener, variables: structuredClone(variables) });
    } catch (error) {
      this.state = 'failed';
      this.error = error;
    }
    await this.#settle();
    return this;
  }

  async #settle() {
    const deadline = Date.now() + this.#settleTimeout;
    let last = -1;
    let stable = 0;
    for (;;) {
      await new Promise(resolve => setImmediate(resolve));
      if (this.inflight === 0 && this.#events === last) {
        if (++stable >= 3) break;
      } else {
        stable = 0;
      }
      last = this.#events;
      if (Date.now() > deadline) {
        throw new Error(
          `process did not settle within ${this.#settleTimeout} ms ` +
          '(a service mock never resolved or a script never called next())'
        );
      }
    }
    if (this.state === 'completed' || this.state === 'failed') {
      this.#waiting = [];
      this.#timers.pending.length = 0;
    }
    if (this.state === 'running' || this.state === 'waiting') {
      this.state = this.waiting.length ? 'waiting' : 'running';
      if (this.state === 'running') {
        // nothing left to wait for, yet the engine did not end: a token is stuck
        this.state = 'stuck';
      }
    }
    this.#recordCoverage();
    return this;
  }

  /** Take the next matching wait state out of the list (it is about to be signalled). */
  #find(id, kinds) {
    // messages and signals may also be addressed by the id / name of the referenced element
    const targets = this.#info.references.get(id) || [];
    const wait = this.#waiting.find(w => w.id === id && kinds.includes(w.kind)) ||
      this.#waiting.find(w => targets.includes(w.id) && kinds.includes(w.kind));
    if (wait) this.#waiting.splice(this.#waiting.indexOf(wait), 1);
    return wait;
  }

  #describeWaiting() {
    const list = this.waiting.map(w => `${w.id} (${w.kind})`).join(', ');
    return list ? `currently waiting: ${list}` : `nothing is waiting; state is "${this.state}"`;
  }

  /** Complete a user / manual task. `result` (an object) is merged into the variables. */
  async complete(taskId, result = {}) {
    const wait = this.#find(taskId, [ 'userTask', 'manualTask' ]);
    if (!wait) throw new Error(`no task "${taskId}" is waiting; ${this.#describeWaiting()}`);
    wait.api.signal(result);
    return this.#settle();
  }

  /** Deliver a message to a waiting catch event / receive task (element id, message id or name). */
  async sendMessage(target, payload = {}) {
    const wait = this.#find(target, [ 'message' ]);
    if (!wait) throw new Error(`nothing waits for message "${target}"; ${this.#describeWaiting()}`);
    wait.api.signal(payload);
    return this.#settle();
  }

  /** Broadcast a signal (element id, signal id or name). */
  async sendSignal(target, payload = {}) {
    const wait = this.#find(target, [ 'signal' ]);
    if (!wait) throw new Error(`nothing waits for signal "${target}"; ${this.#describeWaiting()}`);
    wait.api.signal(payload);
    return this.#settle();
  }

  /** Let a pending timer (timer event id) elapse. */
  async fireTimer(eventId) {
    const timer = this.#timers.pending.find(t => t.id === eventId);
    if (!timer) throw new Error(`no timer "${eventId}" is pending; ${this.#describeWaiting()}`);
    this.#timers.pending.splice(this.#timers.pending.indexOf(timer), 1);
    this.#events++;
    timer.callback(...timer.args);
    return this.#settle();
  }

  /** Stop the engine; call when a test ends while the process is still waiting. */
  stop() {
    try {
      this.#engine.stop();
    } catch {
      // already stopped
    }
  }

  /** Did the run pass through these elements in this order (other steps may lie between)? */
  passed(...ids) {
    let index = 0;
    for (const id of this.path) {
      if (id === ids[index]) index++;
    }
    return index === ids.length;
  }

  #recordCoverage() {
    if (!process.env.BPMN_COVERAGE || !this.file) return;
    fs.mkdirSync(COVERAGE_DIR, { recursive: true });
    const relative = path.relative(PROJECT_ROOT, path.resolve(this.file));
    const name = crypto.createHash('sha1').update(relative).digest('hex').slice(0, 12);
    const target = path.join(COVERAGE_DIR, `${name}-${process.pid}.json`);
    let visited = [];
    if (fs.existsSync(target)) {
      visited = JSON.parse(fs.readFileSync(target, 'utf8')).visited;
    }
    const merged = [ ...new Set([ ...visited, ...this.path, ...this.flows ]) ];
    fs.writeFileSync(target, JSON.stringify({ file: relative, visited: merged }));
  }
}

/**
 * Scripts run in their own VM context, so the objects they create have foreign
 * prototypes and fail assert.deepStrictEqual. Clone them into this realm.
 */
function snapshot(value) {
  try {
    return structuredClone(value);
  } catch {
    return value;
  }
}

async function inspect(xml) {
  const { definitions } = await parseBpmn(xml);
  const names = new Map();
  const boundaryEvents = new Set();
  const references = new Map(); // message / signal id or name -> ids of elements that wait for it
  const addReference = (root, elementId) => {
    for (const key of [ root.id, root.name ]) {
      if (!key) continue;
      if (!references.has(key)) references.set(key, []);
      references.get(key).push(elementId);
    }
  };
  for (const { element } of allFlowElements(definitions)) {
    if (element.name) names.set(element.id, element.name);
    if (is(element, 'bpmn:BoundaryEvent')) boundaryEvents.add(element.id);
    if (element.messageRef) addReference(element.messageRef, element.id);
    for (const definition of element.eventDefinitions || []) {
      if (definition.messageRef) addReference(definition.messageRef, element.id);
      if (definition.signalRef) addReference(definition.signalRef, element.id);
    }
  }
  const processes = definitions.rootElements.filter(e => is(e, 'bpmn:Process'));
  const executable = processes.filter(p => p.isExecutable);
  // end events that finish a process instance (not those of sub-processes or called processes)
  const endEvents = new Set(
    (executable.length ? executable : processes)
      .flatMap(p => p.flowElements || [])
      .filter(e => is(e, 'bpmn:EndEvent'))
      .map(e => e.id)
  );
  return {
    names,
    endEvents,
    boundaryEvents,
    references,
    services: requiredServices(definitions),
    mainProcessId: executable.length === 1 ? executable[0].id : null
  };
}

/**
 * Start a process instance and run it until it completes or waits.
 *
 * @param {string} file path to a .bpmn file
 * @param {object} [options]
 * @param {object} [options.variables] initial process variables
 * @param {Record<string, Function>} [options.services] mocks: async (variables, context) => result
 * @param {number} [options.settleTimeout=5000]
 * @returns {Promise<ProcessRun>}
 */
export async function startProcess(file, options = {}) {
  const { variables = {}, services = {}, settleTimeout = 5000, xml: inlineXml } = options;
  const xml = inlineXml || fs.readFileSync(file, 'utf8');
  const info = await inspect(xml);
  const run = new ProcessRun({ file, xml, info, settleTimeout });
  return run._start({ variables, services });
}
