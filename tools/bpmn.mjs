#!/usr/bin/env node
// bpmn — command line toolbox for authoring BPMN 2.0 with coding agents.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { spawnSync } from 'node:child_process';

import { PROJECT_ROOT, loadConfig, profileOf } from './lib/config.mjs';

const HELP = `bpmn — BPMN 2.0 toolbox

Usage: npm run bpmn -- <command> [options]

  new <process-id> [--name "Title"]     scaffold processes/<id>/<id>.bpmn and its test
        [--profile camunda8] [--doc]    --profile camunda8: Zeebe / FEEL skeleton
                                        --doc: documentation-only diagram (no code, no tests)
  layout <file...> [--engine elk|grid]  regenerate the diagram (BPMNDI) from the model
  format <file...>                      canonical XML without touching the layout
  check [file|dir...] [--json]          validate structure, conventions, code and layout
        [--no-layout] [--strict]        (default: every .bpmn under processes/)
                                        --strict: unaccepted warnings fail too
  describe <file> [--scripts]           compact outline of a diagram (no XML, no DI)
  render <file...> [--out dir]          render to PNG under .bpmn-out/ (--svg, --pdf too)
        [--svg] [--pdf] [--scale n]
  run <file> [--vars json] [--do step]  execute a process locally and print its path
        [--service name=json] [--service-each name=jsonArray] [--fail name=Err_Code]
        [--auto] [--json]               --auto completes every user task and delivers every
                                        awaited message with {} until nothing but timers waits
  test [pattern] [--json]               run scenario tests and report element coverage
  mutate <file> [--max n] [--json]      change operators / constants in the embedded code one
                                        at a time and list the changes no test noticed
  coverage                              report coverage of the last test run
  doctor [--json]                       is this machine ready? node, packages, browser, fonts, hooks

Steps for "run --do":  complete:<taskId>[=json]  message:<id>[=json]  timer:<eventId>
--service-each answers a multi-instance task per instance: element N of the array for instance N.
`;

function fail(message) {
  console.error(`error: ${message}`);
  process.exit(2);
}

function findBpmnFiles(targets) {
  const config = loadConfig();
  const roots = targets.length ? targets : [ path.join(PROJECT_ROOT, config.processes) ];
  const files = [];
  for (const root of roots) {
    if (!fs.existsSync(root)) fail(`no such file or directory: ${root}`);
    if (fs.statSync(root).isDirectory()) {
      for (const entry of fs.readdirSync(root, { recursive: true })) {
        if (String(entry).endsWith('.bpmn') && !String(entry).includes('node_modules')) {
          files.push(path.join(root, String(entry)));
        }
      }
    } else {
      files.push(root);
    }
  }
  return files.sort();
}

function relative(file) {
  return path.relative(process.cwd(), path.resolve(file)) || file;
}

function parseJson(text, what) {
  try {
    return JSON.parse(text);
  } catch (error) {
    fail(`${what} is not valid JSON: ${error.message}`);
  }
}

function splitAssignment(text) {
  const index = text.indexOf('=');
  return index < 0 ? [ text, undefined ] : [ text.slice(0, index), text.slice(index + 1) ];
}

// ---------------------------------------------------------------------------------------

const commands = {
  async new(argv) {
    const { values, positionals } = parseArgs({
      args: argv, allowPositionals: true,
      options: { name: { type: 'string' }, profile: { type: 'string' }, doc: { type: 'boolean' } }
    });
    const id = positionals[0];
    if (!id || !/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(id)) {
      fail('usage: new <process-id>   (kebab-case, e.g. order-fulfillment)');
    }
    if (values.profile && ![ 'node', 'camunda8' ].includes(values.profile)) {
      fail('--profile must be node or camunda8 (use --doc for a documentation-only diagram)');
    }
    const kind = values.doc ? 'doc' : (values.profile === 'camunda8' ? 'camunda8' : 'node');
    const config = loadConfig();
    const dir = path.join(PROJECT_ROOT, config.processes, id);
    const file = path.join(dir, `${id}.bpmn`);
    if (fs.existsSync(file)) fail(`${relative(file)} already exists`);
    const title = values.name || id.split('-').map((w, i) => (i ? w : w[0].toUpperCase() + w.slice(1))).join(' ');
    // placeholder labels in the language of the title
    const russian = /[а-яё]/i.test(title);
    const labels = russian
      ? { START: 'Процесс запущен', WORK: 'Выполнить работу', END: 'Процесс завершён' }
      : { START: 'Process started', WORK: 'Do work', END: 'Process finished' };
    const pascal = id.split('-').map(w => w[0].toUpperCase() + w.slice(1)).join('');
    const templates = path.join(PROJECT_ROOT, 'tools', 'templates');
    const fill = text => text
      .replaceAll('Definitions___PROCESS_ID__', `Definitions_${pascal}`)
      .replaceAll('__PROCESS_ID__', id)
      .replaceAll('__PROCESS_NAME__', title)
      .replaceAll('__START__', labels.START)
      .replaceAll('__WORK__', labels.WORK)
      .replaceAll('__END__', labels.END);
    const sources = {
      node: [ 'process.bpmn', 'process.test.mjs' ],
      camunda8: [ 'process.camunda8.bpmn', 'process.camunda8.test.mjs' ],
      doc: [ 'process.doc.bpmn', null ]
    }[kind];
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, fill(fs.readFileSync(path.join(templates, sources[0]), 'utf8')));
    console.log(`created ${relative(file)}`);
    if (sources[1]) {
      const testFile = path.join(dir, `${id}.test.mjs`);
      fs.writeFileSync(testFile, fill(fs.readFileSync(path.join(templates, sources[1]), 'utf8')));
      console.log(`created ${relative(testFile)}`);
    }
    if (kind === 'doc') console.log('documentation-only diagram: no code, no scenario tests; `check` validates structure and layout');
    if (kind === 'camunda8') console.log('Camunda 8 diagram: validated statically, not executed locally; the test file asserts on the XML');
    console.log('next: edit the model, then `npm run bpmn -- layout <file>` and `npm run bpmn -- check <file>`');
  },

  async layout(argv) {
    const { values, positionals } = parseArgs({
      args: argv, allowPositionals: true,
      options: { engine: { type: 'string', default: 'auto' }, stdout: { type: 'boolean' } }
    });
    if (!positionals.length) fail('usage: layout <file...>');
    const { layoutXml } = await import('./lib/layout.mjs');
    for (const file of positionals) {
      const xml = fs.readFileSync(file, 'utf8');
      let result;
      try {
        result = await layoutXml(xml, { engine: values.engine });
      } catch (error) {
        fail(`${relative(file)}: ${error.message}\n       fix the model first: npm run bpmn -- check ${relative(file)} --no-layout`);
      }
      if (values.stdout) {
        process.stdout.write(result.xml);
        continue;
      }
      fs.writeFileSync(file, result.xml);
      const why = result.reason ? ` (${result.reason})` : '';
      console.log(`laid out ${relative(file)}  [engine: ${result.engine}${why}]`);
      for (const warning of result.warnings) console.log(`  warning: ${warning}`);
    }
  },

  async format(argv) {
    const { positionals } = parseArgs({ args: argv, allowPositionals: true });
    if (!positionals.length) fail('usage: format <file...>');
    const { formatXml } = await import('./lib/layout.mjs');
    for (const file of positionals) {
      fs.writeFileSync(file, await formatXml(fs.readFileSync(file, 'utf8')));
      console.log(`formatted ${relative(file)}`);
    }
  },

  async check(argv) {
    const { values, positionals } = parseArgs({
      args: argv, allowPositionals: true,
      options: {
        json: { type: 'boolean' },
        'no-layout': { type: 'boolean' },
        strict: { type: 'boolean' },
        quiet: { type: 'boolean' }
      }
    });
    const { checkFile, formatReport } = await import('./lib/check/index.mjs');
    const files = findBpmnFiles(positionals);
    if (!files.length) {
      console.log('no .bpmn files found');
      return;
    }
    const results = [];
    for (const file of files) {
      const result = await checkFile(file, { layout: !values['no-layout'] });
      result.file = relative(file);
      results.push(result);
    }
    const errors = results.reduce((sum, r) => sum + r.errors, 0);
    const warnings = results.reduce((sum, r) => sum + r.warnings, 0);
    const accepted = results.reduce((sum, r) => sum + r.accepted, 0);
    if (values.json) {
      console.log(JSON.stringify({ errors, warnings, accepted, results }, null, 2));
    } else {
      for (const result of results) {
        if (values.quiet && !result.issues.length) continue;
        console.log(formatReport(result));
      }
      if (results.length > 1 || values.quiet) {
        console.log(`\n${results.length} file(s): ${errors} error(s), ${warnings} warning(s)${accepted ? `, ${accepted} accepted` : ''}`);
      }
    }
    if (errors || (values.strict && warnings)) process.exitCode = 1;
  },

  async describe(argv) {
    const { values, positionals } = parseArgs({
      args: argv, allowPositionals: true, options: { scripts: { type: 'boolean' } }
    });
    if (positionals.length !== 1) fail('usage: describe <file> [--scripts]');
    const { loadBpmn, normalizeFlowRefs } = await import('./lib/model.mjs');
    const { describe } = await import('./lib/describe.mjs');
    const { definitions } = await loadBpmn(positionals[0]);
    normalizeFlowRefs(definitions);
    process.stdout.write(describe(definitions, { profile: profileOf(definitions), scripts: values.scripts }));
  },

  async render(argv) {
    const { values, positionals } = parseArgs({
      args: argv, allowPositionals: true,
      options: {
        out: { type: 'string' }, svg: { type: 'boolean' }, pdf: { type: 'boolean' },
        scale: { type: 'string', default: '1.5' }
      }
    });
    const files = findBpmnFiles(positionals);
    const { renderBpmn, closeRenderer } = await import('./lib/render.mjs');
    const outDir = path.resolve(values.out || path.join(PROJECT_ROOT, '.bpmn-out'));
    fs.mkdirSync(outDir, { recursive: true });
    try {
      for (const file of files) {
        const xml = fs.readFileSync(file, 'utf8');
        if (!/BPMNDiagram/.test(xml)) {
          fail(`${relative(file)} has no diagram; run: npm run bpmn -- layout ${relative(file)}`);
        }
        const result = await renderBpmn(xml, { scale: Number(values.scale), pdf: values.pdf });
        result.planes.forEach((plane, index) => {
          // collapsed sub-processes get their own image: <id>.<SubProcess id>.png
          const suffix = index === 0 ? '' : `.${plane.id}`;
          const base = path.join(outDir, `${path.basename(file, '.bpmn')}${suffix}`);
          fs.writeFileSync(`${base}.png`, plane.png);
          console.log(`rendered ${relative(`${base}.png`)}  (${plane.width}x${plane.height})`);
          for (const stale of fs.readdirSync(outDir)) {
            if (stale.startsWith(`${path.basename(base)}.part`)) fs.rmSync(path.join(outDir, stale));
          }
          plane.parts.forEach((part, partIndex) => {
            fs.writeFileSync(`${base}.part${partIndex + 1}.png`, part);
          });
          if (plane.parts.length) {
            console.log(`  wide diagram: also read the close-ups ${relative(`${base}.part1.png`)} … part${plane.parts.length}.png`);
          }
          if (values.svg) {
            fs.writeFileSync(`${base}.svg`, plane.svg);
            console.log(`rendered ${relative(`${base}.svg`)}`);
          }
          if (plane.pdf) {
            fs.writeFileSync(`${base}.pdf`, plane.pdf);
            console.log(`rendered ${relative(`${base}.pdf`)}`);
          }
        });
        for (const warning of result.warnings) console.log(`  warning: ${warning}`);
      }
    } finally {
      await closeRenderer();
    }
  },

  async run(argv) {
    const { values, positionals } = parseArgs({
      args: argv, allowPositionals: true,
      options: {
        vars: { type: 'string', default: '{}' },
        do: { type: 'string', multiple: true, default: [] },
        service: { type: 'string', multiple: true, default: [] },
        'service-each': { type: 'string', multiple: true, default: [] },
        fail: { type: 'string', multiple: true, default: [] },
        auto: { type: 'boolean' },
        json: { type: 'boolean' }
      }
    });
    if (positionals.length !== 1) fail('usage: run <file> [--vars json] [--do step]...');
    const file = positionals[0];
    const { startProcess, bpmnError } = await import('./lib/harness.mjs');
    const { loadBpmn } = await import('./lib/model.mjs');
    const { requiredServices } = await import('./lib/check/code-rules.mjs');

    const { definitions } = await loadBpmn(file);
    const services = {};
    const notes = [];
    for (const name of requiredServices(definitions).keys()) {
      services[name] = async () => ({});
    }
    for (const entry of values.service) {
      const [ name, json ] = splitAssignment(entry);
      const result = parseJson(json ?? '{}', `--service ${name}`);
      services[name] = async () => result;
    }
    for (const entry of values['service-each']) {
      const [ name, json ] = splitAssignment(entry);
      const results = parseJson(json ?? '[]', `--service-each ${name}`);
      if (!Array.isArray(results) || !results.length) fail(`--service-each ${name} needs a non-empty JSON array`);
      let calls = 0;
      // instance N of a multi-instance task gets element N; otherwise one per call
      services[name] = async (variables, context) =>
        results[(Number.isInteger(context.index) ? context.index : calls++) % results.length];
    }
    for (const entry of values.fail) {
      const [ name, code ] = splitAssignment(entry);
      services[name] = async () => {
        throw bpmnError(code || 'Err_Failed', `${name} failed`);
      };
    }
    const stubbed = [ ...requiredServices(definitions).keys() ].filter(name =>
      !values.service.some(e => splitAssignment(e)[0] === name) &&
      !values['service-each'].some(e => splitAssignment(e)[0] === name) &&
      !values.fail.some(e => splitAssignment(e)[0] === name));
    if (stubbed.length) notes.push(`services stubbed to return {}: ${stubbed.join(', ')}`);

    const run = await startProcess(file, { variables: parseJson(values.vars, '--vars'), services });
    for (const step of values.do) {
      const match = /^(complete|message|signal|timer):([^=]+)(?:=(.*))?$/s.exec(step);
      if (!match) fail(`cannot parse step "${step}" (use complete:<id>[=json], message:<id>[=json], timer:<id>)`);
      const [ , verb, id, json ] = match;
      const payload = json === undefined ? {} : parseJson(json, `step ${step}`);
      try {
        if (verb === 'complete') await run.complete(id, payload);
        if (verb === 'message') await run.sendMessage(id, payload);
        if (verb === 'signal') await run.sendSignal(id, payload);
        if (verb === 'timer') await run.fireTimer(id);
      } catch (error) {
        notes.push(`step "${step}" failed: ${error.message}`);
        break;
      }
    }
    if (values.auto) {
      for (let guard = 0; guard < 200 && run.state === 'waiting'; guard++) {
        const next = run.waiting.find(w => w.kind !== 'timer');
        if (!next) break;
        if (next.kind === 'message') await run.sendMessage(next.id, {});
        else if (next.kind === 'signal') await run.sendSignal(next.id, {});
        else await run.complete(next.id, {});
      }
    }

    const summary = {
      state: run.state,
      endEvents: run.endEvents,
      path: run.path,
      flows: run.flows,
      waiting: run.waiting,
      variables: run.variables,
      serviceCalls: run.serviceCalls.map(c => `${c.service} (${c.task})`),
      error: run.error ? { message: run.error.message, code: run.error.code } : null
    };
    run.stop();
    if (values.json) {
      console.log(JSON.stringify(summary, null, 2));
    } else {
      console.log(`state:     ${summary.state}${summary.endEvents.length ? `  → ${summary.endEvents.join(', ')}` : ''}`);
      console.log(`path:      ${summary.path.join(' → ')}`);
      if (summary.waiting.length) {
        console.log(`waiting:   ${summary.waiting.map(w => `${w.id} (${w.kind})`).join(', ')}`);
      }
      if (summary.serviceCalls.length) console.log(`services:  ${summary.serviceCalls.join(', ')}`);
      console.log(`variables: ${JSON.stringify(summary.variables)}`);
      if (summary.error) console.log(`error:     ${summary.error.message}${summary.error.code ? ` [${summary.error.code}]` : ''}`);
      for (const note of notes) console.log(`note:      ${note}`);
    }
    if (run.state === 'failed' || run.state === 'stuck') process.exitCode = 1;
    // pending virtual timers keep nothing alive, but real handles of a stopped engine may
    setImmediate(() => process.exit(process.exitCode || 0));
  },

  async test(argv) {
    const { values, positionals } = parseArgs({
      args: argv, allowPositionals: true, options: { json: { type: 'boolean' } }
    });
    const config = loadConfig();
    const { COVERAGE_DIR } = await import('./lib/harness.mjs');
    fs.rmSync(COVERAGE_DIR, { recursive: true, force: true });

    const root = path.join(PROJECT_ROOT, config.processes);
    const tests = fs.existsSync(root)
      ? fs.readdirSync(root, { recursive: true }).map(String)
        .filter(f => f.endsWith('.test.mjs'))
        .filter(f => !positionals.length || positionals.some(p => f.includes(p)))
        .map(f => path.join(root, f)).sort()
      : [];
    if (!tests.length) {
      if (values.json) console.log(JSON.stringify({ ok: false, error: 'no scenario tests found' }));
      else console.log('no scenario tests found (processes/**/<id>.test.mjs)');
      process.exitCode = 1;
      return;
    }
    const result = spawnSync(process.execPath, [ '--test', ...tests ], {
      stdio: values.json ? [ 'ignore', 'pipe', 'pipe' ] : 'inherit',
      encoding: 'utf8', env: { ...process.env, BPMN_COVERAGE: '1' }, cwd: PROJECT_ROOT
    });
    const coverage = await collectCoverage({ only: positionals });
    const coverageOk = coverage.every(entry => entry.ok);
    if (values.json) {
      const output = `${result.stdout || ''}${result.stderr || ''}`;
      const count = name => Number((new RegExp(`^ℹ ${name} (\\d+)`, 'm').exec(output) || [])[1] || 0);
      console.log(JSON.stringify({
        ok: result.status === 0 && coverageOk,
        tests: { total: count('tests'), passed: count('pass'), failed: count('fail') },
        failures: [ ...new Set((output.match(/^✖ .*$/gm) || []).map(line => line.replace(/^✖ | \([\d.]+ms\)$/g, ''))) ]
          .filter(name => name !== 'failing tests:'),
        coverage
      }, null, 2));
    } else {
      printCoverage(coverage, config);
    }
    if (result.status !== 0 || !coverageOk) process.exitCode = 1;
  },

  async mutate(argv) {
    const { values, positionals } = parseArgs({
      args: argv, allowPositionals: true,
      options: { max: { type: 'string', default: '60' }, json: { type: 'boolean' }, strict: { type: 'boolean' } }
    });
    if (positionals.length !== 1) fail('usage: mutate <file> [--max n]');
    const file = positionals[0];
    const { loadBpmn } = await import('./lib/model.mjs');
    const { definitions } = await loadBpmn(file);
    if (profileOf(definitions) !== 'node') {
      fail(`${relative(file)} is not executed locally (profile ${profileOf(definitions)}); nothing to mutate`);
    }
    const { mutateFile } = await import('./lib/mutate.mjs');
    const report = await mutateFile(file, { max: Number(values.max) });
    if (values.json) {
      console.log(JSON.stringify(report, null, 2));
    } else if (!report.baseline) {
      console.log('the scenario tests fail on the unchanged diagram; fix them first (npm test)');
    } else {
      const skipped = report.total > report.tested ? ` (${report.total - report.tested} more not tried, raise --max)` : '';
      console.log(`${relative(file)}: ${report.killed} of ${report.tested} code changes were caught by the tests${skipped}`);
      for (const survivor of report.survivors) {
        console.log(`  NOT CAUGHT  ${survivor.element}  [${survivor.kind}]`);
        console.log(`      was:  ${survivor.before}`);
        console.log(`      now:  ${survivor.after}`);
      }
      if (report.survivors.length) {
        console.log('\nEach line above is a change in behaviour no scenario checks. Add a scenario at that ' +
          'boundary / value, or decide the change is equivalent (same behaviour for every input) and say so in your report.');
      }
    }
    if (!report.baseline || (values.strict && report.survivors.length)) process.exitCode = 1;
  },

  async doctor(argv) {
    const { values } = parseArgs({ args: argv, options: { json: { type: 'boolean' } } });
    const { runDoctor } = await import('./lib/doctor.mjs');
    const report = await runDoctor();
    if (values.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      for (const check of report.checks) {
        const mark = { ok: 'ok  ', warn: 'warn', fail: 'FAIL' }[check.status];
        console.log(`  ${mark}  ${check.name}: ${check.detail}`);
        if (check.fix) console.log(`        ↳ ${check.fix}`);
      }
      const warnings = report.checks.filter(check => check.status === 'warn').length;
      console.log(report.ok
        ? `\nready${warnings ? ` (${warnings} warning${warnings > 1 ? 's' : ''} above)` : ''}: read AGENTS.md and start with the loop`
        : '\nnot ready: apply the fixes marked FAIL above, then run `npm run doctor` again');
    }
    if (!report.ok) process.exitCode = 1;
    setImmediate(() => process.exit(process.exitCode || 0));
  },

  async coverage() {
    const coverage = await collectCoverage({ only: [] });
    printCoverage(coverage, loadConfig());
    if (!coverage.every(entry => entry.ok)) process.exitCode = 1;
  }
};

async function collectCoverage({ only }) {
  const config = loadConfig();
  const { COVERAGE_DIR } = await import('./lib/harness.mjs');
  const { loadBpmn, allFlowElements } = await import('./lib/model.mjs');
  const { is } = await import('./lib/util.mjs');

  const visitedByFile = new Map();
  if (fs.existsSync(COVERAGE_DIR)) {
    for (const entry of fs.readdirSync(COVERAGE_DIR)) {
      const data = JSON.parse(fs.readFileSync(path.join(COVERAGE_DIR, entry), 'utf8'));
      if (!visitedByFile.has(data.file)) visitedByFile.set(data.file, new Set());
      data.visited.forEach(id => visitedByFile.get(data.file).add(id));
    }
  }

  const entries = [];
  const files = findBpmnFiles([]).filter(f => !only.length || only.some(p => f.includes(p)));
  for (const file of files) {
    const key = path.relative(PROJECT_ROOT, path.resolve(file));
    const { definitions } = await loadBpmn(file);
    const profile = profileOf(definitions);
    if (profile !== 'node') {
      entries.push({ file: key, profile, skipped: true, ok: true });
      continue;
    }
    const coverable = allFlowElements(definitions)
      .map(e => e.element)
      .filter(e => is(e, 'bpmn:FlowNode') || is(e, 'bpmn:SequenceFlow'));
    const visited = visitedByFile.get(key) || new Set();
    const missed = coverable.filter(e => !visited.has(e.id)).map(e => e.id);
    const percent = coverable.length ? Math.floor(100 * (coverable.length - missed.length) / coverable.length) : 100;
    entries.push({
      file: key, profile, skipped: false, percent,
      covered: coverable.length - missed.length, total: coverable.length, missed,
      ok: percent >= config.coverage.threshold
    });
  }
  return entries;
}

function printCoverage(entries, config) {
  console.log('\nelement coverage (flow nodes + sequence flows visited by scenario tests)');
  for (const entry of entries) {
    if (entry.skipped) {
      console.log(`  skip  ${entry.file}  (profile ${entry.profile} is not executed locally)`);
      continue;
    }
    console.log(`  ${entry.ok ? 'ok  ' : 'FAIL'}  ${entry.file}  ${entry.percent}% (${entry.covered}/${entry.total})`);
    if (entry.missed.length) console.log(`        not covered: ${entry.missed.join(', ')}`);
  }
  if (!entries.every(entry => entry.ok)) {
    console.log(`\ncoverage below ${config.coverage.threshold}%: add scenarios that take the missing branches`);
  } else if (entries.some(entry => !entry.skipped)) {
    console.log('  coverage counts visited elements, not checked decisions: `npm run bpmn -- mutate <file>` shows what the tests would miss');
  }
}

const [ command, ...rest ] = process.argv.slice(2);
if (!command || command === 'help' || command === '--help' || command === '-h') {
  console.log(HELP);
} else if (!commands[command]) {
  console.error(`unknown command "${command}"\n`);
  console.log(HELP);
  process.exit(2);
} else {
  try {
    await commands[command](rest);
  } catch (error) {
    console.error(`error: ${error.message}`);
    if (process.env.BPMN_DEBUG) console.error(error.stack);
    process.exit(2);
  }
}
