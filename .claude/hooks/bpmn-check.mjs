#!/usr/bin/env node
// PostToolUse hook: after an agent writes a .bpmn file, validate it and hand the
// findings straight back: errors via exit code 2 (stderr is shown to the agent), the
// "now run layout" reminder as additional context.
import fs from 'node:fs';
import path from 'node:path';

let input = {};
try {
  input = JSON.parse(fs.readFileSync(0, 'utf8') || '{}');
} catch {
  process.exit(0);
}

const file = input.tool_input && input.tool_input.file_path;
if (!file || !file.endsWith('.bpmn') || !fs.existsSync(file)) process.exit(0);
if (path.resolve(file).includes(`${path.sep}fixtures${path.sep}`)) process.exit(0);

// the workbench the file belongs to: nearest ancestor that carries the toolbox
// (the session's project, or a copy / worktree of it)
let root = null;
for (let dir = path.dirname(path.resolve(file)); ; dir = path.dirname(dir)) {
  if (fs.existsSync(path.join(dir, 'tools', 'lib', 'check', 'index.mjs'))) {
    root = dir;
    break;
  }
  if (dir === path.dirname(dir)) break;
}
if (!root) process.exit(0);

try {
  // the shell hook compares against this stamp: this file is being reported right now
  fs.mkdirSync(path.join(root, '.bpmn-out'), { recursive: true });
  fs.writeFileSync(path.join(root, '.bpmn-out', '.hook-stamp'), '');

  const { checkFile, formatReport } = await import(path.join(root, 'tools/lib/check/index.mjs'));
  const relative = path.relative(root, path.resolve(file));
  const xml = fs.readFileSync(file, 'utf8');
  const hasDiagram = /<bpmndi:BPMNDiagram/.test(xml);

  const result = await checkFile(file, { layout: false });
  result.file = relative;
  const next = `npm run bpmn -- layout ${relative} && npm run bpmn -- check ${relative}`;

  if (result.errors) {
    // exit code 2: the report goes back to the agent as something to fix
    process.stderr.write(`${formatReport(result)}\nFix the model, then: ${next}\n`);
    process.exit(2);
  }

  // valid model: a reminder of the next step, not an error
  const notes = [];
  if (result.warnings) notes.push(formatReport(result));
  notes.push(
    `${relative} is structurally valid. ` +
    `${hasDiagram ? 'Its drawing may be stale' : 'It has no drawing yet'}: run ${next}, then render and look at the image.`
  );
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: notes.join('\n') }
  }));
  process.exit(0);
} catch (error) {
  // never block work because the hook itself failed
  process.stderr.write(`bpmn-check hook failed: ${error.message}\n`);
  process.exit(0);
}
