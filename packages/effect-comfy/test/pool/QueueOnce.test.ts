// What a retry of a prompt under its own id relies on: the pool sends it to
// the backend that may have it, and to no other. Each case runs for
// `QueuePrompt` and `Run`, which the pool dispatches in code of their own.
import { NodeSocket } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import {
  Array,
  Cause,
  Context,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  MutableRef,
  Option,
  Queue,
  Record,
  Stream
} from "effect"
import { FetchHttpClient, HttpClient, HttpClientError, type HttpClientRequest, HttpClientResponse } from "effect/http"
import { CircuitBreaker } from "effect/persistence"
import { TestClock } from "effect/testing"
import { ComfyConnection, ComfyError, ComfySchema } from "../../src/index.ts"
import {
  ComfyBackends,
  ComfyPool,
  ComfyRouter,
  PoolError,
  PoolRouting,
  PoolSchema,
  PromptDirectory
} from "../../src/pool/index.ts"
import { FakeComfy, Samples } from "../../src/testing/index.ts"
import { nodeHttpServer } from "../FakeComfyNode.ts"
import { internalsOf } from "../../src/pool/internal/backendInternals.ts"

const PlatformLayer = Layer.mergeAll(FetchHttpClient.layer, NodeSocket.layerWebSocketConstructor)

const gpu0 = PoolSchema.BackendId.make("gpu-0")
const gpu1 = PoolSchema.BackendId.make("gpu-1")

const promptId = ComfySchema.NewPromptId.make("00000000-0000-4000-8000-000000000001")

type Pool = ComfyPool.PoolClient["Service"]

const procedures = [
  {
    procedure: "QueuePrompt",
    send: (pool: Pool) => Effect.asVoid(pool("QueuePrompt", { workflow: Samples.txt2img, promptId }))
  },
  {
    procedure: "Run",
    send: (pool: Pool) => Stream.runDrain(pool("Run", { workflow: Samples.txt2img, promptId }))
  }
]

type Answer = Effect.Effect<HttpClientResponse.HttpClientResponse, HttpClientError.HttpClientError>

/** A request the pool sends a backend. */
interface Sent {
  readonly backend: PoolSchema.BackendId
  readonly path: string
  readonly request: HttpClientRequest.HttpClientRequest
}

const isQueue = ({ path, request }: Sent) => request.method === "POST" && path === "/prompt"

const unreachable = ({ request }: Sent): Answer =>
  Effect.fail(
    new HttpClientError.HttpClientError({
      reason: new HttpClientError.TransportError({ request, description: "connection reset" })
    })
  )

const answered = ({ request }: Sent, response: Response): Answer =>
  Effect.succeed(HttpClientResponse.fromWeb(request, response))

const openDuration = "60 seconds"

const makeFakeBackend = Layer.build(FakeComfy.layer.pipe(Layer.provide(nodeHttpServer))).pipe(
  Effect.map((context) => ({
    fake: Context.get(context, FakeComfy.Fake),
    baseUrl: Context.get(context, ComfyConnection.ComfyConnection).baseUrl
  }))
)

const timesQueued = (fake: FakeComfy.Fake["Service"]) => Effect.map(fake.posted("/prompt"), (posts) => posts.length)

// Two backends, gpu-0 ranked first for every new prompt, whose circuits open
// at the first failure. `network` stands between them and the pool: `answer`
// sends the request on.
const poolOf = (network: (sent: Sent, answer: Answer) => Answer) =>
  Effect.gen(function* () {
    const first = yield* makeFakeBackend
    const second = yield* makeFakeBackend
    const throughNetwork = Layer.effect(
      HttpClient.HttpClient,
      Effect.map(HttpClient.HttpClient, (client) =>
        HttpClient.transform(client, (answer, request) => {
          const url = new URL(request.url)
          const backend = url.origin === first.baseUrl.origin ? gpu0 : gpu1
          return network({ backend, path: url.pathname, request }, answer)
        })
      )
    )
    const router = Layer.succeed(
      ComfyRouter.ComfyRouter,
      ComfyRouter.ComfyRouter.of({ route: () => Effect.succeed([gpu0, gpu1]) })
    )
    const backendsLayer = ComfyBackends.layer(
      { "gpu-0": { connection: { baseUrl: first.baseUrl } }, "gpu-1": { connection: { baseUrl: second.baseUrl } } },
      { healthCheckInterval: false }
    ).pipe(
      Layer.provide(throughNetwork),
      Layer.provide(ComfyBackends.layerCircuitBreaker({ tripPolicy: CircuitBreaker.consecutive(1), openDuration }))
    )
    const context = yield* Layer.build(
      ComfyPool.layerClient().pipe(
        Layer.provideMerge(Layer.mergeAll(backendsLayer, PromptDirectory.layerMemory(), router))
      )
    )
    const backends = Context.get(context, ComfyBackends.ComfyBackends)
    return {
      pool: Context.get(context, ComfyPool.PoolClient),
      backends,
      fakes: [first.fake, second.fake],
      /** How many prompts each backend was sent. */
      queuedOn: Effect.all({ "gpu-0": timesQueued(first.fake), "gpu-1": timesQueued(second.fake) }),
      /** How many of the pool's writes hold a slot on each backend. */
      inFlight: Effect.map(backends.snapshots, (snapshots) =>
        Array.map(snapshots, (snapshot) => [snapshot.id, snapshot.inFlight] as const)
      )
    }
  })

// A client of a pool, built on its own.
const clientOf = (service: ComfyBackends.ComfyBackends["Service"]) =>
  Effect.map(
    Layer.build(ComfyPool.layerClient().pipe(Layer.provide(Layer.succeed(ComfyBackends.ComfyBackends, service)))),
    (context) => Context.get(context, ComfyPool.PoolClient)
  )

layer(PlatformLayer, { buildPerTest: true })("ComfyPool queueing a prompt once", (it) => {
  it.effect.each(procedures)(
    "$procedure sends a prompt whose answer was lost to no other backend, however often its open circuit refuses the retry",
    ({ send }) =>
      Effect.gen(function* () {
        const gpu0Link = MutableRef.make<"up" | "losing the answer" | "down">("losing the answer")
        const { pool, queuedOn } = yield* poolOf((sent, answer) => {
          const link = MutableRef.get(gpu0Link)
          if (sent.backend === gpu1 || link === "up") {
            return answer
          }
          if (link === "down") {
            return unreachable(sent)
          }
          // gpu-0 goes away as it takes the prompt, so the pool can neither
          // read the answer nor look the prompt up.
          return isQueue(sent)
            ? Effect.andThen(
                answer,
                Effect.suspend(() => {
                  MutableRef.set(gpu0Link, "down")
                  return unreachable(sent)
                })
              )
            : answer
        })
        const onlyOnGpu0 = { "gpu-0": 1, "gpu-1": 0 }

        assert.instanceOf(yield* Effect.flip(send(pool)), ComfyError.ComfyRequestError)
        assert.deepStrictEqual(yield* queuedOn, onlyOnGpu0)

        assert.instanceOf(yield* Effect.flip(send(pool)), PoolError.NoAvailableBackend)
        // A pool that forgot gpu-0 at that refusal would place the prompt anew.
        const again = yield* Effect.exit(send(pool))
        assert.deepStrictEqual(yield* queuedOn, onlyOnGpu0)
        assert.isTrue(Exit.isFailure(again))

        MutableRef.set(gpu0Link, "up")
        yield* TestClock.adjust(openDuration)
        yield* send(pool)
        assert.deepStrictEqual(yield* queuedOn, onlyOnGpu0, "the retry finds the prompt gpu-0 took")
      })
  )

  it.effect.each([
    { place: "queued", classType: "Waits", seen: 1 },
    { place: "running", classType: "Busy", seen: 2 }
  ])("Run with leaveOnStop leaves a $place prompt on its backend, where a watch finds it", ({ classType, seen }) =>
    Effect.gen(function* () {
      const { fakes, pool, queuedOn } = yield* poolOf((_, answer) => answer)
      const run = pool("Run", {
        workflow: { "1": { class_type: classType, inputs: {} } },
        promptId,
        leaveOnStop: true
      })
      yield* Stream.runDrain(Stream.take(run, seen))
      const watch = yield* Stream.toQueue(pool("WatchPrompt", { promptId }), { capacity: "unbounded" })
      yield* Queue.take(watch)
      yield* Effect.forEach(fakes, (fake) => fake.release, { discard: true })
      const last = Array.last(yield* Queue.collect(watch))
      assert.isTrue(Option.exists(last, (event) => ComfySchema.RunEvent.guards.Succeeded(event)))
      assert.deepStrictEqual(yield* queuedOn, { "gpu-0": 1, "gpu-1": 0 })
      for (const path of ["/queue", "/interrupt"]) {
        assert.deepStrictEqual(yield* Effect.forEach(fakes, (fake) => fake.posted(path)), [[], []])
      }
    })
  )

  it.effect("Run with leaveOnStop that stops as it posts its prompt sends it to no other backend", () =>
    Effect.gen(function* () {
      const taken = yield* Deferred.make<void>()
      const { pool, queuedOn } = yield* poolOf((sent, answer) =>
        isQueue(sent)
          ? Effect.andThen(answer, Effect.andThen(Deferred.succeed(taken, undefined), Effect.never))
          : answer
      )
      const run = pool("Run", { workflow: Samples.txt2img, promptId, leaveOnStop: true })
      const running = yield* Effect.forkChild(Stream.runDrain(run))
      yield* Deferred.await(taken)
      yield* Fiber.interrupt(running)
      yield* Stream.runDrain(pool("WatchPrompt", { promptId }))
      yield* Stream.runDrain(run)
      assert.deepStrictEqual(yield* queuedOn, { "gpu-0": 1, "gpu-1": 0 })
    })
  )

  // When a class's definition fails, ComfyUI answers 500 about it, and leaves it out of the list of all classes.
  it.effect("RunTemplate goes on to the backend where all its node classes work, and leaves the first in use", () =>
    Effect.gen(function* () {
      const { pool, queuedOn } = yield* poolOf((sent, answer) => {
        if (sent.backend === gpu0 && sent.path === "/object_info/KSampler") {
          return answered(sent, new Response("Server got itself in trouble", { status: 500 }))
        }
        return sent.backend === gpu0 && sent.path === "/object_info"
          ? answered(sent, Response.json(Record.remove(Samples.objectInfo, "KSampler")))
          : answer
      })
      const source = ComfySchema.TemplateSource.cases.Inline.make({ workflow: Samples.txt2img })
      yield* Stream.runDrain(pool("RunTemplate", { source, promptId }))
      assert.deepStrictEqual(yield* queuedOn, { "gpu-0": 0, "gpu-1": 1 })
      // One failure would have opened its circuit, which refuses every call.
      yield* PoolRouting.withBackend(pool("GetSystemStats"), "gpu-0")
    })
  )

  // Each client is built on its own, so all they share is what the service carries.
  it.effect.each(procedures)(
    "$procedure sent through two clients at once is queued once, on a pool that was passed on or copied",
    ({ send }) =>
      Effect.gen(function* () {
        const reached = yield* Deferred.make<void>()
        const answers = yield* Deferred.make<void>()
        const { backends, queuedOn } = yield* poolOf((sent, answer) =>
          isQueue(sent)
            ? Deferred.succeed(reached, undefined).pipe(Effect.andThen(Deferred.await(answers)), Effect.andThen(answer))
            : answer
        )
        const passedOn = yield* clientOf(backends)
        const copied = yield* clientOf({ ...backends, drain: () => Effect.void })

        const first = yield* Effect.forkChild(send(passedOn))
        yield* Deferred.await(reached)
        const second = yield* Effect.forkChild(send(copied))
        yield* Effect.forEach(Array.range(1, 50), () => Effect.yieldNow, { discard: true })
        yield* Deferred.succeed(answers, undefined)
        yield* Fiber.join(first)
        yield* Fiber.join(second)
        const { "gpu-0": onGpu0, "gpu-1": onGpu1 } = yield* queuedOn
        assert.strictEqual(onGpu0 + onGpu1, 1)
      })
  )

  it.effect(
    "a client of a pool made by hand, without what keeps a prompt from being queued twice, does not start",
    () =>
      Effect.gen(function* () {
        const { backends } = yield* poolOf((_, answer) => answer)
        const { "~effect-comfy/pool/ComfyBackends": _, ...byHand } = backends
        const exit = yield* Effect.exit(
          Layer.build(ComfyPool.layerClient().pipe(Layer.provide(Layer.succeed(ComfyBackends.ComfyBackends, byHand))))
        )
        assert.isTrue(Exit.isFailure(exit))
        if (Exit.isFailure(exit)) {
          assert.instanceOf(Cause.squash(exit.cause), ComfyConnection.InvalidOption)
        }
      })
  )

  it.effect.each(procedures)(
    "$procedure gives back its slot on a backend whose circuit refused it before it queues on the next",
    ({ send }) =>
      Effect.gen(function* () {
        const reachedGpu1 = yield* Deferred.make<void>()
        const gpu1Answers = yield* Deferred.make<void>()
        const { backends, inFlight, pool, queuedOn } = yield* poolOf((sent, answer) =>
          sent.backend === gpu1 && isQueue(sent)
            ? Deferred.succeed(reachedGpu1, undefined).pipe(
                Effect.andThen(Deferred.await(gpu1Answers)),
                Effect.andThen(answer)
              )
            : answer
        )

        // The pool offers no prompt to a backend whose circuit is open. One
        // half open it does, and the circuit refuses it while its probe runs.
        const breaker = yield* Effect.fromOption(yield* internalsOf(backends).circuitBreaker)
        const key = ComfyBackends.circuitKey(gpu0)
        yield* Effect.flip(breaker.execute(Effect.fail("down"), { key }))
        yield* TestClock.adjust(openDuration)
        const probing = yield* Deferred.make<void>()
        yield* Effect.forkScoped(
          breaker.execute(Effect.andThen(Deferred.succeed(probing, undefined), Effect.never), { key })
        )
        yield* Deferred.await(probing)
        const halfOpen = yield* backends.changes.pipe(
          Stream.filter((snapshots) =>
            Array.some(snapshots, (snapshot) => snapshot.id === gpu0 && snapshot.circuit === "HalfOpen")
          ),
          Stream.runHead
        )
        assert.isTrue(Option.isSome(halfOpen))

        const sending = yield* Effect.forkChild(send(pool))
        yield* Deferred.await(reachedGpu1)
        assert.deepStrictEqual(yield* inFlight, [
          [gpu0, 0],
          [gpu1, 1]
        ])

        yield* Deferred.succeed(gpu1Answers, undefined)
        yield* Fiber.join(sending)
        assert.deepStrictEqual(yield* queuedOn, { "gpu-0": 0, "gpu-1": 1 })
      })
  )
})
