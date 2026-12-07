import { type PluginWorkspaceRowBadgeItemProps, useAgents, useComposer } from "@getpaseo/plugin/client";
import { Action, WorkspaceRowBadge } from "@getpaseo/plugin/client/ui";
import { openDecisions, readDecisions } from "../shared/decisions";
import { readState } from "../shared/state";

/** Sidebar: the most urgent state among the workspace's agents. */
export function WorkspaceBadge({ workspaceId }: PluginWorkspaceRowBadgeItemProps) {
  const mine = (a: { workspaceId: string; background: boolean }) => a.workspaceId === workspaceId && !a.background;
  const waiting = useAgents({ where: (a) => mine(a) && a.attentionReason === "permission" }).length;
  const failed = useAgents({ where: (a) => mine(a) && a.status === "error" }).length;
  const deciding = useAgents({ where: (a) => mine(a) && openDecisions(readDecisions(a.metadata)).length > 0 }).length;
  const drifting = useAgents({ where: (a) => mine(a) && readState(a.metadata).nudges > 0 }).length;
  const anchored = useAgents({ where: (a) => mine(a) && readState(a.metadata).objective !== undefined }).length;

  if (failed > 0) return <WorkspaceRowBadge icon="CircleAlert" tone="danger" label={failed > 1 ? `${failed} failed` : "failed"} />;
  if (waiting > 0) return <WorkspaceRowBadge icon="Hand" tone="warning" label={waiting > 1 ? `${waiting} waiting` : "waiting"} />;
  if (deciding > 0) {
    return <WorkspaceRowBadge icon="MessageCircleQuestion" tone="warning" label={deciding > 1 ? `${deciding} need you` : "needs you"} />;
  }
  if (drifting > 0) return <WorkspaceRowBadge icon="Compass" tone="warning" label={drifting > 1 ? `${drifting} drifting` : "drifting"} />;
  if (anchored > 0) return <WorkspaceRowBadge icon="Target" tone="success" accessibilityLabel={`${anchored} agent(s) with an objective`} />;
  return null;
}

const MAX_TITLE = 60;

/** Composer: shows the agent's objective. Pressing it fills in /objective, which asks the agent or opens the panel. */
export function ComposerObjective() {
  const composer = useComposer();
  if (composer.context !== "agent") return null;
  const state = readState(composer.agent.metadata);
  const objective = state.objective;
  const title =
    objective === undefined
      ? "No objective: press, then send, to have the agent set one"
      : `${state.nudges > 0 ? "Drifting from" : "Objective"}: ${
          objective.length > MAX_TITLE ? `${objective.slice(0, MAX_TITLE - 1)}…` : objective
        }`;
  return (
    <Action
      title={title}
      icon={objective === undefined ? "CircleDashed" : state.nudges > 0 ? "Compass" : "Target"}
      onPress={async () => {
        composer.setPrompt("/objective");
        await composer.focus();
      }}
    />
  );
}
