import type { PluginPaseoApi } from "@getpaseo/plugin/client";
import { type AskKind, askAgentPrompt, type NorthStarState, remindPrompt } from "../shared/state";

type MetadataPatch = Parameters<ReturnType<PluginPaseoApi["agents"]["ref"]>["setMetadata"]>[0];

/**
 * Writes the objective metadata. An idle agent is reopened so its system prompt carries the new
 * objective at once; a running agent picks it up on its next open, and the drift follow-ups read
 * the metadata directly.
 */
export async function saveObjective(
  paseo: PluginPaseoApi,
  agentId: string,
  status: string,
  patch: MetadataPatch,
): Promise<"applied" | "next-open"> {
  const agent = paseo.agents.ref(agentId);
  await agent.setMetadata(patch);
  if (status !== "idle") return "next-open";
  await agent.reload();
  return "applied";
}

/** "Objective | criterion | criterion" → parts. Empty parts are dropped. */
export function parseObjectiveArgs(args: string): { objective: string; criteria: string[] } | null {
  const [objective, ...criteria] = args
    .split("|")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (objective === undefined) return null;
  return { objective, criteria };
}

/** Asks the agent itself to record (or revise) the objective. Queued, so a running turn is never interrupted. */
export async function askAgent(paseo: PluginPaseoApi, agentId: string, kind: AskKind): Promise<void> {
  await paseo.agents.ref(agentId).send(askAgentPrompt(kind), { activeTurnBehavior: "queue" });
}

/** Reminds the agent of its objective. A running turn gets it steered in now rather than after the turn. */
export async function remindAgent(paseo: PluginPaseoApi, agentId: string, status: string, state: NorthStarState): Promise<void> {
  await paseo.agents.ref(agentId).send(remindPrompt(state), { activeTurnBehavior: status === "running" ? "steer" : "queue" });
}
