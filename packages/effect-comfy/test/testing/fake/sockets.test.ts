/** Who hears what the fake says of its prompts and its log, over WebSockets opened as any program opens one. */
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Exit, Layer, Option, Queue, type Record, References, Schema, Stream } from "effect"
import { HttpClientRequest } from "effect/http"
import { Socket } from "effect/socket"
import { ComfyConnection, ComfyEvents, ComfySchema } from "../../../src/index.ts"
import { FakeComfy } from "../../../src/testing/index.ts"
import { FakeComfyNode, fakeComfyNodeWith } from "../../FakeComfyNode.ts"
import * as Runs from "../../runs.ts"
import { node, save } from "../nodes.ts"
import { ask, connect, ending, greeted, heardUntil, post, statusOf } from "./routes.ts"

const plain = { "1": save("0") }
const busy = { "1": node("Busy") }

// Queues a prompt as this client, or as none.
const queueAs = (clientId: string | undefined, prompt: Readonly<Record<string, unknown>>) =>
  Effect.tap(ComfySchema.randomPromptId, (promptId) =>
    ask(post("/prompt", { prompt, prompt_id: promptId, client_id: clientId }))
  )

// Waits until the open sockets are those of these clients.
const untilOpen = (clientIds: ReadonlyArray<string>) =>
  Effect.flatMap(FakeComfy.Fake, ({ clients }) =>
    Stream.runHead(Stream.filter(clients, (open) => Array.join(open, " ") === Array.join(clientIds, " ")))
  )

const typesOf = (messages: ReadonlyArray<{ readonly type: string }>) =>
  Array.filter(
    Array.map(messages, ({ type }) => type),
    (type) => type !== "status"
  )

layer(Runs.Env, { buildPerTest: true })("A WebSocket of the fake's", (it) => {
  it.effect.each<readonly [query: string, clientId: RegExp]>([
    ["?clientId=x", /^x$/],
    // aiohttp's `query.get` reads the first of a repeated parameter.
    ["?clientId=first&clientId=second", /^first$/],
    // ComfyUI makes an id, `uuid.uuid4().hex`, for one that sends none.
    ["", /^[0-9a-f]{32}$/],
    ["?clientId=", /^[0-9a-f]{32}$/]
  ])("opened with %j is greeted by its client id", ([query, clientId]) =>
    Effect.gen(function* () {
      const { data, type } = yield* Queue.take(yield* connect(query))
      assert.deepStrictEqual([type, data["status"]], ["status", { exec_info: { queue_remaining: 0 } }])
      assert.match(yield* Schema.decodeUnknownEffect(Schema.String)(data["sid"]), clientId)
    })
  )

  it.effect("is forgotten once it closes, and only it, though another has its client id", () =>
    Effect.gen(function* () {
      const later = yield* Effect.scoped(
        Effect.gen(function* () {
          yield* greeted("?clientId=x")
          yield* untilOpen(["x"])
        })
      ).pipe(Effect.andThen(greeted("?clientId=x")))
      yield* greeted("?clientId=y")
      yield* untilOpen(["x", "y"])
      yield* queueAs("x", plain)
      assert.include(typesOf(yield* heardUntil(later, "execution_success")), "execution_start")
    })
  )

  it.effect("closes when the fake drops its sockets, also one whose client id a later one took", () =>
    Effect.gen(function* () {
      const sockets = [yield* greeted("?clientId=x"), yield* greeted("?clientId=x")]
      yield* (yield* FakeComfy.Fake).dropSockets
      const ends = yield* Effect.forEach(sockets, (messages) =>
        Effect.exit(Stream.runDrain(Stream.fromQueue(messages)))
      )
      assert.deepStrictEqual(
        Array.map(ends, (end) => Exit.isFailure(end)),
        [true, true]
      )
    })
  )

  it.effect("that opens again while its client's prompt runs hears which node does, with no prompt id", () =>
    Effect.gen(function* () {
      const first = yield* greeted("?clientId=x")
      const promptId = yield* queueAs("x", busy)
      yield* heardUntil(first, "executing")
      const again = yield* greeted("?clientId=x")
      assert.deepStrictEqual(yield* Queue.take(again), { type: "executing", data: { node: "1" } })
      const other = yield* greeted("?clientId=y")
      yield* (yield* FakeComfy.Fake).release
      yield* ending(promptId)
      // Another client is not told, nor is this one when none of its prompts runs.
      const after = yield* greeted("?clientId=x")
      yield* queueAs("x", plain)
      yield* heardUntil(after, "execution_success")
      yield* (yield* FakeComfy.Fake).dropSockets
      const heard = yield* Stream.runCollect(Stream.orElseSucceed(Stream.fromQueue(other), () => ({ type: "closed" })))
      assert.deepStrictEqual(typesOf(heard), ["closed"])
    })
  )

  it.effect("hears only the progress and the interrupt of a prompt that names no client", () =>
    Effect.gen(function* () {
      const sockets = [yield* greeted("?clientId=a"), yield* greeted("?clientId=b")]
      const promptId = yield* queueAs(undefined, { "1": node("Interrupted") })
      const heard = yield* Effect.forEach(sockets, (messages) => heardUntil(messages, "execution_interrupted"))
      assert.deepStrictEqual(
        Array.map(heard, (messages) => typesOf(messages)),
        Array.makeBy(2, () => ["progress_state", "progress_state", "progress", "execution_interrupted"])
      )
      // Whoever watches it still learns how it ended, from the history.
      assert.strictEqual(yield* ending(promptId), "interrupted")
    })
  )
})

// Every fiber of the fake yields after 3 steps rather than 2048, so that
// a socket opens between two steps of what others do, as when the server is busy.
const interleaved = Runs.Env.pipe(Layer.provide(Layer.succeed(References.MaxOpsBeforeYield, 3)))

layer(interleaved)("WebSockets opened while the queue changes", (it) => {
  it.effect("are greeted before they hear of it", () =>
    Effect.gen(function* () {
      const names = Array.makeBy(5, (n) => `x-${n}`)
      const open = Effect.forEach(names, (name) =>
        Effect.flatMap(connect(`?clientId=${name}`), (messages) => Queue.take(messages))
      )
      // Each change tells every open socket how many prompts wait.
      const changes = Effect.repeat(ask(post("/queue", { delete: [] })), { times: 50 })
      const [first] = yield* Effect.all([open, changes, changes, changes, changes], { concurrency: "unbounded" })
      assert.deepStrictEqual<ReadonlyArray<unknown>>(
        Array.map(first, ({ data }) => data["sid"]),
        names
      )
    })
  )
})

const features = { supports_preview_metadata: false, max_upload_size: 1024 }

layer(fakeComfyNodeWith({ features }))("A client's first message", (it) => {
  it.effect("is answered with the fake's feature flags, when it holds the client's", () =>
    Effect.gen(function* () {
      const { baseUrl } = yield* ComfyConnection.ComfyConnection
      const socket = yield* Socket.makeWebSocket(new URL("/ws", baseUrl).href)
      const writer = yield* socket.writer
      const { pull } = yield* socket.reader
      yield* writer.write(ComfyEvents.featureFlags)
      const messages = yield* Stream.runCollect(Stream.take(Stream.flattenIterable(Stream.fromEffectRepeat(pull)), 2))
      assert.include(messages[1], '"feature_flags"')
      assert.include(messages[1], '"max_upload_size":1024')
    })
  )
})

const subscribe = (body: string) =>
  statusOf(HttpClientRequest.bodyText(HttpClientRequest.patch("/internal/logs/subscribe"), body))

const terminal = { cols: 80, rows: 24 }
const start = "1970-01-01T00:00:00"

layer(FakeComfyNode, { buildPerTest: true })("The fake's log", (it) => {
  const subscribers = Effect.flatMap(FakeComfy.Fake, ({ logSubscribers }) => Stream.runHead(logSubscribers))

  it.effect("is sent to each client subscribed as it is written, with the terminal's size once", () =>
    Effect.gen(function* () {
      const fake = yield* FakeComfy.Fake
      const messages = yield* greeted("?clientId=x")
      assert.deepStrictEqual(
        yield* Effect.forEach(['{"clientId":"x","enabled":true}', '{"clientId":"gone","enabled":true}'], (body) =>
          subscribe(body)
        ),
        [200, 200]
      )
      yield* fake.log("one\n")
      yield* fake.log("two\n")
      assert.deepStrictEqual(yield* Queue.takeN(messages, 2), [
        { type: "logs", data: { entries: [{ t: start, m: "one\n" }], size: terminal } },
        { type: "logs", data: { entries: [{ t: start, m: "two\n" }], size: null } }
      ])
      // The client with no socket is dropped as the log is written.
      assert.deepStrictEqual(yield* subscribers, Option.some(["x"]))
      // `enabled` is read as Python takes truth.
      yield* subscribe('{"clientId":"x","enabled":0}')
      assert.deepStrictEqual(yield* subscribers, Option.some([]))
      yield* fake.log("three\n")
      assert.strictEqual(yield* Queue.size(messages), 0)
    })
  )

  it.effect("drops a client whose later socket closed, though an earlier one is open", () =>
    Effect.gen(function* () {
      yield* greeted("?clientId=x")
      yield* Effect.scoped(Effect.andThen(greeted("?clientId=x"), untilOpen(["x", "x"])))
      yield* untilOpen(["x"])
      yield* subscribe('{"clientId":"x","enabled":true}')
      yield* (yield* FakeComfy.Fake).log("one\n")
      assert.deepStrictEqual(yield* subscribers, Option.some([]))
    })
  )

  it.effect.each<readonly [body: string, status: number]>([
    ["not json", 500],
    ["[]", 500],
    ['{"enabled":true}', 500],
    ['{"clientId":"x"}', 500],
    // An id that Python's set cannot hold, and one that names no socket.
    ['{"clientId":["x"],"enabled":true}', 500],
    ['{"clientId":1,"enabled":true}', 200]
  ])("has no subscriber after %s, answered with %s", ([body, status]) =>
    Effect.gen(function* () {
      assert.strictEqual(yield* subscribe(body), status)
      assert.deepStrictEqual(yield* subscribers, Option.some([]))
    })
  )
})
