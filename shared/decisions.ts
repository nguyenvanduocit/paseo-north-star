import { z } from "zod";

// Questions an agent needs the user to decide, kept on the agent so they survive lost chat, compaction and restarts.

export const DECISIONS_KEY = "northstar.decisions";
/** Answered decisions kept per agent; open ones are never dropped. */
const MAX_ANSWERED = 20;

const OptionSchema = z.object({
  label: z.string().min(1),
  consequence: z.string(),
});

const DecisionSchema = z.object({
  id: z.string(),
  question: z.string(),
  context: z.string(),
  options: z.array(OptionSchema),
  askedAt: z.string(),
  answer: z.string().nullable(),
  answeredAt: z.string().nullable(),
});
export type Decision = z.infer<typeof DecisionSchema>;

export function readDecisions(metadata: Readonly<Record<string, unknown>>): Decision[] {
  const parsed = z.array(DecisionSchema).safeParse(metadata[DECISIONS_KEY]);
  return parsed.success ? parsed.data : [];
}

export function openDecisions(decisions: readonly Decision[]): Decision[] {
  return decisions.filter((d) => d.answer === null);
}

export function addDecision(decisions: readonly Decision[], decision: Decision): Record<string, Decision[]> {
  return { [DECISIONS_KEY]: prune([...decisions, decision]) };
}

export function answerDecision(decisions: readonly Decision[], id: string, answer: string, at: string): Record<string, Decision[]> {
  return {
    [DECISIONS_KEY]: prune(decisions.map((d) => (d.id === id ? { ...d, answer, answeredAt: at } : d))),
  };
}

function prune(decisions: readonly Decision[]): Decision[] {
  const answered = decisions.filter((d) => d.answer !== null).slice(-MAX_ANSWERED);
  return decisions.filter((d) => d.answer === null || answered.includes(d));
}

/** Tells the agent what the user decided in the panel. */
export function answerPrompt(decision: Decision, answer: string): string {
  return `[north-star] The user decided (decision ${decision.id}): "${decision.question}" → ${answer}. It is recorded as answered; continue with it.`;
}

/** Open decisions, for the agent's system prompt so a reopened session still knows what it is waiting on. */
export function decisionsSystemPrompt(decisions: readonly Decision[]): string | null {
  const open = openDecisions(decisions);
  if (open.length === 0) return null;
  return [
    "north-star: these decisions are waiting on the user (shown in the North star panel):",
    ...open.map((d) => `- ${d.id}: ${d.question}`),
  ].join("\n");
}
