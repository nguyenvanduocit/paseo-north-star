import { ASKED_KEY, NUDGES_KEY, type NorthStarState } from "../shared/state";

// Pure core: no Paseo calls here. index.server.ts reads the agent and applies the result.

/** A turn with fewer tool calls than this is too small to judge. */
export const MIN_TOOL_CALLS = 6;
/** Share of orchestration calls in one turn that counts as drift. */
export const ORCHESTRATION_RATIO = 0.5;
/** Follow-ups in a row before the plugin goes quiet, so it cannot loop an agent forever. */
export const MAX_CONSECUTIVE_NUDGES = 2;

const ORCHESTRATION_TOOL =
  /^(Agent|Task|SendMessage|ListAgents|Monitor|ScheduleWakeup|Workflow|TaskStop|TaskOutput|TaskList|TaskGet|TaskCreate|TaskUpdate|task_notification)$|^mcp__paseo__\w*(agent|schedule|heartbeat|terminal)\w*$/;

export function isOrchestrationTool(name: string): boolean {
  return ORCHESTRATION_TOOL.test(name);
}

export type TurnDecision =
  | { kind: "quiet"; metadataPatch: Record<string, number> }
  | { kind: "ask-objective"; message: string; metadataPatch: Record<string, boolean> }
  | { kind: "re-anchor"; message: string; metadataPatch: Record<string, number> };

export function assessTurn(state: NorthStarState, toolNames: readonly string[]): TurnDecision {
  const total = toolNames.length;
  const orchestration = toolNames.filter(isOrchestrationTool).length;

  if (state.objective === undefined) {
    if (state.askedForObjective || total < MIN_TOOL_CALLS) {
      return { kind: "quiet", metadataPatch: {} };
    }
    return {
      kind: "ask-objective",
      message:
        "[north-star] This task has no recorded objective yet. Call north_star_set_objective with the user's objective in one sentence and 1-5 checkable done-criteria, then continue.",
      metadataPatch: { [ASKED_KEY]: true },
    };
  }

  const drifting = total >= MIN_TOOL_CALLS && orchestration / total >= ORCHESTRATION_RATIO;
  if (!drifting) {
    return { kind: "quiet", metadataPatch: state.nudges === 0 ? {} : { [NUDGES_KEY]: 0 } };
  }
  if (state.nudges >= MAX_CONSECUTIVE_NUDGES) {
    return { kind: "quiet", metadataPatch: {} };
  }
  return {
    kind: "re-anchor",
    message: reAnchorMessage(state.objective, state.criteria ?? [], orchestration, total),
    metadataPatch: { [NUDGES_KEY]: state.nudges + 1 },
  };
}

function reAnchorMessage(objective: string, criteria: readonly string[], orchestration: number, total: number): string {
  const done = criteria.length > 0 ? criteria.map((c) => `- ${c}`).join("\n") : "- (no criteria recorded)";
  return [
    `[north-star] ${orchestration} of your last ${total} tool calls were orchestration (spawning, messaging, waiting on agents).`,
    `Objective: ${objective}`,
    `Done when:\n${done}`,
    "In one line: which criterion did that work advance? If none, drop the side work and take the next step on the objective.",
  ].join("\n");
}

export function objectiveSystemPrompt(state: NorthStarState): string {
  if (state.objective === undefined) {
    return "north-star: at the start of a substantive task, call north_star_set_objective with the user's objective in one sentence and 1-5 checkable done-criteria. Call it again whenever the user changes the goal.";
  }
  const done = (state.criteria ?? []).map((c) => `- ${c}`).join("\n");
  return [
    `north-star objective: ${state.objective}`,
    done.length > 0 ? `Done when:\n${done}` : "",
    "Before any orchestration step (spawning, messaging or waiting on agents), check that it advances a done-criterion. If the user changes the goal, call north_star_set_objective again.",
  ]
    .filter((line) => line.length > 0)
    .join("\n");
}
