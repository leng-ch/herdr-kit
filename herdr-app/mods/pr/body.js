// The text of a comment as Markdown that the pane can draw. A comment of a bot has HTML, which
// would show as text. Kept free of app imports (see body.test.mjs).

// The tags that only change how a text looks. Other names between < and > stay: "List<string>" is text.
const TAGS = /<\/?(?:details|picture|source|sub|sup|p|div|span|b|i|em|strong|h[1-6]|table|tbody|thead|tr|td|th|ul|ol|li|kbd|center)\b[^>]*>/gi;
const attribute = (tag, name) => new RegExp("\\b" + name + "\\s*=\\s*[\"']([^\"']*)", "i").exec(tag)?.[1] ?? "";
// An image needs a sign-in that the pane does not have: it shows as a link.
const image = (alt, url) => (url ? "[image" + (alt ? ": " + alt.replace(/[[\]]/g, "") : "") + "](" + url + ")" : "[image]");

function words(text) {
  return text.replace(/<img\b[^>]*>/gi, (tag) => image(attribute(tag, "alt"), attribute(tag, "src")))
    .replace(/!\[([^\]]*)\]\(([^)\s]*)[^)]*\)/g, (_all, alt, url) => image(alt, url))
    .replace(/<a\b[^>]*>(.*?)<\/a>/gi, (tag, inner) => (attribute(tag, "href") ? "[" + inner + "](" + attribute(tag, "href") + ")" : inner))
    .replace(TAGS, "").replace(/<br\s*\/?>/gi, "  \n")
    .replace(/<summary\b[^>]*>(.*?)<\/summary>/gi, (_all, inner) => (inner.trim() ? "\n**" + inner.trim().replace(/\*\*/g, "") + "**\n" : "")).replace(/<\/?summary\b[^>]*>/gi, "");
}

// Code stays as it is: a fence, and each part of a line between backticks.
export function tidy(body, most = Infinity) {
  const long = body.length > most;
  const lines = (long ? body.slice(0, most).replace(/\p{Cs}$/u, "") : body).split(/\r?\n/), out = [];
  let fence = null, comment = false;
  for (let line of lines) {
    if (fence) {
      out.push(line);
      if (line.trim().startsWith(fence) && !line.trim().slice(fence.length).replace(/[`~]/g, "").trim()) fence = null;
      continue;
    }
    let kept = "";
    const full = Boolean(line.trim());
    while (line) {
      const at = line.indexOf(comment ? "-->" : "<!--");
      if (!comment) kept += at < 0 ? line : line.slice(0, at);
      if (at < 0) break;
      line = line.slice(at + (comment ? 3 : 4));
      comment = !comment;
    }
    if (full && !kept.trim()) continue; // Only a part of an HTML comment.
    const start = /^\s*(`{3,}|~{3,})\s*(\S*)/.exec(kept);
    if (start) {
      fence = start[1];
      if (start[2] === "suggestion") out.push("**Suggested change**", "", fence); else out.push(kept);
      continue;
    }
    out.push(...kept.split(/(`[^`]*`)/).map((part, index) => (index % 2 ? part : words(part))).join("").split("\n"));
  }
  if (fence) out.push(fence);
  if (long) out.push("", "*The text is longer. Read all of it in Conversation.*");
  // At most one empty line between two parts.
  let inside = false;
  return out.filter((line, index) => {
    if (/^\s*(`{3,}|~{3,})/.test(line)) inside = !inside;
    return inside || line.trim() || (index > 0 && out[index - 1].trim());
  }).join("\n").trim();
}

// About how high the text is, for the time before it is measured.
export function estimate(text, columns) {
  return 6 + text.split("\n").reduce((sum, line) => sum + (line.trim() ? Math.ceil(line.length / Math.max(10, columns)) * 19 : 8), 0);
}
