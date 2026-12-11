// Public API for scenario tests (processes/<id>/<id>.test.mjs).
//
//   const run = await startProcess(file, { variables, services });
//   run.state        'completed' | 'waiting' | 'failed' | 'stuck'
//   run.path         flow node ids in execution order      run.passed('A', 'B')
//   run.endEvents    end events reached                    run.variables
//   run.waiting      [{ id, kind: 'userTask' | 'message' | 'timer' | ... }]
//   await run.complete(taskId, result)      await run.sendMessage(idOrName, payload)
//   await run.fireTimer(eventId)            await run.sendSignal(idOrName, payload)
//
// Service mocks are async functions: async (variables, context) => result.
// Throw bpmnError('Err_Code') from a mock to trigger an error boundary event.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export { startProcess, bpmnError, ProcessRun } from './lib/harness.mjs';

/** The .bpmn file that sits next to a test file: bpmnFile(import.meta.url). */
export function bpmnFile(testUrl) {
  const testFile = fileURLToPath(testUrl);
  const file = path.join(path.dirname(testFile), path.basename(testFile).replace(/\.test\.mjs$/, '.bpmn'));
  // `npm run bpmn -- mutate` runs the same tests against a modified copy of the diagram
  if (process.env.BPMN_MUTANT_FILE && path.resolve(process.env.BPMN_MUTANT_OF || '') === path.resolve(file)) {
    return process.env.BPMN_MUTANT_FILE;
  }
  return file;
}
