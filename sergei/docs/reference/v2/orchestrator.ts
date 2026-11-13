// Reference: the v2 implementation's orchestrator, as shared on 2026-11-13.
// Not compiled or linted here (it imports modules this repo does not have yet). Port it into server/ for M2.
// Names specific to that codebase: "dev2" is its local environment, "jira_key" its ticket key.
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  unlinkSync,
  writeFileSync
} from "node:fs"
import { basename, isAbsolute, join, relative } from "node:path"
import type { FactoryDb } from "../server/db.ts"
import type { Task } from "../shared/api.ts"
import {
  afterFailure,
  afterPrReview,
  afterSuccess
} from "../shared/lifecycle.ts"
import type { Stage } from "../shared/lifecycle.ts"
import { classifyRisk } from "../shared/risk.ts"
import type { FileChange, RiskPolicy, RiskResult } from "../shared/risk.ts"
import { LearningsFile } from "./claude.ts"
import type { ClaudeCall, ClaudeResult } from "./claude.ts"
import type { Dev2Controller } from "./dev2.ts"
import { waitUntil } from "./dev2.ts"
import { branchFor } from "./git.ts"
import type { PrStatus } from "./git.ts"
import { lockedFilesSettings } from "./guard.ts"
import type { Models } from "../shared/api.ts"
import {
  beforeCaptureCall,
  deciderCall,
  FetchAttachmentScript,
  phaseCall,
  questionCall,
  retroCall
} from "./phases.ts"
import type { AgentStage, BrowserStep, PhaseContext } from "./phases.ts"
import type { VerifyResult } from "./verify.ts"

export type Effects = {
  claude(
    call: ClaudeCall,
    options: { cwd: string; runDir: string }
  ): Promise<ClaudeResult>
  createWorktree(
    task: Task,
    base?: string
  ): Promise<{ branch: string; worktree: string }>
  prepareBase(worktree: string, base?: string): Promise<string>
  branchHead(branch: string): Promise<string>
  restack(
    worktree: string,
    branch: string,
    fromSha: string
  ): Promise<{ conflicts: string[] }>
  pushRestacked(
    worktree: string,
    branch: string,
    message: string
  ): Promise<void>
  retargetPr(worktree: string, pr: number, base: string): Promise<void>
  renameBranch(worktree: string, from: string, to: string): Promise<void>
  diff(worktree: string, base?: string): Promise<FileChange[]>
  roundDiff(worktree: string): Promise<FileChange[]>
  verify(
    worktree: string,
    changes: FileChange[],
    base?: string
  ): Promise<VerifyResult>
  typecheckTests(
    worktree: string,
    files: string[],
    base?: string
  ): Promise<VerifyResult>
  runTests(
    worktree: string,
    files: string[]
  ): Promise<{ ok: boolean; output: string }>
  commitAndPush(
    worktree: string,
    branch: string,
    message: string,
    force?: boolean
  ): Promise<boolean>
  createDraftPr(
    worktree: string,
    head: string,
    title: string,
    body: string,
    bodyFile: string,
    base?: string
  ): Promise<number>
  updatePrBody(
    worktree: string,
    pr: number,
    body: string,
    bodyFile: string
  ): Promise<void>
  prStatus(
    worktree: string,
    pr: number,
    since: string | null
  ): Promise<PrStatus>
  dev2: Dev2Controller
}

export type OrchestratorConfig = {
  artifactRoot: string
  maxAttempts: number
  base: string
  policy: RiskPolicy
  dev2StartTimeoutMs: number
  browserBaseUrl: string
  browserProfile?: string | undefined
  model?: string | undefined
  phaseModels?: Models["phaseModels"] | undefined
}

const FactoryStages: Stage[] = [
  "backlog",
  "scoping",
  "design",
  "test_writing",
  "implementing",
  "reviewing",
  "browser_check",
  "pr"
]

const Dev2Lease = "dev2"

type Context = {
  lockedFiles?: string[]
  noTestsReason?: string
  // A stacked task builds on its blocker's branch until the blocker merges.
  stackedOn?: { taskId: string; branch: string; sha: string }
  forcePush?: boolean
  restacked?: { after: string; conflicts: string[] }
  codeExists?: boolean
  envWait?: string
  untested?: Array<{ criterion: string; reason: string }>
  feedback?: string[]
  questions?: string[]
  needsBrowser?: boolean
  browserPath?: string
  risk?: RiskResult
  followUps?: string[]
  beforeCaptured?: boolean
  reviewNotes?: string[]
  checkOnly?: boolean
  deciderUsed?: string[]
  lightRound?: boolean
  rounds?: Array<{ round: number; notes: string[] }>
  prTitle?: string
  prBody?: string
  browserPlan?: BrowserStep[]
  decisions?: Array<{ stage: string; question: string; answer: string }>
  escalation?: string
  escalatedFrom?: Stage
  lastReviewAt?: string | null
}

function ctx(task: Task): Context {
  return task.context as Context
}

export class Orchestrator {
  private busy = new Set<string>()
  private readonly db: FactoryDb
  private readonly effects: Effects
  private readonly config: OrchestratorConfig

  constructor(db: FactoryDb, effects: Effects, config: OrchestratorConfig) {
    this.db = db
    this.effects = effects
    this.config = config
  }

  async nextTask(): Promise<Task | null> {
    const tasks = await this.db.listTasks()
    const candidates = tasks
      .filter(
        (t) =>
          t.ready && FactoryStages.includes(t.stage) && !this.busy.has(t.id)
      )
      .sort((a, b) => a.updated_at.localeCompare(b.updated_at))
    return candidates[0] ?? null
  }

  async tick(): Promise<boolean> {
    const task = await this.nextTask()
    if (!task) return false
    await this.step(task.id)
    return true
  }

  async step(taskId: string): Promise<void> {
    if (this.busy.has(taskId)) return
    this.busy.add(taskId)
    try {
      const task = await this.db.getTask(taskId)
      if (!task) return
      if (task.stage === "backlog") return await this.setUp(task)
      if (await this.restackIfReady(task)) return
      if (task.stage === "browser_check") return await this.browserCheck(task)
      const context = ctx(task)
      if (
        task.stage === "pr" &&
        context.lightRound &&
        task.pr_number &&
        context.prTitle &&
        context.prBody
      ) {
        // A review round keeps the body the PR agent wrote first and adds the
        // round, so it does not need another agent run.
        return await this.publish(task, {
          title: context.prTitle,
          body: `${context.prBody}${roundLines(context.rounds ?? [])}`
        })
      }
      if (FactoryStages.includes(task.stage)) {
        return await this.agentStage(task, task.stage as AgentStage)
      }
    } catch (error) {
      const task = await this.db.getTask(taskId)
      if (task)
        await this.escalate(
          task,
          `The factory failed: ${(error as Error).message}`
        )
    } finally {
      this.busy.delete(taskId)
    }
  }

  private runDir(task: Task, runId: string): string {
    return join(this.config.artifactRoot, "tasks", task.id, runId)
  }

  private async move(task: Task, to: Stage): Promise<void> {
    await this.db.moveTask(task.id, task.stage, to, "factory")
    if (to === "done" || to === "escalated") await this.retro(task.id)
  }

  // A failed retro must not change what happens to the task.
  private async retro(taskId: string): Promise<void> {
    try {
      const task = await this.db.getTask(taskId)
      if (!task?.worktree) return
      const [events, runs, feedback] = await Promise.all([
        this.db.listEvents(taskId),
        this.db.listRuns(taskId),
        this.db.listFeedback(taskId)
      ])
      const history = [
        `Ticket: ${task.title} (${task.jira_key ?? "no key"}). Stage now: ${task.stage}.`,
        `Escalation: ${String(ctx(task).escalation ?? "none")}`,
        ...events
          .filter((e) => e.type === "stage_changed")
          .map((e) => `- moved ${JSON.stringify(e.payload)}`),
        ...runs
          .filter((r) => r.status !== "passed" || r.kind === "verify")
          .map(
            (r) =>
              `- run ${r.stage}/${r.kind} ${r.status}: ${(r.summary ?? "").slice(0, 400)}`
          ),
        ...feedback.map((f) => `- person ${f.decision}: ${f.comment ?? ""}`)
      ].join("\n")
      const learnings = existsSync(LearningsFile)
        ? readFileSync(LearningsFile, "utf8")
        : ""
      const { result } = await this.runAgent(task, "reviewing", {
        kind: "retro",
        buildCall: (phase) => retroCall(task, phase, history, learnings)
      })
      const proposed =
        (
          result.output as {
            learnings?: Array<{ summary: string; kind: string; target: string }>
          } | null
        )?.learnings ?? []
      for (const l of proposed.slice(0, 3)) {
        await this.db.addLearning(taskId, l.summary, {
          kind: l.kind === "codebase" ? "codebase" : "factory",
          target: l.target ?? "",
          source: "retro"
        })
      }
    } catch (error) {
      console.error(`[factory] retro failed for ${taskId}:`, error)
    }
  }

  private async escalate(task: Task, reason: string): Promise<void> {
    await this.db.updateTask(task.id, {
      context: { escalation: reason, escalatedFrom: task.stage }
    })
    const current = await this.db.getTask(task.id)
    if (current && current.stage !== "escalated")
      await this.move(current, "escalated")
  }

  private async fail(
    task: Task,
    stage: Stage,
    reason: string,
    feedback: string[]
  ): Promise<void> {
    const attempts = task.attempts + 1
    const next = afterFailure(stage, attempts, this.config.maxAttempts)
    await this.db.updateTask(task.id, {
      attempts,
      context: {
        feedback,
        escalation: next === "escalated" ? reason : undefined,
        escalatedFrom: next === "escalated" ? stage : undefined
      }
    })
    await this.move(task, next)
  }

  private async setUp(task: Task): Promise<void> {
    const run = await this.db.startRun(task.id, "backlog", "worktree")
    try {
      const blockerId = await this.db.stackBlocker(task.id)
      const blocker = blockerId ? await this.db.getTask(blockerId) : null
      const stackedOn =
        blocker?.branch && blocker.stage !== "done"
          ? {
              taskId: blocker.id,
              branch: blocker.branch,
              sha: await this.effects.branchHead(blocker.branch)
            }
          : undefined
      const { branch, worktree } = await this.effects.createWorktree(
        task,
        stackedOn?.branch
      )
      await this.db.updateTask(task.id, {
        branch,
        worktree,
        ...(stackedOn ? { context: { stackedOn } } : {})
      })
      await this.db.finishRun(run.id, {
        status: "passed",
        summary: `${branch} at ${worktree}`
      })
      await this.move(task, afterSuccess("backlog", task.autonomy, {}))
    } catch (error) {
      await this.db.finishRun(run.id, {
        status: "error",
        summary: (error as Error).message
      })
      throw error
    }
  }

  // A person's question about the change. The run can only read, and the
  // task stays where it is.
  async ask(taskId: string, question: string): Promise<void> {
    const task = await this.db.getTask(taskId)
    if (!task?.worktree) return
    await this.runAgent(task, "reviewing", {
      kind: "question",
      keep: { question },
      buildCall: (phase) => questionCall(task, phase, question)
    })
  }

  // Once a stacked task's blocker merges, its own change moves onto the base.
  // Conflicts go to implement as feedback, so the agent resolves them and
  // the full gate runs again. Returns true when the task moved or changed.
  private async restackIfReady(task: Task): Promise<boolean> {
    const stackedOn = ctx(task).stackedOn
    if (!stackedOn || !task.worktree || !task.branch) return false
    const blocker = await this.db.getTask(stackedOn.taskId)
    if (blocker?.stage !== "done") return false
    const { conflicts } = await this.effects.restack(
      task.worktree,
      task.branch,
      stackedOn.sha
    )
    await this.db.updateTask(task.id, {
      context: {
        stackedOn: undefined,
        forcePush: true,
        restacked: { after: blocker.jira_key ?? blocker.id, conflicts }
      }
    })
    const current = (await this.db.getTask(task.id)) as Task
    if (conflicts.length > 0) {
      if (task.pr_number)
        await this.effects.retargetPr(
          task.worktree,
          task.pr_number,
          this.config.base
        )
      await this.db.updateTask(task.id, {
        attempts: 0,
        context: {
          feedback: [
            `${blocker.jira_key ?? "The task this one was stacked on"} merged into ${this.config.base}, and this task's change now sits on ${this.config.base}. Resolve the conflict markers in these files, keeping both changes: ${conflicts.join(", ")}.`
          ],
          lightRound: false
        }
      })
      if (current.stage !== "implementing")
        await this.db.moveTask(
          task.id,
          current.stage,
          "implementing",
          "factory"
        )
      return true
    }
    if (task.stage !== "awaiting_pr_review") return false
    const result = await this.effects.verify(
      task.worktree,
      await this.effects.diff(task.worktree)
    )
    if (!result.ok) {
      await this.db.updateTask(task.id, {
        attempts: 0,
        context: {
          feedback: result.steps
            .filter((s) => !s.ok)
            .map(
              (s) =>
                `\`${s.name}\` failed after the move onto ${this.config.base}:\n${s.output}`
            )
        }
      })
      await this.db.moveTask(task.id, current.stage, "implementing", "factory")
      return true
    }
    await this.effects.pushRestacked(
      task.worktree,
      task.branch,
      `${ctx(task).prTitle ?? task.title}\n\nMoved onto ${this.config.base} by the software factory.\n\nCo-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>\n`
    )
    await this.db.updateTask(task.id, { context: { forcePush: false } })
    if (task.pr_number)
      await this.effects.retargetPr(
        task.worktree,
        task.pr_number,
        this.config.base
      )
    return true
  }

  // Images an agent saved with the download script become part of the task,
  // so later phases are told about them and the dashboard shows them.
  private async registerAttachments(taskId: string, dir: string) {
    if (!existsSync(dir)) return
    const known = new Set(
      (await this.db.listArtifacts(taskId))
        .filter((a) => a.kind === "attachment")
        .map((a) => a.path)
    )
    for (const name of readdirSync(dir)) {
      const path = `tasks/${taskId}/attachments/${name}`
      if (!known.has(path))
        await this.db.addArtifact(taskId, null, "attachment", path, name)
    }
  }

  setModels(models: Models): void {
    this.config.model = models.model
    this.config.phaseModels = models.phaseModels
  }

  private async runAgent(
    task: Task,
    stage: AgentStage,
    extra: {
      browserUrl?: string
      screenshotDir?: string
      kind?: string
      buildCall?: (phase: PhaseContext) => ClaudeCall
      keep?: Record<string, unknown>
    } = {}
  ): Promise<{ result: ClaudeResult; runId: string; runDir: string }> {
    const model =
      this.config.phaseModels?.[extra.kind === "decider" ? "decider" : stage] ??
      this.config.model
    const run = await this.db.startRun(
      task.id,
      stage,
      extra.kind ?? "claude",
      null,
      model ?? null
    )
    const runDir = this.runDir(task, run.id)
    mkdirSync(runDir, { recursive: true })
    const context = ctx(task)
    let settings: object | undefined
    if (stage === "implementing") {
      const list = join(runDir, "locked.json")
      writeFileSync(list, JSON.stringify(context.lockedFiles ?? []))
      settings = lockedFilesSettings(list)
    }
    const phase: PhaseContext = {
      lockedFiles: context.lockedFiles ?? [],
      feedback: context.feedback ?? [],
      reviewNotes: context.reviewNotes ?? [],
      browserUrl: extra.browserUrl ?? this.config.browserBaseUrl,
      screenshotDir: extra.screenshotDir ?? join(runDir, "screenshots"),
      browserProfile: this.config.browserProfile,
      reviewRound: Boolean(context.lightRound),
      browserPlan: context.browserPlan ?? [],
      settings,
      model
    }
    const built = extra.buildCall
      ? extra.buildCall(phase)
      : phaseCall(stage, task, phase)
    const attachmentDir = join(
      this.config.artifactRoot,
      "tasks",
      task.id,
      "attachments"
    )
    const shots = (await this.db.listArtifacts(task.id)).filter(
      (a) => a.kind === "attachment"
    )
    const saved = shots.length
      ? `\n\nTicket images already saved for this task. Open them with Read:\n${shots
          .map((a) => `- ${join(this.config.artifactRoot, a.path)}`)
          .join("\n")}`
      : ""
    const call = {
      ...built,
      prompt: `${built.prompt}\n\nTo look at an image in the ticket: get its download URL with the Jira executeRead tool (downloadJiraIssueAttachment), then run \`node ${FetchAttachmentScript} "<url>" ${attachmentDir}\` and open the path it prints with Read.${saved}`
    }
    const result = await this.effects.claude(call, {
      cwd: task.worktree as string,
      runDir
    })
    await this.registerAttachments(task.id, attachmentDir)
    await this.db.finishRun(run.id, {
      status: result.ok ? "passed" : "failed",
      costUsd: result.costUsd,
      turns: result.turns,
      sessionId: result.sessionId,
      output: extra.keep
        ? { ...extra.keep, ...(result.output as object) }
        : result.output,
      summary: result.ok
        ? summaryOf(result.output)
        : `${result.subtype}: ${result.text.slice(0, 500)}`,
      logPath: result.logPath
    })
    return { result, runId: run.id, runDir }
  }

  private async agentStage(task: Task, stage: AgentStage): Promise<void> {
    const { result } = await this.runAgent(task, stage)
    if (!result.ok) {
      return this.escalate(
        task,
        `The ${stage} run stopped: ${result.subtype}. ${result.text.slice(0, 500)}`
      )
    }
    const output = (result.output ?? {}) as Record<string, unknown>
    const questions = (output.questions as string[] | undefined) ?? []

    if (
      questions.length > 0 &&
      (await this.decide(task, stage, questions, output))
    ) {
      return
    }

    switch (stage) {
      case "scoping": {
        const wanted = branchFor(
          task,
          output.ticketType === "fix" ? "fix" : "task"
        )
        // Nothing is committed before the pr stage, so the rename is safe.
        if (task.branch && task.worktree && wanted !== task.branch) {
          await this.effects.renameBranch(task.worktree, task.branch, wanted)
          await this.db.updateTask(task.id, { branch: wanted })
        }
        // A task made from a Jira key alone is titled with the key. Scoping
        // read the ticket, so it supplies the real title. A typed title stays.
        const ticketTitle = String(output.title ?? "").trim()
        await this.db.updateTask(task.id, {
          ...(ticketTitle && task.title === task.jira_key
            ? { title: ticketTitle }
            : {}),
          context: {
            questions,
            needsBrowser: Boolean(output.needsBrowser),
            feedback: []
          }
        })
        const next =
          questions.length > 0
            ? "awaiting_scope"
            : afterSuccess("scoping", task.autonomy, {})
        return this.move(task, next)
      }
      case "design": {
        if (questions.length > 0) {
          await this.db.updateTask(task.id, { context: { questions } })
          return this.escalate(
            task,
            `Design has open questions: ${questions.join(" ")}`
          )
        }
        await this.db.updateTask(task.id, {
          context: {
            needsBrowser: Boolean(output.needsBrowser),
            browserPath: (output.browserPath as string | undefined) ?? "/",
            browserPlan:
              (output.browserPlan as BrowserStep[] | undefined) ?? [],
            feedback: []
          }
        })
        const plan = (output.browserPlan as BrowserStep[] | undefined) ?? []
        if (
          output.needsBrowser &&
          plan.length > 0 &&
          !ctx(task).beforeCaptured
        ) {
          await this.captureBeforeAtDesign(
            task,
            plan,
            String(output.browserPath ?? "/")
          )
        }
        return this.move(task, afterSuccess("design", task.autonomy, {}))
      }
      case "test_writing":
        return this.checkTests(task, output, questions)
      case "implementing": {
        // Locked tests can be wrong in a way no implementation can pass. The
        // test phase owns them, so the fixes go back there, within the limit.
        const testFixes = (output.testFixes as string[] | undefined) ?? []
        if (testFixes.length > 0 && questions.length === 0) {
          const attempts = task.attempts + 1
          if (attempts >= this.config.maxAttempts)
            return this.escalate(
              task,
              `The locked tests still need changes: ${testFixes.join(" ")}`
            )
          await this.db.updateTask(task.id, {
            attempts,
            context: {
              codeExists: true,
              feedback: testFixes.map(
                (f) =>
                  `The implement phase found this problem in your tests. Fix the test, not the code: ${f}`
              )
            }
          })
          return this.move(task, "test_writing")
        }
        await this.db.updateTask(task.id, {
          context: {
            followUps: (output.followUps as string[] | undefined) ?? []
          }
        })
        return this.checkImplementation(task, questions)
      }
      case "reviewing": {
        const blocking = (output.blocking as string[] | undefined) ?? []
        if (output.verdict !== "approve" || blocking.length > 0) {
          return this.fail(
            task,
            "reviewing",
            `Review found blocking issues: ${blocking.join(" ")}`,
            blocking
          )
        }
        return this.move(
          task,
          afterSuccess("reviewing", task.autonomy, {
            needsBrowser: ctx(task).needsBrowser ?? false
          })
        )
      }
      case "pr":
        return this.publish(task, output)
      case "browser_check":
        throw new Error("browser_check runs through browserCheck")
    }
  }

  // Autonomous mode: a decider run answers the questions once per stage, so
  // the task does not wait for a person. Returns false when a person must
  // decide, and the stage then takes its normal human path.
  private async decide(
    task: Task,
    stage: AgentStage,
    questions: string[],
    output: Record<string, unknown>
  ): Promise<boolean> {
    const context = ctx(task)
    const used = context.deciderUsed ?? []
    if (task.autonomy !== "autonomous" || used.includes(stage)) return false
    const { result } = await this.runAgent(task, stage, {
      kind: "decider",
      buildCall: (phase) =>
        deciderCall(task, phase, stage, questions, String(output.summary ?? ""))
    })
    const decisions =
      (
        result.output as {
          decisions?: Array<{
            question: string
            answer: string
            needsHuman: boolean
          }>
        } | null
      )?.decisions ?? []
    await this.db.updateTask(task.id, {
      context: { deciderUsed: [...used, stage] }
    })
    if (
      !result.ok ||
      decisions.length === 0 ||
      decisions.some((d) => d.needsHuman)
    ) {
      return false
    }
    await this.db.updateTask(task.id, {
      context: {
        feedback: decisions.map((d) => `${d.question} Decision: ${d.answer}`),
        decisions: [
          ...(context.decisions ?? []),
          ...decisions.map((d) => ({
            stage,
            question: d.question,
            answer: d.answer
          }))
        ],
        questions: []
      }
    })
    await this.db.recordEvent(task.id, "decisions_made", { stage, decisions })
    // Scoping hands its answers to design; any other stage runs again with them.
    if (stage === "scoping") {
      const current = (await this.db.getTask(task.id)) as Task
      await this.move(current, "design")
    }
    return true
  }

  private async checkTests(
    task: Task,
    output: Record<string, unknown>,
    questions: string[]
  ): Promise<void> {
    const files = (output.testFiles as string[] | undefined) ?? []
    if (questions.length > 0)
      return this.escalate(
        task,
        `Test writing has open questions: ${questions.join(" ")}`
      )
    const noTestsReason = String(output.noTestsReason ?? "").trim()
    if (files.length === 0 && noTestsReason) {
      await this.db.updateTask(task.id, {
        context: { lockedFiles: [], noTestsReason }
      })
      return this.move(task, afterSuccess("test_writing", task.autonomy, {}))
    }
    const missing = files.filter(
      (f) => !existsSync(join(task.worktree as string, f))
    )
    if (files.length === 0 || missing.length > 0) {
      return this.escalate(
        task,
        `The test phase wrote no usable test files. Missing: ${missing.join(", ") || "all"}`
      )
    }
    // The implement phase cannot edit locked tests, so a type error in them
    // must go back to the test phase now.
    const types = await this.effects.typecheckTests(
      task.worktree as string,
      files,
      stackBase(task)
    )
    if (!types.ok) {
      return this.fail(
        task,
        "test_writing",
        "The new tests add type errors",
        types.steps
          .filter((s) => !s.ok)
          .map((s) => `\`${s.name}\` failed on the new tests:\n${s.output}`)
      )
    }
    // Back from implement: the code is there, so the tests should pass now
    // and a red check would refuse them. The implement gate runs them.
    if (ctx(task).codeExists) {
      await this.db.updateTask(task.id, {
        context: { lockedFiles: files, codeExists: false }
      })
      return this.move(task, "implementing")
    }
    const run = await this.db.startRun(task.id, "test_writing", "red-check")
    const tests = await this.effects.runTests(task.worktree as string, files)
    await this.db.finishRun(run.id, {
      status: tests.ok ? "failed" : "passed",
      summary: tests.output.slice(-2000)
    })
    if (tests.ok) {
      return this.escalate(
        task,
        "The new tests pass before the change, so they do not test it."
      )
    }
    await this.db.updateTask(task.id, { context: { lockedFiles: files } })
    return this.move(task, afterSuccess("test_writing", task.autonomy, {}))
  }

  private async checkImplementation(
    task: Task,
    questions: string[]
  ): Promise<void> {
    if (questions.length > 0)
      return this.escalate(
        task,
        `Implementation has open questions: ${questions.join(" ")}`
      )
    const worktree = task.worktree as string
    const changes = await this.effects.diff(worktree, stackBase(task))
    const run = await this.db.startRun(task.id, "implementing", "verify")
    let result: VerifyResult
    try {
      result = await this.effects.verify(worktree, changes, stackBase(task))
    } catch (error) {
      // Close the run, so it does not stay "running" with nothing behind it.
      await this.db.finishRun(run.id, {
        status: "error",
        summary: (error as Error).message.slice(0, 500)
      })
      throw error
    }
    await this.db.finishRun(run.id, {
      status: result.ok ? "passed" : "failed",
      output: result.steps.map((s) => ({ name: s.name, ok: s.ok })),
      summary: result.steps
        .map((s) => `${s.ok ? "pass" : "FAIL"} ${s.name}`)
        .join(", ")
    })
    if (!result.ok) {
      const failed = result.steps.filter((s) => !s.ok)
      return this.fail(
        task,
        "implementing",
        `Verify failed: ${failed.map((s) => s.name).join(", ")}`,
        failed.map((s) => `\`${s.name}\` failed:\n${s.output}`)
      )
    }
    const risk = classifyRisk(changes, this.config.policy, {
      lockedFiles: ctx(task).lockedFiles ?? []
    })
    await this.db.updateTask(task.id, { context: { risk, feedback: [] } })
    let next = afterSuccess("implementing", task.autonomy, {})
    // A small, normal-risk review round does not need the read-only review:
    // the browser check, or the person at PR review, sees the change.
    if (ctx(task).lightRound) {
      const round = classifyRisk(
        await this.effects.roundDiff(worktree),
        this.config.policy,
        { lockedFiles: ctx(task).lockedFiles ?? [] }
      )
      if (round.level === "normal") {
        next = ctx(task).needsBrowser ? "browser_check" : "pr"
      }
    }
    return this.move(task, next)
  }

  // A dev2 that a person started holds no lease, but it serves the ports.
  // Testing against it would check another worktree's code, so wait.
  private async dev2Taken(task: Task): Promise<boolean> {
    if (!(await this.effects.dev2.isBusy())) return false
    const owner = await this.effects.dev2.owner()
    await this.db.releaseLease(Dev2Lease)
    await this.db.updateTask(task.id, {
      context: {
        envWait: `dev2 is running outside the factory${owner ? ` (${owner})` : ""}. The browser check waits until it stops.`
      }
    })
    return true
  }

  private async browserCheck(task: Task): Promise<void> {
    if (!(await this.db.acquireLease(Dev2Lease, task.id, null))) return
    if (await this.dev2Taken(task)) return
    await this.db.updateTask(task.id, { context: { envWait: undefined } })
    const worktree = task.worktree as string
    const logPath = join(
      this.config.artifactRoot,
      "tasks",
      task.id,
      `dev2-${Date.now()}.log`
    )
    mkdirSync(join(this.config.artifactRoot, "tasks", task.id), {
      recursive: true
    })
    let pid: number | null = null
    try {
      pid = this.effects.dev2.start(worktree, logPath)
      await this.db.updateLeasePid(Dev2Lease, pid)
      const dev2 = this.effects.dev2
      const started = pid
      // up.sh exits early when the VPN or the AWS credentials are missing, so
      // stop waiting as soon as the process is gone.
      await waitUntil(
        async () => (await dev2.isUp()) || !dev2.isRunning(started),
        this.config.dev2StartTimeoutMs,
        Math.min(2000, this.config.dev2StartTimeoutMs)
      )
      if (!(await dev2.isUp())) {
        await this.db.updateTask(task.id, {
          context: {
            escalation: `dev2 did not start. Check the VPN, AWS credentials and free ports. End of ${logPath}:\n${dev2.logTail(logPath)}`
          }
        })
        return await this.move(task, "blocked_env")
      }
      const browserUrl = new URL(
        ctx(task).browserPath ?? "/",
        this.config.browserBaseUrl
      ).toString()
      const screenshotDir = join(this.runDir(task, "browser"), "screenshots")
      const { result, runId } = await this.runAgent(task, "browser_check", {
        browserUrl,
        screenshotDir
      })
      await this.collectScreenshots(
        task,
        runId,
        screenshotDir,
        result.output,
        "AFTER"
      )
      if (!result.ok)
        return await this.escalate(
          task,
          `The browser run stopped: ${result.subtype}`
        )
      const output = result.output as {
        blocked: boolean
        summary: string
        criteria: Array<{
          criterion: string
          pass: boolean
          untestable?: boolean
          evidence: string
        }>
      }
      if (output.blocked) {
        await this.db.updateTask(task.id, {
          context: { escalation: output.summary }
        })
        return await this.move(task, "blocked_env")
      }
      // A check asked for at PR review only reports back: the findings are in
      // the run, and a person decides whether they need a change.
      if (ctx(task).checkOnly) {
        await this.db.updateTask(task.id, { context: { checkOnly: false } })
        return await this.move(task, "awaiting_pr_review")
      }
      // A criterion the local environment cannot show (a missing role or
      // data) is not a failure: the PR names it so a person checks it.
      const untested = output.criteria
        .filter((c) => !c.pass && c.untestable)
        .map((c) => ({ criterion: c.criterion, reason: c.evidence }))
      await this.db.updateTask(task.id, { context: { untested } })
      const failed = output.criteria.filter((c) => !c.pass && !c.untestable)
      if (failed.length > 0) {
        return await this.fail(
          task,
          "browser_check",
          `Browser check failed: ${failed.map((c) => c.criterion).join("; ")}`,
          failed.map(
            (c) => `In the browser, "${c.criterion}" failed: ${c.evidence}`
          )
        )
      }
      if (!ctx(task).beforeCaptured) {
        await this.effects.dev2.stop(pid)
        pid = null
        await this.captureBefore(
          task,
          output.criteria.map((c) => c.criterion),
          browserUrl
        )
      }
      return await this.move(
        task,
        afterSuccess("browser_check", task.autonomy, {})
      )
    } finally {
      if (pid !== null) await this.effects.dev2.stop(pid)
      await this.db.releaseLease(Dev2Lease)
    }
  }

  // Taken after design, so a person sees the current screens before
  // implement. If dev2 is busy, the browser check takes them later instead.
  private async captureBeforeAtDesign(
    task: Task,
    plan: BrowserStep[],
    browserPath: string
  ): Promise<void> {
    if (!(await this.db.acquireLease(Dev2Lease, task.id, null))) return
    try {
      const current = (await this.db.getTask(task.id)) as Task
      await this.captureBefore(
        current,
        plan.map((p) => p.criterion),
        new URL(browserPath, this.config.browserBaseUrl).toString()
      )
    } finally {
      await this.db.releaseLease(Dev2Lease)
    }
  }

  // The "before" pictures are evidence, not a gate: if dev2 does not start
  // on the merge base, the task still moves on.
  private async captureBefore(
    task: Task,
    criteria: string[],
    browserUrl: string
  ): Promise<void> {
    const logPath = join(
      this.config.artifactRoot,
      "tasks",
      task.id,
      `dev2-before-${Date.now()}.log`
    )
    let pid: number | null = null
    try {
      if (await this.effects.dev2.isBusy()) return
      const base = await this.effects.prepareBase(
        task.worktree as string,
        stackBase(task)
      )
      pid = this.effects.dev2.start(base, logPath)
      await this.db.updateLeasePid(Dev2Lease, pid)
      const dev2 = this.effects.dev2
      const started = pid
      await waitUntil(
        async () => (await dev2.isUp()) || !dev2.isRunning(started),
        this.config.dev2StartTimeoutMs,
        Math.min(2000, this.config.dev2StartTimeoutMs)
      )
      if (!(await dev2.isUp())) {
        await this.db.recordEvent(task.id, "before_capture_skipped", {
          reason: `dev2 did not start on the merge base. Log: ${logPath}`
        })
        return
      }
      const screenshotDir = join(
        this.runDir(task, "browser-before"),
        "screenshots"
      )
      const { result, runId } = await this.runAgent(task, "browser_check", {
        browserUrl,
        screenshotDir,
        kind: "before",
        buildCall: (phase) => beforeCaptureCall(task, phase, criteria)
      })
      if (!result.ok) return
      const recorded = await this.collectScreenshots(
        task,
        runId,
        screenshotDir,
        result.output,
        "BEFORE"
      )
      if (recorded > 0) {
        await this.db.updateTask(task.id, { context: { beforeCaptured: true } })
      }
    } catch (error) {
      await this.db.recordEvent(task.id, "before_capture_skipped", {
        reason: (error as Error).message
      })
    } finally {
      if (pid !== null) await this.effects.dev2.stop(pid)
    }
  }

  // The Playwright MCP server writes a named screenshot to the workspace root,
  // which is the task worktree. Move each one to the artifacts, so that it
  // shows on the task page and is not committed with the change.
  private async collectScreenshots(
    task: Task,
    runId: string,
    dir: string,
    output: unknown,
    side: "BEFORE" | "AFTER"
  ): Promise<number> {
    mkdirSync(dir, { recursive: true })
    const worktree = task.worktree as string
    let recorded = 0
    const criteria =
      (
        output as {
          criteria?: Array<{
            criterion: string
            pass?: boolean
            screenshots?: string[]
          }>
        } | null
      )?.criteria ?? []
    // Record only the screenshots that prove a criterion, so a reviewer sees
    // which image to check and what it shows.
    for (const c of criteria) {
      for (const name of c.screenshots ?? []) {
        const from = [
          isAbsolute(name) ? name : join(dir, name),
          join(worktree, name)
        ].find((path) => existsSync(path))
        if (!from) continue
        const to = join(dir, basename(name))
        if (from !== to) {
          copyFileSync(from, to)
          if (!from.startsWith(dir)) unlinkSync(from)
        }
        await this.db.addArtifact(
          task.id,
          runId,
          "screenshot",
          relative(this.config.artifactRoot, to),
          side === "BEFORE"
            ? `BEFORE: ${c.criterion}`
            : `AFTER: ${c.pass ? "PASS" : "FAIL"}: ${c.criterion}`
        )
        recorded++
      }
    }
    return recorded
  }

  private async publish(
    task: Task,
    output: Record<string, unknown>
  ): Promise<void> {
    const worktree = task.worktree as string
    const branch = task.branch as string
    const title = String(output.title ?? task.title)
    // The footer carries the attribution line, so drop the copy the agent adds.
    const agentBody = String(output.body ?? "")
      .replace(/^.*Generated with \[Claude Code\].*$/gm, "")
      .trim()
    const body = `${agentBody}\n\n${this.factoryFooter((await this.db.getTask(task.id)) as Task)}`
    const message = `${title}\n\nRaised by the software factory (task ${task.id}).\n\nCo-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>\n`
    const run = await this.db.startRun(task.id, "pr", "publish")
    await this.effects.commitAndPush(
      worktree,
      branch,
      message,
      Boolean(ctx(task).forcePush)
    )
    if (ctx(task).forcePush)
      await this.db.updateTask(task.id, { context: { forcePush: false } })
    let pr = task.pr_number
    const bodyFile = join(
      this.config.artifactRoot,
      "tasks",
      task.id,
      "pr-body.md"
    )
    if (!pr) {
      pr = await this.effects.createDraftPr(
        worktree,
        branch,
        title,
        body,
        bodyFile,
        stackBase(task)
      )
      await this.db.updateTask(task.id, { pr_number: pr })
    } else {
      // Keep the risk, cost and follow-ups in the body true for the new push.
      await this.effects.updatePrBody(worktree, pr, body, bodyFile)
    }
    await this.db.finishRun(run.id, {
      status: "passed",
      summary: `Draft PR #${pr}`
    })
    const context = ctx(task)
    await this.db.updateTask(task.id, {
      attempts: 0,
      context: {
        lastReviewAt: new Date().toISOString(),
        feedback: [],
        lightRound: false,
        // The first body is the base that later review rounds add to.
        prTitle: context.prTitle ?? title,
        prBody: context.prBody ?? agentBody
      }
    })
    return this.move(task, afterSuccess("pr", task.autonomy, {}))
  }

  private factoryFooter(task: Task): string {
    const risk = ctx(task).risk
    const riskText = !risk
      ? "Not checked."
      : risk.level === "high"
        ? `High. A person must check these paths:\n${risk.reasons.map((r) => `  - ${r}`).join("\n")}`
        : "Normal. No protected path changed."
    return [
      "## Software factory",
      "",
      `The software factory raised this draft pull request for task \`${task.id}\`. Before it opened the pull request, the orchestrator compared lint, type errors and the changed tests with the merge base, and found nothing new. A person must review and merge it.`,
      "",
      `- Risk: ${riskText}`,
      `- Estimated agent cost: $${task.cost_usd.toFixed(2)}`,
      ...(ctx(task).stackedOn
        ? [
            `- Stacked on \`${ctx(task).stackedOn?.branch}\`: merge that pull request first. The factory then moves this one onto main.`
          ]
        : []),
      ...(ctx(task).restacked
        ? [
            `- Moved onto main after ${ctx(task).restacked?.after} merged.${ctx(task).restacked?.conflicts.length ? ` Conflicts resolved in: ${ctx(task).restacked?.conflicts.join(", ")}. Check these files.` : ""}`
          ]
        : []),
      ...(ctx(task).noTestsReason
        ? [`- No new unit tests: ${ctx(task).noTestsReason}`]
        : []),
      ...(ctx(task).untested ?? []).map(
        (u) => `- Not checked in the browser: ${u.criterion} (${u.reason})`
      ),
      ...followUpLines(ctx(task).followUps ?? []),
      "",
      "🤖 Generated with [Claude Code](https://claude.com/claude-code)"
    ].join("\n")
  }

  // A person can merge the PR while the task is in another stage, for
  // example blocked on the environment after a later round. Only the merge
  // counts there: review comments and a close wait for PR review.
  private async doneIfMerged(task: Task): Promise<void> {
    if (await this.db.hasRunningRun(task.id)) return
    const status = await this.effects.prStatus(
      task.worktree as string,
      task.pr_number as number,
      ctx(task).lastReviewAt ?? null
    )
    if (status.state === "MERGED") await this.move(task, "done")
  }

  async pollPullRequests(): Promise<void> {
    const tasks = (await this.db.listTasks()).filter(
      (t) => t.pr_number && t.stage !== "done"
    )
    for (const task of tasks) {
      if (task.stage !== "awaiting_pr_review") {
        await this.doneIfMerged(task)
        continue
      }
      if (await this.restackIfReady(task)) continue
      const status = await this.effects.prStatus(
        task.worktree as string,
        task.pr_number as number,
        ctx(task).lastReviewAt ?? null
      )
      const next = afterPrReview(status)
      if (!next) continue
      if (next === "implementing") {
        const comment =
          status.feedback.join("\n\n") ||
          "Changes requested on the pull request."
        await this.db.addFeedback(
          task.id,
          "pr_review",
          "request_changes",
          comment
        )
        await this.db.updateTask(task.id, {
          attempts: 0,
          context: {
            feedback: status.feedback,
            reviewNotes: status.feedback,
            lastReviewAt: status.latestReviewAt,
            lightRound: true,
            // Same as a round from the dashboard: a person reviews the whole
            // PR now, so a requested change can need a test change.
            lockedFiles: [],
            rounds: [
              ...(ctx(task).rounds ?? []),
              {
                round: (ctx(task).rounds ?? []).length + 1,
                notes: status.feedback
              }
            ]
          }
        })
      }
      if (next === "escalated") {
        await this.db.updateTask(task.id, {
          context: {
            escalation: "A person closed the pull request without a merge."
          }
        })
      }
      await this.move(task, next)
    }
  }
}

function summaryOf(output: unknown): string | null {
  const summary = (output as { summary?: unknown } | null)?.summary
  return typeof summary === "string" ? summary.slice(0, 1000) : null
}

function roundLines(rounds: Array<{ round: number; notes: string[] }>): string {
  if (rounds.length === 0) return ""
  return `\n\n### Review rounds\n\n${rounds
    .map((r) => `- Round ${r.round}: ${r.notes.join("; ")}`)
    .join("\n")}`
}

function followUpLines(followUps: string[]): string[] {
  if (followUps.length === 0) return []
  return ["", "### Follow-ups", "", ...followUps.map((f) => `- ${f}`)]
}

function stackBase(task: Task): string | undefined {
  return ctx(task).stackedOn?.branch
}
