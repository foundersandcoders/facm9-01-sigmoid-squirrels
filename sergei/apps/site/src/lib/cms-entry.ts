import type { Region } from "./region";

export { type CmsEntry, instant, isPublished, text } from "./entry-values";

export type RegionFormat = Pick<Region, "timeZone" | "locale">;

/** Full date and short time in the region's time zone and locale. */
export function dateTimeFormat(region: RegionFormat): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat(region.locale, {
    timeZone: region.timeZone,
    dateStyle: "full",
    timeStyle: "short",
  });
}
