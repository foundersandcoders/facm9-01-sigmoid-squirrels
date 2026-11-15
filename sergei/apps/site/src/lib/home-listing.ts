import type { CmsEntry } from "./entry-values";
import { buildEventsPage, type EventRow } from "./events";
import { buildNewsListing, type NewsListItem } from "./news";
import type { Region } from "./region";

export type { CmsEntry } from "./entry-values";

/** One section of the home page. `emptyText` is a sentence exactly when `items` is empty, else null. */
export interface HomeSection<Item> {
  items: Item[];
  emptyText: string | null;
}

export interface HomeListing {
  /** Upcoming events only, soonest first, at most `region.home.eventCount`. */
  events: HomeSection<EventRow>;
  /** Published articles, newest first, undated last, at most `region.home.newsCount`. */
  news: HomeSection<NewsListItem>;
}

const NO_NEWS = "No news yet.";

/** Turns the published events and news EmDash returns into what the home page shows. */
export function buildHomeListing(input: {
  events: readonly CmsEntry[];
  news: readonly CmsEntry[];
  region: Pick<Region, "timeZone" | "locale" | "home">;
  now: Date;
}): HomeListing {
  const { region } = input;

  // The events and news modules own "upcoming", the orderings, dates and links; the count is cut last.
  const eventsPage = buildEventsPage({
    entries: input.events,
    terms: { category: new Map(), tag: new Map() },
    region,
    query: new URLSearchParams(),
    now: input.now,
  });
  const events = eventsPage.rows.slice(0, region.home.eventCount);

  const newsListing = buildNewsListing({ entries: input.news, terms: { categories: new Map(), tags: new Map() } }, region);
  const news = newsListing.items.slice(0, region.home.newsCount);

  return {
    // A count is at least 1, so the cut list is empty exactly when the events page is.
    events: { items: events, emptyText: eventsPage.emptyText },
    news: { items: news, emptyText: news.length === 0 ? NO_NEWS : null },
  };
}
