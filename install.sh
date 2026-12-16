#!/usr/bin/env bash
# Installs herdr-kit into the Herdr desktop app on this machine.
# Safe to run again: it backs up every file it replaces and adds each setting once.
set -euo pipefail

KIT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
CLAUDE="${CLAUDE_HOME:-$HOME/.claude}"
AGENTS="${AGENTS_HOME:-$HOME/.agents}"
CORE="${HERDR_CORE_HOME:-$HOME/.config/herdr-core}"
BACKUP="$APP/backup-herdr-kit-$(date +%Y%m%d-%H%M%S)"

command -v python3 >/dev/null || { echo "python3 is required." >&2; exit 1; }
[ -d "$APP" ] || { echo "No Herdr app folder at $APP. Start Herdr one time, then run this script again." >&2; exit 1; }

keep() { # keep <path>: copy an existing file or folder into the backup
  [ -e "$1" ] || return 0
  mkdir -p "$BACKUP/$(dirname "${1#"$APP"/}")"
  cp -R "$1" "$BACKUP/${1#"$APP"/}"
}

echo "Mods"
for mod in "$KIT"/herdr-app/mods/*/; do
  name="$(basename "$mod")"
  keep "$APP/mods/$name"
  mkdir -p "$APP/mods/$name"
  # mod.json goes first: Herdr docks a new mod folder that has no mod.json into the layout.
  cp "$mod/mod.json" "$APP/mods/$name/mod.json"
  cp -R "$mod"/. "$APP/mods/$name/"
  echo "  $name"
done
mkdir -p "$APP/briefs"

echo "Layout"
keep "$APP/layouts/main-id.json"
mkdir -p "$APP/layouts"
cp "$KIT/herdr-app/layouts/main-id.json" "$APP/layouts/main-id.json"

echo "Keys and settings"
keep "$APP/keys.json"
keep "$APP/settings.json"
python3 - "$KIT/herdr-app" "$APP" <<'PY'
import json, os, sys
kit, app = sys.argv[1], sys.argv[2]

def load(path):
    try:
        with open(path) as f:
            return json.load(f)
    except FileNotFoundError:
        return {}

def save(path, data):
    with open(path + ".tmp", "w") as f:
        json.dump(data, f, indent=2, ensure_ascii=False)
        f.write("\n")
    os.replace(path + ".tmp", path)

# The kit wins key by key; anything this machine has and the kit does not stays.
keys, mine = load(f"{app}/keys.json"), load(f"{kit}/keys.json")
for section, bindings in mine.items():
    keys.setdefault(section, {}).update(bindings)
save(f"{app}/keys.json", keys)

settings = load(f"{app}/settings.json")
settings.update(load(f"{kit}/settings.json"))
save(f"{app}/settings.json", settings)
PY

echo "Skills"
mkdir -p "$AGENTS/skills"
for skill in "$KIT"/skills/*/; do
  name="$(basename "$skill")"
  rm -rf "$AGENTS/skills/$name"
  cp -R "$skill" "$AGENTS/skills/$name"
  if [ -d "$CLAUDE" ]; then
    mkdir -p "$CLAUDE/skills"
    if [ -L "$CLAUDE/skills/$name" ] || [ ! -e "$CLAUDE/skills/$name" ]; then
      ln -sfn "$AGENTS/skills/$name" "$CLAUDE/skills/$name"
    else
      echo "  $name: $CLAUDE/skills/$name is not a link. The script did not replace it." >&2
    fi
  fi
  echo "  $name"
done

echo "Templates for hc"
mkdir -p "$CORE/templates"
for template in "$KIT"/templates/*.md; do
  name="$(basename "$template")"
  target="$CORE/templates/$name"
  if [ -e "$target" ] && ! cmp -s "$template" "$target"; then
    mkdir -p "$BACKUP/templates"
    cp "$target" "$BACKUP/templates/$name"
  fi
  cp "$template" "$target"
  echo "  ${name%.md}"
done

echo "Claude Code hooks"
mkdir -p "$CLAUDE"
python3 - "$CLAUDE/settings.json" <<'PY'
import json, os, shutil, sys, time
path = sys.argv[1]
mods = '"${HERDR_APP_HOME:-$HOME/.config/herdr-app}/mods/'
wanted = [("Stop", "briefing/brief.py", "hook"), ("SessionStart", "briefing/brief.py", "reset"),
          ("UserPromptSubmit", "pr/link.py", "prompt"), ("SessionStart", "pr/link.py", "start")]
try:
    with open(path) as f:
        settings = json.load(f)
except FileNotFoundError:
    settings = {}
hooks = settings.setdefault("hooks", {})
added = []
for event, script, mode in wanted:
    entries = hooks.setdefault(event, [])
    if any(script in h.get("command", "") for entry in entries for h in entry.get("hooks", [])):
        continue
    command = f'[ -n "$HC_TERMINAL_ID" ] && python3 {mods}{script}" {mode} || true'
    entries.append({"hooks": [{"type": "command", "timeout": 5, "command": command}]})
    added.append(f"{event} ({script})")
if not added:
    print("  already there")
else:
    if os.path.exists(path):
        shutil.copy(path, f"{path}.before-herdr-kit-{time.strftime('%Y%m%d-%H%M%S')}")
    with open(path + ".tmp", "w") as f:
        json.dump(settings, f, indent=2, ensure_ascii=False)
        f.write("\n")
    os.replace(path + ".tmp", path)
    print("  added: " + ", ".join(added))
PY

if command -v herdr-app >/dev/null && herdr-app status >/dev/null 2>&1; then
  herdr-app do layout.switch --name main-id >/dev/null && echo "Layout main-id is now shown."
else
  echo "Herdr is not open. Open it, then choose the layout main-id with cmd-shift-l."
fi

for tool in claude hc; do
  command -v "$tool" >/dev/null || echo "Warning: '$tool' is not on PATH. The summaries need it."
done
[ -d "$BACKUP" ] && echo "Replaced files are in $BACKUP"
command -v gh >/dev/null || echo "Warning: 'gh' is not on PATH. The pull request pane needs it."
echo "Done. Press cmd-shift-b in Herdr to open the Briefing board, cmd-shift-r for the pull request pane, and cmd-shift-e for the Session panel."
