// bpmnlint integration: recommended rules from .bpmnlintrc, plus the Camunda 8
// compatibility plugin for diagrams of the `camunda8` profile.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

import { PROJECT_ROOT } from '../config.mjs';

const require = createRequire(import.meta.url);
const { Linter } = require('bpmnlint');
const NodeResolver = require('bpmnlint/lib/resolver/node-resolver');

const HINTS = {
  'no-bpmndi': 'run `npm run bpmn -- layout <file>` to generate the diagram',
  'no-implicit-split': 'add an explicit gateway instead of several outgoing flows on a task/event',
  'no-gateway-join-fork': 'use two gateways: one that joins, one that splits',
  'label-required': 'add a name attribute',
  'no-disconnected': 'connect the element with sequence flows or remove it',
  'conditional-flows': 'only flows leaving an exclusive / inclusive gateway may carry conditions',
  'fake-join': 'merge the incoming flows with an explicit gateway',
  'no-implicit-end': 'end every path with an end event',
  'no-implicit-start': 'begin every path with a start event',
  'superfluous-gateway': 'a gateway with one incoming and one outgoing flow can be removed',
  'single-blank-start-event': 'keep a single none start event per process / sub-process',
  'no-overlapping-elements': 'run `npm run bpmn -- layout <file>` to regenerate the layout'
};

function readRc() {
  const file = path.join(PROJECT_ROOT, '.bpmnlintrc');
  if (!fs.existsSync(file)) return { extends: 'bpmnlint:recommended', rules: {} };
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

export async function lint(definitions, { profile, config }) {
  const rc = readRc();
  const base = [].concat(rc.extends || 'bpmnlint:recommended');
  const lintConfig = {
    extends: base,
    rules: { ...rc.rules, ...config.bpmnlint.rules }
  };
  if (profile === 'camunda8') {
    const version = String(config.camunda8.version).replace('.', '-');
    lintConfig.extends = [ ...base, `plugin:camunda-compat/camunda-cloud-${version}` ];
  }

  const linter = new Linter({ config: lintConfig, resolver: new NodeResolver() });
  const report = await linter.lint(definitions);

  const issues = [];
  for (const [ rule, results ] of Object.entries(report)) {
    for (const result of results) {
      if (result.category === 'info') continue;
      issues.push({
        severity: result.category === 'warn' ? 'warn' : 'error',
        rule: `bpmnlint/${rule}`,
        id: result.id || null,
        message: result.message,
        hint: HINTS[rule.replace(/^.*\//, '')]
      });
    }
  }
  return issues;
}
