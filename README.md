# herdr-kit

My customizations of the Herdr desktop app, in one folder. Run one script to install them on another machine.

## What is in the kit

| Part | What it does |
| --- | --- |
| `mods/briefing` | The Briefing board (`cmd-shift-b`) shows the goal, state and next step of every agent. |
| `mods/pane-id` | Pane header with the terminal ID. A click copies it as `hc-t6`. A stopped agent shows its next step in the header. Hold the pointer on that line to see the goal and the state. Click the `Next` text on that card to put it in the input of the agent, without Enter. |
| `mods/spaces-id` | Spaces sidebar with the terminal ID on each row. |
| `mods/pr-menu` | The menu of a file in the pull request pane. |
| `mods/session` | The Session panel (`cmd-shift-e`) shows what the agent of the focused pane made: its files, its background tasks and the state of its folder. See [The Session panel](#the-session-panel). |
| `mods/pr` | The pull request pane (`cmd-shift-r`) shows the GitHub pull request of the session beside its agent. See [The pull request pane](#the-pull-request-pane). |
| `layouts/main-id.json` | The layout that uses the mods. |
| `keys.json` | My key bindings, with `cmd-shift-b` for the board, `cmd-shift-r` for the pull request pane and `cmd-shift-e` for the Session panel. |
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

1. Copies the mods and the layout into `~/.config/herdr-app`.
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

Press `cmd-shift-r` in a tab with an agent. A pane opens on the right. Press `cmd-shift-r` again to close it: a tab has one pull request pane at most. The pane asks `gh` for the pull request of the branch in the folder of that agent.

- A branch with no pull request shows its changes from git. **Overview** shows the branch, the parent branch, the folder, the number of files changed, the files that are not committed and the commits that the parent branch does not have. **Files** shows the diff from the parent branch to the folder, with new files. The parent branch is the default branch of `origin`. **Send to agent** works; comments and reviews need a pull request. The pane reads git again every 30 seconds.
- **Conversation** shows the description, the comments, the reviews and the review threads.
- **Files** shows the changed files, all closed at first. A colour marks each file: modified, added, deleted or renamed. Click a file to open or close its diff. Type in the search box to filter the files by path, or click a status chip to show one status only. **Expand all** opens every file on screen. A comment thread is below the line it is on, and a closed file shows its number of comments.
- Click a line to select it. Click it again to clear the selection. Hold the button and drag up or down to select a range, or hold Shift and click the last line. Click a thread to open it. Select text in a comment with the pointer.
- A long line is cut on screen at 1,000 characters. Rest the pointer on a line that does not fit for 2 seconds: a popup shows all of it, wrapped, with **Copy**. Move the pointer into the popup to scroll it. It closes when the pointer leaves, or with `Esc` when the pane has the focus.
- Right-click a file, in the list of files or on its header in the diff, to open a menu that copies its absolute path or its path in the repository.
- **Send to agent** puts the selected block in the input of the agent, without Enter. It uses the clipboard, so it replaces what you copied before.
- **Add comment to the review** keeps a draft on this machine. **Submit the review**, **Approve** and **Request changes** send the drafts.
- Each write that other people can see asks for **Confirm** first.

Keys in the pane: `j`/`k` move the line, `shift-j`/`shift-k` extend the range, `n`/`shift-n` go to the next or the previous thread, `]`/`[` go to the next or the previous file, `Enter` opens or closes the file of the selected row, `e` opens or closes all files, `/` goes to the search box, `s` sends to the agent, `r` reads the pull request again, `1`/`2` change the view, `Esc` clears the selection.

To run the tests of the pane:

```sh
cd herdr-app/mods/pr && for t in diff review context github local main; do node $t.test.mjs; done
```

`github.live.test.mjs` writes to a real pull request. Read its first lines before you run it.

## The Session panel

Press `cmd-shift-e` in a pane with an agent. The panel opens on the right, where Files and Changes are. Press `cmd-shift-e` again to hide it.

The panel shows one session: the session of the terminal that has the focus. When you go to another terminal, the panel shows the session of that terminal and nothing of the last one.

The panel has four sections. A band starts each section, and a click on the band folds the section or opens it.

- **Environment** shows the folder, the branch and the pull request number.
- **Files** shows the files that the agent wrote, in categories: **Handoffs**, **Briefs**, **Plans and specs**, **Pull request texts**, **Pages**, **Memory**, and **Code** for the files in a git repository. The file name and the path decide the category. A file that fits no category is not listed.
  - A row shows the title of the file, which is its first heading. A file with no heading shows its name.
  - A category shows its 5 files that changed last. **See more** shows all of them.
  - In **Code**, green (`A`, "new file") is a file that the agent made. Amber (`M`, "3 edits") is a file that it edited.
- **Changes** counts the uncommitted files of the folder. **Open Changes** shows the Changes panel.
- **Background tasks** lists the helper agents and the background commands that run now. **Show ended tasks** lists the others.

Click a file to read it in the panel. Click **Copy path**, or right-click the row, to copy its absolute path. Click a background task to read the end of its output.

The panel reads the transcript of Claude Code. Thus it has these limits:

- It needs the hooks of the Briefing board, which record the transcript of each terminal. A new session shows after its first turn ends.
- It lists a file only when the agent used a file tool (`Write`, `Edit`). A file that a shell command made is not listed.
- A background task shows "no end reported" when the transcript does not say how it ended and its output did not change for 6 hours.
- It shows sessions of this machine only, and of Claude Code only.

To run the tests of the panel:

```sh
cd herdr-app/mods/session && node main.test.mjs && python3 scan.test.py
```

## Not in the kit

- The summaries in `~/.config/herdr-app/briefs/`. Each machine writes its own.
- Space colors, window size and sidebar width. Their IDs belong to one machine.
- The mods and layouts that ship with Herdr.

## Uninstall

1. Delete `mods/briefing`, `mods/pane-id`, `mods/spaces-id`, `mods/pr`, `mods/pr-menu` and `mods/session` in `~/.config/herdr-app`.
2. Switch to the layout `main` with `cmd-shift-l`, then delete `layouts/main-id.json`.
3. Remove the `cmd-shift-b`, `cmd-shift-r` and `cmd-shift-e` lines from `keys.json`.
4. Remove the two hooks with `briefing/brief.py` from `~/.claude/settings.json`.
5. Delete `hc`, `hc-address`, `hc-team`, `herdr-app` and `herdr-mod` in `~/.agents/skills` and in `~/.claude/skills`.
6. Delete `engineer.md`, `reviewer.md` and `verifier.md` in `~/.config/herdr-core/templates`.
