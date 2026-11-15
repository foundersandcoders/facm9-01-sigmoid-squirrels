/**
 * Entry mapping: a research item becomes the slug, field values and term names of an EmDash draft
 * entry. Pure: no I/O and no clock. Field identifiers are the seed's (`apps/site/seed`).
 */
import type { ResearchItem, Source } from "../../../packages/research-contract/src/index";

export type Collection = "events" | "news";

export interface EntryDraft {
  collection: Collection;
  slug: string;
  /** Field values keyed by the seed's field identifiers. An absent optional value has no key. */
  data: Record<string, unknown>;
  /** The item's names, unchanged. */
  categories: string[];
  tags: string[];
}

const MAX_TITLE_PART = 60;
const ID_PART = 8;

/** UTC, written the seed's way: `2027-06-25T23:30:00Z` (no `.000`). */
function utc(time: string): string {
  return new Date(time).toISOString().replace(/\.000Z$/, "Z");
}

type Price = NonNullable<Extract<ResearchItem, { kind: "event" }>["event"]["price"]>;

function priceText(price: Price): string {
  if (price === "free") return "Free";
  if (price.min === price.max) return `${price.min} ${price.currency}`;
  return `${price.min}–${price.max} ${price.currency}`;
}

function sourceFields(source: Source): Record<string, unknown> {
  return {
    url: source.url,
    title: source.title,
    publisher: source.publisher,
    retrieved_at: utc(source.retrievedAt),
    excerpt: source.excerpt,
  };
}

function slugOf(item: ResearchItem, itemId: string): string {
  const titlePart = item.title
    .toLowerCase()
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, MAX_TITLE_PART)
    .replace(/^-+|-+$/g, "");
  const idPart = itemId
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "")
    .slice(0, ID_PART);
  return [titlePart || item.kind, idPart].filter((part) => part !== "").join("-");
}

// ---- Markdown to rich text blocks -----------------------------------------------------------------

interface Span {
  _type: "span";
  _key: string;
  text: string;
  marks: string[];
}

interface MarkDef {
  _key: string;
  _type: "link";
  href: string;
}

interface Block {
  _type: "block";
  _key: string;
  style: string;
  markDefs: MarkDef[];
  children: Span[];
  listItem?: "bullet" | "number";
  level?: number;
}

const INLINE =
  /\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|\*\*([^*\n]+)\*\*|\*([^*\n]+)\*|(?<![A-Za-z0-9])_([^_\n]+)_(?![A-Za-z0-9])/g;

/** Converts the Markdown subset research bodies use. Keys are counters, so equal bodies give equal blocks. */
function markdownToBlocks(markdown: string): Block[] {
  let blocks = 0;
  let spans = 0;
  let links = 0;

  const block = (text: string, style: string, listItem?: "bullet" | "number"): Block => {
    const markDefs: MarkDef[] = [];
    const children: Span[] = [];
    const push = (spanText: string, marks: string[]) => {
      if (spanText === "") return;
      children.push({ _type: "span", _key: `s${++spans}`, text: spanText, marks });
    };
    let last = 0;
    for (const match of text.matchAll(INLINE)) {
      const at = match.index;
      push(text.slice(last, at), []);
      const [, linkText, href, strong, star, underscore] = match;
      if (linkText !== undefined && href !== undefined) {
        const key = `l${++links}`;
        markDefs.push({ _key: key, _type: "link", href });
        push(linkText, [key]);
      } else if (strong !== undefined) {
        push(strong, ["strong"]);
      } else {
        push(star ?? underscore ?? "", ["em"]);
      }
      last = at + match[0].length;
    }
    push(text.slice(last), []);
    if (children.length === 0) children.push({ _type: "span", _key: `s${++spans}`, text: "", marks: [] });
    return {
      _type: "block",
      _key: `b${++blocks}`,
      style,
      markDefs,
      children,
      ...(listItem ? { listItem, level: 1 } : {}),
    };
  };

  const out: Block[] = [];
  for (const chunk of markdown.split(/\n[ \t]*\n/)) {
    let paragraph: string[] = [];
    const flush = () => {
      if (paragraph.length) out.push(block(paragraph.join(" "), "normal"));
      paragraph = [];
    };
    for (const raw of chunk.split("\n")) {
      const line = raw.trim();
      if (line === "") continue;
      const heading = /^(#{1,6}) (.*)$/.exec(line);
      const bullet = /^[-*] (.*)$/.exec(line);
      const numbered = /^\d+\. (.*)$/.exec(line);
      if (heading) {
        flush();
        out.push(block((heading[2] ?? "").trim(), `h${heading[1]?.length}`));
      } else if (bullet) {
        flush();
        out.push(block((bullet[1] ?? "").trim(), "normal", "bullet"));
      } else if (numbered) {
        flush();
        out.push(block((numbered[1] ?? "").trim(), "normal", "number"));
      } else {
        paragraph.push(line);
      }
    }
    flush();
  }
  return out;
}

// ---- the mapping ----------------------------------------------------------------------------------

export function mapItem(item: ResearchItem, itemId: string): EntryDraft {
  const common = {
    title: item.title,
    summary: item.summary,
    body: markdownToBlocks(item.body),
  };
  const sources = item.sources.map(sourceFields);
  const base = { slug: slugOf(item, itemId), categories: [...item.categories], tags: [...item.tags] };

  if (item.kind === "news") {
    return {
      ...base,
      collection: "news",
      data: { ...common, happened_at: utc(item.news.happenedAt), sources },
    };
  }

  const { event } = item;
  const data: Record<string, unknown> = { ...common, starts_at: utc(event.startsAt) };
  if (event.endsAt !== undefined) data.ends_at = utc(event.endsAt);
  data.all_day = event.allDay;
  data.venue_name = event.venue.name;
  if (event.venue.address !== undefined) data.venue_address = event.venue.address;
  if (event.price !== undefined) data.price = priceText(event.price);
  if (event.bookingUrl !== undefined) data.booking_url = event.bookingUrl;
  data.sources = sources;
  return { ...base, collection: "events", data };
}
