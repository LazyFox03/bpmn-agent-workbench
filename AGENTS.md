# BPMN workbench — instructions for coding agents

This repository is a workbench for authoring **BPMN 2.0 process models with executable code
inside** (scripts, conditions, service bindings). You write the model; tools generate the
drawing, validate it, render it and execute it. Follow the loop below every time.

**First time on this machine, or `npm run doctor` does not end with "ready"?** Follow
[SETUP.md](SETUP.md) before anything else.

## Layout of the repository

```
processes/<id>/<id>.bpmn        one process per folder; process id == folder == file name (kebab-case)
processes/<id>/<id>.test.mjs    scenario tests for that process (node:test)
processes/<id>/<id>.accepted.json   optional: warnings that stay, each with its reason
tools/bpmn.mjs                  the CLI (run it as `npm run bpmn -- <command>`)
tools/testing.mjs               test API: startProcess, bpmnError, bpmnFile
runtime/engine.mjs              reference runtime the tests execute on (bpmn-engine + conventions)
bpmn.config.json, .bpmnlintrc   profile and rule configuration
.bpmn-out/                      rendered PNG/SVG/PDF, coverage data (git-ignored)
```

## The loop (never skip a step)

1. **Understand** — restate the process as: trigger, happy path, decisions, exceptions,
   actors, data. For an existing diagram read `npm run bpmn -- describe <file> --scripts`
   instead of the raw XML (the outline is complete and has no layout noise). Settle open
   business questions now (see "Asking and assuming").
2. **Model** — write or edit *only the semantic XML*: elements, `sourceRef`/`targetRef`,
   scripts. Never write `<bpmndi:…>`, coordinates, or `<bpmn:incoming>/<bpmn:outgoing>`;
   they are generated. New process: `npm run bpmn -- new <id> --name "Title"`.
3. **Layout** — `npm run bpmn -- layout <file>` after every change to the file.
4. **Check** — `npm run bpmn -- check <file>` until it reports 0 errors and 0 warnings.
   Fix causes, never silence rules. A warning that has to stay is recorded with its
   reason in `<id>.accepted.json` (see "Hard rules").
5. **Look** — `npm run bpmn -- render <file>` and open `.bpmn-out/<id>.png` (for wide
   diagrams also the close-ups `<id>.part1.png`, …) with your image reader. Judge it
   like a reviewer: happy path straight, labels readable, no flow through a shape,
   nothing surprising. If it reads badly, restructure the *model* (see skill).
6. **Test** — write scenarios in `<id>.test.mjs`, run `npm test`. Every flow node and
   sequence flow must be covered. Then `npm run bpmn -- mutate <file>`: every code change
   it lists as "NOT CAUGHT" is a decision no scenario checks — add the boundary scenario.
7. **Review** — before you report, review the result as somebody who did not build it
   and wants to break it: boundary values of every condition, missing input, the failing
   service, the slow path (skill `bpmn-review`; in Claude Code delegate to the
   `bpmn-reviewer` subagent). Fix what the review finds.
8. **Report** — to the person, in their words (see "Talking to the person").

`npm run verify` = check all diagrams (warnings fail unless accepted) + all scenario tests
with coverage. A task is done only when it passes and step 7 happened.

## Hard rules

- The `.bpmn` file is the single source of truth. Code lives inside it, in CDATA.
- **Edit `.bpmn` files with your file-edit tool, not with `sed`, scripts or heredocs.**
  `layout` rewrites the whole file in canonical form, so a replacement prepared earlier
  may match nothing; a file-edit tool fails loudly when that happens, a script does not.
  Re-read the lines you are about to change after every `layout`.
- The drawing is generated, never hand-made. `check` fails with `layout/stale` when the
  file was changed after its last `layout`. Shapes moved by hand in a modeler are lost at
  the next `layout`; say so when someone plans to edit the picture manually.
- Ids are stable identifiers with meaning: `Task_ChargePayment`, `Gateway_OrderValid`,
  `Flow_OrderValid`, `EndEvent_OrderRejected`. Never rename an existing id unless asked:
  tests and running instances refer to it.
- Labels are business language, in the language the user writes in. Ids, variables and
  code are English. If the user asks for ids or variables in another language, keep them
  English and offer a glossary (id → label) instead; explain why in one sentence.
- Every exclusive gateway that splits has a `default` flow; every other outgoing flow has a
  condition and a label.
- The first outgoing sequence flow of a node (order of the `sequenceFlow` elements in the
  file) is the happy path: layout keeps it on the main row; the second branches off
  below, the third above. Order flows to steer layout.
- Do not hand-tune coordinates. If the picture is poor, change the structure or the order.
- **Warnings are fixed or justified, not ignored.** To keep one, add it to
  `processes/<id>/<id>.accepted.json` as `{ "<rule>:<element id or ->": "<reason in a
  sentence>" }` and mention it in your report. Errors cannot be accepted.
- Do not edit `tools/`, `runtime/`, `.bpmnlintrc` or `bpmn.config.json` to make a check
  pass. If a rule seems wrong for the case, say so and ask.

## Asking and assuming

- Ask **before modeling** when the answer changes the structure or an outcome: what
  happens on refusal / timeout / missing data, who decides, thresholds and whether they
  are inclusive, which of two readings of a sentence is meant. At most three questions,
  in business words, each with the option you would pick.
- Never ask a non-technical person a technical question (ids, profiles, file names,
  tests): decide those yourself by the conventions here.
- When you cannot ask, or the person says "do what is right": choose the conventional
  option and **state the assumption at the top of your answer**, before the result, so it
  can be corrected cheaply. Typical assumptions to surface: durations in working days are
  modeled as calendar days; who receives a notification; what a missing value means.

## Talking to the person

Match the reader. Somebody who wrote two informal lines gets a short plain answer; an
engineer who wrote a specification gets specifics.

- Start with what the process now does, as a story in their vocabulary: steps, who does
  them, when it takes which branch ("if the amount is over 100 000, the finance director
  also approves"). Conditions in words, not code.
- After a change: two lines, **was → now**, then "everything else is unchanged".
- Say what was verified in their terms ("checked 9 situations, including exactly 14 days
  and a failed payment"), not test counts or tool names — unless they speak that language.
- Name the picture file and how to open it. No BPMN or tooling jargon ("non-interrupting
  boundary timer", "coverage", "lint") for readers who did not use it first.
- List assumptions and anything you could not verify. Do not claim a process was
  executed when it was only validated (`camunda8`, documentation-only diagrams).

## Profiles

A diagram is validated for the engine it targets:

- `node` (default, `bpmn.config.json` → `profile`) — runs locally on `runtime/engine.mjs`;
  JavaScript in script tasks and conditions; scenario tests required.
- `camunda8` — detected from the `zeebe` namespace (`new <id> --profile camunda8`); FEEL
  and Zeebe extensions validated statically; not executed locally.
- `generic` — a documentation-only diagram: no process is marked `isExecutable="true"`
  (`new <id> --doc`). Structure, naming and layout are checked; no code, no tests. Use it
  when the person wants a picture of how work is done, not an automated process — and
  say that it is a picture.

## Skills (read the one that matches the task before starting)

| Skill | Use it when |
| --- | --- |
| `bpmn-model` | creating or changing a diagram: XML cheat sheet, style, patterns |
| `bpmn-code` | writing scripts, conditions, service bindings, timers, errors |
| `bpmn-test` | writing scenario tests, coverage, mutation testing, debugging a run |
| `bpmn-review` | reviewing a diagram somebody (or you) produced |

They live in `.claude/skills/` (also exposed as `.agents/skills/`).
