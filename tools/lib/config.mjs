// Project configuration (bpmn.config.json) and per-file execution profile.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

const DEFAULTS = {
  // default execution profile for files that do not declare one
  profile: 'node',
  // directory with the process models
  processes: 'processes',
  camunda8: { version: '8.8' },
  // rule id -> "off" | "warn" | "error"
  rules: {},
  // extra bpmnlint rule overrides, merged over .bpmnlintrc
  bpmnlint: { rules: {} },
  coverage: { threshold: 100 }
};

export const PROFILES = [ 'node', 'camunda8', 'generic' ];

let cached = null;

export function loadConfig() {
  if (cached) return cached;
  const file = path.join(PROJECT_ROOT, 'bpmn.config.json');
  let user = {};
  if (fs.existsSync(file)) {
    user = JSON.parse(fs.readFileSync(file, 'utf8'));
  }
  cached = {
    ...DEFAULTS,
    ...user,
    camunda8: { ...DEFAULTS.camunda8, ...user.camunda8 },
    rules: { ...DEFAULTS.rules, ...user.rules },
    bpmnlint: { rules: { ...(user.bpmnlint && user.bpmnlint.rules) } },
    coverage: { ...DEFAULTS.coverage, ...user.coverage }
  };
  if (!PROFILES.includes(cached.profile)) {
    throw new Error(`bpmn.config.json: unknown profile "${cached.profile}" (use ${PROFILES.join(', ')})`);
  }
  return cached;
}

/**
 * Execution profile of a diagram:
 *  - `camunda8` when the file declares the zeebe namespace or Camunda Cloud platform,
 *  - `generic` when no process is marked executable (a picture, not a program),
 *  - otherwise the project default.
 */
export function profileOf(definitions, config = loadConfig()) {
  const attrs = definitions.$attrs || {};
  const namespaces = Object.entries(attrs).filter(([ key ]) => key.startsWith('xmlns:'));
  if (namespaces.some(([ , uri ]) => uri === 'http://camunda.org/schema/zeebe/1.0')) {
    return 'camunda8';
  }
  if (/Camunda Cloud/i.test(attrs['modeler:executionPlatform'] || '')) {
    return 'camunda8';
  }
  // no executable process at all: a documentation-level diagram
  const processes = (definitions.rootElements || []).filter(e => e.$type === 'bpmn:Process');
  if (processes.length && !processes.some(p => p.isExecutable === true)) {
    return 'generic';
  }
  return config.profile;
}
