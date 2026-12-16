// The search over the file list of a repository.

export const MAX_ROWS = 200;

const baseAt = (path) => path.lastIndexOf("/") + 1;

// The list with what each search needs. It is made one time for a list. Herdr runs this much
// slower than node (see MAX_PATHS of source.js), so there is no object for each path.
export function indexPaths(paths, changed) {
  const known = new Set(paths), all = [...known];
  return { all, low: all.map((path) => path.toLowerCase()), changed: new Set(changed.filter((path) => known.has(path))) };
}

// The files that have every word of the query in their path: changed files first, then a
// file name that starts with the query, a file name that has it, and any other path.
export function filterPaths({ all, low, changed }, query, limit = MAX_ROWS) {
  const row = (path) => ({ path, changed: changed.has(path) });
  const words = query.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 6); // Each word costs time.
  if (!words.length) return { rows: [...new Set([...changed, ...all.slice(0, limit)])].slice(0, limit).map(row), total: all.length };
  const last = words[words.length - 1], name = last.slice(baseAt(last)), groups = [[], [], [], [], [], []];
  let total = 0;
  next: for (let n = 0; n < all.length; n++) {
    const path = low[n];
    for (const word of words) if (!path.includes(word)) continue next;
    total++;
    const base = baseAt(path);
    const group = groups[(changed.has(all[n]) ? 0 : 3) + (path.startsWith(name, base) ? 0 : path.includes(name, base) ? 1 : 2)];
    if (group.length < limit) group.push(all[n]);
  }
  return { rows: groups.flat().slice(0, limit).map(row), total };
}
