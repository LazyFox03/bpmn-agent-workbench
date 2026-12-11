// Mutation testing for the code inside a diagram: change one operator or constant at a
// time and see whether the scenario tests notice. Element coverage says a branch was
// visited; a surviving mutant says nobody checked what the branch decides.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

import { parseBpmn, serializeBpmn, allFlowElements } from './model.mjs';
import { is } from './util.mjs';
import { PROJECT_ROOT } from './config.mjs';

const OPERATORS = [
  [ '===', '!==', 'equality' ], [ '!==', '===', 'equality' ],
  [ '==', '!=', 'equality' ], [ '!=', '==', 'equality' ],
  [ '>=', '>', 'boundary' ], [ '<=', '<', 'boundary' ],
  [ '&&', '||', 'logic' ], [ '||', '&&', 'logic' ],
  [ '>', '>=', 'boundary' ], [ '<', '<=', 'boundary' ]
];
const KIND_ORDER = [ 'boundary', 'equality', 'logic', 'constant', 'boolean' ];

/** Places in a piece of JavaScript where a single small change alters its meaning. */
export function mutationSites(code) {
  const sites = [];
  let i = 0;
  const isWord = char => /[\w$]/.test(char || '');

  while (i < code.length) {
    const char = code[i];
    const next = code[i + 1];
    // skip what is not code
    if (char === '/' && next === '/') {
      while (i < code.length && code[i] !== '\n') i++;
      continue;
    }
    if (char === '/' && next === '*') {
      i = code.indexOf('*/', i + 2);
      i = i < 0 ? code.length : i + 2;
      continue;
    }
    if (char === '"' || char === '\'' || char === '`') {
      i++;
      while (i < code.length && code[i] !== char) i += code[i] === '\\' ? 2 : 1;
      i++;
      continue;
    }

    if (code.startsWith('=>', i) || code.startsWith('>>', i) || code.startsWith('<<', i)) {
      i += 2;
      continue;
    }
    const operator = OPERATORS.find(([ from ]) => code.startsWith(from, i));
    if (operator) {
      const [ from, to, kind ] = operator;
      sites.push({ at: i, length: from.length, replacement: to, kind });
      i += from.length;
      continue;
    }

    if (/\d/.test(char) && !isWord(code[i - 1]) && code[i - 1] !== '.') {
      const match = /^\d+(\.\d+)?/.exec(code.slice(i));
      const literal = match[0];
      if (!isWord(code[i + literal.length])) {
        const value = Number(literal);
        const mutated = literal.includes('.') ? String(Number((value * 2).toFixed(6)) || 1) : String(value + 1);
        sites.push({ at: i, length: literal.length, replacement: mutated, kind: 'constant' });
      }
      i += literal.length;
      continue;
    }

    if (isWord(char) && !isWord(code[i - 1])) {
      const word = /^[\w$]+/.exec(code.slice(i))[0];
      if ((word === 'true' || word === 'false') && code[i - 1] !== '.') {
        sites.push({ at: i, length: word.length, replacement: word === 'true' ? 'false' : 'true', kind: 'boolean' });
      }
      i += word.length;
      continue;
    }
    i++;
  }
  return sites;
}

function apply(code, site) {
  return code.slice(0, site.at) + site.replacement + code.slice(site.at + site.length);
}

function excerpt(code, site) {
  const start = code.lastIndexOf('\n', site.at) + 1;
  const end = code.indexOf('\n', site.at);
  return code.slice(start, end < 0 ? code.length : end).trim();
}

/**
 * All mutants of a diagram: one changed script or condition each.
 *
 * @returns {Promise<Array<{ element: string, kind: string, before: string, after: string, xml: string }>>}
 */
export async function createMutants(xml, { max = 60 } = {}) {
  const { definitions } = await parseBpmn(xml);
  const targets = [];
  for (const { element } of allFlowElements(definitions)) {
    if (is(element, 'bpmn:ScriptTask') && element.script) {
      targets.push({ id: element.id, code: String(element.script), where: 'script' });
    }
    if (is(element, 'bpmn:SequenceFlow') && element.conditionExpression &&
        element.conditionExpression.language) {
      targets.push({ id: element.id, code: String(element.conditionExpression.body || ''), where: 'condition' });
    }
  }

  const planned = [];
  for (const target of targets) {
    for (const site of mutationSites(target.code)) planned.push({ target, site });
  }
  planned.sort((a, b) => KIND_ORDER.indexOf(a.site.kind) - KIND_ORDER.indexOf(b.site.kind));

  const mutants = [];
  for (const { target, site } of planned.slice(0, max)) {
    const copy = await parseBpmn(xml);
    const element = copy.elementsById[target.id];
    const mutated = apply(target.code, site);
    if (target.where === 'script') element.script = mutated;
    else element.conditionExpression.body = mutated;
    mutants.push({
      element: target.id,
      kind: site.kind,
      before: excerpt(target.code, site),
      after: excerpt(mutated, site),
      xml: await serializeBpmn(copy.definitions, copy.moddle)
    });
  }
  return { mutants, total: planned.length };
}

function runTests(testFile, env) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [ '--test', testFile ], {
      cwd: PROJECT_ROOT, env: { ...process.env, BPMN_COVERAGE: '', ...env }, stdio: 'ignore'
    });
    const timer = setTimeout(() => child.kill('SIGKILL'), 120000);
    child.on('exit', code => {
      clearTimeout(timer);
      resolve(code === 0);
    });
  });
}

/**
 * Run the scenario tests of a diagram against every mutant.
 *
 * @returns {Promise<{ baseline: boolean, total: number, tested: number, killed: number, survivors: Array }>}
 */
export async function mutateFile(file, { max = 60, concurrency = 4 } = {}) {
  const testFile = file.replace(/\.bpmn$/, '.test.mjs');
  if (!fs.existsSync(testFile)) {
    throw new Error(`no scenario tests next to the diagram (${path.basename(testFile)})`);
  }
  const absolute = path.resolve(file);
  if (!(await runTests(testFile, {}))) {
    return { baseline: false, total: 0, tested: 0, killed: 0, survivors: [] };
  }

  const xml = fs.readFileSync(file, 'utf8');
  const { mutants, total } = await createMutants(xml, { max });
  const workDir = path.join(PROJECT_ROOT, '.bpmn-out', 'mutants');
  fs.rmSync(workDir, { recursive: true, force: true });

  const survivors = [];
  let index = 0;
  const worker = async () => {
    while (index < mutants.length) {
      const number = index++;
      const mutant = mutants[number];
      const dir = path.join(workDir, String(number));
      fs.mkdirSync(dir, { recursive: true });
      const mutantFile = path.join(dir, path.basename(file));
      fs.writeFileSync(mutantFile, mutant.xml);
      const passed = await runTests(testFile, { BPMN_MUTANT_OF: absolute, BPMN_MUTANT_FILE: mutantFile });
      if (passed) survivors.push({ ...mutant, xml: undefined, number });
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));
  fs.rmSync(workDir, { recursive: true, force: true });
  survivors.sort((a, b) => a.number - b.number);

  return { baseline: true, total, tested: mutants.length, killed: mutants.length - survivors.length, survivors };
}
