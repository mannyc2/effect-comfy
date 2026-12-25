/** A session with a fake ComfyUI in which each procedure is called once, for its page to show what it answers. */
// oxlint-disable-next-line effecttsgo/node-builtin-import -- NodeHttpServer.layer takes Node's createServer
import { createServer } from "node:http"
import { NodeHttpServer } from "@effect/platform-node"
import { Array, Context, Effect, Layer, Option, Predicate, Record, Schedule, Schema, Stream } from "effect"
import { ComfyClient, ComfyConnection, ComfySchema } from "effect-comfy"
import { ClusterClient } from "effect-comfy/host"
import { ComfyBackends, ComfyPool, PoolRouting } from "effect-comfy/pool"
import { FakeComfy, Samples } from "effect-comfy/testing"
import { jsonOf } from "../../src/value/json.ts"

/** A value that the call has a name for, as it has one in a program. */
export interface Named {
  readonly _tag: "Named"
  readonly name: string
  readonly value: unknown
  /** How a shell gives it, when it isn't written out. */
  readonly shell?: string
  /** It is too long to be written out. */
  readonly isLong?: true
}

export const isNamed = (value: unknown): value is Named => Predicate.isTagged(value, "Named")

const named = (name: string, value: unknown, options?: Pick<Named, "shell" | "isLong">): Named => ({
  _tag: "Named",
  name,
  value,
  ...options
})

/** One procedure as it is called. */
export interface Call {
  readonly procedure: string
  /** An object whose values are plain or have names, or something with a name. */
  readonly payload?: unknown
  /** What someone types, when the command isn't the procedure's own. A name of a file is one of `files`. */
  readonly command?: ReadonlyArray<string>
  /** How many values of a stream to read, of one that doesn't end by itself. */
  readonly take?: number
  /** What goes on before it answers, and while a stream is read. */
  readonly meanwhile?: Effect.Effect<unknown>
}

/** A procedure that failed or that isn't there. */
export class CallFailed extends Schema.TaggedError<CallFailed, { readonly brand: unique symbol }>()("CallFailed", {
  procedure: Schema.String,
  cause: Schema.Defect()
}) {}

const promptId = ComfySchema.NewPromptId.make("5f0c3c1e-8a55-4d7e-9a53-0c6b5f2f6e11")
const later = ComfySchema.NewPromptId.make("b7d1f0a2-3c4e-4f5a-8b6c-1d2e3f4a5b6c")
const nextId = ComfySchema.NewPromptId.make("0d9c8b7a-6f5e-4d3c-9b2a-1f0e9d8c7b6a")

const workflow = named("workflow", Samples.txt2img, { shell: '"$(cat workflow.json)"', isLong: true })
const saved = named("workflow", Samples.txt2imgEditor, { shell: '"$(cat workflow.json)"', isLong: true })
const bytes = named("image", FakeComfy.imageBytes, { isLong: true })
const image = named("image", FakeComfy.outputImage)
const id = named("promptId", promptId)

/** The local files that the commands read. */
export const files: Readonly<Record<string, Uint8Array | string>> = {
  "workflow.json": jsonOf(Samples.txt2img),
  "editor.json": jsonOf(Samples.txt2imgEditor),
  "fox.png": FakeComfy.imageBytes,
  "mask.png": FakeComfy.imageBytes
}

// With nothing in it that the others can take from ComfyUI's cache.
const earlier = {
  ...Samples.txt2img,
  "4": { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: "sd_xl_base_1.0.safetensors" } },
  "5": { class_type: "EmptyLatentImage", inputs: { width: 1024, height: 1024, batch_size: 1 } }
}

// It runs until the fake is told to let it go.
const busy = { "1": { class_type: "Busy", inputs: {} }, "2": { class_type: "SaveImage", inputs: { images: ["1", 0] } } }

/** The calls about one ComfyUI, in an order in which each has something to answer, and what goes on between them. */
export const calls = Effect.gen(function* () {
  const fake = yield* FakeComfy.Fake
  const comfy = yield* ComfyClient.ComfyClient
  yield* fake.log("got prompt\n")
  yield* Stream.runDrain(comfy("Run", { workflow: earlier, promptId }))
  const asset = yield* comfy("UploadAsset", {
    content: Samples.png(Samples.pngText("a", "b")),
    filename: "robin.png",
    tags: ["input", "birds"]
  })
  const assetId = named("assetId", asset.id)
  const hash = named("hash", asset.hash)
  // A prompt that runs until it is let go, and one behind it.
  const occupied = Effect.andThen(
    comfy("QueuePrompt", { workflow: busy, promptId: later }),
    comfy("QueuePrompt", { workflow: Samples.txt2img, promptId: nextId })
  )
  const own: ReadonlyArray<Call> = [
    { procedure: "Run", payload: { workflow }, command: ["run", "workflow.json"] },
    { procedure: "QueuePrompt", payload: { workflow } },
    { procedure: "WatchPrompt", payload: { promptId: id } },
    {
      procedure: "RunTemplate",
      payload: { source: { _tag: "Saved", path: "txt2img.json" }, params: { prompt: "a red fox" } },
      command: ["run", "saved:txt2img.json", "--set", "prompt=a red fox"]
    },
    {
      procedure: "DescribeTemplate",
      payload: { source: { _tag: "Saved", path: "txt2img.json" } },
      command: ["run", "saved:txt2img.json", "--params"]
    },
    { procedure: "SearchTemplates", payload: { query: "text to image", limit: 2 } },
    { procedure: "ListTemplates" },
    { procedure: "GetJob", payload: { promptId: id } },
    { procedure: "ListJobs", payload: { status: ["completed"], limit: 2 } },
    { procedure: "GetHistory", payload: { promptId: id } },
    { procedure: "GetQueue", meanwhile: Effect.orDie(occupied) },
    { procedure: "QueueStatus", take: 1 },
    { procedure: "Interrupt", payload: { promptId: named("promptId", later) } },
    { procedure: "CancelQueued", payload: { promptIds: [named("promptId", nextId)] } },
    { procedure: "ClearQueue" },
    { procedure: "FreeMemory", payload: { unloadModels: true, freeMemory: true } },
    {
      procedure: "GetImage",
      payload: image,
      command: ["get-image", FakeComfy.outputImage.filename, "--out", "picture.png"]
    },
    {
      procedure: "GetImageStream",
      payload: image,
      command: ["get-image", FakeComfy.outputImage.filename, "--out", "picture.png"]
    },
    {
      procedure: "UploadImage",
      payload: { image: bytes, filename: "fox.png" },
      command: ["upload-image", "fox.png"]
    },
    {
      procedure: "UploadMask",
      payload: {
        image: named("mask", FakeComfy.imageBytes, { isLong: true }),
        filename: "mask.png",
        originalRef: { filename: "fox.png", subfolder: "", type: "input" }
      },
      command: ["upload-mask", "mask.png", "--original-filename", "fox.png"]
    },
    { procedure: "SearchNodes", payload: { query: "sampler" } },
    { procedure: "GetObjectInfo", payload: { nodeClass: "VAEDecode" } },
    { procedure: "GetNodeReplacements" },
    { procedure: "ListModelFolders" },
    { procedure: "ListModels", payload: { folder: "checkpoints" } },
    { procedure: "GetModelMetadata", payload: { folder: "checkpoints", filename: "sd_xl_base_1.0.safetensors" } },
    { procedure: "ListEmbeddings" },
    { procedure: "ListWorkflows" },
    { procedure: "GetWorkflow", payload: { path: "txt2img.json" } },
    { procedure: "SaveWorkflow", payload: { path: "portraits/fox.json", workflow: saved, overwrite: true } },
    { procedure: "MoveWorkflow", payload: { from: "portraits/fox.json", to: "foxes/red.json", overwrite: true } },
    { procedure: "DeleteWorkflow", payload: { path: "foxes/red.json" } },
    { procedure: "ListAssets", payload: { tagsAll: ["input"], limit: 1 } },
    { procedure: "GetAsset", payload: { id: assetId } },
    {
      procedure: "GetAssetContent",
      payload: { id: assetId },
      command: ["get-asset-content", asset.id, "--out", "robin.png"]
    },
    {
      procedure: "GetAssetContentStream",
      payload: { id: assetId },
      command: ["get-asset-content", asset.id, "--out", "robin.png"]
    },
    {
      procedure: "UploadAsset",
      payload: { content: bytes, filename: "fox.png", tags: ["input", "foxes"] },
      command: ["upload-asset", "fox.png", "--tag", "input", "--tag", "foxes"]
    },
    { procedure: "HasAssetHash", payload: { hash } },
    {
      procedure: "CreateAssetFromHash",
      payload: { hash, name: "robin-again.png" },
      command: ["create-asset-from-hash", asset.hash ?? "", "--name", "robin-again.png"]
    },
    { procedure: "UpdateAsset", payload: { id: assetId, name: "A robin" } },
    {
      procedure: "AddAssetTags",
      payload: { id: assetId, tags: ["red", "small"] },
      command: ["add-asset-tags", asset.id, "red", "small"]
    },
    {
      procedure: "RemoveAssetTags",
      payload: { id: assetId, tags: ["small"] },
      command: ["remove-asset-tags", asset.id, "small", "--yes"]
    },
    { procedure: "ListAssetTags", payload: { includeUnused: false, limit: 4 } },
    { procedure: "RefineAssetTags", payload: { tagsAll: ["birds"] } },
    { procedure: "GetSystemStats" },
    { procedure: "GetFeatures" },
    {
      procedure: "Events",
      take: 3,
      meanwhile: Effect.forkDetach(Effect.delay(Effect.ignore(comfy("QueuePrompt", { workflow: Samples.txt2img })), 60))
    },
    { procedure: "SubscribeLogs", payload: { backlog: true }, take: 1 },
    { procedure: "DeleteAsset", payload: { id: assetId } },
    { procedure: "DeleteHistory", payload: { promptIds: [id] } },
    { procedure: "ClearHistory" }
  ]
  return own
})

const backendId = "gpu-1"

/** A fake on an HTTP server of its own. */
const served = FakeComfy.layer.pipe(
  Layer.provide(NodeHttpServer.layer(createServer, { port: 0, host: "127.0.0.1" })),
  Layer.fresh
)

/** Two of them, which are the backends of a pool. The pool asks after them as soon as it starts. */
export const startBackends = Effect.map(
  Effect.forEach(
    [
      { id: "gpu-0", tag: "images" },
      { id: backendId, tag: "video" }
    ],
    ({ id: name, tag }) =>
      Effect.map(Layer.build(served), (context) => {
        const { baseUrl } = Context.get(context, ComfyConnection.ComfyConnection)
        return [name, { baseUrl, tags: [tag], eagerConnect: true }] as const
      })
  ),
  (all) => Record.fromEntries(all)
)

/** Goes on once the pool has heard from its backends. */
export const untilHealthy = (cluster: ClusterClient.ClusterControl["Service"]) =>
  Effect.repeat(cluster("ListBackends"), {
    until: (all) => Array.every(all, ({ health }) => Predicate.isTagged(health, "Healthy")),
    schedule: Schedule.spaced("20 millis")
  }).pipe(Effect.timeout("20 seconds"))

/** Gives a pool something to do: a prompt that has run, one that runs, and one behind it. */
export const occupyPool = Effect.fnUntraced(function* (comfy: ComfyClient.ComfyClient["Service"]) {
  yield* Stream.runDrain(comfy("Run", { workflow: Samples.txt2img, promptId }))
  yield* Effect.all([
    comfy("QueuePrompt", { workflow: busy, promptId: later }),
    comfy("QueuePrompt", { workflow: Samples.upscale, promptId: nextId })
  ]).pipe(PoolRouting.withBackend(backendId))
})

/** The calls about a pool, which a host with two backends answers. */
export const poolCalls = (comfy: ComfyClient.ComfyClient["Service"]): ReadonlyArray<Call> => [
  { procedure: "ListBackends" },
  { procedure: "WatchBackends", take: 1 },
  { procedure: "LocatePrompt", payload: { promptId: id } },
  { procedure: "GetClusterQueue" },
  { procedure: "ClusterQueueStatus", take: 1 },
  { procedure: "GetClusterHistory", payload: { maxItems: 1 } },
  { procedure: "GetClusterSystemStats" },
  { procedure: "DrainBackend", payload: { backendId } },
  { procedure: "UndrainBackend", payload: { backendId } },
  { procedure: "ResetCircuit", payload: { backendId } },
  {
    procedure: "ClusterEvents",
    take: 2,
    meanwhile: Effect.forkDetach(Effect.delay(Effect.ignore(comfy("QueuePrompt", { workflow: Samples.txt2img })), 60))
  }
]

/** The payload as it is sent, with the values that the names stand for. */
export const sent = (payload: unknown): unknown => {
  if (isNamed(payload)) {
    return payload.value
  }
  if (Array.isArray(payload)) {
    return Array.map(payload, (each) => sent(each))
  }
  return Predicate.isObject(payload) && Object.getPrototypeOf(payload) === Object.prototype
    ? Record.fromEntries(Array.map(Record.toEntries(payload), ([key, value]) => [key, sent(value)]))
    : payload
}

type Client = (procedure: string, payload: unknown) => unknown

// A client's own calls need nothing more.
const isStream = (value: unknown): value is Stream.Stream<unknown, unknown> => Stream.isStream(value)
const isEffect = (value: unknown): value is Effect.Effect<unknown, { readonly _tag: string }> => Effect.isEffect(value)

const isNothing = (value: unknown) => Array.isArray(value) && value.length === 0

const answerOf = (client: Client, { meanwhile = Effect.void, payload, procedure, take }: Call) =>
  Effect.gen(function* () {
    yield* meanwhile
    const answer = client(procedure, payload === undefined ? {} : sent(payload))
    const failed = (cause: unknown) => new CallFailed({ procedure, cause })
    if (isStream(answer)) {
      // The queue of a pool is empty until its backends have answered.
      const read = Stream.filter(
        Stream.mapError(answer, (cause) => failed(cause)),
        (each) => !isNothing(each)
      )
      return yield* Stream.runCollect(take === undefined ? read : Stream.take(read, take))
    }
    return yield* isEffect(answer)
      ? Effect.mapError(answer, (cause) => failed(cause))
      : failed(`${procedure} is not a procedure`)
  }).pipe(
    Effect.timeout("10 seconds"),
    Effect.catchTag("TimeoutError", (cause) => new CallFailed({ procedure, cause }))
  )

/** What each procedure answered, in the order of the session. `undefined` for one that answers nothing. */
export interface Answered {
  readonly call: Call
  readonly answer: unknown
  readonly isPool: boolean
}

const erased =
  (client: (...args: ReadonlyArray<never>) => unknown): Client =>
  (procedure, payload) =>
    // oxlint-disable-next-line effect/noReflectApply -- the procedures and their payloads come from a list, and a client has an overload for each
    Reflect.apply(client, undefined, [procedure, payload])

/** With a ComfyUI of its own that has its Assets API on, so that nobody finds what another left there. */
export const onFake = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.scoped(
    Effect.flatMap(
      Layer.build(Layer.fresh(FakeComfy.layerClientWith({ assets: true, assetHashing: true }))),
      (context) => Effect.provideContext(effect, context)
    )
  )

const single = Effect.gen(function* () {
  const client = erased(yield* ComfyClient.ComfyClient)
  return yield* Effect.forEach(yield* calls, (call) =>
    Effect.map(answerOf(client, call), (answer): Answered => ({ call, answer, isPool: false }))
  )
}).pipe((asked) => onFake(asked))

const pool = Effect.scoped(
  Effect.gen(function* () {
    const backends = Record.map(yield* startBackends, ({ baseUrl, ...backend }) => ({
      ...backend,
      connection: { baseUrl }
    }))
    const context = yield* Layer.build(
      Layer.mergeAll(ClusterClient.layerControl, ComfyPool.layerComfyClient()).pipe(
        Layer.provide(ComfyBackends.layer(backends))
      )
    )
    const comfy = Context.get(context, ComfyClient.ComfyClient)
    const cluster = Context.get(context, ClusterClient.ClusterControl)
    yield* untilHealthy(cluster)
    yield* occupyPool(comfy)
    const client = erased(cluster)
    return yield* Effect.forEach(poolCalls(comfy), (call) =>
      Effect.map(answerOf(client, call), (answer): Answered => ({ call, answer, isPool: true }))
    )
  })
)

/** Every procedure, called. */
export const session = Effect.map(Effect.all([single, pool], { concurrency: 2 }), (all) => Array.flatten(all))

/** The call of a procedure by its name. */
export const callOf = (answered: ReadonlyArray<Answered>, procedure: string) =>
  Array.findFirst(answered, ({ call }) => call.procedure === procedure).pipe(Option.map(({ call }) => call))
