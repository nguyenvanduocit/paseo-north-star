import { defineAgentTool, type PluginServerContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import { assessTurn, objectiveSystemPrompt } from "./server/drift";
import { Supervisor, SWEEP_MS } from "./server/supervisor";
import { ROLE_KEY, SUPERVISED_WORKSPACE_KEY, SUPERVISOR_ROLE } from "./shared/fleet";
import { checkFleetRpc } from "./shared/rpc";
import { addDecision, answerDecision, decisionsSystemPrompt, readDecisions } from "./shared/decisions";
import { completePatch, objectivePatch, readState } from "./shared/state";

const setObjective = defineAgentTool({
  name: "north_star_set_objective",
  title: "Set objective",
  description:
    "Record the user's objective for this task and the checkable criteria that mean it is done. Call it at the start of a substantive task and whenever the user changes the goal.",
  input: z.object({
    objective: z.string().min(1).describe("The user's goal in one plain sentence."),
    criteria: z
      .array(z.string().min(1))
      .min(1)
      .max(5)
      .describe("1-5 checkable statements that are all true when the objective is reached."),
  }),
  async execute({ objective, criteria }, { agent, paseo }) {
    await paseo.agents.ref(agent.id).setMetadata(objectivePatch(objective, criteria));
    return { text: `Objective recorded: ${objective}` };
  },
});

const completeObjective = defineAgentTool({
  name: "north_star_complete_objective",
  title: "Complete objective",
  description:
    "Mark the current objective complete after verifying every done-criterion with real evidence. Moves it to the agent's past objectives.",
  input: z.object({
    evidence: z.array(z.string().min(1)).min(1).describe("One line of evidence per done-criterion."),
  }),
  async execute({ evidence }, { agent, paseo }) {
    const ref = paseo.agents.ref(agent.id);
    const state = readState((await ref.refresh())?.agent.metadata ?? agent.metadata);
    if (state.objective === undefined) return { text: "There is no objective to complete.", isError: true };
    if (evidence.length < (state.criteria ?? []).length) {
      return { text: `Give evidence for each of the ${(state.criteria ?? []).length} criteria.`, isError: true };
    }
    await ref.setMetadata(completePatch(state, evidence, new Date().toISOString()));
    return { text: `Completed: ${state.objective}` };
  },
});

const askUser = defineAgentTool({
  name: "north_star_ask_user",
  title: "Record a decision for the user",
  description:
    "Record a question or decision you need from the user. It stays in the North star panel, where the user answers it with one press, even if this chat is lost or compacted. Use it for every decision you hand to the user, and also ask in chat.",
  input: z.object({
    question: z.string().min(1).describe("The decision, self-contained: name the things it is about."),
    context: z.string().describe("One or two sentences on why it is needed now."),
    options: z
      .array(z.object({ label: z.string().min(1), consequence: z.string() }))
      .min(2)
      .max(4)
      .describe("2-4 options, the recommended one first, each with its consequence."),
  }),
  async execute({ question, context, options }, { agent, paseo }) {
    const ref = paseo.agents.ref(agent.id);
    const decisions = readDecisions((await ref.refresh())?.agent.metadata ?? agent.metadata);
    const id = `d${Date.now().toString(36)}`;
    await ref.setMetadata(
      addDecision(decisions, { id, question, context, options, askedAt: new Date().toISOString(), answer: null, answeredAt: null }),
    );
    return { text: `Recorded as ${id}; the user sees it in the North star panel.` };
  },
});

const resolveDecision = defineAgentTool({
  name: "north_star_resolve_decision",
  title: "Resolve a recorded decision",
  description: "Mark a recorded decision answered when the user answers it in chat, so the panel stops showing it.",
  input: z.object({ id: z.string(), answer: z.string().min(1) }),
  async execute({ id, answer }, { agent, paseo }) {
    const ref = paseo.agents.ref(agent.id);
    const decisions = readDecisions((await ref.refresh())?.agent.metadata ?? agent.metadata);
    if (!decisions.some((d) => d.id === id && d.answer === null)) return { text: `No open decision ${id}.`, isError: true };
    await ref.setMetadata(answerDecision(decisions, id, answer, new Date().toISOString()));
    return { text: `Decision ${id} resolved.` };
  },
});

export default function contribute(server: PluginServerContext) {
  const supervisor = new Supervisor();
  const timer = setInterval(() => {
    supervisor.sweep().catch((error: unknown) => console.error("[north-star] sweep failed:", error));
  }, SWEEP_MS);

  server.handle(checkFleetRpc, async ({ workspaceId }, { paseo }) => {
    supervisor.attach(paseo);
    void supervisor.sweep(workspaceId, true).catch((error: unknown) => console.error("[north-star] check failed:", error));
    return { started: true };
  });

  server.addHook("agent.open.before", async ({ request }, { paseo }) => {
    supervisor.attach(paseo);
    const workspaceId = request.metadata[SUPERVISED_WORKSPACE_KEY];
    if (request.metadata[ROLE_KEY] === SUPERVISOR_ROLE && typeof workspaceId === "string") {
      // Replace, not extend: the supervisor gets its own tools only, so no other tool reaches the session.
      return { ...request, tools: supervisor.tools(workspaceId) };
    }
    if (request.background) return undefined;
    return {
      ...request,
      appendSystemPrompt: [
        ...(request.appendSystemPrompt ?? []),
        objectiveSystemPrompt(readState(request.metadata)),
        "north-star: whenever you need the user to decide or answer something, record it with north_star_ask_user as well as asking in chat; when the user answers in chat, call north_star_resolve_decision.",
        ...[decisionsSystemPrompt(readDecisions(request.metadata))].filter((line): line is string => line !== null),
      ],
      tools: [...request.tools, setObjective, completeObjective, askUser, resolveDecision],
    };
  });

  server.addHook("agent.turn.after", async ({ agent, turnId, outcome }, { paseo }) => {
    supervisor.attach(paseo);
    if (agent.background || outcome.kind !== "completed" || turnId === null) return;
    const ref = paseo.agents.ref(agent.id);
    const page = await ref.timeline.refetch({ direction: "tail", limit: 1, wholeTurns: true });
    const toolNames = page.entries
      .filter((entry) => entry.turnId === turnId)
      .flatMap((entry) => (entry.item.type === "tool_call" ? [entry.item.name] : []));

    const decision = assessTurn(readState(agent.metadata), toolNames);
    if (Object.keys(decision.metadataPatch).length > 0) {
      await ref.setMetadata(decision.metadataPatch);
    }
    if (decision.kind !== "quiet") {
      await ref.send(decision.message);
    }
    // Not awaited: the supervisor's check can take a minute.
    void supervisor.judge(paseo, agent.id);
  });

  return () => clearInterval(timer);
}
