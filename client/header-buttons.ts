import type { PluginButton, PluginButtonRegistration, PluginClientContext } from "@getpaseo/plugin/client";

const PAGE_LIMIT = 200;

/**
 * A header button is registered per workspace. This keeps one button on every workspace:
 * the existing ones from the directory listing, new ones as the daemon reports them.
 */
export function addHeaderButtonToEveryWorkspace(
  client: PluginClientContext,
  id: string,
  button: (workspaceId: string) => PluginButton,
): () => void {
  const registrations = new Map<string, PluginButtonRegistration>();
  let stopped = false;

  function add(workspaceId: string) {
    if (stopped || registrations.has(workspaceId)) return;
    registrations.set(workspaceId, client.addHeaderButton({ id, workspaceId, button: button(workspaceId) }));
  }

  function remove(workspaceId: string) {
    registrations.get(workspaceId)?.remove();
    registrations.delete(workspaceId);
  }

  const unsubscribe = client.paseo.workspaces.subscribe((update) => {
    if (update.kind === "upsert") add(update.workspace.id);
    else remove(update.id);
  });

  const listing = (async () => {
    // The first page also starts the daemon's workspace update stream.
    const first = await client.paseo.workspaces.list({ page: { limit: PAGE_LIMIT }, subscribe: {} });
    for (const workspace of first.entries) add(workspace.id);
    let pageInfo = first.pageInfo;
    while (!stopped && pageInfo.hasMore && pageInfo.nextCursor !== null) {
      const next = await client.paseo.workspaces.list({ page: { limit: PAGE_LIMIT, cursor: pageInfo.nextCursor } });
      for (const workspace of next.entries) add(workspace.id);
      pageInfo = next.pageInfo;
    }
    return first.subscription;
  })();
  listing.catch((error: unknown) => console.error("[north-star] listing workspaces for header buttons failed", error));

  return () => {
    stopped = true;
    unsubscribe();
    for (const registration of registrations.values()) registration.remove();
    registrations.clear();
    void listing.then((subscription) => subscription.release()).catch(() => undefined);
  };
}
