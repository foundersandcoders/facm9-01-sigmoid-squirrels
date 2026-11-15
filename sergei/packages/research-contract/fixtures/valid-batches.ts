// Valid research batches for the demo region. Names, venues and URLs are invented.
import type { ResearchBatch, ResearchItem } from "../src/index";
import { demoBrief, demoRegion } from "./demo";

export interface ValidBatchFixture {
  name: string;
  batch: ResearchBatch;
}

const briefId = demoBrief().briefId;
const regionSlug = demoRegion().slug;

const agent = { name: "events-scout", model: "claude-sonnet-5-5", runId: "run-0001" };

const lanternEvening = {
  schemaVersion: 1,
  externalId: "news-example-lantern-evening-2030",
  kind: "event",
  title: "Lantern evening on the quay",
  summary: "Paper lanterns, a brass band and food stalls along the old quay for one evening.",
  body: "The Lantern Society holds its yearly lantern evening on the old quay, with a brass band from 19:00 and stalls until late.",
  regionSlug,
  categories: ["festival"],
  tags: ["lanterns", "music", "family"],
  sources: [
    {
      url: "https://news.example/quay/lantern-evening",
      title: "Lantern evening returns to the quay",
      publisher: "Quayside Courier",
      retrievedAt: "2030-04-30T10:15:00Z",
      excerpt: "The lantern evening returns on 10 May with a brass band and stalls.",
    },
    {
      url: "https://venue.example/lantern-society/events",
      title: "Our events",
      publisher: "Lantern Society",
      retrievedAt: "2030-04-30T10:20:00+01:00",
      excerpt: "Lantern evening, 10 May, 18:00 to 23:00, free entry.",
    },
  ],
  images: [
    {
      url: "https://img.example/lantern-evening.jpg",
      alt: "Paper lanterns over the quay at dusk",
      credit: "Ada Fenwick",
      licence: "CC BY 4.0",
    },
  ],
  confidence: 0.9,
  researchedAt: "2030-04-30T10:30:00Z",
  agent,
  event: {
    startsAt: "2030-05-10T18:00:00+01:00",
    endsAt: "2030-05-10T23:00:00+01:00",
    allDay: false,
    venue: { name: "The old quay", address: "Quay Walk", lat: 52.45, lng: -1.55 },
    price: "free",
    bookingUrl: "https://venue.example/lantern-society/book",
    organiser: "Lantern Society",
  },
} satisfies ResearchItem;

const ferryTimetable = {
  schemaVersion: 1,
  externalId: "news-example-ferry-timetable-2030",
  kind: "news",
  title: "Summer ferry timetable adds evening crossings",
  summary: "The Quay Trust adds two evening crossings to the summer ferry timetable from June.",
  body: "From 1 June the ferry runs two extra crossings each evening, the Quay Trust said, after a trial last summer.",
  regionSlug,
  categories: ["transport"],
  tags: ["ferry", "timetable"],
  sources: [
    {
      url: "https://news.example/transport/ferry-evening-crossings",
      title: "Evening ferry crossings confirmed",
      publisher: "Quayside Courier",
      retrievedAt: "2030-05-02T09:00:00Z",
      excerpt: "Two evening crossings will be added from 1 June.",
    },
    {
      url: "https://trust.example/notices/summer-timetable",
      title: "Summer timetable",
      publisher: "Quay Trust",
      retrievedAt: "2030-05-02T09:05:00+01:00",
      excerpt: "The summer timetable starts on 1 June.",
    },
  ],
  images: [
    {
      url: "https://img.example/ferry.jpg",
      alt: "The ferry leaving the quay",
      credit: "Quay Trust",
      licence: "CC BY-SA 4.0",
    },
  ],
  confidence: 0.8,
  researchedAt: "2030-05-02T09:30:00Z",
  agent,
  news: {
    happenedAt: "2030-05-02T08:00:00+01:00",
    location: "Quay Trust offices",
    people: ["Ada Fenwick"],
    organisations: ["Quay Trust"],
  },
} satisfies ResearchItem;

const oneSource = (slug: string, excerpt: string) => [
  {
    url: `https://news.example/listings/${slug}`,
    title: "What's on",
    publisher: "Quayside Courier",
    retrievedAt: "2030-05-03T12:00:00Z",
    excerpt,
  },
];

const fullFreeEvent = {
  schemaVersion: 1,
  externalId: "news-example-reading-hour",
  kind: "event",
  title: "Story hour at the reading room",
  summary: "A free story hour for children at the reading room.",
  body: "Volunteers read stories for children aged four to eight.",
  regionSlug,
  categories: ["family"],
  tags: ["stories", "children"],
  sources: oneSource("reading-hour", "Free story hour every Saturday morning."),
  confidence: 0.85,
  researchedAt: "2030-05-03T12:05:00Z",
  agent,
  event: {
    startsAt: "2030-05-11T10:00:00Z",
    endsAt: "2030-05-11T11:00:00Z",
    allDay: false,
    venue: { name: "The reading room", address: "4 Lamp Lane", lat: 52.44, lng: -1.51 },
    price: "free",
    bookingUrl: "https://venue.example/reading-room/story-hour",
    organiser: "Friends of the Reading Room",
  },
} satisfies ResearchItem;

const pricedEvent = {
  schemaVersion: 1,
  externalId: "news-example-organ-recital",
  kind: "event",
  title: "Organ recital",
  summary: "An evening organ recital.",
  body: "An hour of organ music.",
  regionSlug,
  categories: ["music"],
  tags: [],
  sources: oneSource("organ-recital", "Organ recital, tickets 5 to 12."),
  confidence: 0.6,
  researchedAt: "2030-05-03T12:10:00+01:00",
  agent: { name: "events-scout", model: "claude-sonnet-5-5" },
  event: {
    startsAt: "2030-05-15T19:30:00+01:00",
    allDay: false,
    venue: { name: "Chapel of the Bell" },
    price: { min: 5, max: 12, currency: "GBP" },
  },
} satisfies ResearchItem;

const allDayEvent = {
  ...pricedEvent,
  externalId: "news-example-craft-fair",
  title: "Craft fair",
  summary: "A day of craft stalls on the green.",
  body: "Forty makers sell their work on the green.",
  sources: oneSource("craft-fair", "Craft fair on the green, all day."),
  event: {
    startsAt: "2030-05-18T00:00:00+01:00",
    endsAt: "2030-05-19T00:00:00+01:00",
    allDay: true,
    venue: { name: "The green" },
    price: "free",
  },
} satisfies ResearchItem;

const bareNews = {
  schemaVersion: 1,
  externalId: "news-example-library-hours",
  kind: "news",
  title: "Library opening hours change",
  summary: "The library opens an hour later on Mondays.",
  body: "From next week the library opens at 10:00 on Mondays.",
  regionSlug,
  categories: ["community"],
  tags: ["library"],
  sources: oneSource("library-hours", "The library will open at 10:00 on Mondays."),
  confidence: 0.7,
  researchedAt: "2030-05-04T08:00:00Z",
  agent: { name: "news-scout", model: "claude-haiku-5-5" },
  news: { happenedAt: "2030-05-03T16:00:00Z" },
} satisfies ResearchItem;

const batches = [
  { name: "mixed", batch: { schemaVersion: 1, briefId, items: [lanternEvening, ferryTimetable] } },
  {
    name: "optional-fields",
    batch: {
      schemaVersion: 1,
      briefId,
      items: [fullFreeEvent, pricedEvent, allDayEvent, ferryTimetable, bareNews],
    },
  },
] satisfies ValidBatchFixture[];

export function validBatches(): ValidBatchFixture[] {
  return structuredClone(batches) as ValidBatchFixture[];
}
