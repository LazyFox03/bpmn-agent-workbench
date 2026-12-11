# Style guide: readable, correct BPMN

A diagram is read far more often than it is written, mostly by people who did not model
it. These rules come from Camunda's modeling best practices, Bruce Silver's "Method and
Style" and the bpmnlint recommended set; the checker enforces the mechanical ones.

## Naming

| Element | Pattern | Good | Avoid |
| --- | --- | --- | --- |
| Task | verb + object (infinitive) | "Check credit score", «Проверить кредитный рейтинг» | "Credit check", "Handle order", "checkCredit()", «Проверка рейтинга» |
| Sub-process / call activity | object + nominalised verb | "Parcel shipment" | "Ship" |
| Start / intermediate event | object + state | "Order received", «Заказ получен» | "Start", "Wait", «Получение заказа» |
| End event | object + final state | "Order fulfilled", "Order rejected" | "End", "Done", two ends with one name |
| Boundary timer | the duration | "2 days" | "Timer" |
| Boundary error | what went wrong | "Payment declined" | "Error" |
| Exclusive / inclusive split | a question | "Order valid?" | "Check", "Validation" |
| Branch after a split | the answer | "Yes" / "No", "Low" / "High" | unlabeled, "true" |
| Merge / parallel gateway | no name | | |
| Pool | process name or party | "Loan application", "Customer" | |
| Lane | role or system | "Manager" | a person's name |

- Sentence case. No trailing period. Under 60 characters; details go into an annotation
  or `bpmn:documentation`.
- Business vocabulary only. No class, method, table or variable names in labels.
- One language per diagram: the language of the people who will read it. Russian
  follows the same patterns: tasks — глагол в инфинитиве + объект («Согласовать счёт»),
  events — объект + краткое причастие («Счёт согласован»), gateways — вопрос («Сумма
  свыше 100 000?»), branches — ответ («Да» / «Нет»).
- A verb that says what actually happens. "Process", "handle", "manage", "perform" hide it.

## Identifiers

- `<Prefix>_<PascalCaseMeaning>`, in English, derived from the label:
  "Order valid?" → `Gateway_OrderValid`; its branches → `Flow_OrderValid`, `Flow_OrderInvalid`.
- Sequence flows without business meaning: `Flow_<Source>To<Target>`
  (`Flow_ValidateOrderToOrderValid`).
- Messages: id `Message_<Name>`, name `Msg_<Name>` (the name is what code correlates on).
  Errors: id `Error_<Name>`, `errorCode="Err_<Name>"`.
- Ids are an API: tests, running instances and logs refer to them. Choose them once.

## Structure

- **Explicit over implicit.** One start event, an end event on every path, gateways for
  every split and merge, never a conditional flow leaving a task.
- **Happy path first.** Model the successful scenario as one straight line, then add one
  deviation at a time. If the happy path is not obvious in the picture, reorder flows.
- **Symmetric blocks.** Every split has its join of the same type; blocks nest, they do
  not interleave.
- **Gateways do not work.** A gateway only routes on data that an earlier task or event
  produced. If a decision needs effort, put a task before it ("Check order" → "Order
  valid?").
- **Result vs. failure vs. delay.**
  - a normal alternative outcome of a step → exclusive gateway after the step;
  - the step cannot deliver its result → error boundary event (interrupting);
  - the wait is too long → timer boundary event: interrupting to give up,
    non-interrupting to remind or escalate while the work continues.
- **No technical noise.** Retries, logging, "system unavailable" are runtime concerns, not
  shapes.
- **Small scopes.** About ten activities per (sub-)process. A sub-process should be a
  nameable phase with one entry and its own outcome.
- **Ends are outcomes.** Merge paths that end in the same business outcome with an
  exclusive gateway and one end event; keep different outcomes as different end events.
  When the same outcome is reached at far-apart stages (rejected by the manager, by the
  director, by the board), separate, specifically named end events read better than one
  merge that pulls three long lines across the diagram.
- **Loops go through a merge gateway**, never back into the middle of a task chain.
- **Pools and lanes.** One pool per process. External parties are black-box pools with
  message flows. Lanes are optional; use them when the hand-offs between roles are what
  the reader needs to see, and keep to five or fewer.

## Layout (what the generated picture must achieve)

- Reads left to right; time flows to the right, exceptions drop below the happy path.
- Flows are orthogonal, do not cross shapes, cross each other as rarely as possible.
- Labels sit next to their element and do not overlap shapes or flows.
- You do not move shapes. To improve a picture: reorder outgoing flows (first = straight),
  put the element that talks to a black-box pool on the first or last branch, merge
  parallel end paths, or extract a sub-process.

## Anti-patterns the checker cannot always see

- A gateway named after an activity ("Check stock") — the check is missing as a task.
- "Yes"/"No" branches after a gateway whose label is not a yes/no question.
- A user task that only routes ("Decide next step") followed by a five-way gateway:
  model the decision's outcomes, not the clicking.
- The same three tasks copied into two branches — merge first, then do them once.
- An error boundary event for an ordinary business result (credit refused): use a gateway.
- A parallel split whose branch can end the process while the other still waits: decide
  whether the other branch must be cancelled (terminate end event or sub-process with an
  interrupting boundary event).
- A loop with no exit condition a human can see: label the exit and the repeat branch.
