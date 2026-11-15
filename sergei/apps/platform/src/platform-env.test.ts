// @vitest-environment node
// The start command's decisions: an environment in, the two children to start out.
import { describe, expect, it } from "vitest";
import { DEFAULT_PORT as CONTENT_DEFAULT_PORT } from "../../content/src/server";
import { sitePort } from "../../site/src/lib/site-env";
import { planPlatform, PlatformConfigError, type ChildSpec, type PlatformPlan } from "./platform-env";

function child(plan: PlatformPlan, name: "site" | "content"): ChildSpec {
  const found = plan.children.find((spec: ChildSpec) => spec.name === name);
  if (!found) throw new Error(`no ${name} child`);
  return found;
}

describe("planPlatform", () => {
  it("uses each part's default port when none is set", () => {
    const plan = planPlatform({});
    expect(plan.sitePort).toBe(sitePort({}));
    expect(plan.contentPort).toBe(CONTENT_DEFAULT_PORT);
    expect(plan.sitePort).toBe(4321);
    expect(plan.contentPort).toBe(8788);
    expect(child(plan, "site").env.SITE_PORT).toBe("4321");
    expect(child(plan, "content").env.CONTENT_PORT).toBe("8788");
  });

  it("points the content server at the site's port by default", () => {
    expect(child(planPlatform({}), "content").env.EMDASH_URL).toBe("http://127.0.0.1:4321");
  });

  it("gives each child its configured port and the content server the site's address", () => {
    const plan = planPlatform({ SITE_PORT: "5001", CONTENT_PORT: "5002" });
    expect(plan.sitePort).toBe(5001);
    expect(plan.contentPort).toBe(5002);
    expect(child(plan, "site").env.SITE_PORT).toBe("5001");
    expect(child(plan, "content").env.CONTENT_PORT).toBe("5002");
    expect(child(plan, "content").env.EMDASH_URL).toBe("http://127.0.0.1:5001");
  });

  it("keeps EMDASH_URL when it is set", () => {
    const plan = planPlatform({ SITE_PORT: "5001", EMDASH_URL: "http://cms.internal:9000" });
    expect(child(plan, "content").env.EMDASH_URL).toBe("http://cms.internal:9000");
  });

  it("derives EMDASH_URL when it is set but empty", () => {
    const plan = planPlatform({ SITE_PORT: "5001", EMDASH_URL: "" });
    expect(child(plan, "content").env.EMDASH_URL).toBe("http://127.0.0.1:5001");
  });

  describe.each(["SITE_PORT", "CONTENT_PORT"])("%s", (variable) => {
    it.each(["abc", "0", "65536", "1.5"])(`refuses ${variable}=%s, naming the variable`, (value) => {
      const attempt = () => planPlatform({ [variable]: value });
      expect(attempt).toThrow(PlatformConfigError);
      expect(attempt).toThrow(new RegExp(variable));
    });
  });

  it("refuses equal ports, naming both variables", () => {
    const attempt = () => planPlatform({ SITE_PORT: "6000", CONTENT_PORT: "6000" });
    expect(attempt).toThrow(PlatformConfigError);
    expect(attempt).toThrow(/SITE_PORT/);
    expect(attempt).toThrow(/CONTENT_PORT/);
  });

  it("refuses a CONTENT_PORT equal to the site's default port", () => {
    expect(() => planPlatform({ CONTENT_PORT: "4321" })).toThrow(PlatformConfigError);
  });

  it("passes every other variable to both children unchanged", () => {
    const others = {
      CONTENT_DB: "/tmp/p/content.duckdb",
      CONTENT_SLOTS: "/tmp/p/slots.json",
      REGION_CONFIG: "/tmp/p/region.json",
      CONTENT_CYCLE_INTERVAL_MS: "0",
      CONTENT_URL_TIMEOUT_MS: "2500",
      SITE_DATA_DIR: "/tmp/p/site",
      EMDASH_AUTH_SECRET: "auth-secret-value",
      PATH: "/usr/bin:/bin",
    };
    const plan = planPlatform({ SITE_PORT: "5001", CONTENT_PORT: "5002", ...others });
    for (const spec of plan.children) {
      for (const [name, value] of Object.entries(others)) expect(spec.env[name]).toBe(value);
    }
  });

  it("passes EMDASH_TOKEN to the content server when it is set", () => {
    const plan = planPlatform({ EMDASH_TOKEN: "token-from-the-environment" });
    expect(child(plan, "content").env.EMDASH_TOKEN).toBe("token-from-the-environment");
  });

  it("adds no EMDASH_TOKEN when none is set", () => {
    const plan = planPlatform({ SITE_PORT: "5001" });
    for (const spec of plan.children) expect(Object.keys(spec.env)).not.toContain("EMDASH_TOKEN");
  });

  it("starts the site first, then the content server, through the root scripts", () => {
    const plan = planPlatform({});
    expect(plan.children.map((spec: ChildSpec) => [spec.name, spec.command, spec.args])).toEqual([
      ["site", "pnpm", ["run", "site:dev"]],
      ["content", "pnpm", ["run", "content:server"]],
    ]);
  });

  it("does not change the environment it is given", () => {
    const env = { SITE_PORT: "5001", CONTENT_PORT: "5002" };
    planPlatform(env);
    expect(env).toEqual({ SITE_PORT: "5001", CONTENT_PORT: "5002" });
  });
});
