/**
 * Give an AI agent ComfyUI as MCP tools: a few safe procedures, and your
 * saved workflows as tools that take their inputs by name.
 *
 *   bun run example examples/src/08-mcp-server.ts portrait.json upscale.json
 *
 * The server speaks MCP over stdin and stdout, so an MCP client starts it.
 * In a client's `mcpServers` config, with the paths for your machine:
 *
 *   "comfyui": {
 *     "command": "bun",
 *     "args": ["--conditions=@effect-comfy/source", "/path/to/08-mcp-server.ts", "portrait.json"],
 *     "env": { "COMFYUI_URL": "http://127.0.0.1:8188" }
 *   }
 *
 * The condition makes Bun read effect-comfy from this repository's source. Leave
 * it out in a project of your own that has effect-comfy installed.
 *
 * The agent then sees `GetSystemStats`, `ListModels`, `GetQueue` and
 * `Interrupt`, plus `portrait` and `upscale`, each taking that workflow's
 * inputs (a prompt, a seed, a size) as typed, described arguments.
 */
import { NodeRuntime, NodeServices, NodeSocket } from "@effect/platform-node"
import { Array, Config, Console, Effect, Layer, Logger, Schema, Stdio, String } from "effect"
import { McpProtocol, McpServer } from "effect/ai"
import { FetchHttpClient } from "effect/http"
import { ComfyClient, ComfyRpcs, ComfySchema } from "effect-comfy"
import { RpcMcp, TemplateTools } from "effect-comfy/mcp"
import { WorkflowProblem } from "effect-comfy/workflow"

/**
 * The procedures an agent may call. Nothing else becomes a tool, so adding a
 * procedure here is a decision: `ClearQueue`, `DeleteWorkflow` and friends
 * stay out. Each tool carries the procedure's description and read-only or
 * destructive hint, which clients show before a call.
 */
const procedures = ["GetSystemStats", "ListModels", "GetQueue", "Interrupt"] as const

/**
 * One tool per saved workflow, named after its file (`portrait.json` becomes
 * `portrait`). Each is checked against the server when the server starts.
 */
export const templates = (paths: ReadonlyArray<string>) =>
  Effect.forEach(paths, (path) =>
    Effect.map(Schema.decodeEffect(ComfySchema.WorkflowPath)(path), (workflowPath): TemplateTools.TemplateTool => ({
      name: RpcMcp.toolName(String.replace(Array.lastNonEmpty(String.split(path, "/")), /\.json$/, "")),
      source: ComfySchema.TemplateSource.cases.Saved.make({ path: workflowPath })
      // Without `settings`, a tool takes every input it can set, named
      // `<node title>.<input>`. To choose the inputs and describe them for
      // the agent, pass settings (or save them in the workflow, under
      // `extra`):
      //
      //   settings: {
      //     description: "Paints a portrait from a description.",
      //     params: {
      //       prompt: { input: "Positive.text", description: "What to paint" },
      //       seed: { input: "KSampler.seed" }
      //     }
      //   }
    }))
  )

/**
 * Everything the server offers. Built before the server reads its first
 * request, so the client sees every tool from the start. Exported so the
 * examples' tests can call the tools.
 */
export const tools = (templateTools: ReadonlyArray<TemplateTools.TemplateTool>) =>
  Layer.mergeAll(
    // `ComfyRpcs` is ComfyUI's API as procedures, the group `ComfyClient` is
    // typed by.
    RpcMcp.layer(ComfyRpcs.ComfyRpcs, {
      client: Effect.service(ComfyClient.ComfyClient),
      expose: procedures
    }),
    // `reserved` keeps a workflow from taking a procedure's tool name.
    TemplateTools.layer(templateTools, { reserved: procedures })
  )

/**
 * The MCP versions the server speaks. A client asking for a version not
 * listed is answered with the first, and drops the session when it does not
 * speak it, so the older versions MCP clients still ask for stay listed.
 * Exported so the examples' tests speak each one.
 */
export const protocols = [
  McpProtocol.v2025_11_25,
  McpProtocol.v2025_06_18,
  McpProtocol.v2025_03_26,
  McpProtocol.v2024_11_05
] as const

export const program = Effect.gen(function* () {
  const paths = yield* (yield* Stdio.Stdio).args
  const templateTools = yield* templates(paths)
  // `Layer.launch` runs the server until stdin closes or the process is
  // stopped.
  return yield* Layer.launch(
    McpServer.layerStdio({
      name: "comfyui",
      version: "1.0.0",
      protocols,
      registrations: tools(templateTools)
    })
  )
}).pipe(
  // Problems found before the server starts. `Console.error` writes to
  // stderr, which MCP clients show in their logs.
  Effect.catchTags({
    SchemaError: (error) => Console.error(`Not a saved workflow path: ${error.message}`),
    WorkflowNotFound: (error) => Console.error(error.message),
    TemplateInvalid: (error) =>
      Effect.forEach(error.problems, (problem) => Console.error(`- ${WorkflowProblem.describe(problem)}`), {
        discard: true
      })
  })
)

// -----------------------------------------------------------------------------
// Wiring
// -----------------------------------------------------------------------------

const ComfyLive = Layer.unwrap(
  Effect.map(Config.URL("COMFYUI_URL").pipe(Config.withDefault(new URL("http://127.0.0.1:8188"))), (baseUrl) =>
    ComfyClient.layer({ baseUrl })
  )
).pipe(Layer.provide([FetchHttpClient.layer, NodeSocket.layerWebSocketConstructor]))

// stdout carries the MCP protocol, so logs and errors go to stderr.
const LogToStderr = Layer.succeed(Logger.LogToStderr, true)

if (import.meta.main) {
  program.pipe(Effect.provide([ComfyLive, NodeServices.layer, LogToStderr]), NodeRuntime.runMain)
}
