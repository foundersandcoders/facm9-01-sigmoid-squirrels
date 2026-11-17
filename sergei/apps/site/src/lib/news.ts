import { dateTimeFormat, instant, isPublished, text, type CmsEntry, type RegionFormat } from "./cms-entry";

export interface NewsFilter {
  category: string | null;
  tag: string | null;
}

/** A term as EmDash returns it; only these two keys are read. */
export interface Term {
  slug: string;
  label: string;
}

/** Terms per entry, keyed by the entry's database id (`entry.data.id`), as `getTermsForEntries` returns them. */
export interface NewsTerms {
  categories: ReadonlyMap<string, readonly Term[]>;
  tags: ReadonlyMap<string, readonly Term[]>;
}

export interface TermLink {
  slug: string;
  label: string;
  href: string;
  active: boolean;
}

export interface NewsListItem {
  slug: string;
  /** "/news/<slug>" */
  href: string;
  title: string;
  summary: string | null;
  /** ISO 8601 UTC instant, for `<time datetime>`. */
  date: string | null;
  /** Formatted in the region's time zone and locale. */
  dateText: string | null;
}

export interface NewsListing {
  items: NewsListItem[];
  /** Filter options. */
  categories: TermLink[];
  tags: TermLink[];
  /** The filter as applied. */
  filter: NewsFilter;
  /** A category or a tag is set. */
  filtered: boolean;
  clearHref: string;
  empty: "none" | "no-match" | null;
}

export interface SourceLink {
  text: string;
  href: string | null;
  publisher: string | null;
}

export interface ArticleView {
  slug: string;
  href: string;
  title: string;
  /** The standfirst; null when missing or blank. */
  summary: string | null;
  date: string | null;
  dateText: string | null;
  updated: { at: string; text: string } | null;
  /** Portable Text value, passed to EmDash's renderer untouched; null when not an array or empty. */
  body: unknown;
  sources: SourceLink[];
  categories: TermLink[];
  tags: TermLink[];
}

const NEWS_PATH = "/news";
const UPDATED_AFTER_MS = 60_000;

/** One parsed news entry, or null when readers must not see it. */
interface Parsed {
  entry: CmsEntry;
  slug: string;
  title: string;
  date: Date | null;
  categories: readonly Term[];
  tags: readonly Term[];
}

function databaseId(entry: CmsEntry): string | null {
  const id = entry.data.id;
  return typeof id === "string" && id !== "" ? id : null;
}

function slugOf(entry: CmsEntry): string | null {
  return text(entry.data.slug) ?? text(entry.slug) ?? text(entry.id);
}

function parse(entry: CmsEntry, terms: NewsTerms): Parsed | null {
  if (!isPublished(entry)) return null;
  const title = text(entry.data.title);
  const slug = slugOf(entry);
  if (title === null || slug === null) return null;
  const id = databaseId(entry);
  return {
    entry,
    slug,
    title,
    date: instant(entry.data.happened_at) ?? instant(entry.data.publishedAt),
    categories: (id === null ? undefined : terms.categories.get(id)) ?? [],
    tags: (id === null ? undefined : terms.tags.get(id)) ?? [],
  };
}

function articleHref(slug: string): string {
  return `${NEWS_PATH}/${encodeURIComponent(slug)}`;
}

function newsHref(filter: NewsFilter): string {
  const params = new URLSearchParams();
  if (filter.category !== null) params.set("category", filter.category);
  if (filter.tag !== null) params.set("tag", filter.tag);
  const query = params.toString();
  return query === "" ? NEWS_PATH : `${NEWS_PATH}?${query}`;
}

function firstValue(query: URLSearchParams, name: string): string | null {
  return text(query.get(name));
}

/** Reads the category and tag filter from the news page's query string. */
export function readNewsFilter(query: URLSearchParams): NewsFilter {
  return { category: firstValue(query, "category"), tag: firstValue(query, "tag") };
}

/** The database ids of the given entries, for the page's term queries. */
export function newsEntryIds(entries: readonly CmsEntry[]): string[] {
  const ids: string[] = [];
  for (const entry of entries) {
    const id = databaseId(entry);
    if (id !== null) ids.push(id);
  }
  return ids;
}

function options(
  used: readonly (readonly Term[])[],
  locale: string,
  active: string | null,
  hrefFor: (slug: string) => string,
): TermLink[] {
  const bySlug = new Map<string, Term>();
  for (const list of used) for (const term of list) if (!bySlug.has(term.slug)) bySlug.set(term.slug, term);
  return [...bySlug.values()]
    .sort((a, b) => a.label.localeCompare(b.label, locale) || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0))
    .map((term) => ({ slug: term.slug, label: term.label, href: hrefFor(term.slug), active: term.slug === active }));
}

/** Turns the published news EmDash returns into what the news page shows. */
export function buildNewsListing(
  input: { entries: readonly CmsEntry[]; terms: NewsTerms },
  region: RegionFormat,
  filter: NewsFilter = { category: null, tag: null },
): NewsListing {
  const format = dateTimeFormat(region);
  const listed: Parsed[] = [];
  for (const entry of input.entries) {
    const parsed = parse(entry, input.terms);
    if (parsed !== null) listed.push(parsed);
  }

  // Array.prototype.sort is stable, so ties keep input order.
  listed.sort((a, b) => {
    if (a.date === null) return b.date === null ? 0 : 1;
    if (b.date === null) return -1;
    return b.date.getTime() - a.date.getTime();
  });

  const matches = listed.filter(
    (p) =>
      (filter.category === null || p.categories.some((t) => t.slug === filter.category)) &&
      (filter.tag === null || p.tags.some((t) => t.slug === filter.tag)),
  );

  const items = matches.map((p) => ({
    slug: p.slug,
    href: articleHref(p.slug),
    title: p.title,
    summary: text(p.entry.data.summary),
    date: p.date === null ? null : p.date.toISOString(),
    dateText: p.date === null ? null : format.format(p.date),
  }));

  return {
    items,
    categories: options(
      listed.map((p) => p.categories),
      region.locale,
      filter.category,
      (slug) => newsHref({ category: slug, tag: filter.tag }),
    ),
    tags: options(
      listed.map((p) => p.tags),
      region.locale,
      filter.tag,
      (slug) => newsHref({ category: filter.category, tag: slug }),
    ),
    filter: { category: filter.category, tag: filter.tag },
    filtered: filter.category !== null || filter.tag !== null,
    clearHref: NEWS_PATH,
    empty: listed.length === 0 ? "none" : items.length === 0 ? "no-match" : null,
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function safeHref(url: string | null): string | null {
  if (url === null) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? url : null;
  } catch {
    return null;
  }
}

function sources(value: unknown): SourceLink[] {
  if (!Array.isArray(value)) return [];
  const links: SourceLink[] = [];
  for (const item of value) {
    if (!isPlainObject(item)) continue;
    const url = text(item.url);
    const title = text(item.title);
    const label = title ?? url;
    if (label === null) continue;
    links.push({ text: label, href: safeHref(url), publisher: text(item.publisher) });
  }
  return links;
}

function updatedNote(data: Record<string, unknown>, format: Intl.DateTimeFormat): ArticleView["updated"] {
  const published = instant(data.publishedAt);
  const updated = instant(data.updatedAt);
  if (published === null || updated === null) return null;
  if (updated.getTime() - published.getTime() <= UPDATED_AFTER_MS) return null;
  return { at: updated.toISOString(), text: format.format(updated) };
}

function termLinks(terms: readonly Term[], dimension: "category" | "tag"): TermLink[] {
  return terms.map((term) => ({
    slug: term.slug,
    label: term.label,
    href: newsHref(
      dimension === "category" ? { category: term.slug, tag: null } : { category: null, tag: term.slug },
    ),
    active: false,
  }));
}

/** Turns one entry into what its article page shows, or null when readers must not see it. */
export function buildArticleView(
  entry: CmsEntry | null | undefined,
  terms: NewsTerms,
  region: RegionFormat,
): ArticleView | null {
  if (entry === null || entry === undefined) return null;
  const parsed = parse(entry, terms);
  if (parsed === null) return null;
  const format = dateTimeFormat(region);
  const body = entry.data.body;
  return {
    slug: parsed.slug,
    href: articleHref(parsed.slug),
    title: parsed.title,
    summary: text(entry.data.summary),
    date: parsed.date === null ? null : parsed.date.toISOString(),
    dateText: parsed.date === null ? null : format.format(parsed.date),
    updated: updatedNote(entry.data, format),
    body: Array.isArray(body) && body.length > 0 ? body : null,
    sources: sources(entry.data.sources),
    categories: termLinks(parsed.categories, "category"),
    tags: termLinks(parsed.tags, "tag"),
  };
}
