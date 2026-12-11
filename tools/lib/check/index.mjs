// `check`: every static validation layer for one BPMN file.
import fs from 'node:fs';

import { parseBpmn, normalizeFlowRefs } from '../model.mjs';
import { loadConfig, profileOf } from '../config.mjs';
import { lint } from './lint.mjs';
import { checkModel } from './model-rules.mjs';
import { checkCode } from './code-rules.mjs';
import { checkLayout } from './layout-rules.mjs';
import { layoutXml } from '../layout.mjs';

/**
 * @param {string} file
 * @param {{ layout?: boolean }} [options] layout=false skips the geometry rules
 * @returns {Promise<{ file, profile, issues: Array, errors: number, warnings: number }>}
 */
export async function checkFile(file, options = {}) {
  const xml = fs.readFileSync(file, 'utf8');
  return checkXml(xml, { ...options, file });
}

export async function checkXml(xml, options = {}) {
  const config = loadConfig();
  const { file = null, layout = true } = options;
  const result = { file, profile: null, issues: [], errors: 0, warnings: 0, accepted: 0 };

  let parsed;
  try {
    parsed = await parseBpmn(xml);
  } catch (error) {
    result.issues.push({
      severity: 'error', rule: 'xml/parse', id: null,
      message: `Not a readable BPMN 2.0 document: ${error.message}`,
      hint: /illegal first char|unparsable content|invalid entity|unclosed/i.test(error.message)
        ? 'scripts and conditions containing < or & must be wrapped in <![CDATA[ ... ]]>'
        : 'the file must be well-formed XML with a <bpmn:definitions> root in the BPMN MODEL namespace'
    });
    return finish(result, config, file);
  }

  const { definitions, warnings } = parsed;
  const stale = normalizeFlowRefs(definitions);
  if (stale.length || parsed.danglingFlowRefs) {
    const sample = stale.slice(0, 5).join(', ');
    result.issues.push({
      severity: 'error', rule: 'xml/stale-flow-refs', id: stale[0] || null,
      message: '<bpmn:incoming> / <bpmn:outgoing> children do not match the sequence flows' +
        (sample ? ` (${sample}${stale.length > 5 ? ', ...' : ''}).` : '.'),
      hint: 'never edit them by hand: run `npm run bpmn -- layout <file>` (or `format` to keep the layout)'
    });
  }
  const profile = options.profile || profileOf(definitions, config);
  result.profile = profile;

  for (const warning of warnings) {
    result.issues.push({
      severity: 'error', rule: 'xml/parse', id: (/<([^>]+)>/.exec(warning) || [])[1] || null,
      message: warning,
      hint: /unresolved reference/.test(warning)
        ? 'an attribute points to an id that does not exist; fix the id or declare the element'
        : undefined
    });
  }

  result.issues.push(...await lint(definitions, { profile, config }));
  result.issues.push(...checkModel(definitions, { file, profile }));
  result.issues.push(...checkCode(definitions, { profile }));
  if (layout) {
    const geometry = checkLayout(definitions);
    result.issues.push(...geometry);
    // the drawing is generated: a file whose drawing differs from what `layout`
    // produces was edited afterwards (or drawn by hand)
    const drawn = !geometry.some(issue => issue.rule === 'layout/missing-di');
    const sound = !result.issues.some(issue => issue.rule.startsWith('xml/'));
    if (drawn && sound && config.rules['layout/stale'] !== 'off') {
      let fresh = null;
      try {
        fresh = (await layoutXml(xml)).xml;
      } catch {
        // a model that cannot be laid out is reported by the other rules
      }
      if (fresh !== null && fresh !== xml) {
        result.issues.push({
          severity: 'error', rule: 'layout/stale', id: null,
          message: 'The drawing is out of date: the file was changed after the last layout.',
          hint: 'run `npm run bpmn -- layout <file>`, then render and look at the picture again'
        });
      }
    }
  }

  return finish(result, config, file);
}

/**
 * Warnings a human reviewer agreed to live with: `<name>.accepted.json` next to the
 * diagram, { "<rule>:<element id or ->": "<reason>" }. Errors cannot be accepted.
 */
function readAccepted(file) {
  if (!file) return {};
  const acceptedFile = file.replace(/\.bpmn$/, '.accepted.json');
  if (!fs.existsSync(acceptedFile)) return {};
  return JSON.parse(fs.readFileSync(acceptedFile, 'utf8'));
}

function finish(result, config, file) {
  const seen = new Set();
  const issues = [];
  for (const issue of result.issues) {
    const override = config.rules[issue.rule];
    if (override === 'off') continue;
    if (override === 'warn' || override === 'error') issue.severity = override;
    const key = `${issue.rule}|${issue.id}|${issue.message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    issues.push(issue);
  }

  let accepted = {};
  try {
    accepted = readAccepted(file);
  } catch (error) {
    issues.push({
      severity: 'error', rule: 'config/accepted', id: null,
      message: `The .accepted.json file next to the diagram is not valid JSON: ${error.message}`
    });
  }
  const used = new Set();
  for (const issue of issues) {
    const key = `${issue.rule}:${issue.id || '-'}`;
    if (!(key in accepted)) continue;
    used.add(key);
    const reason = String(accepted[key] || '').trim();
    if (issue.severity !== 'warn') {
      issue.hint = 'errors cannot be accepted, only warnings; fix the model';
    } else if (reason.length < 15) {
      issue.hint = `the entry "${key}" in .accepted.json needs a real reason (a sentence)`;
    } else {
      issue.severity = 'accepted';
      issue.reason = reason;
    }
  }
  for (const key of Object.keys(accepted)) {
    if (!used.has(key)) {
      issues.push({
        severity: 'warn', rule: 'config/accepted', id: null,
        message: `.accepted.json accepts "${key}", but the check no longer reports it.`,
        hint: 'remove the entry'
      });
    }
  }

  const rank = { error: 0, warn: 1, accepted: 2 };
  issues.sort((a, b) =>
    rank[a.severity] - rank[b.severity] ||
    String(a.id).localeCompare(String(b.id)) || a.rule.localeCompare(b.rule));
  result.issues = issues;
  result.errors = issues.filter(i => i.severity === 'error').length;
  result.warnings = issues.filter(i => i.severity === 'warn').length;
  result.accepted = issues.filter(i => i.severity === 'accepted').length;
  return result;
}

/** Plain text report, one line per issue, hints indented below. */
export function formatReport(result, { hints = true } = {}) {
  const lines = [];
  const label = result.file || '<input>';
  const note = result.profile === 'generic' ? 'generic: documentation only, not executed' : result.profile;
  if (!result.issues.length) {
    lines.push(`✔ ${label}  (profile: ${note})`);
    return lines.join('\n');
  }
  lines.push(`${result.errors || result.warnings ? '' : '✔ '}${label}  (profile: ${note || 'n/a'})`);
  for (const issue of result.issues) {
    const where = issue.id ? issue.id : '-';
    if (issue.severity === 'accepted') {
      lines.push(`  ok     ${where}  ${issue.message}  [${issue.rule}]`);
      lines.push(`         ↳ accepted: ${issue.reason}`);
      continue;
    }
    lines.push(`  ${issue.severity.padEnd(5)}  ${where}  ${issue.message}  [${issue.rule}]`);
    if (hints && issue.hint) lines.push(`         ↳ ${issue.hint}`);
  }
  const accepted = result.accepted ? `, ${result.accepted} accepted` : '';
  lines.push(`  ${result.errors} error(s), ${result.warnings} warning(s)${accepted}`);
  if (result.warnings) {
    lines.push('  warnings: fix each one, or record why it stays in ' +
      `${label.replace(/\.bpmn$/, '.accepted.json')} as { "<rule>:<id or ->": "<reason>" }`);
  }
  return lines.join('\n');
}
