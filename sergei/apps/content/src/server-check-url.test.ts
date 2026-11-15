// @vitest-environment node
// The content server takes a URL checker (`checkUrl`) used instead of the real one, so a process can
// run check runs over invented hosts without the network. Tested over HTTP, as server.test.ts.
import { afterEach, describe, expect, it } from "vitest";
import { demoBrief, validBatches } from "../../../packages/research-contract/fixtures/index";
import { startServer } from "./server";

let running: { close: () => Promise<void> } | undefined;

afterEach(async () => {
  await running?.close();
  running = undefined;
});

const json = (body: unknown) => ({
  method: "POST",
  headers: { "content-type": "application/json", "x-content-actor": "editor-1" },
  body: JSON.stringify(body),
});

describe("startServer with a URL checker", () => {
  it("asks the given checker for each source URL, and the items pass the check run", async () => {
    const asked: string[] = [];
    const server = await startServer({
      port: 0,
      dbPath: ":memory:",
      now: () => new Date("2030-05-04T09:00:00Z"),
      checkUrl: async (url: string) => {
        asked.push(url);
        return { status: 200 };
      },
    });
    running = server;
    const base = `http://127.0.0.1:${server.port}`;

    expect((await fetch(`${base}/api/briefs`, json(demoBrief()))).status).toBe(200);
    const mixed = validBatches().find((candidate) => candidate.name === "mixed")?.batch;
    if (!mixed) throw new Error("no mixed batch");
    const ingest = await fetch(`${base}/api/batches`, json(mixed));
    expect(ingest.status).toBe(200);

    const res = await fetch(`${base}/api/checks`, { method: "POST", headers: { "x-content-actor": "editor-1" } });
    expect(res.status).toBe(200);
    const run = (await res.json()) as { results: { externalId: string; stage: string }[] };
    expect(run.results.map((r) => [r.externalId, r.stage]).sort()).toEqual([
      ["news-example-ferry-timetable-2030", "checked"],
      ["news-example-lantern-evening-2030", "checked"],
    ]);

    expect(asked).toEqual(
      expect.arrayContaining([
        "https://news.example/quay/lantern-evening",
        "https://venue.example/lantern-society/events",
        "https://news.example/transport/ferry-evening-crossings",
        "https://trust.example/notices/summer-timetable",
      ]),
    );
  });
});
