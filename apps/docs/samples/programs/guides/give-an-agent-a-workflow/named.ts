// @name postcards.ts
// @caller guides/give-an-agent-a-workflow/agent starts
import { NodeRuntime, NodeServices } from "@effect/platform-node"
import { Layer, Logger } from "effect"
import { McpProtocol, McpServer } from "effect/ai"
import { ComfySchema } from "effect-comfy"
import { TemplateTools } from "effect-comfy/mcp"
import { Comfy } from "./comfy.ts"

const Tools = TemplateTools.layer([
  {
    name: "postcard",
    source: ComfySchema.TemplateSource.cases.Saved.make({
      path: ComfySchema.WorkflowPath.make("postcards/autumn.json")
    }),
    settings: {
      description:
        "Paints a square postcard in about ten seconds, and shows it.",
      params: {
        text: {
          input: "Positive.text",
          description: "What is on it: a place, its light, a season"
        }
      }
    }
  }
])

const Server = McpServer.layerStdio({
  name: "postcards",
  version: "1.0.0",
  protocols: [McpProtocol.v2025_11_25, McpProtocol.v2025_06_18],
  registrations: Tools
})

// What goes to stdout is for the agent, so logs go to stderr.
const Logs = Layer.succeed(Logger.LogToStderr, true)

Server.pipe(
  Layer.provide([Comfy, NodeServices.layer, Logs]),
  Layer.launch,
  NodeRuntime.runMain
)
