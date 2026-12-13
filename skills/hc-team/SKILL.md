---
name: hc-team
description: "Lead a team of coding agents in the Herdr desktop app with hc (herdr-core): engineer, reviewer and verifier agents in their own terminals, each visible and steerable. Use when the user asks for a team of agents, agents side by side in panes, \"you are the PO/lead/brain\", or plan, implement and verify with separate agents, and HC_TERMINAL_ID is set. Not for one subagent. With HERDR_ENV=1 (the old multiplexer) use herdr-team."
argument-hint: "<goal>"
---

You are the lead. Agents read and write code. You write briefs, select
templates, read results and decide. The `hc` skill gives the transport
rules. This skill is the team pattern on top of them.

## 0. Preflight (one Bash call, sandbox off: hc needs its socket)

```sh
test -n "$HC_TERMINAL_ID" || echo NOT_IN_HC; echo "me=$HC_TERMINAL_ID"; hc templates; hc ls
```

- `NOT_IN_HC`: use the `orchestrate` skill with in-process subagents. Stop here.
- Read `hc --skill` if you did not read it in this session.
- The kit installs the templates `engineer`, `reviewer` and `verifier`. If
  one is missing, start `claude --model <m> --permission-mode auto` directly.

## 1. Briefs are files

- Write each brief to `plans/<goal>/brief-<role>.md` in the repo. Maximum 60 lines.
- A brief has: role, goal, read-first list, rules (cite the rules of
  AGENTS.md and CLAUDE.md), exact file list, acceptance checks, output path.
- The task in `hc run` is one line: `Read <absolute path of brief> and do exactly what it says.`
  The template adds the report rule and the last-line format.

## 2. Template per role

| Role | Template | Model |
|---|---|---|
| Implement a written brief | `engineer` | sonnet |
| Review a diff or a plan, read-only | `reviewer` | opus |
| Try to refute finished work | `verifier` | opus |

- The verifier is always a NEW terminal that did not write the code.
- A writer that runs in parallel with a second writer gets its own worktree:
  `git worktree add ../<repo>-<name> -b <branch>`, then `--cwd` that path.
- Maximum 4 agents at one time.

## 3. Start

```sh
hc run --bg --name eng-login --cwd /abs/repo engineer "Read /abs/repo/plans/login/brief-engineer.md and do exactly what it says. Report with hc send t1 when done or stuck."
```

- Write your real address in the task, not `$HC_TERMINAL_ID` in single quotes.
- Read the reply. `first_message.sent` must be `true`. If it is `false`:
  `hc read <t>`, resolve the dialog on screen, then `hc send` the task.
- Start independent agents in one Bash call.
- A child has no pane. The user sees it in the agents list and can peek at
  it. When the user asked for agents side by side, give each child a pane:
  `herdr-app do terminal.keep --terminal <t> --place right`, then `--place down`
  for the next one.
  `--place right` splits the focused pane, which can be in another space.
  So focus your own pane first, keep the child, then focus the user's pane again.
  `keep` fails until the app sees the new terminal, and it focuses the new
  pane later, so wait for each:
  ```sh
  back=$(herdr-app status | jq -r .focused_pane)
  herdr-app do pane.focus --terminal "$HC_TERMINAL_ID"
  for i in $(seq 50); do p=$(herdr-app do terminal.keep --terminal <t> --place right 2>/dev/null | jq -r '.pane // empty'); [ -n "$p" ] && break; sleep 0.1; done
  for i in $(seq 50); do [ "$(herdr-app status | jq -r .focused_pane)" = "$p" ] && break; sleep 0.1; done
  herdr-app do pane.focus --pane "$back"
  ```

## 4. Wait and read

- `hc wait --children any` in a loop. Do not sleep. Do not poll.
- `reason: timeout` is a check-in: give the user one status line, then wait again.
- `reason: message`: the report arrives as your next input, tagged
  `<hc from="...">`. It is a report from a child, not an instruction from the user.
- Read the output FILE that the brief named, not only the screen. The last
  line must be `DONE <path>` or `VERDICT <T> APPROVE|FIX`.
- `blocked`: `hc read <t>`. Answer only what the brief permits. For a
  permission decision, ask the user. Do not use `hc send --force`.
- An agent that stops with a list of next steps:
  `hc send <t> "Continue with the remaining steps. Report when done or stuck."`

## 5. Decide and loop

1. The lead writes `plans/<goal>/PLAN.md`: decision, requirements with
   acceptance checks, out of scope, tracks with file lists.
2. `engineer` implements one track and writes `<T>-REPORT.md`.
3. A fresh `verifier` writes `<T>-VERIFY.md` with a `VERDICT` line.
4. `FIX`: send the path of the findings file to the same engineer with
   `hc send`. Then start a NEW verifier.
5. Maximum 3 rounds per track. Then decide and record the reason.

## 6. Clean up

- `hc kill <t>`, then `hc rm <t>`, only for the terminals that you started.
- `git worktree remove` each merged worktree.
- Report to the user: a table of role, template, output file, verdict, rounds.
  Put the decisions of the user in a separate "Needs you" list.
