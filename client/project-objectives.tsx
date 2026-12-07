import {
  type AgentRef,
  type PluginComposer,
  type PluginNewWorkspace,
  type PluginPaseoApi,
  type ProjectRef,
  useAgents,
  useComposer,
  useNewWorkspace,
  usePaseo,
  useProject,
  useProjects,
  useWorkspaces,
} from "@getpaseo/plugin/client";
import { Combobox, type ComboboxItem, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect } from "react";
import { openDecisions, readDecisions } from "../shared/decisions";
import { continuePrompt, readState } from "../shared/state";
import { newWorkspaceComposer, publishNewWorkspaceComposer } from "./new-workspace-composer";

interface UnfinishedItem extends ComboboxItem {
  prompt: string;
}

type ProjectHandle = ReturnType<PluginPaseoApi["projects"]["ref"]>;
type WorkspaceCreateInput = NonNullable<Parameters<ProjectHandle["createWorkspace"]>[0]>;

/**
 * New workspace field: the project's unfinished objectives and open decisions. Picking one creates
 * the workspace with the screen's setup and starts an agent on it, with no prompt to type.
 */
export function ProjectObjectivesField() {
  const projectId = useNewWorkspace().project?.id ?? null;
  const projectRef = useProjects({ where: (p) => p.ref.id === projectId, groupBy: undefined })[0] ?? null;
  return projectRef === null ? null : <UnfinishedCombobox projectRef={projectRef} />;
}

function UnfinishedCombobox({ projectRef }: { projectRef: ProjectRef }) {
  const paseo = usePaseo();
  const toast = useToast();
  const newWorkspace = useNewWorkspace();
  const rootPath = useProject(projectRef, (p) => p.rootPath);
  const workspaceIds = new Set(
    useWorkspaces({ where: (w) => w.projectId === projectRef.id && !w.background }).map((ref) => ref.id),
  );
  const agents: readonly AgentRef[] = useAgents({
    where: (a) => workspaceIds.has(a.workspaceId) && !a.background && hasOpenWork(a.metadata),
    orderBy: ["lastActivityAt", "desc"],
    groupBy: undefined,
  });
  if (agents.length === 0 || rootPath === null) return null;
  const project = paseo.projects.ref(projectRef);
  const projectRoot = rootPath;

  async function search({ query }: { query: string }): Promise<UnfinishedItem[]> {
    const snapshots = await Promise.all(agents.map(async (ref) => (await paseo.agents.ref(ref).refresh())?.agent ?? null));
    const needle = query.trim().toLowerCase();
    return snapshots
      .flatMap((agent) => (agent === null ? [] : [toItem(agent.id, agent.title, agent.metadata ?? {})]))
      .filter((item): item is UnfinishedItem => item !== null)
      .filter((item) => needle.length === 0 || `${item.label} ${item.description ?? ""}`.toLowerCase().includes(needle));
  }

  return (
    <Combobox<UnfinishedItem>
      title={`${agents.length} unfinished`}
      icon="Target"
      value={null}
      search={search}
      onSelect={async ({ item }) => {
        try {
          const input = workspaceInput(newWorkspace, projectRef.id, projectRoot, newWorkspaceComposer(), item.prompt);
          const workspace = await project.createWorkspace(input);
          toast.show(`Started "${item.label}" in ${workspace.name ?? "a new workspace"}`, { variant: "success" });
        } catch (error) {
          toast.error(error instanceof Error ? error.message : String(error));
        }
      }}
    />
  );
}

/** Composer item: publishes the New workspace composer for ProjectObjectivesField. Draws nothing. */
export function NewWorkspaceComposerBridge() {
  const composer = useComposer();
  const onNewWorkspace = composer.context === "new-workspace";
  useEffect(() => (onNewWorkspace ? publishNewWorkspaceComposer(composer) : undefined), [onNewWorkspace, composer]);
  return null;
}

/** The workspace the screen's own Create would make, with `prompt` as the first agent's message. */
function workspaceInput(
  setup: PluginNewWorkspace,
  projectId: string,
  projectRoot: string,
  composer: PluginComposer,
  prompt: string,
): WorkspaceCreateInput {
  const { provider, model, mode, thinking, options } = composer.agent;
  if (provider === null) throw new Error("Choose an agent provider in the prompt box first.");
  const agent: WorkspaceCreateInput["agent"] = {
    cwd: projectRoot,
    config: {
      provider: model === null ? provider : `${provider}/${model}`,
      ...(mode !== null ? { modeId: mode } : {}),
      ...(thinking !== null ? { thinkingOptionId: thinking } : {}),
      options,
    },
    prompt,
  };
  if (setup.isolation === "local") return { agent, firstAgentContext: { prompt, attachments: [] } };
  if (setup.baseRef?.type === "change-request") {
    throw new Error("Starting from a change request is not supported here. Pick a branch as the base.");
  }
  return {
    agent,
    firstAgentContext: { prompt, attachments: [] },
    source: {
      kind: "worktree",
      projectId,
      cwd: projectRoot,
      action: "branch-off",
      ...(setup.baseRef !== null ? { refName: setup.baseRef.name } : {}),
      ...(setup.branch !== null ? { branchName: setup.branch } : {}),
    },
  };
}

function hasOpenWork(metadata: Readonly<Record<string, unknown>>): boolean {
  return readState(metadata).objective !== undefined || openDecisions(readDecisions(metadata)).length > 0;
}

function toItem(agentId: string, title: string | null, metadata: Readonly<Record<string, unknown>>): UnfinishedItem | null {
  const state = readState(metadata);
  const questions = openDecisions(readDecisions(metadata)).map((d) => d.question);
  const label = state.objective ?? questions[0];
  if (label === undefined) return null;
  const criteria = state.criteria ?? [];
  const description = [
    criteria.length > 0 ? `${criteria.length} criteria` : null,
    questions.length > 0 ? `${questions.length} open decision${questions.length > 1 ? "s" : ""}` : null,
    title,
  ]
    .filter((part): part is string => part !== null && part.length > 0)
    .join(" · ");
  return {
    id: agentId,
    label,
    description,
    prompt: continuePrompt({ agentId, agentTitle: title, objective: state.objective, criteria, openQuestions: questions }),
  };
}
