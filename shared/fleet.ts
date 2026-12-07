import { z } from "zod";

// The supervisor's report on a workspace, stored in workspace metadata. Shared by daemon and app.

export const FLEET_REPORT_KEY = "northstar.fleet";
/** ISO time a supervisor run started; null when none is running. */
export const CHECKING_KEY = "northstar.checkingSince";
/** A run older than this is treated as dead (daemon restart mid-run). */
export const CHECK_STALE_MS = 15 * 60_000;

export function readCheckingSince(metadata: Readonly<Record<string, unknown>>, now: number): string | null {
  const value = metadata[CHECKING_KEY];
  if (typeof value !== "string") return null;
  return now - Date.parse(value) < CHECK_STALE_MS ? value : null;
}
export const ROLE_KEY = "northstar.role";
export const SUPERVISOR_ROLE = "supervisor";
export const SUPERVISED_WORKSPACE_KEY = "northstar.supervises";

export const AGENT_STATES = ["working", "blocked", "stuck", "drifting", "done", "idle"] as const;
export const FLEET_ACTIONS = ["nudge", "interrupt", "restart"] as const;

export const AgentAssessmentSchema = z.object({
  agentId: z.string(),
  state: z.enum(AGENT_STATES),
  /** 0-100 against the agent's done-criteria; null when it has no objective to measure against. */
  progress: z.number().int().min(0).max(100).nullable(),
  /** Is its recent work heading toward its objective? null when it has no objective. */
  onTrack: z.boolean().nullable().catch(null),
  note: z.string(),
  action: z.enum(FLEET_ACTIONS).nullable().catch(null),
});
export type AgentAssessment = z.infer<typeof AgentAssessmentSchema>;

const FleetReportSchema = z.object({
  checkedAt: z.string(),
  summary: z.string(),
  agents: z.array(AgentAssessmentSchema),
});
export type FleetReport = z.infer<typeof FleetReportSchema>;

export function readFleetReport(metadata: Readonly<Record<string, unknown>>): FleetReport | null {
  const parsed = FleetReportSchema.safeParse(metadata[FLEET_REPORT_KEY]);
  return parsed.success ? parsed.data : null;
}
