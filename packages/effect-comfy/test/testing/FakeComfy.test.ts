import { assert, layer } from "@effect/vitest"
import { Array, Effect, Exit, Layer, Option, Order, Record, Ref, Schema, Stream, String } from "effect"
import { HttpClientError, HttpClientRequest } from "effect/http"
import { Socket } from "effect/socket"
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

// History entries, each with its queue item: number, prompt id, prompt, ...
const Entries = Schema.Record(Schema.String, Schema.Struct({ prompt: Schema.Array(Schema.Unknown) }))

const queuedId = (prompt: unknown, promptId?: string) =>
  Effect.flatMap(postJson("/prompt", { prompt, prompt_id: promptId }), (response) =>
    Effect.map(
      Effect.flatMap(response.json, (body) => Schema.decodeUnknownEffect(Accepted)(body)),
      (accepted) => accepted.prompt_id
    )
  )

// A request's status and JSON body.
const answer = <E, R>(
  request: Effect.Effect<{ readonly status: number; readonly json: Effect.Effect<unknown, E> }, E, R>
) => Effect.flatMap(request, (response) => Effect.map(response.json, (body) => ({ status: response.status, body })))

// What ComfyUI answers a prompt it queued under an id it made.
const acceptedAs = (number: number) =>
  Schema.is(
    Schema.Struct({
      prompt_id: ComfySchema.NewPromptId,
      number: Schema.Literal(number),
      node_errors: Schema.Struct({})
    })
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

const statusAt = (url: string) => Effect.map(get(url), (response) => response.status)

const jsonAt = (url: string) => Effect.flatMap(get(url), (response) => response.json)

const Names = Schema.Array(Schema.String)

const Listing = Schema.Array(Schema.Struct({ name: Schema.String, path: Schema.String, type: Schema.String }))

const Status = Schema.fromJsonString(
  Schema.Struct({ type: Schema.Literal("status"), data: Schema.Struct({ sid: Schema.String }) })
)

// The client id the fake greets a socket opened with this query by.
const greetedAs = (query: string) =>
  Effect.gen(function* () {
    const { baseUrl } = yield* ComfyConnection.ComfyConnection
    const url = new URL(`/ws${query}`, baseUrl)
    url.protocol = "ws:"
    const socket = yield* Socket.makeWebSocket(url.href)
    const reader = yield* socket.reader
    const [greeting] = yield* reader.pull
    const status = yield* Schema.decodeUnknownEffect(Status)(greeting)
    return status.data.sid
  })

// What a request through the fake's connection came to: its status, or
// `dropped` when the connection lost it.
const outcome = <E, R>(request: Effect.Effect<{ readonly status: number }, E, R>) =>
  Effect.map(Effect.exit(request), (exit) =>
    Exit.match(exit, {
      onSuccess: (response) => `${response.status}`,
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

  it.effect("refuses a prompt id that is not a lowercase UUID, as ComfyUI's validate_job_id does", () =>
    Effect.gen(function* () {
      const invalid = {
        error: {
          type: "invalid_prompt_id",
          message: "prompt_id must be a valid UUID",
          details:
            "prompt_id must be a UUID string in canonical lowercase hyphenated form; omit it to let the server generate one",
          extra_info: {}
        },
        node_errors: {}
      }
      const id = yield* ComfySchema.randomPromptId
      const refused = yield* Effect.forEach(
        ["2", "fake-success", String.toUpperCase(id), `{${id}}`, String.replaceAll("-", "")(id), 7],
        (promptId) => answer(postJson("/prompt", { prompt: plain("bad id"), prompt_id: promptId }))
      )
      assert.deepStrictEqual(
        refused,
        Array.makeBy(6, () => ({ status: 400, body: invalid }))
      )
      // Any version and variant will do, the nil UUID too; a null id is ComfyUI's to make.
      const nil = "00000000-0000-0000-0000-000000000000"
      assert.deepStrictEqual(yield* answer(postJson("/prompt", { prompt: plain("nil"), prompt_id: nil })), {
        status: 200,
        body: { prompt_id: nil, number: 6, node_errors: {} }
      })
      const minted = yield* answer(postJson("/prompt", { prompt: plain("null"), prompt_id: null }))
      assert.isTrue(minted.status === 200 && acceptedAs(7)(minted.body))
      assert.deepStrictEqual(yield* answer(postJson("/prompt", { prompt_id: nil })), {
        status: 400,
        body: {
          error: { type: "no_prompt", message: "No prompt provided", details: "No prompt provided", extra_info: {} },
          node_errors: {}
        }
      })
      // A refused body used up its number, as in ComfyUI.
      const after = yield* answer(postJson("/prompt", { prompt: plain("after") }))
      assert.isTrue(after.status === 200 && acceptedAs(9)(after.body))
    }).pipe(Effect.scoped)
  )

  it.effect("deletes one queued prompt per id it is sent, as ComfyUI's delete_queue_item does", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const waiting = yield* queuedId(scenario("Waits"), yield* ComfySchema.randomPromptId)
      const twice = yield* ComfySchema.randomPromptId
      yield* Effect.forEach(["a", "b"], (prefix) => queuedId(plain(prefix), twice))
      const pending = Effect.map(comfy("GetQueue", undefined), (queue) =>
        Array.sort(
          Array.map(queue.pending, (entry): string => entry.promptId),
          Order.String
        )
      )
      yield* postJson("/queue", { delete: [twice] })
      assert.deepStrictEqual(yield* pending, Array.sort([waiting, twice], Order.String))
      yield* postJson("/queue", { delete: [twice, twice] })
      assert.deepStrictEqual(yield* pending, [waiting])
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

  // Prompt ids are UUIDs, which are never integer-like, so the order an
  // object would give them is not at risk; an id that runs again is.
  it.effect("keeps a prompt id that runs again where it first finished, as ComfyUI's dict does", () =>
    Effect.gen(function* () {
      const [first, second, third] = [
        yield* ComfySchema.randomPromptId,
        yield* ComfySchema.randomPromptId,
        yield* ComfySchema.randomPromptId
      ]
      yield* queuedId(plain("first"), first)
      yield* queuedId(plain("second"), second)
      yield* queuedId(plain("first, again"), first)
      yield* queuedId(plain("third"), third)
      // One prompt runs at a time, in order, so the others are over too.
      yield* finished(third)
      assert.deepStrictEqual(yield* historyKeys("/history"), [first, second, third])
      assert.deepStrictEqual(yield* historyKeys("/history?max_items=2"), [second, third])
      const entries = yield* Effect.flatMap(get(`/history/${first}`), (response) =>
        Effect.flatMap(response.json, (body) => Schema.decodeUnknownEffect(Entries)(body))
      )
      // The entry is the second run's, which was queued third, as number 2.
      assert.deepStrictEqual(
        Option.flatMap(Record.get(entries, first), (entry) => Array.head(entry.prompt)),
        Option.some(2)
      )
    }).pipe(Effect.scoped)
  )

  it.effect("reads offset with max_items as ComfyUI's get_history does, both with Python's int()", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const [a, b, c] = [
        yield* ComfySchema.randomPromptId,
        yield* ComfySchema.randomPromptId,
        yield* ComfySchema.randomPromptId
      ]
      yield* Effect.forEach([a, b, c], (promptId) =>
        Stream.runDrain(comfy("Run", { workflow: plain(promptId), promptId }))
      )
      const cases: ReadonlyArray<readonly [query: string, kept: ReadonlyArray<string>]> = [
        ["offset=1", [b, c]],
        ["offset=1&max_items=1", [b]],
        // It counts the entries only after adding one, so it keeps one at least.
        ["offset=0&max_items=0", [a]],
        ["offset=2&max_items=-1", [c]],
        // A negative offset, -1 when absent, means the newest max_items.
        ["offset=-2", [a, b, c]],
        ["offset=-2&max_items=1", [c]],
        ["offset=5", []],
        ["offset=%2B1", [b, c]],
        ["offset=%20%D9%A1", [b, c]],
        ["offset=1&offset=2", [b, c]]
      ]
      yield* Effect.forEach(cases, ([query, kept]) =>
        Effect.map(historyKeys(`/history?${query}`), (keys) => assert.deepStrictEqual(keys, kept, query))
      )
      const statuses = yield* Effect.forEach(
        ["offset=abc", "offset=1.5", "offset=", "max_items=abc&offset=1", "max_items=1&offset=abc"],
        (query) => Effect.map(get(`/history?${query}`), (response) => response.status)
      )
      assert.deepStrictEqual(statuses, [500, 500, 500, 500, 500])
    }).pipe(Effect.scoped)
  )

  it.effect("reads every query parameter as aiohttp's query.get does: the first of a repeated one", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* jsonAt("/userdata?dir=workflows&dir=nope"), [
        "txt2img.json",
        ".index.json",
        "notes.txt"
      ])
      // ComfyUI's flags are `.lower() == "true"`.
      assert.isTrue(
        Array.contains(
          yield* Schema.decodeUnknownEffect(Names)(yield* jsonAt("/userdata?dir=workflows&recurse=TRUE&recurse=false")),
          "api/upscale.json"
        )
      )
      assert.isTrue(
        Schema.is(Schema.Array(Schema.Struct({ path: Schema.String, size: Schema.Finite })))(
          yield* jsonAt("/userdata?dir=workflows&full_info=True&full_info=false")
        )
      )
      assert.isTrue(
        Schema.is(Schema.Array(Schema.Array(Schema.String)))(
          yield* jsonAt("/userdata?dir=workflows&split=true&split=false")
        )
      )
      assert.strictEqual(yield* statusAt("/v2/userdata?path=workflows&path=nope"), 200)
      const saved = yield* answer(postJson("/userdata/workflows%2Fnew.json?full_info=true&full_info=false", {}))
      assert.deepInclude(saved, { status: 200 })
      assert.isTrue(Schema.is(Schema.Struct({ path: Schema.String, size: Schema.Finite }))(saved.body))
      assert.strictEqual(
        (yield* postJson("/userdata/workflows%2Fnew.json?overwrite=false&overwrite=true", {})).status,
        409
      )
      assert.deepStrictEqual(
        yield* Effect.forEach(
          [
            `/view?filename=${FakeComfy.outputImage.filename}&filename=nope.png&type=output&type=nope&subfolder=&subfolder=nope`,
            "/view?filename=nope.png&filename=" + FakeComfy.outputImage.filename,
            // ComfyUI answers a request that names no file with a 404, an empty name with a 400.
            "/view",
            "/view?filename=",
            // and a listing without a folder with a 400.
            "/userdata"
          ],
          (url) => statusAt(url)
        ),
        [200, 404, 404, 400, 400]
      )
      assert.strictEqual(yield* greetedAs("?clientId=first&clientId=second"), "first")
      // ComfyUI names a socket that names itself nothing with `uuid.uuid4().hex`.
      assert.match(yield* greetedAs(""), /^[0-9a-f]{32}$/)
      assert.match(yield* greetedAs("?clientId="), /^[0-9a-f]{32}$/)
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
