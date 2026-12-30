/**
 * The spans of the calls to a pool: they say what those to a single ComfyUI do,
 * and which backend did the work.
 */
import { assert, layer } from "@effect/vitest"
import { Array, Context, Effect, Formatter, Layer, Order, Record, Stream, String } from "effect"
import { ComfyClient, ComfyRpcs, ComfySchema } from "../../src/index.ts"
import { type ComfyRouter, PoolAffinity, PoolRouting, type PoolSchema } from "../../src/pool/index.ts"
import { FakeComfy, Samples } from "../../src/testing/index.ts"
import { answers, down, type Network, only, up } from "../network.ts"
import { gpu0, gpu1, openFake, openPool, Platform } from "../pools.ts"
import { backendsOf, detailsOf, recording } from "../telemetry.ts"
import { bytesOf, loading, uploadTo } from "../uploads.ts"

type Comfy = ComfyClient.ComfyClient["Service"]

const { txt2img } = Samples
const checkpoint = "v1-5-pruned-emaonly.safetensors"
const inline = ComfySchema.TemplateSource.cases.Inline.make({ workflow: txt2img })
const file = { image: FakeComfy.imageBytes, filename: "a.png" }

const gpu = {
  fake: { assets: true, assetHashing: true, modelMetadata: { checkpoints: { [checkpoint]: { architecture: "sd" } } } }
}

/** What a caller gives that no span may tell. */
const secret = "private-portrait"

/** Calls each procedure, with every option it takes that a span could tell. */
const callAll = Effect.fnUntraced(function* (comfy: Comfy) {
  const onOne = PoolRouting.withBackend(gpu0)
  yield* Effect.all(
    [
      onOne(comfy("GetSystemStats")),
      onOne(comfy("GetFeatures")),
      onOne(comfy("FreeMemory", { unloadModels: true, freeMemory: true })),
      comfy("GetObjectInfo", { nodeClass: "KSampler" }),
      comfy("SearchNodes", { query: secret, limit: 5, outputOnly: true }),
      comfy("SuggestNodes", { nodeClass: "KSampler", localOnly: true, limit: 5 }),
      comfy("GetNodeReplacements"),
      comfy("ListModelFolders"),
      comfy("ListModels", { folder: "checkpoints" }),
      comfy("GetModelMetadata", { folder: "checkpoints", filename: checkpoint }),
      comfy("ListEmbeddings"),
      comfy("ListTemplates"),
      comfy("SearchTemplates", { query: `${secret} photo`, localOnly: true, limit: 5 })
    ],
    { discard: true }
  )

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
  yield* comfy("GetHistory", { promptId })
  yield* comfy("ListJobs", { limit: 5, offset: 0 })
  yield* comfy("GetJob", { promptId })
  yield* comfy("DeleteHistory", { promptIds: [promptId] })
  yield* Stream.runHead(comfy("QueueStatus"))
  yield* Stream.runDrain(Stream.interruptWhen(comfy("Events", { previews: false }), Effect.void))
  yield* onOne(Stream.runDrain(Stream.interruptWhen(comfy("SubscribeLogs", { backlog: true }), Effect.void)))

  const image = yield* comfy("UploadImage", { ...file, filename: `${secret}.png`, type: "input", overwrite: true })
  yield* comfy("UploadMask", { ...file, filename: `${secret}-mask.png`, originalRef: image, type: "input" })
  yield* comfy("GetImage", image)
  yield* Stream.runDrain(comfy("GetImageStream", image))

  const source = ComfySchema.TemplateSource.cases.Inline.make({ workflow })
  yield* comfy("DescribeTemplate", { source, uploading: [] })
  const params = { "Load Checkpoint.ckpt_name": checkpoint }
  yield* Stream.runDrain(comfy("RunTemplate", { source, params, uploads: {}, previews: false }))
  yield* comfy("ListWorkflows")
  const saved = yield* comfy("GetWorkflow", { path: ComfySchema.WorkflowPath.make("txt2img.json") })
  const path = ComfySchema.WorkflowPath.make(`${secret}.json`)
  const to = ComfySchema.WorkflowPath.make(`${secret}-2.json`)
  yield* comfy("SaveWorkflow", { path, workflow: saved, overwrite: true })
  yield* comfy("MoveWorkflow", { from: path, to, overwrite: true })
  yield* comfy("DeleteWorkflow", { path: to })

  const tags = ["input", secret]
  const { hash, id } = yield* comfy("UploadAsset", { content: bytesOf(secret), filename: `${secret}.txt`, tags })
  assert(hash !== undefined)
  yield* comfy("HasAssetHash", { hash })
  const copy = yield* comfy("CreateAssetFromHash", { hash, name: `${secret}-copy.txt`, tags })
  yield* comfy("ListAssets", { nameContains: secret, sortBy: "name", limit: 5, offset: 0 })
  yield* comfy("GetAsset", { id })
  yield* comfy("GetAssetContent", { id })
  yield* Stream.runDrain(comfy("GetAssetContentStream", { id }))
  yield* comfy("UpdateAsset", { id, name: `${secret}-new.txt` })
  yield* comfy("ListAssetTags", { prefix: secret, limit: 5, offset: 0 })
  yield* comfy("RefineAssetTags", { tagsAll: [secret], limit: 5 })
  yield* comfy("AddAssetTags", { id, tags: [`${secret}-added`] })
  yield* comfy("RemoveAssetTags", { id, tags: [`${secret}-added`] })
  yield* comfy("DeleteAsset", { id: copy.id })

  yield* onOne(comfy("ClearQueue"))
  yield* onOne(comfy("ClearHistory"))
  return { hash }
})

const procedures = Array.sort(Array.fromIterable(ComfyRpcs.ComfyRpcs.requests.keys()), Order.String)

// Not the same from one run to the next, so only that they are there is compared.
const madeUp = ["comfy.prompt_id", "comfy.asset_id", "comfy.queue_number"]

const lacksItsNodes = answers(
  { error: { type: "missing_node_type", message: "Node KSampler not found" }, node_errors: {} },
  400
)

layer(Platform)("The span of a call to a pool", (test) => {
  test.effect("says what it does for a single ComfyUI, and nothing of what the caller gave", () =>
    Effect.gen(function* () {
      const alone = recording()
      const { baseUrl } = yield* openFake(gpu.fake)
      const single = Context.get(yield* Layer.build(ComfyClient.layer({ baseUrl })), ComfyClient.ComfyClient)
      yield* Effect.withTracer(callAll(single), alone.tracer)

      const pooled = recording()
      const { comfy } = yield* openPool([gpu, gpu], { storage: "shared", order: [gpu0, gpu1] })
      const { hash } = yield* Effect.withTracer(callAll(comfy), pooled.tracer)

      const said = (spans: typeof pooled.spans) =>
        Array.map(procedures, (name) => {
          const { "comfy.backend": _, "comfy.backends": __, ...details } = detailsOf(spans, name)
          return [name, Record.map(details, (value, key) => (Array.contains(madeUp, key) ? "made up" : value))] as const
        })
      assert.deepStrictEqual(said(pooled.spans), said(alone.spans))
      assert.deepStrictEqual(
        Array.filter(procedures, (name) => backendsOf(pooled.spans, name) === undefined),
        []
      )
      for (const { attributes, name } of pooled.spans) {
        const told = Formatter.format([name, ...attributes])
        assert.isFalse(String.includes(told, secret) || String.includes(told, hash), told)
      }
    })
  )

  test.effect.each<
    readonly [
      procedure: string,
      state: string,
      network: Network,
      call: (comfy: Comfy) => Effect.Effect<unknown>,
      backends: PoolSchema.BackendId | ReadonlyArray<PoolSchema.BackendId>
    ]
  >([
    [
      "QueuePrompt",
      "lacks its nodes",
      { ...up, http: only("/api/prompt", lacksItsNodes) },
      (comfy) => Effect.orDie(comfy("QueuePrompt", { workflow: txt2img })),
      gpu1
    ],
    [
      "Run",
      "lacks its nodes",
      { ...up, http: only("/api/prompt", lacksItsNodes) },
      (comfy) => Effect.orDie(Stream.runDrain(comfy("Run", { workflow: txt2img }))),
      gpu1
    ],
    [
      "GetObjectInfo",
      "lacks the class",
      { ...up, http: only("/api/object_info", answers({})) },
      (comfy) => Effect.orDie(comfy("GetObjectInfo", { nodeClass: "KSampler" })),
      gpu1
    ],
    ["GetObjectInfo", "is down", down, (comfy) => Effect.orDie(comfy("GetObjectInfo", {})), gpu1],
    ["ListWorkflows", "is down", down, (comfy) => Effect.orDie(comfy("ListWorkflows")), gpu1],
    // It may have the prompt by then, so no other is sent it.
    [
      "RunTemplate",
      "is down",
      down,
      (comfy) => Effect.exit(Stream.runDrain(comfy("RunTemplate", { source: inline }))),
      gpu0
    ],
    ["ListModels", "is down", down, (comfy) => Effect.orDie(comfy("ListModels", { folder: "checkpoints" })), gpu1],
    ["ListModels", "is up", up, (comfy) => Effect.orDie(comfy("ListModels", { folder: "checkpoints" })), [gpu0, gpu1]]
  ])("names who did a %s when the first backend %s", ([procedure, , network, call, backends]) =>
    Effect.gen(function* () {
      const { spans, tracer } = recording()
      const { comfy, reach } = yield* openPool([gpu, gpu], { storage: "shared", order: [gpu0, gpu1] })
      yield* reach(gpu0, network)
      yield* Effect.withTracer(call(comfy), tracer)
      assert.deepStrictEqual(backendsOf(spans, procedure), backends)
    })
  )

  test.effect("names the one that a stream is told to follow or read", () =>
    Effect.gen(function* () {
      const { spans, tracer } = recording()
      const { comfy } = yield* openPool([gpu, gpu])
      const there = PoolRouting.withBackend(gpu1)
      const image = yield* there(comfy("UploadImage", file))
      const streams = {
        QueueStatus: Stream.runHead(there(comfy("QueueStatus"))),
        Events: Stream.runDrain(Stream.interruptWhen(there(comfy("Events", {})), Effect.void)),
        GetImageStream: Stream.runDrain(there(comfy("GetImageStream", image)))
      }
      yield* Effect.withTracer(Effect.all(streams, { discard: true }), tracer)
      assert.deepStrictEqual(
        Record.map(streams, (_, procedure) => backendsOf(spans, procedure)),
        Record.map(streams, () => gpu1)
      )
    })
  )

  test.effect("names who has what it asks for, and none of the others that were asked", () =>
    Effect.gen(function* () {
      const { spans, tracer } = recording()
      const opened = yield* openPool([gpu, gpu])
      const there = PoolRouting.withBackend(gpu1)
      const image = yield* there(opened.comfy("UploadImage", file))
      const { promptId } = yield* there(opened.comfy("QueuePrompt", { workflow: txt2img }))
      yield* Stream.runDrain(opened.comfy("WatchPrompt", { promptId }))
      const { hash, id } = yield* there(
        opened.comfy("UploadAsset", { content: bytesOf("a"), filename: "a.txt", tags: ["input"] })
      )
      assert(hash !== undefined)

      // One that knows nothing of these yet, so that it has to look.
      const { comfy } = yield* opened.start
      const asks = {
        GetImage: comfy("GetImage", image),
        GetImageStream: Stream.runDrain(comfy("GetImageStream", image)),
        GetJob: comfy("GetJob", { promptId }),
        GetHistory: comfy("GetHistory", { promptId }),
        Interrupt: comfy("Interrupt", { promptId }),
        WatchPrompt: Stream.runDrain(comfy("WatchPrompt", { promptId })),
        GetAsset: comfy("GetAsset", { id }),
        GetAssetContent: comfy("GetAssetContent", { id }),
        HasAssetHash: comfy("HasAssetHash", { hash }),
        CancelQueued: comfy("CancelQueued", { promptIds: [promptId] })
      }
      yield* Effect.withTracer(Effect.all(asks, { discard: true }), tracer)
      assert.deepStrictEqual(
        Record.map(asks, (_, procedure) => backendsOf(spans, procedure)),
        Record.map(asks, () => gpu1)
      )
    })
  )

  test.effect("says nothing of what the pool does for it: a file it copies, a template it reads", () =>
    Effect.gen(function* () {
      const { spans, tracer } = recording()
      // Has a template read on the first backend and run on the second.
      const apart: Effect.Effect<ComfyRouter.ComfyRouter> = Effect.succeed({
        affinity: PoolAffinity.defaults,
        route: ({ kind }) => Effect.succeed(kind === "read" ? [gpu0, gpu1] : [gpu1])
      })
      const opened = yield* openPool([gpu, gpu], { router: apart })
      yield* uploadTo(opened, gpu0, "photo.png", "a photo")
      const runs = Effect.andThen(
        Stream.runDrain(opened.comfy("Run", { workflow: loading("photo.png") })),
        Stream.runDrain(opened.comfy("RunTemplate", { source: inline }))
      )
      yield* Effect.withTracer(runs, tracer)
      const requested = Array.map(spans, ({ attributes }) => attributes.get("url.path"))
      assert.includeMembers(requested, ["/api/view", "/api/upload/image"])

      const always = ["comfy.backend", "comfy.prompt_id", "comfy.queue_number"]
      for (const [procedure, more] of [
        ["Run", "comfy.node_count"],
        ["RunTemplate", "comfy.template_source"]
      ] as const) {
        assert.sameMembers(Record.keys(detailsOf(spans, procedure)), [...always, more])
        assert.strictEqual(backendsOf(spans, procedure), gpu1)
      }
    })
  )
})

layer(Platform)("The health checks of a pool", (test) => {
  test.effect("make no span, as they go on after the call that added the backend", () =>
    Effect.gen(function* () {
      const { spans, tracer } = recording()
      const opened = yield* openPool([gpu], { initialProbe: true })
      const { baseUrl } = yield* openFake()
      yield* opened.dynamic
        .register(gpu1, { connection: { baseUrl } })
        .pipe(Effect.withSpan("add a GPU"), Effect.withTracer(tracer))
      yield* opened.untilHealth(gpu1, "Healthy")
      assert.deepStrictEqual(
        Array.map(spans, ({ name }) => name),
        ["add a GPU"]
      )
    })
  )
})
