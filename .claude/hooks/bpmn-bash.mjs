#!/usr/bin/env node
// PostToolUse hook for Bash: diagrams are often changed with sed / python / heredocs,
// which the file-edit hook never sees. After every shell command, validate the .bpmn
// files that changed since the previous look and report errors (and only errors: a
// command that left everything valid stays silent).
import fs from 'node:fs';
import path from 'node:path';

let input = {};
try {
  input = JSON.parse(fs.readFileSync(0, 'utf8') || '{}');
} catch {
  process.exit(0);
}

const command = String((input.tool_input && input.tool_input.command) || '');

// workbenches this command may have touched: the session's project, the working
// directory, and every directory the command changes into
const candidates = new Set([ process.env.CLAUDE_PROJECT_DIR, input.cwd ].filter(Boolean));
for (const match of command.matchAll(/\bcd\s+("([^"]+)"|'([^']+)'|([^\s;&|]+))/g)) {
  const dir = match[2] || match[3] || match[4];
  candidates.add(path.resolve(input.cwd || process.cwd(), dir));
}

const reports = [];
for (const root of candidates) {
  const checker = path.join(root, 'tools', 'lib', 'check', 'index.mjs');
  if (!fs.existsSync(checker)) continue;
  try {
    const { loadConfig } = await import(path.join(root, 'tools/lib/config.mjs'));
    const dir = path.join(root, loadConfig().processes);
    if (!fs.existsSync(dir)) continue;

    const outDir = path.join(root, '.bpmn-out');
    const stamp = path.join(outDir, '.hook-stamp');
    const since = fs.existsSync(stamp) ? fs.statSync(stamp).mtimeMs : 0;
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(stamp, '');
    if (!since) continue; // first run: nothing to compare with

    const { checkFile, formatReport } = await import(checker);
    for (const entry of fs.readdirSync(dir, { recursive: true })) {
      if (!String(entry).endsWith('.bpmn')) continue;
      const file = path.join(dir, String(entry));
      if (fs.statSync(file).mtimeMs <= since) continue;
      const result = await checkFile(file);
      if (!result.errors) continue;
      result.file = path.relative(root, file);
      reports.push(formatReport(result));
    }
  } catch {
    // never block work because the hook itself failed
  }
}

if (reports.length) {
  process.stderr.write(
    'A .bpmn file changed by this command does not pass the checks:\n\n' + reports.join('\n\n') + '\n'
  );
  process.exit(2);
}
process.exit(0);
