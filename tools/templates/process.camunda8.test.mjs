// Camunda 8 diagrams are not executed locally. These tests pin down what the XML must
// contain (job types, FEEL conditions, correlation keys) so that a later edit cannot
// silently drop it. Behaviour is tested on a Camunda 8 runtime, not here.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { bpmnFile } from '../../tools/testing.mjs';
import { parseBpmn } from '../../tools/lib/model.mjs';

const { elementsById } = await parseBpmn(fs.readFileSync(bpmnFile(import.meta.url), 'utf8'));

const extension = (id, type) =>
  ((elementsById[id].extensionElements || {}).values || []).find(value => value.$type === type);

test('service tasks are bound to their job types', () => {
  assert.equal(extension('Task_DoWork', 'zeebe:TaskDefinition').type, 'do-work');
});
