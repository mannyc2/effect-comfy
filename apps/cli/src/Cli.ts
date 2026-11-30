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
 * - `comfy mcp [templates...]`: the procedures in `tools` as an MCP server
 *   over stdio, plus one tool per workflow given (as `run` takes them),
 *   named after its file.
 * - `comfy serve`: a `ComfyHost` that other processes reach over a WebSocket.
 * - `comfy codegen --out <file>`: writes the server's node classes as a
 *   module of `Graph` nodes; `--check` fails when the file is out of date.
 * - `comfy convert <workflow>`: converts a workflow in the editor's format to
 *   the API format, printed or written to `--out`.
 *
 * `codegen` and `convert` take `--object-info <file>`, a node list saved with
 * `comfy get-object-info > object_info.json`, and then call no server at all.
 *
 * Where the calls go is configuration, read by `layer`:
 *
 * - `COMFYUI_URL` (default `http://127.0.0.1:8188`): the ComfyUI server.
 * - `COMFY_HOST_URL`: when set, every command except `serve` talks to this
 *   `comfy serve` host (`ws://host:8189/rpc`) instead of ComfyUI.
 * - `COMFY_HOST_TOKEN`: the host's token, for both sides. `serve` needs it,
 *   and never prints it.
 * - `COMFYUI_USER`: the user whose saved workflows to use, on a ComfyUI
 *   started with `--multi-user`.
 *
 * @since 0.0.0
 */
import { type Cause, type Config, Effect, Layer, Option, type PlatformError, type Schema } from "effect"
import { type CliError, Command } from "effect/cli"
import type { HttpClient, HttpServer } from "effect/http"
import type { RpcGroup } from "effect/rpc"
import type { Socket } from "effect/socket"
import { ComfyClient, ComfyConnection, type ComfyError, ComfyRpcs } from "effect-comfy"
import { RpcCli } from "effect-comfy/cli"
import type { EditorWorkflow, PngMetadata, Template } from "effect-comfy/workflow"
import { codegen } from "./commands/codegen.ts"
import { convert } from "./commands/convert.ts"
import { mcp } from "./commands/mcp.ts"
import { run as runCommand } from "./commands/run.ts"
import * as Serve from "./commands/serve.ts"
import { endpoints } from "./internal/config.ts"

type Tag = RpcGroup.Rpcs<typeof ComfyRpcs.ComfyRpcs>["_tag"]

/**
 * The procedures with a derived subcommand. `Run`, `DescribeTemplate` and
 * `RunTemplate` are behind the hand-written `run`; `GetImage` and
 * `UploadImage` move bytes, which JSON flags and output do not suit.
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
  "ListWorkflows",
  "GetWorkflow",
  "SaveWorkflow",
  "MoveWorkflow",
  "DeleteWorkflow",
  "ListTemplates"
] as const satisfies ReadonlyArray<Tag>

/**
 * The procedures an MCP client sees. `QueueStatus` never ends, so it is not a
 * tool, and the image procedures would put raw bytes in the conversation.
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
 * Where `comfy serve` listens.
 *
 * @since 0.0.0
 * @category models
 */
export type Address = Serve.Address

/**
 * `ComfyClient` and `ComfyConnection` from the environment variables above.
 * Talking to ComfyUI directly, the client and `serve` share one connection.
 * Nothing connects until a command makes a call.
 *
 * @since 0.0.0
 * @category layers
 */
export const layer: Layer.Layer<
  ComfyClient.ComfyClient | ComfyConnection.ComfyConnection,
  Config.ConfigError,
  HttpClient.HttpClient | Socket.WebSocketConstructor
> = Layer.unwrap(
  Effect.map(endpoints, ({ baseUrl, host, token, user }) => {
    const client: Layer.Layer<
      ComfyClient.ComfyClient,
      never,
      ComfyConnection.ComfyConnection | Socket.WebSocketConstructor
    > = Option.match(host, {
      onNone: () => ComfyClient.layerFromConnection,
      onSome: (url) => ComfyClient.layerRemote({ url: url.href, token: Option.getOrUndefined(token) })
    })
    return client.pipe(Layer.provideMerge(ComfyConnection.layer({ baseUrl, user: Option.getOrUndefined(user) })))
  })
)

/**
 * What the command needs: the client and connection (`layer`) and the
 * platform's CLI services.
 *
 * @since 0.0.0
 * @category models
 */
export type Requirements = ComfyClient.ComfyClient | ComfyConnection.ComfyConnection | Command.Environment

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
  | Cause.IllegalArgumentError
  | PlatformError.PlatformError
  | Schema.SchemaError
  | RpcCli.DefinitionError
  | RpcCli.InvalidFlag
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
export interface Options<E> {
  readonly version: string
  /** The HTTP server for `comfy serve`, from the platform. */
  readonly server: (address: Address) => Layer.Layer<HttpServer.HttpServer, E>
}

/**
 * Runs the `comfy` command with `args` (without the program name, as
 * `Command.runWith` takes them), calling ComfyUI through the provided
 * `ComfyClient`.
 *
 * @since 0.0.0
 * @category running
 */
export const run =
  <E>(options: Options<E>) =>
  (args: ReadonlyArray<string>): Effect.Effect<void, Failure<E>, Requirements> =>
    Effect.flatMap(Effect.service(ComfyClient.ComfyClient), (client) =>
      Command.runWith(
        Command.make("comfy").pipe(
          Command.withDescription("ComfyUI from the terminal, as MCP tools, or behind an RPC host"),
          Command.withSubcommands([
            ...RpcCli.subcommands(ComfyRpcs.ComfyRpcs, { client, expose: commands }),
            runCommand,
            mcp({ version: options.version, tools }),
            Serve.serve(options.server),
            codegen,
            convert
          ])
        ),
        { version: options.version }
      )(args)
    )
