// The research brief: what the content server asks an agent to find, and for which region.
import { z } from "zod";
import * as m from "./messages";
import { country, instants, kind, slug, text, time, url } from "./primitives";

export const Region = z.strictObject({
  slug,
  name: text,
  timeZone: text.meta({ description: "IANA time zone name." }),
  locale: text.meta({ description: "BCP 47 language tag." }),
  country: country.meta({ description: "ISO 3166-1 alpha-2 code." }),
  boundingBox: z
    .strictObject({
      west: z.number().min(-180).max(180),
      south: z.number().min(-90).max(90),
      east: z.number().min(-180).max(180),
      north: z.number().min(-90).max(90),
    })
    .optional(),
});
export type Region = z.infer<typeof Region>;

const Window = z
  .strictObject({
    from: time,
    to: time.meta({
      description: "ISO 8601 date-time with seconds and an offset. Must be a later instant than from.",
    }),
  })
  .refine(
    (window) => {
      const pair = instants(window.from, window.to);
      return pair === undefined || pair[1] > pair[0];
    },
    { path: ["to"], error: m.WINDOW_TO_AFTER_FROM },
  );

export const ResearchBrief = z.strictObject({
  briefId: text,
  region: Region,
  kinds: z
    .array(kind)
    .min(1)
    .refine((kinds) => new Set(kinds).size === kinds.length, { error: m.KINDS_REPEAT })
    .meta({ description: "Each kind at most once." }),
  topics: z.array(text),
  window: Window,
  maxItems: z.number().int().min(1),
  language: text,
  excludeUrls: z.array(url).optional(),
  issuedAt: time,
});
export type ResearchBrief = z.infer<typeof ResearchBrief>;
