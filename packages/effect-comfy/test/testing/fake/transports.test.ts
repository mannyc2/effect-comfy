/** The fake over TCP and in memory: a client hears, and is answered, the same of both. */
import { NodeHttpServer } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Effect, Layer, Option, PubSub, Stream } from "effect"
import { HttpClient, HttpClientError, type HttpServerError } from "effect/http"
import { TestClock } from "effect/testing"
import { ComfyClient, ComfyConnection, ComfyEvents, ComfySchema } from "../../../src/index.ts"
import { FakeComfy, Samples } from "../../../src/testing/index.ts"
import type { ApiWorkflow } from "../../../src/workflow/index.ts"
import { fakeComfyNodeWith } from "../../FakeComfyNode.ts"
import { loadAndSave, node } from "../nodes.ts"
import { ask, ending, get, post, running, send } from "./routes.ts"

type FakeClient = FakeComfy.Fake | ComfyConnection.ComfyConnection | ComfyClient.ComfyClient

const overTcp = (options: FakeComfy.Options): Layer.Layer<FakeClient, HttpServerError.ServeError> =>
  Layer.provideMerge(ComfyClient.layerFromConnection, fakeComfyNodeWith(options))

const inMemory = (options: FakeComfy.Options): Layer.Layer<FakeClient> => FakeComfy.layerClientWith(options)

const { cases } = FakeComfy.Outcome
const promptId = ComfySchema.PromptId.make("7d1f7c52-0a43-4f2e-9b7e-0a5f6d0c1e2b")
const picture = { filename: "made.png", subfolder: "big", type: "output" as const }

// Runs a workflow: what the client heard, what it failed with, and what the history kept.
const run = (workflow: ApiWorkflow.ApiWorkflow) =>
  Effect.gen(function* () {
    const comfy = yield* ComfyClient.ComfyClient
    const heard = yield* Stream.runCollect(Stream.result(comfy("Run", { workflow, promptId, previews: true })))
    return [heard, yield* comfy("GetHistory", { promptId }), yield* ask(get("/view", picture))]
  }).pipe(Effect.orDie)

const files = Effect.gen(function* () {
  const comfy = yield* ComfyClient.ComfyClient
  const fake = yield* FakeComfy.Fake
  const image = FakeComfy.imageBytes
  yield* comfy("UploadImage", { image: new Uint8Array([1, 2, 3]), filename: "a b&c.png", subfolder: "d/\u{e9}" })
  const mask = yield* comfy("UploadMask", {
    image,
    filename: "mask.png",
    originalRef: { filename: "cat.png", subfolder: "", type: "input" }
  })
  return [
    yield* fake.uploads,
    yield* comfy("GetImage", mask),
    yield* comfy("GetObjectInfo", { nodeClass: "LoadImage" })
  ]
}).pipe(Effect.orDie)

const always = (outcome: FakeComfy.Outcome): FakeComfy.Options => ({ onPrompt: () => Effect.succeed(outcome) })

layer(Layer.empty)("Over TCP and in memory", (it) => {
  it.effect.each<
    readonly [
      what: string,
      options: FakeComfy.Options,
      session: Effect.Effect<ReadonlyArray<unknown>, never, FakeClient>
    ]
  >([
    ["a run left to the fake", {}, run(Samples.txt2img)],
    [
      "a run with previews and files",
      always(
        cases.Succeed.make({
          progress: { "3": [{ value: 1, max: 2, preview: { format: "png", image: FakeComfy.imageBytes } }] },
          outputs: { "9": { images: [picture] } },
          files: [{ file: picture, bytes: new Uint8Array([1, 2]) }]
        })
      ),
      run(Samples.txt2img)
    ],
    [
      "a run that fails",
      always(cases.Fail.make({ nodeId: "3", exceptionType: "ValueError", message: "no" })),
      run(Samples.txt2img)
    ],
    ["a run that is interrupted", always(cases.Interrupt.make({ nodeId: "3" })), run(Samples.txt2img)],
    ["a run that is refused", {}, run(loadAndSave("gone.png"))],
    ["files sent and read back", {}, files]
  ])("%s is the same", ([, options, session]) =>
    Effect.gen(function* () {
      const [tcp, memory] = yield* Effect.forEach([overTcp(options), inMemory(options)], (fake) =>
        Effect.flatMap(Layer.build(fake), (context) => Effect.provideContext(session, context))
      )
      assert.isNotEmpty(tcp)
      assert.deepStrictEqual(memory, tcp)
    })
  )
})

for (const [where, fake] of [
  ["over TCP", overTcp({})],
  ["in memory", inMemory({})]
] as const) {
  layer(fake, { buildPerTest: true })(`A client ${where}`, (it) => {
    it.effect("connects, asks for previews with metadata, and hears of the queue", () =>
      Effect.gen(function* () {
        const connection = yield* ComfyConnection.ComfyConnection
        const { hellos } = yield* FakeComfy.Fake
        const events = yield* connection.events
        assert.deepStrictEqual(yield* PubSub.takeBetween(events, 2, 2), [
          ComfyEvents.ServerEvent.cases.Connected.make({}),
          ComfyEvents.ServerEvent.cases.Status.make({ queueRemaining: 0 })
        ])
        assert.deepStrictEqual(
          yield* Stream.runHead(Stream.filter(hellos, (all) => all.length > 0)),
          Option.some([ComfyEvents.featureFlags])
        )
      })
    )

    it.effect("connects again when the fake drops its socket", () =>
      Effect.gen(function* () {
        const fakeComfy = yield* FakeComfy.Fake
        const connection = yield* ComfyConnection.ComfyConnection
        const events = yield* connection.events
        // `Connected`, `Status` and `FeatureFlags`.
        yield* PubSub.takeBetween(events, 3, 3)
        // Up for a second, so the socket is opened again as soon as it closes.
        yield* TestClock.adjust("1 second")
        yield* fakeComfy.dropSockets
        assert.deepStrictEqual(yield* PubSub.take(events), ComfyEvents.ServerEvent.cases.Connected.make({}))
        assert.strictEqual(yield* connection.connects, 2)
      })
    )

    it.effect("interrupts a prompt that runs", () =>
      Effect.gen(function* () {
        const comfy = yield* ComfyClient.ComfyClient
        const busy = yield* running({ "1": node("Busy") })
        yield* comfy("Interrupt", { any: true })
        assert.strictEqual(yield* ending(busy), "interrupted")
      })
    )
  })
}

// The fake on @effect/platform-node's test server, whose own `HttpClient` reaches it by a path.
layer(FakeComfy.layer.pipe(Layer.provideMerge(NodeHttpServer.layerTest)))("The caller's HttpClient", (it) => {
  it.effect("stays as it is: the client that loses requests is the connection's own", () =>
    Effect.gen(function* () {
      assert.strictEqual((yield* HttpClient.get("/system_stats")).status, 200)
      const lost = yield* Effect.flip(send(post("/prompt", { prompt: { "1": node("DropsReply") } })))
      assert.instanceOf(lost.reason, HttpClientError.TransportError)
    })
  )
})
