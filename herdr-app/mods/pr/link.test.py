"""Run: python3 ~/.config/herdr-app/mods/pr/link.test.py
Runs the hooks of link.py as Claude Code does, with a temporary home and a stand-in for hc."""
import json
import os
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
PR = "https://github.com/acme/shop/pull/30880"

with tempfile.TemporaryDirectory() as home:
    app, bin_dir = os.path.join(home, "app"), os.path.join(home, "bin")
    for folder in (app, bin_dir, f"{home}/.claude/sessions", f"{home}/.claude/projects/x"):
        os.makedirs(folder)
    with open(f"{bin_dir}/hc", "w") as f:
        f.write('#!/bin/sh\n[ "$1" = get ] && echo \'{"foreground":{"pid":42}}\' && exit\necho \'{"terminals":[{"address":"t1","state":"live"}]}\'\n')
    os.chmod(f"{bin_dir}/hc", 0o755)
    env = {**os.environ, "HOME": home, "HERDR_APP_HOME": app, "HC_TERMINAL_ID": "t1", "PATH": bin_dir + os.pathsep + os.environ["PATH"]}
    env.pop("HERDR_BRIEFING_CHILD", None)

    def front(session, *messages):
        path = f"{home}/.claude/projects/x/{session}.jsonl"
        with open(path, "w") as f:
            for text in messages:
                f.write(json.dumps({"type": "user", "sessionId": session, "message": {"content": text}}) + "\n")
        with open(f"{home}/.claude/sessions/42.json", "w") as f:
            json.dump({"sessionId": session}, f)
        return path

    def call(mode, event=None, **more):
        got = subprocess.run([sys.executable, f"{HERE}/link.py", mode], input=json.dumps(event or {}), capture_output=True, text=True, env={**env, **more})
        assert got.returncode == 0, got.stderr
        return got.stdout

    def shown():
        try:
            with open(f"{app}/pr-links/t1.json") as f:
                return json.load(f)["number"]
        except OSError:
            return None

    path = front("a", "hello")
    say = lambda text, session="a", **more: call("prompt", {"prompt": text, "session_id": session}, **more)
    out = say(f"please help to review this PR `{PR}`")
    assert shown() == 30880 and "gh pr diff 30880 -R acme/shop" in out
    assert say("now fix the test") == "" and shown() == 30880, "a message with no URL keeps the link"
    assert say('<hc from="t7">see https://github.com/o/r/pull/1</hc>') == "" and shown() == 30880, "not from the person"
    assert say("https://github.com/o/r/pull/1", "nested") == "" and shown() == 30880, "a claude that the agent started"
    assert say("https://github.com/o/r/pull/1", HERDR_BRIEFING_CHILD="1") == "" and shown() == 30880
    assert say("https://github.com/o/r/pull/1", HC_TERMINAL_ID="") == "" and shown() == 30880
    say("/code-review https://github.com/o/r/pull/12/files#diff-1 on top of https://github.com/o/r/pull/3")
    assert shown() == 12, "the first one of the last message"

    start = lambda source, session="a": call("start", {"source": source, "session_id": session, "transcript_path": path})
    assert "o/r#12" in start("compact") and shown() == 12
    start("startup", "nested")
    assert shown() == 12
    start("clear", "b")
    assert shown() is None
    say(PR)
    path = front("c")
    assert start("startup", "c") == "" and shown() is None, "a new session in the same terminal"
    path = front("d", f"review {PR}", "This session is being continued from a previous conversation https://github.com/o/r/pull/5")
    assert "30880" in start("resume", "d") and shown() == 30880
    os.remove(f"{app}/pr-links/t1.json")
    assert "t1: acme/shop#30880" in call("backfill") and shown() == 30880
print("link: ok")
