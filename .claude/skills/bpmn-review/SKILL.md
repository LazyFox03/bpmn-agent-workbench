---
name: bpmn-review
description: Review a BPMN 2.0 diagram of this repository for correctness, readability and fidelity to the requirements — run the validators, read the outline and embedded code, look at the rendered picture, check the scenario tests, and report findings by severity. Use before a diagram is declared finished, when asked to review, audit or critique a .bpmn file, or to compare a diagram with a process description.
argument-hint: <path to .bpmn> [requirements]
---

# Reviewing a BPMN diagram

A review answers three questions, in this order: **Is it correct?** (does what the
requirements say, in every case) **Is it sound?** (cannot hang, loop forever or lose
work) **Is it readable?** (someone new understands it from the picture alone).
Review the artifact, not the effort; do not edit files unless you were asked to fix.

## Gather evidence

```bash
npm run bpmn -- check <file>                 # must be clean; quote every finding otherwise
npm run bpmn -- describe <file> --scripts    # the model as text: structure, conditions, code
npm run bpmn -- render <file>                # then open .bpmn-out/<id>.png and look at it
npm test -- <id>                             # scenarios + coverage (node profile)
npm run bpmn -- mutate <file>                # decisions the scenarios do not check
cat processes/<id>/<id>.accepted.json        # warnings somebody decided to keep, and why
```

Read the requirements (task description, `bpmn:documentation`, linked spec) before the
diagram, and list the scenarios you expect: trigger, outcomes, decisions, exceptions.
Then trace each expected scenario through the outline.

## Checklist

**Fidelity**
- Every requirement maps to an element; every element maps to a requirement or an
  explicit assumption. Flag invented business rules and silent omissions alike.
- Each decision: are all outcomes modeled? Which is the default, and is that safe when
  data is missing?
- Each step that can fail or take long: is the failure / timeout handled, or
  deliberately left to fail the instance?
- End events correspond one-to-one to business outcomes.

**Soundness**
- Splits and joins pair up by type; parallel branches are truly independent; a branch
  that ends early does not leave another one waiting forever.
- Every loop has an exit that real data can reach.
- Interrupting vs. non-interrupting boundary events match the intent.
- Variables: every variable a condition or script reads is produced on **all** paths
  leading there (trace it in the outline). Names and types are consistent.

**Code**
- Scripts are short, pure, call `next` on every path, handle missing input.
- Conditions are mutually exclusive and test prepared, well-named variables.
- Boundary values: what happens exactly at the threshold? Does the label say the same
  as the code ("over 1000" vs `>= 1000`)?
- Service names describe business capabilities; error codes match their declarations.

**Readability** (judge from the PNG)
- Happy path is one straight row; the story is clear without reading ids.
- Labels follow the naming rules, are in one language, and say what happens.
- No flow through a shape, no label on top of a flow, crossings are rare.
- Size: more than about ten activities in one scope → suggest a sub-process.

**Tests**
- Scenarios come from requirements, assert business results, cover boundary values and
  negative cases; coverage is 100 % without contrived tests.
- `mutate` reports nothing as not caught, or each survivor is explained as equivalent.
- Every entry of `.accepted.json` has a reason you would accept yourself.

**Input the author did not think of** — reproduce with `run --vars`:
- a required field missing, `null`, of the wrong type (a number as text), negative, zero;
- an empty list where a loop or a sum is computed;
- code written before this change that the new branch now depends on (an old validation
  that lets `NaN` through bypasses a new threshold check).

## Report format

```
Verdict: approve | approve with nits | changes required

Blocking
1. <element id> — <what is wrong> — <evidence: requirement / input that breaks it> — <fix>

Should fix
…

Nits
…

Verified
- check: 0 errors, 0 warnings          - tests: 6 pass, coverage 100 %
- scenarios traced: …                  - picture: looked at .bpmn-out/<id>.png
```

Every finding names the element id and carries evidence. State what you did not verify.
"Looks good" without the Verified block is not a review.
