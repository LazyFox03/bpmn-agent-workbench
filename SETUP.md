# Setup — instructions for an agent

You are an AI coding agent. Follow this file from top to bottom to make this machine ready
for work on BPMN models in this repository. You are **ready** when both hold:

```bash
npm run doctor     # last line starts with "ready", exit code 0
```

```bash
npm run verify     # exit code 0
```

Both report failure through a non-zero exit code. Check it without a pipe
(`npm run doctor; echo "exit=$?"`): piping the output through `tail` or `grep` hides it.

Then read [AGENTS.md](AGENTS.md): it describes the work itself.

## Ground rules for the setup

- Work in the repository root (the directory that contains this file and `package.json`).
- Everything this setup installs stays local: `node_modules/` in the repository (about
  60 MB) and one headless browser in the user's cache directory (about 210 MB, by
  default `~/.cache/puppeteer`). Nothing is installed globally.
- If the machine sets `PUPPETEER_CACHE_DIR`, the browser is stored there instead. The
  variable must then be set for every later command too (`npm ci`, `doctor`, `render`),
  or the browser will not be found; tell the user to keep it exported.
- Ask the user before anything that changes the machine outside the repository: `sudo`,
  system packages, a global Node.js install, edits to shell profiles.
- Do not change permission or security settings of your own harness to make setup
  smoother. If the user wants fewer confirmation prompts, that is their decision (see
  step 6).
- If a step fails, read the error, apply the fix listed here, and run the step again. Do
  not skip a failing step and do not edit files under `tools/` or `runtime/` to get past it.

## 1. Check Node.js

```bash
node --version
```

Required: **22.12 or newer**; any newer major version is fine. If Node.js is missing or
older:

- a version manager is already installed → use it (`nvm install 22 && nvm use 22`,
  `fnm install 22 && fnm use 22`, or `volta install node@22`);
- otherwise stop and ask the user how they want Node.js installed. Do not pick a system
  package manager for them.

`npm` comes with Node.js; no other package manager is needed.

## 2. Install the packages

```bash
npm ci
```

This installs the exact versions from `package-lock.json` and then downloads the
headless browser used to render diagrams (`.puppeteerrc.cjs` limits the download to the
one build that is needed). On a normal connection it takes under a minute.

**Only if the browser download fails or is blocked** (proxy, offline mirror, restricted
network): first install the packages without the browser,

```bash
PUPPETEER_SKIP_DOWNLOAD=1 npm ci
```

then provide a browser in one of two ways:

- **Download it separately** (retry later, or through a mirror with
  `PUPPETEER_CHROME_HEADLESS_SHELL_DOWNLOAD_BASE_URL=<mirror>`):

  ```bash
  npx puppeteer browsers install chrome-headless-shell
  ```

- **Use a Chrome or Chromium that is already installed**: set `BPMN_CHROME` to its
  binary for every command that renders (`render`, `doctor`). Usual locations:

  | System | Path |
  | --- | --- |
  | macOS | `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome` |
  | Linux | `/usr/bin/chromium`, `/usr/bin/chromium-browser` or `/usr/bin/google-chrome` |
  | Windows | `C:\Program Files\Google\Chrome\Application\chrome.exe` |

  ```bash
  BPMN_CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" npm run doctor
  ```

  Tell the user to export `BPMN_CHROME` in their shell profile if this is the permanent
  solution; do not edit the profile yourself.

Never use `npm install` here instead of `npm ci`: it may change `package-lock.json`.

## 3. Run the self-check

```bash
npm run doctor
```

It checks the whole toolchain and prints a fix under everything that is not `ok`:

| Line | What it proves | If it is not `ok` |
| --- | --- | --- |
| `Node.js` | the runtime is new enough | step 1 |
| `npm packages` | dependencies are installed | `npm ci` |
| `layout and checks` | a sample process is laid out and validated | `npm ci` again, then `npm run test:tools` and read the first failure |
| `process engine` | a sample process with a script runs to its end | same |
| `rendering browser` | headless Chrome starts and draws a diagram | step 2 (browser); on Linux see step 4 |
| `label font` | text is as wide as the layout assumes | install Arial or Liberation Sans (step 4); a warning, work can start |
| `agent instructions` | `AGENTS.md`, skills, subagents and hooks exist | restore the files from version control |
| `skills for other agents` | `.agents/skills` resolves | `ln -sfn ../.claude/skills .agents/skills`; only matters for Codex, Gemini CLI, opencode |
| `Claude Code hooks` | the three hooks are configured | restore `.claude/settings.json` |
| `existing diagrams` | the diagrams already in `processes/` pass | `npm run verify`, fix what it reports before new work |

`FAIL` lines must be fixed: with any of them the last line reads "not ready" and the exit
code is 1. `warn` lines do not block work, but report them to the user. The `rendering
browser` line also names the browser binary in use and where it comes from — you need
that for your report. `npm run bpmn -- doctor --json` gives the same result as JSON.

## 4. Linux and containers only

A bare Linux machine or container often lacks the shared libraries and fonts Chrome
needs. The `rendering browser` line then fails with "error while loading shared
libraries". Both fixes need root, so ask the user first:

```bash
npx puppeteer browsers install chrome-headless-shell --install-deps
```

or, on Debian / Ubuntu, a system browser plus fonts:

```bash
apt-get install -y chromium fonts-liberation
```

followed by `BPMN_CHROME=/usr/bin/chromium` as in step 2. `fonts-liberation` is also the
fix for a `label font` warning: it is metric-compatible with Arial, which the layout
uses to size boxes and labels.

The repository contains a `Dockerfile` (Node + Chromium + fonts) for running the checks
in a container. It is optional and not part of this setup: do not build it unless the
user asks for a container. Its build has not been verified.

Windows has not been tested. Use WSL and follow the Linux notes. In a Windows checkout
without symlink support `.agents/skills` arrives as a plain file: replace it with a copy
of `.claude/skills`.

## 5. Verify the repository

```bash
npm run verify
```

```bash
npm run test:tools
```

Run both. `verify` validates every diagram (warnings fail unless accepted) and runs all
scenario tests with coverage; it is part of the definition of ready. `test:tools` tests
the toolbox itself: on a fresh checkout it must pass too, and a failure there means the
installation is broken, not the diagrams. If `check` reports `layout/stale` for diagrams nobody touched, line endings were
converted on checkout: the files must have LF endings (`.gitattributes` enforces it; run
`git checkout -- processes` after fixing the git configuration).

## 6. Connect your agent harness

Nothing has to be installed for any of them; the files are already in the repository.

- **Claude Code** — skills (`.claude/skills/`), subagents (`.claude/agents/`) and hooks
  (`.claude/settings.json`) are loaded when a session starts in the repository root. If
  your session started elsewhere or before this setup, tell the user to start a new
  session here. If you can see your own list of skills and subagent types, confirm that
  it contains the skills `bpmn-model`, `bpmn-code`, `bpmn-test`, `bpmn-review` and the
  subagents `bpmn-modeler`, `bpmn-reviewer`, `bpmn-tester`. If it does not, or you cannot
  see such a list, say so in your report: the fix is a new session in this directory,
  and until then you work from `AGENTS.md` and the skill files directly.
- **Codex CLI, opencode** — read `AGENTS.md`; skills are exposed under `.agents/skills`.
- **Gemini CLI** — reads `GEMINI.md`, which imports `AGENTS.md`; skills under `.agents/skills`.
- **Any other agent** — read `AGENTS.md`. The skills are plain Markdown: open
  `.claude/skills/<name>/SKILL.md` when `AGENTS.md` refers to a skill.

Hooks exist only for Claude Code. Without them nothing reminds you to validate after an
edit: run `npm run bpmn -- check <file>` yourself after every change, as the loop in
`AGENTS.md` says.

Optional, and only on the user's request: an allowlist so the toolbox commands run
without a confirmation prompt. Offer this snippet for `.claude/settings.local.json`;
the user adds it, because `run`, `test` and `mutate` execute code from diagrams and tests:

```json
{
  "permissions": {
    "allow": [
      "Bash(npm run bpmn -- *)",
      "Bash(npm run check*)",
      "Bash(npm run verify)",
      "Bash(npm run doctor)",
      "Bash(npm test*)"
    ]
  }
}
```

## 7. Prove the loop works end to end

Create a throwaway process, take it through every tool once, and remove it again:

```bash
npm run bpmn -- new setup-check --name "Setup check"
```

```bash
npm run bpmn -- layout processes/setup-check/setup-check.bpmn
```

```bash
npm run bpmn -- check processes/setup-check/setup-check.bpmn
```

```bash
npm run bpmn -- render processes/setup-check/setup-check.bpmn
```

Open `.bpmn-out/setup-check.png` with your image reader: you must see, on one line and
joined by arrows, a start event labelled "Process started", a task with a script icon
labelled "Do work", and an end event labelled "Process finished". If you cannot read images, say
so in your report — the "look at the picture" step of the loop then needs a human.

```bash
npm test -- setup-check
```

```bash
npm run bpmn -- mutate processes/setup-check/setup-check.bpmn
```

Expected: `check` prints a line starting with `✔`, the test passes with coverage
`100% (5/5)`, and `mutate` reports that 1 of 1 code changes was caught. Then delete what
you created — only this folder and its picture:

```bash
rm -r processes/setup-check
```

```bash
rm -f .bpmn-out/setup-check.png
```

(`.bpmn-out/` is git-ignored scratch space; the rest of it can stay.)

## 8. Report and continue

Tell the user, briefly:

- the Node.js version and how many packages `npm ci` added;
- which browser renders diagrams and where it is stored — copy it from the `rendering
  browser` line of `npm run doctor`;
- every `warn` from `npm run doctor` and anything that needs their decision (root
  access, a new session, the permissions allowlist);
- that `npm run verify` and the end-to-end check of step 7 passed — or exactly which
  step did not.

Setup is finished. Read [AGENTS.md](AGENTS.md) next and follow its loop for every BPMN task.

## Reference: what the commands need

| Command | Needs the browser | Needs network |
| --- | --- | --- |
| `new`, `layout`, `format`, `check`, `describe`, `run`, `test`, `mutate` | no | no |
| `render`, `doctor` | yes | no |
| `npm ci` | — | yes (npm registry and the browser download) |

After setup everything works offline.
