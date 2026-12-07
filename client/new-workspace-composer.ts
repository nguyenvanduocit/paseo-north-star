import type { PluginComposer } from "@getpaseo/plugin/client";

// A New workspace item cannot reach the screen's composer, and a composer item cannot see the
// selected project. The composer item publishes the New workspace composer here so the
// objectives field starts its agent with the provider, model and mode chosen in the prompt box.

let current: PluginComposer | null = null;

export function publishNewWorkspaceComposer(composer: PluginComposer): () => void {
  current = composer;
  return () => {
    if (current === composer) current = null;
  };
}

export function newWorkspaceComposer(): PluginComposer {
  if (current === null) throw new Error("The New workspace prompt is not ready yet. Try again.");
  return current;
}
