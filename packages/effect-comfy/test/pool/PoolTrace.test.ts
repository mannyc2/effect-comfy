/**
 * The spans of calls through a pool: what `ComfyHandlers` adds to them for one
 * server, and which backend did the work.
 */
import { NodeSocket } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import {
  Array,
  Context,
  Effect,
  Formatter,
  Layer,
  MutableRef,
  Option,
  Order,
  Redacted,
  Record,
  Result,
  Stream,
  String,
  Tracer
} from "effect"
import {
  FetchHttpClient,
  HttpClient,
  HttpClientError,
  type HttpClientRequest,
  HttpClientResponse,
  HttpRouter,
  HttpServer
} from "effect/http"
import { ComfyClient, ComfyConnection, ComfyRpcs, ComfySchema } from "../../src/index.ts"
import { ClusterClient, MultiHost } from "../../src/host/index.ts"
import {
  ComfyBackends,
  ComfyPool,
  ComfyRouter,
  PoolRouting,
  PoolSchema,
  PromptDirectory
} from "../../src/pool/index.ts"
import { FakeComfy, Samples } from "../../src/testing/index.ts"
import { nodeHttpServer } from "../FakeComfyNode.ts"

const PlatformLayer = Layer.mergeAll(FetchHttpClient.layer, NodeSocket.layerWebSocketConstructor)

const gpu0 = PoolSchema.BackendId.make("gpu-0")
const gpu1 = PoolSchema.BackendId.make("gpu-1")

const checkpoint = "v1-5-pruned-emaonly.safetensors"

const fakeOptions: FakeComfy.Options = {
  assets: true,
  assetHashing: true,
  modelMetadata: { checkpoints: { [checkpoint]: { "modelspec.architecture": "stable-diffusion-v1" } } }
}

// A tracer that keeps every span it makes, in the order it made them.
const recording = () => {
  const spans: Array<Tracer.NativeSpan> = []
  const tracer = Tracer.make({
    span(options) {
      const span = new Tracer.NativeSpan(options)
      spans.push(span)
      return span
    }
  })
  return { spans, tracer }
}

type Spans = ReadonlyArray<Tracer.NativeSpan>

const served = (spans: Spans, procedure: string): Tracer.NativeSpan =>
  Array.findFirst(spans, (span) => span.name === procedure && span.kind === "server").pipe(
    Option.getOrElse(() => assert.fail(`no server span for ${procedure}`))
  )

/** The attributes the handlers put on the span of the first call of `procedure`. */
const detailsOf = (spans: Spans, procedure: string): Record.ReadonlyRecord<string, unknown> =>
  Record.filter(Record.fromEntries(served(spans, procedure).attributes), (_, key) => String.startsWith(key, "comfy."))

const isBackend = (key: string) => key === "comfy.backend" || key === "comfy.backends"

const backendOf = (spans: Spans, procedure: string): unknown => {
  const named = Record.filter(detailsOf(spans, procedure), (_, key) => isBackend(key))
  assert.isAtMost(Record.size(named), 1, `${procedure} names one backend, or several, not both`)
  return Option.getOrUndefined(Array.head(Record.values(named)))
}

const makeFakeBackend = Layer.build(FakeComfy.layerWith(fakeOptions).pipe(Layer.provide(nodeHttpServer))).pipe(
  Effect.map((context) => ({
    fake: Context.get(context, FakeComfy.Fake),
    baseUrl: Context.get(context, ComfyConnection.ComfyConnection).baseUrl
  }))
)

// Ranks the backends as the pool lists them, so gpu-0 comes first.
const inOrder: Layer.Layer<ComfyRouter.ComfyRouter> = Layer.succeed(
  ComfyRouter.ComfyRouter,
  ComfyRouter.ComfyRouter.of({
    route: (request, candidates) =>
      Effect.map(ComfyRouter.filterEligible(request, candidates), (eligible) =>
        Array.map(eligible, (snapshot) => snapshot.id)
      )
  })
)

// How gpu-0 refuses a prompt with a node class it does not have, which is
// the one refusal of ComfyUI's that sends a prompt to another backend.
const missingNode = (request: HttpClientRequest.HttpClientRequest) =>
  HttpClientResponse.fromWeb(
    request,
    Response.json(
      { error: { type: "missing_node_type", message: "Node KSampler not found" }, node_errors: {} },
      { status: 400 }
    )
  )

// A pool of two backends, gpu-0 preferred. Requests to a backend in `down` get
// no answer, and gpu-0 refuses prompts while it is `lacking` a node.
const poolOf = (storage: PoolSchema.StorageMode, router = inOrder) =>
  Effect.gen(function* () {
    const first = yield* makeFakeBackend
    const second = yield* makeFakeBackend
    const down = MutableRef.make<ReadonlyArray<PoolSchema.BackendId>>([])
    const lacking = MutableRef.make(false)
    const throughNetwork = Layer.effect(
      HttpClient.HttpClient,
      Effect.map(HttpClient.HttpClient, (client) =>
        HttpClient.transform(client, (answer, request) => {
          const url = new URL(request.url)
          const backend = url.origin === first.baseUrl.origin ? gpu0 : gpu1
          if (Array.contains(MutableRef.get(down), backend)) {
            return Effect.fail(
              new HttpClientError.HttpClientError({
                reason: new HttpClientError.TransportError({ request, description: "connection reset" })
              })
            )
          }
          const queues = request.method === "POST" && url.pathname === "/api/prompt"
          return queues && backend === gpu0 && MutableRef.get(lacking) ? Effect.succeed(missingNode(request)) : answer
        })
      )
    )
    const backends = ComfyBackends.layer(
      { "gpu-0": { connection: { baseUrl: first.baseUrl } }, "gpu-1": { connection: { baseUrl: second.baseUrl } } },
      { healthCheckInterval: false }
    ).pipe(Layer.provide(throughNetwork))
    const pool = yield* Layer.build(Layer.mergeAll(backends, PromptDirectory.layerMemory(), router))
    const context = yield* Layer.build(ComfyPool.layerComfyClient({ storage })).pipe(Effect.provide(pool))
    return { comfy: Context.get(context, ComfyClient.ComfyClient), pool, down, lacking }
  })

type Comfy = ComfyClient.ComfyClient["Service"]

const secret = "private-portrait"
const { txt2img } = Samples
const inline = ComfySchema.TemplateSource.cases.Inline.make({ workflow: txt2img })
const pinned = PoolRouting.withBackend(gpu0)

// Calls every procedure at least once, with as many options as it takes, and
// user data that no span may show.
const callEverything = Effect.fnUntraced(function* (comfy: Comfy) {
  yield* comfy("GetSystemStats").pipe(pinned)
  yield* comfy("GetFeatures").pipe(pinned)
  yield* comfy("GetObjectInfo", { nodeClass: "KSampler" })
  yield* comfy("SearchNodes", { query: secret, limit: 5, outputOnly: true })
  yield* comfy("SuggestNodes", { nodeClass: "KSampler", localOnly: true, limit: 5 })
  yield* comfy("GetNodeReplacements")
  yield* comfy("ListModelFolders")
  yield* comfy("ListModels", { folder: "checkpoints" })
  yield* comfy("GetModelMetadata", { folder: "checkpoints", filename: checkpoint })
  yield* comfy("ListEmbeddings")
  yield* comfy("ListTemplates")
  yield* comfy("SearchTemplates", { query: `${secret} photo`, localOnly: true, limit: 5 })

  const workflow = {
    ...txt2img,
    "6": { class_type: "CLIPTextEncode", inputs: { text: secret, clip: ["4", 1] } },
    "9": { class_type: "SaveImage", inputs: { images: ["8", 0], filename_prefix: secret } }
  }
  const { promptId } = yield* comfy("QueuePrompt", { workflow, front: true, outputs: ["9"] })
  yield* Stream.runDrain(comfy("WatchPrompt", { promptId, previews: false }))
  yield* Stream.runDrain(comfy("Run", { workflow, front: false, outputs: ["9"], previews: false }))
  yield* comfy("GetQueue")
  yield* comfy("Interrupt", { promptId })
  yield* comfy("CancelQueued", { promptIds: [promptId] })
  yield* comfy("FreeMemory", { unloadModels: true, freeMemory: true }).pipe(pinned)
  yield* comfy("GetHistory", { promptId })
  yield* comfy("ListJobs", { limit: 5, offset: 0 })
  yield* comfy("GetJob", { promptId })
  yield* comfy("DeleteHistory", { promptIds: [promptId] })
  yield* Stream.runHead(comfy("QueueStatus"))
  yield* Stream.runDrain(Stream.interruptWhen(comfy("Events", { previews: false }), Effect.void))
  yield* Stream.runDrain(Stream.interruptWhen(comfy("SubscribeLogs", { backlog: true }), Effect.void)).pipe(pinned)

  const image = yield* comfy("UploadImage", {
    image: FakeComfy.imageBytes,
    filename: `${secret}.png`,
    type: "input",
    overwrite: true
  })
  yield* comfy("UploadMask", {
    image: FakeComfy.imageBytes,
    filename: `${secret}-mask.png`,
    originalRef: image,
    type: "input",
    overwrite: true
  })
  yield* comfy("GetImage", image)
  yield* Stream.runDrain(comfy("GetImageStream", image))

  const source = ComfySchema.TemplateSource.cases.Inline.make({ workflow })
  yield* comfy("DescribeTemplate", { source, uploading: [] })
  yield* Stream.runDrain(
    comfy("RunTemplate", { source, params: { "Load Checkpoint.ckpt_name": checkpoint }, uploads: {}, previews: false })
  )
  yield* comfy("ListWorkflows")
  const saved = yield* comfy("GetWorkflow", { path: ComfySchema.WorkflowPath.make("txt2img.json") })
  const path = ComfySchema.WorkflowPath.make(`${secret}.json`)
  const moved = ComfySchema.WorkflowPath.make(`${secret}-2.json`)
  yield* comfy("SaveWorkflow", { path, workflow: saved, overwrite: true })
  yield* comfy("MoveWorkflow", { from: path, to: moved, overwrite: true })
  yield* comfy("DeleteWorkflow", { path: moved })

  const content = new TextEncoder().encode(secret)
  const asset = yield* comfy("UploadAsset", { content, filename: `${secret}.txt`, tags: ["input", secret] })
  const hash = Option.getOrThrow(Option.fromUndefinedOr(asset.hash))
  yield* comfy("HasAssetHash", { hash })
  const copy = yield* comfy("CreateAssetFromHash", { hash, name: `${secret}-copy.txt`, tags: ["input", secret] })
  yield* comfy("ListAssets", { nameContains: secret, sortBy: "name", limit: 5, offset: 0 })
  yield* comfy("GetAsset", { id: asset.id })
  yield* comfy("GetAssetContent", { id: asset.id })
  yield* Stream.runDrain(comfy("GetAssetContentStream", { id: asset.id }))
  yield* comfy("UpdateAsset", { id: asset.id, name: `${secret}-new.txt` })
  yield* comfy("ListAssetTags", { prefix: secret, limit: 5, offset: 0 })
  yield* comfy("RefineAssetTags", { tagsAll: [secret], limit: 5 })
  yield* comfy("AddAssetTags", { id: asset.id, tags: [`${secret}-added`] })
  yield* comfy("RemoveAssetTags", { id: asset.id, tags: [`${secret}-added`] })
  yield* comfy("DeleteAsset", { id: copy.id })

  yield* comfy("ClearQueue").pipe(pinned)
  yield* comfy("ClearHistory").pipe(pinned)
  return { hash }
})

const procedures = Array.sort(Array.fromIterable(ComfyRpcs.ComfyRpcs.requests.keys()), Order.String)

// What differs from one run to the next, so only its presence is compared.
const madeUp = ["comfy.prompt_id", "comfy.asset_id", "comfy.queue_number"]

const comparable = (details: Record.ReadonlyRecord<string, unknown>) =>
  Record.map(
    Record.filter(details, (_, key) => !isBackend(key)),
    (value, key) => (Array.contains(madeUp, key) ? "made up" : value)
  )

layer(PlatformLayer)("the spans of a pool", (it) => {
  it.effect("have the details they have with one server, whichever procedure is called", () =>
    Effect.gen(function* () {
      const alone = recording()
      const one = yield* makeFakeBackend
      const direct = Context.get(
        yield* Layer.build(ComfyClient.layer({ baseUrl: one.baseUrl })),
        ComfyClient.ComfyClient
      )
      yield* Effect.withTracer(callEverything(direct), alone.tracer)

      const pooled = recording()
      const { comfy } = yield* poolOf("shared")
      const { hash } = yield* Effect.withTracer(callEverything(comfy), pooled.tracer)

      const all = (spans: Spans) =>
        Record.fromEntries(Array.map(procedures, (name) => [name, comparable(detailsOf(spans, name))] as const))
      assert.deepStrictEqual(all(pooled.spans), all(alone.spans))

      // And nothing of the user's data, here as there.
      for (const span of pooled.spans) {
        for (const needle of [secret, hash]) {
          assert.notInclude(span.name, needle)
          for (const [key, value] of span.attributes) {
            assert.isFalse(String.includes(Formatter.format(value), needle), `${span.name} ${key}`)
          }
        }
      }
      // Every call says which backends did it.
      assert.deepStrictEqual(
        Array.filter(procedures, (name) => backendOf(pooled.spans, name) === undefined),
        []
      )
      assert.isFalse(Array.some(alone.spans, (span) => span.attributes.has("comfy.backend")))
    }).pipe(Effect.scoped)
  )

  it.effect("name the backend that did the work after a failover", () =>
    Effect.gen(function* () {
      const { spans, tracer } = recording()
      const { comfy, down, lacking } = yield* poolOf("shared")
      const traced = <A, E>(effect: Effect.Effect<A, E>) => Effect.withTracer(effect, tracer)

      MutableRef.set(lacking, true)
      const queued = yield* traced(comfy("QueuePrompt", { workflow: txt2img }))
      yield* traced(Stream.runDrain(comfy("Run", { workflow: txt2img })))
      assert.strictEqual(detailsOf(spans, "QueuePrompt")["comfy.prompt_id"], queued.promptId)

      MutableRef.set(down, [gpu0])
      yield* traced(comfy("GetObjectInfo", {}))
      yield* traced(comfy("ListWorkflows"))
      // No failover: the other backend may not be sent a prompt this one may have.
      yield* Effect.flip(traced(comfy("RunTemplate", { source: inline }).pipe(Stream.runDrain)))
      // Of a merged list, the backends that are in it.
      yield* traced(comfy("ListModels", { folder: "checkpoints" }))
      MutableRef.set(down, [])
      yield* traced(comfy("ListEmbeddings"))

      assert.deepStrictEqual(
        Record.fromEntries(
          Array.map(
            ["QueuePrompt", "Run", "GetObjectInfo", "ListWorkflows", "RunTemplate", "ListModels", "ListEmbeddings"],
            (name) => [name, backendOf(spans, name)] as const
          )
        ),
        {
          QueuePrompt: gpu1,
          Run: gpu1,
          GetObjectInfo: gpu1,
          ListWorkflows: gpu1,
          RunTemplate: gpu0,
          ListModels: gpu1,
          ListEmbeddings: [gpu0, gpu1]
        }
      )
    }).pipe(Effect.scoped)
  )

  it.effect("name the backend that has what is asked for, not the ones asked for it", () =>
    Effect.gen(function* () {
      const { spans, tracer } = recording()
      const { comfy, pool } = yield* poolOf("local")
      const onGpu1 = PoolRouting.withBackend(gpu1)
      const image = yield* comfy("UploadImage", { image: FakeComfy.imageBytes, filename: "a.png" }).pipe(onGpu1)
      const { promptId } = yield* comfy("QueuePrompt", { workflow: txt2img }).pipe(onGpu1)
      yield* Stream.runDrain(comfy("WatchPrompt", { promptId }))
      const asset = yield* comfy("UploadAsset", {
        content: new Uint8Array([1]),
        filename: "a.txt",
        tags: ["input"]
      }).pipe(onGpu1)
      const hash = Option.getOrThrow(Option.fromUndefinedOr(asset.hash))

      // A pool that has not seen any of it, so it has to look.
      const unaware = Context.merge(pool, yield* Layer.build(PromptDirectory.layerMemory()))
      const fresh = Context.get(
        yield* Layer.build(ComfyPool.layerComfyClient()).pipe(Effect.provide(unaware)),
        ComfyClient.ComfyClient
      )
      const traced = <A, E>(effect: Effect.Effect<A, E>) => Effect.withTracer(effect, tracer)
      yield* traced(fresh("GetImage", image))
      yield* traced(Stream.runDrain(fresh("GetImageStream", image)))
      yield* traced(fresh("GetJob", { promptId }))
      yield* traced(fresh("GetHistory", { promptId }))
      yield* traced(fresh("Interrupt", { promptId }))
      yield* traced(Stream.runDrain(fresh("WatchPrompt", { promptId })))
      yield* traced(fresh("GetAsset", { id: asset.id }))
      yield* traced(fresh("GetAssetContent", { id: asset.id }))
      yield* traced(fresh("HasAssetHash", { hash }))
      yield* traced(fresh("CancelQueued", { promptIds: [promptId] }))

      const names = Array.dedupe(
        Array.filterMap(spans, (span) => (span.kind === "server" ? Result.succeed(span.name) : Result.failVoid))
      )
      assert.lengthOf(names, 10)
      for (const name of names) {
        assert.strictEqual(backendOf(spans, name), gpu1, name)
      }
    }).pipe(Effect.scoped)
  )

  it.effect("show nothing of the calls the pool makes for one: a copied upload, a described template", () =>
    Effect.gen(function* () {
      const { spans, tracer } = recording()
      // Describes a template on gpu-0, and runs it on gpu-1.
      const describing = Layer.succeed(
        ComfyRouter.ComfyRouter,
        ComfyRouter.ComfyRouter.of({
          usesAffinity: true,
          route: ({ kind }) => Effect.succeed(kind === "read" ? [gpu0, gpu1] : [gpu1])
        })
      )
      const { comfy } = yield* poolOf("local", describing)
      const traced = <A, E>(effect: Effect.Effect<A, E>) => Effect.withTracer(effect, tracer)
      const image = yield* comfy("UploadImage", { image: FakeComfy.imageBytes, filename: "a.png" }).pipe(pinned)
      const loading = {
        "1": { class_type: "LoadImage", inputs: { image: image.filename } },
        "2": { class_type: "SaveImage", inputs: { images: ["1", 0], filename_prefix: "loaded" } }
      }
      yield* traced(Stream.runDrain(comfy("Run", { workflow: loading })))
      yield* traced(Stream.runDrain(comfy("RunTemplate", { source: inline })))

      // The file was copied, and the template described, under these spans.
      const requested = Array.filterMap(spans, (span) =>
        span.kind === "client" ? Result.succeed(span.attributes.get("url.path")) : Result.failVoid
      )
      assert.includeMembers(requested, ["/api/view", "/api/upload/image"])

      const run = detailsOf(spans, "Run")
      assert.deepStrictEqual(Array.sort(Record.keys(run), Order.String), [
        "comfy.backend",
        "comfy.node_count",
        "comfy.prompt_id",
        "comfy.queue_number"
      ])
      assert.strictEqual(run["comfy.backend"], gpu1)
      const template = detailsOf(spans, "RunTemplate")
      assert.deepStrictEqual(Array.sort(Record.keys(template), Order.String), [
        "comfy.backend",
        "comfy.prompt_id",
        "comfy.queue_number",
        "comfy.template_source"
      ])
      assert.strictEqual(template["comfy.backend"], gpu1)
    }).pipe(Effect.scoped)
  )

  it.effect("are the same behind a MultiHost, whose images name their backend too", () =>
    Effect.gen(function* () {
      const { spans, tracer } = recording()
      const { down, lacking, pool } = yield* poolOf("shared")
      const host = yield* Layer.build(
        HttpRouter.serve(MultiHost.layer({ token: FakeComfy.token, storage: "shared" }), {
          disableListenLog: true,
          disableLogger: true
        }).pipe(Layer.provideMerge(nodeHttpServer))
      ).pipe(Effect.provide(pool), Effect.withTracer(tracer))
      const { address } = Context.get(host, HttpServer.HttpServer)
      assert("port" in address)
      const remote = ClusterClient.layerRemote({
        url: `ws://127.0.0.1:${address.port}/rpc`,
        token: FakeComfy.token
      })
      const client = Context.get(yield* Layer.build(remote), ClusterClient.ClusterClient)

      const image = yield* client("UploadImage", { image: FakeComfy.imageBytes, filename: "a.png" }).pipe(
        PoolRouting.withBackend(gpu1)
      )
      MutableRef.set(lacking, true)
      const queued = yield* client("QueuePrompt", { workflow: txt2img })
      const details = detailsOf(spans, "QueuePrompt")
      assert.strictEqual(details["comfy.prompt_id"], queued.promptId)
      assert.strictEqual(details["comfy.node_count"], 7)
      assert.strictEqual(details["comfy.backend"], gpu1)

      MutableRef.set(down, [gpu0])
      const response = yield* HttpClient.get(`http://127.0.0.1:${address.port}/images/${image.filename}?type=input`, {
        headers: { authorization: `Bearer ${Redacted.value(FakeComfy.token)}` }
      })
      assert.strictEqual(response.status, 200)
      const request = Array.findFirst(
        spans,
        (span) => span.kind === "server" && span.attributes.get("url.path") === `/images/${image.filename}`
      )
      assert.strictEqual(Option.getOrThrow(request).attributes.get("comfy.backend"), gpu1)
    }).pipe(Effect.scoped)
  )
})
