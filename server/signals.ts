// Pure core: hard signals about one agent, computed without an LLM.

/** Running, but nothing new in the timeline for this long. */
export const STUCK_MS = 10 * 60_000;
/** A single tool call (a build, a test run) may legitimately run this long. */
export const LONG_TOOL_MS = 30 * 60_000;
/** A turn this long is worth a look even while it keeps producing output. */
export const LONG_TURN_MS = 60 * 60_000;

export type Signal = "blocked" | "failed" | "stuck" | "long-tool" | "long-turn" | "drifting";

export interface AgentFacts {
  status: string;
  pendingPermissions: number;
  attentionReason: string | null;
  hasError: boolean;
  turnStartedAt: string | null;
  /** Timestamp of the newest timeline entry, null when unknown. */
  lastActivityAt: string | null;
  /** The newest timeline entry is a tool call still running. */
  lastIsRunningTool: boolean;
  /** Re-anchor follow-ups in a row from the drift check. */
  nudges: number;
}

export function signalsOf(facts: AgentFacts, now: number, maxNudges: number): Signal[] {
  const signals: Signal[] = [];
  if (facts.pendingPermissions > 0 || facts.attentionReason === "permission") signals.push("blocked");
  if (facts.status === "error" || facts.hasError) signals.push("failed");
  if (facts.nudges >= maxNudges) signals.push("drifting");
  if (facts.status !== "running") return signals;

  const quietFor = facts.lastActivityAt === null ? 0 : now - Date.parse(facts.lastActivityAt);
  if (facts.lastIsRunningTool ? quietFor >= LONG_TOOL_MS : quietFor >= STUCK_MS) {
    signals.push(facts.lastIsRunningTool ? "long-tool" : "stuck");
  }
  if (facts.turnStartedAt !== null && now - Date.parse(facts.turnStartedAt) >= LONG_TURN_MS) {
    signals.push("long-turn");
  }
  return signals;
}

/** Signals the supervisor may act on; "blocked" waits for the user. */
export function needsSupervisor(signals: readonly Signal[]): boolean {
  return signals.some((s) => s !== "blocked");
}
