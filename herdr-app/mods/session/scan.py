#!/usr/bin/env python3
"""What one Claude Code session made, read from its transcript. For mods/session.

  scan.py <transcript.jsonl> [size]

Prints one JSON object. With size equal to the size of the transcript now, prints
{"same": true}: nothing was written since the last scan.

  files  each file that the session wrote or edited with a file tool, newest first:
         {path, tool, count, new, title, at, exists, repo, modified}. new says that the
         session made the file (false: it edited a file that was there). title is the
         first heading of a file outside a repository, or null. modified is the time that the
         file last changed, in seconds since 1970, and gives the order. repo is the top folder of the git
         repository that the file is in, or null: a handoff, a plan, a scratch file.
  tasks  each background task (a command or an agent that the session started and did
         not wait for), newest first: {id, label, status, output, at}. status is
         "running" until the transcript has the notification that says how it ended.

A file that a shell command made is not in files: the transcript does not name it.
"""
import json
import os
import re
import subprocess
import sys
import time
from datetime import datetime

FILE_TOOLS = {"Write": "file_path", "Edit": "file_path", "MultiEdit": "file_path", "NotebookEdit": "notebook_path"}
MAX_FILES = 400
MAX_TASKS = 100
STALE = 6 * 3600
TASK_ID = re.compile(r"([A-Za-z0-9_-]+)\.output")
PATH_END = re.compile(r"[\s\"'<>\\]")
AGENT = re.compile(r'\s*:\s*"([A-Za-z0-9_-]+)"\s*,\s*"description"\s*:\s*"((?:[^"\\\\]|\\\\.){0,300})"')
STATUS = re.compile(r"<status>\s*([a-z_]+)")
SUMMARY = re.compile(r"<summary>(.*?)</summary>", re.S)


def stamp(at):
    """Seconds since 1970 of a transcript timestamp, 0 when it is not one."""
    try:
        return datetime.fromisoformat(str(at).replace("Z", "+00:00")).timestamp()
    except ValueError:
        return 0


def strings(value):
    """Every string in a JSON value."""
    if isinstance(value, str):
        yield value
    elif isinstance(value, dict):
        for item in value.values():
            yield from strings(item)
    elif isinstance(value, list):
        for item in value:
            yield from strings(item)


# The three finders look only near each marker: a transcript holds pictures as long
# strings of text, and a pattern that reads all of such a string is slow.
def outputs(text):
    """(path, id) of each .../tasks/<id>.output in text."""
    at = text.find("/tasks/")
    while at != -1:
        found = TASK_ID.match(text, at + 7)
        if found:
            start = at
            while start > 0 and at - start < 400 and not PATH_END.match(text[start - 1]):
                start -= 1
            if text[start] == "/":
                yield text[start:found.end()], found.group(1)
        at = text.find("/tasks/", at + 7)


def notices(text):
    """(id, body) of each task notification in text."""
    at = text.find("<task-id>")
    while at != -1:
        end = text.find("</task-id>", at, at + 120)
        if end != -1:
            stop = text.find("</task-notification>", end, end + 4000)
            yield text[at + 9:end].strip(), text[end:stop if stop != -1 else end + 4000]
        at = text.find("<task-id>", at + 9)


def agents(text):
    """(id, description) of each agent that text says was started."""
    at = text.find('"agentId"')
    while at != -1:
        found = AGENT.match(text, at + 9)
        if found:
            yield found.group(1), found.group(2)
        at = text.find('"agentId"', at + 9)


def one_line(text, limit=120):
    text = " ".join(str(text).split())
    return text if len(text) <= limit else text[: limit - 1] + "…"


def read(path):
    files, tasks, commands = {}, {}, {}
    # The folder of the tasks of this session has its ID: a path of another session, in
    # text that this session only read, is not a task of this session.
    session = os.path.splitext(os.path.basename(path))[0]

    def task(task_id, at):
        return tasks.setdefault(task_id, {"id": task_id, "label": "", "status": "running", "output": None, "at": at})

    with open(path, encoding="utf-8", errors="replace") as lines:
        for line in lines:
            wanted = '"tool_use"' in line or "/tasks/" in line or "task-id" in line or "backgroundTaskId" in line or "agentId" in line or '"filePath"' in line
            if not wanted or '"type":"api-request-blob"' in line[:400] or '"type": "api-request-blob"' in line[:400]:
                continue
            try:
                row = json.loads(line)
            except ValueError:
                continue
            if not isinstance(row, dict) or row.get("type") == "api-request-blob":
                continue
            at = row.get("timestamp") or ""
            message = row.get("message") if isinstance(row.get("message"), dict) else {}
            content = message.get("content") if isinstance(message.get("content"), list) else []
            for block in content:
                if not isinstance(block, dict) or block.get("type") != "tool_use":
                    continue
                given = block.get("input") if isinstance(block.get("input"), dict) else {}
                name = block.get("name")
                target = given.get(FILE_TOOLS.get(name, ""))
                if isinstance(target, str) and os.path.isabs(target):
                    seen = files.pop(target, None) or {"path": target, "tool": name, "count": 0, "new": name == "Write"}
                    seen["count"] += 1
                    seen["at"] = at
                    files[target] = seen  # The newest is last.
                label = given.get("description") or given.get("command") or given.get("prompt")
                if label and block.get("id"):
                    commands[block["id"]] = one_line(label)
            result = row.get("toolUseResult")
            # The first write of a file says if the file was there before: "create" or "update".
            if isinstance(result, dict) and isinstance(result.get("filePath"), str) and result.get("type") in ("create", "update"):
                seen = files.get(result["filePath"])
                if seen and seen["count"] == 1:
                    seen["new"] = result["type"] == "create"
            if isinstance(result, dict):
                task_id = result.get("backgroundTaskId") or (result.get("agentId") if result.get("isAsync") else None)
                if isinstance(task_id, str) and TASK_ID.fullmatch(task_id + ".output"):
                    entry = task(task_id, at)
                    use = next((b.get("tool_use_id") for b in content if isinstance(b, dict) and b.get("type") == "tool_result"), None)
                    entry["label"] = entry["label"] or one_line(result.get("description") or commands.get(use) or "")
                    if isinstance(result.get("outputFile"), str):
                        entry["output"] = result["outputFile"]
            if "/tasks/" not in line and "task-id" not in line:
                continue
            for text in strings(row):
                for output, task_id in outputs(text):
                    if "/" + session + "/tasks/" in output:
                        task(task_id, at)["output"] = output
                for task_id, body in notices(text):
                    entry = tasks.get(task_id)
                    if not entry:
                        continue
                    status = STATUS.search(body)
                    if status:
                        entry["status"] = status.group(1)
                    summary = SUMMARY.search(body)
                    if summary and not entry["label"]:
                        entry["label"] = one_line(summary.group(1))
                for task_id, label in agents(text):  # An agent that a script started.
                    entry = tasks.get(task_id)
                    if entry and not entry["label"]:
                        entry["label"] = one_line(label)
    return list(files.values())[::-1][:MAX_FILES], list(tasks.values())[::-1][:MAX_TASKS]


def title_of(path):
    """The title that a text file gives itself: its first Markdown heading, or the
    <title> or first <h1> of a page. None when it has none."""
    kind = os.path.splitext(path)[1].lower()
    if kind not in (".md", ".markdown", ".txt", ".html", ".htm"):
        return None
    try:
        with open(path, encoding="utf-8", errors="replace") as source:
            head = source.read(8192)
    except OSError:
        return None
    if kind in (".html", ".htm"):
        found = re.search(r"<title[^>]*>(.*?)</title>", head, re.S | re.I) or re.search(r"<h1[^>]*>(.*?)</h1>", head, re.S | re.I)
        text = re.sub(r"<[^>]+>", "", found.group(1)) if found else ""
    else:
        found = re.search(r"^#{1,3}[ \t]+(.+?)[ \t#]*$", head, re.M)
        text = found.group(1) if found else ""
    text = one_line(text, 100)
    return text or None


def repos(paths):
    """path -> the top folder of its git repository, or None. One git call for each folder."""
    tops, known = {}, {}
    for path in paths:
        folder = os.path.dirname(path)
        while folder and not os.path.isdir(folder) and os.path.dirname(folder) != folder:
            folder = os.path.dirname(folder)
        if folder not in known:
            hit = next((top for top in set(known.values()) if top and (folder == top or folder.startswith(top + os.sep))), None)
            if hit is None:
                try:
                    out = subprocess.run(["git", "-C", folder, "rev-parse", "--show-toplevel"], capture_output=True, text=True, timeout=5)
                    hit = out.stdout.strip() if out.returncode == 0 and out.stdout.strip() else None
                except (OSError, subprocess.SubprocessError):
                    hit = None
                if hit and not (folder == hit or folder.startswith(hit + os.sep)):
                    hit = os.path.realpath(hit) if os.path.realpath(folder).startswith(os.path.realpath(hit)) else hit
            known[folder] = hit
        tops[path] = known[folder]
    return tops


def scan(path, size=None):
    now = os.path.getsize(path)
    if size is not None and size == now:
        return {"same": True}
    files, tasks = read(path)
    tops = repos([entry["path"] for entry in files])
    for entry in files:
        entry["exists"] = os.path.exists(entry["path"])
        entry["repo"] = tops[entry["path"]]
        entry["title"] = title_of(entry["path"]) if entry["exists"] and not entry["repo"] else None
        # When the file last changed: on disk, else (a deleted file) in the transcript.
        try:
            entry["modified"] = os.path.getmtime(entry["path"])
        except OSError:
            entry["modified"] = stamp(entry["at"])
    files.sort(key=lambda entry: entry["modified"], reverse=True)
    for entry in tasks:
        entry["label"] = entry["label"] or "Background task " + entry["id"]
        if entry["output"] and not os.path.exists(entry["output"]):
            entry["output"] = None
        # No notification says how it ended. After STALE seconds with no new output, it
        # is not shown as running: a session that was closed tells nothing more.
        if entry["status"] == "running":
            last = os.path.getmtime(entry["output"]) if entry["output"] else stamp(entry["at"])
            if time.time() - max(last, stamp(entry["at"])) > STALE:
                entry["status"] = "unknown"
    return {"size": now, "files": files, "tasks": tasks}


if __name__ == "__main__":
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    try:
        print(json.dumps(scan(sys.argv[1], int(sys.argv[2]) if len(sys.argv) > 2 and sys.argv[2].isdigit() else None)))
    except OSError as error:
        print(json.dumps({"error": str(error)}))
