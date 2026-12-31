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
 * - `comfy write-prompt <request> --for <workflow>`: turns a plain request into a
 *   prompt in the form that the workflow's model reads. `--for` also takes a
 *   model's name, a skill (`krea-2`, `minimax-h3`) or the folder of one, and
 *   without it one of ComfyUI's models is chosen for the request. It asks an
 *   OpenAI-compatible API, or a text encoder running inside ComfyUI (`--clip`
 *   and `--clip-type`).
 *
 * `codegen`, `models`, `convert`, `to-ts` and `draw` take `--object-info <file>`, a node
 * list saved with `comfy get-object-info > object_info.json`, and then call no
 * server at all, but for a workflow that `draw` has to ask ComfyUI for.
 *
 * Client commands accept `--backend <id>` (or `COMFY_BACKEND`), `--tags <a,b>`,
 * and `--affinity <key>` to route calls on a multi-backend host.
 *
 * Where the calls go is configuration, read by the layers in
 * `internal/client.ts`:
 *
 * - `COMFYUI_URL` (default `http://127.0.0.1:8188`): the ComfyUI server.
 * - `COMFY_LOCAL`: a file that says where ComfyUI is on this computer, for the
 *   commands to start it when they need it and it does not run. `COMFYUI_URL`
 *   and `COMFY_HOST_URL` come first. `up` starts it ahead, and `down` stops it.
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
 * A command reads them, and connects, only when it calls ComfyUI or serves
 * it: `--help`, `--version`, `write-prompt` with `--for` and without `--clip`, but
 * for a workflow whose nodes it has to look up, and `codegen`, `models`, `convert`, `to-ts` or
 * `draw` with `--object-info` need neither.
 *
 * Others are for one command, most of them for a flag that is left out:
 *
 * - `COMFY_HOST_PORT`: the port that `comfy serve` listens on, for `--port`.
 * - `COMFY_HOST_MAX_PAYLOAD`: the most bytes in one message to `comfy serve`,
 *   for `--max-payload`.
 * - `COMFY_RECORD`: whether `comfy run` keeps a record of each run, for
 *   `--record`. `false` turns records off.
 * - `COMFY_RECORD_DIR`: the folder of the records of `comfy run`, in place of
 *   `effect-comfy/runs` in `XDG_STATE_HOME` (`~/.local/state` when unset).
 * - `COMFY_DRAW_LAYOUT`: where `comfy draw` puts the nodes, for `--layout`.
 * - `COMFY_DRAW_LOOK`: how `comfy draw` draws the nodes, for `--look`.
 * - `COMFY_DRAW_THEME`: the colors of `comfy draw`, for `--theme`.
 * - `COMFY_DRAW_SIZE`: the size that an image of `comfy draw` fits in, for `--size`.
 * - `COMFY_DRAW_CAPTION`: the words in the bar of the window that `comfy draw`
 *   draws, for `--caption`.
 * - `COMFY_DRAW_BACKDROP`: what `comfy draw` puts behind the window, for `--backdrop`.
 * - `COMFY_DRAW_PADDING`: how much of the backdrop `comfy draw` leaves around the
 *   window, for `--padding`.
 * - `COMFY_DRAW_FONT`: the font file of `comfy draw` for text that is not in the
 *   Latin, Greek or Cyrillic alphabet, for `--font`.
 * - `COMFY_PROMPT_MODEL`: the language model name for `comfy write-prompt`, for `--model`.
 * - `COMFY_PROMPT_API_URL`: the base URL for `comfy write-prompt`, for `--api-url`.
 * - `COMFY_PROMPT_API_KEY`: the API key for `comfy write-prompt` when calling an
 *   OpenAI-compatible service. Without it, `OPENAI_API_KEY` goes to OpenAI (or
 *   `OPENAI_BASE_URL`) and `DEEPSEEK_API_KEY` to DeepSeek, and neither elsewhere.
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
  Schema,
  SchemaGetter,
  SchemaIssue,
  String
} from "effect"
import { type CliError, Command, Flag, GlobalFlag } from "effect/cli"
import { Headers, type HttpClient, type HttpServer } from "effect/http"
import { RpcClient, type RpcGroup } from "effect/rpc"
import type { Socket } from "effect/socket"
import { ComfyClient, type ComfyConnection, type ComfyError, ComfyRpcs } from "effect-comfy"
import { RpcCli } from "effect-comfy/cli"
import { PoolRouting, PoolSchema } from "effect-comfy/pool"
import type { RunNotes, RunRecords } from "effect-comfy/records"
import type { EditorWorkflow, Template } from "effect-comfy/workflow"
import { addAssetTags, createAssetFromHash, getAssetContent, removeAssetTags, uploadAsset } from "./commands/assets.ts"
import * as Backends from "./commands/backends.ts"
import { codegen } from "./commands/codegen.ts"
import { convert } from "./commands/convert.ts"
import { draw } from "./commands/draw.ts"
import { getImage, uploadImage, uploadMask } from "./commands/images.ts"
import * as Local from "./commands/local.ts"
import * as Mcp from "./commands/mcp.ts"
import { models } from "./commands/models.ts"
import { run as runCommand } from "./commands/run.ts"
import * as Serve from "./commands/serve.ts"
import { toTs } from "./commands/toTs.ts"
import { trace, type TraceUnavailable } from "./commands/trace.ts"
import { writePrompt } from "./commands/writePrompt.ts"
import type { NotCopied } from "./internal/clipboard.ts"
import { comfyBackend, type MissingHostUrl, requiredHostUrl } from "./internal/config.ts"
import type { NotDrawn } from "./internal/drawImage.ts"
import type { InvalidHostConfig } from "./internal/hostConfig.ts"
import type { UnsafeOutputPath } from "./internal/outputs.ts"
import { sayUnanswered } from "./internal/unanswered.ts"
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
 * that a model is not shown, and why; `UploadImage`, `UploadMask` and
 * `UploadAsset` take base64-encoded bytes. `GetImageStream` and
 * `GetAssetContentStream` are not tools, since a tool's answer is read whole.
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

// A header that says which of a host's ComfyUIs a call is for, when `from` gives it a value.
const route = (from: string, header: string, given: Option.Option<string>) =>
  Option.map(given, (value) => ({ from, header, value }))

// Without a host there is only the ComfyUI on this computer, which may be
// another than the one asked for: `comfy clear-queue --backend gpu-2` must not
// empty the queue here.
const routingHeaders: Effect.Effect<
  Headers.Headers,
  Config.ConfigError | MissingHostUrl,
  | GlobalFlag.Setting.Identifier<"backend">
  | GlobalFlag.Setting.Identifier<"tags">
  | GlobalFlag.Setting.Identifier<"affinity">
> = Effect.gen(function* () {
  const tags = Option.map(yield* TagsFlag, (all) => Array.join(all, ","))
  const flags = Array.getSomes([
    route("--backend", PoolRouting.backendHeader, yield* BackendFlag),
    route("--tags", PoolRouting.tagsHeader, tags),
    route("--affinity", PoolRouting.affinityHeader, yield* AffinityFlag)
  ])
  // Any flag stands in place of the variable: with `--tags`, the host chooses.
  const routes = Array.isReadonlyArrayNonEmpty(flags)
    ? flags
    : Option.toArray(route("COMFY_BACKEND", PoolRouting.backendHeader, yield* comfyBackend))
  if (Array.isReadonlyArrayNonEmpty(routes)) {
    yield* requiredHostUrl(Array.headNonEmpty(routes).from)
  }
  return Headers.setAll(
    yield* RpcClient.CurrentHeaders,
    Array.map(routes, ({ header, value }) => [header, value] as const)
  )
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
  | Local.Failure
  | MissingHostUrl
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
   * The client a command calls ComfyUI through (`Client.layerClient`), built by
   * the command when it runs and only when it calls ComfyUI.
   */
  readonly client: Layer.Layer<ComfyClient.ComfyClient, EC, RC>
  /** The client of `subscribe-logs` (`Client.layerLogClient`), built only by it. */
  readonly logClient: Layer.Layer<ComfyClient.ComfyClient, EC, RC>
  /** What single-backend `serve` serves (`Client.layerConnection`), built only by `serve`. */
  readonly connection: Layer.Layer<ComfyConnection.ComfyConnection, EN, RN>
  /**
   * Where `run` keeps its records and `trace` reads them, which for the
   * binary is `RunRecords.layer`. Left out, `run` keeps none, and there is no
   * `trace`.
   */
  readonly records?: Layer.Layer<RunRecords.RunRecords, never, FileSystem.FileSystem | Path.Path> | undefined
  /**
   * Whom `run` asks what went on inside ComfyUI, for its record (`Client.layerNotes`).
   * Left out, a record has nothing of that.
   */
  readonly notes?: Layer.Layer<RunNotes.RunNotes, EC, RC> | undefined
}

const isProcedureFailed = Schema.is(RpcCli.ProcedureFailed)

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
    Command.withDescription(
      "ComfyUI from the terminal, as MCP tools, or behind an RPC host. COMFYUI_URL says where ComfyUI is (default: http://127.0.0.1:8188). COMFY_HOST_URL names a `comfy serve` to ask instead, with its token in COMFY_HOST_TOKEN."
    ),
    Command.withSubcommands([
      ...derived,
      withRoutingFlags(
        Command.provide(
          runCommand,
          Layer.mergeAll(options.client, options.records ?? Layer.empty, options.notes ?? Layer.empty)
        )
      ),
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
      Local.up,
      Local.down,
      ...(options.records === undefined ? [] : [Command.provide(trace, options.records)]),
      Command.withGlobalFlags(codegen(client, routingHeaders), clientRoutingFlags),
      Command.withGlobalFlags(models(client, routingHeaders), clientRoutingFlags),
      Command.withGlobalFlags(convert(client, routingHeaders), clientRoutingFlags),
      Command.withGlobalFlags(toTs(client, routingHeaders), clientRoutingFlags),
      Command.withGlobalFlags(draw(client, routingHeaders), clientRoutingFlags),
      Command.withGlobalFlags(writePrompt(client, routingHeaders), clientRoutingFlags)
    ])
  )
  return (
    args: ReadonlyArray<string>
  ): Effect.Effect<
    void,
    Failure<E> | EC | EN,
    Command.Environment | HttpClient.HttpClient | Socket.WebSocketConstructor | RC | RN
  > =>
    Command.runWith(comfy, { version: options.version })(args).pipe(
      Effect.tapError((error) => sayUnanswered(isProcedureFailed(error) ? error.cause : error))
    )
}
