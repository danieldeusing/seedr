---
name: eval-engineering
description: |
  Write and run an eval for an agent instruction: a rule in AGENTS.md or CLAUDE.md, a skill, a
  prompt or a model change. An eval gives a coding agent the same task several times in a fresh
  copy of a repo, grades each run with scripts, and reports a pass rate per variant (with the
  rule, a shorter rule, without the rule). Use when the user asks "does this rule work", "does
  the agent follow my AGENTS.md", "test my instructions", "write an eval", "is this rule still
  needed", "which rules can I delete", "did the new model change the behaviour", or wants a
  regression check for instructions after an edit, a model upgrade or a harness update. Not for
  unit tests of code, and not for optimizing one skill's text in a loop (skill-optimizer).
---

# Eval engineering

An eval is a test for an instruction. It answers one question: does this rule change what the
agent does? A unit test runs once, because code is deterministic. An agent is not, so an eval
runs the same task several times and reports a pass rate.

Do not write an eval for a rule that a script can enforce. "Never read `.env`" belongs in a
hook or a permission rule; say so and stop.

## The three parts

| Part | What it is | Rules |
|---|---|---|
| Test case | A prompt and a fixed start state (a small repo) | Take it from a real failure: a rejected pull request, a skipped rule, an incident. The prompt is a real request and never names the rule. |
| Grader | Scripts that decide pass or fail for one run | Grade the final state, not the agent's last message. Code first; a model as judge only for what a script cannot decide; a person to validate both. |
| Score | Passes divided by graded runs, per variant | 5 runs per variant. The first score is the baseline; keep it next to the eval. |

A grader measures one of three things. Check the outcome first.

- **Outcome:** what the agent produced. The tests pass, the file exists, the diff is small.
- **Trajectory:** how it got there. Only when the rule is about the order of steps ("run the tests before you commit").
- **Cost:** turns, tokens, time. Only for a performance question.

## Workflow

1. **Name the rule and the behaviour.** Write one sentence: "With the rule, the agent does X; without it, it does Y." If you cannot name Y, there is nothing to measure.
2. **Build the eval folder** (layout below). Copy `assets/tdd-bugfix/` as a start; it is a complete eval for the rule "fix a bug test-first".
3. **Write the variants.** At least two: with the rule and without it. Add a short form of the rule when the rule is long. Each variant is a folder of files that go over the repo copy.
4. **Write the graders** and run them by hand against a state that must pass and a state that must fail. A grader that cannot fail proves nothing.
5. **Check the isolation** (section below). Then run the eval.
6. **Validate the graders.** Read the transcripts of at least the failed runs. Agree with each verdict or fix the grader, then grade the saved runs again; do not start new agent runs for a grader fix.
7. **Read the table and decide** (section below). Commit the eval folder with its `scores.tsv`.

## The eval folder

```
evals/<name>/
  prompt.md           the request, in a user's words
  repo/               the start state of every run
  variants/<name>/    files copied over the repo (AGENTS.md with the rule, without it, …)
  agent.sh            starts the agent; cwd is the copy, the prompt is on stdin, the transcript goes to stdout
  graders/            one script per check (.sh, .mjs, .py): <grader> <workdir> <transcript> <eval-dir>, exit 0 = pass
  scores.tsv          written by the runner: date, label, variant, passes, runs, crashes
```

Run it:

```bash
node scripts/eval.mjs evals/<name> --runs 5 --jobs 3 --label sonnet
```

- Each run gets a fresh copy in a temp folder outside the eval folder, as a new git repository with one commit. The agent cannot see `graders/`, so keep hidden tests there.
- A run passes when every grader exits 0. Each grader's output is in `<run>/<grader>.log`, the verdict in `grade.json`.
- An agent that exits with an error or hits `--timeout` (seconds, default 900) is a `crash`. A crash is not a fail: it leaves the score.
- The table compares each variant with its last row of the same `--label` in `scores.tsv`. Use the label for what you vary between calls: the model, the harness version.
- `--variant <name>` (repeatable) runs a part; `--out <dir>` keeps the runs in a folder you choose.

`agent.sh` is the only place that names an agent CLI. Each CLI has its own non-interactive form (`claude -p`, `codex exec -`, `copilot -p`, `opencode run`). Take the flags from a run, not from `--help`: check that the files landed in the copy and that the transcript holds the tool calls. opencode ignores the folder it starts in; pass it `--dir`.

## Isolation

A run must see the repo copy and nothing of the machine: no personal instructions, memory, skills, plugins or MCP servers. Otherwise the variant "without the rule" still gets the rule from somewhere else.

- Agent CLIs read instruction files from every folder above the working directory. The runner's default temp folder is outside the home folder; it warns when a folder above the runs holds `AGENTS.md`, `CLAUDE.md` or `.claude`.
- Switch off the user-level sources in `agent.sh`. For `claude -p`: `--setting-sources project --strict-mcp-config --disable-slash-commands`.
- Prove it once per machine. Start the agent in an empty temp folder with the same flags and ask: "List the paths of every instruction or memory file in your context, and every skill and MCP server you see." The answer must be empty.
- Allow the agent only the tools the task needs (the example allows `npm` and `node`).

## Graders

- Run the project's own checks on the final state: the test suite, the linter, `git diff --stat`.
- To prove that a new test is meaningful, put the old source back and run the suite again: it must fail (see `assets/tdd-bugfix/graders/outcome.sh`).
- Trajectory checks read the transcript. Do not parse tool output: agents filter it (`| tail`, `| grep`), so no pattern holds. Order the tool calls instead, and let an outcome check carry the proof. Agents also edit files through the shell (`cat >>`, `sed -i`), not only through the edit tool, and a refused call did nothing. `assets/tdd-bugfix/graders/trajectory.mjs` handles all three.
- A model as judge: give it the diff and one yes-or-no criterion, ask for the verdict on the last line, and run it 3 times for a majority. Validate it against your own verdicts on 10 runs before you trust it.

## Read the table

| Result | Meaning | Action |
|---|---|---|
| With the rule high, without it low | The rule works. | Keep it. This score is the baseline. |
| With and without the same | The rule changes nothing for this model. | Delete the rule. Run the eval again before you switch the model. |
| Short form as good as the long form | The words are a waste. | Keep the short form. |
| With the rule low | The agent does not follow the rule. | Rewrite it, move it up, or enforce it with a hook. Run again. |
| Lower than the last row of the same label | A regression. | Find what changed: the instructions, the model or the harness. |

A difference of one run out of five is noise. Raise `--runs` to 10 before you act on it.

## When to run it again

- The instructions change: AGENTS.md, a skill, a hook.
- The model changes: a new version, or another default.
- The harness changes: an update of the agent CLI or of a plugin.

In CI, run the evals on each pull request that touches an instruction file, and on a schedule to catch model updates. Turn each incident where the agent broke a rule into a new test case.

## The example

`assets/tdd-bugfix/` tests the rule "write a failing test before the fix" on a bug report about a negative checkout total. It has three variants (`rule`, `short-rule`, `no-rule`), an outcome grader with a hidden test, and a trajectory grader. Run it unchanged first to see the runner work; it needs Node 18 and the `claude` CLI, and 15 runs take about two minutes with `--jobs 3`.

The method follows the article "Eval Engineering 101" by Daniel Moka: <https://x.com/dmokafa/status/2131025185046200740>.
