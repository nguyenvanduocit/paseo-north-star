import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/** Runs the supervisor on one workspace now, whatever the signals say. */
export const checkFleetRpc = defineRpc({
  name: "northstar.fleet.check",
  input: z.object({ workspaceId: z.string() }),
  output: z.object({ started: z.boolean() }),
});
