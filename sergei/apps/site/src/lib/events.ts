import { type CmsEntry, instant, isPublished, text } from "./entry-values";
import type { Region } from "./region";

type RegionFormat = Pick<Region, "timeZone" | "locale">;

/** A taxonomy term as EmDash returns it; only these two keys are read. */
export interface TermRef {
  slug: string;
  label: string;
}
/** EmDash's getTermsForEntries result: database id of the entry → its terms. */
export type TermsByEntry = ReadonlyMap<string, readonly TermRef[]>;

export interface EventRow {
  slug: string;
  /** "/events/<slug>", slug URL-encoded. */
  href: string;
  title: string;
  summary: string | null;
  venueName: string | null;
  allDay: boolean;
  /** ISO 8601 UTC instant, for `<time datetime>`. */
  startsAt: string;
  /** Region time zone and locale; date only when all-day. */
  startsAtText: string;
}
export interface FilterLink {
  slug: string;
  label: string;
  href: string;
  active: boolean;
}
export interface EventsPage {
  rows: EventRow[];
  categories: FilterLink[];
  tags: FilterLink[];
  /** "/events" when a filter is active, else null. */
  clearHref: string | null;
  /** A sentence when rows is empty, else null. */
  emptyText: string | null;
}

export interface TermLink {
  label: string;
  href: string;
}
export interface SourceView {
  /** Link text. */
  title: string;
  /** http(s) URL, else null (shown as text). */
  href: string | null;
  /** Null when it was used as the title. */
  publisher: string | null;
  excerpt: string | null;
}
export interface EventPage {
  slug: string;
  title: string;
  summary: string | null;
  ended: boolean;
  allDay: boolean;
  startsAt: string;
  startsAtText: string;
  endsAt: string | null;
  endsAtText: string | null;
  venueName: string | null;
  venueAddress: string | null;
  price: string | null;
  bookingUrl: string | null;
  /** Portable Text blocks, passed through for EmDash's renderer. */
  body: readonly unknown[] | null;
  sources: SourceView[];
  categories: TermLink[];
  tags: TermLink[];
}

const EVENTS_PATH = "/events";

/** The fields every event view needs; null when the entry cannot be shown. */
interface EventCore {
  entry: CmsEntry;
  slug: string;
  dbId: string;
  title: string;
  start: Date;
  end: Date | null;
  allDay: boolean;
}

function readEvent(entry: CmsEntry): EventCore | null {
  if (!isPublished(entry)) return null;
  const title = text(entry.data.title);
  const start = instant(entry.data.starts_at);
  if (title === null || start === null) return null;
  const rawEnd = instant(entry.data.ends_at);
  const end = rawEnd !== null && rawEnd.getTime() >= start.getTime() ? rawEnd : null;
  const dbId = typeof entry.data.id === "string" && entry.data.id !== "" ? entry.data.id : entry.id;
  return {
    entry,
    slug: text(entry.data.slug) ?? entry.id,
    dbId,
    title,
    start,
    end,
    allDay: entry.data.all_day === true || entry.data.all_day === 1,
  };
}

class Formats {
  readonly dateTime: Intl.DateTimeFormat;
  readonly dateOnly: Intl.DateTimeFormat;
  readonly timeOnly: Intl.DateTimeFormat;
  private readonly day: Intl.DateTimeFormat;

  constructor(region: RegionFormat) {
    const { locale, timeZone } = region;
    this.dateTime = new Intl.DateTimeFormat(locale, { timeZone, dateStyle: "full", timeStyle: "short" });
    this.dateOnly = new Intl.DateTimeFormat(locale, { timeZone, dateStyle: "full" });
    this.timeOnly = new Intl.DateTimeFormat(locale, { timeZone, timeStyle: "short" });
    this.day = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
  }

  /** The local calendar date as "YYYY-MM-DD", which compares correctly as a string. */
  localDate(date: Date): string {
    const parts = this.day.formatToParts(date);
    const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? "";
    return `${part("year")}-${part("month")}-${part("day")}`;
  }

  start(event: EventCore): string {
    return (event.allDay ? this.dateOnly : this.dateTime).format(event.start);
  }
}

function hasEnded(event: EventCore, now: Date, formats: Formats): boolean {
  if (event.end !== null && !event.allDay) return now.getTime() >= event.end.getTime();
  const anchor = event.end ?? event.start;
  return formats.localDate(now) > formats.localDate(anchor);
}

function filterValue(query: URLSearchParams, name: string): string | null {
  return text(query.get(name));
}

function filterHref(category: string | null, tag: string | null): string {
  const params = new URLSearchParams();
  if (category !== null) params.set("category", category);
  if (tag !== null) params.set("tag", tag);
  const search = params.toString();
  return search === "" ? EVENTS_PATH : `${EVENTS_PATH}?${search}`;
}

function termsOf(map: TermsByEntry, event: EventCore): readonly TermRef[] {
  return map.get(event.dbId) ?? [];
}

function distinctTerms(lists: Iterable<readonly TermRef[]>, locale: string): TermRef[] {
  const bySlug = new Map<string, TermRef>();
  for (const list of lists) {
    for (const term of list) if (!bySlug.has(term.slug)) bySlug.set(term.slug, term);
  }
  return [...bySlug.values()].sort((a, b) => a.label.localeCompare(b.label, locale));
}

/** Turns the published events EmDash returns into what the events page shows. */
export function buildEventsPage(input: {
  entries: readonly CmsEntry[];
  terms: { category: TermsByEntry; tag: TermsByEntry };
  region: RegionFormat;
  query: URLSearchParams;
  now: Date;
}): EventsPage {
  const { terms, region, query, now } = input;
  const formats = new Formats(region);
  const category = filterValue(query, "category");
  const tag = filterValue(query, "tag");
  const filtered = category !== null || tag !== null;

  const upcoming: EventCore[] = [];
  for (const entry of input.entries) {
    const event = readEvent(entry);
    if (event !== null && !hasEnded(event, now, formats)) upcoming.push(event);
  }
  // Array.prototype.sort is stable, so ties keep input order.
  upcoming.sort((a, b) => a.start.getTime() - b.start.getTime());

  const matches = (event: EventCore) =>
    (category === null || termsOf(terms.category, event).some((t) => t.slug === category)) &&
    (tag === null || termsOf(terms.tag, event).some((t) => t.slug === tag));

  const rows = upcoming.filter(matches).map(
    (event): EventRow => ({
      slug: event.slug,
      href: `${EVENTS_PATH}/${encodeURIComponent(event.slug)}`,
      title: event.title,
      summary: text(event.entry.data.summary),
      venueName: text(event.entry.data.venue_name),
      allDay: event.allDay,
      startsAt: event.start.toISOString(),
      startsAtText: formats.start(event),
    }),
  );

  const categories = distinctTerms(
    upcoming.map((e) => termsOf(terms.category, e)),
    region.locale,
  ).map((t) => ({ slug: t.slug, label: t.label, href: filterHref(t.slug, tag), active: t.slug === category }));
  const tags = distinctTerms(
    upcoming.map((e) => termsOf(terms.tag, e)),
    region.locale,
  ).map((t) => ({ slug: t.slug, label: t.label, href: filterHref(category, t.slug), active: t.slug === tag }));

  let emptyText: string | null = null;
  if (rows.length === 0) emptyText = filtered ? "No upcoming events match this filter." : "No upcoming events.";

  return { rows, categories, tags, clearHref: filtered ? EVENTS_PATH : null, emptyText };
}

function webUrl(value: unknown): URL | null {
  const raw = text(value);
  if (raw === null) return null;
  try {
    const url = new URL(raw);
    return url.protocol === "http:" || url.protocol === "https:" ? url : null;
  } catch {
    return null;
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readSource(item: unknown): SourceView | null {
  if (!isPlainObject(item)) return null;
  const url = webUrl(item.url);
  const href = url === null ? null : text(item.url);
  const ownTitle = text(item.title);
  let publisher = text(item.publisher);
  let title = ownTitle;
  if (title === null && publisher !== null) {
    title = publisher;
    publisher = null;
  }
  title ??= url?.host ?? text(item.url);
  if (title === null) return null;
  return { title, href, publisher, excerpt: text(item.excerpt) };
}

function termLinks(list: readonly TermRef[], param: "category" | "tag"): TermLink[] {
  return list.map((term) => ({
    label: term.label,
    href: param === "category" ? filterHref(term.slug, null) : filterHref(null, term.slug),
  }));
}

function endText(event: EventCore, formats: Formats): string | null {
  if (event.end === null) return null;
  const sameDay = formats.localDate(event.end) === formats.localDate(event.start);
  if (event.allDay) return sameDay ? null : formats.dateOnly.format(event.end);
  return (sameDay ? formats.timeOnly : formats.dateTime).format(event.end);
}

function priceText(value: unknown): string | null {
  const price = text(value);
  if (price === null) return null;
  return price.toLowerCase() === "free" ? "Free" : price;
}

/**
 * The entry from a single-entry lookup, or null when there is no such entry (the page answers 404).
 * EmDash reports an unknown slug as a LiveEntryNotFoundError rather than a null entry;
 * any other error is a real failure and is thrown.
 */
export function entryOrNotFound<T>(result: { entry?: T | null; error?: unknown }): T | null {
  const { entry, error } = result;
  if (error) {
    if ((error as { name?: unknown }).name === "LiveEntryNotFoundError") return null;
    throw error;
  }
  return entry ?? null;
}

/** Null when the entry is not published or has no usable title or start: the page answers 404. */
export function buildEventPage(input: {
  entry: CmsEntry;
  terms: { category: readonly TermRef[]; tag: readonly TermRef[] };
  region: RegionFormat;
  now: Date;
}): EventPage | null {
  const event = readEvent(input.entry);
  if (event === null) return null;
  const formats = new Formats(input.region);
  const data = input.entry.data;
  const sources = Array.isArray(data.sources)
    ? data.sources.map(readSource).filter((s): s is SourceView => s !== null)
    : [];
  const bookingUrl = webUrl(data.booking_url) === null ? null : text(data.booking_url);

  return {
    slug: event.slug,
    title: event.title,
    summary: text(data.summary),
    ended: hasEnded(event, input.now, formats),
    allDay: event.allDay,
    startsAt: event.start.toISOString(),
    startsAtText: formats.start(event),
    endsAt: event.end === null ? null : event.end.toISOString(),
    endsAtText: endText(event, formats),
    venueName: text(data.venue_name),
    venueAddress: text(data.venue_address),
    price: priceText(data.price),
    bookingUrl,
    body: Array.isArray(data.body) && data.body.length > 0 ? (data.body as unknown[]) : null,
    sources,
    categories: termLinks(input.terms.category, "category"),
    tags: termLinks(input.terms.tag, "tag"),
  };
}
