// @vitest-environment node
// The content server process: bound to loopback on the port it is given (C28).
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_URL } from "./cli";
import { DEFAULT_PORT, startServer } from "./server";

let running: { close: () => Promise<void> } | undefined;

afterEach(async () => {
  await running?.close();
  running = undefined;
});

describe("startServer", () => {
  it("listens on 127.0.0.1 and answers the status route", async () => {
    const server = await startServer({ port: 0, dbPath: ":memory:" });
    running = server;
    expect(server.address).toBe("127.0.0.1");
    expect(server.port).toBeGreaterThan(0);
    const res = await fetch(`http://127.0.0.1:${server.port}/api/status`);
    expect(res.status).toBe(200);
    expect((await res.json()).total).toBe(0);
  });

  it("is where the CLI looks by default", () => {
    expect(DEFAULT_URL.endsWith(`:${DEFAULT_PORT}`)).toBe(true);
    expect(DEFAULT_PORT).toBe(8788);
  });
});
