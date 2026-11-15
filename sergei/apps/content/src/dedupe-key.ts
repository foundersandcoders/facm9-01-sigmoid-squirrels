// The dedupe key: two research items with the same key are the same event or the same story.
import type { ResearchItem } from "../../../packages/research-contract/src/index";

/** Lower-case, accents removed, every run of non-letters and non-digits as one space, trimmed. */
function norm(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

const TRACKING = new Set(["fbclid", "gclid"]);

function isTracking(name: string): boolean {
  const lower = name.toLowerCase();
  return lower.startsWith("utm_") || TRACKING.has(lower);
}

/** https, no default port, no fragment, no tracking parameters, the rest sorted, no trailing slash. */
function canonicalUrl(raw: string): string {
  const url = new URL(raw);
  // The URL class already empties the port when it is the default of the original scheme; 443 is
  // the default of the scheme forced here.
  const port = url.port === "443" ? "" : url.port;
  const params = [...url.searchParams].filter(([name]) => !isTracking(name));
  params.sort(([an, av], [bn, bv]) => (an < bn ? -1 : an > bn ? 1 : av < bv ? -1 : av > bv ? 1 : 0));
  const query = new URLSearchParams(params).toString();
  const path = url.pathname.replace(/\/+$/, "");
  return `https://${url.hostname}${port ? `:${port}` : ""}${path}${query ? `?${query}` : ""}`;
}

export function dedupeKey(item: ResearchItem): string {
  if (item.kind === "event") {
    return `event|${norm(item.title)}|${item.event.startsAt.slice(0, 10)}|${norm(item.event.venue.name)}`;
  }
  const first = item.sources[0];
  if (!first) throw new Error("A news item needs at least one source");
  return `news|${canonicalUrl(first.url)}`;
}
