---
name: herdr-app
description: "Change what the user sees in the Herdr desktop app window with the herdr-app CLI: spaces, tabs, panes, splits, focus, zoom, layout switch, a screenshot of the window. Use when the user asks to open, show, split, move, focus, rename or close a space, tab or pane, to show an agent in a pane, or to take a picture of the Herdr window. Requires HC_TERMINAL_ID. To start or message agents use the hc skill. To edit a layout, keys, settings or a mod use the herdr-mod skill."
---

# herdr-app: the window of the user

`herdr-app` controls the window. `hc` runs the terminals. A terminal address
(`t7`) is not a pane ID (`p39ee...`).

## 1. Preflight (sandbox off: the CLI needs its socket)

```sh
test -n "$HC_TERMINAL_ID" || echo NOT_IN_HC; herdr-app status
```

`NOT_IN_HC` or no reply from `status`: tell the user. Stop. Never start a
bare `herdr-app` to inspect it: that opens or raises the window.

## 2. Read the manual first

```sh
herdr-app --skill
```

Read it one time per session, before the first `herdr-app do`. Then:

```sh
herdr-app ls          # spaces > tabs > terminals, with pane IDs
herdr-app commands    # each command with its arguments
```

## 3. The rules that agents break most

- New spaces and tabs show immediately. Create one only when the user asks.
  Use `--focus false` for a space that the user will look at later.
- Give each new space and tab an explicit name.
- Take IDs from `herdr-app ls`. Do not act on the focused pane by guess.
- Supply all required arguments. A command from an agent never opens a dialog.
- A reply with IDs means that the terminal exists, not that its program
  started. Confirm with `herdr-app status` and `herdr-app ls`.
- To close a pane, tab or space ends its terminals. Close only what you
  created, or what the user named.
- Do not stop, signal or restart the app or the core.
- To show a child that you started with `hc run`, give it a pane with
  `terminal.keep`, `--place right` or `down`.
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
- To check a visual result: `herdr-app shot <file.png>`, then look at the picture.
