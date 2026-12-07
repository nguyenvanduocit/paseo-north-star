import { z } from "zod";

// Agent metadata keys and their parser, shared by the daemon hooks and the app UI.

export const OBJECTIVE_KEY = "northstar.objective";
export const CRITERIA_KEY = "northstar.criteria";
export const NUDGES_KEY = "northstar.nudges";
export const ASKED_KEY = "northstar.askedForObjective";
export const HISTORY_KEY = "northstar.history";
/** Evidence per criterion, aligned by index: a string once the criterion is met, null while open. */
export const MET_KEY = "northstar.met";

/** Completed objectives kept per agent, newest first. */
const MAX_HISTORY = 10;

const PastObjectiveSchema = z.object({
  objective: z.string(),
  criteria: z.array(z.string()),
  evidence: z.array(z.string().nullable()).catch([]),
  completedAt: z.string(),
});
export type PastObjective = z.infer<typeof PastObjectiveSchema>;

const StateSchema = z.object({
  objective: z.string().min(1).optional().catch(undefined),
  criteria: z.array(z.string()).optional().catch(undefined),
  met: z.array(z.string().nullable()).catch([]),
  nudges: z.number().int().nonnegative().catch(0),
  askedForObjective: z.boolean().catch(false),
  history: z.array(PastObjectiveSchema).catch([]),
});
export type NorthStarState = z.infer<typeof StateSchema>;

export function readState(metadata: Readonly<Record<string, unknown>>): NorthStarState {
  return StateSchema.parse({
    objective: metadata[OBJECTIVE_KEY],
    criteria: metadata[CRITERIA_KEY],
    met: metadata[MET_KEY] ?? [],
    nudges: metadata[NUDGES_KEY],
    askedForObjective: metadata[ASKED_KEY],
    history: metadata[HISTORY_KEY] ?? [],
  });
}

/** Evidence for criterion `index`, or null while it is open. */
export function evidenceOf(state: NorthStarState, index: number): string | null {
  return state.met[index] ?? null;
}

/** Indexes of the criteria that are not met yet. */
export function openCriteria(state: NorthStarState): number[] {
  return (state.criteria ?? []).flatMap((_, index) => (evidenceOf(state, index) === null ? [index] : []));
}

/** Metadata that ticks the given criteria; criteria already met keep their evidence. */
export function metPatch(state: NorthStarState, ticks: readonly { index: number; evidence: string }[]): Record<string, (string | null)[]> {
  const met = (state.criteria ?? []).map((_, index) => evidenceOf(state, index));
  for (const { index, evidence } of ticks) {
    if (index >= 0 && index < met.length && met[index] === null) met[index] = evidence;
  }
  return { [MET_KEY]: met };
}

/** Metadata that records a new objective, clears its ticks and restarts the follow-up count. */
export function objectivePatch(objective: string, criteria: readonly string[]): Record<string, string | number | boolean | string[] | null> {
  return {
    [OBJECTIVE_KEY]: objective,
    [CRITERIA_KEY]: [...criteria],
    [MET_KEY]: null,
    [NUDGES_KEY]: 0,
    [ASKED_KEY]: true,
  };
}

/** Metadata that removes the objective without asking the agent to record a new one. */
export const CLEAR_OBJECTIVE_PATCH = {
  [OBJECTIVE_KEY]: null,
  [CRITERIA_KEY]: null,
  [MET_KEY]: null,
  [NUDGES_KEY]: null,
  [ASKED_KEY]: true,
};

/**
 * Moves the current objective into history with every criterion ticked: the completion evidence
 * (one line per criterion) fills the criteria not ticked yet. The agent then has no objective
 * until it records the next one.
 */
export function completePatch(state: NorthStarState, evidence: readonly string[], completedAt: string) {
  const criteria = state.criteria ?? [];
  const ticked = criteria.map((_, index) => evidenceOf(state, index) ?? evidence[index] ?? null);
  const done: PastObjective[] =
    state.objective === undefined ? [] : [{ objective: state.objective, criteria, evidence: ticked, completedAt }];
  return {
    [OBJECTIVE_KEY]: null,
    [CRITERIA_KEY]: null,
    [MET_KEY]: null,
    [NUDGES_KEY]: null,
    [ASKED_KEY]: true,
    [HISTORY_KEY]: [...done, ...state.history].slice(0, MAX_HISTORY),
  };
}

export type AskKind = "set" | "revise" | "complete";

/** What the plugin asks the agent when the user wants it to set, revise or move on from the objective. */
export function askAgentPrompt(kind: AskKind): string {
  if (kind === "complete") {
    return "[north-star] The user thinks this task's objective is complete. Check each done-criterion against real evidence (run the check, read the file, look at the output); do not rely on memory. If every criterion is met, call north_star_complete_objective with one line of evidence per criterion, then set the next objective with north_star_set_objective if the conversation gives one, or ask the user in one short question what is next. If any criterion is not met, do not complete it: reply with what is left.";
  }
  return kind === "revise"
    ? "[north-star] The user asks you to revise this task's objective. Re-read the conversation, then call north_star_set_objective with the user's current objective in one sentence and 1-5 checkable done-criteria. Reply with the objective in one line."
    : "[north-star] The user asks you to set this task's objective. From the conversation so far, call north_star_set_objective with the user's objective in one sentence and 1-5 checkable done-criteria. If the goal is unclear, ask the user one question instead. Reply with the objective in one line.";
}

/** The user's manual reminder: the objective and criteria, and a request to check the current work against them. */
export function remindPrompt(state: NorthStarState): string {
  const done = (state.criteria ?? []).map((c) => `- ${c}`).join("\n");
  return [
    "[north-star] Reminder from the user. Your objective:",
    state.objective ?? "(none recorded)",
    done.length > 0 ? `Done when:\n${done}` : "",
    "In one line: which criterion is your current work advancing? If none, stop it and take the next step on the objective.",
  ]
    .filter((line) => line.length > 0)
    .join("\n");
}

/** Prompt for a new agent that picks up another agent's unfinished objective. */
export function continuePrompt(input: {
  agentId: string;
  agentTitle: string | null;
  objective: string | undefined;
  criteria: readonly string[];
  openQuestions: readonly string[];
}): string {
  const origin = `agent ${input.agentId}${input.agentTitle !== null ? ` ("${input.agentTitle}")` : ""}`;
  return [
    input.objective !== undefined
      ? `Continue this unfinished objective, started by ${origin}:\n${input.objective}`
      : `Pick up the open decisions of ${origin}.`,
    input.criteria.length > 0 ? `Done when:\n${input.criteria.map((c) => `- ${c}`).join("\n")}` : "",
    input.openQuestions.length > 0
      ? `Still waiting on the user (ask me these first):\n${input.openQuestions.map((q) => `- ${q}`).join("\n")}`
      : "",
    "First check what is already done (git log, the files, that agent's work), record the objective with north_star_set_objective, then finish the remaining criteria.",
  ]
    .filter((part) => part.length > 0)
    .join("\n\n");
}
