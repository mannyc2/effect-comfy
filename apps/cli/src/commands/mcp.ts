/**
 * `comfy mcp [templates...]`: the procedures as an MCP server over stdio,
 * plus one tool per workflow given.
 */
import { type Cause, Effect, Layer, Option, type PlatformError, type Schema } from "effect"
import { McpProtocol, McpServer } from "effect/ai"
import { Argument, Command } from "effect/cli"
import type { RpcGroup } from "effect/rpc"
import { ComfyClient, ComfyRpcs } from "effect-comfy"
import { RpcMcp, TemplateTools } from "effect-comfy/mcp"
import type { PngMetadata } from "effect-comfy/workflow"
import type { Subcommand } from "../internal/subcommand.ts"
import { readTemplate, workflowArgument } from "../internal/workflows.ts"

/**
 * The command, serving the procedures in `tools`. It fails when a workflow
 * given cannot be read or described, or a tool cannot be defined.
 */
export const mcp = (options: {
  readonly version: string
  readonly tools: ReadonlyArray<RpcGroup.Rpcs<typeof ComfyRpcs.ComfyRpcs>["_tag"]>
}): Subcommand<
  "mcp",
  | PngMetadata.InvalidPng
  | Schema.SchemaError
  | PlatformError.PlatformError
  | Cause.IllegalArgumentError
  | RpcMcp.DefinitionError
  | TemplateTools.DescribeError,
  ComfyClient.ComfyClient | Command.Environment
> =>
  Command.make(
    "mcp",
    {
      templates: workflowArgument(
        "template",
        "Also serve this workflow (as run takes it) as a tool named after its file, taking its inputs; repeat for more"
      ).pipe(Argument.atLeast(0))
    },
    Effect.fnUntraced(function* ({ templates }) {
      const read = yield* Effect.forEach(templates, (file) => readTemplate(file, Option.none()))
      return yield* Layer.launch(
        McpServer.layerStdio({
          name: "effect-comfy",
          version: options.version,
          // A client asking for a version not listed is answered with the
          // first, and drops the session when it does not speak it.
          protocols: [
            McpProtocol.v2025_11_25,
            McpProtocol.v2025_06_18,
            McpProtocol.v2025_03_26,
            McpProtocol.v2024_11_05
          ],
          // Built before the server reads its first request, so every tool
          // is listed from the start.
          registrations: Layer.mergeAll(
            RpcMcp.layer(ComfyRpcs.ComfyRpcs, {
              client: Effect.service(ComfyClient.ComfyClient),
              expose: options.tools
            }),
            TemplateTools.layer(read, { reserved: options.tools })
          )
        })
      )
    })
  ).pipe(Command.withDescription("Serve ComfyUI as MCP tools over stdin and stdout."))
