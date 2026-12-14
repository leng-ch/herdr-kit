#!/usr/bin/env python3
"""Run: python3 ~/.config/herdr-app/mods/session/scan.test.py"""
import importlib.util
import json
import os
import subprocess
import tempfile
import time

here = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location("scan", os.path.join(here, "scan.py"))
scan = importlib.util.module_from_spec(spec)
spec.loader.exec_module(scan)

with tempfile.TemporaryDirectory() as tmp:
    tmp = os.path.realpath(tmp)
    repo = os.path.join(tmp, "repo")
    os.makedirs(os.path.join(repo, "pkg"))
    subprocess.run(["git", "init", "-q", repo], check=True)
    session = "11111111-2222-3333-4444-555555555555"
    tasks = os.path.join(tmp, "claude-1", "-proj", session, "tasks")
    os.makedirs(tasks)
    code = os.path.join(repo, "pkg", "a.go")
    handoff = os.path.join(tmp, "handoff one.md")
    plan = os.path.join(tmp, "plan.md")
    gone = os.path.join(tmp, "no-such-folder", "x.txt")
    page, legacy = os.path.join(tmp, "page.html"), os.path.join(repo, "pkg", "legacy.go")
    texts = {plan: "no heading here\n", handoff: "intro line\n\n## Handoff: the *retry* queue ##\n# Later\n", code: "# not a title: code has none\n", page: "<html><head><title> The <b>status</b>\n page </title></head>", legacy: "x"}
    for age, path in enumerate((plan, handoff, code, page, legacy)):  # On disk, plan is the newest.
        open(path, "w").write(texts[path])
        os.utime(path, (time.time() - 100 * age,) * 2)
    done, live, old = (os.path.join(tasks, name + ".output") for name in ("bdone1", "blive2", "bold33"))
    for path in (done, live, old):
        open(path, "w").write("out")
    os.utime(old, (time.time() - 8 * 3600,) * 2)
    now = time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime())
    long_ago = "2020-01-01T00:00:00.000Z"

    def use(tool, given, at=now, use_id="u1"):
        return {"type": "assistant", "timestamp": at, "message": {"content": [{"type": "tool_use", "id": use_id, "name": tool, "input": given}]}}

    def result(use_id, value, at=now):
        return {"type": "user", "timestamp": at, "toolUseResult": value, "message": {"content": [{"type": "tool_result", "tool_use_id": use_id, "content": "x"}]}}

    notice = "<task-notification>\n<task-id>%s</task-id>\n<output-file>%s</output-file>\n<status>%s</status>\n<summary>%s</summary>\n</task-notification>"
    other = os.path.join(tmp, "claude-1", "-proj", "another-session", "tasks", "bother.output")
    rows = [
        use("Write", {"file_path": handoff, "content": "x"}),
        use("Write", {"file_path": code, "content": "x"}),
        use("Edit", {"file_path": code, "old_string": "x", "new_string": "y"}),
        use("Write", {"file_path": plan}),
        use("Write", {"file_path": gone}),
        use("Write", {"file_path": "relative.txt"}),
        use("Read", {"file_path": os.path.join(tmp, "only-read.txt")}),
        use("Edit", {"file_path": handoff}),  # The newest in the transcript.
        use("Write", {"file_path": page}, use_id="w1"),
        {"type": "user", "timestamp": now, "toolUseResult": {"type": "update", "filePath": page}, "message": {"content": [{"type": "tool_result", "tool_use_id": "w1", "content": "ok"}]}},
        use("Edit", {"file_path": legacy, "old_string": "x", "new_string": "y"}),
        use("Bash", {"command": "sleep 100", "run_in_background": True}, use_id="b1"),
        result("b1", {"backgroundTaskId": "bdone1"}),
        {"type": "queue-operation", "timestamp": now, "content": "moved to the background as task bdone1, writing to " + done},
        {"type": "queue-operation", "timestamp": now, "content": notice % ("bdone1", done, "completed", "Background command sleep 100 completed")},
        use("Bash", {"command": "npm run dev", "description": "Start the dev server", "run_in_background": True}, use_id="b2"),
        result("b2", {"backgroundTaskId": "blive2"}),
        {"type": "user", "timestamp": now, "message": {"content": [{"type": "tool_result", "tool_use_id": "b2", "content": "output in " + live}]}},
        result("a1", {"isAsync": True, "agentId": "bold33", "description": "Review the diff", "outputFile": old}, at=long_ago),
        # Text that this session only read: a task of another session, and words that look like a notification.
        {"type": "user", "timestamp": now, "message": {"content": [{"type": "tool_result", "tool_use_id": "r", "content": "see " + other + " and <task-id>bfake9</task-id><status>failed</status>"}]}},
        {"type": "api-request-blob", "message": {"content": [{"type": "tool_use", "name": "Write", "input": {"file_path": os.path.join(tmp, "from-blob.txt")}}]}},
    ]
    transcript = os.path.join(tmp, session + ".jsonl")
    with open(transcript, "w") as out:
        out.write("not json\n")
        for row in rows:
            out.write(json.dumps(row) + "\n")
        out.write(json.dumps({"type": "user", "message": {"content": [{"type": "image", "data": "/9j/" * 200000}]}}) + "\n")

    start = time.time()
    found = scan.scan(transcript)
    assert time.time() - start < 5, "a long picture does not make the scan slow"
    files = found["files"]
    # The order is the time on disk, not the order of the transcript (there, handoff is the newest).
    # gone is not on disk: its time is the time of its row in the transcript (now, cut to the second).
    assert [entry["path"] for entry in files] == [plan, gone, handoff, code, page, legacy], [entry["path"] for entry in files]
    assert files[0]["modified"] == os.path.getmtime(plan) and abs(files[1]["modified"] - time.time()) < 5
    by = {entry["path"]: entry for entry in files}
    assert by[handoff] == {"path": handoff, "tool": "Write", "count": 2, "new": True, "at": now, "exists": True, "repo": None, "title": "Handoff: the *retry* queue", "modified": os.path.getmtime(handoff)}, by[handoff]
    assert by[plan]["title"] is None and by[gone]["title"] is None and by[code]["title"] is None, "no heading, no file, or a file of a repository: no title"
    assert by[page]["title"] == "The status page", by[page]["title"]
    assert by[page]["new"] is False, "a Write that the tool reports as an update is not a new file"
    assert by[code]["new"] is True and by[legacy]["new"] is False, "a file first written is new; a file first edited was there"
    assert by[code]["repo"] == repo and by[code]["count"] == 2 and by[code]["tool"] == "Write"
    assert by[gone]["exists"] is False and by[gone]["repo"] is None
    tasks_found = {entry["id"]: entry for entry in found["tasks"]}
    assert sorted(tasks_found) == ["bdone1", "blive2", "bold33"], sorted(tasks_found)
    assert tasks_found["bdone1"] == {"id": "bdone1", "label": "sleep 100", "status": "completed", "output": done, "at": now}, tasks_found["bdone1"]
    assert tasks_found["blive2"]["status"] == "running" and tasks_found["blive2"]["label"] == "Start the dev server" and tasks_found["blive2"]["output"] == live
    assert tasks_found["bold33"]["status"] == "unknown" and tasks_found["bold33"]["label"] == "Review the diff", tasks_found["bold33"]
    assert scan.scan(transcript, found["size"]) == {"same": True}
    assert "files" in scan.scan(transcript, found["size"] - 1)
    out = subprocess.run(["python3", os.path.join(here, "scan.py"), os.path.join(tmp, "none.jsonl")], capture_output=True, text=True)
    assert "error" in json.loads(out.stdout), out.stdout
print("scan: ok")
