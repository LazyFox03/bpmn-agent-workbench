@AGENTS.md

## Claude Code

- Subagents in `.claude/agents/`: delegate a whole modeling task to `bpmn-modeler`; run
  `bpmn-reviewer` (read-only) for step 7 of the loop — the review is not optional, and
  reviewing your own work in the same context finds less; let `bpmn-tester` write
  scenarios from the requirements when the process has more than a handful of paths.
- Hooks validate every `.bpmn` file you touch: after a file edit you get the findings or
  the next step; after a shell command that changed a diagram you get its errors; a Stop
  hook refuses to finish once while diagrams still have errors.
- Slash commands: `/bpmn-model <what to model>`, `/bpmn-review <file>`.
