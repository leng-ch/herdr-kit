// Which comments and reviews of a pull request the person did not see yet, and what else
// changed. Kept free of app imports so it can be tested outside Herdr (see seen.test.mjs).

import { timeline } from "./review.js";

// Each comment, review and thread comment, in the order of the conversation. key is the key
// of its card, which the comments of one thread share.
export function itemsOf(pr) {
  return timeline(pr).flatMap((entry) => {
    const parts = entry.kind === "thread" ? entry.thread.comments : [entry[entry.kind]];
    return parts.map((part) => ({ id: part.id, kind: entry.kind === "review" ? "review" : "comment", key: entry.key, thread: entry.thread?.id ?? null, mine: Boolean(pr.viewer) && part.author === pr.viewer }));
  });
}

// The ids of a stored value, or null when nothing (or nothing usable) is stored.
export const idsOf = (value) => (Array.isArray(value?.ids) ? value.ids.filter((id) => typeof id === "string") : null);

// The ids to keep after a read. With nothing stored this is the first open: all is seen.
// An id that the read does not have goes, so the list cannot grow without limit.
export function keepIds(ids, items) {
  const seen = ids && new Set(ids);
  return items.filter((item) => !seen || seen.has(item.id) || item.mine).map((item) => item.id);
}

export function unseenOf(ids, items) {
  const seen = new Set(ids);
  return items.filter((item) => !seen.has(item.id) && !item.mine);
}

export const addIds = (ids, more) => [...new Set([...(ids ?? []), ...more])];

const some = (count, one, many) => (count ? count + " new " + (count === 1 ? one : many) : "");

// "2 new comments", "1 new review"
export function countNews(unseen) {
  const reviews = unseen.filter((item) => item.kind === "review").length;
  return [some(unseen.length - reviews, "comment", "comments"), some(reviews, "review", "reviews")].filter(Boolean);
}

// How long ago a read was, in words.
export function age(at, now) {
  const minutes = Math.floor((now - at) / 60000);
  if (minutes < 1) return "Read just now";
  if (minutes < 60) return "Read " + minutes + " min ago";
  return minutes < 1440 ? "Read " + Math.floor(minutes / 60) + " h ago" : "Read " + Math.floor(minutes / 1440) + " d ago";
}
