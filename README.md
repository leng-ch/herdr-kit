# herdr-kit

My customizations of the Herdr desktop app, in one folder. Run one script to install them on another machine.

## What is in the kit

| Part | What it does |
| --- | --- |
| `mods/briefing` | The Briefing board (`cmd-shift-b`) shows the goal, state and next step of every agent. |
| `mods/pane-id` | Pane header with the terminal ID. A click copies it as `hc-t6`. A stopped agent shows its next step in the header. Hold the pointer on that line to see the goal and the state. Click the `Next` text on that card to put it in the input of the agent, without Enter. |
| `mods/spaces-id` | Spaces sidebar with the terminal ID on each row. |
| `mods/pr` | The pull request pane (`cmd-shift-r`) shows the GitHub pull request of the session beside its agent. See [The pull request pane](#the-pull-request-pane). |
| `layouts/main-id.json` | The layout that uses the three mods. |
| `keys.json` | My key bindings, with `cmd-shift-b` for the board and `cmd-shift-r` for the pull request pane. |
| `settings.json` | Font, dark appearance, sounds. |
| `skills/hc-address` | Agent skill: an agent acts on a terminal when a message contains `hc-t6`. |
| `skills/hc` | Agent skill: an agent reads the `hc` manual, then runs and coordinates terminals and agents. |
| `skills/hc-team` | Agent skill: a lead agent runs a team (engineer, reviewer, verifier) with `hc`. |
| `skills/herdr-app` | Agent skill: an agent changes spaces, tabs and panes with `herdr-app`. |
| `skills/herdr-mod` | Agent skill: an agent edits a mod, a layout, the keys or the settings, then verifies the change. |
| `templates/` | The `hc` templates `engineer` (sonnet), `reviewer` (opus) and `verifier` (opus). |

## Requirements

- Herdr desktop app 0.1.18 or later, started at least one time
- `hc` (herdr-core) 0.1.22 or later
- `python3`
- Claude Code (`claude`), signed in. The summaries use it.
- The GitHub CLI (`gh`), signed in (`gh auth login`). The pull request pane uses it.
- The font `JetBrainsMono Nerd Font Mono`. Without it, Herdr uses JetBrains Mono.

## Install

```sh
git clone https://github.com/lengzuo/herdr-kit.git
cd herdr-kit
./install.sh
```

To get a later change, run `git pull` in the folder, then run `./install.sh` again.

The script does these things:

1. Copies the four mods and the layout into `~/.config/herdr-app`.
2. Merges `keys.json` and `settings.json`. A kit value replaces the same key on the machine. Other keys stay.
3. Copies the five skills to `~/.agents/skills` and links each one into `~/.claude/skills`.
4. Copies the three templates to `~/.config/herdr-core/templates`.
5. Adds two hooks to `~/.claude/settings.json`. The `Stop` hook writes a summary when an agent's turn ends. The `SessionStart` hook removes the summary of the old session, for example after `/clear`.
6. Shows the layout `main-id` if Herdr is open.

You can run the script again. It adds each hook only one time.

## Backups

- Replaced Herdr files go to `~/.config/herdr-app/backup-herdr-kit-<time>/`.
- A replaced template goes to the `templates` folder of that backup.
- The old Claude settings go to `~/.claude/settings.json.before-herdr-kit-<time>`.

## After the install

- Press `cmd-shift-b` to open or close the board.
- An agent gets its first summary when its next turn ends.
- Run `hc templates` to see the three templates.
- Start a new Claude Code session to load the new skills.
- To summarize the agents that already run, use this command:

```sh
python3 ~/.config/herdr-app/mods/briefing/brief.py backfill
```

## The pull request pane

Press `cmd-shift-r` in a tab with an agent. A pane opens on the right. It asks `gh` for the pull request of the branch in the folder of that agent.

- **Conversation** shows the description, the comments, the reviews and the review threads.
- **Files** shows the diff. A comment thread is below the line it is on.
- Click a line, then a second line, to select a range. Click a thread to open it. Select text in a comment with the pointer.
- **Send to agent** puts the selected block in the input of the agent, without Enter. It uses the clipboard, so it replaces what you copied before.
- **Add comment to the review** keeps a draft on this machine. **Submit the review**, **Approve** and **Request changes** send the drafts.
- Each write that other people can see asks for **Confirm** first.

Keys in the pane: `j`/`k` move the line, `shift-j`/`shift-k` extend the range, `n`/`shift-n` go to the next or the previous thread, `]`/`[` go to the next or the previous file, `s` sends to the agent, `r` reads the pull request again, `1`/`2` change the view, `Esc` clears the selection.

To run the tests of the pane:

```sh
cd herdr-app/mods/pr && for t in diff review context github main; do node $t.test.mjs; done
```

`github.live.test.mjs` writes to a real pull request. Read its first lines before you run it.

## Not in the kit

- The summaries in `~/.config/herdr-app/briefs/`. Each machine writes its own.
- Space colors, window size and sidebar width. Their IDs belong to one machine.
- The mods and layouts that ship with Herdr.

## Uninstall

1. Delete `mods/briefing`, `mods/pane-id`, `mods/spaces-id` and `mods/pr` in `~/.config/herdr-app`.
2. Switch to the layout `main` with `cmd-shift-l`, then delete `layouts/main-id.json`.
3. Remove the `cmd-shift-b` and `cmd-shift-r` lines from `keys.json`.
4. Remove the two hooks with `briefing/brief.py` from `~/.claude/settings.json`.
5. Delete `hc`, `hc-address`, `hc-team`, `herdr-app` and `herdr-mod` in `~/.agents/skills` and in `~/.claude/skills`.
6. Delete `engineer.md`, `reviewer.md` and `verifier.md` in `~/.config/herdr-core/templates`.
