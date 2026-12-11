#!/usr/bin/env node
// Stop hook: do not let a session end while diagrams under processes/ have errors.
// Blocks once; a second stop attempt (stop_hook_active) always passes.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

let input = {};
try {
  input = JSON.parse(fs.readFileSync(0, 'utf8') || '{}');
} catch {
  process.exit(0);
}
if (input.stop_hook_active) process.exit(0);

try {
  const { loadConfig } = await import(path.join(root, 'tools/lib/config.mjs'));
  const { checkFile, formatReport } = await import(path.join(root, 'tools/lib/check/index.mjs'));
  const dir = path.join(root, loadConfig().processes);
  if (!fs.existsSync(dir)) process.exit(0);

  const reports = [];
  for (const entry of fs.readdirSync(dir, { recursive: true })) {
    if (!String(entry).endsWith('.bpmn')) continue;
    const file = path.join(dir, String(entry));
    const result = await checkFile(file);
    if (result.errors) {
      result.file = path.relative(root, file);
      reports.push(formatReport(result));
    }
  }
  if (reports.length) {
    process.stdout.write(JSON.stringify({
      decision: 'block',
      reason: 'BPMN diagrams still have errors. Fix them (or tell the user why they remain) before finishing:\n\n' +
        reports.join('\n\n') + '\n\nRe-run: npm run verify'
    }));
  }
  process.exit(0);
} catch {
  process.exit(0);
}
