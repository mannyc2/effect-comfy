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
 *   lists what can be set. It keeps a record of the run (`effect-comfy/records`)
 *   on the user's own computer, unless `--no-record` or `COMFY_RECORD=false`
 *   says not to.
 * - `comfy upload-asset <file> --tag input`, `create-asset-from-hash`,
 *   `add-asset-tags` and `remove-asset-tags`: the asset procedures that take
 *   tags, and `get-asset-content <id> --out <file>`, for a ComfyUI started
 *   with `--enable-assets`.
 * - `comfy mcp [--readonly] [templates...]`: the procedures in `tools` as an
 *   MCP server over stdio, plus one tool per workflow given (as `run` takes
 *   them), named after its file. With `--readonly`, exposes only the
 *   `Tool.Readonly` procedures and refuses workflow templates.
 * - `comfy serve`: a single-backend `ComfyHost` or multi-backend `MultiHost`
 *   (`--backend id=url`, `--config <file>`, or `COMFY_BACKENDS`) that other
 *   processes reach over a WebSocket, bounding each message with
 *   `--max-payload` / `COMFY_HOST_MAX_PAYLOAD` (default 32 MiB).
 * - `comfy backends`: cluster observability and admin control-plane commands
 *   for a multi-backend `comfy serve` host (`list-backends`, `drain-backend`,
 *   `undrain-backend`, `reset-circuit`, `locate-prompt`, etc.).
 * - `comfy codegen --out <file>`: writes the server's node classes as a
 *   module of `Graph` nodes, or with `--classes` and `--from-workflows` just
 *   those, asked for one at a time; `--check` fails when the file is out of
 *   date.
 * - `comfy models --out <file>.d.ts`: writes the names of the server's model
 *   files for an editor to suggest, in a file it has git ignore.
 * - `comfy convert <workflow>`: converts a workflow in the editor's format to
 *   the API format, printed or written to `--out`.
 * - `comfy to-ts <workflow>`: writes a workflow (either format, or a PNG) as
 *   TypeScript that calls the node classes in the module `codegen`
 *   writes (`--nodes`, default `./nodes.ts`), printed or written to `--out`.
 * - `comfy trace`: reads those records: `list`, `show`, `diff`, `now` and
 *   `export`, a timeline for Perfetto.
 * - `comfy draw <workflow>`: draws a workflow the way the editor shows it, as
 *   a PNG or an SVG written to `--out` or a PNG on the clipboard (`--copy`).
 *   The workflow is a file as for `run`, one on stdin (`-`), one saved in
 *   ComfyUI (`saved:<path>`), or one ComfyUI ran, with the images it made
 *   (`job:<id>`, `job:last`).
 *
 * `codegen`, `models`, `convert`, `to-ts` and `draw` take `--object-info <file>`, a node
 * list saved with `comfy get-object-info > object_info.json`, and then call no
 * server at all, but for a workflow that `draw` has to ask ComfyUI for.
 *
 * Client commands accept `--backend <id>` (or `COMFY_BACKEND`), `--tags <a,b>`,
 * and `--affinity <key>` to route calls on a multi-backend host.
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
 * - `COMFY_HOST_ADMIN_TOKEN`: optional separate admin token for mutating
 *   `comfy backends` procedures and `comfy subscribe-logs`, for both sides.
 *   The other commands never send it: they need `COMFY_HOST_TOKEN`.
 * - `COMFY_BACKENDS`: optional comma-separated `id=url` backend list for
 *   multi-backend `comfy serve`.
 * - `COMFY_BACKEND`: optional default `x-comfy-backend` header for client
 *   commands.
 * - `COMFYUI_USER`: the user whose saved workflows to use, on a ComfyUI
 *   started with `--multi-user`.
 *
 * `comfy run` keeps its records in `COMFY_RECORD_DIR`, or else in
 * `effect-comfy/runs` in `XDG_STATE_HOME` (`~/.local/state` when unset).
 * `COMFY_RECORD=false` turns them off.
 *
 * A command reads them, and connects, only when it calls ComfyUI or serves
 * it: `--help`, `--version`, and `codegen`, `models`, `convert`, `to-ts` or `draw` with
 * `--object-info` need neither.
 *
 * `COMFY_DRAW_LAYOUT`, `COMFY_DRAW_LOOK`, `COMFY_DRAW_THEME`, `COMFY_DRAW_SIZE`,
 * `COMFY_DRAW_CAPTION`, `COMFY_DRAW_BACKDROP`, `COMFY_DRAW_PADDING` and
 * `COMFY_DRAW_FONT` stand in for the flags of `comfy draw` with those names.
 *
 * @since 0.0.0
 */
import {
  Array,
  type Cause,
  type Config,
  Context,
  Effect,
  type FileSystem,
  Layer,
  Option,
  type Path,
  type PlatformError,
  type Redacted,
  Schema,
  SchemaGetter,
  SchemaIssue,
  String
} from "effect"
import { type CliError, Command, Flag, GlobalFlag } from "effect/cli"
import { Headers, type HttpClient, type HttpServer } from "effect/http"
import { RpcClient, type RpcGroup } from "effect/rpc"
import type { Socket } from "effect/socket"
import { ComfyClient, ComfyConnection, type ComfyError, ComfyRpcs } from "effect-comfy"
import { RpcCli } from "effect-comfy/cli"
import { ClusterClient } from "effect-comfy/host"
import { PoolRouting, PoolSchema } from "effect-comfy/pool"
import type { RunRecords } from "effect-comfy/records"
import type { EditorWorkflow, PngMetadata, Template } from "effect-comfy/workflow"
import { addAssetTags, createAssetFromHash, getAssetContent, removeAssetTags, uploadAsset } from "./commands/assets.ts"
import * as Backends from "./commands/backends.ts"
import { codegen } from "./commands/codegen.ts"
import { convert } from "./commands/convert.ts"
import { draw } from "./commands/draw.ts"
import { getImage, uploadImage, uploadMask } from "./commands/images.ts"
import * as Mcp from "./commands/mcp.ts"
import { models } from "./commands/models.ts"
import { run as runCommand } from "./commands/run.ts"
import * as Serve from "./commands/serve.ts"
import { toTs } from "./commands/toTs.ts"
import { trace, type TraceUnavailable } from "./commands/trace.ts"
import type { NotCopied } from "./internal/clipboard.ts"
import { clientToken, comfyBackend, comfyEndpoint, hostToken, hostUrl } from "./internal/config.ts"
import type { NotDrawn } from "./internal/drawImage.ts"
import type { InvalidHostConfig } from "./internal/hostConfig.ts"
import type { UnsafeOutputPath } from "./internal/outputs.ts"
import type { Unusable } from "./internal/unusable.ts"

type Tag = RpcGroup.Rpcs<typeof ComfyRpcs.ComfyRpcs>["_tag"]

/**
 * The procedures with a derived subcommand. `Run`, `DescribeTemplate` and
 * `RunTemplate` are behind the hand-written `run`; `GetImageStream`,
 * `UploadImage` and `UploadMask` are behind `get-image`, `upload-image` and
 * `upload-mask`, which write and read local files rather than JSON, as
 * `GetAssetContentStream` and `UploadAsset` are behind `get-asset-content` and
 * `upload-asset`. `CreateAssetFromHash`, `AddAssetTags` and `RemoveAssetTags`
 * are hand-written because `--tags`, the flag their `tags` would be, already
 * picks a backend on every client command.
 *
 * @since 0.0.0
 * @category constants
 */
export const commands = [
  "GetSystemStats",
  "GetFeatures",
  "GetObjectInfo",
  "SearchNodes",
  "SuggestNodes",
  "GetNodeReplacements",
  "ListModelFolders",
  "ListModels",
  "GetModelMetadata",
  "ListEmbeddings",
  "QueuePrompt",
  "GetQueue",
  "CancelQueued",
  "ClearQueue",
  "Interrupt",
  "FreeMemory",
  "GetHistory",
  "ListJobs",
  "GetJob",
  "DeleteHistory",
  "ClearHistory",
  "WatchPrompt",
  "QueueStatus",
  "Events",
  "SubscribeLogs",
  "ListWorkflows",
  "GetWorkflow",
  "SaveWorkflow",
  "MoveWorkflow",
  "DeleteWorkflow",
  "ListTemplates",
  "SearchTemplates",
  "ListAssets",
  "GetAsset",
  "HasAssetHash",
  "UpdateAsset",
  "DeleteAsset",
  "ListAssetTags",
  "RefineAssetTags"
] as const satisfies ReadonlyArray<Tag>

/**
 * The procedures an MCP client sees. `QueueStatus`, `Events` and
 * `SubscribeLogs` never end, so they are not tools. `GetImage` and
 * `GetAssetContent` return an MCP image content block, or the size of a file
 * that is not an image; `UploadImage`, `UploadMask` and `UploadAsset` take
 * base64-encoded bytes. `GetImageStream` and `GetAssetContentStream` are not
 * tools, since a tool's answer is read whole.
 *
 * @since 0.0.0
 * @category constants
 */
export const tools = [
  "GetSystemStats",
  "GetFeatures",
  "GetObjectInfo",
  "SearchNodes",
  "SuggestNodes",
  "GetNodeReplacements",
  "ListModelFolders",
  "ListModels",
  "GetModelMetadata",
  "ListEmbeddings",
  "QueuePrompt",
  "GetQueue",
  "CancelQueued",
  "ClearQueue",
  "Interrupt",
  "FreeMemory",
  "GetHistory",
  "ListJobs",
  "GetJob",
  "DeleteHistory",
  "ClearHistory",
  "GetImage",
  "UploadImage",
  "UploadMask",
  "Run",
  "WatchPrompt",
  "DescribeTemplate",
  "RunTemplate",
  "ListWorkflows",
  "GetWorkflow",
  "SaveWorkflow",
  "MoveWorkflow",
  "DeleteWorkflow",
  "ListTemplates",
  "SearchTemplates",
  "ListAssets",
  "GetAsset",
  "GetAssetContent",
  "HasAssetHash",
  "UploadAsset",
  "CreateAssetFromHash",
  "UpdateAsset",
  "DeleteAsset",
  "ListAssetTags",
  "RefineAssetTags",
  "AddAssetTags",
  "RemoveAssetTags"
] as const satisfies ReadonlyArray<Tag>

/**
 * Where `comfy serve` listens and its WebSocket message limit.
 *
 * @since 0.0.0
 * @category models
 */
export type Address = Serve.Address

/**
 * ComfyUI at `COMFYUI_URL`, as `COMFYUI_USER`: what single-backend `serve`
 * serves, and what the client calls when `COMFY_HOST_URL` is unset. Nothing
 * connects until a call.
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

const clientLayer = (
  token: Effect.Effect<Option.Option<Redacted.Redacted>, Config.ConfigError>
): Layer.Layer<ComfyClient.ComfyClient, Config.ConfigError, HttpClient.HttpClient | Socket.WebSocketConstructor> =>
  Layer.unwrap(
    Effect.gen(function* () {
      const host = yield* hostUrl
      if (Option.isNone(host)) {
        return ComfyClient.layerFromConnection.pipe(Layer.provide(layerConnection))
      }
      return ClusterClient.layerComfyClient({ url: host.value.href, token: Option.getOrUndefined(yield* token) })
    })
  )

/**
 * The client of every command but `serve`, `backends` and `subscribe-logs`:
 * the host at `COMFY_HOST_URL` (supporting both single-backend `ComfyHost` and
 * multi-backend `MultiHost` via `ClusterClient.layerComfyClient`), with
 * `COMFY_HOST_TOKEN`, when set, and ComfyUI over `layerConnection` otherwise.
 * It never sends `COMFY_HOST_ADMIN_TOKEN`, which these commands do not need.
 *
 * @since 0.0.2
 * @category layers
 */
export const layerClient: Layer.Layer<
  ComfyClient.ComfyClient,
  Config.ConfigError,
  HttpClient.HttpClient | Socket.WebSocketConstructor
> = clientLayer(hostToken)

/**
 * The client of `subscribe-logs`: `layerClient`, but with
 * `COMFY_HOST_ADMIN_TOKEN` first, since a host with an admin token serves
 * ComfyUI's log to that token alone.
 *
 * @since 0.0.4
 * @category layers
 */
export const layerLogClient: Layer.Layer<
  ComfyClient.ComfyClient,
  Config.ConfigError,
  HttpClient.HttpClient | Socket.WebSocketConstructor
> = clientLayer(clientToken({ preferAdmin: true }))

const decodeBackendTag = Schema.decodeUnknownOption(PoolSchema.BackendTag)

const TagsCsvSchema = Schema.String.pipe(
  Schema.decodeTo(Schema.Array(PoolSchema.BackendTag), {
    decode: SchemaGetter.transformEffect((raw) => {
      const parts = Array.filter(
        Array.map(String.split(raw, ","), (part) => String.trim(part)),
        (part) => !String.isEmpty(part)
      )
      if (!Array.isReadonlyArrayNonEmpty(parts)) {
        return Effect.fail(new SchemaIssue.InvalidValue({ message: "must contain at least one tag" }))
      }
      const tags: Array<PoolSchema.BackendTag> = []
      for (const part of parts) {
        const tag = decodeBackendTag(part)
        if (Option.isNone(tag)) {
          return Effect.fail(new SchemaIssue.InvalidValue({ message: `invalid backend tag "${part}"` }))
        }
        tags.push(tag.value)
      }
      return Effect.succeed(Array.dedupe(tags))
    }),
    encode: SchemaGetter.forbidden(() => "--tags is only decoded")
  })
)

const BackendFlag = GlobalFlag.Setting("backend")({
  flag: Flag.String("backend").pipe(
    Flag.withSchema(PoolSchema.BackendId),
    Flag.withDescription("Target a named backend on a multi-backend host (x-comfy-backend)"),
    Flag.optional
  )
})

const TagsFlag = GlobalFlag.Setting("tags")({
  flag: Flag.String("tags").pipe(
    Flag.withSchema(TagsCsvSchema),
    Flag.withDescription("Comma-separated backend capability tags (x-comfy-tags)"),
    Flag.optional
  )
})

const AffinityFlag = GlobalFlag.Setting("affinity")({
  flag: Flag.String("affinity").pipe(
    Flag.withSchema(Schema.NonEmptyString),
    Flag.withDescription("Model/checkpoint affinity key for consistent-hash routing (x-comfy-affinity)"),
    Flag.optional
  )
})

const clientRoutingFlags = [BackendFlag, TagsFlag, AffinityFlag] as const

const routingHeaders: Effect.Effect<
  Headers.Headers,
  Config.ConfigError,
  | GlobalFlag.Setting.Identifier<"backend">
  | GlobalFlag.Setting.Identifier<"tags">
  | GlobalFlag.Setting.Identifier<"affinity">
> = Effect.gen(function* () {
  const existing = yield* RpcClient.CurrentHeaders
  const backendFlag = yield* BackendFlag
  const tagsFlag = yield* TagsFlag
  const affinityFlag = yield* AffinityFlag
  // Only fall back to ambient COMFY_BACKEND when no explicit routing flag was
  // passed on the CLI, so `--tags` / `--affinity` can route pooled calls even
  // when COMFY_BACKEND is set in the shell.
  const targetBackend =
    Option.isSome(backendFlag) || Option.isSome(tagsFlag) || Option.isSome(affinityFlag)
      ? backendFlag
      : yield* comfyBackend
  let headers = existing
  if (Option.isSome(targetBackend)) {
    headers = Headers.set(headers, PoolRouting.backendHeader, targetBackend.value)
  }
  if (Option.isSome(tagsFlag)) {
    headers = Headers.set(headers, PoolRouting.tagsHeader, Array.join(tagsFlag.value, ","))
  }
  if (Option.isSome(affinityFlag)) {
    headers = Headers.set(headers, PoolRouting.affinityHeader, affinityFlag.value)
  }
  return headers
})

const withRoutingFlags = <Name extends string, Input, ContextInput, E, R>(
  command: Command.Command<Name, Input, ContextInput, E, R>
) =>
  command.pipe(
    Command.provideEffect(RpcClient.CurrentHeaders, routingHeaders),
    Command.withGlobalFlags(clientRoutingFlags)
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
  | InvalidHostConfig
  | Backends.MissingHostUrl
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
  | Unusable
  | TraceUnavailable
  | NotDrawn
  | NotCopied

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
  /** The client of `subscribe-logs` (`layerLogClient`), built only by it. */
  readonly logClient: Layer.Layer<ComfyClient.ComfyClient, EC, RC>
  /** What single-backend `serve` serves (`layerConnection`), built only by `serve`. */
  readonly connection: Layer.Layer<ComfyConnection.ComfyConnection, EN, RN>
  /**
   * Where `run` keeps its records and `trace` reads them, which for the
   * binary is `RunRecords.layer`. Left out, `run` keeps none, and there is no
   * `trace`.
   */
  readonly records?: Layer.Layer<RunRecords.RunRecords, never, FileSystem.FileSystem | Path.Path> | undefined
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
  const logClient = Effect.map(Layer.build(options.logClient), (context) =>
    Context.get(context, ComfyClient.ComfyClient)
  )
  const derived = Array.map(
    [
      ...RpcCli.subcommands(ComfyRpcs.ComfyRpcs, {
        client,
        expose: Array.filter(commands, (tag) => tag !== "SubscribeLogs"),
        headers: routingHeaders
      }),
      ...RpcCli.subcommands(ComfyRpcs.ComfyRpcs, {
        client: logClient,
        expose: ["SubscribeLogs"],
        headers: routingHeaders
      })
    ],
    (sub) => Command.withGlobalFlags(sub, clientRoutingFlags)
  )
  const comfy = Command.make("comfy").pipe(
    Command.withDescription("ComfyUI from the terminal, as MCP tools, or behind an RPC host"),
    Command.withSubcommands([
      ...derived,
      withRoutingFlags(Command.provide(runCommand, Layer.merge(options.client, options.records ?? Layer.empty))),
      withRoutingFlags(Command.provide(getImage, options.client)),
      withRoutingFlags(Command.provide(uploadImage, options.client)),
      withRoutingFlags(Command.provide(uploadMask, options.client)),
      withRoutingFlags(Command.provide(getAssetContent, options.client)),
      withRoutingFlags(Command.provide(uploadAsset, options.client)),
      withRoutingFlags(Command.provide(createAssetFromHash, options.client)),
      withRoutingFlags(Command.provide(addAssetTags, options.client)),
      Command.withGlobalFlags(removeAssetTags(client, routingHeaders), clientRoutingFlags),
      Command.withGlobalFlags(
        Mcp.mcp({ version: options.version, tools, client, headers: routingHeaders }),
        clientRoutingFlags
      ),
      Serve.serve({ server: options.server, connection: options.connection }),
      Backends.backends,
      ...(options.records === undefined ? [] : [Command.provide(trace, options.records)]),
      Command.withGlobalFlags(codegen(client, routingHeaders), clientRoutingFlags),
      Command.withGlobalFlags(models(client, routingHeaders), clientRoutingFlags),
      Command.withGlobalFlags(convert(client, routingHeaders), clientRoutingFlags),
      Command.withGlobalFlags(toTs(client, routingHeaders), clientRoutingFlags),
      Command.withGlobalFlags(draw(client, routingHeaders), clientRoutingFlags)
    ])
  )
  return (
    args: ReadonlyArray<string>
  ): Effect.Effect<
    void,
    Failure<E> | EC | EN,
    Command.Environment | HttpClient.HttpClient | Socket.WebSocketConstructor | RC | RN
  > => Command.runWith(comfy, { version: options.version })(args)
}
