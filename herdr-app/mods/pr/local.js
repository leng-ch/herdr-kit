// The changes of a branch from git alone, for a branch that has no pull request.
// createLocal(run) takes the function that runs a program, as createGithub does.
// run(command, args, { cwd, on }) resolves { code, stdout, stderr }.

const LOG_FORMAT = "%h%x09%an%x09%aI%x09%s";
const BASE_CANDIDATES = ["origin/main", "origin/master", "main", "master"];
const SHOW_NEW_FILES = 'for f; do git diff --no-color --no-ext-diff --no-index -- /dev/null "$f"; done';
export const MAX_COMMITS = 100;
export const MAX_NEW_FILES = 200;

const firstLine = (text) => String(text ?? "").trim().split("\n")[0];

// The answer of "git status --porcelain -z": a renamed entry has its old path as the next field.
export function parseStatus(text) {
  const fields = String(text ?? "").split("\0"), untracked = [];
  let changed = 0;
  for (let index = 0; index < fields.length; index++) {
    const field = fields[index];
    if (field.length < 4) continue;
    const state = field.slice(0, 2);
    changed++;
    if (state === "??") untracked.push(field.slice(3));
    else if (/[RC]/.test(state)) index++;
  }
  return { changed, untracked };
}

export function parseLog(text) {
  return String(text ?? "").split("\n").filter(Boolean).map((line) => {
    const [sha, author, at, ...subject] = line.split("\t");
    return { sha, author, at, subject: subject.join("\t") };
  });
}

export function createLocal(run) {
  const call = async (command, args, options) => {
    try {
      return await run(command, args, options);
    } catch (error) {
      return { code: -1, stdout: "", stderr: String(error?.message ?? error) };
    }
  };
  const git = (args, options) => call("git", args, options);

  async function parentOf(branch, options) {
    const head = await git(["symbolic-ref", "--short", "-q", "refs/remotes/origin/HEAD"], options);
    const named = head.code === 0 ? head.stdout.trim() : "";
    if (named && named !== branch) return named;
    const refs = await git(["for-each-ref", "--format=%(refname:short)", "refs/remotes/origin/main", "refs/remotes/origin/master", "refs/heads/main", "refs/heads/master"], options);
    const found = new Set(refs.stdout.split("\n").map((ref) => ref.trim()));
    return BASE_CANDIDATES.find((ref) => found.has(ref) && ref !== branch) ?? null;
  }

  return {
    // The text of one file of the folder. top is the folder of the repository.
    async file(top, path, on) {
      const result = await call("cat", ["--", path], { cwd: top, on });
      return result.code === 0 ? { ok: true, text: result.stdout } : { ok: false, message: firstLine(result.stderr) || "The file is not readable." };
    },

    async load(cwd, on) {
      const where = await git(["rev-parse", "--show-toplevel", "--abbrev-ref", "HEAD"], { cwd, on });
      if (where.code !== 0) return { ok: false, reason: /not a git repository/i.test(where.stderr) ? "no-git" : "error", message: firstLine(where.stderr) || "git ended with code " + where.code };
      const [top, branch] = where.stdout.trim().split("\n");
      const options = { cwd: top, on };
      const parent = await parentOf(branch, options);
      const fork = parent ? await git(["merge-base", "HEAD", parent], options) : null;
      const from = fork?.code === 0 && fork.stdout.trim() ? fork.stdout.trim() : "HEAD";
      const [diff, status, log] = await Promise.all([
        git(["diff", "--no-color", "--no-ext-diff", "-M", from], options),
        git(["--no-optional-locks", "status", "--porcelain", "-z", "-uall"], options),
        from === "HEAD" ? null : git(["log", "--format=" + LOG_FORMAT, "-n", String(MAX_COMMITS + 1), from + "..HEAD"], options),
      ]);
      if (diff.code !== 0) return { ok: false, reason: "error", message: firstLine(diff.stderr) || "git diff ended with code " + diff.code };
      const { changed, untracked } = parseStatus(status.code === 0 ? status.stdout : "");
      const shown = untracked.slice(0, MAX_NEW_FILES);
      const added = shown.length ? await call("sh", ["-c", SHOW_NEW_FILES, "sh", ...shown], options) : null;
      const commits = parseLog(log?.code === 0 ? log.stdout : "");
      return {
        ok: true,
        diff: diff.stdout + (added && added.code >= 0 ? added.stdout : ""),
        local: {
          cwd: top, branch, base: from === "HEAD" ? null : parent,
          commits: commits.slice(0, MAX_COMMITS), moreCommits: commits.length > MAX_COMMITS,
          changed, untracked: untracked.length, hiddenNew: untracked.length - shown.length,
        },
      };
    },
  };
}
