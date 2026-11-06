/** Choosing how autonomous a task is, and seeing the pipeline adapt. */
import { expect, test } from "@playwright/test";

const ARTIFACT_DIR = process.env.ARTIFACT_DIR ?? "artifacts";
const shot = (name: string) => ({ path: `${ARTIFACT_DIR}/screenshots/dashboard--${name}.png`, fullPage: true });

test("pick sign-off only at creation, then switch the task to fully autonomous", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Title").fill("Polish empty states");
  await page.getByRole("radio", { name: /Sign-off only/ }).check();
  await page.getByRole("button", { name: "Add task" }).click();

  const row = page.locator("tbody tr", { hasText: "Polish empty states" });
  await expect(row.locator(".autonomy-badge")).toHaveText("Sign-off only");
  // The form resets to the safe default.
  await expect(page.getByRole("radio", { name: /Supervised/ })).toBeChecked();

  await row.getByRole("link").click();
  const steps = page.locator(".pipeline__steps li");
  await expect(steps).toHaveCount(11);
  await expect(steps.filter({ hasText: "Scope review" })).toHaveCount(0);
  await expect(steps.filter({ hasText: "Sign-off" })).toHaveCount(1);

  await page.getByRole("radio", { name: /Fully autonomous/ }).check();
  await expect(page.locator('[data-verify-unit="PipelineProgress"]')).toHaveAttribute("data-verify-autonomy", "autonomous");
  await expect(steps).toHaveCount(10);
  await expect(page.locator('.pipeline__steps li[data-actor="human"]')).toHaveCount(0);
  const rules = page.locator(".autonomy__rules");
  await expect(rules).toContainText("changes the browser tests that judge the work");
  await expect(rules).toContainText("changes the autonomy policy itself");
  await expect(page.locator('.history__event[data-type="autonomy_changed"]').last()).toContainText("Autonomy Sign-off only → Fully autonomous");
  await page.screenshot(shot("autonomy"));

  const id = page.url().split("/").pop()!;
  const detail = await (await page.request.get(`/api/tasks/${id}`)).json();
  expect(detail.events.at(-1)).toMatchObject({ type: "autonomy_changed", payload: { from: "signoff", to: "autonomous", by: "human" } });
});
