/** The human loop: give the factory a task, review a task's screenshots, send feedback. */
import { expect, test } from "@playwright/test";

const ARTIFACT_DIR = process.env.ARTIFACT_DIR ?? "artifacts";
const shot = (name: string) => ({ path: `${ARTIFACT_DIR}/screenshots/dashboard--${name}.png`, fullPage: true });

test("create a task from the dashboard", async ({ page }) => {
  await page.goto("/");
  const table = page.locator('[data-verify-unit="TaskTable"]');
  await expect(table).toHaveAttribute("data-verify-count", /\d+/);
  const before = Number(await table.getAttribute("data-verify-count"));
  await page.screenshot(shot("home"));

  await page.getByLabel("Title").fill("Add a learnings page");
  await page.getByLabel("Details (optional)").fill("List open learnings with their source task");
  await page.getByRole("button", { name: "Add task" }).click();

  await expect(table).toHaveAttribute("data-verify-count", String(before + 1));
  const row = table.locator("tbody tr", { hasText: "Add a learnings page" }).first();
  await expect(row.locator(".status-badge")).toHaveText("backlog");
  await expect(page.getByLabel("Title")).toHaveValue("");
});

test("review screenshots and request changes on one of them", async ({ page }) => {
  await page.goto("/");
  await page.locator("tbody tr", { hasText: "Demo: verify the task board" }).getByRole("link").click();

  const gallery = page.locator('[data-verify-unit="ScreenshotGallery"]');
  await expect(gallery).toHaveAttribute("data-verify-count", "2");
  // Fixture screenshots are served by the API from e2e/fixtures/artifacts.
  const firstImg = gallery.locator(".gallery__thumb img").first();
  await expect.poll(() => firstImg.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);

  await gallery.getByRole("button", { name: "after" }).click();
  await expect(gallery).toHaveAttribute("data-verify-selected", /.+/);
  await expect(page.getByLabel("About screenshot")).not.toHaveValue("");
  await page.screenshot(shot("task-review"));

  await page.getByLabel("Comment").fill("The Add button is greyed out even with text typed");
  await page.getByRole("button", { name: "Request changes" }).click();

  await expect(page.locator("header .status-badge")).toHaveText("implementing");
  await expect(page.locator(".history__feedback").last()).toContainText("Requested changes on after");
  await expect(page.locator(".history__event").last()).toContainText("awaiting merge approval → implementing");
  // No longer waiting on a human: only Comment is offered.
  await expect(page.getByRole("button", { name: "Approve" })).toHaveCount(0);
  await page.screenshot(shot("task-after-feedback"));

  const learnings = await (await page.request.get("/api/learnings")).json();
  expect(learnings[0]).toMatchObject({ source: "human_feedback", summary: "The Add button is greyed out even with text typed" });
});
