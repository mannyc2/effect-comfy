import { assert, layer } from "@effect/vitest"
import { Array, Effect, Exit, Layer, Option, Order, Record, Ref, Schema, Stream, String } from "effect"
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

const scenario = (classType: string) => ({ "1": { class_type: classType, inputs: {} } })

const plain = (prefix: string) => ({ "1": { class_type: "SaveImage", inputs: { filename_prefix: prefix } } })

const postJson = (url: string, body: unknown) =>
  Effect.flatMap(ComfyConnection.ComfyConnection, (connection) =>
    connection.http.execute(HttpClientRequest.bodyJsonUnsafe(HttpClientRequest.post(url), body))
  )

const postPrompt = (prompt: unknown) => postJson("/prompt", { prompt })

const get = (url: string) => Effect.flatMap(ComfyConnection.ComfyConnection, (connection) => connection.http.get(url))

const History = Schema.Record(Schema.String, Schema.Unknown)

const historyKeys = (url: string) =>
  Effect.flatMap(get(url), (response) =>
    Effect.map(
      Effect.flatMap(response.json, (body) => Schema.decodeUnknownEffect(History)(body)),
      (history) => Record.keys(history)
    )
  )

const Accepted = Schema.Struct({ prompt_id: Schema.String })

const queuedId = (prompt: unknown, promptId?: string) =>
  Effect.flatMap(postJson("/prompt", { prompt, prompt_id: promptId }), (response) =>
    Effect.map(
      Effect.flatMap(response.json, (body) => Schema.decodeUnknownEffect(Accepted)(body)),
      (accepted) => accepted.prompt_id
    )
  )

const finished = (promptId: string) =>
  Effect.flatMap(ComfyClient.ComfyClient, (comfy) =>
    Stream.runDrain(comfy("WatchPrompt", { promptId: ComfySchema.PromptId.make(promptId) }))
  )

const zeros = (count: number) =>
  Array.join(
    Array.makeBy(count, () => "0"),
    ""
  )

const Listing = Schema.Array(Schema.Struct({ name: Schema.String, path: Schema.String, type: Schema.String }))

// What a request through the fake's connection came to: its status, or
// `dropped` when the connection lost it.
const outcome = <E, R>(response: Effect.Effect<{ readonly status: number }, E, R>) =>
  Effect.map(Effect.exit(response), (exit) =>
    Exit.match(exit, {
      onSuccess: (answer) => `${answer.status}`,
      onFailure: () => "dropped"
    })
  )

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
      const rejected = yield* postPrompt(scenario("BadNode"))
      assert.strictEqual(rejected.status, 400)
      const dropped = yield* postPrompt(scenario("DropsReply")).pipe(Effect.flip)
      assert.instanceOf(dropped.reason, HttpClientError.TransportError)
    }).pipe(Effect.scoped)
  )

  it.effect("loses each DropsRequest prompt's first POST /prompt: by prompt id, or by body without one", () =>
    Effect.gen(function* () {
      const [first, second] = [yield* ComfySchema.randomPromptId, yield* ComfySchema.randomPromptId]
      const sends = [
        { prompt: scenario("DropsRequest"), prompt_id: first },
        { prompt: scenario("DropsRequest"), prompt_id: first },
        { prompt: scenario("DropsRequest"), prompt_id: second },
        { prompt: scenario("DropsRequest"), prompt_id: second },
        { prompt: scenario("DropsRequest") },
        { prompt: scenario("DropsRequest") },
        { prompt: { ...scenario("DropsRequest"), "2": { class_type: "SaveImage", inputs: {} } } }
      ]
      const outcomes = yield* Effect.forEach(sends, (body) => outcome(postJson("/prompt", body)))
      assert.deepStrictEqual(outcomes, ["dropped", "200", "dropped", "200", "dropped", "200", "dropped"])
    }).pipe(Effect.scoped)
  )

  it.effect("loses only requests that queue a prompt, whatever another request's body holds", () =>
    Effect.gen(function* () {
      const fake = yield* FakeComfy.Fake
      const outcomes = yield* Effect.forEach(["DropsRequest", "DropsReply"], (classType) =>
        outcome(postJson(`/userdata/workflows%2F${classType}.json`, { prompt: scenario(classType) }))
      )
      assert.deepStrictEqual(outcomes, ["200", "200"])
      const files = yield* Ref.get(fake.files)
      assert.deepStrictEqual(
        Record.get(files, "workflows/DropsReply.json"),
        Option.some({ prompt: scenario("DropsReply") })
      )
      assert.isTrue(Record.has(files, "workflows/DropsRequest.json"))
    }).pipe(Effect.scoped)
  )
})

layer(Env, { buildPerTest: true })("FakeComfy queue", (it) => {
  it.effect("gives each prompt sent without an id its own, as ComfyUI does, and runs them all", () =>
    Effect.gen(function* () {
      const fake = yield* FakeComfy.Fake
      // The busy prompt keeps the others pending together until released.
      const busy = yield* queuedId(scenario("Busy"), yield* ComfySchema.randomPromptId)
      const ids = yield* Effect.forEach(["first", "second"], (prefix) => queuedId(plain(prefix)))
      assert.isTrue(Array.every(ids, (id) => Schema.is(ComfySchema.NewPromptId)(id)))
      assert.notStrictEqual(ids[0], ids[1])
      yield* fake.release
      yield* Effect.forEach([busy, ...ids], (id) => finished(id))
      assert.deepStrictEqual(yield* historyKeys("/history"), [busy, ...ids])
    }).pipe(Effect.scoped)
  )

  it.effect("runs the next prompt at once when a waiting one is deleted from the queue", () =>
    Effect.gen(function* () {
      const waiting = yield* queuedId(scenario("Waits"), yield* ComfySchema.randomPromptId)
      const next = yield* queuedId(plain("next"), yield* ComfySchema.randomPromptId)
      yield* postJson("/queue", { delete: [waiting] })
      // Never released: the deleted prompt no longer holds up the one behind it.
      yield* finished(next)
      assert.deepStrictEqual(yield* historyKeys("/history"), [next])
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

  it.effect("keeps the history in the order prompts finished, integer-like ids too, as ComfyUI's dict does", () =>
    Effect.gen(function* () {
      const uuid = yield* queuedId(plain("uuid"), yield* ComfySchema.randomPromptId)
      yield* queuedId(plain("two"), "2")
      yield* finished("2")
      assert.deepStrictEqual(yield* historyKeys("/history?max_items=1"), ["2"])
      assert.deepStrictEqual(yield* historyKeys("/history/2"), ["2"])
      assert.deepStrictEqual(yield* historyKeys(`/history/${uuid}`), [uuid])
      // Parsed into an object, the keys would come back integer-like first,
      // so read their order from the text.
      const text = yield* (yield* get("/history")).text
      const at = (id: string) => String.indexOf(`"${id}":{"prompt":`)(text)
      assert.isTrue(Option.exists(Option.all([at(uuid), at("2")]), ([early, late]) => early < late))
    }).pipe(Effect.scoped)
  )

  it.effect("reads max_items as Python's int() does, and fails on other text as ComfyUI does", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const [first, second] = [yield* ComfySchema.randomPromptId, yield* ComfySchema.randomPromptId]
      yield* Effect.forEach([first, second], (promptId) =>
        Stream.runDrain(comfy("Run", { workflow: plain(promptId), promptId }))
      )
      const both = [first, second]
      const cases: ReadonlyArray<readonly [query: string, kept: ReadonlyArray<string>]> = [
        ["max_items=%201%20", [second]],
        ["max_items=%2B1", [second]],
        ["max_items=2", both],
        ["max_items=1_0", both],
        ["max_items=99999999999999999999", both],
        // ComfyUI's `get_history` keeps the newest `max_items`: none at all
        // for 0 or less.
        ["max_items=0", []],
        ["max_items=-0", []],
        ["max_items=-1", []],
        // aiohttp's `query.get` reads the first of a repeated parameter.
        ["max_items=1&max_items=5", [second]],
        // Decimal digits of any script: Arabic-Indic one, fullwidth two, and
        // double-struck one, whose run of ten follows four others.
        ["max_items=%D9%A1", [second]],
        ["max_items=%EF%BC%92", both],
        ["max_items=%F0%9D%9F%99", [second]],
        // The whitespace `int()` strips: an em space and U+0085.
        ["max_items=%E2%80%831%C2%85", [second]],
        [`max_items=${zeros(4299)}1`, [second]]
      ]
      yield* Effect.forEach(cases, ([query, kept]) =>
        Effect.map(historyKeys(`/history?${query}`), (keys) => assert.deepStrictEqual(keys, kept, query))
      )
      const statuses = yield* Effect.forEach(
        [
          "abc",
          "0x10",
          "1e3",
          "1.5",
          "",
          "1__0",
          "_1",
          "1_",
          "-%201",
          // U+FEFF, which JavaScript's `\s` takes for a space and Python does
          // not, and U+001C, which `str.isspace` takes but `int()` does not strip.
          "%EF%BB%BF1",
          "%1C1",
          // One digit past the 4300 Python converts.
          `${zeros(4300)}1`
        ],
        (text) => Effect.map(get(`/history?max_items=${text}`), (response) => response.status)
      )
      assert.deepStrictEqual(
        statuses,
        Array.makeBy(12, () => 500)
      )
    }).pipe(Effect.scoped)
  )
})
