// @vitest-environment node
// The site's data folder (SITE_DATA_DIR) and the variable named by a port-in-use message.
import { createServer, type Server } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { assertPortFree, siteDataDir } from "./site-env";

describe("siteDataDir", () => {
  it("defaults to the data folder under the working directory", () => {
    expect(siteDataDir({}, "/x")).toBe("/x/data");
  });

  it("treats an empty value as unset", () => {
    expect(siteDataDir({ SITE_DATA_DIR: "" }, "/x")).toBe("/x/data");
  });

  it("resolves a relative value against the working directory", () => {
    expect(siteDataDir({ SITE_DATA_DIR: "tmp/site" }, "/x")).toBe("/x/tmp/site");
    expect(siteDataDir({ SITE_DATA_DIR: "../elsewhere" }, "/x/y")).toBe("/x/elsewhere");
  });

  it("keeps an absolute value", () => {
    expect(siteDataDir({ SITE_DATA_DIR: "/var/site-data" }, "/x")).toBe("/var/site-data");
  });
});

describe("assertPortFree names the variable to change", () => {
  let server: Server | undefined;

  afterEach(async () => {
    const open = server;
    server = undefined;
    if (open?.listening) await new Promise<void>((resolve) => open.close(() => resolve()));
  });

  async function holdPort(): Promise<number> {
    const listening = createServer();
    server = listening;
    await new Promise<void>((resolve) => listening.listen(0, "localhost", () => resolve()));
    const address = listening.address();
    if (address === null || typeof address === "string") throw new Error("no port");
    return address.port;
  }

  it("names the variable it is given", async () => {
    const port = await holdPort();
    const failure = assertPortFree(port, "localhost", "CONTENT_PORT");
    await expect(failure).rejects.toThrow(/CONTENT_PORT/);
    await expect(assertPortFree(port, "localhost", "CONTENT_PORT")).rejects.toThrow(String(port));
  });

  it("names SITE_PORT without a third argument", async () => {
    const port = await holdPort();
    await expect(assertPortFree(port, "localhost")).rejects.toThrow(/SITE_PORT/);
  });
});
