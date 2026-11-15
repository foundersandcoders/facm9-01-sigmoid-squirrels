// The demo region and its brief. The region is invented; only fixtures name it.
import type { Region, ResearchBrief } from "../src/index";

const region = {
  slug: "marrowmere",
  name: "Marrowmere",
  timeZone: "Europe/London",
  locale: "en-GB",
  country: "GB",
  boundingBox: { west: -1.62, south: 52.41, east: -1.48, north: 52.49 },
} satisfies Region;

const brief = {
  briefId: "brief-marrowmere-2030-05",
  region,
  kinds: ["event", "news"],
  topics: ["music", "markets", "local council"],
  window: { from: "2030-05-01T00:00:00+01:00", to: "2030-06-01T00:00:00+01:00" },
  maxItems: 25,
  language: "en",
  excludeUrls: ["https://news.example/marrowmere/old-story"],
  issuedAt: "2030-04-30T09:00:00Z",
} satisfies ResearchBrief;

export function demoRegion(): Region {
  return structuredClone(region) as Region;
}

export function demoBrief(): ResearchBrief {
  return structuredClone(brief) as ResearchBrief;
}
