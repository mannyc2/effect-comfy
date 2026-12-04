/**
 * The `comfy` command.
 *
 * - One subcommand per procedure in `commands`, derived by `RpcCli`
 *   (`comfy get-queue`, `comfy watch-prompt --prompt-id ...`), printing JSON.
 * - `comfy run <workflow>`: queues a workflow, prints one JSON line per
 *   event, and with `--out` saves the output images. The workflow is a file
 *   (API format, the editor's format, or a PNG that ComfyUI saved), a
 *   workflow saved in ComfyUI (`saved:portraits/fox.json`), or one from its
 *   template gallery (`gallery:<name>`, `gallery:<custom node>/<name>`).
 *   `--set`, `--upload`, `--only` and `--randomize-seeds` run it as a
 *   template, checking every value against the server first; `--params`
 *   lists what can be set.
 * - `comfy mcp [--readonly] [templates...]`: the procedures in `tools` as an
 *   MCP server over stdio, plus one tool per workflow given (as `run` takes
 *   them), named after its file. With `--readonly`, exposes only the
 *   `Tool.Readonly` procedures and refuses workflow templates.
 * - `comfy serve`: a `ComfyHost` that other processes reach over a WebSocket,
 *   bounding each message with `--max-payload` / `COMFY_HOST_MAX_PAYLOAD`
 *   (default 32 MiB).
 * - `comfy codegen --out <file>`: writes the server's node classes as a
 *   module of `Graph` nodes; `--check` fails when the file is out of date.
 * - `comfy convert <workflow>`: converts a workflow in the editor's format to
 *   the API format, printed or written to `--out`.
 *
 * `codegen` and `convert` take `--object-info <file>`, a node list saved with
 * `comfy get-object-info > object_info.json`, and then call no server at all.
 *
 * Where the calls go is configuration, read by `layerClient` and
 * `layerConnection`:
 *
 * - `COMFYUI_URL` (default `http://127.0.0.1:8188`): the ComfyUI server.
 * - `COMFY_HOST_URL`: when set, every command except `serve` talks to this
 *   `comfy serve` host instead of ComfyUI, at the `ws://` or `wss://` URL
 *   `serve` prints (`ws://host:8189/rpc`).
 * - `COMFY_HOST_TOKEN`: the host's token, for both sides, with no whitespace
 *   at either end. `serve` needs it, and never prints it.
 * - `COMFYUI_USER`: the user whose saved workflows to use, on a ComfyUI
 *   started with `--multi-user`.
 *
 * A command reads them, and connects, only when it calls ComfyUI or serves
 * it: `--help`, `--version`, and `codegen` or `convert` with
 * `--object-info` need neither.
 *
 * @since 0.0.0
 */
import { type Cause, type Config, Context, Effect, Layer, Option, type PlatformError, type Schema } from "effect"
import { type CliError, Command } from "effect/cli"
import type { HttpClient, HttpServer } from "effect/http"
import type { RpcGroup } from "effect/rpc"
import type { Socket } from "effect/socket"
import { ComfyClient, ComfyConnection, type ComfyError, ComfyRpcs } from "effect-comfy"
import { RpcCli } from "effect-comfy/cli"
import type { EditorWorkflow, PngMetadata, Template } from "effect-comfy/workflow"
import { codegen } from "./commands/codegen.ts"
import { convert } from "./commands/convert.ts"
import { getImage, uploadImage } from "./commands/images.ts"
import * as Mcp from "./commands/mcp.ts"
import { run as runCommand } from "./commands/run.ts"
import * as Serve from "./commands/serve.ts"
import { comfyEndpoint, hostEndpoint } from "./internal/config.ts"
import type { UnsafeOutputPath } from "./internal/outputs.ts"

type Tag = RpcGroup.Rpcs<typeof ComfyRpcs.ComfyRpcs>["_tag"]

/**
 * The procedures with a derived subcommand. `Run`, `DescribeTemplate` and
 * `RunTemplate` are behind the hand-written `run`; `GetImage` and
 * `UploadImage` are behind `get-image` and `upload-image`.
 *
 * @since 0.0.0
 * @category constants
 */
export const commands = [
  "GetSystemStats",
  "GetObjectInfo",
  "ListModelFolders",
  "ListModels",
  "ListEmbeddings",
  "QueuePrompt",
  "GetQueue",
  "CancelQueued",
  "ClearQueue",
  "Interrupt",
  "FreeMemory",
  "GetHistory",
  "DeleteHistory",
  "ClearHistory",
  "WatchPrompt",
  "QueueStatus",
  "Events",
  "ListWorkflows",
  "GetWorkflow",
  "SaveWorkflow",
  "MoveWorkflow",
  "DeleteWorkflow",
  "ListTemplates"
] as const satisfies ReadonlyArray<Tag>

/**
 * The procedures an MCP client sees. `QueueStatus` and `Events` never end, so
 * they are not tools, and `UploadImage` takes raw bytes. `GetImage` returns an
 * MCP image content block.
 *
 * @since 0.0.0
 * @category constants
 */
export const tools = [
  "GetSystemStats",
  "GetObjectInfo",
  "ListModelFolders",
  "ListModels",
  "ListEmbeddings",
  "QueuePrompt",
  "GetQueue",
  "CancelQueued",
  "ClearQueue",
  "Interrupt",
  "FreeMemory",
  "GetHistory",
  "DeleteHistory",
  "ClearHistory",
  "GetImage",
  "Run",
  "WatchPrompt",
  "DescribeTemplate",
  "RunTemplate",
  "ListWorkflows",
  "GetWorkflow",
  "SaveWorkflow",
  "MoveWorkflow",
  "DeleteWorkflow",
  "ListTemplates"
] as const satisfies ReadonlyArray<Tag>

/**
 * Where `comfy serve` listens and its WebSocket message limit.
 *
 * @since 0.0.0
 * @category models
 */
export type Address = Serve.Address

/**
 * ComfyUI at `COMFYUI_URL`, as `COMFYUI_USER`: what `serve` serves, and what
 * the client calls when `COMFY_HOST_URL` is unset. Nothing connects until a
 * call.
 *
 * @since 0.0.2
 * @category layers
 */
export const layerConnection: Layer.Layer<
  ComfyConnection.ComfyConnection,
  Config.ConfigError,
  HttpClient.HttpClient | Socket.WebSocketConstructor
> = Layer.unwrap(
  Effect.map(comfyEndpoint, ({ baseUrl, user }) =>
    ComfyConnection.layer({ baseUrl, user: Option.getOrUndefined(user) })
  )
)

/**
 * The client of every command but `serve`: the host at `COMFY_HOST_URL`, with
 * `COMFY_HOST_TOKEN`, when it is set, and ComfyUI over `layerConnection`
 * otherwise.
 *
 * @since 0.0.2
 * @category layers
 */
export const layerClient: Layer.Layer<
  ComfyClient.ComfyClient,
  Config.ConfigError,
  HttpClient.HttpClient | Socket.WebSocketConstructor
> = Layer.unwrap(
  Effect.map(hostEndpoint, ({ host, token }) =>
    Option.match(host, {
      onNone: () => ComfyClient.layerFromConnection.pipe(Layer.provide(layerConnection)),
      onSome: (url) => ComfyClient.layerRemote({ url: url.href, token: Option.getOrUndefined(token) })
    })
  )
)

/**
 * Every way a command can fail. `E` is the HTTP server's error, for `serve`.
 *
 * @since 0.0.0
 * @category models
 */
export type Failure<E> =
  | E
  | CliError.CliError
  | Config.ConfigError
  | Mcp.ReadonlyTemplates
  | Serve.MissingToken
  | UnsafeOutputPath
  | Cause.IllegalArgumentError
  | PlatformError.PlatformError
  | Schema.SchemaError
  | RpcCli.DefinitionError
  | RpcCli.InvalidInput
  | RpcCli.ConfirmationRequired
  | RpcCli.ProcedureFailed
  | ComfyError.ComfyRequestError
  | ComfyError.PromptValidationError
  | ComfyError.RunFailed
  | ComfyError.RunInterrupted
  | Template.TemplateInvalid
  | EditorWorkflow.ConversionFailed
  | ComfyError.WorkflowNotFound
  | PngMetadata.InvalidPng

/**
 * @since 0.0.0
 * @category models
 */
export interface Options<E, EC, RC, EN, RN> {
  readonly version: string
  /** The HTTP server for `comfy serve`, from the platform. */
  readonly server: (address: Address) => Layer.Layer<HttpServer.HttpServer, E>
  /**
   * The client a command calls ComfyUI through (`layerClient`), built by the
   * command when it runs and only when it calls ComfyUI.
   */
  readonly client: Layer.Layer<ComfyClient.ComfyClient, EC, RC>
  /** What `serve` serves (`layerConnection`), built only by `serve`. */
  readonly connection: Layer.Layer<ComfyConnection.ComfyConnection, EN, RN>
}

/**
 * Runs the `comfy` command with `args` (without the program name, as
 * `Command.runWith` takes them).
 *
 * @since 0.0.0
 * @category running
 */
export const run = <E, EC, RC, EN, RN>(options: Options<E, EC, RC, EN, RN>) => {
  // Built by each command that calls ComfyUI, in a scope of that command's.
  const client = Effect.map(Layer.build(options.client), (context) => Context.get(context, ComfyClient.ComfyClient))
  const comfy = Command.make("comfy").pipe(
    Command.withDescription("ComfyUI from the terminal, as MCP tools, or behind an RPC host"),
    Command.withSubcommands([
      ...RpcCli.subcommands(ComfyRpcs.ComfyRpcs, { client, expose: commands }),
      Command.provide(runCommand, options.client),
      Command.provide(getImage, options.client),
      Command.provide(uploadImage, options.client),
      Mcp.mcp({ version: options.version, tools, client }),
      Command.provide(Serve.serve(options.server), options.connection),
      codegen(client),
      convert(client)
    ])
  )
  return (args: ReadonlyArray<string>): Effect.Effect<void, Failure<E> | EC | EN, Command.Environment | RC | RN> =>
    Command.runWith(comfy, { version: options.version })(args)
}
