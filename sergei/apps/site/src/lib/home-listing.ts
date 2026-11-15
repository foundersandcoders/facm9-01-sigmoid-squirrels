import { type CmsEntry, instant, isPublished, text } from "./entry-values";
import type { Region } from "./region";

export type { CmsEntry } from "./entry-values";

export interface EventItem {
  id: string;
  title: string;
  summary: string | null;
  venueName: string | null;
  allDay: boolean;
  /** ISO 8601 UTC instant, for `<time datetime>`. */
  startsAt: string;
  /** Formatted in the region's time zone and locale. */
  startsAtText: string;
}

export interface NewsItem {
  id: string;
  title: string;
  summary: string | null;
  happenedAt: string | null;
  happenedAtText: string | null;
}

export interface HomeListing {
  events: EventItem[];
  news: NewsItem[];
}

type RegionFormat = Pick<Region, "timeZone" | "locale">;

/** Turns the published events and news EmDash returns into what the home page shows. */
export function buildHomeListing(
  entries: { events: readonly CmsEntry[]; news: readonly CmsEntry[] },
  region: RegionFormat,
): HomeListing {
  const dateTime = new Intl.DateTimeFormat(region.locale, {
    timeZone: region.timeZone,
    dateStyle: "full",
    timeStyle: "short",
  });
  const dateOnly = new Intl.DateTimeFormat(region.locale, { timeZone: region.timeZone, dateStyle: "full" });

  const events: { item: EventItem; time: number }[] = [];
  for (const entry of entries.events) {
    if (!isPublished(entry)) continue;
    const title = text(entry.data.title);
    const start = instant(entry.data.starts_at);
    if (title === null || start === null) continue;
    const allDay = entry.data.all_day === true;
    events.push({
      time: start.getTime(),
      item: {
        id: entry.id,
        title,
        summary: text(entry.data.summary),
        venueName: text(entry.data.venue_name),
        allDay,
        startsAt: start.toISOString(),
        startsAtText: (allDay ? dateOnly : dateTime).format(start),
      },
    });
  }

  const news: { item: NewsItem; time: number | null }[] = [];
  for (const entry of entries.news) {
    if (!isPublished(entry)) continue;
    const title = text(entry.data.title);
    if (title === null) continue;
    const happened = instant(entry.data.happened_at);
    news.push({
      time: happened === null ? null : happened.getTime(),
      item: {
        id: entry.id,
        title,
        summary: text(entry.data.summary),
        happenedAt: happened === null ? null : happened.toISOString(),
        happenedAtText: happened === null ? null : dateTime.format(happened),
      },
    });
  }

  // Array.prototype.sort is stable, so ties keep input order.
  events.sort((a, b) => a.time - b.time);
  news.sort((a, b) => {
    if (a.time === null) return b.time === null ? 0 : 1;
    if (b.time === null) return -1;
    return b.time - a.time;
  });

  return { events: events.map((e) => e.item), news: news.map((n) => n.item) };
}
