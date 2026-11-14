// @vitest-environment node
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { assertPortFree, ensureSecrets, sitePort } from "./site-env";

describe("sitePort", () => {
  it("defaults to 4321 when SITE_PORT is unset or empty", () => {
    expect(sitePort({})).toBe(4321);
    expect(sitePort({ SITE_PORT: "" })).toBe(4321);
  });

  it("uses SITE_PORT when it is a valid port", () => {
    expect(sitePort({ SITE_PORT: "4400" })).toBe(4400);
    expect(sitePort({ SITE_PORT: "65535" })).toBe(65535);
    expect(sitePort({ SITE_PORT: "1" })).toBe(1);
  });

  it.each(["abc", "0", "70000", "65536", "43.5", "-1"])("rejects SITE_PORT=%s, naming the variable", (value) => {
    expect(() => sitePort({ SITE_PORT: value })).toThrow(/SITE_PORT/);
  });
});

describe("ensureSecrets", () => {
  let root: string;
  let dir: string;
  const names = ["EMDASH_AUTH_SECRET", "EMDASH_PREVIEW_SECRET"] as const;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "site-env-test-"));
    dir = join(root, "data");
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("generates a long hex value for each name and stores it in a private file", () => {
    const secrets = ensureSecrets({ names, env: {}, dir });
    for (const name of names) expect(secrets[name]).toMatch(/^[0-9a-f]{64,}$/);
    const file = join(dir, "secrets.json");
    expect(existsSync(file)).toBe(true);
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it("gives different names different values", () => {
    const secrets = ensureSecrets({ names, env: {}, dir });
    expect(secrets.EMDASH_AUTH_SECRET).not.toBe(secrets.EMDASH_PREVIEW_SECRET);
  });

  it("returns the same values on a second call without rewriting them", () => {
    const first = ensureSecrets({ names, env: {}, dir });
    const file = join(dir, "secrets.json");
    const before = readFileSync(file, "utf8");
    const second = ensureSecrets({ names, env: {}, dir });
    expect(second).toEqual(first);
    expect(readFileSync(file, "utf8")).toBe(before);
  });

  it("returns the environment value when set, and does not store it", () => {
    const fromEnv = "value-from-the-environment-1234567890";
    const secrets = ensureSecrets({ names, env: { EMDASH_AUTH_SECRET: fromEnv }, dir });
    expect(secrets.EMDASH_AUTH_SECRET).toBe(fromEnv);
    expect(secrets.EMDASH_PREVIEW_SECRET).toMatch(/^[0-9a-f]{64,}$/);
    const file = join(dir, "secrets.json");
    const stored = existsSync(file) ? readFileSync(file, "utf8") : "";
    expect(stored).not.toContain(fromEnv);
  });

  it("treats an empty environment value as unset", () => {
    const secrets = ensureSecrets({ names: ["EMDASH_AUTH_SECRET"], env: { EMDASH_AUTH_SECRET: "" }, dir });
    expect(secrets.EMDASH_AUTH_SECRET).toMatch(/^[0-9a-f]{64,}$/);
  });

  it("generates a name added later and keeps the earlier one", () => {
    const first = ensureSecrets({ names: ["EMDASH_AUTH_SECRET"], env: {}, dir });
    const both = ensureSecrets({ names, env: {}, dir });
    expect(both.EMDASH_AUTH_SECRET).toBe(first.EMDASH_AUTH_SECRET);
    expect(both.EMDASH_PREVIEW_SECRET).toMatch(/^[0-9a-f]{64,}$/);
    expect(ensureSecrets({ names, env: {}, dir })).toEqual(both);
  });

  it("creates the folder when it is missing", () => {
    const nested = join(root, "a", "b", "data");
    ensureSecrets({ names, env: {}, dir: nested });
    expect(existsSync(join(nested, "secrets.json"))).toBe(true);
  });
});

describe("assertPortFree", () => {
  let server: Server | undefined;

  afterEach(async () => {
    const open = server;
    server = undefined;
    if (open?.listening) await new Promise<void>((resolve) => open.close(() => resolve()));
  });

  it("rejects, naming the port, while something listens there, and resolves once it closes", async () => {
    const listening = createServer();
    server = listening;
    await new Promise<void>((resolve) => listening.listen(0, "localhost", () => resolve()));
    const address = listening.address();
    if (address === null || typeof address === "string") throw new Error("no port");
    const port = address.port;

    await expect(assertPortFree(port)).rejects.toThrow(String(port));

    await new Promise<void>((resolve) => listening.close(() => resolve()));
    await expect(assertPortFree(port)).resolves.toBeUndefined();
  });
});
