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
 *
 * Where the calls go is configuration, read by `layer`:
 *
 * - `COMFYUI_URL` (default `http://127.0.0.1:8188`): the ComfyUI server.
 * - `COMFY_HOST_URL`: when set, every command except `serve` talks to this
 *   `comfy serve` host (`ws://host:8189/rpc`) instead of ComfyUI.
 * - `COMFY_HOST_TOKEN`: the host's token, for both sides.
 * - `COMFYUI_USER`: the user whose saved workflows to use, on a ComfyUI
 *   started with `--multi-user`.
 *
 * @since 0.0.0
 */
import {
  Array,
  type Cause,
  Config,
  Console,
  Effect,
  FileSystem,
  Layer,
  Option,
  Path,
  type PlatformError,
  Record,
  Redacted,
  Schema,
  Stream,
  String
} from "effect"
import { McpProtocol, McpServer } from "effect/ai"
import { Argument, type CliError, Command, Flag } from "effect/cli"
import { SecureRandom } from "effect/crypto"
import { Base64Url } from "effect/encoding"
import { type HttpClient, HttpRouter, HttpServer } from "effect/http"
import type { RpcClientError, RpcGroup } from "effect/rpc"
import type { Socket } from "effect/socket"
import {
  ComfyClient,
  ComfyConnection,
  ComfyHost,
  type ComfyRpcs,
  ComfySchema,
  EditorWorkflow,
  NodeCodegen,
  NodeSpec,
  PngMetadata,
  RpcCli,
  RpcGuards,
  RpcMcp,
  Template,
  TemplateTools
} from "effect-comfy"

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

const comfyUrl = Config.URL("COMFYUI_URL").pipe(Config.withDefault(new URL("http://127.0.0.1:8188")))

const hostToken = Config.option(Config.Redacted("COMFY_HOST_TOKEN"))

const endpoints = Config.all({
  baseUrl: comfyUrl,
  host: Config.option(Config.URL("COMFY_HOST_URL")),
  token: hostToken,
  user: Config.option(Config.String("COMFYUI_USER"))
})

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

const RunEventJson = Schema.fromJsonString(Schema.toCodecJson(ComfySchema.RunEvent))
const DescriptionJson = Schema.fromJsonString(Schema.toCodecJson(Template.Description), { space: 2 })
// What `run` can fail with, the host's token check included.
const RunError = Schema.Union([
  ComfySchema.ComfyRequestError,
  ComfySchema.PromptValidationError,
  ComfySchema.RunFailed,
  ComfySchema.RunInterrupted,
  Template.TemplateInvalid,
  EditorWorkflow.ConversionFailed,
  ComfySchema.WorkflowNotFound,
  RpcGuards.Unauthorized
])
const RunErrorJson = Schema.fromJsonString(Schema.toCodecJson(RunError), { space: 2 })
const isRunError = Schema.is(RunError)
const decodeImage = Schema.decodeUnknownOption(ComfySchema.ImageRef)
const decodeWorkflow = Schema.decodeUnknownEffect(Schema.fromJsonString(ComfySchema.Workflow))
const decodeWorkflowPath = Schema.decodeUnknownEffect(ComfySchema.WorkflowPath)
const decodeGalleryName = Schema.decodeUnknownEffect(ComfySchema.GalleryName)

// `saved:<path>`, and `gallery:<name>` or `gallery:<custom node>/<name>`.
const savedReference = /^saved:(.*)$/s
const galleryReference = /^gallery:(?:([^/]*)\/)?(.*)$/s
const decodeSettings = Schema.decodeUnknownEffect(Schema.fromJsonString(Template.Settings))

// A declared error is printed as JSON, like the derived commands do;
// anything else is left for `runMain` to report.
const printDeclaredError = <A, E, R>(effect: Effect.Effect<A, E, R>, tag: string) =>
  Effect.catchIf(effect, isRunError, (error) =>
    Schema.encodeEffect(RunErrorJson)(error).pipe(
      Effect.flatMap((json) => Console.error(json)),
      Effect.andThen(Effect.fail(new RpcCli.ProcedureFailed({ tag })))
    )
  )

/** Every image in a prompt's outputs. */
const images = (outputs: Readonly<Record<string, ComfySchema.NodeOutput>>) =>
  Array.getSomes(
    Array.map(
      Array.flatMap(Record.values(outputs), (output) => output["images"] ?? []),
      (image) => decodeImage(image)
    )
  )

/**
 * A workflow as `run` and `mcp` take it, its name, its source for the
 * template procedures, and its settings.
 *
 * - `saved:<path>`: a workflow saved in ComfyUI.
 * - `gallery:<name>` or `gallery:<custom node>/<name>`: one from the
 *   template gallery.
 * - Anything else is a file: JSON in either format, or a PNG that ComfyUI
 *   saved, which holds its workflow.
 *
 * Settings are the file given, or for a file `<name>.template.json` beside
 * it when there is one; without either, a workflow in the editor's format
 * uses its own. `api` is the workflow when it is a file in the API format,
 * which `run` can queue as it is.
 */
const readTemplate = Effect.fnUntraced(function* (reference: string, settingsFile: Option.Option<string>) {
  // oxlint-disable-next-line effecttsgo/unstable-api-usage -- reads the workflow and its settings
  const fs = yield* FileSystem.FileSystem
  // oxlint-disable-next-line effecttsgo/unstable-api-usage -- finds the settings beside the workflow
  const path = yield* Path.Path
  const readSettings = (file: Option.Option<string>) =>
    Option.match(file, {
      onNone: () => Effect.undefined,
      onSome: (chosen) => Effect.flatMap(fs.readFileString(chosen), decodeSettings)
    })
  const saved = String.match(savedReference)(reference)
  if (Option.isSome(saved)) {
    const file = yield* decodeWorkflowPath(saved.value[1])
    return {
      name: path.basename(file, path.extname(file)),
      source: ComfySchema.TemplateSource.cases.Saved.make({ path: file }),
      settings: yield* readSettings(settingsFile),
      api: Option.none<ComfySchema.Workflow>()
    }
  }
  const gallery = String.match(galleryReference)(reference)
  if (Option.isSome(gallery)) {
    const [, module, name] = gallery.value
    const source = ComfySchema.TemplateSource.cases.Gallery.make({
      name: yield* decodeGalleryName(name),
      module: module === undefined ? undefined : yield* decodeGalleryName(module)
    })
    return {
      name: source.name,
      source,
      settings: yield* readSettings(settingsFile),
      api: Option.none<ComfySchema.Workflow>()
    }
  }
  const extension = path.extname(reference)
  const workflow =
    String.toLowerCase(extension) === ".png"
      ? yield* Effect.flatMap(fs.readFile(reference), PngMetadata.workflow)
      : yield* Effect.flatMap(fs.readFileString(reference), decodeWorkflow)
  const beside = path.join(path.dirname(reference), `${path.basename(reference, extension)}.template.json`)
  const found = Option.isSome(settingsFile)
    ? settingsFile
    : (yield* fs.exists(beside))
      ? Option.some(beside)
      : Option.none<string>()
  return {
    name: path.basename(reference, extension),
    source: ComfySchema.TemplateSource.cases.Inline.make({ workflow }),
    settings: yield* readSettings(found),
    api: EditorWorkflow.isEditorFormat(workflow) ? Option.none() : Option.some(workflow)
  }
})

const workflowArgument = (name: string, description: string) =>
  Argument.String(name).pipe(Argument.withDescription(description))

const runCommand = Command.make(
  "run",
  {
    workflow: workflowArgument(
      "workflow",
      "A workflow file (either format, or a PNG that ComfyUI saved), saved:<path> for one saved in ComfyUI, or gallery:<name> for one from its template gallery"
    ),
    set: Flag.KeyValuePair("set").pipe(
      Flag.withDescription(
        'Set an input by address, title or settings name: --set Positive.text="a cat" --set 3.steps=30'
      ),
      Flag.optional
    ),
    upload: Flag.KeyValuePair("upload").pipe(
      Flag.withDescription("Upload a file for an input that takes one: --upload LoadImage.image=./cat.png"),
      Flag.optional
    ),
    only: Flag.String("only").pipe(
      Flag.withDescription("Run only this output node (id or title) and what it depends on; repeat for more"),
      Flag.atLeast(0)
    ),
    randomizeSeeds: Flag.Boolean("randomize-seeds").pipe(
      Flag.withDescription("Draw new values for the seeds that --set leaves out"),
      Flag.withDefault(false)
    ),
    settings: Flag.File("settings", { mustExist: true }).pipe(
      Flag.withDescription(
        "Template settings (names, descriptions, defaults). By default <workflow>.template.json, when there is one"
      ),
      Flag.optional
    ),
    params: Flag.Boolean("params").pipe(
      Flag.withDescription("List the inputs that can be set, with their types and values, and run nothing"),
      Flag.withDefault(false)
    ),
    front: Flag.Boolean("front").pipe(
      Flag.withDescription("Queue it ahead of the prompts already waiting"),
      Flag.withDefault(false)
    ),
    out: Flag.Directory("out").pipe(
      Flag.withDescription("Save the output images in this directory when the prompt succeeds"),
      Flag.optional
    )
  },
  Effect.fnUntraced(function* (input) {
    const comfy = yield* ComfyClient.ComfyClient
    // oxlint-disable-next-line effecttsgo/unstable-api-usage -- reads uploads and saves the images
    const fs = yield* FileSystem.FileSystem
    // oxlint-disable-next-line effecttsgo/unstable-api-usage -- names uploads and saved images
    const path = yield* Path.Path

    const { api, settings, source } = yield* readTemplate(input.workflow, input.settings)

    if (input.params) {
      const description = yield* printDeclaredError(comfy("DescribeTemplate", { source, settings }), "DescribeTemplate")
      return yield* Console.log(yield* Schema.encodeEffect(DescriptionJson)(description))
    }

    const save = Effect.fnUntraced(function* (directory: string, image: ComfySchema.ImageRef) {
      const file = path.join(directory, path.basename(image.filename))
      yield* fs.writeFile(file, yield* comfy("GetImage", image))
      yield* Console.error(`saved ${file}`)
    })
    // A plain run sends an API-format file as it is; anything else, and any
    // template flag, goes through the server's template check, which also
    // rejects inputs ComfyUI would ignore.
    const plain = Option.filter(
      api,
      () =>
        Option.isNone(input.set) &&
        Option.isNone(input.upload) &&
        !Array.isReadonlyArrayNonEmpty(input.only) &&
        !input.randomizeSeeds &&
        settings === undefined
    )
    const asTemplate = Option.isNone(plain)
    const runTemplate = Stream.unwrap(
      Effect.gen(function* () {
        const texts = Option.getOrElse(input.set, () => ({}))
        // Typed values are read by their input's type, which the server knows.
        const params = Record.isEmptyRecord(texts)
          ? {}
          : Template.valuesFromText((yield* comfy("DescribeTemplate", { source, settings })).parameters, texts)
        const uploads = yield* Effect.forEach(
          Record.toEntries(Option.getOrElse(input.upload, () => ({}))),
          ([name, file]) =>
            Effect.map(fs.readFile(file), (bytes) => [name, { filename: path.basename(file), bytes }] as const)
        )
        return comfy("RunTemplate", {
          source,
          settings,
          params,
          uploads: Record.fromEntries(uploads),
          randomizeSeeds: input.randomizeSeeds,
          outputs: Array.isReadonlyArrayNonEmpty(input.only) ? input.only : undefined,
          front: input.front
        })
      })
    )
    const events = Option.match(plain, {
      onNone: () => runTemplate,
      onSome: (workflow) => comfy("Run", { workflow, front: input.front })
    })
    const { out } = input
    return yield* events.pipe(
      Stream.runForEach((event) =>
        Effect.gen(function* () {
          yield* Console.log(yield* Schema.encodeEffect(RunEventJson)(event))
          if (Option.isSome(out) && ComfySchema.RunEvent.guards.Succeeded(event)) {
            yield* Effect.forEach(images(event.outputs), (image) => save(out.value, image), { discard: true })
          }
        })
      ),
      (effect) => printDeclaredError(effect, asTemplate ? "RunTemplate" : "Run")
    )
  })
).pipe(Command.withDescription("Run a workflow file and print its progress as JSON lines."))

const mcp = (version: string) =>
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
          version,
          protocols: [McpProtocol.v2025_11_25, McpProtocol.v2025_06_18],
          // Built before the server reads its first request, so every tool
          // is listed from the start.
          registrations: Layer.mergeAll(
            RpcMcp.layer(ComfyHost.HostRpcs, { client: Effect.service(ComfyClient.ComfyClient), expose: tools }),
            TemplateTools.layer(read, { reserved: tools })
          )
        })
      )
    })
  ).pipe(Command.withDescription("Serve ComfyUI as MCP tools over stdin and stdout."))

const codegen = Command.make(
  "codegen",
  {
    out: Flag.File("out").pipe(Flag.withDescription("The TypeScript file to write, or with --check to compare")),
    check: Flag.Boolean("check").pipe(
      Flag.withDescription("Write nothing; fail if the server's node classes no longer match the file"),
      Flag.withDefault(false)
    ),
    module: Flag.String("module").pipe(
      Flag.withDescription(
        "Only the classes of this Python module or custom node, such as nodes, comfy_extras or comfyui-kjnodes; repeat for more"
      ),
      Flag.atLeast(0)
    ),
    importFrom: Flag.String("import").pipe(
      Flag.withDescription("Where the file imports Graph from"),
      Flag.withDefault("effect-comfy")
    )
  },
  Effect.fnUntraced(
    function* (input) {
      const comfy = yield* ComfyClient.ComfyClient
      // oxlint-disable-next-line effecttsgo/unstable-api-usage -- reads and writes the generated file
      const fs = yield* FileSystem.FileSystem
      const definitions = yield* comfy("GetObjectInfo", {})
      const { comfyui_version } = (yield* comfy("GetSystemStats", undefined)).system
      const generated = NodeCodegen.generate(
        NodeCodegen.selectModules(NodeSpec.fromObjectInfo(definitions), input.module),
        {
          importFrom: input.importFrom,
          ...(comfyui_version === undefined ? {} : { comfyui: comfyui_version })
        }
      )
      const classes = Record.size(generated.hashes)
      if (!input.check) {
        yield* fs.writeFileString(input.out, generated.source)
        return yield* Console.error(`wrote ${classes} node classes to ${input.out}`)
      }
      const recorded = NodeCodegen.recordedHashes(yield* fs.readFileString(input.out))
      const changes = NodeCodegen.drift(
        Option.getOrElse(recorded, () => ({})),
        generated.hashes
      )
      if (!NodeCodegen.isUpToDate(changes)) {
        const outdated = new NodeCodegen.Outdated({ file: input.out, ...changes })
        yield* Console.error(outdated.message)
        return yield* new RpcCli.ProcedureFailed({ tag: "codegen" })
      }
      return yield* Console.error(`${input.out} matches the server's ${classes} node classes`)
    },
    (effect) => printDeclaredError(effect, "codegen")
  )
).pipe(Command.withDescription("Write the server's node classes as TypeScript, for Graph.build."))

/**
 * Where `comfy serve` listens.
 *
 * @since 0.0.0
 * @category models
 */
export interface Address {
  readonly port: number
  readonly host: string
}

const serve = <E>(server: (address: Address) => Layer.Layer<HttpServer.HttpServer, E>) =>
  Command.make(
    "serve",
    {
      port: Flag.Int("port").pipe(
        Flag.withDescription("The port to listen on"),
        Flag.withFallbackConfig(Config.Port("COMFY_HOST_PORT")),
        Flag.withDefault(8189)
      ),
      listen: Flag.String("listen").pipe(
        Flag.withDescription("The address to listen on; 0.0.0.0 lets other machines connect"),
        Flag.withDefault("127.0.0.1")
      )
    },
    Effect.fnUntraced(function* ({ port, listen }) {
      const configured = yield* hostToken
      const random = yield* SecureRandom.SecureRandom
      const token = Option.isSome(configured)
        ? configured.value
        : Redacted.make(Base64Url.encode(yield* random.randomBytes(32)))
      const announce = Layer.effectDiscard(
        HttpServer.addressFormattedWith((address) => {
          const url = `${String.replace(/^http/, "ws")(address)}/rpc`
          return Console.error(
            Option.isSome(configured)
              ? `comfy serve: RPC at ${url}`
              : `comfy serve: RPC at ${url}, token ${Redacted.value(token)} (set COMFY_HOST_TOKEN to choose one)`
          )
        })
      )
      return yield* Layer.launch(
        announce.pipe(
          Layer.provide(HttpRouter.serve(ComfyHost.layer({ token }), { disableListenLog: true })),
          Layer.provide(server({ port, host: listen }))
        )
      )
    })
  ).pipe(Command.withDescription("Serve every procedure over a WebSocket, behind a bearer token."))

/**
 * What the command needs: the client and connection (`layer`), the platform's
 * CLI services, and `SecureRandom` for the token `comfy serve` makes up.
 *
 * @since 0.0.0
 * @category models
 */
export type Requirements =
  | ComfyClient.ComfyClient
  | ComfyConnection.ComfyConnection
  | SecureRandom.SecureRandom
  | Command.Environment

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
  // oxlint-disable-next-line effecttsgo/unstable-api-usage -- what saving an image with --out can fail with
  | PlatformError.PlatformError
  | Schema.SchemaError
  | RpcClientError.RpcClientError
  | RpcGuards.Unauthorized
  | RpcCli.DefinitionError
  | RpcCli.InvalidFlag
  | RpcCli.InvalidInput
  | RpcCli.ConfirmationRequired
  | RpcCli.ProcedureFailed
  | ComfySchema.ComfyRequestError
  | ComfySchema.PromptValidationError
  | ComfySchema.RunFailed
  | ComfySchema.RunInterrupted
  | Template.TemplateInvalid
  | EditorWorkflow.ConversionFailed
  | ComfySchema.WorkflowNotFound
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
            ...RpcCli.subcommands(ComfyHost.HostRpcs, { client, expose: commands }),
            runCommand,
            mcp(options.version),
            serve(options.server),
            codegen
          ])
        ),
        { version: options.version }
      )(args)
    )
