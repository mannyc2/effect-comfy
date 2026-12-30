import { NodeServices } from "@effect/platform-node"
import { Layer } from "effect"
import { McpClient, McpProtocol } from "effect/ai"
import { ChildProcess } from "effect/process"

// Starts postcards.ts, and speaks to it as an agent does.
export const Postcards = McpClient.layerStdio({
  name: "agent",
  version: "1.0.0",
  command: ChildProcess.make("node", ["postcards.ts"], {
    forceKillAfter: "3 seconds"
  }),
  protocol: McpProtocol.v2025_11_25
}).pipe(Layer.provideMerge(NodeServices.layer))
