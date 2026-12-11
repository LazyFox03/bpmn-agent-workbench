---
name: bpmn-model
description: Create or change BPMN 2.0 process diagrams (.bpmn files) in this repository — model a business process or workflow from a description, add or restructure tasks, gateways, events, pools, sub-processes, and get a clean, validated, rendered diagram. Use for any task that creates or edits a .bpmn file or asks to "model", "draw", "diagram" or "automate" a process.
argument-hint: <what to model or change>
---

# Modeling BPMN 2.0 in this repository

You author the **semantic model** as XML; tools produce everything else. The loop is
model → layout → check → look → test. Run every command from the repository root.

```bash
npm run bpmn -- new <id> --name "Title"     # scaffold processes/<id>/<id>.bpmn + test
                                            #   --doc: picture only   --profile camunda8: Zeebe
npm run bpmn -- describe <file> --scripts   # read an existing diagram (use instead of the XML)
npm run bpmn -- layout <file>               # generate the drawing (BPMNDI) + canonical format
npm run bpmn -- check <file>                # structure, conventions, code, geometry
npm run bpmn -- render <file>               # .bpmn-out/<id>.png  → open it and look (--svg, --pdf)
npm test                                    # scenario tests + element coverage
npm run bpmn -- mutate <file>               # which decisions do the tests not check?
```

## 1. Before writing XML

Write down (in your reply or scratch notes) the outline of the process:

- **Trigger and outcomes**: one start event; one end event per distinct business outcome.
- **Happy path** first, as a straight sequence of 5–9 steps. More → extract sub-processes.
- **Decisions**: the question, the answers, which answer is the fallback (default).
- **Exceptions**, one at a time: what can go wrong *during* a step (boundary event),
  what is a normal alternative result (gateway), what takes too long (timer).
- **Who / what** performs each step → task type (user, service, script, send, receive).
- **Data**: variables each step reads and produces.

If the description leaves a decision rule, an actor or an outcome open, ask before
modeling it (at most three business questions, see AGENTS.md "Asking and assuming"); do
not invent business rules. Small gaps: pick the conventional option and state it as an
assumption at the top of your answer.

**Executable or a picture?** Someone who wants to *show* how work is done (a slide, a
regulation, onboarding material) needs a documentation-only diagram: `new <id> --doc`,
plain or user tasks, no scripts, no tests. Someone who wants the process *run* gets the
default executable scaffold. If you cannot tell, ask this first.

## 2. Writing the model

Edit the file with normal file edits. Write **only**:

- flow nodes with `id` and `name`, sequence flows with `id`, `sourceRef`, `targetRef`;
- gateway `default`, `conditionExpression`, event definitions, scripts, `implementation`;
- root declarations (`bpmn:message`, `bpmn:error`, `bpmn:signal`) after the process.

Never write `<bpmndi:*>`, coordinates, `<bpmn:incoming>` or `<bpmn:outgoing>`. When you
edit a file that already has them, leave them alone — `layout` rewrites them. Use your
file-edit tool for every change and re-read the lines first: after `layout` the file is
in canonical form (attribute order, CDATA), so text you remember from before may no
longer be there, and a scripted replace would silently do nothing. Wrap any
text containing `<`, `>` or `&` in `<![CDATA[ … ]]>`. XML comments do not survive
formatting; use `<bpmn:documentation>` for explanations.

Copy element syntax from [references/elements.md](references/elements.md) rather than
recalling it. Reusable structures (approval loop, timeout, retry-with-human, parallel
block, multi-instance, message wait) are in [references/patterns.md](references/patterns.md).

### Conventions the checker enforces

| What | Rule | Example |
| --- | --- | --- |
| process id | kebab-case, equals folder and file name | `order-fulfillment` |
| element id | `<Prefix>_<PascalCaseMeaning>` | `Task_ChargePayment`, `Gateway_OrderValid`, `Flow_OrderValid`, `StartEvent_OrderReceived`, `EndEvent_OrderRejected`, `BoundaryEvent_PaymentDeclined`, `Event_DataReceived`, `SubProcess_ShipParcel`, `Message_LoanApplication`, `Error_PaymentDeclined` |
| task name | verb + object, infinitive, sentence case | "Check credit score", «Проверить заказ» |
| event name | object + state reached | "Order received", «Заказ получен» |
| splitting gateway | a question ending in `?`; branches named with the answers | "Order valid?" → "Yes" / "No" |
| joining gateway | no name | |
| exclusive split | has `default="<flow id>"`; all other branches carry a condition | |
| end events | one per outcome, distinct names | "Order fulfilled", "Order rejected" |

Full style guide with the reasoning: [references/style.md](references/style.md).

### Structure rules

- Split and join with explicit gateways. A node has at most one incoming and one outgoing
  sequence flow unless it is a gateway. One gateway never both joins and splits.
- Close what you open with the same type: parallel split ↔ parallel join, exclusive split
  ↔ exclusive merge. An exclusive split joined by a parallel gateway deadlocks.
- Expected alternative results go through a gateway; failures of a step go through an
  error boundary event; waiting too long goes through a timer boundary event.
- Do not model technical retries; do not model "happy path only" either: every decision
  the description mentions must exist as a gateway or event.
- Keep each (sub-)process to roughly ten activities. Group cohesive steps in an embedded
  `bpmn:subProcess`.
- Who performs a user task: with one human role, say it in the process documentation;
  with several roles handing work to each other, use lanes (one per role) — that hand-off
  is then the point of the diagram. Every flow node is listed in exactly one lane; a
  process with lanes sits in a pool. External parties are black-box pools, never lanes.
- Ends are outcomes, but do not drag a line across the whole diagram just to reuse an
  end event: a rejection early in the process may end in its own, more specific end event
  ("Order rejected as invalid") next to where it happens.

## 3. Steering the layout

Layout is automatic and deterministic; you steer it through the model only.

- **Order of outgoing flows** = order of the `<bpmn:sequenceFlow>` elements in the file
  (not of generated `<bpmn:outgoing>` children): the first outgoing sequence flow of a node (document order)
  continues straight on the main row; the second branches off below, the third above
  (then alternating). Boundary event paths always leave downwards. List the happy-path
  flow first at every gateway.
- **Labels**: a task box grows in steps (up to 160 px wide, three lines) to fit its
  name, and no word is ever cut — but big boxes make wide diagrams. Keep task names to
  about 35 characters ("Вернуть деньги", not "Вернуть деньги через платёжный сервис").
- **Black-box pools** are placed above or below the process automatically, on the side
  where their message flows reach them with the fewest obstacles. A message flow that
  still has to cross a shape is reported by `check`; only then reorder branches so the
  communicating element moves to an outer row.
- **Several white-box pools** are stacked in document order.
- **Lanes** are drawn in the order of the `<bpmn:lane>` elements, top to bottom; every
  lane is one row (more when it has parallel branches). Put the lane where the process
  starts first, and order lanes so that hand-offs mostly go to the neighbouring lane.
- **Too many crossings or a sprawling diagram** is a modeling signal: extract a
  sub-process, merge duplicate end paths with a gateway, or reorder branches.

Run `layout` again after every structural change; it also normalises formatting, so the
file may change beyond your edit. That is expected.

## 4. Check, look, test

1. `npm run bpmn -- check <file>` → 0 errors, 0 warnings. Each finding names the element,
   the rule and a fix hint. Fix the model; never work around a rule. A warning you decide
   to keep goes into `<id>.accepted.json` with its reason (AGENTS.md "Hard rules").
2. `npm run bpmn -- render <file>`, then **open the PNG** and verify with your own eyes:
   the happy path reads left to right on one row; every label is legible and next to its
   element; no flow crosses a shape or hides behind a label; task names fit their boxes;
   the diagram tells the story from the description. For wide diagrams `render` also
   writes close-ups (`<id>.part1.png`, …): read those, the overview alone is too small
   to judge labels. Fix and repeat. Do not skip this: geometry rules cannot judge
   whether the picture communicates.
3. Write scenario tests (skill `bpmn-test`), run `npm test` until coverage is 100 %, then
   `npm run bpmn -- mutate <file>` and add scenarios for what it reports as not caught.
4. Have it reviewed (skill `bpmn-review`) before you report.

## 5. Report

Follow AGENTS.md "Talking to the person": assumptions first, then what the process does
in the reader's own words (conditions in words, not code), what was checked, and where
the picture is (`render --pdf` or `--svg` when it goes into a document or a slide). After
a change: **was → now** in two lines.
