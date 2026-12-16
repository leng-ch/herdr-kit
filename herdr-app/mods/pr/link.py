#!/usr/bin/env python3
"""Remembers which pull request a Claude Code session works on: the last one that the person
gave as a URL. The pull request pane (cmd-shift-r) shows that one, whatever the folder is.

  link.py prompt                Claude Code UserPromptSubmit hook: saves the URL of the message.
  link.py start                 Claude Code SessionStart hook: the link of a session that ended
                                goes, and the one of a resumed session comes back.
  link.py backfill [terminal…]  the sessions that already run, from their transcripts.

Links go to ~/.config/herdr-app/pr-links/<terminal>.json. Nothing here reads or writes GitHub.
What a hook prints is added to the context of the session.
"""
import json
import os
import re
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "briefing"))
import brief  # noqa: E402

OUT = os.path.join(os.path.dirname(brief.OUT), "pr-links")
URL = re.compile(r"https?://([\w.-]+)/([\w.-]+)/([\w.-]+)/pull/(\d+)")
SUMMARY = "This session is being continued from a previous conversation"


def link_in(text):
    """The first pull request in a message of the person, or None."""
    if not text or brief.NOISE.match(text) or text.startswith(SUMMARY):
        return None
    found = URL.search(text)
    return found and {"host": found[1].lower(), "owner": found[2], "name": found[3], "number": int(found[4])}


def link_of(transcript):
    """The link of the last message that has one."""
    try:
        prompts = brief.read_transcript(transcript)[0]
    except (OSError, TypeError):
        return None
    return next((link for link in map(link_in, reversed(prompts)) if link), None)


def path_of(terminal):
    return os.path.join(OUT, f"{terminal}.json")


def read(terminal):
    try:
        with open(path_of(terminal), encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return None


def save(terminal, link, session):
    os.makedirs(OUT, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=OUT, suffix=".tmp")
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump({**link, "session": session}, f)
    os.replace(tmp, path_of(terminal))


def remove(terminal):
    try:
        os.remove(path_of(terminal))
    except OSError:
        pass


def note(link):
    repo = ("" if link["host"] == "github.com" else link["host"] + "/") + f"{link['owner']}/{link['name']}"
    number = link["number"]
    return (f"The Herdr pull request pane of this session now shows {repo}#{number}. "
            f"The files in the current folder can be another version than this pull request. "
            f"To read its code, use gh: `gh pr view {number} -R {repo}`, `gh pr diff {number} -R {repo}`, and "
            f"`gh api` on repos/{link['owner']}/{link['name']}/contents/<path>?ref=refs/pull/{number}/head for a full file. "
            "Do not check it out or make a worktree for it, unless the person asks for that or the task needs to run or change the code.")


def event_of():
    """(terminal, event) for a hook of the session in front of the terminal, else None. An agent can
    start another claude in the same terminal: the messages of that one are not from the person."""
    terminal = os.environ.get("HC_TERMINAL_ID")
    if not terminal or os.environ.get(brief.GUARD):
        return None
    try:
        event = json.load(sys.stdin)
    except ValueError:
        return None
    if event.get("source") != "clear":
        try:
            front = brief.transcript_of(terminal)
        except (OSError, ValueError):
            front = None
        if front and os.path.basename(front) != f"{event.get('session_id')}.jsonl":
            return None
    return terminal, event


def prompt():
    got = event_of()
    link = got and link_in(got[1].get("prompt"))
    if link:
        save(got[0], link, got[1].get("session_id"))
        print(note(link))


def start():
    got = event_of()
    if not got:
        return
    terminal, event = got
    session = event.get("session_id")
    link = read(terminal)
    if event.get("source") == "clear" or (link and link.get("session") != session):
        remove(terminal)
        link = None
    if event.get("source") == "resume" and not link:
        link = link_of(event.get("transcript_path"))
        if link:
            save(terminal, link, session)
    # After a compaction, the note of the prompt hook can be gone.
    if link and event.get("source") in ("resume", "compact"):
        print(note(link))


def backfill(only):
    listed = json.loads(subprocess.run(["hc", "ls"], capture_output=True, text=True).stdout)["terminals"]
    for terminal in listed:
        address = terminal["address"]
        if terminal.get("state") != "live" or "/" in address or (only and address not in only):
            continue
        transcript = brief.transcript_of(address)
        link = transcript and link_of(transcript)
        if link:
            save(address, link, os.path.basename(transcript)[: -len(".jsonl")])
        print(f"{address}: " + (f"{link['owner']}/{link['name']}#{link['number']}" if link else "no pull request URL"))


if __name__ == "__main__":
    mode = sys.argv[1] if len(sys.argv) > 1 else ""
    if mode == "prompt":
        prompt()
    elif mode == "start":
        start()
    elif mode == "backfill":
        backfill(set(sys.argv[2:]))
    else:
        sys.exit(__doc__)
