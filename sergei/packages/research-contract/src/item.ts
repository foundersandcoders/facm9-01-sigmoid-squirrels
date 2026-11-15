// Research items: what an agent found, an event or a news story, with its sources.
import { z } from "zod";
import * as m from "./messages";
import { currency, instants, onCode, schemaVersion, slug, text, time, url } from "./primitives";

export const Source = z.strictObject({
  url,
  title: text,
  publisher: text,
  retrievedAt: time,
  excerpt: text.max(500),
});
export type Source = z.infer<typeof Source>;

export const Image = z.strictObject({
  url,
  alt: text,
  credit: text,
  licence: text,
});
export type Image = z.infer<typeof Image>;

const Agent = z.strictObject({
  name: text,
  model: text,
  runId: text.optional(),
});

const Venue = z
  .strictObject({
    name: text,
    address: text.optional(),
    lat: z
      .number()
      .min(-90)
      .max(90)
      .optional()
      .meta({ description: "Latitude in degrees. Give lat and lng together or neither." }),
    lng: z
      .number()
      .min(-180)
      .max(180)
      .optional()
      .meta({ description: "Longitude in degrees. Give lat and lng together or neither." }),
  })
  .superRefine((venue, ctx) => {
    const hasLat = typeof venue.lat === "number";
    const hasLng = typeof venue.lng === "number";
    if (hasLat === hasLng) return;
    ctx.addIssue({ code: "custom", path: [hasLat ? "lng" : "lat"], message: m.LAT_LNG_TOGETHER });
  });

const PriceRange = z
  .strictObject({
    min: z.number().min(0),
    max: z.number().meta({ description: "Must not be less than min." }),
    currency,
  })
  .refine((price) => typeof price.min !== "number" || typeof price.max !== "number" || price.max >= price.min, {
    path: ["max"],
    error: m.MAX_NOT_BELOW_MIN,
  });

const Price = z.union([z.literal("free"), PriceRange], { error: onCode("invalid_union", m.PRICE) });

const EventDetails = z
  .strictObject({
    startsAt: time,
    endsAt: time.optional().meta({
      description: "ISO 8601 date-time with seconds and an offset. Must be a later instant than startsAt.",
    }),
    allDay: z.boolean(),
    venue: Venue,
    price: Price.optional(),
    bookingUrl: url.optional(),
    organiser: text.optional(),
  })
  .refine(
    (event) => {
      const pair = instants(event.startsAt, event.endsAt);
      return pair === undefined || pair[1] > pair[0];
    },
    { path: ["endsAt"], error: m.ENDS_AFTER_START },
  );

const NewsDetails = z.strictObject({
  happenedAt: time,
  location: text.optional(),
  people: z.array(text).optional(),
  organisations: z.array(text).optional(),
});

const common = {
  schemaVersion,
  externalId: text,
  title: text.max(140),
  summary: text.max(300),
  body: text,
  regionSlug: slug,
  categories: z.array(text),
  tags: z.array(text),
  sources: z.array(Source).min(1),
  images: z.array(Image).optional(),
  confidence: z.number().min(0).max(1),
  researchedAt: time,
  agent: Agent,
};

export const ResearchItem = z.discriminatedUnion(
  "kind",
  [
    z.strictObject({ ...common, kind: z.literal("event"), event: EventDetails }),
    z.strictObject({ ...common, kind: z.literal("news"), news: NewsDetails }),
  ],
  { error: onCode("invalid_union", m.KIND) },
);
export type ResearchItem = z.infer<typeof ResearchItem>;
