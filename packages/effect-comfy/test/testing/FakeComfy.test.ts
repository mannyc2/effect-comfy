import { assert, layer } from "@effect/vitest"
import { Array, Effect, Layer, Option, Order, Record, Ref, Schema, Stream } from "effect"
import { HttpClientError, HttpClientRequest } from "effect/http"
import { ComfyClient, ComfyConnection, ComfyHandlers, ComfySchema } from "../../src/index.ts"
import { FakeComfy } from "../../src/testing/index.ts"
import { FakeComfyNode } from "../FakeComfyNode.ts"

const Env = Layer.mergeAll(ComfyHandlers.layer, ComfyClient.layerFromConnection).pipe(Layer.provideMerge(FakeComfyNode))

// Every word that names a scenario, where none of them is a class type.
const scenarioWords = "Waits Fails Interrupted Busy BadNode DropsRequest DropsReply"

const wordyWorkflow = {
  "3": {
    class_type: "BusyBoxLoader",
    inputs: { text: scenarioWords, image: `${scenarioWords}.png` },
    _meta: { title: scenarioWords }
  },
  "9": { class_type: "SaveImage", inputs: { images: ["3", 0], filename_prefix: "Fails" } }
}

const postPrompt = (prompt: unknown) =>
  Effect.flatMap(ComfyConnection.ComfyConnection, (connection) =>
    connection.http.execute(HttpClientRequest.bodyJsonUnsafe(HttpClientRequest.post("/prompt"), { prompt }))
  )

const get = (url: string) => Effect.flatMap(ComfyConnection.ComfyConnection, (connection) => connection.http.get(url))

const History = Schema.Record(Schema.String, Schema.Unknown)

const Listing = Schema.Array(Schema.Struct({ name: Schema.String, path: Schema.String, type: Schema.String }))

layer(Env, { buildPerTest: true })("FakeComfy scenarios", (it) => {
  it.effect("ignores the scenario words outside class types: in inputs, titles and other class names", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const events = yield* Stream.runCollect(comfy("Run", { workflow: wordyWorkflow }))
      assert.isTrue(Option.exists(Array.last(events), (event) => ComfySchema.RunEvent.guards.Succeeded(event)))
      const response = yield* postPrompt(wordyWorkflow)
      assert.strictEqual(response.status, 200)
    }).pipe(Effect.scoped)
  )

  it.effect("fires on a node's class type", () =>
    Effect.gen(function* () {
      const rejected = yield* postPrompt({ "1": { class_type: "BadNode", inputs: {} } })
      assert.strictEqual(rejected.status, 400)
      const dropped = yield* postPrompt({ "1": { class_type: "DropsReply", inputs: {} } }).pipe(Effect.flip)
      assert.instanceOf(dropped.reason, HttpClientError.TransportError)
    }).pipe(Effect.scoped)
  )
})

layer(Env, { buildPerTest: true })("FakeComfy user data and history", (it) => {
  it.effect("lists each folder once, by its whole path from the user's folder", () =>
    Effect.gen(function* () {
      const fake = yield* FakeComfy.Fake
      yield* Ref.set(fake.files, { "workflows/a/b/c.json": {}, "workflows/a/d.json": {} })
      const response = yield* get("/v2/userdata?path=workflows")
      const listed = yield* Schema.decodeUnknownEffect(Listing)(yield* response.json)
      // Neither ComfyUI's `os.walk` nor the fake promises an order, so compare sorted.
      assert.deepStrictEqual(
        Array.map(
          Array.sortWith(listed, (entry) => entry.path, Order.String),
          (entry) => [entry.type, entry.name, entry.path]
        ),
        [
          ["directory", "a", "workflows/a"],
          ["directory", "b", "workflows/a/b"],
          ["file", "c.json", "workflows/a/b/c.json"],
          ["file", "d.json", "workflows/a/d.json"]
        ]
      )
    }).pipe(Effect.scoped)
  )

  it.effect("reads max_items as Python's int() does, and fails on other text as ComfyUI does", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      yield* Effect.forEach(["first", "second"], (prefix) =>
        Stream.runDrain(
          comfy("Run", { workflow: { "1": { class_type: "SaveImage", inputs: { filename_prefix: prefix } } } })
        )
      )
      const all = yield* Schema.decodeUnknownEffect(History)(yield* (yield* get("/history")).json)
      const latest = yield* get("/history?max_items=%201%20")
      assert.strictEqual(latest.status, 200)
      const entries = yield* Schema.decodeUnknownEffect(History)(yield* latest.json)
      assert.deepStrictEqual(Record.keys(entries), Array.takeRight(Record.keys(all), 1))
      const statuses = yield* Effect.forEach(["abc", "0x10", "1e3", "1.5", ""], (text) =>
        Effect.map(get(`/history?max_items=${text}`), (response) => response.status)
      )
      assert.deepStrictEqual(statuses, [500, 500, 500, 500, 500])
    }).pipe(Effect.scoped)
  )
})
