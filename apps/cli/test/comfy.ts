/** `comfy` as a user runs it: by its arguments and environment variables, on a fake ComfyUI. */
import { NodeServices, NodeSocket } from "@effect/platform-node"
import {
  Array,
  ConfigProvider,
  Context,
  Effect,
  Fiber,
  FileSystem,
  Layer,
  Logger,
  Option,
  Path,
  Predicate,
  Record,
  Schedule,
  Schema,
  String
} from "effect"
import { SecureRandom } from "effect/crypto"
import { FetchHttpClient, HttpClient, HttpClientResponse } from "effect/http"
import { TestClock, TestConsole } from "effect/testing"
import { ComfyConnection } from "effect-comfy"
import { FakeComfy, Samples } from "effect-comfy/testing"
import { ApiWorkflow } from "effect-comfy/workflow"
import * as Cli from "../src/Cli.ts"
import * as Client from "../src/internal/client.ts"
import { ephemeralLoopbackServer } from "./nodeServer.ts"

type Variables = Readonly<Record<string, string>>

/** A fake ComfyUI on a port of its own, and what `comfy` runs on. */
export const layerWith = (options: FakeComfy.Options) =>
  FakeComfy.layerWith(options).pipe(
    Layer.provideMerge(ephemeralLoopbackServer()),
    Layer.provideMerge(
      Layer.mergeAll(
        NodeSocket.layerWebSocketConstructor,
        FetchHttpClient.layer,
        NodeServices.layer,
        TestConsole.layer,
        SecureRandom.layerWebCrypto,
        // As the binary does.
        Layer.succeed(Logger.LogToStderr, true)
      )
    )
  )

// The binary's own command, but that its server takes a free port of this machine alone, whatever it is told.
const run = Cli.run({
  version: "0.0.0",
  server: ({ maxPayload }) => ephemeralLoopbackServer(maxPayload),
  client: Client.layerClient,
  logClient: Client.layerLogClient,
  connection: Client.layerConnection
})

/** Runs a command with these environment variables and no others. */
export const comfyWith = (args: ReadonlyArray<string>, variables: Variables) =>
  run(args).pipe(Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromUnknown(variables)))

const texts = (lines: ReadonlyArray<unknown>) => Array.filter(lines, (line) => Predicate.isString(line))

/** What was printed until now, on each stream. */
export const printed = Effect.all({
  out: Effect.map(TestConsole.logLines, (lines) => texts(lines)),
  err: Effect.map(TestConsole.errorLines, (lines) => texts(lines))
})

const printedBy = Effect.fnUntraced(function* <A, E, R>(command: Effect.Effect<A, E, R>) {
  const before = yield* printed
  const value = yield* command
  const after = yield* printed
  return {
    value,
    out: Array.drop(after.out, before.out.length),
    err: Array.drop(after.err, before.err.length)
  }
})

const onTheFake = Effect.fnUntraced(function* (args: ReadonlyArray<string>, variables: Variables) {
  const { baseUrl } = yield* ComfyConnection.ComfyConnection
  return yield* comfyWith(args, { COMFYUI_URL: baseUrl.href, ...variables })
})

/** What a command prints. It calls the fake ComfyUI, unless a variable says otherwise. */
export const comfy = (args: ReadonlyArray<string>, variables: Variables = {}) => printedBy(onTheFake(args, variables))

/** What a command that fails prints, and its error. */
export const refused = (args: ReadonlyArray<string>, variables: Variables = {}) =>
  Effect.map(printedBy(Effect.flip(onTheFake(args, variables))), ({ value, ...lines }) => ({ error: value, ...lines }))

/** Runs a command that does not end by itself until it has printed `text`, and through what is done then. */
export const until = Effect.fnUntraced(function* (
  text: string,
  args: ReadonlyArray<string>,
  variables: Variables = {},
  then: Effect.Effect<void> = Effect.void
) {
  const before = (yield* printed).out.length
  const following = yield* Effect.forkScoped(onTheFake(args, variables))
  yield* printed.pipe(
    Effect.filterOrFail(
      ({ out }) => Array.some(Array.drop(out, before), (line) => String.includes(line, text)),
      () => `never printed ${text}`
    ),
    Effect.retry({ times: 1000, schedule: Schedule.spaced("10 millis") }),
    TestClock.withLive
  )
  yield* then
  yield* Fiber.interrupt(following)
})

/** Where no ComfyUI is, for a command that has to do without one. */
export const nowhere = { COMFYUI_URL: "http://127.0.0.1:1" }

const toJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))

/** Writes files in a new folder, each a text, bytes or what to write as JSON, and gives the path of a name in it. */
export const folderOf = Effect.fnUntraced(function* (files: Readonly<Record<string, unknown>>) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const folder = yield* fs.makeTempDirectoryScoped()
  yield* Effect.forEach(
    Record.toEntries(files),
    ([name, content]) =>
      Predicate.isUint8Array(content)
        ? fs.writeFile(path.join(folder, name), content)
        : Effect.flatMap(Predicate.isString(content) ? Effect.succeed(content) : toJson(content), (text) =>
            fs.writeFileString(path.join(folder, name), text)
          ),
    { discard: true }
  )
  return (name: string) => path.join(folder, name)
})

/** Reads JSON that was printed, over one line or several, as what `schema` describes. */
export const parsed = <S extends Schema.Constraint>(schema: S) => {
  const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.toCodecJson(schema)))
  return (lines: ReadonlyArray<string>) => decode(Array.join(lines, "\n"))
}

const Queued = Schema.Struct({
  prompt: Schema.Record(Schema.String, ApiWorkflow.ApiNode),
  extra_data: Schema.optional(Schema.Struct({ extra_pnginfo: Schema.optional(Schema.Unknown) })),
  front: Schema.optional(Schema.Boolean),
  partial_execution_targets: Schema.optional(Schema.Array(Schema.String))
})

/** The prompts that the fake ComfyUI was given, the last one last. */
export const queued = Effect.gen(function* () {
  const { posted } = yield* FakeComfy.Fake
  return yield* Effect.forEach(yield* posted("/prompt"), (body) => Schema.decodeUnknownEffect(Queued)(body))
})

const token = "chosen"

/**
 * Starts `comfy serve` and waits until it answers: at `url` its procedures, at
 * `origin` the rest. It stops with the scope, or when `stop` is run. The
 * variables `caller` are those of a command that calls it.
 */
export const serve = Effect.fnUntraced(function* (args: ReadonlyArray<string>, variables: Variables = {}) {
  const before = (yield* printed).err.length
  const serving = yield* Effect.forkScoped(onTheFake(["serve", ...args], { COMFY_HOST_TOKEN: token, ...variables }))
  const said = Effect.map(printed, ({ err }) => Array.drop(err, before))
  const url = yield* Effect.raceFirst(
    said.pipe(
      Effect.flatMap((lines) =>
        Effect.fromOption(
          Array.findFirst(lines, (line) =>
            Option.map(
              Option.liftPredicate(line, (each) => String.startsWith(each, "comfy serve: RPC at ")),
              (each) => String.replace(each, "comfy serve: RPC at ", "")
            )
          )
        )
      ),
      Effect.retry({ times: 1000, schedule: Schedule.spaced("10 millis") }),
      TestClock.withLive
    ),
    // One that cannot start says why.
    Effect.andThen(Fiber.join(serving), Effect.never)
  )
  const { origin } = new URL(String.replace(url, /^ws/, "http"))
  return { url, origin, said, stop: Fiber.interrupt(serving), caller: { COMFY_HOST_URL: url, COMFY_HOST_TOKEN: token } }
})

/**
 * Has the fake's KSampler fail to define itself, as a node of a broken add-on does: ComfyUI
 * then answers 500 about it, and leaves it out of the list of all classes.
 */
export const withoutKSampler = Effect.fnUntraced(function* <A, E, R>(command: Effect.Effect<A, E, R>) {
  const broken: Readonly<Record<string, () => Response>> = {
    "/api/object_info": () => Response.json(Record.remove(Samples.objectInfo, "KSampler")),
    "/api/object_info/KSampler": () => new Response("Server got itself in trouble", { status: 500 })
  }
  const http = HttpClient.transform(yield* HttpClient.HttpClient, (answer, request) =>
    Option.match(Record.get(broken, new URL(request.url).pathname), {
      onNone: () => answer,
      onSome: (own) => Effect.succeed(HttpClientResponse.fromWeb(request, own()))
    })
  )
  return yield* Effect.provideService(command, HttpClient.HttpClient, http)
})

/** The sample workflows, as files: in the API format, the editor's (with a note, which the editor never queues), and a PNG. */
export const workflows = Effect.gen(function* () {
  const { nodes } = yield* Schema.decodeUnknownEffect(Schema.Struct({ nodes: Schema.Array(Schema.Unknown) }))(
    Samples.txt2imgEditor
  )
  const note = { id: 10, type: "Note", mode: 0, widgets_values: ["the default workflow"] }
  return {
    "api.json": Samples.txt2img,
    "api.png": Samples.png(Samples.pngText("prompt", yield* toJson(Samples.txt2img))),
    "editor.json": { ...Samples.txt2imgEditor, nodes: [...nodes, note] },
    "upscale.json": Samples.upscale,
    "upscale.png": Samples.png(Samples.pngText("prompt", yield* toJson(Samples.upscale)))
  }
})

/** Another fake ComfyUI, for a host of several. */
export const anotherComfyUIWith = (options: FakeComfy.Options) =>
  Effect.map(
    Layer.build(
      FakeComfy.layerWith(options).pipe(
        Layer.provide(ephemeralLoopbackServer()),
        Layer.provide(NodeSocket.layerWebSocketConstructor),
        Layer.fresh
      )
    ),
    (built) => ({
      fake: Context.get(built, FakeComfy.Fake),
      address: Context.get(built, ComfyConnection.ComfyConnection).baseUrl
    })
  )

export const anotherComfyUI = anotherComfyUIWith({})
