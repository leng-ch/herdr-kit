// The pull request that the session of a terminal works on, as link.py (a Claude Code hook)
// writes it into ~/.config/herdr-app/pr-links/. It comes before the one of the folder.

import { appHome, exec, readTextFile } from "herdr";

const pathOf = (terminal) => appHome() + "/pr-links/" + terminal + ".json";
// The hooks of another machine write there, not here ("vps/t7").
const isHere = (terminal) => Boolean(terminal) && !terminal.includes("/");

export async function loadLink(terminal) {
  if (!isHere(terminal)) return null;
  try {
    const { host, owner, name, number } = JSON.parse(await readTextFile(pathOf(terminal)));
    return host && owner && name && Number.isInteger(number) ? { host, owner, name, number } : null;
  } catch {
    return null;
  }
}

// The pane follows the folder again, until the person gives the session another URL.
export const dropLink = (terminal) => (isHere(terminal) ? exec("rm", ["-f", "--", pathOf(terminal)], {}) : null);
