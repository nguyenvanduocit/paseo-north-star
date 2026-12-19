import type { PaseoApi } from "@getpaseo/client";
import { defineAgentTool } from "@getpaseo/plugin/server";
import { z } from "zod";
import {
  AgentAssessmentSchema,
  CHECKING_KEY,
  FLEET_ACTIONS,
  FLEET_REPORT_KEY,
  type FleetReport,
  ROLE_KEY,
  SUPERVISED_WORKSPACE_KEY,
  SUPERVISOR_ROLE,
} from "../shared/fleet";
import { openCriteria, readState } from "../shared/state";
import { judgePrompt, tickCriteriaTool } from "./criteria-judge";
import { MAX_CONSECUTIVE_NUDGES } from "./drift";
import { type AgentFacts, needsSupervisor, type Signal, signalsOf } from "./signals";

// Imperative shell: watches workspaces, launches the supervisor agent, carries out its actions.

export const SWEEP_MS = 2 * 60_000;
const SUPERVISOR_MODEL = "claude/claude-sonnet-5-5";
/**
 * Claude's normal mode: every tool call that is not pre-approved raises a permission prompt for the
 * user. The supervisor reads other agents' timelines, so it must never run with prompts bypassed.
 */
const SUPERVISOR_MODE = "default";
/** Plugin tools reach an agent through Paseo's MCP server of this name. */
const PASEO_MCP_SERVER = "paseo";
/**
 * Marks supervisors created with this access. A supervisor without it (an older one, created with
 * prompts bypassed) is never reused; a new one is created in its place.
 */
const SUPERVISOR_ACCESS_KEY = "northstar.supervisorAccess";
const SUPERVISOR_ACCESS = "ask-v1";
/** The same agent with the same signals is not escalated again for this long. */
const SIGNAL_COOLDOWN_MS = 30 * 60_000;
/** At most one restart per agent in this window. */
const RESTART_WINDOW_MS = 60 * 60_000;
const TIMELINE_TAIL = 12;
const JUDGE_TAIL = 30;
const CHECK_TIMEOUT_MS = 10 * 60_000;
const JUDGE_TIMEOUT_MS = 5 * 60_000;

type Agent = Awaited<ReturnType<PaseoApi["agents"]["list"]>>["entries"][number]["agent"];

export class Supervisor {
  private paseo: PaseoApi | null = null;
  private readonly running = new Set<string>();
  private readonly escalated = new Map<string, number>();
  private readonly restarts = new Map<string, number>();
  private readonly judging = new Set<string>();
  /** The last prompt queued on each workspace's supervisor; the next one waits for it. */
  private readonly prompts = new Map<string, Promise<void>>();

  /** Hooks and RPCs hand over their client; the sweep timer uses the newest one. */
  attach(paseo: PaseoApi): void {
    this.paseo = paseo;
  }

  async sweep(onlyWorkspace?: string, force = false): Promise<void> {
    const paseo = this.paseo;
    if (paseo === null) return;
    const { entries } = await paseo.agents.list({ includeBackground: false });
    const byWorkspace = new Map<string, Agent[]>();
    for (const { agent } of entries) {
      if (agent.background || agent.archivedAt || agent.workspaceId === null || agent.workspaceId === undefined) continue;
      if (readRole(agent) === SUPERVISOR_ROLE) continue;
      if (onlyWorkspace !== undefined && agent.workspaceId !== onlyWorkspace) continue;
      byWorkspace.set(agent.workspaceId, [...(byWorkspace.get(agent.workspaceId) ?? []), agent]);
    }
    for (const [workspaceId, agents] of byWorkspace) {
      await this.checkWorkspace(paseo, workspaceId, agents, force).catch((error: unknown) => {
        console.error(`[north-star] check of ${workspaceId} failed:`, error);
      });
    }
  }

  private async checkWorkspace(paseo: PaseoApi, workspaceId: string, agents: Agent[], force: boolean): Promise<void> {
    if (this.running.has(workspaceId)) return;
    const now = Date.now();
    const briefs: string[] = [];
    let escalate = force;
    for (const agent of agents) {
      const tail = await readTail(paseo, agent.id);
      const signals = signalsOf(factsOf(agent, tail), now, MAX_CONSECUTIVE_NUDGES);
      const key = `${agent.id}:${signals.join(",")}`;
      if (needsSupervisor(signals) && now - (this.escalated.get(key) ?? 0) >= SIGNAL_COOLDOWN_MS) {
        this.escalated.set(key, now);
        escalate = true;
      }
      briefs.push(briefOf(agent, signals, tail));
    }
    if (!escalate) return;

    this.running.add(workspaceId);
    const workspace = paseo.workspaces.ref(workspaceId);
    await workspace.setMetadata({ [CHECKING_KEY]: new Date().toISOString() });
    try {
      const cwd = agents[0]?.cwd;
      if (cwd === undefined) return;
      await this.ask(paseo, workspaceId, cwd, supervisorPrompt(briefs), CHECK_TIMEOUT_MS);
    } finally {
      this.running.delete(workspaceId);
      await workspace.setMetadata({ [CHECKING_KEY]: null }).catch((error: unknown) => {
        console.error("[north-star] could not clear the checking flag:", error);
      });
    }
  }

  /** After an agent's turn: asks the workspace's supervisor which of its open criteria are met. Never throws. */
  async judge(paseo: PaseoApi, agentId: string): Promise<void> {
    if (this.judging.has(agentId)) return;
    this.judging.add(agentId);
    try {
      const agent = (await paseo.agents.ref(agentId).refresh())?.agent;
      if (agent === undefined || agent.workspaceId === null || agent.workspaceId === undefined) return;
      const state = readState(agent.metadata ?? {});
      if (state.objective === undefined || openCriteria(state).length === 0) return;
      const tail = await readTail(paseo, agentId, JUDGE_TAIL);
      await this.ask(paseo, agent.workspaceId, agent.cwd, judgePrompt(agentId, state, tail.lines), JUDGE_TIMEOUT_MS);
    } catch (error: unknown) {
      console.error(`[north-star] criteria check for ${agentId} failed:`, error);
    } finally {
      this.judging.delete(agentId);
    }
  }

  /**
   * Runs one prompt on the workspace's supervisor agent, one prompt at a time. The agent is kept
   * (not archived) so the user can open it from the panel; it is created on first need and again
   * when the user archived it or it failed.
   */
  private async ask(paseo: PaseoApi, workspaceId: string, cwd: string, prompt: string, timeoutMs: number): Promise<void> {
    const previous = this.prompts.get(workspaceId) ?? Promise.resolve();
    const next = previous
      .catch(() => undefined)
      .then(async () => {
        const existing = await findSupervisor(paseo, workspaceId);
        if (existing !== null) {
          await paseo.agents.ref(existing).run(prompt, { timeoutMs });
          return;
        }
        const created = await paseo.agents.create({
          cwd,
          background: true,
          title: "North star supervisor",
          config: {
            provider: SUPERVISOR_MODEL,
            modeId: SUPERVISOR_MODE,
            // Only the supervisor's own north_star_* tools run without asking; anything else prompts the user.
            toolPolicy: { preapproved: this.tools(workspaceId).map(({ name }) => ({ kind: "mcp" as const, server: PASEO_MCP_SERVER, tool: name })) },
          },
          metadata: { [ROLE_KEY]: SUPERVISOR_ROLE, [SUPERVISED_WORKSPACE_KEY]: workspaceId, [SUPERVISOR_ACCESS_KEY]: SUPERVISOR_ACCESS },
          prompt,
        });
        await created.waitForFinish(timeoutMs);
      });
    this.prompts.set(workspaceId, next);
    try {
      await next;
    } finally {
      if (this.prompts.get(workspaceId) === next) this.prompts.delete(workspaceId);
    }
  }

  /** The only tools a supervisor agent has; each refuses agents outside its workspace. */
  tools(workspaceId: string) {
    return [
      tickCriteriaTool(workspaceId),
      defineAgentTool({
        name: "north_star_fleet_report",
        title: "Report on the fleet",
        description: "Record your assessment of every agent in the workspace. Call it once, after any actions.",
        input: z.object({
          summary: z.string().describe("One or two sentences on the workspace as a whole."),
          agents: z.array(AgentAssessmentSchema),
        }),
        execute: async ({ summary, agents }, { paseo }) => {
          const report: FleetReport = { checkedAt: new Date().toISOString(), summary, agents };
          await paseo.workspaces.ref(workspaceId).setMetadata({ [FLEET_REPORT_KEY]: report });
          return { text: "Report recorded." };
        },
      }),
      defineAgentTool({
        name: "north_star_fleet_act",
        title: "Act on an agent",
        description:
          "nudge: queue a message for after its turn. interrupt: stop its turn and send a message. restart: reopen its session, then send a message. Never use on an agent waiting for a permission.",
        input: z.object({
          agentId: z.string(),
          action: z.enum(FLEET_ACTIONS),
          message: z.string().min(1).describe("What the agent should do next, tied to its objective."),
        }),
        execute: async ({ agentId, action, message }, { paseo }) => {
          const target = paseo.agents.ref(agentId);
          const snapshot = (await target.refresh())?.agent;
          if (snapshot === undefined || snapshot.workspaceId !== workspaceId || readRole(snapshot) === SUPERVISOR_ROLE) {
            return { text: "Not an agent of this workspace.", isError: true };
          }
          if ((snapshot.pendingPermissions?.length ?? 0) > 0) {
            return { text: "It is waiting for the user's permission decision; leave it.", isError: true };
          }
          const text = `[north-star supervisor] ${message}`;
          if (action === "restart") {
            const last = this.restarts.get(agentId) ?? 0;
            if (Date.now() - last < RESTART_WINDOW_MS) {
              return { text: "Restarted within the last hour already; nudge or interrupt instead.", isError: true };
            }
            this.restarts.set(agentId, Date.now());
            await target.reload();
            await target.send(text, { activeTurnBehavior: "queue" });
          } else {
            await target.send(text, { activeTurnBehavior: action === "nudge" ? "queue" : "interrupt" });
          }
          return { text: `${action} sent.` };
        },
      }),
    ];
  }
}

/** The workspace's live supervisor agent with today's access, or null when there is none (never created, archived, failed or older). */
async function findSupervisor(paseo: PaseoApi, workspaceId: string): Promise<string | null> {
  const { entries } = await paseo.agents.list({ includeBackground: true });
  const found = entries.find(
    ({ agent }) =>
      readRole(agent) === SUPERVISOR_ROLE &&
      agent.metadata?.[SUPERVISED_WORKSPACE_KEY] === workspaceId &&
      agent.metadata?.[SUPERVISOR_ACCESS_KEY] === SUPERVISOR_ACCESS &&
      !agent.archivedAt &&
      agent.status !== "error" &&
      agent.status !== "closed",
  );
  return found?.agent.id ?? null;
}

function readRole(agent: { metadata?: Record<string, unknown> | null }): unknown {
  return agent.metadata?.[ROLE_KEY];
}

export interface Tail {
  lines: string[];
  lastAt: string | null;
  lastIsRunningTool: boolean;
}

export async function readTail(paseo: PaseoApi, agentId: string, limit = TIMELINE_TAIL): Promise<Tail> {
  const page = await paseo.agents.ref(agentId).timeline.refetch({ direction: "tail", limit });
  const lines = page.entries.map(({ item }) => {
    switch (item.type) {
      case "user_message":
        return `user: ${clip(item.text)}`;
      case "assistant_message":
        return `agent: ${clip(item.text)}`;
      case "tool_call":
        return `tool ${item.name} (${item.status})${toolDetail(item.detail)}`;
      case "error":
        return `error: ${clip(item.message)}`;
      default:
        return item.type;
    }
  });
  const last = page.entries.at(-1);
  return {
    lines,
    lastAt: last?.timestamp ?? null,
    lastIsRunningTool: last?.item.type === "tool_call" && last.item.status === "running",
  };
}

type TimelineItem = Awaited<ReturnType<ReturnType<PaseoApi["agents"]["ref"]>["timeline"]["refetch"]>>["entries"][number]["item"];
type ToolDetail = Extract<TimelineItem, { type: "tool_call" }>["detail"];

/** What a tool did, in one clipped line: the evidence a judge or supervisor needs. */
function toolDetail(detail: ToolDetail): string {
  switch (detail.type) {
    case "shell":
      return `: $ ${clip(detail.command)}${detail.exitCode !== undefined && detail.exitCode !== null ? ` [exit ${detail.exitCode}]` : ""}${detail.output !== undefined ? ` → ${clip(detail.output)}` : ""}`;
    case "read":
    case "write":
      return `: ${detail.filePath}`;
    case "edit":
      return `: ${detail.filePath}${detail.newString !== undefined ? ` → ${clip(detail.newString)}` : ""}`;
    case "search":
      return `: ${clip(detail.query)}`;
    case "fetch":
      return `: ${detail.url}`;
    case "plain_text":
      return detail.text !== undefined ? `: ${clip(detail.text)}` : "";
    case "unknown":
      return `: ${clip(JSON.stringify(detail.input) ?? "")} → ${clip(JSON.stringify(detail.output) ?? "")}`;
    default:
      return "";
  }
}

function factsOf(agent: Agent, tail: Tail): AgentFacts {
  return {
    status: agent.status,
    pendingPermissions: agent.pendingPermissions?.length ?? 0,
    attentionReason: agent.attentionReason ?? null,
    hasError: agent.lastError !== null && agent.lastError !== undefined && agent.status === "error",
    turnStartedAt: agent.activeTurn?.startedAt ?? null,
    lastActivityAt: tail.lastAt,
    lastIsRunningTool: tail.lastIsRunningTool,
    nudges: readState(agent.metadata ?? {}).nudges,
  };
}

function briefOf(agent: Agent, signals: readonly Signal[], tail: Tail): string {
  const state = readState(agent.metadata ?? {});
  return [
    `## Agent ${agent.id} — ${agent.title ?? "untitled"}`,
    `status: ${agent.status}; signals: ${signals.length > 0 ? signals.join(", ") : "none"}; last activity: ${tail.lastAt ?? "unknown"}`,
    `objective: ${state.objective ?? "(none recorded)"}`,
    `done when: ${(state.criteria ?? []).join(" | ") || "(none)"}`,
    "recent timeline:",
    ...tail.lines.map((line) => `  ${line}`),
  ].join("\n");
}

function supervisorPrompt(briefs: readonly string[]): string {
  return [
    "[fleet check] You supervise the coding agents of one workspace. Do not edit files or run commands; use only the north_star_* tools.",
    "For each agent below, judge its state (working, blocked, stuck, drifting, done, idle) and progress 0-100 against its done-criteria.",
    "done means every done-criterion is met. An agent with no objective cannot be done and has progress null; nudge it to call north_star_set_objective from its own conversation.",
    "For each agent with an objective, set onTrack: true when its recent work moves toward a done-criterion, false when it is on something else. null when it has no objective.",
    "Keep each note under 20 words: what it is doing now, and when off track, how it strays.",
    "Act only when it helps the agent reach its objective:",
    "- nudge: it is drifting or idle with work left; queue a concrete next step.",
    "- interrupt: it is clearly looping or working on something unrelated to its objective.",
    "- restart: it is stuck with no activity and an interrupt would not reach it.",
    "Never act on an agent that is blocked on a permission; report it. An agent running one long tool (a build, a test run) is usually fine.",
    "Then call north_star_fleet_report once with every agent, including the action you took (or null).",
    "",
    ...briefs,
  ].join("\n");
}

function clip(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > 200 ? `${flat.slice(0, 199)}…` : flat;
}
