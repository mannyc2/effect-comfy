/**
 * `comfy mcp [--readonly] [templates...]`: the procedures as an MCP server
 * over stdio, plus one tool per workflow given.
 */
import { Array, type Cause, Context, Effect, Layer, Option, type PlatformError, Schema, type Scope } from "effect"
import { McpProtocol, McpServer, Tool } from "effect/ai"
import { Argument, CliError, Command, Flag } from "effect/cli"
import type { Headers } from "effect/http"
import { Rpc, RpcClient, type RpcGroup } from "effect/rpc"
import { ComfyClient, ComfyRpcs } from "effect-comfy"
import { RpcMcp, TemplateTools } from "effect-comfy/mcp"
import type { PngMetadata } from "effect-comfy/workflow"
import type { Subcommand } from "../internal/subcommand.ts"
import { embedFlag, readTemplate, withoutWorkflow, workflowArgument } from "../internal/workflows.ts"

type Tag = RpcGroup.Rpcs<typeof ComfyRpcs.ComfyRpcs>["_tag"]

/** What `mcp --readonly` prints when workflow templates are also given. */
export const readonlyTemplates =
  "comfy mcp --readonly cannot serve workflow templates, because template tools run workflows on ComfyUI"

/** `mcp --readonly` was given workflow templates; it shows `readonlyTemplates`. */
export class ReadonlyTemplates extends Schema.TaggedError<ReadonlyTemplates, { readonly brand: unique symbol }>()(
  "ReadonlyTemplates",
  {}
) {
  override get [CliError.userMessage](): string {
    return readonlyTemplates
  }
}

const readonlyTools = (tools: ReadonlyArray<Tag>): ReadonlyArray<Tag> =>
  Array.filter(tools, (tag) => {
    const rpc = ComfyRpcs.ComfyRpcs.requests.get(tag)
    return rpc !== undefined && Rpc.isRpc(rpc) && Context.get(rpc.annotations, Tool.Readonly)
  })

/**
 * The command, serving the procedures in `tools` (or only the `Tool.Readonly`
 * subset with `--readonly`). It builds `client` only after checking flags and
 * reading any workflow templates, and fails when `--readonly` is given
 * templates, a workflow cannot be read or described, or a tool cannot be
 * defined.
 */
export const mcp = <E, R, EH = never, RH = never>(options: {
  readonly version: string
  readonly tools: ReadonlyArray<Tag>
  readonly client: Effect.Effect<ComfyClient.ComfyClient["Service"], E, R>
  readonly headers?: Effect.Effect<Headers.Headers, EH, RH> | undefined
}): Subcommand<
  "mcp",
  | E
  | EH
  | ReadonlyTemplates
  | PngMetadata.InvalidPng
  | Schema.SchemaError
  | PlatformError.PlatformError
  | Cause.IllegalArgumentError
  | RpcMcp.DefinitionError
  | TemplateTools.DescribeError,
  Command.Environment | Exclude<R, Scope.Scope> | RH
> =>
  Command.make(
    "mcp",
    {
      readonly: Flag.Boolean("readonly").pipe(
        Flag.withDescription("Expose only read-only tools (cannot be combined with workflow templates)"),
        Flag.withDefault(false)
      ),
      embed: embedFlag,
      templates: workflowArgument(
        "template",
        "Also serve this workflow (as run takes it) as a tool named after its file, taking its inputs; repeat for more"
      ).pipe(Argument.atLeast(0))
    },
    Effect.fnUntraced(function* ({ embed, readonly, templates }) {
      if (readonly && Array.isReadonlyArrayNonEmpty(templates)) {
        return yield* new ReadonlyTemplates()
      }
      const read = yield* Effect.forEach(templates, (file) =>
        Effect.map(readTemplate(file, Option.none()), (template) => ({
          ...template,
          extraData: embed ? undefined : withoutWorkflow
        }))
      )
      const expose = readonly ? readonlyTools(options.tools) : options.tools
      const rpcTools = RpcMcp.layer(ComfyRpcs.ComfyRpcs, {
        client: Effect.service(ComfyClient.ComfyClient),
        expose
      })
      const registrations = readonly
        ? rpcTools
        : Layer.mergeAll(rpcTools, TemplateTools.layer(read, { reserved: expose }))
      const launch = Layer.launch(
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
          registrations
        }).pipe(Layer.provide(Layer.effect(ComfyClient.ComfyClient, options.client)))
      )
      return yield* options.headers === undefined
        ? launch
        : Effect.provideServiceEffect(launch, RpcClient.CurrentHeaders, options.headers)
    })
  ).pipe(Command.withDescription("Serve ComfyUI as MCP tools over stdin and stdout."))
