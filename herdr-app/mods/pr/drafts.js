// The draft comments of a pull request. They are in the shared storage of Herdr, because
// localStorage is for one mod with one set of props: two panes on one pull request can have
// different props. createDrafts takes the storages, so a test can give its own.

const SIDES = new Set(["LEFT", "RIGHT"]);
const isLineNumber = (value) => Number.isInteger(value) && value > 0;

// A draft with no state is a comment of the person. Only these and the accepted findings go to GitHub.
export const isReady = (draft) => draft.state == null || draft.state === "accepted";

function isWhole(draft) {
  if (!draft || typeof draft.path !== "string" || !draft.path || typeof draft.body !== "string" || !isLineNumber(draft.line) || !SIDES.has(draft.side)) return false;
  if (draft.startLine == null && draft.startSide == null) return true;
  return isLineNumber(draft.startLine) && SIDES.has(draft.startSide) && (draft.startSide !== draft.side || draft.startLine < draft.line);
}

const contentOf = (draft) => JSON.stringify([draft.path, draft.side, draft.line, draft.startSide ?? null, draft.startLine ?? null, draft.body]);

// The same content always gives the same id, so a list that is read two times has the same ids.
function contentId(draft) {
  let a = 5381, b = 52711;
  for (const char of contentOf(draft)) {
    const code = char.codePointAt(0);
    a = Math.imul(a, 33) ^ code;
    b = Math.imul(b, 31) + code | 0;
  }
  return "c-" + (a >>> 0).toString(36) + (b >>> 0).toString(36);
}

// The drafts of a stored value that are whole, each with its own id: the list on screen has the id as its key.
export function cleanDrafts(value) {
  const kept = new Map();
  for (const draft of Array.isArray(value) ? value : []) {
    if (!isWhole(draft)) continue;
    let id = typeof draft.id === "string" && draft.id ? draft.id : contentId(draft);
    if (kept.has(id)) {
      if (contentOf(kept.get(id)) === contentOf(draft)) continue;
      id = contentId(draft);
      if (kept.has(id)) continue;
    }
    kept.set(id, { ...draft, id });
  }
  return [...kept.values()];
}

function parse(text) {
  try { return JSON.parse(text ?? "[]"); } catch { return []; }
}

export const storageKey = (pr) => "drafts:" + pr.host + "/" + pr.repo + "#" + pr.number;

// A key of storageKey() is in the localStorage of the pane: the changes of a branch with no
// pull request stay there. Each other key is in the shared storage.
export function createDrafts({ shared, setShared, storage }) {
  const isLocal = (key) => key.startsWith("drafts:");
  const read = (key) => cleanDrafts(isLocal(key) ? parse(storage.getItem(key)) : shared(key));
  function write(key, drafts) {
    if (!isLocal(key)) setShared(key, drafts.length ? drafts : null);
    else if (drafts.length) storage.setItem(key, JSON.stringify(drafts));
    else storage.removeItem(key);
  }
  // Reads first: another pane can have a draft that this one did not see.
  function change(key, make) {
    const next = make(read(key));
    if (!Array.isArray(next)) throw new Error("The change of the drafts gave no list.");
    const drafts = cleanDrafts(next);
    write(key, drafts);
    return drafts;
  }
  return {
    read,
    change,
    // Takes the drafts that an older version of this mod kept in the localStorage of this pane.
    // The old key goes last: a stop in the middle loses nothing, and the ids prevent a second copy.
    move(old, key) {
      const text = storage.getItem(old);
      if (text === null) return;
      const found = cleanDrafts(parse(text));
      if (found.length) change(key, (drafts) => { const ids = new Set(drafts.map((draft) => draft.id)); return [...drafts, ...found.filter((draft) => !ids.has(draft.id))]; });
      storage.removeItem(old);
    },
  };
}
