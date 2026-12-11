// `doctor`: is this machine ready to work on BPMN models? Every check names its fix.
// Dependencies are imported lazily so the command still runs when they are missing.
import fs from 'node:fs';
import path from 'node:path';

import { PROJECT_ROOT } from './config.mjs';

const PACKAGES = [
  'bpmn-moddle', 'zeebe-bpmn-moddle', 'bpmnlint', 'bpmnlint-plugin-camunda-compat', 'elkjs',
  'bpmn-auto-layout', 'bpmn-engine', 'bpmn-elements', 'feelin', 'bpmn-js', 'puppeteer'
];

const AGENT_FILES = [
  'AGENTS.md', 'SETUP.md', 'CLAUDE.md', 'GEMINI.md',
  '.claude/skills/bpmn-model/SKILL.md', '.claude/skills/bpmn-code/SKILL.md',
  '.claude/skills/bpmn-test/SKILL.md', '.claude/skills/bpmn-review/SKILL.md',
  '.claude/agents/bpmn-modeler.md', '.claude/agents/bpmn-reviewer.md', '.claude/agents/bpmn-tester.md',
  '.claude/hooks/bpmn-check.mjs', '.claude/hooks/bpmn-bash.mjs', '.claude/hooks/bpmn-stop.mjs',
  '.claude/settings.json'
];

function compareVersions(a, b) {
  const left = a.split('.').map(Number);
  const right = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if ((left[i] || 0) !== (right[i] || 0)) return (left[i] || 0) - (right[i] || 0);
  }
  return 0;
}

function browserFix(message) {
  if (/shared librar|libnss|libatk|libgbm|cannot open shared object/i.test(message)) {
    return 'Linux system libraries are missing: as root run ' +
      '`npx puppeteer browsers install chrome-headless-shell --install-deps`, or install Chromium ' +
      'with the package manager and set BPMN_CHROME=/usr/bin/chromium';
  }
  if (/Could not find|no executable|ENOENT|Browser was not found/i.test(message)) {
    return 'the rendering browser is not installed: run `npx puppeteer browsers install chrome-headless-shell`, ' +
      'or point BPMN_CHROME at an installed Chrome / Chromium binary';
  }
  return 'run `npx puppeteer browsers install chrome-headless-shell`; if a browser is already installed, ' +
    'set BPMN_CHROME=/path/to/chrome';
}

/**
 * @returns {Promise<{ ok: boolean, checks: Array<{ name, status: 'ok'|'warn'|'fail', detail, fix? }> }>}
 */
export async function runDoctor() {
  const checks = [];
  const add = (name, status, detail, fix) => checks.push({ name, status, detail, ...(fix ? { fix } : {}) });

  // 1. Node.js
  const wanted = (JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, 'package.json'), 'utf8')).engines || {})
    .node.replace(/[^\d.]/g, '');
  const node = process.versions.node;
  if (compareVersions(node, wanted) >= 0) add('Node.js', 'ok', `v${node}`);
  else add('Node.js', 'fail', `v${node}, need ${wanted} or newer`, 'install a current Node.js LTS (for example with nvm, fnm or the system package manager)');

  // 2. npm packages
  const missing = PACKAGES.filter(name =>
    !fs.existsSync(path.join(PROJECT_ROOT, 'node_modules', name, 'package.json')));
  if (missing.length) {
    add('npm packages', 'fail', `not installed: ${missing.join(', ')}`, 'run `npm ci` in the repository root');
    return { ok: false, checks };
  }
  add('npm packages', 'ok', `${PACKAGES.length} required packages resolve`);

  // 3. model -> layout -> check -> execute, in memory
  const template = fs.readFileSync(path.join(PROJECT_ROOT, 'tools/templates/process.bpmn'), 'utf8')
    .replaceAll('Definitions___PROCESS_ID__', 'Definitions_Doctor')
    .replaceAll('__PROCESS_ID__', 'doctor').replaceAll('__PROCESS_NAME__', 'Doctor')
    .replaceAll('__START__', 'Check started').replaceAll('__WORK__', 'Do work').replaceAll('__END__', 'Check finished');
  let laidOut = null;
  try {
    const { layoutXml } = await import('./layout.mjs');
    const { checkXml } = await import('./check/index.mjs');
    laidOut = (await layoutXml(template)).xml;
    const result = await checkXml(laidOut, { file: 'doctor.bpmn' });
    if (result.errors) throw new Error(result.issues.map(issue => issue.message).join('; '));
    add('layout and checks', 'ok', 'a sample process lays out and validates');
  } catch (error) {
    add('layout and checks', 'fail', error.message, 'run `npm ci` again; if it persists run `npm run test:tools` and read the first failure');
  }
  try {
    const { startProcess } = await import('./harness.mjs');
    const run = await startProcess(null, { xml: laidOut || template });
    if (run.state !== 'completed') throw new Error(`sample process ended in state "${run.state}"`);
    add('process engine', 'ok', 'a sample process with a script task runs to its end');
  } catch (error) {
    add('process engine', 'fail', error.message, 'run `npm ci` again; then `npm run test:tools`');
  }

  // 4. rendering browser and label font
  try {
    const { renderBpmn, measureInBrowser, rendererInfo, closeRenderer } = await import('./render.mjs');
    try {
      const rendered = await renderBpmn(laidOut || template, { scale: 1 });
      if (!rendered.png || rendered.png.length < 500) throw new Error('the renderer produced an empty image');
      const info = await rendererInfo();
      add('rendering browser', 'ok', `renders a diagram (${rendered.width}x${rendered.height}) with the ${info.source}: ${info.path}`);

      const { textWidth } = await import('./util.mjs');
      const sample = 'Check credit score Проверить кредитный рейтинг 1 000 000?';
      const measured = await measureInBrowser(sample, 12);
      const expected = textWidth(sample, 12);
      const deviation = Math.abs(measured - expected) / expected;
      if (deviation <= 0.03) {
        add('label font', 'ok', 'text is measured as the layout expects (Arial metrics)');
      } else {
        add('label font', 'warn',
          `text renders ${Math.round(deviation * 100)}% ${measured > expected ? 'wider' : 'narrower'} than the layout assumes`,
          'install Arial or the metric-compatible Liberation Sans (Debian/Ubuntu: `apt-get install fonts-liberation`), ' +
          'otherwise labels may be cut or overlap in rendered images');
      }
    } finally {
      await closeRenderer();
    }
  } catch (error) {
    const message = String(error.message || error).split('\n')[0];
    add('rendering browser', 'fail', message, browserFix(String(error.message || error)));
  }

  // 5. instructions, skills, hooks
  const absent = AGENT_FILES.filter(file => !fs.existsSync(path.join(PROJECT_ROOT, file)));
  if (absent.length) add('agent instructions', 'fail', `missing: ${absent.join(', ')}`, 'restore the files from version control');
  else add('agent instructions', 'ok', 'AGENTS.md, 4 skills, 3 subagents and 3 hooks are in place');

  if (fs.existsSync(path.join(PROJECT_ROOT, '.agents/skills/bpmn-model/SKILL.md'))) {
    add('skills for other agents', 'ok', '.agents/skills points at the skills');
  } else {
    add('skills for other agents', 'warn', '.agents/skills does not resolve (a symlink lost in checkout?)',
      'recreate it: `ln -sfn ../.claude/skills .agents/skills` (Windows without symlinks: copy .claude/skills to .agents/skills); ' +
      'only needed for Codex, Gemini CLI and opencode');
  }

  try {
    const settings = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, '.claude/settings.json'), 'utf8'));
    const hooks = settings.hooks || {};
    const wired = JSON.stringify(hooks);
    const all = [ 'bpmn-check.mjs', 'bpmn-bash.mjs', 'bpmn-stop.mjs' ].every(name => wired.includes(name));
    if (all) add('Claude Code hooks', 'ok', 'file-edit, shell and stop hooks are configured');
    else add('Claude Code hooks', 'warn', 'not every hook is configured in .claude/settings.json', 'restore .claude/settings.json from version control');
  } catch (error) {
    if (!absent.includes('.claude/settings.json')) add('Claude Code hooks', 'warn', `.claude/settings.json is unreadable: ${error.message}`);
  }

  // 6. the diagrams of this repository
  try {
    const { loadConfig } = await import('./config.mjs');
    const { checkFile } = await import('./check/index.mjs');
    const dir = path.join(PROJECT_ROOT, loadConfig().processes);
    const files = fs.existsSync(dir)
      ? fs.readdirSync(dir, { recursive: true }).map(String).filter(f => f.endsWith('.bpmn'))
      : [];
    let failing = 0;
    for (const file of files) {
      const result = await checkFile(path.join(dir, file));
      if (result.errors || result.warnings) failing++;
    }
    if (failing) add('existing diagrams', 'warn', `${failing} of ${files.length} diagrams have findings`, 'run `npm run verify` and fix them before starting new work');
    else add('existing diagrams', 'ok', `${files.length} diagrams pass all checks`);
  } catch (error) {
    add('existing diagrams', 'warn', error.message, 'run `npm run verify`');
  }

  return { ok: !checks.some(check => check.status === 'fail'), checks };
}
