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
| `mods/pr` | The pull request pane (`cmd-shift-r`) shows the GitHub pull request of the session beside its agent. See [The pull request pane](#the-pull-request-pane). An agent can review the pull request in its own worktree. See [Review with an agent](#review-with-an-agent). |
| `mods/queue` | The review queue (`cmd-shift-o`) lists the pull requests that wait for your review. See [The review queue](#the-review-queue). |
| `mods/viewer` | The file viewer shows a file of the pull request at the selected line. See [The file viewer](#the-file-viewer). |
| `layouts/main-id.json` | The layout that uses the mods. |
| `keys.json` | My key bindings, with `cmd-shift-b` for the board, `cmd-shift-r` for the pull request pane, `cmd-shift-e` for the Session panel and `cmd-shift-o` for the review queue. |
| `settings.json` | Font, dark appearance, sounds. |
| `skills/hc-address` | Agent skill: an agent acts on a terminal when a message contains `hc-t6`. |
| `skills/hc` | Agent skill: an agent reads the `hc` manual, then runs and coordinates terminals and agents. |
| `skills/hc-team` | Agent skill: a lead agent runs a team (engineer, reviewer, verifier) with `hc`. |
| `skills/herdr-app` | Agent skill: an agent changes spaces, tabs and panes with `herdr-app`. |
| `skills/herdr-mod` | Agent skill: an agent edits a mod, a layout, the keys or the settings, then verifies the change. |
| `templates/` | The `hc` templates `engineer` (sonnet), `reviewer` (opus) and `verifier` (opus). |

## Requirements

- Herdr desktop app 0.1.21 or later, started at least one time
- `hc` (herdr-core) 0.1.22 or later
- `python3`
- Claude Code (`claude`), signed in. The summaries use it.
- The GitHub CLI (`gh`), signed in (`gh auth login`). The pull request pane, the review queue and the file viewer use it. An agent review needs a version in which `gh pr checkout` has the option `--worktree`. Version 2.100.0 has it.
- `git` 2.38 or later. The file viewer and the worktrees use it.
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
5. Adds four hooks to `~/.claude/settings.json`. Two are for the summaries: the `Stop` hook writes a summary when an agent's turn ends, and the `SessionStart` hook removes the summary of the old session, for example after `/clear`. Two are for the pull request of a session: the `UserPromptSubmit` hook saves the pull request URL of your message, and the `SessionStart` hook removes it for a new session.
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

When your message to Claude Code has a pull request URL, for example "review https://github.com/owner/name/pull/12", the pane shows that pull request. The folder can be another repository, and nothing is checked out. The last message with a URL wins, and the first URL in it. An open pane follows in about 2 seconds, but not while you type or confirm in it. The hook also tells Claude to read the code of the pull request with `gh`. **Use folder** in the header goes back to the pull request of the folder. For the agents that already run, use this command:

```sh
python3 ~/.config/herdr-app/mods/pr/link.py backfill
```

- A branch with no pull request shows its changes from git. **Overview** shows the branch, the parent branch, the folder, the number of files changed, the files that are not committed and the commits that the parent branch does not have. **Files** shows the diff from the parent branch to the folder, with new files. The parent branch is the default branch of `origin`. **Send to agent** works; comments and reviews need a pull request. The pane reads git again every 30 seconds.
- The pane reads GitHub when it opens, when you press **Refresh**, after you write, when the folder or the branch changes, and when you give the agent another pull request. No timer reads GitHub. The header shows the time of the last read, for example "Read 5 min ago".
- After a **Refresh**, a bar says what is new. **Next new** goes to the next new item. **Mark all as read** clears the marks. Your own comments are never new.
- **Conversation** shows the whole life of the pull request in one list: the description, the comments, the reviews with their threads, the commits and the events. At the top are the answer of each reviewer, the number of open threads and what stops the merge. **Open threads** and **People only** make the list shorter. A very long list shows the newest part first, with a button for the older part.
- Each date is in the time zone of your computer, with its offset: `17-Dec-2026 09:05:00+0800`.
- A thread in **Conversation** shows the code that it is about. **Show in the code** goes to its line. A thread on older code has no line any more. If exactly one line of the diff still has its code, **Files** shows it below that line with the label **Older code**. If not, it is only here, with its old code.
- **Quote reply** answers a comment on the pull request. GitHub has no threads for these comments, so the answer is a new comment with a quote.
- **Files** shows the changed files, all closed at first. A colour marks each file: modified, added, deleted or renamed. Click a file to open or close its diff. Type in the search box to filter the files by path, or click a status chip to show one status only. **Expand all** opens every file on screen. Each file shows its number of comments. A review thread is a card below its line. The letter beside the line, **Hide**, and the buttons below the file name hide and show the comments. A resolved thread starts hidden. Press `n` to go to the next open thread.
- The replies of a thread are below its main comment, behind a vertical line. **Collapse replies** hides them and the reply box, and shows their number and who wrote the last one. Click that row to show them again.
- **Reply** opens a box in the card, after the last reply. Each thread keeps its own text until you post it. **Resolve** works at once. A thread with more than five comments shows the first one and the last two; click the row between them for the others.
- Click a line to select it. Click it again to clear the selection. Hold the button and drag up or down to select a range, or hold Shift and click the last line. Select text in a comment with the pointer.
- A grey row between two parts of a diff stands for the lines that the diff does not show. Click the row to show 20 of them, or all when there are 20 or fewer. **↑ 20** shows the lines above the next part, **↓ 20** the lines below the last part, and **Show all** the rest (5,000 at most for one click). Close the file to hide them again. GitHub takes no comment on these lines, but **Send to agent** works.
- A long line is cut on screen at 1,000 characters. Rest the pointer on a line that does not fit for 2 seconds: a popup shows all of it, wrapped, with **Copy**. Move the pointer into the popup to scroll it. It closes when the pointer leaves, or with `Esc` when the pane has the focus.
- Right-click a file, in the list of files or on its header in the diff, to open a menu that copies its absolute path or its path in the repository.
- **Send to agent** puts `> path:line` in the input of the agent, without Enter, and your text from the comment box or the open reply box below it. The code is not in the text: the agent reads the file. For a review thread or a comment, what people said is in the quote too. It uses the clipboard, so it replaces what you copied before.
- **Add comment to the review** keeps a draft on this machine. **Submit the review**, **Approve** and **Request changes** send the drafts. All panes on the same pull request share the drafts.
- **Checks** shows the checks of the last commit, with the failed ones first. The tab shows the number of failed checks. See [Checks](#checks).
- **Submit review…** opens the tab **Submit**. It shows the summary, the comments that go with the review, and the number of proposed findings that stay here. **Comment**, **Approve** and **Request changes** are there too.
- Each write that other people can see asks for **Confirm** first. **Resolve** and **Unresolve** do not.

Keys in the pane: `j`/`k` move the line, `shift-j`/`shift-k` extend the range, `n`/`shift-n` go to the next or the previous thread, `c` hides or shows the comments, `x` shows the hidden lines nearest to the selected line, `]`/`[` go to the next or the previous file, `Enter` opens or closes the file of the selected row, `e` opens or closes all files, `/` goes to the search box, `s` sends to the agent, `o` opens the file in the viewer, `r` reads the pull request again, `1`/`2` change the view, `Esc` clears the selection.

To run the tests of the pane:

```sh
cd herdr-app/mods/pr && for t in diff expand review body story context github local main drafts seen clones findings reviewtask worktree checks feature-files feature-agent feature-ship; do node $t.test.mjs; done; python3 link.test.py
```

`github.live.test.mjs` writes to a real pull request. Read its first lines before you run it.

A diff of about 20,000 lines is near the time limit of the script engine of Herdr. The pane can stop on a larger one.

### Checks

Click a check to open it.

- A failed check of GitHub Actions shows the end of the failed step: at most 60 lines, with the errors in red. **Full log** opens the page of the check in the browser.
- A check with no log shows its link only.
- **Send to an agent** lists the agents in the worktree of the pull request and in the folder of the tab. Choose one. The log goes in its input, without Enter. **New agent in this worktree** starts Claude Code there, with no task, and then puts the log in its input. If that is not possible, the text stays in the clipboard and the pane says so.

The pane reads the checks when you open the tab for a new commit, and on **Refresh**.

## Review with an agent

Press **Review with agent** in the header of the pull request pane. Nothing starts by itself.

1. Choose the type: **review-fix** checks each finding with a fresh agent and proposes a fix, **/code-review** is the built-in review of Claude Code, and the third type takes your own instruction.
2. Look at the folder that Herdr will make. It is a git worktree beside your clone, with the name `<clone>-pr-<number>`, on a detached commit. If Herdr does not find your clone, choose its folder one time.
3. Press **Start**. The agent opens on the right, and a bar shows its progress. If the agent needs an answer, the bar says so. You answer in the terminal.
4. Read the findings. They show as proposed comments on the lines of the diff when the agent stops, and on **Refresh**.
5. Accept, edit or drop each finding. Only the findings that you accept go to GitHub, with your next review.

Keys while a finding is selected: `a` accepts it, `e` edits it, `x` drops it, `n`/`shift-n` go to the next or the previous finding. **Undo** puts back the finding that you dropped last. **Ask agent** puts a question in the input of the agent, without Enter.

- A finding on a line that is not in the diff shows above the files, with **Open file**, **Add to summary** and **Drop**.
- After a push, Herdr does not put the findings for the old commit on the new diff. The bar says so and offers a new review.
- The agent must ask you before `git push` and before `gh`.
- When an agent in the worktree stops, the pane reads git. A banner says if there are changes that are not pushed. **Show changes** lists the files and shows at most 2,000 lines of the diff. New files are in the list only.
- After you submit a review, the pane offers **Keep** or **Remove worktree**, and **Open the queue** for the next pull request.
- **Remove worktree** asks for **Confirm**. Then it ends the review terminal and removes the worktree. Git also deletes the ignored files in it, for example `.env` or build output.
- Herdr does not remove a worktree with changes, with commits that are not pushed, with a lock, with an agent at work, or with another terminal in its folder. It shows each reason that it finds, and **Try again** looks again. It never uses `--force`.
- If you removed the worktree by hand, the pane says so. **Forget this worktree** removes only the record of Herdr and deletes nothing.
- Agent reviews and worktrees are on this machine only.

## The review queue

The row **Review queue** at the top of the sidebar shows how many pull requests wait for your review. Click it, or press `cmd-shift-o`, to open the list. A row shows the repository, the title, the author, the age, the checks and the size.

- Use the arrow keys and `Enter`, or click a row, to open a pull request in its own tab.
- Type in the box to filter the list. The box also takes `owner/name 12`, `owner/name#12`, `name 12` for a repository in the list, or the URL of a pull request, also on another GitHub host.
- The queue reads GitHub when Herdr starts, when you press **Refresh**, and after you submit a review. No timer reads GitHub. The list shows the time of the last read.

To run the tests of the queue:

```sh
cd herdr-app/mods/queue && for t in queue main; do node $t.test.mjs; done
```

## The file viewer

Select a line of the diff in the pull request pane and press `o`, or press **Open file**. The file opens beside the pane, at that line, in the version of the pull request. Each file is a tab. The viewer is read-only.

Keys in the viewer: `f12` goes to the definition, `shift-f12` lists the references, `cmd-p` goes to a file, `cmd-shift-f` searches in all files, `ctrl--` goes back one place, and then to the pull request.

- Cmd-click a file path in a terminal whose session works on a pull request. The viewer shows the version of the pull request, also when the branch is not on this machine. Herdr does this when the pull request changes the file, or when the file is not on this disk. The session works on the last pull request whose URL you put in a message to the agent.
- Herdr finds your clone from the folders of your terminals, or you choose it one time. The viewer does not change your files, your branches or `HEAD`. When the commit is not in the clone, it fetches only the objects.
- With no clone, the files come from GitHub, and only the changed files are in the list.
- Definition and References use `git grep`. They know the names in `.go`, `.ts` and `.tsx` files.
- Colours stop at 64 KiB for Go and JSON, and at 32 KiB for other languages. A larger file shows as plain text.

To run the tests of the viewer:

```sh
cd herdr-app/mods/viewer && for t in paths search source link main; do node $t.test.mjs; done
```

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

1. Delete `mods/briefing`, `mods/pane-id`, `mods/spaces-id`, `mods/pr`, `mods/pr-menu`, `mods/session`, `mods/queue` and `mods/viewer` in `~/.config/herdr-app`.
2. Switch to the layout `main` with `cmd-shift-l`, then delete `layouts/main-id.json`.
3. Remove the `cmd-shift-b`, `cmd-shift-r`, `cmd-shift-e` and `cmd-shift-o` lines and the section `mod:viewer` from `keys.json`.
4. Remove the two hooks with `briefing/brief.py` and the two hooks with `pr/link.py` from `~/.claude/settings.json`.
5. Delete `hc`, `hc-address`, `hc-team`, `herdr-app` and `herdr-mod` in `~/.agents/skills` and in `~/.claude/skills`.
6. Delete `engineer.md`, `reviewer.md` and `verifier.md` in `~/.config/herdr-core/templates`.
7. Remove each worktree that you kept, with `git worktree remove <folder>` in its clone. Then delete `~/.config/herdr-app/reviews`.
