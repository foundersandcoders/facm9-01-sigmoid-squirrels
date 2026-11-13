/**
 * What each agent phase gets: prompt, tools, output schema, budget (BUILD-SPEC v2 §4, §5.4, §15).
 * Pure: builds `ClaudeCall`s, runs nothing.
 */
import type { Task } from "../shared/api";
import type { Phase } from "../shared/models";
import type { ClaudeCall } from "./claude";

export type AgentStage = "scoping" | "design" | "test_writing" | "implementing" | "reviewing" | "browser_check" | "pr";

export type BrowserStep = { criterion: string; path: string; steps: string };

export interface PhaseContext {
  model: string;
  feedback: string[];
  lockedFiles: string[];
  browserUrl: string;
  browserPlan: BrowserStep[];
  /** The Playwright MCP server entry for the browser check (a pinned package, started outside the repo). */
  browserMcp?: Record<string, unknown> | undefined;
  /** Pre-tool-use hook settings that refuse edits to locked files (implement only). */
  settings?: object | undefined;
}

/** USD per run (v2 §15). */
export const BUDGETS: Record<Phase, number> = {
  scoping: 3,
  design: 4,
  test_writing: 5,
  implementing: 8,
  reviewing: 3,
  browser_check: 5,
  pr: 1.5,
  decider: 1.5,
  retro: 0.5,
};

const READ = ["Read", "Grep", "Glob", "Bash(git diff:*)", "Bash(git log:*)", "Bash(git status:*)", "Bash(git show:*)", "Bash(gh issue view:*)"];
const WRITE_DOCS = ["Write(docs/designs/**)", "Edit(docs/designs/**)"];
const CODE = [
  ...READ,
  "Write",
  "Edit",
  "Bash(pnpm test:*)",
  "Bash(pnpm exec vitest:*)",
  "Bash(pnpm typecheck)",
  "Bash(pnpm exec tsc:*)",
  "Bash(pnpm lint:*)",
  "Bash(pnpm exec oxlint:*)",
];

/** Tools no phase gets (v2 §5.4). A deny wins over an allow. */
export const DENY = [
  "AskUserQuestion",
  "Task",
  "Agent",
  "WebFetch",
  "WebSearch",
  "Bash(git commit:*)",
  "Bash(git push:*)",
  "Bash(git reset:*)",
  "Bash(git checkout:*)",
  "Bash(git switch:*)",
  "Bash(git rebase:*)",
  "Bash(git -C:*)",
  "Bash(gh pr:*)",
  "Bash(gh api:*)",
  "Bash(gh issue create:*)",
  "Bash(gh issue edit:*)",
  "Bash(gh issue close:*)",
  "Bash(gh issue comment:*)",
  "Bash(pnpm install:*)",
  "Bash(pnpm add:*)",
  "Bash(pnpm dev:*)",
  "Bash(npm:*)",
  "Bash(npx:*)",
];

const str = { type: "string" } as const;
const strs = { type: "array", items: str } as const;
const obj = (properties: Record<string, unknown>, required: string[]) => ({ type: "object", properties, required, additionalProperties: false });

export const SCHEMAS = {
  scoping: obj(
    { title: str, summary: str, solutionDoc: str, questions: strs, needsBrowser: { type: "boolean" }, ticketType: { enum: ["task", "fix"] } },
    ["title", "summary", "solutionDoc", "questions", "needsBrowser", "ticketType"],
  ),
  design: obj(
    {
      summary: str,
      tasksDoc: str,
      questions: strs,
      needsBrowser: { type: "boolean" },
      browserPath: str,
      browserPlan: { type: "array", items: obj({ criterion: str, path: str, steps: str }, ["criterion", "path", "steps"]) },
    },
    ["summary", "tasksDoc", "questions", "needsBrowser", "browserPath", "browserPlan"],
  ),
  test_writing: obj({ summary: str, testFiles: strs, noTestsReason: str, questions: strs }, ["summary", "testFiles", "questions"]),
  implementing: obj({ summary: str, questions: strs, followUps: strs, testFixes: strs }, ["summary", "questions", "followUps"]),
  reviewing: obj({ verdict: { enum: ["approve", "request_changes"] }, summary: str, blocking: strs }, ["verdict", "summary", "blocking"]),
  browser_check: obj(
    {
      summary: str,
      blocked: { type: "boolean" },
      criteria: {
        type: "array",
        items: obj({ criterion: str, pass: { type: "boolean" }, untestable: { type: "boolean" }, evidence: str, screenshots: strs }, [
          "criterion",
          "pass",
          "evidence",
          "screenshots",
        ]),
      },
    },
    ["summary", "blocked", "criteria"],
  ),
  pr: obj({ title: str, body: str }, ["title", "body"]),
  decider: obj(
    { summary: str, decisions: { type: "array", items: obj({ question: str, answer: str, needsHuman: { type: "boolean" } }, ["question", "answer", "needsHuman"]) } },
    ["summary", "decisions"],
  ),
} as const;

function slug(task: Task): string {
  const base = task.ticketKey ? `issue-${task.ticketKey.replace(/\D/g, "")}` : task.title;
  return base.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 50) || task.id.slice(0, 8);
}

export const docPaths = (task: Task) => ({
  solution: `docs/designs/${slug(task)}-solution.md`,
  tasks: `docs/designs/${slug(task)}-tasks.md`,
});

function ticket(task: Task): string {
  const issue = task.ticketKey ? `GitHub issue ${task.ticketKey}. Read it with \`gh issue view ${task.ticketKey.replace(/\D/g, "")}\`.\n` : "";
  return `## The ticket\n\n${issue}Title: ${task.title}\n${task.description ? `\n${task.description}\n` : ""}`;
}

function feedbackBlock(feedback: string[]): string {
  // Every phase that can loop prints its feedback (v2 lesson 13).
  if (feedback.length === 0) return "";
  return `\n## Feedback from the last attempt. Address every item\n\n${feedback.map((f) => `- ${f}`).join("\n")}\n`;
}

function lockedBlock(locked: string[]): string {
  if (locked.length === 0) return "";
  return `\n## Locked test files. Do not edit them\n\n${locked.map((f) => `- ${f}`).join("\n")}\n`;
}

const PROMPTS: Record<AgentStage, (task: Task, ctx: PhaseContext) => string> = {
  scoping: (task) => {
    const d = docPaths(task);
    return `# Phase: scoping\n\nTurn the ticket into a solution doc with testable acceptance criteria. Write it to \`${d.solution}\`. The factory already checked that no open pull request or commit on the base branch covers this ticket.\n\nIf the ticket leaves something open that the code and the repository docs do not settle, list it in \`questions\`. Set \`needsBrowser\` when the change has a visible effect in the app. Do not propose ticket changes; put suggested wording in the solution doc.\n\n${ticket(task)}`;
  },
  design: (task) => {
    const d = docPaths(task);
    return `# Phase: design\n\nRead the solution doc \`${d.solution}\`. Decide how to build it and write the task list to \`${d.tasks}\`: files to change, types, the tests to write.\n\nIf the change is visible, write a browser plan: one entry per acceptance criterion, with the page path and the steps to reach the state to check. Use pages and data that exist in the local app.\n\n${ticket(task)}`;
  },
  test_writing: (task) => {
    const d = docPaths(task);
    return `# Phase: test writing\n\nRead \`${d.tasks}\`. Write tests that fail now and pass once the change is made. Do not change production code. Return the test file paths from the repository root.\n\nThe factory type-checks your tests (errors for code that does not exist yet are allowed), runs them to confirm they fail, then locks them. If no useful unit test exists for this change, return no files and say why in \`noTestsReason\`.\n\n${ticket(task)}`;
  },
  implementing: (task) => {
    const d = docPaths(task);
    return `# Phase: implement\n\nMake the locked tests pass and finish the task list in \`${d.tasks}\`. Run the tests, the type checker and the linter yourself as you go; the factory runs them again afterwards against the merge base.\n\nIf a locked test is wrong in a way no correct implementation can pass, describe each problem in \`testFixes\` and stop. List work for a later ticket in \`followUps\`.\n\n${ticket(task)}`;
  },
  reviewing: (task) =>
    `# Phase: review\n\nYou can only read. Review the change against the base branch: run \`git diff\` with the merge base. Check correctness, integration risk and simplicity against the ticket and \`${docPaths(task).solution}\`.\n\nReturn \`approve\` with no blocking items, or \`request_changes\` with each blocking item as \`file:line\` and the problem. Style preferences are not blocking.\n\n${ticket(task)}`,
  browser_check: (task, ctx) => {
    const plan = ctx.browserPlan.map((p, i) => `${i + 1}. ${p.criterion}\n   Page: ${p.path}\n   Steps: ${p.steps}`).join("\n");
    return `# Phase: browser check\n\nThe app runs at ${ctx.browserUrl}. Check each acceptance criterion in the browser, following the plan. Explore only when a step fails.\n\nTake one screenshot per criterion and return its file name. Mark a criterion \`untestable\` when the local app lacks the role or data it needs, and name the test that covers it. Set \`blocked\` only when the app does not load or sign-in fails.\n\n## Plan\n\n${plan || "No plan: check the acceptance criteria in the solution doc."}\n\n${ticket(task)}`;
  },
  pr: (task) =>
    `# Phase: pull request text\n\nWrite the pull request title and body for the change on this branch (read it with \`git diff\` against the merge base). Explain what changed and why, and how it was checked. Do not add an attribution line; the factory adds its own footer.\n\n${ticket(task)}`,
};

const TOOLS: Record<AgentStage, string[]> = {
  scoping: [...READ, ...WRITE_DOCS],
  design: [...READ, ...WRITE_DOCS],
  test_writing: CODE,
  implementing: CODE,
  reviewing: READ,
  browser_check: [...READ, "mcp__playwright"],
  pr: READ,
};

export function phaseCall(stage: AgentStage, task: Task, ctx: PhaseContext): ClaudeCall {
  const prompt = PROMPTS[stage](task, ctx) + lockedBlock(stage === "implementing" ? ctx.lockedFiles : []) + feedbackBlock(ctx.feedback);
  return {
    prompt,
    allowedTools: TOOLS[stage],
    disallowedTools: DENY,
    mcpServers: stage === "browser_check" && ctx.browserMcp ? { playwright: ctx.browserMcp } : {},
    outputSchema: SCHEMAS[stage],
    maxBudgetUsd: BUDGETS[stage],
    settings: stage === "implementing" ? ctx.settings : undefined,
    model: ctx.model,
  };
}

/**
 * The decider answers another phase's questions (v2 §6). Read-only. It sets `needsHuman` only when nothing
 * in the ticket, the code or the repo rules settles a question and a wrong answer would be costly to undo.
 */
export function deciderCall(task: Task, ctx: PhaseContext, stage: AgentStage, questions: string[], summary: string): ClaudeCall {
  const prompt = `# Phase: decider\n\nThe ${stage} phase stopped with questions. Answer each one so the work can continue without a person.\n\nRead the ticket, the solution doc (\`${docPaths(task).solution}\`, if it exists), the repository's docs and instructions files, and the existing code. Prefer the smallest change that meets the acceptance criteria. Give each answer with its reason.\n\nSet \`needsHuman\` only when nothing in the ticket, the code or the repository rules settles the question AND a wrong answer would cost more than one review round to undo: money, legal text, security, stored data.\n\n## The ${stage} phase's summary\n\n${summary || "(none)"}\n\n## Questions\n\n${questions.map((q, i) => `${i + 1}. ${q}`).join("\n")}\n\n${ticket(task)}`;
  return {
    prompt,
    allowedTools: READ,
    disallowedTools: DENY,
    mcpServers: {},
    outputSchema: SCHEMAS.decider,
    maxBudgetUsd: BUDGETS.decider,
    model: ctx.model,
  };
}

/** Claude Code settings with a PreToolUse hook that refuses edits to the files listed in `lockedListFile` (v2 §4.7). */
export function lockedFilesSettings(lockedListFile: string, guardScript: string): object {
  return {
    hooks: {
      PreToolUse: [
        {
          matcher: "Write|Edit|MultiEdit|NotebookEdit",
          hooks: [{ type: "command", command: `node ${JSON.stringify(guardScript)} ${JSON.stringify(lockedListFile)}` }],
        },
      ],
    },
  };
}
