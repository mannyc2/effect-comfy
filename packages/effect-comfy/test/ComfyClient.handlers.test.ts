import { NodeSocket } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Context, Effect, Layer, Queue, Stream } from "effect"
import { FetchHttpClient } from "effect/http"
import { ComfyClient, ComfyConnection, ComfyError, ComfySchema } from "../src/index.ts"
import { ComfyBackends, ComfyPool, PoolRouting, PromptDirectory } from "../src/pool/index.ts"
import { FakeComfy, Samples } from "../src/testing/index.ts"
import { FakeComfyNode, nodeHttpServer } from "./FakeComfyNode.ts"

/** The names and headers of the calls that reached a client, for the handlers below to note. */
class Seen extends Context.Service<Seen, Queue.Queue<string>>()("effect-comfy/test/Seen") {}

const SeenLive = Layer.effect(Seen, Queue.unbounded<string>())

// Notes each run and each read of the queue under `name`, then passes it on.
const noting = (name: string) =>
  ComfyClient.layerReplacing((comfy) =>
    Effect.map(Effect.service(Seen), (seen): ComfyClient.Replacements => ({
      Run: (payload) => Stream.onStart(comfy("Run", payload), Queue.offer(seen, `${name} Run`)),
      GetQueue: (_, { headers }) =>
        Effect.andThen(
          Queue.offer(seen, `${name} GetQueue ${headers["x-tenant"] ?? "no tenant"}`),
          comfy("GetQueue", undefined, { headers })
        )
    }))
  )

const over = <E, R>(client: Layer.Layer<ComfyClient.ComfyClient, E, R>) =>
  noting("outer").pipe(Layer.provide(noting("inner")), Layer.provide(client), Layer.provideMerge(SeenLive))

const Env = over(ComfyClient.layerFromConnection).pipe(Layer.provideMerge(FakeComfyNode))

layer(Env, { buildPerTest: true })("ComfyClient.layerReplacing", (it) => {
  it.effect("answers with the handlers in front, each calling the client behind it, and passes headers on", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      yield* comfy("GetQueue", undefined)
      yield* comfy("GetQueue", undefined).pipe(ComfyClient.withHeaders({ "x-tenant": "studio-a" }))
      const outputs = yield* ComfySchema.outputsOf(comfy("Run", { workflow: Samples.txt2img }))
      assert.strictEqual(ComfySchema.imagesOf(outputs).length, 1)
      assert.deepStrictEqual(yield* Queue.clear(yield* Seen), [
        "outer GetQueue no tenant",
        "inner GetQueue no tenant",
        "outer GetQueue studio-a",
        "inner GetQueue studio-a",
        "outer Run",
        "inner Run"
      ])
    })
  )

  it.effect("passes every other call on, its answer, its bytes and its declared error", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      assert.deepStrictEqual(yield* comfy("ListModels", { folder: "checkpoints" }), [
        "sd_xl_base_1.0.safetensors",
        "v1-5-pruned-emaonly.safetensors"
      ])
      const image = yield* comfy("UploadImage", { image: FakeComfy.imageBytes, filename: "cat.png" })
      assert.deepStrictEqual(yield* comfy("GetImage", image), FakeComfy.imageBytes)
      const missing = yield* Effect.flip(comfy("GetWorkflow", { path: ComfySchema.WorkflowPath.make("none.json") }))
      assert.instanceOf(missing, ComfyError.WorkflowNotFound)
      assert.deepStrictEqual(yield* Queue.clear(yield* Seen), [])
    })
  )

  it.effect("interrupts the prompt when a run it passed on stops early", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const promptId = yield* ComfySchema.randomPromptId
      const workflow = {
        "3": { class_type: "Busy", inputs: {} },
        "9": { class_type: "SaveImage", inputs: { images: ["3", 0] } }
      }
      yield* comfy("Run", { workflow, promptId }).pipe(
        Stream.takeUntil((event) => ComfySchema.RunEvent.guards.Started(event)),
        Stream.runDrain
      )
      // The prompt runs until something interrupts it, so it ends only if the run underneath stopped.
      const ended = yield* Effect.flip(Stream.runDrain(comfy("WatchPrompt", { promptId })))
      assert.instanceOf(ended, ComfyError.RunInterrupted)
    })
  )

  it.effect("replaces nothing with a handler given as undefined", () =>
    Effect.gen(function* () {
      // Callers without `exactOptionalPropertyTypes` can write this, so the types here do not allow it.
      const unset: object = { GetQueue: undefined }
      const services = yield* Layer.build(ComfyClient.layerReplacing(() => unset))
      const { pending, running } = yield* Context.get(services, ComfyClient.ComfyClient)("GetQueue", undefined)
      assert.deepStrictEqual([running, pending], [[], []])
    }).pipe(Effect.scoped)
  )

  it.effect("fails to build with the error of the effect that makes the handlers", () =>
    Effect.gen(function* () {
      const error = new ComfyError.WorkflowNotFound({ path: ComfySchema.WorkflowPath.make("none.json") })
      const failed = yield* Effect.flip(Layer.build(ComfyClient.layerReplacing(() => Effect.fail(error))))
      assert.strictEqual(failed, error)
    }).pipe(Effect.scoped)
  )

  it.effect("goes in front of a host's client", () =>
    Effect.gen(function* () {
      const services = yield* Layer.build(
        over(ComfyClient.layerRemote({ url: yield* FakeComfy.hostUrl, token: FakeComfy.token }))
      )
      const comfy = Context.get(services, ComfyClient.ComfyClient)
      yield* ComfySchema.outputsOf(comfy("Run", { workflow: Samples.txt2img }))
      assert.deepStrictEqual(yield* Queue.clear(Context.get(services, Seen)), ["outer Run", "inner Run"])
    }).pipe(Effect.scoped)
  )
})

// A ComfyUI of its own, and where it is.
const comfyUi = Effect.map(Layer.build(FakeComfy.layer.pipe(Layer.provide(nodeHttpServer))), (context) => ({
  fake: Context.get(context, FakeComfy.Fake),
  connection: { baseUrl: Context.get(context, ComfyConnection.ComfyConnection).baseUrl }
}))

/** The clients of two servers in one program. */
class First extends Context.Service<First, ComfyClient.ComfyClient["Service"]>()("effect-comfy/test/First") {}
class Second extends Context.Service<Second, ComfyClient.ComfyClient["Service"]>()("effect-comfy/test/Second") {}

// One layer in front of both clients, as `Retrying` in `layerReplacing`'s example is.
const PassOnRun = ComfyClient.layerReplacing((comfy) => ({ Run: (payload) => comfy("Run", payload) }))

const clientOf = (connection: ComfyConnection.Options) => PassOnRun.pipe(Layer.provide(ComfyClient.layer(connection)))

// Without a server in the environment, so that each client gets its own.
layer(Layer.empty)("ComfyClient.layerReplacing over several servers", (it) => {
  it.effect("sends each client's runs to its own server when one layer is in front of two", () =>
    Effect.gen(function* () {
      const [first, second] = [yield* comfyUi, yield* comfyUi]
      const services = yield* Layer.build(
        Layer.mergeAll(
          Layer.effect(First, Effect.service(ComfyClient.ComfyClient)).pipe(Layer.provide(clientOf(first.connection))),
          Layer.effect(Second, Effect.service(ComfyClient.ComfyClient)).pipe(Layer.provide(clientOf(second.connection)))
        ).pipe(Layer.provide([FetchHttpClient.layer, NodeSocket.layerWebSocketConstructor]))
      )
      yield* Stream.runDrain(Context.get(services, First)("Run", { workflow: Samples.txt2img }))
      yield* Stream.runDrain(Context.get(services, Second)("Run", { workflow: Samples.upscale }))
      assert.deepStrictEqual(yield* first.fake.submittedWorkflows, [Samples.txt2img])
      assert.deepStrictEqual(yield* second.fake.submittedWorkflows, [Samples.upscale])
    }).pipe(Effect.scoped)
  )

  it.effect("goes in front of a pool's client, which still routes by the caller's headers", () =>
    Effect.gen(function* () {
      const first = yield* comfyUi
      const second = yield* comfyUi
      const Pool = ComfyPool.layerComfyClient().pipe(
        Layer.provide(
          ComfyBackends.layer(
            { "gpu-0": { connection: first.connection }, "gpu-1": { connection: second.connection } },
            { healthCheckInterval: false }
          )
        ),
        Layer.provide(PromptDirectory.layerMemory()),
        Layer.provide([FetchHttpClient.layer, NodeSocket.layerWebSocketConstructor])
      )
      const services = yield* Layer.build(over(Pool))
      const comfy = Context.get(services, ComfyClient.ComfyClient)
      yield* comfy("QueuePrompt", { workflow: Samples.txt2img }).pipe(PoolRouting.withBackend("gpu-1"))
      assert.deepStrictEqual(yield* first.fake.submittedWorkflows, [])
      assert.deepStrictEqual(yield* second.fake.submittedWorkflows, [Samples.txt2img])
    }).pipe(Effect.scoped)
  )
})

// @ts-expect-error a replaced procedure keeps its answer
ComfyClient.layerReplacing(() => ({ GetQueue: () => Effect.succeed("busy") }))

// @ts-expect-error a replaced procedure keeps its errors
ComfyClient.layerReplacing(() => ({ GetQueue: () => Effect.fail("busy") }))

// @ts-expect-error only a procedure of `ComfyRpcs` can be replaced
ComfyClient.layerReplacing(() => ({ GetQueues: () => Effect.never }))
