import type { PluginAgentCommandContext, PluginClientContext, PluginWorkspaceCommandContext } from "@getpaseo/plugin/client";
import { ComposerObjective, WorkspaceBadge } from "./client/badges";
import { addHeaderButtonToEveryWorkspace } from "./client/header-buttons";
import { askAgent, parseObjectiveArgs, saveObjective } from "./client/objective";
import { NorthStarPanel } from "./client/panel";
import { NewWorkspaceComposerBridge, ProjectObjectivesField } from "./client/project-objectives";
import { objectivePatch, readState } from "./shared/state";

const PANEL_ID = "north-star";

function openPanel({ workspaceLayout }: PluginWorkspaceCommandContext | PluginAgentCommandContext) {
  workspaceLayout.open({ panelId: PANEL_ID }, { placement: { type: "beside" } });
}

export default function contribute(client: PluginClientContext) {
  const removers = [
    client.addWorkspacePanel({
      id: PANEL_ID,
      title: "North star",
      icon: "Target",
      locations: ["workspace", "explorer"],
      Component: NorthStarPanel,
    }),
    client.addWorkspaceRowBadgeItem({ id: "drift", title: "North star", icon: "Target", Component: WorkspaceBadge }),
    client.addComposerItem({ id: "objective", Component: ComposerObjective }),
    client.addComposerItem({ id: "new-workspace-bridge", Component: NewWorkspaceComposerBridge }),
    client.addNewWorkspaceItem({ id: "project-objectives", Component: ProjectObjectivesField }),
    addHeaderButtonToEveryWorkspace(client, "open-panel", (workspaceId) => ({
      title: "North star: this workspace's objectives",
      icon: "Target",
      behavior: {
        kind: "action",
        onPress() {
          client.workspaceLayout(workspaceId).open({ panelId: PANEL_ID }, { placement: { type: "beside" } });
        },
      },
    })),
    client.addCommandCenterItem({
      id: "open-panel",
      title: "Open North star",
      icon: "Target",
      keywords: ["objective", "goal", "drift", "north star", "supervisor", "fleet"],
      context: "workspace",
      onSelect: openPanel,
    }),
    client.addSlashCommand({
      name: "objective",
      description: "Open North star; with no objective, the agent drafts one. Or: objective | criterion | criterion",
      argumentHint: "objective | criterion | criterion",
      context: "agent",
      async onSubmit(context) {
        const parsed = parseObjectiveArgs(context.args);
        if (parsed === null) {
          // Agent-centric: with no objective, the agent drafts one from its own conversation.
          if (readState(context.agent.metadata).objective === undefined) {
            await askAgent(context.paseo, context.agent.id, "set");
          }
        } else {
          const criteria = parsed.criteria.length > 0 ? parsed.criteria : (readState(context.agent.metadata).criteria ?? []);
          await saveObjective(context.paseo, context.agent.id, context.agent.status, objectivePatch(parsed.objective, criteria.slice(0, 5)));
        }
        openPanel(context);
      },
    }),
  ];
  return () => {
    for (const remove of removers) remove();
  };
}
