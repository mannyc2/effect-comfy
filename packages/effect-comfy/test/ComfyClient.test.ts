import { assert, layer } from "@effect/vitest"
import {
  Array,
  Bytes,
  Cause,
  Context,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Formatter,
  Layer,
  MutableRef,
  Option,
  PubSub,
  Queue,
  Record,
  Redacted,
  Ref,
  Result,
  Schedule,
  Schema,
  type Scope,
  Stream,
  String
} from "effect"
import {
  FetchHttpClient,
  HttpBody,
  HttpClient,
  HttpClientRequest,
  HttpClientResponse,
  type HttpServer
} from "effect/http"
import { Rpc, RpcClient, RpcGroup } from "effect/rpc"
import { Socket } from "effect/socket"
import { TestClock } from "effect/testing"
import {
  ComfyClient,
  ComfyConnection,
  ComfyError,
  ComfyEvents,
  ComfyHandlers,
  ComfyRpcs,
  ComfySchema,
  PromptState
} from "../src/index.ts"
import { socketProtocolLayer } from "../src/internal/remoteClient.ts"
import { FakeComfy } from "../src/testing/index.ts"
import * as Png from "../src/testing/internal/png.ts"
import { txt2img, upscale } from "../src/testing/Samples.ts"
import { FakeComfyNode, hostThrough } from "./FakeComfyNode.ts"
import * as Network from "./network.ts"
import { probesAgainIn } from "./scriptedComfy.ts"

// Narrows to the expected error, or fails the test.
const expectError = <S extends Schema.Top>(schema: S, value: unknown): S["Type"] =>
  Schema.is(schema)(value) ? value : assert.fail(`unexpected error: ${Formatter.format(value)}`)

// The in-process client the library ships, over the fake ComfyUI.
const Env = Layer.mergeAll(ComfyHandlers.layer, ComfyClient.layerFromConnection).pipe(Layer.provideMerge(FakeComfyNode))

const client = ComfyClient.ComfyClient

const promptIdOf = (id: string) => ComfySchema.PromptId.make(id)

const workflow = (classType: string) => ({
  "3": { class_type: classType, inputs: { seed: 1 } },
  "9": { class_type: "SaveImage", inputs: { images: ["3", 0] } }
})

const tags = (events: ReadonlyArray<ComfySchema.RunEvent>) =>
  Array.map(events, (event) =>
    ComfySchema.RunEvent.match(event, {
      Queued: () => "Queued",
      Started: () => "Started",
      Cached: () => "Cached",
      Executing: (e) => `Executing ${e.nodeId}`,
      Progress: (e) => `Progress ${e.value}/${e.max}`,
      ProgressState: (e) => `ProgressState ${Record.keys(e.nodes).length}`,
      Preview: (e) => `Preview ${e.nodeId}`,
      Executed: (e) => `Executed ${e.nodeId}`,
      Succeeded: () => "Succeeded"
    })
  )

const posted = (path: string) => Effect.flatMap(FakeComfy.Fake, (fake) => fake.posted(path))

const uploadBodies = Effect.flatMap(FakeComfy.Fake, (fake) => fake.uploadBodies)

const lastUpload = Effect.map(uploadBodies, (bodies) => Option.getOrElse(Array.last(bodies), () => ""))

// Runs a stream in the background: its events, then how it ended, come through the queue.
const inBackground = <A, E>(stream: Stream.Stream<A, E>) => Stream.toQueue(stream, { capacity: "unbounded" })

// A bug in the client, met as it asks for the embeddings.
const embeddingsDie: Network.Routes = ({ path }) =>
  path === "/api/embeddings" ? Network.dies("a bug reading the embeddings") : Network.passes

// Waits for an event the subscription has, or will have, that matches.
const waitFor = (
  subscription: PubSub.Subscription<ComfyEvents.ServerEvent>,
  matches: (event: ComfyEvents.ServerEvent) => boolean
) => Effect.repeat(PubSub.take(subscription), { until: matches })

const PostedId = Schema.Struct({ prompt_id: ComfySchema.PromptId })

// The prompt id of each prompt posted.
const postedIds = Effect.flatMap(posted("/prompt"), (bodies) =>
  Effect.forEach(bodies, (body) =>
    Effect.map(Effect.orDie(Schema.decodeUnknownEffect(PostedId)(body)), (decoded) => decoded.prompt_id)
  )
)

layer(Env, { buildPerTest: true })("REST procedures", (it) => {
  it.effect("reads the server's stats, nodes, models and embeddings", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const stats = yield* comfy("GetSystemStats")
      assert.strictEqual(stats.system.comfyui_version, "0.3.40")
      assert.strictEqual(stats.devices[0]?.index, 0)
      const nodes = yield* comfy("GetObjectInfo", {})
      assert.strictEqual(nodes.KSampler?.category, "sampling")
      assert.deepStrictEqual(nodes.KSampler?.output, ["LATENT"])
      assert.deepStrictEqual(Record.keys(yield* comfy("GetObjectInfo", { nodeClass: "KSampler" })), ["KSampler"])
      assert.deepStrictEqual(yield* comfy("ListModelFolders"), ["checkpoints", "loras", "vae"])
      assert.strictEqual((yield* comfy("ListModels", { folder: "checkpoints" })).length, 2)
      const missing = yield* comfy("ListModels", { folder: "nope" }).pipe(Effect.flip)
      assert.instanceOf(missing, ComfyError.ComfyRequestError)
      assert.strictEqual(missing.message, 'ComfyUI has no model folder named "nope"')
      assert.strictEqual(missing.status, 404)
      assert.deepStrictEqual(yield* comfy("ListEmbeddings"), ["easynegative"])
    }).pipe(Effect.scoped)
  )

  it.effect("sends ComfyUI's request bodies for the queue, history and memory", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      yield* comfy("CancelQueued", { promptIds: [promptIdOf("a"), promptIdOf("b")] })
      yield* comfy("ClearQueue")
      yield* comfy("Interrupt", { promptId: promptIdOf("a") })
      yield* comfy("Interrupt", { promptId: promptIdOf("b"), any: undefined })
      yield* comfy("Interrupt", { any: true })
      yield* comfy("Interrupt", { any: true, promptId: undefined })
      yield* comfy("FreeMemory", {})
      yield* comfy("FreeMemory", { unloadModels: false })
      yield* comfy("DeleteHistory", { promptIds: [promptIdOf("c")] })
      yield* comfy("ClearHistory")
      assert.deepStrictEqual(yield* posted("/queue"), [{ delete: ["a", "b"] }, { clear: true }])
      assert.deepStrictEqual(yield* posted("/interrupt"), [{ prompt_id: "a" }, { prompt_id: "b" }, {}, {}])
      assert.deepStrictEqual(yield* posted("/free"), [
        { unload_models: true, free_memory: true },
        { unload_models: false, free_memory: true }
      ])
      assert.deepStrictEqual(yield* posted("/history"), [{ delete: ["c"] }, { clear: true }])
    }).pipe(Effect.scoped)
  )

  it.effect("downloads and uploads images", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const bytes = yield* comfy("GetImage", { filename: "ComfyUI_00001_.png", subfolder: "", type: "output" })
      assert.deepStrictEqual(bytes, FakeComfy.imageBytes)
      const missing = yield* comfy("GetImage", { filename: "nope.png", subfolder: "", type: "output" }).pipe(
        Effect.flip
      )
      assert.instanceOf(missing, ComfyError.ComfyRequestError)
      assert.strictEqual(missing.status, 404)
      const uploaded = yield* comfy("UploadImage", {
        image: new Uint8Array([1, 2, 3]),
        filename: "cat.png",
        subfolder: "pets"
      })
      assert.deepStrictEqual(uploaded, { filename: "cat.png", subfolder: "pets", type: "input" })
      const body = yield* lastUpload
      assert.include(body, 'name="image"; filename="cat.png"')
      assert.notInclude(body, 'name="overwrite"')
    }).pipe(Effect.scoped)
  )

  it.effect("lists the queue in run order, though ComfyUI sends a heap", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const first = yield* comfy("QueuePrompt", { workflow: workflow("Waits") })
      const second = yield* comfy("QueuePrompt", { workflow: workflow("Waits") })
      const queue = yield* comfy("GetQueue")
      assert.deepStrictEqual(queue, { running: [], pending: [first, second] })
    }).pipe(Effect.scoped)
  )

  it.effect("rejects an invalid workflow with ComfyUI's error type and node errors", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const error = yield* comfy("QueuePrompt", { workflow: workflow("BadNode") }).pipe(Effect.flip)
      const failed = expectError(ComfyError.PromptValidationError, error)
      assert.strictEqual(failed.errorType, "prompt_outputs_failed_validation")
      // The fake leaves out the issue's `extra_info`, which is read as `{}`.
      assert.deepStrictEqual(failed.nodeErrors, {
        "9": {
          classType: "BadNode",
          dependentOutputs: ["9"],
          errors: [
            { type: "required_input_missing", message: "Required input is missing", details: "images", extraInfo: {} }
          ]
        }
      })
    }).pipe(Effect.scoped)
  )

  it.effect("keeps a call that dies from ending the client's other calls", () =>
    Effect.gen(function* () {
      const { baseUrl } = yield* ComfyConnection.ComfyConnection
      const http = yield* HttpClient.HttpClient
      const context = yield* Layer.build(
        Layer.fresh(ComfyClient.layerFromConnection).pipe(
          Layer.provide(
            ComfyConnection.layer({ baseUrl }).pipe(
              Layer.provide(
                Layer.succeed(
                  HttpClient.HttpClient,
                  Network.routed(http, () => embeddingsDie)
                )
              )
            )
          )
        )
      )
      const comfy = Context.get(context, ComfyClient.ComfyClient)
      const queues = yield* inBackground(comfy("QueueStatus"))
      assert.deepStrictEqual(yield* Queue.take(queues), { running: [], pending: [] })
      assert.isTrue(Exit.hasDies(yield* Effect.exit(comfy("ListEmbeddings"))))
      const queued = yield* comfy("QueuePrompt", { workflow: workflow("Waits") })
      assert.deepStrictEqual(yield* Queue.take(queues), { running: [], pending: [queued] })
    }).pipe(Effect.scoped)
  )
})

layer(Env, { buildPerTest: true })("Run", (it) => {
  it.effect("follows a prompt to its outputs", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const events = yield* Stream.runCollect(comfy("Run", { workflow: workflow("KSampler") }))
      assert.deepStrictEqual(tags(events), [
        "Queued",
        "Started",
        "Cached",
        "ProgressState 1",
        "Executing 3",
        "ProgressState 1",
        "Progress 1/2",
        "ProgressState 1",
        "Progress 2/2",
        "ProgressState 1",
        "ProgressState 2",
        "Executing 9",
        "Executed 9",
        "ProgressState 2",
        "Succeeded"
      ])
      const promptId = events[0]?.promptId ?? assert.fail("no events")
      assert.deepStrictEqual(
        events.at(-1),
        ComfySchema.RunEvent.cases.Succeeded.make({ promptId, outputs: { "9": { images: [FakeComfy.outputImage] } } })
      )
      const history = yield* comfy("GetHistory", { promptId })
      assert.isTrue(ComfySchema.HistoryEntry.guards.Succeeded(history[0]))
    }).pipe(Effect.scoped)
  )

  it.effect("reports the state of each node it runs, so that PromptState times and finishes every one", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const states = yield* Stream.runCollect(PromptState.fold(comfy("Run", { workflow: workflow("KSampler") })))
      const last = states.at(-1) ?? assert.fail("no snapshot")
      assert.deepStrictEqual(last.finishedNodes, ["3", "9"])
      assert.deepStrictEqual(Record.keys(last.nodeMs ?? {}), ["3", "9"])
    }).pipe(Effect.scoped)
  )

  it.effect("sends live previews when asked", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const events = yield* Stream.runCollect(comfy("Run", { workflow: workflow("KSampler"), previews: true }))
      const previews = Array.filter(events, (event) => ComfySchema.RunEvent.guards.Preview(event))
      assert.strictEqual(previews.length, 1)
      assert.strictEqual(previews[0]?.format, "jpeg")
      assert.deepStrictEqual(previews[0]?.image, FakeComfy.previewBytes)
    }).pipe(Effect.scoped)
  )

  it.effect("fails with the node's error when a node raises", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const error = yield* Stream.runCollect(comfy("Run", { workflow: workflow("Fails") })).pipe(Effect.flip)
      const failed = expectError(ComfyError.RunFailed, error)
      assert.strictEqual(failed.nodeId, "3")
      assert.strictEqual(failed.classType, "KSampler")
      assert.strictEqual(failed.exceptionType, "torch.OutOfMemoryError")
      assert.strictEqual(failed.message, "CUDA out of memory")
      assert.isTrue(ComfyError.isOutOfMemory(failed))
      const [entry] = yield* comfy("GetHistory", { promptId: failed.promptId })
      const recorded = expectError(ComfySchema.HistoryEntry.cases.Failed, entry)
      assert.strictEqual(recorded.message, "CUDA out of memory")
      assert.isTrue(ComfyError.isOutOfMemory(recorded))
    }).pipe(Effect.scoped)
  )

  it.effect("deletes a prompt from the history, and deleting it again succeeds", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const failed = expectError(
        ComfyError.RunInterrupted,
        yield* Stream.runCollect(comfy("Run", { workflow: workflow("Interrupted") })).pipe(Effect.flip)
      )
      assert.lengthOf(yield* comfy("GetHistory", { promptId: failed.promptId }), 1)
      yield* comfy("DeleteHistory", { promptIds: [failed.promptId] })
      yield* comfy("DeleteHistory", { promptIds: [failed.promptId] })
      assert.deepStrictEqual(yield* comfy("GetHistory", { promptId: failed.promptId }), [])
    }).pipe(Effect.scoped)
  )

  it.effect("fails with RunInterrupted when the prompt is interrupted", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const error = yield* Stream.runCollect(comfy("Run", { workflow: workflow("Interrupted") })).pipe(Effect.flip)
      const failed = expectError(ComfyError.RunInterrupted, error)
      assert.strictEqual(failed.nodeId, "3")
      const [entry] = yield* comfy("GetHistory", { promptId: failed.promptId })
      assert.isTrue(ComfySchema.HistoryEntry.guards.Interrupted(entry))
    }).pipe(Effect.scoped)
  )

  it.effect("fails with PromptValidationError before anything is queued", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const error = yield* Stream.runCollect(comfy("Run", { workflow: workflow("BadNode") })).pipe(Effect.flip)
      assert.instanceOf(error, ComfyError.PromptValidationError)
    }).pipe(Effect.scoped)
  )

  it.effect("runs under a prompt id made beforehand, and reads the images from the outputs", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const promptId = yield* ComfySchema.randomPromptId
      assert.isTrue(Schema.is(ComfySchema.NewPromptId)(promptId))
      // A new id is a random UUID, version 4.
      assert.isTrue(Schema.is(Schema.String.check(Schema.isUUID(4)))(promptId))
      const outputs = yield* ComfySchema.outputsOf(comfy("Run", { workflow: workflow("KSampler"), promptId }))
      assert.deepStrictEqual(ComfySchema.imagesOf(outputs), [FakeComfy.outputImage])
      assert.lengthOf(yield* comfy("GetHistory", { promptId }), 1)
      assert.deepStrictEqual(ComfySchema.imagesOf({ "4": { text: ["hi"] }, "9": { images: [{ filename: 1 }] } }), [])
    }).pipe(Effect.scoped)
  )

  it.effect("interrupts its running prompt when the stream stops early", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const promptId = yield* ComfySchema.randomPromptId
      const events = yield* Stream.runCollect(
        Stream.takeUntil(comfy("Run", { workflow: workflow("Busy"), promptId }), (event) =>
          ComfySchema.RunEvent.guards.Started(event)
        )
      )
      assert.deepStrictEqual(tags(events), ["Queued", "Started"])
      // The prompt runs until something interrupts it, so it ends only if the stream did.
      const ended = yield* Stream.runDrain(comfy("WatchPrompt", { promptId })).pipe(Effect.flip)
      assert.strictEqual(expectError(ComfyError.RunInterrupted, ended).promptId, promptId)
      assert.deepStrictEqual(yield* posted("/interrupt"), [{ prompt_id: promptId }])
      assert.deepStrictEqual(yield* posted("/queue"), [])
    }).pipe(Effect.scoped)
  )

  it.effect("takes its prompt off the queue when the stream stops before the prompt starts", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const promptId = yield* ComfySchema.randomPromptId
      yield* Stream.runDrain(Stream.take(comfy("Run", { workflow: workflow("Waits"), promptId }), 1))
      yield* Stream.runDrain(
        Stream.take(
          Stream.filter(comfy("QueueStatus"), (queue) => queue.pending.length === 0),
          1
        )
      )
      assert.deepStrictEqual(yield* posted("/queue"), [{ delete: [promptId] }])
      // The deleted prompt never runs, and the next one runs without a release.
      yield* Stream.runDrain(comfy("Run", { workflow: workflow("KSampler") }))
      assert.deepStrictEqual(yield* comfy("GetHistory", { promptId }), [])
      assert.deepStrictEqual(yield* posted("/interrupt"), [])
    }).pipe(Effect.scoped)
  )

  it.effect("cancels nothing when the prompt ends or was never queued", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      yield* Stream.runDrain(comfy("Run", { workflow: workflow("KSampler") }))
      yield* Stream.runDrain(comfy("Run", { workflow: workflow("Fails") })).pipe(Effect.flip)
      yield* Stream.runDrain(comfy("Run", { workflow: workflow("BadNode") })).pipe(Effect.flip)
      yield* Stream.runDrain(comfy("Run", { workflow: workflow("KSampler") }))
      assert.deepStrictEqual(yield* posted("/interrupt"), [])
      assert.deepStrictEqual(yield* posted("/queue"), [])
    }).pipe(Effect.scoped)
  )

  it.effect("follows the prompt ComfyUI already has with its id instead of queueing it again", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const fake = yield* FakeComfy.Fake
      const promptId = yield* ComfySchema.randomPromptId
      const entry = yield* comfy("QueuePrompt", { workflow: workflow("Waits"), promptId })
      const run = yield* inBackground(comfy("Run", { workflow: workflow("Waits"), promptId }))
      assert.deepStrictEqual(yield* Queue.take(run), ComfySchema.RunEvent.cases.Queued.make(entry))
      yield* fake.release
      assert.strictEqual(tags(yield* Queue.collect(run)).at(-1), "Succeeded")
      // Once the prompt finished, the same id ends at once, with how it ended.
      const again = yield* Stream.runCollect(comfy("Run", { workflow: workflow("Waits"), promptId }))
      assert.deepStrictEqual(tags(again), ["Succeeded"])
      assert.lengthOf(yield* posted("/prompt"), 1)
    }).pipe(Effect.scoped)
  )

  it.effect("queues again under its id a prompt that was interrupted, and fails again with one that failed", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const fake = yield* FakeComfy.Fake
      const network = yield* Network.cuttable
      const promptId = yield* ComfySchema.randomPromptId
      const busy = { workflow: workflow("Busy"), promptId }
      const first = yield* Stream.runCollect(
        Stream.takeUntil(network.comfy("Run", busy), (event) => ComfySchema.RunEvent.guards.Started(event))
      )
      // Stopping the stream interrupted the prompt.
      expectError(ComfyError.RunInterrupted, yield* Effect.flip(Stream.runDrain(comfy("WatchPrompt", { promptId }))))
      const again = yield* inBackground(network.comfy("Run", busy))
      const [queued, started] = yield* Queue.takeN(again, 2)
      assert.deepStrictEqual(tags([queued ?? assert.fail("no events"), started ?? assert.fail("no events")]), [
        "Queued",
        "Started"
      ])
      assert.notDeepEqual(queued, first[0])
      // The history keeps the interrupted run under this id until the new one
      // ends; a check that finds it goes on to the queue, and on.
      const checked = yield* Deferred.make<void>()
      yield* network.reach({
        http: ({ path }) =>
          path === "/api/queue" ? Network.passesAfter(Deferred.succeed(checked, undefined)) : Network.passes,
        sockets: true
      })
      yield* TestClock.adjust("5 seconds")
      yield* Deferred.await(checked)
      yield* fake.release
      assert.strictEqual(tags(yield* Queue.collect(again)).at(-1), "Succeeded")
      assert.deepStrictEqual(yield* postedIds, [promptId, promptId])
      assert.deepStrictEqual(yield* posted("/interrupt"), [{ prompt_id: promptId }])

      // A prompt that failed stays failed: running it again needs a new id.
      const failing = { workflow: workflow("Fails"), promptId: yield* ComfySchema.randomPromptId }
      const failed = yield* Effect.flip(Stream.runDrain(comfy("Run", failing)))
      assert.deepStrictEqual(yield* Effect.flip(Stream.runDrain(comfy("Run", failing))), failed)
      assert.lengthOf(yield* posted("/prompt"), 3)
    }).pipe(Effect.scoped)
  )
})

// The ways to queue a workflow under an id of the caller's.
const queueings = [
  {
    procedure: "Run",
    send: (comfy: ComfyClient.ComfyClient["Service"], promptId: ComfySchema.PromptId) =>
      Stream.runDrain(comfy("Run", { workflow: workflow("KSampler"), promptId }))
  },
  {
    procedure: "QueuePrompt",
    send: (comfy: ComfyClient.ComfyClient["Service"], promptId: ComfySchema.PromptId) =>
      Effect.asVoid(comfy("QueuePrompt", { workflow: workflow("KSampler"), promptId }))
  },
  {
    procedure: "RunTemplate",
    send: (comfy: ComfyClient.ComfyClient["Service"], promptId: ComfySchema.PromptId) =>
      Stream.runDrain(
        comfy("RunTemplate", {
          source: ComfySchema.TemplateSource.cases.Inline.make({ workflow: upscale }),
          uploads: { "Photo.image": { filename: "new.png", bytes: new Uint8Array([1, 2, 3]) } },
          promptId
        })
      )
  }
]

layer(Env, { buildPerTest: true })("Calls at once with one prompt id", (it) => {
  it.effect.each(
    Array.cartesianWith(queueings, queueings, (first, second) => ({
      calls: `${first.procedure} and ${second.procedure}`,
      first,
      second
    }))
  )("queue it once, and both succeed: $calls", ({ first, second }) =>
    Effect.gen(function* () {
      const comfy = yield* client
      const promptId = yield* ComfySchema.randomPromptId
      yield* Effect.all([first.send(comfy, promptId), second.send(comfy, promptId)], {
        concurrency: "unbounded",
        discard: true
      })
      assert.deepStrictEqual(yield* postedIds, [promptId])
      assert.isAtMost((yield* uploadBodies).length, 1)
    }).pipe(Effect.scoped)
  )

  it.effect("the second queues its own prompt when the first stops while posting, once that one is cancelled", () =>
    Effect.gen(function* () {
      const fake = yield* FakeComfy.Fake
      const network = yield* Network.cuttable
      const promptId = yield* ComfySchema.randomPromptId
      const run = network.comfy("Run", { workflow: workflow("Waits"), promptId })
      // ComfyUI has the first post, and its answer never comes.
      const reached = yield* Deferred.make<void>()
      const posts = MutableRef.make(0)
      yield* network.reach({
        http: ({ path }) =>
          path === "/api/prompt" && MutableRef.getAndIncrement(posts) === 0
            ? Network.answersAfter(Effect.andThen(Deferred.succeed(reached, undefined), Effect.never))
            : Network.passes,
        sockets: true
      })
      const first = yield* Effect.forkScoped(Stream.runDrain(run))
      yield* Deferred.await(reached)
      const second = yield* inBackground(run)
      yield* Fiber.interrupt(first)
      assert.deepStrictEqual(tags([yield* Queue.take(second)]), ["Queued"])
      yield* fake.release
      assert.strictEqual(tags(yield* Queue.collect(second)).at(-1), "Succeeded")
      assert.deepStrictEqual(yield* posted("/queue"), [{ delete: [promptId] }])
      assert.deepStrictEqual(yield* postedIds, [promptId, promptId])
    }).pipe(Effect.scoped)
  )

  it.effect("the second can be stopped while it waits for the first", () =>
    Effect.gen(function* () {
      const network = yield* Network.cuttable
      const promptId = yield* ComfySchema.randomPromptId
      const reached = yield* Deferred.make<void>()
      yield* network.reach({
        http: ({ path }) =>
          path === "/api/prompt"
            ? Network.answersAfter(Effect.andThen(Deferred.succeed(reached, undefined), Effect.never))
            : Network.passes,
        sockets: true
      })
      const queue = network.comfy("QueuePrompt", { workflow: workflow("Waits"), promptId })
      yield* Effect.forkScoped(queue)
      yield* Deferred.await(reached)
      const second = yield* Effect.forkScoped(queue, { startImmediately: true })
      yield* Fiber.interrupt(second)
      assert.deepStrictEqual(yield* postedIds, [promptId])
    }).pipe(Effect.scoped)
  )
})

// The platform's WebSockets, which `cutOff` cuts off: the sockets open then
// hear nothing more, and nothing reports them closed, as when a NAT forgets
// them. Sockets opened after work.
const cuttableSockets = Effect.gen(function* () {
  const webSocket = yield* Socket.WebSocketConstructor
  const deaf = MutableRef.make<ReadonlyArray<MutableRef.MutableRef<boolean>>>([])
  const constructor: Socket.WebSocketConstructor["Service"] = (url, options) => {
    const socket = webSocket(url, options)
    const cut = MutableRef.make(false)
    MutableRef.update(deaf, (all) => [...all, cut])
    const heard = new Map<(event: Socket.WebSocketEvent) => void, (event: Socket.WebSocketEvent) => void>()
    return {
      get readyState() {
        return socket.readyState
      },
      addEventListener: (type, listener, listenerOptions) => {
        const filtered =
          type === "message"
            ? (event: Socket.WebSocketEvent) => {
                if (!MutableRef.get(cut)) {
                  listener(event)
                }
              }
            : listener
        heard.set(listener, filtered)
        socket.addEventListener(type, filtered, listenerOptions)
      },
      removeEventListener: (type, listener) => socket.removeEventListener(type, heard.get(listener) ?? listener),
      close: (code, reason) => socket.close(code, reason),
      send: (data) => socket.send(data)
    }
  }
  return {
    constructor,
    cutOff: Effect.sync(() => {
      for (const cut of MutableRef.get(deaf)) {
        MutableRef.set(cut, true)
      }
    })
  }
})

// The client in `Env` watches the prompts from its own connection, which the
// test never cuts. The test clock moves only when a test moves it.
layer(Env, { buildPerTest: true })("A run over a network that fails", (it) => {
  const unreachable = new ComfyError.ComfyRequestError({ reason: new ComfyError.ComfyUnreachable({}) })

  it.effect("ends when its socket drops while the prompt finishes, once the socket is back", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const fake = yield* FakeComfy.Fake
      const network = yield* Network.cuttable
      const promptId = yield* ComfySchema.randomPromptId
      const run = yield* inBackground(network.comfy("Run", { workflow: workflow("Waits"), promptId }))
      yield* Queue.take(run)
      yield* network.reach({ http: Network.passes, sockets: false })
      yield* fake.dropSockets
      // The prompt finishes while the socket is down, so its events are lost.
      yield* fake.release
      yield* Stream.runDrain(comfy("WatchPrompt", { promptId }))
      yield* network.reach(Network.up)
      // The socket is back within a second, too soon for a check without events.
      yield* TestClock.adjust("1 second")
      assert.deepStrictEqual(tags(yield* Queue.collect(run)), ["Succeeded"])
      assert.deepStrictEqual(yield* posted("/interrupt"), [])
      assert.deepStrictEqual(yield* posted("/queue"), [])
    }).pipe(Effect.scoped)
  )

  it.effect("ends with its socket down, reading the history when no event comes, through a read left unanswered", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const fake = yield* FakeComfy.Fake
      const network = yield* Network.cuttable
      const promptId = yield* ComfySchema.randomPromptId
      const run = yield* inBackground(network.comfy("Run", { workflow: workflow("Waits"), promptId }))
      yield* Queue.take(run)
      yield* network.reach(Network.down)
      yield* fake.dropSockets
      // No event for 5 seconds: the history is read, and the read is refused.
      yield* TestClock.adjust("5 seconds")
      yield* network.reach({ http: Network.passes, sockets: false })
      yield* fake.release
      yield* Stream.runDrain(comfy("WatchPrompt", { promptId }))
      // The next read finds the prompt finished, though the socket is still down.
      yield* TestClock.adjust("5 seconds")
      assert.deepStrictEqual(tags(yield* Queue.collect(run)), ["Succeeded"])
      assert.deepStrictEqual(yield* network.failed, [`/api/history/${promptId}`])
      assert.deepStrictEqual(yield* posted("/interrupt"), [])
    }).pipe(Effect.scoped)
  )

  it.effect("fails when ComfyUI has not answered for 30 seconds, and leaves the prompt to a run with the same id", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const fake = yield* FakeComfy.Fake
      const network = yield* Network.cuttable
      const promptId = yield* ComfySchema.randomPromptId
      const first = yield* inBackground(network.comfy("Run", { workflow: workflow("Waits"), promptId }))
      yield* Queue.take(first)
      yield* network.reach(Network.down)
      yield* fake.dropSockets
      yield* TestClock.adjust("30 seconds")
      assert.deepStrictEqual(yield* Effect.flip(Queue.collect(first)), unreachable)
      // It only read the history: it did not try to cancel the prompt.
      assert.deepStrictEqual(Array.dedupe(yield* network.failed), [`/api/history/${promptId}`])

      yield* network.reach(Network.up)
      yield* fake.release
      yield* Stream.runDrain(comfy("WatchPrompt", { promptId }))
      const second = yield* inBackground(network.comfy("Run", { workflow: workflow("Waits"), promptId }))
      // The socket tries again.
      yield* TestClock.adjust("1 second")
      assert.deepStrictEqual(tags(yield* Queue.collect(second)), ["Succeeded"])
      assert.lengthOf(yield* posted("/prompt"), 1)
      assert.deepStrictEqual(yield* posted("/interrupt"), [])
    }).pipe(Effect.scoped)
  )

  it.effect("leaves the prompt of a run without an id of its own once Queued has given its id", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const fake = yield* FakeComfy.Fake
      const network = yield* Network.cuttable
      const run = yield* inBackground(network.comfy("Run", { workflow: workflow("Waits") }))
      const queued = expectError(ComfySchema.RunEvent.cases.Queued, yield* Queue.take(run))
      yield* network.reach(Network.down)
      yield* fake.dropSockets
      yield* TestClock.adjust("30 seconds")
      assert.deepStrictEqual(yield* Effect.flip(Queue.collect(run)), unreachable)
      assert.deepStrictEqual((yield* comfy("GetQueue")).pending, [
        { promptId: queued.promptId, queueNumber: queued.queueNumber }
      ])
    }).pipe(Effect.scoped)
  )

  it.effect("fails when ComfyUI takes its checks but never answers, though the socket stays open", () =>
    Effect.gen(function* () {
      const network = yield* Network.cuttable
      const promptId = yield* ComfySchema.randomPromptId
      const run = yield* inBackground(network.comfy("Run", { workflow: workflow("Waits"), promptId }))
      yield* Queue.take(run)
      // As a ComfyUI that is stopped or deadlocked: its sockets stay open, and nothing answers.
      yield* network.reach({ http: Network.silent, sockets: true })
      yield* TestClock.adjust("30 seconds")
      assert.deepStrictEqual(yield* Effect.flip(Queue.collect(run)), unreachable)
      // One check, left without an answer until the 30 seconds were up.
      assert.deepStrictEqual(yield* network.failed, [`/api/history/${promptId}`])
    }).pipe(Effect.scoped)
  )

  it.effect("fails when its checks keep failing, though events keep coming", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const network = yield* Network.cuttable
      const promptId = yield* ComfySchema.randomPromptId
      const run = yield* inBackground(network.comfy("Run", { workflow: workflow("Waits"), promptId }))
      yield* Queue.take(run)
      const seen = yield* network.connection.events
      // A proxy passes the socket, but answers every read of the history with 502.
      yield* network.reach({
        http: ({ path }) => (String.startsWith(path, "/api/history/") ? Network.proxyError(502) : Network.passes),
        sockets: true
      })
      // Another client queues a prompt every 4 seconds, and each queue change reaches the socket.
      yield* Effect.forEach(
        Array.range(1, 10),
        () =>
          Effect.gen(function* () {
            yield* comfy("QueuePrompt", { workflow: workflow("Waits") })
            yield* waitFor(seen, (event) => ComfyEvents.ServerEvent.guards.Status(event))
            yield* TestClock.adjust("4 seconds")
          }),
        { discard: true }
      )
      const error = expectError(ComfyError.ComfyRequestError, yield* Effect.flip(Queue.collect(run)))
      assert.strictEqual(error.status, 502)
    }).pipe(Effect.scoped)
  )

  it.effect("reports the events that came before the end a check found", () =>
    Effect.gen(function* () {
      const fake = yield* FakeComfy.Fake
      const network = yield* Network.cuttable
      const promptId = yield* ComfySchema.randomPromptId
      const seen = yield* network.connection.events
      const run = yield* inBackground(network.comfy("Run", { workflow: workflow("Busy"), promptId }))
      const started = yield* Queue.takeN(run, 7)
      assert.deepStrictEqual(tags(started), [
        "Queued",
        "Started",
        "Cached",
        "ProgressState 1",
        "Executing 3",
        "ProgressState 1",
        "Progress 1/2"
      ])
      // No news for 5 seconds: the check's read of the history is held until
      // the prompt has finished and its last events reached the socket.
      const finished = yield* Deferred.make<void>()
      yield* network.reach({
        http: ({ path }) =>
          String.startsWith(path, "/api/history/") ? Network.passesAfter(Deferred.await(finished)) : Network.passes,
        sockets: true
      })
      yield* TestClock.adjust("5 seconds")
      yield* fake.release
      yield* waitFor(seen, (event) => ComfyEvents.ServerEvent.guards.Executing(event) && event.nodeId === null)
      yield* Deferred.succeed(finished, undefined)
      assert.deepStrictEqual(tags(yield* Queue.collect(run)), [
        "ProgressState 1",
        "Progress 2/2",
        "ProgressState 1",
        "ProgressState 2",
        "Executing 9",
        "Executed 9",
        "ProgressState 2",
        "Succeeded"
      ])
    }).pipe(Effect.scoped)
  )

  it.effect("does not report missing a prompt that finishes between its checks of the history and the queue", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const fake = yield* FakeComfy.Fake
      const network = yield* Network.cuttable
      const promptId = yield* ComfySchema.randomPromptId
      const run = yield* inBackground(network.comfy("Run", { workflow: workflow("Waits"), promptId }))
      yield* Queue.take(run)
      // With the socket down, a check finds the prompt not in the history; its
      // read of the queue is held until the prompt has finished.
      const asked = yield* Deferred.make<void>()
      const finished = yield* Deferred.make<void>()
      yield* network.reach({
        http: ({ path }) =>
          path === "/api/queue"
            ? Network.passesAfter(Effect.andThen(Deferred.succeed(asked, undefined), Deferred.await(finished)))
            : Network.passes,
        sockets: false
      })
      yield* fake.dropSockets
      yield* TestClock.adjust("5 seconds")
      yield* Deferred.await(asked)
      yield* fake.release
      yield* Stream.runDrain(comfy("WatchPrompt", { promptId }))
      yield* Deferred.succeed(finished, undefined)
      assert.deepStrictEqual(tags(yield* Queue.collect(run)), ["Succeeded"])
    }).pipe(Effect.scoped)
  )

  it.effect("leaves alone a prompt another client queued under its id, though its stream fails", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const network = yield* Network.cuttable
      const promptId = yield* ComfySchema.randomPromptId
      const entry = yield* comfy("QueuePrompt", { workflow: workflow("Waits"), promptId })
      const run = yield* inBackground(network.comfy("Run", { workflow: workflow("Waits"), promptId }))
      assert.deepStrictEqual(yield* Queue.take(run), ComfySchema.RunEvent.cases.Queued.make(entry))
      // A check fails for good, so the stream fails; the stream's finalizer
      // has run by the time the failure arrives.
      yield* network.reach({
        http: ({ path }) => (String.startsWith(path, "/api/history/") ? Network.proxyError(404) : Network.passes),
        sockets: true
      })
      yield* TestClock.adjust("5 seconds")
      expectError(ComfyError.ComfyRequestError, yield* Effect.flip(Queue.collect(run)))
      assert.deepStrictEqual(yield* posted("/queue"), [])
      assert.deepStrictEqual((yield* comfy("GetQueue")).pending, [entry])
    }).pipe(Effect.scoped)
  )

  it.effect("takes a prompt nobody can find off the queue when its post is answered with an error", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const network = yield* Network.cuttable
      // A proxy passes the post on to ComfyUI, which queues the prompt, then answers 504 itself.
      yield* network.reach({
        http: ({ path }) => (path === "/api/prompt" ? Network.proxyError(504, { reaches: true }) : Network.passes),
        sockets: true
      })
      const error = yield* Effect.flip(Stream.runDrain(network.comfy("Run", { workflow: workflow("Waits") })))
      assert.strictEqual(expectError(ComfyError.ComfyRequestError, error).status, 504)
      // The caller has no id to find the prompt by, so the run took it off the queue.
      const promptIds = yield* postedIds
      assert.deepStrictEqual(yield* posted("/queue"), [{ delete: promptIds }])
      assert.deepStrictEqual((yield* comfy("GetQueue")).pending, [])
    }).pipe(Effect.scoped)
  )

  it.effect("cancels nothing when it fails before posting, though an earlier try queued the prompt", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const network = yield* Network.cuttable
      const promptId = yield* ComfySchema.randomPromptId
      // The post reaches ComfyUI, but a proxy answers 504: the caller retries with the same id.
      yield* network.reach({
        http: ({ path }) => (path === "/api/prompt" ? Network.proxyError(504, { reaches: true }) : Network.passes),
        sockets: true
      })
      yield* Effect.flip(Stream.runDrain(network.comfy("Run", { workflow: workflow("Waits"), promptId })))
      // The retry's look at the queue is refused for good (a proxy that wants a
      // login); the queue answers again after that.
      const reads = MutableRef.make(0)
      yield* network.reach({
        http: ({ method, path }) =>
          method === "GET" && path === "/api/queue" && MutableRef.getAndIncrement(reads) === 0
            ? Network.proxyError(401)
            : Network.passes,
        sockets: true
      })
      const error = yield* Effect.flip(Stream.runDrain(network.comfy("Run", { workflow: workflow("Waits"), promptId })))
      assert.strictEqual(expectError(ComfyError.ComfyRequestError, error).status, 401)
      assert.deepStrictEqual(yield* posted("/queue"), [])
      assert.deepStrictEqual(
        Array.map((yield* comfy("GetQueue")).pending, (entry) => entry.promptId),
        [promptId]
      )
    }).pipe(Effect.scoped)
  )

  it.effect("ends a run whose socket a NAT forgot, once probes find the socket behind and it opens a new one", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const fake = yield* FakeComfy.Fake
      const { baseUrl } = yield* ComfyConnection.ComfyConnection
      const sockets = yield* cuttableSockets
      const context = yield* Layer.build(
        Layer.fresh(ComfyClient.layerFromConnection).pipe(
          Layer.provideMerge(ComfyConnection.layer({ baseUrl, probeAfter: "2 seconds" })),
          Layer.provide(Layer.succeed(Socket.WebSocketConstructor, sockets.constructor))
        )
      )
      const probing = Context.get(context, ComfyClient.ComfyClient)
      const connection = Context.get(context, ComfyConnection.ComfyConnection)
      const seen = yield* connection.events
      const promptId = yield* ComfySchema.randomPromptId
      const run = yield* inBackground(probing("Run", { workflow: workflow("Waits"), promptId }))
      assert.deepStrictEqual(tags([yield* Queue.take(run)]), ["Queued"])
      yield* waitFor(seen, (event) => ComfyEvents.ServerEvent.guards.Status(event) && event.queueRemaining === 1)
      // The prompt runs and ends while the socket hears nothing: the socket
      // still says one prompt is queued.
      yield* sockets.cutOff
      yield* fake.release
      yield* Stream.runDrain(comfy("WatchPrompt", { promptId }))
      yield* TestClock.adjust("2 seconds")
      yield* probesAgainIn(2)
      yield* TestClock.adjust("2 seconds")
      assert.deepStrictEqual(tags(yield* Queue.collect(run)), ["Succeeded"])
      assert.strictEqual(yield* connection.connects, 2)
    }).pipe(Effect.scoped)
  )
})

layer(Env, { buildPerTest: true })("WatchPrompt", (it) => {
  it.effect("leaves the prompt running when the watch stops, and the queue reports it running", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const fake = yield* FakeComfy.Fake
      const { promptId } = yield* comfy("QueuePrompt", { workflow: workflow("Busy") })
      yield* Stream.runDrain(
        Stream.take(
          Stream.filter(comfy("QueueStatus"), (queue) => queue.running.length === 1),
          1
        )
      )
      assert.deepStrictEqual(
        Array.map((yield* comfy("GetQueue")).running, (entry) => entry.promptId),
        [promptId]
      )
      yield* Stream.runDrain(Stream.take(comfy("WatchPrompt", { promptId }), 1))
      yield* fake.release
      const outputs = yield* ComfySchema.outputsOf(comfy("WatchPrompt", { promptId }))
      assert.deepStrictEqual(ComfySchema.imagesOf(outputs), [FakeComfy.outputImage])
      assert.deepStrictEqual(yield* posted("/interrupt"), [])
    }).pipe(Effect.scoped)
  )

  it.effect("follows a queued prompt until it finishes", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const fake = yield* FakeComfy.Fake
      const { promptId } = yield* comfy("QueuePrompt", { workflow: workflow("Waits") })
      const events = yield* Queue.unbounded<ComfySchema.RunEvent>()
      const fiber = yield* comfy("WatchPrompt", { promptId }).pipe(
        Stream.runForEach((event) => Queue.offer(events, event)),
        Effect.forkScoped
      )
      const [queued] = yield* Queue.takeN(events, 1)
      assert.deepStrictEqual(queued, ComfySchema.RunEvent.cases.Queued.make({ promptId, queueNumber: 0 }))
      yield* fake.release
      yield* Fiber.join(fiber)
      const rest = yield* Queue.takeAll(events)
      assert.strictEqual(tags(rest).at(-1), "Succeeded")
    }).pipe(Effect.scoped)
  )

  it.effect("follows a prompt another client queued, which sends this one no events", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const fake = yield* FakeComfy.Fake
      const connection = yield* ComfyConnection.ComfyConnection
      const promptId = promptIdOf("5a0c1f0e-6a4e-4c1b-9d43-2f7e0b8a9c11")
      yield* connection.http.execute(
        HttpClientRequest.bodyJsonUnsafe(HttpClientRequest.post("/api/prompt"), {
          prompt: workflow("Waits"),
          prompt_id: promptId,
          client_id: "someone-else"
        })
      )
      const events = yield* Queue.unbounded<ComfySchema.RunEvent>()
      const fiber = yield* comfy("WatchPrompt", { promptId }).pipe(
        Stream.runForEach((event) => Queue.offer(events, event)),
        Effect.forkScoped
      )
      yield* Queue.take(events)
      yield* fake.release
      yield* Fiber.join(fiber)
      // Only the queue changes reach this connection; the end comes from the history.
      assert.deepStrictEqual(tags(yield* Queue.takeAll(events)), ["Succeeded"])
    }).pipe(Effect.scoped)
  )

  it.effect("ends at once for a finished prompt, and fails for an unknown one", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const ran = yield* Stream.runCollect(comfy("Run", { workflow: workflow("KSampler") }))
      const promptId = ran[0]?.promptId ?? assert.fail("no events")
      assert.deepStrictEqual(tags(yield* Stream.runCollect(comfy("WatchPrompt", { promptId }))), ["Succeeded"])
      const unknown = yield* Stream.runCollect(comfy("WatchPrompt", { promptId: promptIdOf("nope") })).pipe(Effect.flip)
      assert.instanceOf(unknown, ComfyError.PromptNotFound)
    }).pipe(Effect.scoped)
  )

  it.effect("fails with PromptNotFound once the prompt leaves the queue without running, as a run does", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const { comfy: other } = yield* Network.cuttable
      const promptId = yield* ComfySchema.randomPromptId
      const run = yield* inBackground(comfy("Run", { workflow: workflow("Waits"), promptId }))
      yield* Queue.take(run)
      const watch = yield* inBackground(other("WatchPrompt", { promptId }))
      yield* Queue.take(watch)
      yield* other("CancelQueued", { promptIds: [promptId] })
      const missing = new ComfyError.PromptNotFound({ promptId })
      // The watch checks on a queue change, since its prompt sends it no events.
      assert.deepStrictEqual(yield* Effect.flip(Queue.collect(watch)), missing)
      // The run, which gets its prompt's events, checks once 5 seconds pass without news.
      yield* TestClock.adjust("5 seconds")
      assert.deepStrictEqual(yield* Effect.flip(Queue.collect(run)), missing)
    }).pipe(Effect.scoped)
  )
})

layer(Env, { buildPerTest: true })("QueueStatus", (it) => {
  it.effect("sends the queue now and again when it changes", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const queues = yield* Queue.unbounded<ComfySchema.Queue>()
      yield* comfy("QueueStatus").pipe(
        Stream.runForEach((queue) => Queue.offer(queues, queue)),
        Effect.forkScoped
      )
      const [now] = yield* Queue.takeN(queues, 1)
      assert.deepStrictEqual(now, { running: [], pending: [] })
      const queued = yield* comfy("QueuePrompt", { workflow: workflow("Waits") })
      const [next] = yield* Queue.takeN(queues, 1)
      assert.deepStrictEqual(next, { running: [], pending: [queued] })
    }).pipe(Effect.scoped)
  )

  it.effect("reads the queue while its socket is down, until ComfyUI has not answered for 30 seconds", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const fake = yield* FakeComfy.Fake
      const network = yield* Network.cuttable
      const queues = yield* inBackground(network.comfy("QueueStatus"))
      assert.deepStrictEqual(yield* Queue.take(queues), { running: [], pending: [] })
      yield* network.reach({ http: Network.passes, sockets: false })
      yield* fake.dropSockets
      const queued = yield* comfy("QueuePrompt", { workflow: workflow("Waits") })
      yield* TestClock.adjust("5 seconds")
      assert.deepStrictEqual(yield* Queue.take(queues), { running: [], pending: [queued] })
      yield* network.reach(Network.down)
      yield* TestClock.adjust("30 seconds")
      assert.deepStrictEqual(
        yield* Effect.flip(Queue.collect(queues)),
        new ComfyError.ComfyRequestError({ reason: new ComfyError.ComfyUnreachable({}) })
      )
    }).pipe(Effect.scoped)
  )
})

const remote = (token: typeof FakeComfy.token | undefined) =>
  Layer.build(Layer.unwrap(Effect.map(FakeComfy.hostUrl, (url) => ComfyClient.layerRemote({ url, token })))).pipe(
    Effect.map((context) => Context.get(context, ComfyClient.ComfyClient))
  )

// Two procedures as 0.0.4 has them: its `Events` knows only these cases.
const known = ComfyEvents.ServerEvent.cases
const RpcsOf004 = RpcGroup.make(
  ComfyRpcs.GetSystemStats,
  Rpc.make("Events", {
    payload: ComfyRpcs.Events.payloadSchema,
    success: Schema.Union([
      known.Connected,
      known.Status,
      known.ExecutionStart,
      known.ExecutionCached,
      known.Executing,
      known.Progress,
      known.ProgressState,
      known.Preview,
      known.Executed,
      known.ExecutionSuccess,
      known.ExecutionError,
      known.ExecutionBlocked,
      known.ExecutionInterrupted,
      known.Logs
    ]),
    error: ComfyError.ComfyRequestError,
    stream: true
  })
)

// `remote`, built as if no `HttpClient` were provided.
const remoteWithoutHttpClient = (token: typeof FakeComfy.token | undefined) =>
  Effect.updateContext(
    remote(token),
    (
      context: Context.Context<
        HttpClient.HttpClient | HttpServer.HttpServer | Scope.Scope | Socket.WebSocketConstructor
      >
    ) => Context.omit(HttpClient.HttpClient)(context)
  )

// A client of the host at `url` whose RPC sockets the test can close, as when
// the network between them drops. It connects again for the calls after.
const remoteToCut = (url: string, hooks?: RpcClient.ConnectionHooks["Service"]) =>
  Effect.gen(function* () {
    const webSocket = yield* Socket.WebSocketConstructor
    const sockets = MutableRef.make<ReadonlyArray<Socket.WebSocketLike>>([])
    const context = yield* Layer.build(
      ComfyClient.layerRemote({ url, token: FakeComfy.token }).pipe(
        Layer.provide(hooks === undefined ? Layer.empty : Layer.succeed(RpcClient.ConnectionHooks, hooks)),
        Layer.provide(
          Layer.succeed(Socket.WebSocketConstructor, (address, options) => {
            const socket = webSocket(address, options)
            MutableRef.update(sockets, (all) => [...all, socket])
            return socket
          })
        )
      )
    )
    return {
      comfy: Context.get(context, ComfyClient.ComfyClient),
      cut: Effect.sync(() => {
        for (const socket of MutableRef.get(sockets)) {
          socket.close(4000, "cut")
        }
      })
    }
  })

// A client of ComfyUI in this process, beside the host.
const directClient = Effect.gen(function* () {
  const { baseUrl } = yield* ComfyConnection.ComfyConnection
  return Context.get(yield* Layer.build(ComfyClient.layer({ baseUrl })), ComfyClient.ComfyClient)
})

// A client over HTTP of a host with `protocol: "http"` calling ComfyUI through `connection`.
const remoteHttp = <E, R>(connection: Layer.Layer<ComfyConnection.ComfyConnection, E, R>) =>
  Effect.gen(function* () {
    const host = yield* Layer.build(hostThrough(connection, { protocol: "http" }))
    const url = String.replace(yield* Effect.provide(FakeComfy.hostUrl, host), /^ws/, "http")
    const context = yield* Layer.build(ComfyClient.layerRemoteHttp({ url, token: FakeComfy.token }))
    return Context.get(context, ComfyClient.ComfyClient)
  })

layer(FakeComfyNode, { buildPerTest: true })("ComfyHost", (it) => {
  it.effect("serves the procedures and streams to a remote client with the token", () =>
    Effect.gen(function* () {
      const comfy = yield* remote(FakeComfy.token)
      const stats = yield* comfy("GetSystemStats")
      assert.strictEqual(stats.system.os, "posix")
      const events = yield* Stream.runCollect(comfy("Run", { workflow: workflow("KSampler"), previews: true }))
      const preview = Array.findFirst(events, (event) => ComfySchema.RunEvent.guards.Preview(event))
      assert.isTrue(Option.isSome(preview))
      if (Option.isSome(preview)) {
        assert.deepStrictEqual(preview.value.image, FakeComfy.previewBytes)
      }
      assert.strictEqual(tags(events).at(-1), "Succeeded")
    }).pipe(Effect.scoped)
  )

  it.effect("refuses calls without the token", () =>
    Effect.gen(function* () {
      const comfy = yield* remote(undefined)
      const exit = yield* Effect.exit(comfy("GetSystemStats"))
      assert.isTrue(Exit.isFailure(exit))
      const error = yield* Effect.flip(comfy("GetSystemStats"))
      assert.deepStrictEqual(
        error,
        new ComfyError.ComfyRequestError({
          reason: new ComfyError.ErrorStatus({ status: 401, message: "The ComfyUI host refused the token" })
        })
      )
    }).pipe(Effect.scoped)
  )

  it.effect("hands a stream over as a queue when asked, its errors mapped as a stream's are", () =>
    Effect.gen(function* () {
      const comfy = yield* remote(FakeComfy.token)
      const events = yield* comfy("Run", { workflow: workflow("KSampler") }, { asQueue: true })
      assert.strictEqual(tags(yield* Queue.collect(events)).at(-1), "Succeeded")
      const refused = yield* (yield* remote(undefined))("QueueStatus", undefined, { asQueue: true })
      assert.deepStrictEqual(
        yield* Effect.flip(Queue.collect(refused)),
        new ComfyError.ComfyRequestError({
          reason: new ComfyError.ErrorStatus({ status: 401, message: "The ComfyUI host refused the token" })
        })
      )
    }).pipe(Effect.scoped)
  )

  it.effect("refuses a wrong token without repeating it in the error", () =>
    Effect.gen(function* () {
      const wrong = "wrong-token-7f3a91"
      const comfy = yield* remote(Redacted.make(wrong))
      const error = yield* Effect.flip(comfy("GetSystemStats"))
      assert.instanceOf(error.reason, ComfyError.ErrorStatus)
      assert.strictEqual(error.status, 401)
      for (const text of [error.message, Formatter.format(error), Cause.pretty(Cause.fail(error))]) {
        assert.isFalse(String.includes(text, wrong), text)
      }
    }).pipe(Effect.scoped)
  )

  it.effect("cannot tell a refused token from a host that is down without an HttpClient", () =>
    Effect.gen(function* () {
      const unreachable = new ComfyError.ComfyRequestError({ reason: new ComfyError.ComfyUnreachable({}) })
      for (const token of [undefined, Redacted.make("wrong")]) {
        const comfy = yield* remoteWithoutHttpClient(token)
        assert.deepStrictEqual(yield* Effect.flip(comfy("GetSystemStats")), unreachable)
      }
    }).pipe(Effect.scoped)
  )

  it.effect("asks the host why its socket failed to open at most once every five seconds", () =>
    Effect.gen(function* () {
      const tries = MutableRef.make(0)
      const asked = MutableRef.make(0)
      const context = yield* Layer.build(
        ComfyClient.layerRemote({ url: "ws://host.invalid/rpc" }).pipe(
          Layer.provide([
            Layer.succeed(Socket.WebSocketConstructor, () => {
              MutableRef.increment(tries)
              return Network.refusedSocket
            }),
            Layer.succeed(
              HttpClient.HttpClient,
              HttpClient.make((request) =>
                Effect.sync(() => {
                  MutableRef.increment(asked)
                  return HttpClientResponse.fromWeb(request, new Response(null, { status: 401 }))
                })
              )
            )
          ])
        )
      )
      const comfy = Context.get(context, ComfyClient.ComfyClient)
      const refused = new ComfyError.ComfyRequestError({
        reason: new ComfyError.ErrorStatus({ status: 401, message: "The ComfyUI host refused the token" })
      })
      // The client opens its socket as it starts, and tries again and again.
      for (let second = 0; second < 4; second++) {
        yield* TestClock.adjust("1 second")
      }
      assert.isAbove(MutableRef.get(tries), 3)
      assert.strictEqual(MutableRef.get(asked), 1)
      assert.deepStrictEqual(yield* Effect.flip(comfy("GetSystemStats")), refused)
      for (let second = 0; second < 4; second++) {
        yield* TestClock.adjust("1 second")
      }
      assert.strictEqual(MutableRef.get(asked), 2)
      assert.deepStrictEqual(yield* Effect.flip(comfy("GetSystemStats")), refused)
    }).pipe(Effect.scoped)
  )

  it.effect("asks why a socket failed at the socket's own URL, following no redirect", () =>
    Effect.gen(function* () {
      const asked: Array<{ readonly url: string; readonly init: globalThis.RequestInit | undefined }> = []
      // The app's client follows redirects itself, and its `/rpc` sends it to
      // a path that answers 401: that is not the host refusing the socket.
      const redirecting = HttpClient.make((request, url, _signal, fiber) =>
        Effect.sync(() => {
          asked.push({ url: url.href, init: Context.getOrUndefined(fiber.context, FetchHttpClient.RequestInit) })
          return HttpClientResponse.fromWeb(
            request,
            url.pathname === "/rpc"
              ? new Response(null, { status: 302, headers: { location: "/elsewhere" } })
              : new Response(null, { status: 401 })
          )
        })
      )
      const context = yield* Layer.build(
        ComfyClient.layerRemote({ url: "WS://host.invalid/rpc" }).pipe(
          Layer.provide([
            Layer.succeed(Socket.WebSocketConstructor, () => Network.refusedSocket),
            Layer.succeed(HttpClient.HttpClient, HttpClient.followRedirects(redirecting)),
            Layer.succeed(FetchHttpClient.RequestInit, { credentials: "include" })
          ])
        )
      )
      const comfy = Context.get(context, ComfyClient.ComfyClient)
      // The client opens its socket as it starts.
      yield* TestClock.adjust("1 second")
      assert.deepStrictEqual(
        yield* Effect.flip(comfy("GetSystemStats")),
        new ComfyError.ComfyRequestError({ reason: new ComfyError.ComfyUnreachable({}) })
      )
      // An upper-case scheme is still a WebSocket's, asked over HTTP.
      assert.deepStrictEqual(Array.map(asked, (entry) => entry.url).slice(0, 2), [
        "http://host.invalid/rpc",
        "http://host.invalid/elsewhere"
      ])
      // `fetch` is told not to follow one, keeping the app's own options.
      assert.deepStrictEqual(asked[0]?.init, { credentials: "include", redirect: "manual" })
    }).pipe(Effect.scoped)
  )

  it.effect("tells a refused Origin from a refused token, over HTTP and over the WebSocket", () =>
    Effect.gen(function* () {
      const connection = yield* ComfyConnection.ComfyConnection
      const origin = { origin: "https://elsewhere.example" }
      const refused = new ComfyError.ComfyRequestError({
        reason: new ComfyError.ErrorStatus({
          status: 403,
          message: "The ComfyUI host refused the request's Origin, or a proxy in front of it refused the request"
        })
      })
      const httpHost = yield* Layer.build(
        hostThrough(Layer.succeed(ComfyConnection.ComfyConnection, connection), { protocol: "http" })
      )
      const httpUrl = String.replace(yield* Effect.provide(FakeComfy.hostUrl, httpHost), /^ws/, "http")
      const overHttp = yield* Layer.build(
        ComfyClient.layerRemoteHttp({ url: httpUrl, token: FakeComfy.token, headers: origin })
      )
      assert.deepStrictEqual(
        yield* Effect.flip(Context.get(overHttp, ComfyClient.ComfyClient)("GetSystemStats")),
        refused
      )
      const overSocket = yield* Layer.build(
        ComfyClient.layerRemote({ url: yield* FakeComfy.hostUrl, token: FakeComfy.token, headers: origin })
      )
      assert.deepStrictEqual(
        yield* Effect.flip(Context.get(overSocket, ComfyClient.ComfyClient)("GetSystemStats")),
        refused
      )
    }).pipe(Effect.scoped)
  )

  it.effect("fails a call with ComfyUnreachable when no host answers, and a stream too", () =>
    Effect.gen(function* () {
      const context = yield* Layer.build(ComfyClient.layerRemote({ url: "ws://127.0.0.1:1/rpc" }))
      const comfy = Context.get(context, ComfyClient.ComfyClient)
      const unreachable = new ComfyError.ComfyRequestError({ reason: new ComfyError.ComfyUnreachable({}) })
      assert.deepStrictEqual(yield* Effect.flip(comfy("GetSystemStats")), unreachable)
      assert.deepStrictEqual(yield* Effect.flip(Stream.runDrain(comfy("QueueStatus"))), unreachable)
    }).pipe(Effect.scoped)
  )

  it.effect("keeps ComfyUI's error text in process but does not pass it through the host", () =>
    Effect.gen(function* () {
      const { baseUrl } = yield* ComfyConnection.ComfyConnection
      const direct = Context.get(yield* Layer.build(ComfyClient.layer({ baseUrl })), ComfyClient.ComfyClient)
      const missing = {
        source: ComfySchema.TemplateSource.cases.Gallery.make({ name: ComfySchema.GalleryName.make("nope") })
      }
      const local = expectError(ComfyError.ComfyRequestError, yield* Effect.flip(direct("DescribeTemplate", missing)))
      assert.strictEqual(local.body, "{}")
      const hosted = yield* remote(FakeComfy.token)
      const error = expectError(ComfyError.ComfyRequestError, yield* Effect.flip(hosted("DescribeTemplate", missing)))
      assert.strictEqual(error.status, 404)
      assert.isUndefined(error.body)
    }).pipe(Effect.scoped)
  )

  it.effect("ends the Events of a 0.0.4 client at the first event it does not know, and none of its other calls", () =>
    Effect.gen(function* () {
      const protocol = yield* Layer.build(
        socketProtocolLayer({ url: yield* FakeComfy.hostUrl, token: FakeComfy.token })
      )
      const old = yield* Effect.provide(RpcClient.make(RpcsOf004, { flatten: true }), protocol)
      const seen = yield* Ref.make<ReadonlyArray<ComfyEvents.ServerEvent>>([])
      const exit = yield* Effect.exit(
        Stream.runForEach(old("Events", {}), (event) => Ref.update(seen, (events) => Array.append(events, event)))
      )
      // `FeatureFlags` comes next.
      assert.deepStrictEqual(yield* Ref.get(seen), [known.Connected.make({}), known.Status.make({ queueRemaining: 0 })])
      assert.isTrue(Exit.hasDies(exit))
      yield* old("GetSystemStats", undefined)
    }).pipe(Effect.scoped)
  )

  it.effect("gives each caller of a host the events and the text of the others' prompts", () =>
    Effect.gen(function* () {
      const fake = yield* FakeComfy.Fake
      const promptId = ComfySchema.PromptId.make("0567f599-f1a1-44ea-908c-6ceae6fa08b1")
      const { ChatOutput, ExecutionStart, ProgressText } = ComfyEvents.ServerEvent.cases
      const listener = yield* remote(FakeComfy.token)
      const listening = yield* Deferred.make<void>()
      const heard = yield* listener("Events", {}).pipe(
        Stream.tap(() => Deferred.succeed(listening, undefined)),
        Stream.takeUntil((event) => ComfyEvents.ServerEvent.guards.ChatOutput(event)),
        Stream.runCollect,
        Effect.forkScoped
      )
      yield* Deferred.await(listening)

      const runner = yield* remote(FakeComfy.token)
      yield* Stream.runDrain(runner("Run", { workflow: workflow("KSampler"), promptId }))
      yield* fake.sendProgressText("9", "Dear Alice,", promptId)
      const message = { kind: "assistant", text: "Dear Alice, no.", replacements: [] } as const
      yield* fake.send("chat.output", {
        ...message,
        prompt_id: promptId,
        node_id: "9",
        message_id: "m1",
        media_tags: []
      })

      const events = yield* Fiber.join(heard)
      assert.deepInclude(events, ExecutionStart.make({ promptId }))
      assert.deepInclude(events, ProgressText.make({ promptId, nodeId: "9", text: "Dear Alice," }))
      assert.deepInclude(
        events,
        ChatOutput.make({ promptId, nodeId: "9", message: { ...message, messageId: "m1", mediaTags: [] } })
      )
    }).pipe(Effect.scoped)
  )

  it.effect("keeps a traceback a custom node sends in process but drops it through the host", () =>
    Effect.gen(function* () {
      const fake = yield* FakeComfy.Fake
      const { baseUrl } = yield* ComfyConnection.ComfyConnection
      const traceback = ['  File "/home/alice/ComfyUI/custom_nodes/x.py", line 3, in run\n']
      const sent = { node: "3", error: "boom", traceback, causes: [{ kind: "lookup", traceback }] }
      // What a client's `Events` gives of the message.
      const received = <E, R>(clientLayer: Layer.Layer<ComfyClient.ComfyClient, E, R>) =>
        Effect.gen(function* () {
          const comfy = Context.get(yield* Layer.build(clientLayer), ComfyClient.ComfyClient)
          const others = Stream.filter(comfy("Events", {}), (event) => ComfyEvents.ServerEvent.guards.Other(event))
          return yield* Effect.raceFirst(
            Stream.runHead(others),
            Effect.andThen(
              Effect.repeat(fake.send("x.failed", sent), Schedule.spaced("20 millis")).pipe(TestClock.withLive),
              Effect.never
            )
          )
        })
      const { Other } = ComfyEvents.ServerEvent.cases
      assert.deepStrictEqual(
        yield* received(ComfyClient.layer({ baseUrl })),
        Option.some(Other.make({ type: "x.failed", data: sent }))
      )
      assert.deepStrictEqual(
        yield* received(ComfyClient.layerRemote({ url: yield* FakeComfy.hostUrl, token: FakeComfy.token })),
        Option.some(Other.make({ type: "x.failed", data: { node: "3", error: "boom", causes: [{ kind: "lookup" }] } }))
      )
    }).pipe(Effect.scoped)
  )

  it.effect("keeps validation tracebacks in process but drops them through the host", () =>
    Effect.gen(function* () {
      const { baseUrl } = yield* ComfyConnection.ComfyConnection
      const http = yield* HttpClient.HttpClient
      const traceback = ['  File "/srv/comfyui/nodes.py", line 42, in validate\n']
      // As ComfyUI sends it, with a traceback where ComfyUI puts one, and one
      // a custom node might put under a key of its own.
      const tracedErrors = {
        "4": {
          errors: [
            {
              type: "exception_during_inner_validation",
              message: "Exception when validating inner node",
              details: "ckpt_name: invalid",
              extra_info: {
                input_name: "ckpt_name",
                exception_type: "ValueError",
                traceback,
                linked_node: ["2", 0],
                cause: { kind: "lookup", traceback }
              }
            }
          ],
          dependent_outputs: ["9"],
          class_type: "CheckpointLoaderSimple"
        }
      }
      const tracedReport: ComfySchema.NodeErrors = {
        "4": {
          classType: "CheckpointLoaderSimple",
          dependentOutputs: ["9"],
          errors: [
            {
              type: "exception_during_inner_validation",
              message: "Exception when validating inner node",
              details: "ckpt_name: invalid",
              extraInfo: {
                inputName: "ckpt_name",
                exceptionType: "ValueError",
                traceback,
                linked_node: ["2", 0],
                cause: { kind: "lookup", traceback }
              }
            }
          ]
        }
      }
      const strippedReport: ComfySchema.NodeErrors = {
        "4": {
          classType: "CheckpointLoaderSimple",
          dependentOutputs: ["9"],
          errors: [
            {
              type: "exception_during_inner_validation",
              message: "Exception when validating inner node",
              details: "ckpt_name: invalid",
              extraInfo: {
                inputName: "ckpt_name",
                exceptionType: "ValueError",
                linked_node: ["2", 0],
                cause: { kind: "lookup" }
              }
            }
          ]
        }
      }
      const Accepted = Schema.Struct({ prompt_id: Schema.String, number: Schema.Finite })
      const withTracebacks = HttpClient.make((request) =>
        Effect.gen(function* () {
          if (request.method !== "POST" || new URL(request.url).pathname !== "/api/prompt") {
            return yield* http.execute(request)
          }
          const body = request.body instanceof HttpBody.Uint8Array ? new TextDecoder().decode(request.body.body) : ""
          if (String.includes(body, "TracedReject")) {
            return HttpClientResponse.fromWeb(
              request,
              Response.json(
                {
                  error: {
                    type: "prompt_outputs_failed_validation",
                    message: "Prompt outputs failed validation",
                    details: null,
                    extra_info: { exception_type: "ValueError", traceback }
                  },
                  node_errors: tracedErrors
                },
                { status: 400 }
              )
            )
          }
          const response = yield* http.execute(request)
          const accepted = yield* HttpClientResponse.schemaBodyJson(Accepted)(response).pipe(Effect.orDie)
          return HttpClientResponse.fromWeb(request, Response.json({ ...accepted, node_errors: tracedErrors }))
        })
      )
      const direct = Context.get(
        yield* Layer.build(
          ComfyClient.layer({ baseUrl }).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, withTracebacks)))
        ),
        ComfyClient.ComfyClient
      )
      const host = yield* Layer.build(
        hostThrough(
          ComfyConnection.layer({ baseUrl }).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, withTracebacks)))
        )
      )
      const hosted = (yield* remoteToCut(yield* Effect.provide(FakeComfy.hostUrl, host))).comfy

      // 400 PromptValidationError (also covers `details: null` decoding as undefined).
      const localRejected = expectError(
        ComfyError.PromptValidationError,
        yield* Effect.flip(direct("QueuePrompt", { workflow: workflow("TracedReject") }))
      )
      assert.isUndefined(localRejected.details)
      assert.deepStrictEqual(localRejected.extraInfo, { exceptionType: "ValueError", traceback })
      assert.deepStrictEqual(localRejected.nodeErrors, tracedReport)
      const hostedRejected = expectError(
        ComfyError.PromptValidationError,
        yield* Effect.flip(hosted("QueuePrompt", { workflow: workflow("TracedReject") }))
      )
      assert.isUndefined(hostedRejected.details)
      assert.deepStrictEqual(hostedRejected.extraInfo, { exceptionType: "ValueError" })
      assert.deepStrictEqual(hostedRejected.nodeErrors, strippedReport)

      // 200 partial-output Queued from QueuePrompt.
      const localQueued = yield* direct("QueuePrompt", { workflow: workflow("Waits") })
      assert.deepStrictEqual(localQueued.nodeErrors, tracedReport)
      const hostedQueued = yield* hosted("QueuePrompt", { workflow: workflow("Waits") })
      assert.deepStrictEqual(hostedQueued.nodeErrors, strippedReport)

      // 200 partial-output RunEvent.Queued from Run.
      const [localFirst] = yield* Stream.runCollect(Stream.take(direct("Run", { workflow: workflow("KSampler") }), 1))
      assert.deepStrictEqual(
        ComfySchema.RunEvent.guards.Queued(localFirst) ? localFirst.nodeErrors : undefined,
        tracedReport
      )
      const [hostedFirst] = yield* Stream.runCollect(Stream.take(hosted("Run", { workflow: workflow("KSampler") }), 1))
      assert.deepStrictEqual(
        ComfySchema.RunEvent.guards.Queued(hostedFirst) ? hostedFirst.nodeErrors : undefined,
        strippedReport
      )
    }).pipe(Effect.scoped)
  )

  it.effect("ComfyClient.layer calls ComfyUI directly", () =>
    Effect.gen(function* () {
      const { baseUrl } = yield* ComfyConnection.ComfyConnection
      const context = yield* Layer.build(ComfyClient.layer({ baseUrl }))
      const comfy = Context.get(context, ComfyClient.ComfyClient)
      assert.deepStrictEqual(yield* comfy("ListEmbeddings"), ["easynegative"])
    }).pipe(Effect.scoped)
  )

  it.effect("leaves the prompt of a run whose caller's socket drops, for a run with its id to follow", () =>
    Effect.gen(function* () {
      const { release } = yield* FakeComfy.Fake
      const promptId = promptIdOf("5a0c7e9e-2d41-4f8b-9c3e-7b1d2f6a8e01")
      const first = yield* remoteToCut(yield* FakeComfy.hostUrl)
      const events = yield* inBackground(first.comfy("Run", { workflow: workflow("Busy"), promptId }))
      yield* Effect.repeat(Queue.take(events), { until: (event) => ComfySchema.RunEvent.guards.Started(event) })
      yield* first.cut
      assert.deepStrictEqual(
        yield* Effect.flip(Queue.collect(events)),
        new ComfyError.ComfyRequestError({ reason: new ComfyError.ComfyUnreachable({}) })
      )
      const comfy = yield* remote(FakeComfy.token)
      const retry = yield* inBackground(comfy("Run", { workflow: workflow("Busy"), promptId }))
      const following = yield* Queue.take(retry)
      yield* release
      const rest = yield* Queue.collect(retry)
      assert.deepStrictEqual(tags([following, ...rest]).at(-1), "Succeeded")
      assert.deepStrictEqual(yield* postedIds, [promptId])
      assert.deepStrictEqual(yield* posted("/interrupt"), [])
    }).pipe(Effect.scoped)
  )

  it.effect("leaves the prompt of a run whose host goes silent, for a run with its id to follow", () =>
    Effect.gen(function* () {
      const { release } = yield* FakeComfy.Fake
      const promptId = promptIdOf("5a0c7e9e-2d41-4f8b-9c3e-7b1d2f6a8e03")
      const network = yield* cuttableSockets
      const opened = yield* Queue.unbounded<string>()
      const { comfy } = yield* Effect.provideService(
        remoteToCut(yield* FakeComfy.hostUrl, {
          onConnect: Queue.offer(opened, "opened"),
          onDisconnect: Effect.void
        }),
        Socket.WebSocketConstructor,
        network.constructor
      )
      yield* Queue.take(opened)
      const events = yield* inBackground(comfy("Run", { workflow: workflow("Busy"), promptId }))
      yield* Effect.repeat(Queue.take(events), { until: (event) => ComfySchema.RunEvent.guards.Started(event) })
      yield* network.cutOff
      const lost = yield* Effect.forkChild(Effect.flip(Queue.collect(events)))
      yield* TestClock.adjust("35 seconds")
      assert.deepStrictEqual(
        yield* Fiber.join(lost),
        new ComfyError.ComfyRequestError({ reason: new ComfyError.ComfyUnreachable({}) })
      )
      // The client opens another socket by itself.
      yield* TestClock.adjust("1 second")
      yield* Queue.take(opened)
      const retry = yield* inBackground(comfy("Run", { workflow: workflow("Busy"), promptId }))
      const following = yield* Queue.take(retry)
      yield* release
      const rest = yield* Queue.collect(retry)
      assert.deepStrictEqual(tags([following, ...rest]).at(-1), "Succeeded")
      assert.deepStrictEqual(yield* postedIds, [promptId])
      assert.deepStrictEqual(yield* posted("/interrupt"), [])
    }).pipe(Effect.scoped)
  )

  it.effect("cancels the prompt of a run its caller stops, though the caller has its id", () =>
    Effect.gen(function* () {
      const promptId = promptIdOf("5a0c7e9e-2d41-4f8b-9c3e-7b1d2f6a8e02")
      const comfy = yield* remote(FakeComfy.token)
      yield* Stream.runDrain(
        Stream.takeUntil(comfy("Run", { workflow: workflow("Busy"), promptId }), (event) =>
          ComfySchema.RunEvent.guards.Started(event)
        )
      )
      const watched = yield* Effect.flip(Stream.runDrain((yield* directClient)("WatchPrompt", { promptId })))
      assert.deepStrictEqual(watched, new ComfyError.RunInterrupted({ promptId, nodeId: "3" }))
    }).pipe(Effect.scoped)
  )

  it.effect("keeps a call that dies from ending the caller's other calls", () =>
    Effect.gen(function* () {
      const { baseUrl } = yield* ComfyConnection.ComfyConnection
      const http = yield* HttpClient.HttpClient
      const host = yield* Layer.build(
        hostThrough(
          ComfyConnection.layer({ baseUrl }).pipe(
            Layer.provide(
              Layer.succeed(
                HttpClient.HttpClient,
                Network.routed(http, () => embeddingsDie)
              )
            )
          )
        )
      )
      const caller = yield* remoteToCut(yield* Effect.provide(FakeComfy.hostUrl, host))
      const queues = yield* inBackground(caller.comfy("QueueStatus"))
      assert.deepStrictEqual(yield* Queue.take(queues), { running: [], pending: [] })
      const exit = yield* Effect.exit(caller.comfy("ListEmbeddings"))
      assert.deepStrictEqual(Exit.findDefect(exit), Result.succeed("Internal error"))
      const queued = yield* caller.comfy("QueuePrompt", { workflow: workflow("Waits") })
      assert.deepStrictEqual(yield* Queue.take(queues), { running: [], pending: [queued] })
    }).pipe(Effect.scoped)
  )

  it.effect("runs RpcClient's connection hooks as a remote client's socket to the host connects and drops", () =>
    Effect.gen(function* () {
      const calls = yield* Queue.unbounded<string>()
      const caller = yield* remoteToCut(yield* FakeComfy.hostUrl, {
        onConnect: Queue.offer(calls, "connect"),
        onDisconnect: Queue.offer(calls, "disconnect")
      })
      yield* caller.comfy("GetSystemStats")
      assert.strictEqual(yield* Queue.take(calls), "connect")
      yield* caller.cut
      assert.strictEqual(yield* Queue.take(calls), "disconnect")
    }).pipe(Effect.scoped)
  )

  it.effect("cancels the prompt of a run whose caller's socket drops before the caller has its id", () =>
    Effect.gen(function* () {
      const { baseUrl } = yield* ComfyConnection.ComfyConnection
      const http = yield* HttpClient.HttpClient
      const reached = yield* Deferred.make<void>()
      // ComfyUI queues the prompt, but the host never gets the answer.
      const holdsQueued = Network.routed(
        http,
        () =>
          ({ method, path }) =>
            method === "POST" && path === "/api/prompt"
              ? Network.answersAfter(Effect.andThen(Deferred.succeed(reached, undefined), Effect.never))
              : Network.passes
      )
      const host = yield* Layer.build(
        hostThrough(
          ComfyConnection.layer({ baseUrl }).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, holdsQueued)))
        )
      )
      const caller = yield* remoteToCut(yield* Effect.provide(FakeComfy.hostUrl, host))
      const events = yield* inBackground(caller.comfy("Run", { workflow: workflow("Busy") }))
      yield* Deferred.await(reached)
      yield* caller.cut
      assert.isTrue(Exit.isFailure(yield* Effect.exit(Queue.collect(events))))
      const [promptId] = yield* postedIds
      assert.isDefined(promptId)
      if (promptId !== undefined) {
        const watched = yield* Effect.flip(Stream.runDrain((yield* directClient)("WatchPrompt", { promptId })))
        assert.deepStrictEqual(watched, new ComfyError.RunInterrupted({ promptId, nodeId: "3" }))
      }
    }).pipe(Effect.scoped)
  )
  it.effect("leaves the prompt of a run with its id over HTTP when the caller stops it", () =>
    Effect.gen(function* () {
      const { release } = yield* FakeComfy.Fake
      const connection = yield* ComfyConnection.ComfyConnection
      const promptId = promptIdOf("5a0c7e9e-2d41-4f8b-9c3e-7b1d2f6a8e03")
      const comfy = yield* remoteHttp(Layer.succeed(ComfyConnection.ComfyConnection, connection))
      yield* Stream.runDrain(
        Stream.takeUntil(comfy("Run", { workflow: workflow("Busy"), promptId }), (event) =>
          ComfySchema.RunEvent.guards.Started(event)
        )
      )
      const retry = yield* inBackground(comfy("Run", { workflow: workflow("Busy"), promptId }))
      const following = yield* Queue.take(retry)
      yield* release
      const rest = yield* Queue.collect(retry)
      assert.deepStrictEqual(tags([following, ...rest]).at(-1), "Succeeded")
      assert.deepStrictEqual(yield* postedIds, [promptId])
      assert.deepStrictEqual(yield* posted("/interrupt"), [])
    }).pipe(Effect.scoped)
  )

  it.effect("cancels the prompt of a run over HTTP that the caller stops before it has the id", () =>
    Effect.gen(function* () {
      const { baseUrl } = yield* ComfyConnection.ComfyConnection
      const http = yield* HttpClient.HttpClient
      const reached = yield* Deferred.make<void>()
      // ComfyUI queues the prompt, but the host never gets the answer.
      const holdsQueued = Network.routed(
        http,
        () =>
          ({ method, path }) =>
            method === "POST" && path === "/api/prompt"
              ? Network.answersAfter(Effect.andThen(Deferred.succeed(reached, undefined), Effect.never))
              : Network.passes
      )
      const comfy = yield* remoteHttp(
        ComfyConnection.layer({ baseUrl }).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, holdsQueued)))
      )
      const running = yield* Effect.forkScoped(Stream.runDrain(comfy("Run", { workflow: workflow("Busy") })))
      yield* Deferred.await(reached)
      yield* Fiber.interrupt(running)
      const [promptId] = yield* postedIds
      assert.isDefined(promptId)
      if (promptId !== undefined) {
        const watched = yield* Effect.flip(Stream.runDrain((yield* directClient)("WatchPrompt", { promptId })))
        assert.deepStrictEqual(watched, new ComfyError.RunInterrupted({ promptId, nodeId: "3" }))
      }
    }).pipe(Effect.scoped)
  )
})

// An image's mode and samples; none when it is not a PNG the fake reads.
const samplesOf = (bytes: Uint8Array) =>
  Effect.map(Png.decode(bytes), (image) => Option.map(image, (decoded) => [decoded.mode, [...decoded.samples]]))

layer(Env, { buildPerTest: true })("Prompt options, images, masks, jobs, history v2, node search", (it) => {
  it.effect("forwards outputs, queueNumber, extraData and workflowMetadata on QueuePrompt, Run and RunTemplate", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const PromptBody = Schema.Struct({
        number: Schema.optional(Schema.Finite),
        partial_execution_targets: Schema.optional(Schema.Array(Schema.String)),
        extra_data: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
        workflow_metadata: Schema.optional(Schema.Record(Schema.String, Schema.String))
      })
      const decodePromptBody = Schema.decodeUnknownEffect(PromptBody)

      yield* ComfySchema.outputsOf(
        comfy("Run", {
          workflow: workflow("KSampler"),
          outputs: ["9"],
          queueNumber: -1,
          extraData: { run_tag: "r-1" }
        })
      )
      yield* ComfySchema.outputsOf(
        comfy("RunTemplate", {
          source: ComfySchema.TemplateSource.cases.Inline.make({ workflow: txt2img }),
          queueNumber: 42,
          extraData: { tpl_tag: "tpl-1" },
          workflowMetadata: { name: "txt2img" }
        })
      )
      yield* comfy("QueuePrompt", {
        workflow: workflow("Waits"),
        outputs: ["9"],
        queueNumber: 7,
        extraData: { trace_id: "t-1", extra_pnginfo: { workflow: { title: "demo" } } },
        workflowMetadata: { tag: "v1", title: "demo" }
      })

      const bodies = yield* Effect.forEach(yield* posted("/prompt"), (body) => Effect.orDie(decodePromptBody(body)))
      assert.strictEqual(bodies.length, 3)
      assert.strictEqual(bodies[0]?.number, -1)
      assert.deepStrictEqual(bodies[0]?.partial_execution_targets, ["9"])
      assert.deepStrictEqual(bodies[0]?.extra_data, { run_tag: "r-1" })
      assert.strictEqual(bodies[1]?.number, 42)
      assert.deepStrictEqual(bodies[1]?.extra_data, { tpl_tag: "tpl-1" })
      assert.deepStrictEqual(bodies[1]?.workflow_metadata, { name: "txt2img" })
      assert.strictEqual(bodies[2]?.number, 7)
      assert.deepStrictEqual(bodies[2]?.partial_execution_targets, ["9"])
      assert.deepStrictEqual(bodies[2]?.extra_data, {
        trace_id: "t-1",
        extra_pnginfo: { workflow: { title: "demo" } }
      })
      assert.deepStrictEqual(bodies[2]?.workflow_metadata, { tag: "v1", title: "demo" })
    }).pipe(Effect.scoped)
  )

  it.effect("fetches one channel via GetImage and uploads masks via UploadMask", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const full = yield* comfy("GetImage", FakeComfy.outputImage)
      assert.isTrue(Bytes.Equivalence(full, FakeComfy.imageBytes))

      const colors = yield* comfy("GetImage", { ...FakeComfy.outputImage, channel: "rgb" })
      assert.deepStrictEqual(
        yield* samplesOf(colors),
        Option.some(["RGB", [255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255]])
      )
      const alpha = yield* comfy("GetImage", { ...FakeComfy.outputImage, channel: "a" })
      assert.deepStrictEqual(
        yield* samplesOf(alpha),
        Option.some(["RGBA", [0, 0, 0, 255, 0, 0, 0, 128, 0, 0, 0, 0, 0, 0, 0, 255]])
      )

      // ComfyUI keeps the original's colors and takes the mask's alpha:
      // an RGB mask has none, so the result is opaque.
      const original = yield* comfy("UploadImage", {
        image: FakeComfy.imageBytes,
        filename: "subject.png",
        subfolder: "edits"
      })
      const opaqueMask = yield* Png.encode({
        width: 2,
        height: 2,
        mode: "RGB",
        samples: new Uint8Array(12),
        text: []
      })
      const mask = yield* comfy("UploadMask", {
        image: opaqueMask,
        filename: "subject-mask.png",
        originalRef: original,
        subfolder: "edits",
        type: "input",
        overwrite: true
      })
      assert.deepStrictEqual(mask, { filename: "subject-mask.png", subfolder: "edits", type: "input" })
      assert.deepStrictEqual(
        yield* samplesOf(yield* comfy("GetImage", mask)),
        Option.some(["RGBA", [255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255]])
      )

      // An original ComfyUI does not have: it still answers with the
      // mask's reference, but writes nothing there.
      const orphan = yield* comfy("UploadMask", {
        image: opaqueMask,
        filename: "orphan-mask.png",
        originalRef: { filename: "does-not-exist.png", subfolder: "", type: "input" }
      })
      assert.deepStrictEqual(orphan, { filename: "orphan-mask.png", subfolder: "", type: "input" })
      const missing = yield* Effect.flip(comfy("GetImage", orphan))
      assert.strictEqual(expectError(ComfyError.ComfyRequestError, missing).status, 404)
    }).pipe(Effect.scoped)
  )

  it.effect("queries ListJobs, GetJob, SearchNodes and SuggestNodes", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const okId = yield* ComfySchema.randomPromptId
      const failId = yield* ComfySchema.randomPromptId
      const waitId = yield* ComfySchema.randomPromptId

      yield* ComfySchema.outputsOf(
        comfy("Run", {
          workflow: workflow("KSampler"),
          promptId: okId,
          outputs: ["9"],
          extraData: { extra_pnginfo: { workflow: { id: "editor-1" } } }
        })
      )
      yield* Effect.flip(ComfySchema.outputsOf(comfy("Run", { workflow: workflow("Fails"), promptId: failId })))
      yield* comfy("QueuePrompt", { workflow: workflow("Waits"), promptId: waitId })

      // Every job, newest first, with no limit unless one is asked for.
      const allJobs = yield* comfy("ListJobs", {})
      assert.deepStrictEqual(
        Array.map(allJobs.jobs, (job) => [job.id, job.status]),
        [
          [waitId, "pending"],
          [failId, "failed"],
          [okId, "completed"]
        ]
      )
      assert.deepStrictEqual(allJobs.pagination, { offset: 0, total: 3, hasMore: false })
      const okEntry = allJobs.jobs[2]
      assert.strictEqual(okEntry?.workflowId, "editor-1")
      assert.strictEqual(okEntry?.outputsCount, 1)
      assert.strictEqual(okEntry?.previewableOutputsCount, 1)
      assert.deepStrictEqual(okEntry?.previewOutput, { ...FakeComfy.outputImage, nodeId: "9", mediaType: "images" })
      assert.strictEqual(allJobs.jobs[0]?.outputsCount, 0)

      const failedOnly = yield* comfy("ListJobs", { status: ["failed", "cancelled"] })
      assert.deepStrictEqual(
        Array.map(failedOnly.jobs, (job) => job.id),
        [failId]
      )
      assert.strictEqual(failedOnly.jobs[0]?.executionError?.classType, "KSampler")

      const ofWorkflow = yield* comfy("ListJobs", { workflowId: "editor-1" })
      assert.deepStrictEqual(
        Array.map(ofWorkflow.jobs, (job) => job.id),
        [okId]
      )

      const oldestFirst = yield* comfy("ListJobs", { sortBy: "created_at", sortOrder: "asc" })
      assert.deepStrictEqual(
        Array.map(oldestFirst.jobs, (job) => job.id),
        [okId, failId, waitId]
      )

      // Offset paging.
      const page1 = yield* comfy("ListJobs", { limit: 2 })
      assert.strictEqual(page1.jobs.length, 2)
      assert.deepStrictEqual(page1.pagination, { offset: 0, limit: 2, total: 3, hasMore: true })
      const page2 = yield* comfy("ListJobs", { offset: 2, limit: 2 })
      assert.deepStrictEqual(
        Array.map(page2.jobs, (job) => job.id),
        [okId]
      )
      assert.deepStrictEqual(page2.pagination, { offset: 2, limit: 2, total: 3, hasMore: false })

      // GetJob: completed, failed, queued, and PromptNotFound
      const okJob = yield* comfy("GetJob", { promptId: okId })
      assert.strictEqual(okJob.status, "completed")
      assert.isTrue(Array.isReadonlyArrayNonEmpty(ComfySchema.imagesOf(okJob.outputs ?? {})))
      assert.deepStrictEqual(okJob.workflow?.["prompt"], workflow("KSampler"))
      assert.strictEqual(okJob.executionStatus?.["status_str"], "success")

      const failJob = yield* comfy("GetJob", { promptId: failId })
      assert.strictEqual(failJob.status, "failed")
      assert.strictEqual(failJob.executionError?.message, "CUDA out of memory")

      const waitJob = yield* comfy("GetJob", { promptId: waitId })
      assert.strictEqual(waitJob.status, "pending")
      assert.isUndefined(waitJob.outputs)

      const missingJob = yield* Effect.flip(comfy("GetJob", { promptId: promptIdOf("missing-job") }))
      assert.deepStrictEqual(missingJob, new ComfyError.PromptNotFound({ promptId: promptIdOf("missing-job") }))

      // SearchNodes: query, category, outputOnly, limit
      const samplers = yield* comfy("SearchNodes", { query: "sampler" })
      assert.isTrue(samplers.total >= 1)
      assert.isTrue(Array.some(samplers.nodes, (node) => node.name === "KSampler"))

      const outputs = yield* comfy("SearchNodes", { outputOnly: true })
      assert.isTrue(Array.every(outputs.nodes, (node) => node.outputNode))
      assert.isTrue(Array.some(outputs.nodes, (node) => node.name === "SaveImage"))

      const limited = yield* comfy("SearchNodes", { limit: 2 })
      assert.strictEqual(limited.nodes.length, 2)
      assert.isTrue(limited.total >= 2)

      // SuggestNodes: from the server's classes, or why not
      const { inputs, outputs: given } = yield* comfy("SuggestNodes", { nodeClass: "KSampler", output: "LATENT" })
      assert.deepStrictEqual(inputs, [])
      assert.strictEqual(given[0]?.to[0]?.classType, "VAEDecode")
      assert.strictEqual(given[0]?.to[0]?.input, "samples")
      assert.deepStrictEqual(
        yield* Effect.flip(comfy("SuggestNodes", { nodeClass: "KSampler", input: "latent" })),
        new ComfyError.NodeSlotNotFound({
          nodeClass: "KSampler",
          missing: "input",
          slot: "latent",
          choices: [
            "model",
            "seed",
            "steps",
            "cfg",
            "sampler_name",
            "scheduler",
            "positive",
            "negative",
            "latent_image",
            "denoise"
          ]
        })
      )
    }).pipe(Effect.scoped)
  )
})
