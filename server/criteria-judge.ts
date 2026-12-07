import { defineAgentTool } from "@getpaseo/plugin/server";
import { z } from "zod";
import { evidenceOf, metPatch, type NorthStarState, readState } from "../shared/state";

// The criteria half of the supervisor: what it is asked after an agent's turn, and the tool it ticks with.

/** The prompt that asks the supervisor which open criteria of one agent are met. */
export function judgePrompt(agentId: string, state: NorthStarState, timeline: readonly string[]): string {
  const criteria = state.criteria ?? [];
  return [
    `[criteria check] Agent ${agentId} finished a turn. Judge which of its done-criteria are met. Do not edit files or run commands.`,
    "Tick a criterion only when the timeline shows concrete proof: a command's output, a passing check, a file written, the user confirming. A plan, an intention or 'should work' is not proof.",
    "Call north_star_tick_criteria once for this agent, with the open criteria that are met and one line of evidence each. Pass an empty list when none is met.",
    "",
    `Objective: ${state.objective ?? ""}`,
    "Criteria:",
    ...criteria.map((criterion, index) => {
      const done = evidenceOf(state, index);
      return `${index}. ${criterion}${done !== null ? ` [already met: ${done}]` : ""}`;
    }),
    "",
    "Recent timeline:",
    ...timeline.map((line) => `  ${line}`),
  ].join("\n");
}

/** The supervisor's tool for ticking an agent's criteria; refuses agents of other workspaces and stale objectives. */
export function tickCriteriaTool(workspaceId: string) {
  return defineAgentTool({
    name: "north_star_tick_criteria",
    title: "Tick met criteria",
    description: "Tick the done-criteria an agent's work has met, each with the evidence from its timeline. Pass an empty list when none is met.",
    input: z.object({
      agentId: z.string(),
      objective: z.string().describe("The objective exactly as given, so a tick never lands on a newer objective."),
      met: z.array(
        z.object({
          index: z.number().int().min(0).describe("The criterion's number from the list."),
          evidence: z.string().min(1).describe("One line: the concrete output, file or result that proves it."),
        }),
      ),
    }),
    execute: async ({ agentId, objective, met }, { paseo }) => {
      const target = paseo.agents.ref(agentId);
      const agent = (await target.refresh())?.agent;
      if (agent === undefined || agent.workspaceId !== workspaceId) return { text: "Not an agent of this workspace.", isError: true };
      const state = readState(agent.metadata ?? {});
      if (state.objective !== objective) return { text: "The objective changed; nothing ticked.", isError: true };
      if (met.length > 0) await target.setMetadata(metPatch(state, met));
      return { text: `Ticked ${met.length}.` };
    },
  });
}
