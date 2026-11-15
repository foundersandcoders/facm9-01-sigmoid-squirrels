// @vitest-environment node
// The content server's port, read from CONTENT_PORT without loading the server.
import { describe, expect, it } from "vitest";
import { contentPort, DEFAULT_PORT } from "./config";
import { DEFAULT_PORT as SERVER_DEFAULT_PORT } from "./server";

describe("contentPort", () => {
  it("defaults to 8788 when CONTENT_PORT is unset", () => {
    expect(DEFAULT_PORT).toBe(8788);
    expect(contentPort({})).toBe(8788);
  });

  it("is the same default the server exports", () => {
    expect(SERVER_DEFAULT_PORT).toBe(8788);
  });

  it.each([
    ["0", 0],
    ["65535", 65535],
    ["9000", 9000],
  ])("accepts CONTENT_PORT=%s", (value, port) => {
    expect(contentPort({ CONTENT_PORT: value })).toBe(port);
  });

  it.each(["abc", "70000", "65536", "1.5", "-1"])("rejects CONTENT_PORT=%s, naming the variable", (value) => {
    expect(() => contentPort({ CONTENT_PORT: value })).toThrow(/CONTENT_PORT/);
  });
});
