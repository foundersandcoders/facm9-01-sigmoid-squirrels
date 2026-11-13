/** The human loop: give the factory a task, decide on an escalated task, pick models, watch agent runs. */
import { expect, test } from "@playwright/test";

const ARTIFACT_DIR = process.env.ARTIFACT_DIR ?? "artifacts";
const shot = (name: string) => ({ path: `${ARTIFACT_DIR}/screenshots/dashboard--${name}.png`, fullPage: true });

test("create a task from the dashboard", async ({ page }) => {
  await page.goto("/");
  const table = page.locator('[data-verify-unit="TaskTable"]');
  await expect(table).toHaveAttribute("data-verify-count", /\d+/);
  const before = Number(await table.getAttribute("data-verify-count"));
  // The seeded e2e server has no orchestrator loop or has one; either way the switch says which.
  await expect(page.locator(".orchestrator__state")).toHaveText(/^(on|off|not available)$/);
  await page.screenshot(shot("home"));

  await page.getByLabel("Title").fill("Add a learnings page");
  await page.getByLabel("Details (optional)").fill("List open learnings with their source task");
  await page.getByLabel("Ticket (optional)").fill("#99");
  await expect(page.getByLabel("Model level")).toHaveValue("deep");
  await page.getByLabel("Model level").selectOption("fast");
  await page.getByRole("button", { name: "Add task" }).click();

  await expect(table).toHaveAttribute("data-verify-count", String(before + 1));
  const row = table.locator("tbody tr", { hasText: "Add a learnings page" }).filter({ hasText: "#99" });
  await expect(row.locator(".status-badge")).toHaveText("backlog");
  await expect(row.locator(".task-table__ticket")).toHaveText("#99");
  await expect(row.locator(".level-badge")).toHaveText("Fast");
  await expect(row.locator(".task-table__attempts")).toHaveText("0");
  await expect(row.locator(".task-table__cost")).toHaveText("$0.00");
  // The form resets to the defaults.
  await expect(page.getByLabel("Title")).toHaveValue("");
  await expect(page.getByLabel("Ticket (optional)")).toHaveValue("");
  await expect(page.getByLabel("Model level")).toHaveValue("deep");
});

test("an escalated task shows why, and requesting changes on a screenshot sends it back to implement", async ({ page }) => {
  await page.goto("/");
  await page.locator("tbody tr", { hasText: "Demo: verify the task board" }).getByRole("link").click();

  const panel = page.locator('[data-verify-unit="FeedbackPanel"]');
  await expect(panel).toHaveAttribute("data-verify-escalated", "true");
  await expect(panel.locator(".decision__reason")).toHaveText(
    "Implement failed 3 times: the locked test 'AC-2 empty board shows a hint' still fails (expected 'No tasks yet', got '').",
  );
  await expect(panel.locator(".decision__questions li")).toHaveCount(2);
  await expect(page.getByRole("button", { name: "Retry stage" })).toBeEnabled();
  await expect(page.getByRole("button", { name: "Request changes" })).toBeDisabled();
  await expect(page.locator(".task-notes__reasons li")).toHaveText(["Changes the browser tests that judge the work"]);

  const gallery = page.locator('[data-verify-unit="ScreenshotGallery"]');
  await expect(gallery).toHaveAttribute("data-verify-count", "2");
  // Fixture screenshots are served by the API from e2e/fixtures/artifacts.
  const firstImg = gallery.locator(".gallery__thumb img").first();
  await expect.poll(() => firstImg.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);

  await gallery.getByRole("button", { name: "after" }).click();
  await expect(gallery).toHaveAttribute("data-verify-selected", /.+/);
  await expect(page.getByLabel("About screenshot")).not.toHaveValue("");
  await page.screenshot(shot("task-escalated"));

  await page.getByLabel("Comment").fill("The Add button is greyed out even with text typed");
  await page.getByRole("button", { name: "Request changes" }).click();

  await expect(page.locator("header .status-badge")).toHaveText("implementing");
  await expect(page.locator(".history__feedback").last()).toContainText("Requested changes on after");
  await expect(page.locator(".history__event").last()).toContainText("escalated → implementing");
  // No longer escalated: no decision card, only Comment is offered.
  await expect(page.getByRole("button", { name: "Retry stage" })).toHaveCount(0);
  await expect(panel.locator(".decision")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Comment", exact: true })).toBeVisible();
  await page.screenshot(shot("task-after-feedback"));

  // The comment goes to the implement phase as feedback; it is not saved as a learning (v2 lesson 37).
  const detail = await (await page.request.get(`/api/tasks/${encodeURIComponent(page.url().split("/").pop() ?? "")}`)).json();
  expect(detail.task.context.feedback).toContain("A person asked for changes: The Add button is greyed out even with text typed");
});

test("a task in implement lists its agent runs and decisions, and its model level can be changed", async ({ page }) => {
  await page.goto("/");
  await page.locator("tbody tr", { hasText: "Tidy dashboard spacing" }).getByRole("link").click();

  const runs = page.locator('[data-verify-unit="AgentRunList"]');
  await expect(runs).toHaveAttribute("data-verify-count", "7");
  await expect(runs).toHaveAttribute("data-verify-running", "1");
  // Newest first: the running implement run is on top.
  await expect(runs.locator(".agent-run").first()).toHaveAttribute("data-status", "running");
  await expect(page.locator(".task-notes__decision")).toHaveCount(1);
  await expect(page.locator('[data-verify-unit="FeedbackPanel"] .decision')).toHaveCount(0);

  const picker = page.locator('[data-verify-unit="ModelPicker"]');
  await expect(picker).toHaveAttribute("data-verify-level", "fast");
  await picker.getByLabel("Model level").selectOption("balanced");
  await expect(picker).toHaveAttribute("data-verify-level", "balanced");
  await expect(picker.locator('tr[data-phase="scoping"] .models__model')).toHaveText("claude-opus-5-5");
  await expect(picker.locator('tr[data-phase="implementing"] .models__model')).toHaveText("claude-sonnet-5-5");
  await expect(page.locator('.history__event[data-type="models_changed"]').last()).toContainText("Models Fast → Balanced");
  await page.screenshot(shot("task-implementing"));

  await page.goto("/");
  await expect(page.locator("tbody tr", { hasText: "Tidy dashboard spacing" }).locator(".level-badge")).toHaveText("Balanced");
});
