import { NodeHttpServer } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import {
  Array,
  Bytes,
  Duration,
  Effect,
  Exit,
  Fiber,
  Layer,
  MutableRef,
  Option,
  Order,
  Predicate,
  PubSub,
  Queue,
  Record,
  Ref,
  References,
  Result,
  Scheduler,
  Schema,
  Scope,
  Stream,
  String,
  SubscriptionRef
} from "effect"
import { HttpClient, HttpClientError, HttpClientRequest, type HttpServerError } from "effect/http"
import { Socket } from "effect/socket"
import { TestClock } from "effect/testing"
import { ComfyClient, ComfyConnection, ComfyError, ComfyEvents, ComfyHandlers, ComfySchema } from "../../src/index.ts"
import { FakeComfy, Samples } from "../../src/testing/index.ts"
import * as Png from "../../src/testing/internal/png.ts"
import { FakeComfyNode, fakeComfyNodeWith } from "../FakeComfyNode.ts"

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

const execute = (request: HttpClientRequest.HttpClientRequest) =>
  Effect.flatMap(ComfyConnection.ComfyConnection, (connection) => connection.http.execute(request))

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

// A request's status and text body.
const textOf = <E, R>(
  request: Effect.Effect<{ readonly status: number; readonly text: Effect.Effect<string, E> }, E, R>
) => Effect.flatMap(request, (response) => Effect.map(response.text, (text) => [response.status, text] as const))

const serverError = [500, "500 Internal Server Error\n\nServer got itself in trouble"] as const

// Queue items, as `GET /queue` lists them: number, prompt id, prompt, ...
const QueueItems = Schema.Array(Schema.TupleWithRest(Schema.Tuple([Schema.Finite, Schema.String]), [Schema.Unknown]))

const Queued = Schema.Struct({ queue_running: QueueItems, queue_pending: QueueItems })

const jsonAt = (url: string) => Effect.flatMap(get(url), (response) => response.json)

// The extra_data of each prompt `GET /queue` lists as pending, after its number, id and workflow.
const QueuedExtraData = Schema.Struct({
  queue_pending: Schema.Array(
    Schema.Tuple([
      Schema.Unknown,
      Schema.String,
      Schema.Unknown,
      Schema.Record(Schema.String, Schema.Unknown),
      Schema.Unknown
    ])
  )
})

// A history entry's queue item: number, prompt id, workflow, extra_data, outputs to run.
const HistoryExtraData = Schema.Record(
  Schema.String,
  Schema.Struct({
    prompt: Schema.Tuple([
      Schema.Unknown,
      Schema.Unknown,
      Schema.Unknown,
      Schema.Record(Schema.String, Schema.Unknown),
      Schema.Unknown
    ])
  })
)

const JobExtraData = Schema.Struct({
  create_time: Schema.Finite,
  workflow: Schema.Struct({ extra_data: Schema.Record(Schema.String, Schema.Unknown) })
})

// Queues a prompt that waits for `release`, with the `Comfy-Usage-Source` header `tests`.
const queueWaiting = (promptId: string, body: Readonly<Record<string, unknown>>) =>
  execute(
    HttpClientRequest.post("/prompt").pipe(
      HttpClientRequest.setHeader("Comfy-Usage-Source", "tests"),
      HttpClientRequest.bodyJsonUnsafe({ ...body, prompt: scenario("Waits"), prompt_id: promptId })
    )
  )

const xs = (count: number) => String.repeat("x", count)

const withId = (workflowId: string) => ({ workflow_id: workflowId })

// A prompt body whose editor workflow has this id.
const fromWorkflow = (workflowId: string) => ({ extra_data: { extra_pnginfo: { workflow: { id: workflowId } } } })

const Listing = Schema.Array(Schema.Struct({ name: Schema.String, path: Schema.String, type: Schema.String }))

const view = (query: string) => statusAt(`/view?filename=${query}`)

const listing = (dir: string) => textOf(get(`/userdata?dir=${dir}`))

// Saves a file at a user data path, sent as this encoded segment: what
// ComfyUI answers, the path it saved at.
const saveAt = (segment: string) =>
  answer(execute(HttpClientRequest.post(`/userdata/${segment}`).pipe(HttpClientRequest.bodyText("{}"))))

// What `GET /v2/userdata` lists, a folder marked as one.
const walked = (query: string) =>
  Effect.flatMap(jsonAt(`/v2/userdata${query}`), (body) =>
    Effect.map(Schema.decodeUnknownEffect(Listing)(body), (listed) =>
      Array.map(listed, (entry) => `${entry.type === "directory" ? "dir " : ""}${entry.path}`)
    )
  )

// The number and id of each pending prompt, in the order `GET /queue` lists them.
const pendingAt = Effect.flatMap(jsonAt("/queue"), (body) =>
  Effect.map(Schema.decodeUnknownEffect(Queued)(body), (queue) =>
    Array.map(queue.queue_pending, ([number, promptId]) => [number, promptId] as const)
  )
)

// The ids of the running prompts.
const runningAt = Effect.flatMap(jsonAt("/queue"), (body) =>
  Effect.map(Schema.decodeUnknownEffect(Queued)(body), (queue) =>
    Array.map(queue.queue_running, ([, promptId]) => promptId)
  )
)

const Names = Schema.Array(Schema.String)

const NodeClasses = Schema.Record(Schema.String, Schema.Unknown)

const WithInputs = Schema.Struct({ input: Schema.Struct({ required: Schema.Record(Schema.String, Schema.Unknown) }) })

const Combo = Schema.TupleWithRest(Schema.Tuple([Names]), [Schema.Unknown])

// The choices of a node class's combo input, as an `/object_info` route
// sends them.
const choicesAt = (url: string, nodeClass: string, input: string) =>
  Effect.gen(function* () {
    const classes = yield* Schema.decodeUnknownEffect(NodeClasses)(yield* jsonAt(url))
    const definition = yield* Schema.decodeUnknownEffect(WithInputs)(
      Option.getOrUndefined(Record.get(classes, nodeClass))
    )
    const [choices] = yield* Schema.decodeUnknownEffect(Combo)(
      Option.getOrUndefined(Record.get(definition.input.required, input))
    )
    return choices
  })

const Status = Schema.fromJsonString(
  Schema.Struct({ type: Schema.Literal("status"), data: Schema.Struct({ sid: Schema.String }) })
)

// A WebSocket to the fake, opened with this query, which closes with the
// scope: its reader.
const connect = (query: string) =>
  Effect.gen(function* () {
    const { baseUrl } = yield* ComfyConnection.ComfyConnection
    const url = new URL(`/ws${query}`, baseUrl)
    url.protocol = "ws:"
    const socket = yield* Socket.makeWebSocket(url.href)
    return yield* socket.reader
  })

// A WebSocket to the fake, opened with this query and greeted, which closes
// with the scope: its reader, and the client id the fake greeted it by.
const greeted = (query: string) =>
  Effect.gen(function* () {
    const reader = yield* connect(query)
    const [greeting] = yield* reader.pull
    const status = yield* Schema.decodeUnknownEffect(Status)(greeting)
    return { reader, clientId: status.data.sid }
  })

const greetedAs = (query: string) => Effect.map(greeted(query), (socket) => socket.clientId)

// The text messages a socket gets, from now until it closes.
const textMessages = (reader: Socket.Reader) =>
  Stream.filter(Stream.flattenIterable(Stream.fromEffectRepeat(reader.pull)), (message) => Predicate.isString(message))

const Message = Schema.fromJsonString(Schema.Struct({ type: Schema.String, data: Schema.Unknown }))

// The JSON messages a socket gets, from now until it closes.
const messagesOf = (reader: Socket.Reader) =>
  Stream.mapEffect(textMessages(reader), (text) => Schema.decodeEffect(Message)(text))

// The types of the first messages a socket gets, with the data of each
// `executing`.
const firstMessages = (reader: Socket.Reader, count: number) =>
  Effect.map(Stream.runCollect(Stream.take(messagesOf(reader), count)), (messages) =>
    Array.map(messages, (message) => (message.type === "executing" ? [message.type, message.data] : message.type))
  )

// The types of the messages kept in a prompt's history entry.
const HistoryMessages = Schema.Record(
  Schema.String,
  Schema.Struct({ status: Schema.Struct({ messages: Schema.Array(Schema.Tuple([Schema.String, Schema.Unknown])) }) })
)

const historyMessages = (promptId: string) =>
  Effect.gen(function* () {
    const entries = yield* Schema.decodeUnknownEffect(HistoryMessages)(yield* jsonAt(`/history/${promptId}`))
    return Option.match(Record.get(entries, promptId), {
      onNone: () => [],
      onSome: (entry) => Array.map(entry.status.messages, ([type]) => type)
    })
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

// The fake on @effect/platform-node's test server, whose `HttpClient` reaches
// the server by a path.
const OnTestServer = FakeComfy.layer.pipe(Layer.provideMerge(NodeHttpServer.layerTest))

layer(OnTestServer)("FakeComfy beside the caller's services", (it) => {
  it.effect("leaves the caller's HttpClient as it is, and keeps the one that loses requests to its connection", () =>
    Effect.gen(function* () {
      assert.strictEqual((yield* HttpClient.get("/system_stats")).status, 200)
      const lost = yield* Effect.flip(postPrompt(scenario("DropsReply")))
      assert.instanceOf(lost.reason, HttpClientError.TransportError)
    })
  )
})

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
      const files = yield* fake.files
      assert.deepStrictEqual(
        Record.get(files, "workflows/DropsReply.json"),
        Option.some({ prompt: scenario("DropsReply") })
      )
      assert.isTrue(Record.has(files, "workflows/DropsRequest.json"))
    }).pipe(Effect.scoped)
  )
})

// ComfyUI's issue for an image loader whose file is not there: what
// `LoadImage.VALIDATE_INPUTS` returns, as `validate_inputs` reports it.
const invalidImage = (image: string) => ({
  type: "custom_validation_failed",
  message: "Custom validation failed for node",
  details: `image - Invalid image file: ${image}`,
  extra_info: { input_name: "image" }
})

const refusedForFiles = (nodeErrors: Readonly<Record<string, unknown>>) => ({
  status: 400,
  body: {
    error: {
      type: "prompt_outputs_failed_validation",
      message: "Prompt outputs failed validation",
      // The issues of the outputs themselves, and a `SaveImage` has none.
      details: "",
      extra_info: {}
    },
    node_errors: nodeErrors
  }
})

// Two images loaded and saved apart, as two edits in one prompt.
const twoLoads = (first: string, second: string) => ({
  "1": { class_type: "LoadImage", inputs: { image: first } },
  "2": { class_type: "SaveImage", inputs: { images: ["1", 0], filename_prefix: "first" } },
  "5": { class_type: "LoadImage", inputs: { image: second } },
  "6": { class_type: "SaveImage", inputs: { images: ["5", 0], filename_prefix: "second" } }
})

const nodeErrorsOf = (body: unknown) =>
  Option.getOrUndefined(
    Schema.decodeUnknownOption(Schema.Struct({ node_errors: Schema.Record(Schema.String, Schema.Unknown) }))(body)
  )?.node_errors

layer(Env, { buildPerTest: true })("FakeComfy file checks, as ComfyUI 0.46.4's LoadImage", (it) => {
  it.effect("refuses a prompt whose every output loads a file the server lacks, with ComfyUI's report", () =>
    Effect.gen(function* () {
      const refused = yield* answer(
        postPrompt({
          "1": { class_type: "LoadImage", inputs: { image: "gone.png" } },
          "2": { class_type: "SaveImage", inputs: { images: ["1", 0], filename_prefix: "a" } },
          "3": { class_type: "LoadImageMask", inputs: { image: "mask.png", channel: "alpha" } },
          "4": { class_type: "SaveImage", inputs: { images: ["3", 0], filename_prefix: "b" } }
        })
      )
      // As in ComfyUI, an output that fails is added to every node checked
      // so far that failed, not only to those it loads.
      assert.deepStrictEqual(
        refused,
        refusedForFiles({
          "1": { errors: [invalidImage("gone.png")], dependent_outputs: ["2", "4"], class_type: "LoadImage" },
          "3": { errors: [invalidImage("mask.png")], dependent_outputs: ["4"], class_type: "LoadImageMask" }
        })
      )
      assert.deepStrictEqual(yield* (yield* FakeComfy.Fake).submittedWorkflows, [])
    }).pipe(Effect.scoped)
  )

  it.effect("queues a prompt one of whose outputs passes, with the report on those that failed", () =>
    Effect.gen(function* () {
      const queued = yield* answer(postPrompt(twoLoads("gone.png", "cat.png")))
      assert.strictEqual(queued.status, 200)
      assert.deepStrictEqual(nodeErrorsOf(queued.body), {
        "1": { errors: [invalidImage("gone.png")], dependent_outputs: ["2"], class_type: "LoadImage" }
      })
      const comfy = yield* ComfyClient.ComfyClient
      const accepted = yield* comfy("QueuePrompt", { workflow: twoLoads("gone.png", "cat.png") })
      assert.deepStrictEqual(Record.keys(accepted.nodeErrors ?? {}), ["1"])
    }).pipe(Effect.scoped)
  )

  it.effect("finds a file as exists_annotated_filepath does: in its annotation's folder, never outside it", () =>
    Effect.gen(function* () {
      const cases: ReadonlyArray<readonly [image: string, status: number]> = [
        ["cat.png", 200],
        ["pets/../cat.png", 200],
        // Out of the input folder and back in.
        ["../input/cat.png", 200],
        [`${FakeComfy.outputImage.filename} [output]`, 200],
        ["cat.png [output]", 400],
        ["../input/cat.png [output]", 400],
        ["/ComfyUI/input/cat.png [output]", 400],
        // The input folder itself, which exists.
        ["", 200]
      ]
      const statuses = yield* Effect.forEach(cases, ([image]) =>
        Effect.map(postPrompt(twoLoads(image, image)), (response) => response.status)
      )
      assert.deepStrictEqual(
        statuses,
        Array.map(cases, ([, status]) => status)
      )
    }).pipe(Effect.scoped)
  )

  it.effect("checks only the loaders an output depends on, among the outputs the body names", () =>
    Effect.gen(function* () {
      const statuses = yield* Effect.forEach(
        [
          // No output node, which ComfyUI refuses for that and the fake queues.
          { prompt: { "1": { class_type: "LoadImage", inputs: { image: "gone.png" } } } },
          // A loader no output depends on.
          {
            prompt: {
              "1": { class_type: "LoadImage", inputs: { image: "gone.png" } },
              "2": { class_type: "SaveImage", inputs: { filename_prefix: "alone" } }
            }
          },
          // An output left out of the targets is not checked.
          { prompt: twoLoads("gone.png", "cat.png"), partial_execution_targets: ["6"] },
          { prompt: twoLoads("gone.png", "cat.png"), partial_execution_targets: ["2"] }
        ],
        (body) => answer(postJson("/prompt", body))
      )
      assert.deepStrictEqual(
        Array.map(statuses, (response) => [response.status, nodeErrorsOf(response.body)]),
        [
          [200, {}],
          [200, {}],
          [200, {}],
          [400, { "1": { errors: [invalidImage("gone.png")], dependent_outputs: ["2"], class_type: "LoadImage" } }]
        ]
      )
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
        ["2", "fake-success", String.toUpperCase(id), `{${id}}`, String.replaceAll(id, "-", ""), 7],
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
      const pending = Effect.map(comfy("GetQueue"), (queue) =>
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

  it.effect("runs prompts as ComfyUI's heap orders them, front ones first, and lists the heap as it holds them", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const fake = yield* FakeComfy.Fake
      // A Busy prompt holds the worker while the others are queued behind it.
      const busy = yield* ComfySchema.randomPromptId
      yield* comfy("QueuePrompt", { workflow: scenario("Busy"), promptId: busy })
      yield* Stream.runHead(Stream.filter(comfy("QueueStatus"), (queue) => queue.running.length === 1))
      const [a, b, c, d] = [
        yield* ComfySchema.randomPromptId,
        yield* ComfySchema.randomPromptId,
        yield* ComfySchema.randomPromptId,
        yield* ComfySchema.randomPromptId
      ]
      yield* queuedId(plain("a"), a)
      yield* queuedId(plain("b"), b)
      yield* postJson("/prompt", { prompt: plain("c"), prompt_id: c, front: true })
      yield* postJson("/prompt", { prompt: plain("d"), prompt_id: d, number: "1.5" })
      // Python's heapq pushed 1, 2, -3 and 1.5 into this list.
      assert.deepStrictEqual(yield* pendingAt, [
        [-3, c],
        [1.5, d],
        [1, a],
        [2, b]
      ])
      yield* fake.release
      yield* finished(b)
      assert.deepStrictEqual(yield* historyKeys("/history"), [busy, c, a, d, b])
    }).pipe(Effect.scoped)
  )

  it.effect("numbers a prompt by the number it is sent, as float() reads it, and else by its count", () =>
    Effect.gen(function* () {
      const numbered = (body: Record<string, unknown>) =>
        Effect.map(answer(postJson("/prompt", { prompt: plain("n"), ...body })), (sent) =>
          Schema.is(Schema.Struct({ number: Schema.Finite }))(sent.body) ? sent.body.number : sent.status
        )
      // `post_prompt` takes `float(number)`, and then does not count the prompt.
      assert.deepStrictEqual(
        yield* Effect.forEach([" 1_0.5e1 ", "\u0661.\u0665", true, 7, 2.5, "-3"], (number) => numbered({ number })),
        [105, 1.5, 1, 7, 2.5, -3]
      )
      assert.strictEqual(yield* numbered({}), 0)
      // What `float()` raises on fails the request; a body it refuses later still has no number of the count's.
      assert.deepStrictEqual(
        yield* Effect.forEach(["abc", "1__0", "0x10", "", null, [1], {}], (number) =>
          textOf(postJson("/prompt", { prompt: plain("n"), number }))
        ),
        Array.makeBy(7, () => serverError)
      )
      assert.strictEqual((yield* postJson("/prompt", { number: 1 })).status, 400)
      assert.strictEqual(yield* numbered({}), 1)
      // `float()` takes nan and infinities, which ComfyUI then writes as JSON has no words for.
      const written = yield* Effect.forEach(["nan", "-inf", "Infinity"], (number) =>
        Effect.map(textOf(postJson("/prompt", { prompt: plain("n"), number })), ([, text]) => text)
      )
      assert.deepStrictEqual(
        Array.map(Array.zip(written, ["NaN", "-Infinity", "Infinity"]), ([text, token]) =>
          String.includes(text, `"number":${token},`)
        ),
        [true, true, true]
      )
      // Without a number, `front` makes the count negative when Python takes it as true.
      const fronts: ReadonlyArray<readonly [front: unknown, number: number]> = [
        [true, -2],
        ["yes", -3],
        [[0], -4],
        [0, 5],
        ["", 6],
        [[], 7],
        [{}, 8],
        [null, 9]
      ]
      assert.deepStrictEqual(
        yield* Effect.forEach(fronts, ([front]) => numbered({ front })),
        Array.map(fronts, ([, number]) => number)
      )
    }).pipe(Effect.scoped)
  )
})

// Queues a Busy prompt and waits until `GET /queue` lists it as running.
const busyRunning = Effect.gen(function* () {
  const promptId = yield* ComfySchema.randomPromptId
  yield* postJson("/prompt", { prompt: scenario("Busy"), prompt_id: promptId })
  yield* Effect.repeat(runningAt, { until: (running) => Array.contains(running, promptId) })
  return promptId
})

// How a prompt ended: `succeeded`, `interrupted`, or `failed` otherwise.
const endedAs = (promptId: string) =>
  Effect.match(finished(promptId), {
    onSuccess: () => "succeeded",
    onFailure: (error) => (Schema.is(ComfyError.RunInterrupted)(error) ? "interrupted" : "failed")
  })

// Asks to interrupt a Busy prompt as soon as it runs, and tells how it ended.
const interruptedOnceRunning = Effect.flatMap(busyRunning, (promptId) =>
  Effect.andThen(postJson("/interrupt", { prompt_id: promptId }), endedAs(promptId))
)

// Reconnects as a running Busy prompt's client while interrupting it, so the
// greeting races with `execution_interrupted` and the final `status` / `executing`.
const reconnectedWhileInterrupting = Effect.fnUntraced(function* (clientId: string) {
  const first = yield* greeted(`?clientId=${clientId}`)
  const promptId = yield* ComfySchema.randomPromptId
  yield* postJson("/prompt", { prompt: scenario("Busy"), prompt_id: promptId, client_id: clientId })
  yield* Stream.runHead(Stream.filter(messagesOf(first.reader), (message) => message.type === "executing"))
  const [reconnected] = yield* Effect.all(
    [greeted(`?clientId=${clientId}`), postJson("/interrupt", { prompt_id: promptId })],
    { concurrency: 2 }
  )
  return [reconnected.clientId, yield* endedAs(promptId)] as const
})

// Every fiber of the fake yields after 16 steps rather than 2048, so that a
// request can come between the steps of the prompt it runs, as it can when
// the server is busy. (A lost interrupt was lost here each time.)
const Interleaved = Env.pipe(Layer.provide(Layer.succeed(References.MaxOpsBeforeYield, 16)))

layer(Interleaved, { buildPerTest: true })("FakeComfy interrupt, between the steps of a prompt", (it) => {
  it.effect(
    "interrupts a running Busy prompt however soon after it started the interrupt comes",
    () =>
      Effect.gen(function* () {
        // Were an interrupt lost, its prompt would run on and the test time out.
        const endings = yield* Effect.forEach(Array.range(1, 3), () => interruptedOnceRunning)
        assert.deepStrictEqual(
          endings,
          Array.makeBy(3, () => "interrupted")
        )
      }).pipe(Effect.scoped),
    { timeout: 30_000 }
  )

  it.effect(
    "greets a reconnecting socket before any concurrent prompt broadcasts",
    () =>
      Effect.gen(function* () {
        const ids = ["x-1", "x-2", "x-3"]
        const results = yield* Effect.forEach(ids, (clientId) => Effect.scoped(reconnectedWhileInterrupting(clientId)))
        assert.deepStrictEqual(
          results,
          Array.map(ids, (clientId) => [clientId, "interrupted"] as const)
        )
      }),
    { timeout: 30_000 }
  )
})

layer(Env, { buildPerTest: true })("FakeComfy interrupt", (it) => {
  it.effect(
    "reads POST /interrupt's body as ComfyUI does: a prompt id Python takes as true stops only that prompt",
    () =>
      Effect.gen(function* () {
        const fake = yield* FakeComfy.Fake
        const interrupt = (request: HttpClientRequest.HttpClientRequest) =>
          Effect.flatMap(busyRunning, (promptId) =>
            Effect.andThen(textOf(execute(request)), (answered) =>
              Effect.map(endedAs(promptId), (ending) => [...answered, ending] as const)
            )
          )
        const post = HttpClientRequest.post("/interrupt")
        const ofJson = (body: unknown) => HttpClientRequest.bodyJsonUnsafe(post, body)
        // Without a prompt id, or with one Python takes as false, or with a body
        // that is not JSON, which ComfyUI reads as `{}`: the running prompt stops.
        const stopping = [
          ofJson({}),
          ofJson({ prompt_id: null }),
          ofJson({ prompt_id: "" }),
          ofJson({ prompt_id: 0 }),
          HttpClientRequest.bodyText(post, "stop"),
          post
        ]
        assert.deepStrictEqual(
          yield* Effect.forEach(stopping, (request) => interrupt(request)),
          Array.makeBy(stopping.length, () => [200, "", "interrupted"] as const)
        )
        const named = yield* busyRunning
        assert.deepStrictEqual(yield* textOf(postJson("/interrupt", { prompt_id: named })), [200, ""])
        assert.strictEqual(yield* endedAs(named), "interrupted")

        // Asked while nothing runs, an interrupt is forgotten as the next prompt
        // starts, as in ComfyUI's `execute_async`.
        yield* postJson("/interrupt", {})
        const spared = yield* busyRunning
        // Another prompt's id stops nothing, nor does one that is not a string.
        // JSON that is not an object fails, as Python's `get` raises on it.
        const sparing = [{ prompt_id: yield* ComfySchema.randomPromptId }, { prompt_id: 1 }, { prompt_id: [spared] }]
        assert.deepStrictEqual(
          yield* Effect.forEach(sparing, (body) => textOf(postJson("/interrupt", body))),
          Array.makeBy(sparing.length, () => [200, ""] as const)
        )
        const failing = [[], null, "stop", 1, [{ prompt_id: spared }]]
        assert.deepStrictEqual(
          yield* Effect.forEach(failing, (body) => textOf(postJson("/interrupt", body))),
          Array.makeBy(failing.length, () => serverError)
        )
        yield* fake.release
        assert.strictEqual(yield* endedAs(spared), "succeeded")
      }).pipe(Effect.scoped)
  )
})

layer(Env, { buildPerTest: true })("FakeComfy sockets", (it) => {
  it.effect("forgets a WebSocket once it closes, and only that one, whichever has its client id", () =>
    Effect.gen(function* () {
      const fake = yield* FakeComfy.Fake
      const listed = (clientIds: string) =>
        Stream.runHead(Stream.filter(fake.clients, (open) => Array.join(open, " ") === clientIds))
      const first = yield* Scope.make()
      yield* Scope.provide(greeted("?clientId=x"), first)
      const { reader } = yield* greeted("?clientId=x")
      yield* greeted("?clientId=y")
      yield* listed("x x y")
      yield* Scope.close(first, Exit.void)
      yield* listed("x y")
      // The socket that took over `x` still gets its prompts' messages.
      const promptId = yield* ComfySchema.randomPromptId
      yield* postJson("/prompt", { prompt: plain("x"), prompt_id: promptId, client_id: "x" })
      const message = yield* Stream.runHead(
        Stream.filter(textMessages(reader), (text) => String.includes(text, promptId))
      )
      assert.isTrue(Option.isSome(message))
    }).pipe(Effect.scoped)
  )

  it.effect("closes every WebSocket when told to, one whose client id a later socket took too", () =>
    Effect.gen(function* () {
      const fake = yield* FakeComfy.Fake
      const earlier = yield* greeted("?clientId=x")
      const later = yield* greeted("?clientId=x")
      yield* fake.dropSockets
      assert.isTrue(Exit.isFailure(yield* Effect.exit(Stream.runDrain(textMessages(earlier.reader)))))
      assert.isTrue(Exit.isFailure(yield* Effect.exit(Stream.runDrain(textMessages(later.reader)))))
    }).pipe(Effect.scoped)
  )

  it.effect("tells a client that reconnects while its prompt runs which node runs, with no prompt id", () =>
    Effect.gen(function* () {
      const fake = yield* FakeComfy.Fake
      const first = yield* greeted("?clientId=x")
      const promptId = yield* ComfySchema.randomPromptId
      yield* postJson("/prompt", { prompt: scenario("Busy"), prompt_id: promptId, client_id: "x" })
      yield* Stream.runHead(Stream.filter(messagesOf(first.reader), (message) => message.type === "executing"))
      assert.deepStrictEqual(yield* firstMessages(yield* connect("?clientId=x"), 2), [
        "status",
        ["executing", { node: "1" }]
      ])
      // Another client is not told: the next message it gets is the queue's,
      // as the prompt ends.
      const other = yield* connect("?clientId=y")
      yield* fake.release
      yield* finished(promptId)
      assert.deepStrictEqual(yield* firstMessages(other, 2), ["status", "status"])
      // Nor is the prompt's client, once the prompt has ended.
      const after = yield* connect("?clientId=x")
      yield* postPrompt(plain("next"))
      assert.deepStrictEqual(yield* firstMessages(after, 2), ["status", "status"])
    }).pipe(Effect.scoped)
  )

  it.effect("sends of a prompt without a client id only its progress and interrupt, to every socket", () =>
    Effect.gen(function* () {
      const sockets = [yield* greeted("?clientId=a"), yield* greeted("?clientId=b")]
      const promptId = yield* ComfySchema.randomPromptId
      yield* postJson("/prompt", { prompt: scenario("Interrupted"), prompt_id: promptId })
      const seen = yield* Effect.forEach(sockets, (socket) =>
        Stream.runCollect(
          Stream.takeUntil(
            Stream.filter(messagesOf(socket.reader), (message) => message.type !== "status"),
            (message) => message.type === "execution_interrupted"
          )
        )
      )
      assert.deepStrictEqual(
        Array.map(seen, (messages) => Array.map(messages, (message) => message.type)),
        Array.makeBy(2, () => ["progress_state", "progress_state", "progress", "execution_interrupted"])
      )
      // A client that watches it still learns how it ended, from the history,
      // which keeps the messages that were not sent.
      assert.strictEqual(yield* endedAs(promptId), "interrupted")
      assert.deepStrictEqual(yield* historyMessages(promptId), [
        "execution_start",
        "execution_cached",
        "execution_interrupted"
      ])
    }).pipe(Effect.scoped)
  )
})

layer(Env, { buildPerTest: true })("FakeComfy node classes and models", (it) => {
  it.effect("lists every model folder it names, the checkpoints being those CheckpointLoaderSimple offers", () =>
    Effect.gen(function* () {
      const folders = yield* Schema.decodeUnknownEffect(Names)(yield* jsonAt("/models"))
      assert.deepStrictEqual(folders, ["checkpoints", "embeddings", "loras", "vae"])
      const checkpoints = yield* choicesAt("/object_info", "CheckpointLoaderSimple", "ckpt_name")
      assert.deepStrictEqual(yield* Effect.forEach(folders, (folder) => answer(get(`/models/${folder}`))), [
        { status: 200, body: checkpoints },
        { status: 200, body: ["easynegative.safetensors"] },
        { status: 200, body: [] },
        { status: 200, body: [] }
      ])
      // Not a folder, though an object has it.
      assert.deepStrictEqual(
        yield* Effect.forEach(["nope", "toString", "__proto__"], (folder) => statusAt(`/models/${folder}`)),
        [404, 404, 404]
      )
    }).pipe(Effect.scoped)
  )

  it.effect("offers LoadImage the images in its input folder, uploads included, as ComfyUI's INPUT_TYPES does", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      // At the start, the samples' node classes as they are, with images that are there.
      assert.deepStrictEqual(
        yield* Schema.decodeUnknownEffect(NodeClasses)(yield* jsonAt("/object_info")),
        Samples.objectInfo
      )
      assert.deepStrictEqual(
        yield* Effect.forEach(["cat.png", "dog.png"], (name) => view(`${name}&type=input`)),
        [200, 200]
      )
      const image = new Uint8Array([1, 2, 3])
      yield* Effect.forEach(
        [
          { filename: "fixture.png" },
          // Python sorts text by code point, so `Z` before `c`; and takes `JPG` for `jpg`.
          { filename: "Zebra.JPG" },
          { filename: "still.webp" },
          // Not an image, by the text after the last `.`.
          { filename: "notes.txt" },
          { filename: "png.README" },
          { filename: "png" },
          { filename: "webp" },
          // Not in the input folder itself.
          { filename: "nested.png", subfolder: "sub" },
          { filename: "elsewhere.png", type: "output" as const }
        ],
        (upload) => comfy("UploadImage", { image, ...upload }),
        { discard: true }
      )
      const offered = ["Zebra.JPG", "cat.png", "dog.png", "fixture.png", "still.webp"]
      assert.deepStrictEqual(yield* choicesAt("/object_info/LoadImage", "LoadImage", "image"), offered)
      assert.deepStrictEqual(yield* choicesAt("/object_info", "LoadImage", "image"), offered)
    }).pipe(Effect.scoped)
  )
})

layer(Env, { buildPerTest: true })("FakeComfy user data and history", (it) => {
  it.effect("lists each folder once, by its whole path from the user's folder", () =>
    Effect.gen(function* () {
      yield* postJson("/userdata/workflows%2Fnested%2Fb%2Fc.json", {})
      yield* postJson("/userdata/workflows%2Fnested%2Fd.json", {})
      const response = yield* get("/v2/userdata?path=workflows")
      const listed = yield* Schema.decodeUnknownEffect(Listing)(yield* response.json)
      const written = Array.filter(listed, (entry) => String.startsWith(entry.path, "workflows/nested"))
      // Neither ComfyUI's `os.walk` nor the fake promises an order, so compare sorted.
      assert.deepStrictEqual(
        Array.map(
          Array.sortWith(written, (entry) => entry.path, Order.String),
          (entry) => [entry.type, entry.name, entry.path]
        ),
        [
          ["directory", "nested", "workflows/nested"],
          ["directory", "b", "workflows/nested/b"],
          ["file", "c.json", "workflows/nested/b/c.json"],
          ["file", "d.json", "workflows/nested/d.json"]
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
      assert.deepStrictEqual(yield* jsonAt("/userdata?dir=workflows&dir=nope"), ["txt2img.json", "notes.txt"])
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

  it.effect("finds a /view file as ComfyUI does: by its annotation, by its name, in a folder it may not leave", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const name = FakeComfy.outputImage.filename
      const cases: ReadonlyArray<readonly [query: string, status: number]> = [
        // `[output]` names the folder, whatever `type` says, and goes with the space before it.
        [`${name}%20%5Boutput%5D&type=input`, 200],
        [`${name}%5Boutput%5D`, 404],
        ["%5Boutput%5D", 400],
        [`${name}%20%5Btemp%5D&type=nowhere`, 404],
        // ComfyUI serves the name after the last `/`.
        [`sub%2F${name}`, 200],
        [`..${name}`, 400],
        [`${name}&subfolder=..`, 403],
        [`${name}&subfolder=%2Fetc`, 403],
        [`${name}&subfolder=..%2Finput`, 403],
        [`${name}&subfolder=a%2F..`, 200],
        // Out of the output folder and back in by its name, which ComfyUI allows.
        [`${name}&subfolder=..%2Foutput`, 200],
        [`${name}&type=nowhere&subfolder=..`, 400],
        // A hash, which only ComfyUI's assets resolve.
        ["blake3%3Aabc", 404]
      ]
      assert.deepStrictEqual(
        yield* Effect.forEach(cases, ([query]) => view(query)),
        Array.map(cases, ([, status]) => status),
        "statuses"
      )
      // An upload lands where ComfyUI resolves its folder, and not outside it.
      const image = new Uint8Array([1, 2, 3])
      yield* comfy("UploadImage", { image, filename: "up.png", subfolder: "a/./" })
      assert.strictEqual(yield* view("up.png&type=input&subfolder=a"), 200)
      const outside = yield* Effect.flip(comfy("UploadImage", { image, filename: "up.png", subfolder: "../a" }))
      assert.instanceOf(outside, ComfyError.ComfyRequestError)
      assert.strictEqual(yield* view("up.png&type=input&subfolder=..%2Fa"), 403)
    }).pipe(Effect.scoped)
  )

  it.effect(
    "answers /userdata as ComfyUI does: Invalid directory outside the user's folder, else Directory not found",
    () =>
      Effect.gen(function* () {
        assert.deepStrictEqual(yield* listing(".."), [403, "Invalid directory"])
        assert.deepStrictEqual(yield* listing("%2Fetc"), [403, "Invalid directory"])
        assert.deepStrictEqual(yield* listing("nope"), [404, "Directory not found"])
        // Out and back in by the user's folder's name; and `glob` passes over `.index.json`.
        assert.deepStrictEqual(yield* listing("..%2Fdefault%2Fworkflows"), [200, '["txt2img.json","notes.txt"]'])
        // A file is there, and holds nothing.
        assert.deepStrictEqual(yield* listing("workflows%2Ftxt2img.json"), [200, "[]"])
        // ComfyUI makes the folder of the path it lists, so that one is there next time.
        assert.deepStrictEqual(yield* listing("made%2Fdeeper"), [404, "Directory not found"])
        assert.deepStrictEqual(yield* listing("made"), [200, "[]"])
        // A folder stays when its last file goes.
        assert.strictEqual(
          (yield* HttpClientRequest.delete("/userdata/workflows%2Fapi%2Fupscale.json").pipe(execute)).status,
          204
        )
        assert.deepStrictEqual(yield* listing("workflows%2Fapi"), [200, "[]"])
        // A file's path is resolved too, and refused only when it leaves the user's folder.
        assert.strictEqual(yield* statusAt("/userdata/workflows%2F..%2Fworkflows%2Ftxt2img.json"), 200)
        assert.strictEqual(yield* statusAt("/userdata/workflows%2F..%2F..%2Fother%2Fx.json"), 403)
      }).pipe(Effect.scoped)
  )

  it.effect("decodes a user data path once more than the router, as ComfyUI does once more than aiohttp", () =>
    Effect.gen(function* () {
      // As recorded from ComfyUI: `%2541` is `%41` in `match_info`, then `A`.
      assert.deepStrictEqual(yield* saveAt("workflows%2Fa%2541.json"), { status: 200, body: "workflows/aA.json" })
      // `%252541` is `%2541`, then `%41`, which ComfyUI decodes no more.
      assert.deepStrictEqual(yield* saveAt("workflows%2Fb%252541.json"), { status: 200, body: "workflows/b%41.json" })
      assert.strictEqual(yield* statusAt("/userdata/workflows%2Fb%252541.json"), 200)
      assert.strictEqual(yield* statusAt("/userdata/workflows%2FbA.json"), 404)
    }).pipe(Effect.scoped)
  )

  it.effect("lists any user data folder at /v2/userdata, folders first, then by name, as ComfyUI does", () =>
    Effect.gen(function* () {
      const all = [
        "dir workflows/api",
        "dir workflows",
        "workflows/.index.json",
        "workflows/notes.txt",
        "workflows/txt2img.json",
        "workflows/api/upscale.json"
      ]
      assert.deepStrictEqual(yield* walked(""), all)
      assert.deepStrictEqual(
        yield* walked("?path=workflows"),
        Array.filter(all, (entry) => entry !== "dir workflows")
      )
      assert.deepStrictEqual(yield* walked("?path=workflows%2Fapi"), ["workflows/api/upscale.json"])
      // ComfyUI decodes the path twice more.
      assert.deepStrictEqual(yield* walked("?path=workflows%25252Fapi"), ["workflows/api/upscale.json"])
      assert.deepStrictEqual(yield* walked("?path=workflows%2F.."), all)
      const answers = yield* Effect.forEach(["..", "workflows%2Ftxt2img.json", "nope"], (path) =>
        textOf(get(`/v2/userdata?path=${path}`))
      )
      assert.deepStrictEqual(answers, [
        [400, "Invalid path requested"],
        [400, "Requested path is not a directory"],
        [404, "Requested path not found"]
      ])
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

// A multipart upload to `/upload/<what>`: its fields, and the file as `image`.
const upload = (what: "image" | "mask", fields: Readonly<Record<string, string>>, image: Uint8Array, name: string) =>
  answer(
    execute(
      HttpClientRequest.post(`/upload/${what}`).pipe(
        HttpClientRequest.bodyFormDataRecord({ ...fields, image: new File([image.slice()], name) })
      )
    )
  )

const bytesAt = (url: string) =>
  Effect.flatMap(get(url), (response) =>
    Effect.map(response.arrayBuffer, (buffer) => [response.status, new Uint8Array(buffer)] as const)
  )

// The form fields of a mask upload whose original is the JSON `originalRef`.
const ref = (originalRef: string) => ({ original_ref: originalRef, type: "input" })

const samplesAt = (url: string) =>
  Effect.flatMap(bytesAt(url), ([status, bytes]) =>
    Effect.map(Png.decode(bytes), (image) => [
      status,
      Option.getOrUndefined(Option.map(image, (decoded) => [decoded.mode, [...decoded.samples]]))
    ])
  )

layer(Env, { buildPerTest: true })("FakeComfy images and jobs, as ComfyUI 0.46.4", (it) => {
  it.effect("answers /view?channel= as ComfyUI does with Pillow: rgb and a anew, any other as stored", () =>
    Effect.gen(function* () {
      const name = `${FakeComfy.outputImage.filename}&type=output`
      assert.deepStrictEqual(yield* samplesAt(`/view?filename=${name}&channel=rgb`), [
        200,
        ["RGB", [255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255]]
      ])
      assert.deepStrictEqual(yield* samplesAt(`/view?filename=${name}&channel=a`), [
        200,
        ["RGBA", [0, 0, 0, 255, 0, 0, 0, 128, 0, 0, 0, 0, 0, 0, 0, 255]]
      ])
      for (const channel of ["rgba", "alpha", "RGB", ""]) {
        const [status, bytes] = yield* bytesAt(`/view?filename=${name}&channel=${channel}`)
        assert.strictEqual(status, 200, channel)
        assert.isTrue(Bytes.Equivalence(bytes, FakeComfy.imageBytes), channel)
      }
      // The fake makes no preview: it answers as it would without one.
      assert.deepStrictEqual(yield* samplesAt(`/view?filename=${name}&channel=rgb&preview=webp;50`), [
        200,
        ["RGB", [255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255]]
      ])
      const [, previewed] = yield* bytesAt(`/view?filename=${name}&preview=jpeg;50`)
      assert.isTrue(Bytes.Equivalence(previewed, FakeComfy.imageBytes))
      // Only RGBA has alpha to ComfyUI: gray with alpha comes out opaque.
      const grayAlpha = yield* Png.encode({
        width: 1,
        height: 1,
        mode: "LA",
        samples: new Uint8Array([9, 7]),
        text: []
      })
      yield* upload("image", { type: "input" }, grayAlpha, "la.png")
      assert.deepStrictEqual(yield* samplesAt("/view?filename=la.png&type=input&channel=a"), [
        200,
        ["RGBA", [0, 0, 0, 255]]
      ])
      assert.deepStrictEqual(yield* samplesAt("/view?filename=la.png&type=input&channel=rgb"), [
        200,
        ["RGB", [9, 9, 9]]
      ])
      // A file Pillow cannot read fails only when it is to be written anew.
      yield* upload("image", { type: "input" }, new Uint8Array([1, 2, 3]), "text.png")
      assert.deepStrictEqual(yield* textOf(get("/view?filename=text.png&type=input&channel=rgb")), serverError)
      assert.strictEqual(yield* statusAt("/view?filename=text.png&type=input"), 200)
    }).pipe(Effect.scoped)
  )

  it.effect("stores a mask as ComfyUI does: the original with the mask's alpha, or nothing", () =>
    Effect.gen(function* () {
      const mask = yield* Png.encode({
        width: 2,
        height: 2,
        mode: "LA",
        samples: new Uint8Array([0, 10, 0, 20, 0, 30, 0, 40]),
        text: []
      })
      const output = FakeComfy.outputImage.filename
      const original = `{"filename":"${output}","type":"output"}`
      assert.deepStrictEqual(yield* upload("mask", ref(original), mask, "m.png"), {
        status: 200,
        body: { name: "m.png", subfolder: "", type: "input" }
      })
      assert.deepStrictEqual(yield* samplesAt("/view?filename=m.png&type=input"), [
        200,
        ["RGBA", [255, 0, 0, 10, 0, 255, 0, 20, 0, 0, 255, 30, 255, 255, 255, 40]]
      ])
      // What it stored holds the original's colors, so the same mask again
      // differs from it, and gets a new name, as an image would.
      assert.deepStrictEqual((yield* upload("mask", ref(original), mask, "m.png")).body, {
        name: "m (1).png",
        subfolder: "",
        type: "input"
      })
      // A file with the mask's own bytes is taken as the mask, and kept as it is.
      yield* upload("image", { type: "input" }, mask, "same.png")
      assert.deepStrictEqual((yield* upload("mask", ref(original), mask, "same.png")).body, {
        name: "same.png",
        subfolder: "",
        type: "input"
      })
      const [, kept] = yield* bytesAt("/view?filename=same.png&type=input")
      assert.isTrue(Bytes.Equivalence(kept, mask))
      // The original's type defaults to output; an annotation names it.
      assert.strictEqual((yield* upload("mask", ref(`{"filename":"${output}"}`), mask, "n.png")).status, 200)
      assert.strictEqual(yield* statusAt("/view?filename=n.png&type=input"), 200)
      // An original ComfyUI does not find, or refuses to look for: 200, and nothing written.
      for (const [name, originalRef] of [
        ["missing.png", '{"filename":"missing.png","type":"input"}'],
        ["climbs.png", '{"filename":"../x.png","type":"input"}'],
        ["nowhere.png", `{"filename":"${output}","type":"nowhere"}`],
        ["null.png", `{"filename":"${output}","type":null}`],
        ["outside.png", `{"filename":"${output}","type":"output","subfolder":".."}`]
      ] as const) {
        assert.deepStrictEqual(yield* upload("mask", ref(originalRef), mask, name), {
          status: 200,
          body: { name, subfolder: "", type: "input" }
        })
        assert.strictEqual(yield* statusAt(`/view?filename=${name}&type=input`), 404, name)
      }
      // No original_ref, one that is no object with a filename, a mask of
      // another size, or one Pillow cannot read: Python raises.
      const small = yield* Png.encode({ width: 1, height: 1, mode: "L", samples: new Uint8Array([0]), text: [] })
      for (const [fields, image] of [
        [{ type: "input" }, mask],
        [{ original_ref: "[]", type: "input" }, mask],
        [ref(original), small],
        [ref(original), new Uint8Array([1, 2, 3])]
      ] as const) {
        const failed = yield* execute(
          HttpClientRequest.post("/upload/mask").pipe(
            HttpClientRequest.bodyFormDataRecord({ ...fields, image: new File([image.slice()], "bad.png") })
          )
        )
        assert.strictEqual(failed.status, 500)
      }
    }).pipe(Effect.scoped)
  )

  it.effect("keeps a prompt's extra_data as ComfyUI's POST /prompt does, and gives the same back everywhere", () =>
    Effect.gen(function* () {
      const fake = yield* FakeComfy.Fake
      // The workflow's id is the metadata; the body's own metadata in
      // extra_data, and the keys ComfyUI keeps apart, are dropped.
      const first = yield* ComfySchema.randomPromptId
      yield* queueWaiting(first, {
        client_id: "x",
        extra_data: {
          extra_pnginfo: { workflow: { id: "w-1" } },
          workflow_metadata: { stale: true },
          api_key_comfy_org: "secret",
          auth_token_comfy_org: "secret"
        }
      })
      // The body's metadata wins over the workflow's id, and a usage source
      // the body sends over the header, in the body's place.
      const second = yield* ComfySchema.randomPromptId
      yield* queueWaiting(second, {
        workflow_metadata: { name: "txt2img" },
        extra_data: { comfy_usage_source: "editor", extra_pnginfo: { workflow: { id: "w-1" } } }
      })
      const queued = yield* Schema.decodeUnknownEffect(QueuedExtraData)(yield* jsonAt("/queue"))
      yield* fake.release
      yield* finished(second)
      // What /queue, /history and /api/jobs/{id} give back, and its keys in order.
      const kept = Effect.fnUntraced(function* (promptId: string) {
        const history = yield* Schema.decodeUnknownEffect(HistoryExtraData)(yield* jsonAt(`/history/${promptId}`))
        const job = yield* Schema.decodeUnknownEffect(JobExtraData)(yield* jsonAt(`/api/jobs/${promptId}`))
        const all = [
          Option.map(
            Array.findFirst(queued.queue_pending, ([, id]) => id === promptId),
            ([, , , extra]) => extra
          ),
          Option.map(Record.get(history, promptId), (entry) => entry.prompt[3]),
          Option.some(job.workflow.extra_data)
        ]
        return {
          createTime: job.create_time,
          all,
          keys: Array.map(all, (extra) => Option.map(extra, (fields) => Record.keys(fields)))
        }
      })
      const [ofFirst, ofSecond] = [yield* kept(first), yield* kept(second)]
      const expected: ReadonlyArray<Readonly<Record<string, unknown>>> = [
        {
          extra_pnginfo: { workflow: { id: "w-1" } },
          client_id: "x",
          workflow_metadata: { workflow_id: "w-1" },
          comfy_usage_source: "tests",
          create_time: ofFirst.createTime
        },
        {
          comfy_usage_source: "editor",
          extra_pnginfo: { workflow: { id: "w-1" } },
          workflow_metadata: { name: "txt2img" },
          create_time: ofSecond.createTime
        }
      ]
      assert.deepStrictEqual(
        [ofFirst.all, ofSecond.all],
        Array.map(expected, (extra) => Array.makeBy(3, () => Option.some(extra)))
      )
      assert.deepStrictEqual(
        [ofFirst.keys, ofSecond.keys],
        Array.map(expected, (extra) => Array.makeBy(3, () => Option.some(Record.keys(extra))))
      )
    }).pipe(Effect.scoped)
  )

  it.effect("keeps workflow metadata that Python's json.dumps writes in 256 characters, and no more", () =>
    Effect.gen(function* () {
      // `{"workflow_id": "..."}` is 19 characters around the id. An é counts
      // 6, `\u00e9`, and a character past U+FFFF 12, two such escapes.
      const sent: ReadonlyArray<readonly [body: Readonly<Record<string, unknown>>, kept: Option.Option<unknown>]> = [
        [{ workflow_metadata: withId(xs(237)) }, Option.some(withId(xs(237)))],
        [{ workflow_metadata: withId(xs(238)) }, Option.none()],
        [
          { workflow_metadata: withId(`${String.repeat("\u{e9}", 39)}${xs(3)}`) },
          Option.some(withId(`${String.repeat("\u{e9}", 39)}${xs(3)}`))
        ],
        [{ workflow_metadata: withId(`${String.repeat("\u{e9}", 39)}${xs(4)}`) }, Option.none()],
        [
          { workflow_metadata: withId(`${String.repeat("\u{1f600}", 19)}${xs(9)}`) },
          Option.some(withId(`${String.repeat("\u{1f600}", 19)}${xs(9)}`))
        ],
        [{ workflow_metadata: withId(`${String.repeat("\u{1f600}", 19)}${xs(10)}`) }, Option.none()],
        // Too long, the body's metadata gives way to the workflow's id, which must fit too.
        [{ ...fromWorkflow("w-1"), workflow_metadata: withId(xs(238)) }, Option.some(withId("w-1"))],
        [fromWorkflow(xs(237)), Option.some(withId(xs(237)))],
        [fromWorkflow(xs(238)), Option.none()]
      ]
      const promptIds = yield* Effect.forEach(sent, ([body]) =>
        Effect.tap(ComfySchema.randomPromptId, (promptId) => queueWaiting(promptId, body))
      )
      const queued = yield* Schema.decodeUnknownEffect(QueuedExtraData)(yield* jsonAt("/queue"))
      assert.deepStrictEqual(
        Array.map(promptIds, (promptId) =>
          Option.flatMap(
            Array.findFirst(queued.queue_pending, ([, pending]) => pending === promptId),
            ([, , , extra]) => Record.get(extra, "workflow_metadata")
          )
        ),
        Array.map(sent, ([, kept]) => kept)
      )
    }).pipe(Effect.scoped)
  )

  it.effect("names two masks uploaded at once under one name apart, as ComfyUI does one after the other", () =>
    Effect.gen(function* () {
      const mask = yield* Png.encode({
        width: 2,
        height: 2,
        mode: "LA",
        samples: new Uint8Array([0, 10, 0, 20, 0, 30, 0, 40]),
        text: []
      })
      const original = ref(`{"filename":"${FakeComfy.outputImage.filename}","type":"output"}`)
      const answers = yield* Effect.all(
        [upload("mask", original, mask, "m.png"), upload("mask", original, mask, "m.png")],
        {
          concurrency: 2
        }
      )
      assert.sameDeepMembers(answers, [
        { status: 200, body: { name: "m.png", subfolder: "", type: "input" } },
        { status: 200, body: { name: "m (1).png", subfolder: "", type: "input" } }
      ])
      for (const name of ["m.png", "m (1).png"]) {
        assert.deepStrictEqual(yield* samplesAt(`/view?filename=${encodeURIComponent(name)}&type=input`), [
          200,
          ["RGBA", [255, 0, 0, 10, 0, 255, 0, 20, 0, 0, 255, 30, 255, 255, 255, 40]]
        ])
      }
    }).pipe(Effect.scoped)
  )

  it.effect("checks /api/jobs's query as ComfyUI does, each with its own 400", () =>
    Effect.gen(function* () {
      const cases: ReadonlyArray<readonly [query: string, error: string]> = [
        [
          "status=done,failed,Nope",
          "Invalid status value(s): done, nope. Valid values: pending, in_progress, completed, failed, cancelled"
        ],
        ["sort_by=create_time", "sort_by must be 'created_at' or 'execution_duration'"],
        ["sort_order=up", "sort_order must be 'asc' or 'desc'"],
        ["limit=ten", "limit must be an integer"],
        ["limit=0", "limit must be a positive integer"],
        ["offset=1.5", "offset must be an integer"]
      ]
      for (const [query, error] of cases) {
        assert.deepStrictEqual(yield* answer(get(`/api/jobs?${query}`)), { status: 400, body: { error } }, query)
      }
      // Case does not matter, a negative offset counts as none, and empty filters as none.
      assert.deepStrictEqual(
        yield* answer(get("/api/jobs?sort_by=CREATED_AT&sort_order=ASC&offset=-3&status=&limit=%2B5")),
        {
          status: 200,
          body: { jobs: [], pagination: { offset: 0, limit: 5, total: 0, has_more: false } }
        }
      )
      assert.deepStrictEqual(yield* answer(get("/api/jobs")), {
        status: 200,
        body: { jobs: [], pagination: { offset: 0, limit: null, total: 0, has_more: false } }
      })
      assert.deepStrictEqual(yield* answer(get(`/api/jobs/${zeros(8)}-0000-4000-8000-${zeros(12)}`)), {
        status: 404,
        body: { error: "Job not found" }
      })
    }).pipe(Effect.scoped)
  )
})

const { cases } = FakeComfy.Outcome

// Options whose `onPrompt` gives every prompt this outcome.
const always = (decided: FakeComfy.Outcome): FakeComfy.Options => ({ onPrompt: () => Effect.succeed(decided) })

const loads = (classType: string, inputs: Readonly<Record<string, unknown>>) => ({
  "1": { class_type: classType, inputs },
  "2": { class_type: "SaveImage", inputs: { images: ["1", 0], filename_prefix: "x" } }
})

const save = (source: string) => ({
  class_type: "SaveImage",
  inputs: { images: [source, 0], filename_prefix: "x" }
})

type FakeClient = FakeComfy.Fake | ComfyConnection.ComfyConnection | ComfyClient.ComfyClient

// The fake's client over TCP, and in memory, answering as `options` say.
const transports: ReadonlyArray<
  readonly [name: string, env: (options: FakeComfy.Options) => Layer.Layer<FakeClient, HttpServerError.ServeError>]
> = [
  ["over TCP", (options) => ComfyClient.layerFromConnection.pipe(Layer.provideMerge(fakeComfyNodeWith(options)))],
  ["in memory", (options) => FakeComfy.layerClientWith(options)]
]

// Runs `effect` against a fake of its own, which shuts down after it.
const withFake = <A, E>(
  env: Layer.Layer<FakeClient, HttpServerError.ServeError>,
  effect: Effect.Effect<A, E, FakeClient>
) => Effect.scoped(Effect.flatMap(Layer.build(env), (context) => Effect.provideContext(effect, context)))

interface Ran {
  readonly events: ReadonlyArray<ComfySchema.RunEvent>
  readonly error: Option.Option<unknown>
}

// A run to its end, with previews: every event, then what it failed with, if it did.
const runOf = (workflow: Readonly<Record<string, unknown>>, promptId: ComfySchema.PromptId) =>
  Effect.gen(function* () {
    const comfy = yield* ComfyClient.ComfyClient
    const seen = yield* Ref.make<ReadonlyArray<ComfySchema.RunEvent>>([])
    const ended = yield* Effect.result(
      Stream.runForEach(comfy("Run", { workflow, promptId, previews: true }), (event) =>
        Ref.update(seen, (all) => [...all, event])
      )
    )
    const ran: Ran = { events: yield* Ref.get(seen), error: Result.getFailure(ended) }
    return ran
  })

const { guards } = ComfySchema.RunEvent

const executingOf = (ran: Ran) =>
  Array.filterMap(ran.events, (event) => (guards.Executing(event) ? Result.succeed(event.nodeId) : Result.failVoid))

const progressOf = (ran: Ran) =>
  Array.filterMap(ran.events, (event) =>
    guards.Progress(event) ? Result.succeed([event.nodeId, event.value, event.max] as const) : Result.failVoid
  )

const executedOf = (ran: Ran) =>
  Array.filterMap(ran.events, (event) =>
    guards.Executed(event) ? Result.succeed([event.nodeId, event.output] as const) : Result.failVoid
  )

const outputsOfRun = (ran: Ran) =>
  Option.map(
    Array.findLast(ran.events, (event) => guards.Succeeded(event)),
    (succeeded) => succeeded.outputs
  )

// What a prompt's history entry holds: its outputs, its meta, and the data of
// the messages it kept, by type.
const HistoryEntry = Schema.Record(
  Schema.String,
  Schema.Struct({
    outputs: Schema.Record(Schema.String, Schema.Unknown),
    meta: Schema.Record(Schema.String, Schema.Unknown),
    status: Schema.Struct({ messages: Schema.Array(Schema.Tuple([Schema.String, Schema.Unknown])) })
  })
)

const historyOf = (promptId: string) =>
  Effect.gen(function* () {
    const entries = yield* Schema.decodeUnknownEffect(HistoryEntry)(yield* jsonAt(`/history/${promptId}`))
    return yield* Effect.fromOption(Record.get(entries, promptId))
  })

// The data of the message of this type a history entry kept, as a record.
const keptMessage = (messages: ReadonlyArray<readonly [string, unknown]>, type: string) =>
  Option.flatMap(
    Array.findFirst(messages, ([kept]) => kept === type),
    ([, data]) => Schema.decodeUnknownOption(Schema.Record(Schema.String, Schema.Unknown))(data)
  )

const upscaled: ComfySchema.ImageRef = { filename: "upscaled.png", subfolder: "big", type: "output" }
const upscaledBytes = new Uint8Array([1, 2, 3, 4])
const thumbnail: ComfySchema.ImageRef = { filename: "thumb.png", subfolder: "", type: "temp" }
const caption = { text: ["a cat in a hat"] }

// The nodes of `Samples.txt2img` in the order the fake runs them: each after
// those its inputs link to.
const txt2imgOrder = ["4", "6", "7", "5", "3", "8", "9"]

// ComfyUI 0.46.4's answer to a workflow with a value out of range, as recorded.
const outOfRange = {
  errorType: "prompt_outputs_failed_validation",
  message: "Prompt outputs failed validation",
  nodeErrors: {
    "5": {
      errors: [
        {
          type: "value_smaller_than_min",
          message: "Value 0 smaller than min of 16",
          details: "width",
          extra_info: { input_name: "width", received_value: 0 }
        }
      ],
      dependent_outputs: ["9"],
      class_type: "EmptyLatentImage"
    }
  }
}

interface RunCase {
  readonly name: string
  readonly options: FakeComfy.Options
  readonly workflow: Readonly<Record<string, unknown>>
  readonly check: (ran: Ran, promptId: ComfySchema.PromptId) => Effect.Effect<void, never, FakeClient>
}

const runCases: ReadonlyArray<RunCase> = [
  {
    name: "runs a prompt by its class types when no onPrompt is given",
    options: {},
    workflow: Samples.txt2img,
    check: (ran) =>
      Effect.sync(() => {
        assert.isTrue(Option.isNone(ran.error))
        assert.deepStrictEqual(outputsOfRun(ran), Option.some({ "9": { images: [FakeComfy.outputImage] } }))
      })
  },
  {
    name: "fails a prompt by its class types when no onPrompt is given",
    options: {},
    workflow: scenario("Fails"),
    check: (ran, promptId) =>
      Effect.sync(() => {
        assert.deepStrictEqual(
          ran.error,
          Option.some(
            new ComfyError.RunFailed({
              promptId,
              nodeId: "3",
              classType: "KSampler",
              exceptionType: "torch.OutOfMemoryError",
              message: "CUDA out of memory"
            })
          )
        )
      })
  },
  {
    name: "falls back to the class types when onPrompt says Default",
    options: always(cases.Default.make({})),
    workflow: scenario("Interrupted"),
    check: (ran, promptId) =>
      Effect.sync(() => {
        assert.deepStrictEqual(ran.error, Option.some(new ComfyError.RunInterrupted({ promptId, nodeId: "3" })))
      })
  },
  {
    name: "plays a Succeed: every node in turn, its steps, previews and outputs, and serves its files",
    options: always(
      cases.Succeed.make({
        progress: {
          "3": [
            { value: 1, max: 2, preview: { format: "png", image: FakeComfy.imageBytes } },
            { value: 2, max: 2 }
          ]
        },
        outputs: { "6": caption, "9": { images: [upscaled, thumbnail] } },
        files: [{ file: upscaled, bytes: upscaledBytes }]
      })
    ),
    workflow: Samples.txt2img,
    check: (ran, promptId) =>
      Effect.orDie(
        Effect.gen(function* () {
          const comfy = yield* ComfyClient.ComfyClient
          assert.isTrue(Option.isNone(ran.error))
          // Nothing came from the cache, so the client reports no `Cached`.
          const [queued, started] = ran.events
          assert.isTrue(Predicate.isNotUndefined(queued) && guards.Queued(queued))
          assert.isTrue(Predicate.isNotUndefined(started) && guards.Started(started))
          assert.isFalse(Array.some(ran.events, (event) => guards.Cached(event)))
          assert.deepStrictEqual(executingOf(ran), txt2imgOrder)
          assert.deepStrictEqual(progressOf(ran), [
            ["3", 1, 2],
            ["3", 2, 2]
          ])
          assert.deepStrictEqual(
            Array.filter(ran.events, (event) => guards.Preview(event)),
            [
              ComfySchema.RunEvent.cases.Preview.make({
                promptId,
                nodeId: "3",
                format: "png",
                image: FakeComfy.imageBytes
              })
            ]
          )
          assert.deepStrictEqual(executedOf(ran), [
            ["6", caption],
            ["9", { images: [upscaled, thumbnail] }]
          ])
          // ComfyUI finishes every node's progress at its max.
          const states = Array.filterMap(ran.events, (event) =>
            guards.ProgressState(event) ? Result.succeed(event.nodes) : Result.failVoid
          )
          assert.deepStrictEqual(
            Option.map(Array.last(states), (nodes) =>
              Record.map(nodes, (node) => `${node.state} ${node.value}/${node.max}`)
            ),
            Option.some(
              Record.fromEntries(
                Array.map(txt2imgOrder, (node) => [node, node === "3" ? "finished 2/2" : "finished 1/1"] as const)
              )
            )
          )
          assert.deepStrictEqual(
            outputsOfRun(ran),
            Option.some({ "6": caption, "9": { images: [upscaled, thumbnail] } })
          )
          assert.deepStrictEqual(yield* comfy("GetImage", upscaled), upscaledBytes)
          assert.deepStrictEqual(yield* comfy("GetImage", thumbnail), FakeComfy.imageBytes)
          const history = yield* historyOf(promptId)
          assert.deepStrictEqual(history.meta, {
            "6": { node_id: "6", display_node: "6", parent_node: null, real_node_id: "6" },
            "9": { node_id: "9", display_node: "9", parent_node: null, real_node_id: "9" }
          })
        })
      )
  },
  {
    name: "plays a Fail: the nodes before it run, then it raises, as ComfyUI reports",
    options: always(
      cases.Fail.make({
        nodeId: "3",
        exceptionType: "torch.OutOfMemoryError",
        message: "CUDA out of memory. Tried to allocate 2.00 GiB",
        traceback: ['  File "/comfyui/execution.py", line 568, in execute\n'],
        outputs: { "6": caption, "9": { images: [upscaled] } }
      })
    ),
    workflow: Samples.txt2img,
    check: (ran, promptId) =>
      Effect.orDie(
        Effect.gen(function* () {
          assert.deepStrictEqual(
            ran.error,
            Option.some(
              new ComfyError.RunFailed({
                promptId,
                nodeId: "3",
                classType: "KSampler",
                exceptionType: "torch.OutOfMemoryError",
                message: "CUDA out of memory. Tried to allocate 2.00 GiB"
              })
            )
          )
          assert.deepStrictEqual(executingOf(ran), ["4", "6", "7", "5", "3"])
          assert.deepStrictEqual(executedOf(ran), [["6", caption]])
          const history = yield* historyOf(promptId)
          assert.deepStrictEqual(history.outputs, { "6": caption })
          assert.deepStrictEqual(
            Array.map(history.status.messages, ([type]) => type),
            ["execution_start", "execution_cached", "execution_error"]
          )
          assert.deepStrictEqual(
            keptMessage(history.status.messages, "execution_error"),
            Option.some({
              prompt_id: promptId,
              node_id: "3",
              node_type: "KSampler",
              executed: ["4", "6", "7", "5"],
              exception_message: "CUDA out of memory. Tried to allocate 2.00 GiB\n",
              exception_type: "torch.OutOfMemoryError",
              traceback: ['  File "/comfyui/execution.py", line 568, in execute\n'],
              current_inputs: {
                seed: [156680208700286],
                steps: [20],
                cfg: [8],
                sampler_name: ["euler"],
                scheduler: ["normal"],
                denoise: [1]
              },
              current_outputs: ["3", "4", "5", "6", "7", "8", "9"],
              timestamp: 1_764_000_000_000
            })
          )
        })
      )
  },
  {
    name: "plays an Interrupt: the prompt stops at its node, after the node's steps",
    options: always(cases.Interrupt.make({ nodeId: "3", progress: { "3": [{ value: 1, max: 20 }] } })),
    workflow: Samples.txt2img,
    check: (ran, promptId) =>
      Effect.orDie(
        Effect.gen(function* () {
          assert.deepStrictEqual(ran.error, Option.some(new ComfyError.RunInterrupted({ promptId, nodeId: "3" })))
          assert.deepStrictEqual(progressOf(ran), [["3", 1, 20]])
          const history = yield* historyOf(promptId)
          assert.deepStrictEqual(
            keptMessage(history.status.messages, "execution_interrupted"),
            Option.some({
              prompt_id: promptId,
              node_id: "3",
              node_type: "KSampler",
              executed: ["4", "6", "7", "5"],
              timestamp: 1_764_000_000_000
            })
          )
        })
      )
  },
  {
    name: "plays a Reject: POST /prompt refuses the workflow, and nothing is queued",
    options: always(cases.Reject.make(outOfRange)),
    workflow: Samples.txt2img,
    check: (ran) =>
      Effect.orDie(
        Effect.gen(function* () {
          const error = Option.getOrUndefined(ran.error)
          assert.instanceOf(error, ComfyError.PromptValidationError)
          assert.strictEqual(error.errorType, "prompt_outputs_failed_validation")
          assert.strictEqual(error.message, "Prompt outputs failed validation")
          assert.deepStrictEqual(ran.events, [])
          assert.deepStrictEqual(yield* (yield* FakeComfy.Fake).submittedWorkflows, [])
          assert.deepStrictEqual(yield* jsonAt("/history"), {})
        })
      )
  }
]

layer(Layer.empty)("FakeComfy outcomes, over TCP and in memory alike", (it) => {
  for (const { check, name, options, workflow } of runCases) {
    it.effect(name, () =>
      Effect.gen(function* () {
        const promptId = yield* ComfySchema.randomPromptId
        const runs = yield* Effect.forEach(transports, ([, env]) =>
          withFake(
            env(options),
            Effect.tap(runOf(workflow, promptId), (ran) => check(ran, promptId))
          )
        )
        // The client in memory hears what the one over TCP hears, and fails as it does.
        assert.deepStrictEqual(runs[1], runs[0])
      })
    )
  }
})

const customClasses = {
  Upscaler: {
    name: "Upscaler",
    display_name: "Upscaler",
    category: "image",
    python_module: "custom_nodes.upscaler",
    output_node: false,
    input: { required: { image: ["IMAGE"], scale: ["FLOAT", { default: 2, min: 1, max: 8 }] } },
    input_order: { required: ["image", "scale"] },
    output: ["IMAGE"],
    output_is_list: [false],
    output_name: ["IMAGE"]
  }
}

const customModels = { unet: ["flux1-dev.safetensors"], upscale_models: [] }

const customStats = { system: { os: "nt", comfyui_version: "0.46.4" }, devices: [] }

const customFeatures = { supports_preview_metadata: false, max_upload_size: 1024 }

// Uploads an image under this name, as the client does: the name ComfyUI kept.
const uploadImage = (filename: string, image: Uint8Array) =>
  Effect.flatMap(ComfyClient.ComfyClient, (comfy) => comfy("UploadImage", { image, filename }))

// A workflow that loads an uploaded image, and saves it.
const loading = (image: string) => ({
  "1": { class_type: "LoadImage", inputs: { image } },
  "2": { class_type: "SaveImage", inputs: { images: ["1", 0], filename_prefix: "loaded" } }
})

for (const [transport, env] of transports) {
  layer(Layer.empty)(`FakeComfy options, ${transport}`, (it) => {
    it.effect("serves the node classes, model folders, system stats and feature flags it is given", () =>
      withFake(
        env({ objectInfo: customClasses, models: customModels, systemStats: customStats, features: customFeatures }),
        Effect.gen(function* () {
          const comfy = yield* ComfyClient.ComfyClient
          assert.deepStrictEqual(yield* jsonAt("/object_info"), customClasses)
          assert.deepStrictEqual(yield* jsonAt("/object_info/Upscaler"), customClasses)
          // A class it was not given is one ComfyUI does not have.
          assert.deepStrictEqual(yield* jsonAt("/object_info/LoadImage"), {})
          assert.deepStrictEqual(yield* comfy("ListModelFolders"), ["unet", "upscale_models"])
          assert.deepStrictEqual(yield* comfy("ListModels", { folder: "unet" }), ["flux1-dev.safetensors"])
          assert.strictEqual(yield* statusAt("/models/checkpoints"), 404)
          assert.deepStrictEqual(yield* jsonAt("/system_stats"), customStats)
          assert.deepStrictEqual(yield* jsonAt("/features"), customFeatures)
        })
      )
    )

    it.effect("asks onPrompt once for each prompt, as POST /prompt sends it, and queues none it refuses", () =>
      Effect.gen(function* () {
        const seen = yield* Ref.make<ReadonlyArray<FakeComfy.Prompt>>([])
        const options: FakeComfy.Options = {
          onPrompt: (prompt) =>
            Effect.as(
              Ref.update(seen, (all) => [...all, prompt]),
              Record.has(prompt.workflow, "bad") ? cases.Reject.make(outOfRange) : cases.Default.make({})
            )
        }
        yield* withFake(
          env(options),
          Effect.gen(function* () {
            const connection = yield* ComfyConnection.ComfyConnection
            const fake = yield* FakeComfy.Fake
            const promptId = yield* ComfySchema.randomPromptId
            yield* finished(yield* queuedId(Samples.txt2img, promptId))
            const refused = yield* answer(postJson("/prompt", { prompt: { bad: {} }, client_id: connection.clientId }))
            assert.deepStrictEqual(refused, {
              status: 400,
              body: {
                error: {
                  type: "prompt_outputs_failed_validation",
                  message: "Prompt outputs failed validation",
                  details: "",
                  extra_info: {}
                },
                node_errors: outOfRange.nodeErrors
              }
            })
            // A body without a prompt is refused before onPrompt is asked.
            assert.strictEqual((yield* answer(postJson("/prompt", {}))).status, 400)
            const asked = yield* Ref.get(seen)
            assert.strictEqual(asked.length, 2)
            const [first, second] = asked
            assert.strictEqual(first?.promptId, promptId)
            assert.deepStrictEqual(first?.workflow, Samples.txt2img)
            assert.strictEqual(first?.clientId, undefined)
            assert.isTrue(Schema.is(ComfySchema.NewPromptId)(second?.promptId))
            assert.deepStrictEqual(second?.workflow, { bad: {} })
            assert.strictEqual(second?.clientId, connection.clientId)
            assert.deepStrictEqual(
              Option.flatMap(Option.fromUndefinedOr(second), (prompt) => Record.get(prompt.extraData, "client_id")),
              Option.some(connection.clientId)
            )
            assert.deepStrictEqual(yield* fake.submittedWorkflows, [Samples.txt2img])
          })
        )
      })
    )

    it.effect("tells onPrompt the output nodes a request names, if it names any", () =>
      Effect.gen(function* () {
        const seen = yield* Ref.make<ReadonlyArray<FakeComfy.Prompt>>([])
        const options: FakeComfy.Options = {
          onPrompt: (prompt) =>
            Effect.as(
              Ref.update(seen, (all) => [...all, prompt]),
              cases.Default.make({})
            )
        }
        yield* withFake(
          env(options),
          Effect.gen(function* () {
            const comfy = yield* ComfyClient.ComfyClient
            yield* comfy("QueuePrompt", { workflow: Samples.txt2img })
            yield* comfy("QueuePrompt", { workflow: Samples.txt2img, outputs: ["9"] })
            assert.deepStrictEqual(
              Array.map(yield* Ref.get(seen), ({ outputs }) => outputs),
              [undefined, ["9"]]
            )
          })
        )
      })
    )

    it.effect("starts with the files it is given in place of the samples' images", () =>
      withFake(
        env({
          files: [{ file: { filename: "mine.png", subfolder: "a", type: "input" }, bytes: new Uint8Array([1, 2]) }]
        }),
        Effect.gen(function* () {
          const comfy = yield* ComfyClient.ComfyClient
          assert.deepStrictEqual(
            yield* comfy("GetImage", { filename: "mine.png", subfolder: "a", type: "input" }),
            new Uint8Array([1, 2])
          )
          assert.deepStrictEqual(yield* comfy("GetImage", FakeComfy.outputImage), FakeComfy.imageBytes)
          assert.strictEqual(yield* view("cat.png&type=input"), 404)
          // The image loaders' check finds them too.
          yield* ComfySchema.outputsOf(comfy("Run", { workflow: loading("a/mine.png") }))
          assert.instanceOf(
            yield* Effect.flip(comfy("QueuePrompt", { workflow: loading("cat.png") })),
            ComfyError.PromptValidationError
          )
        })
      )
    )

    it.effect("lists the workflow of each prompt it queued, in order, and none it refused", () =>
      withFake(
        env({}),
        Effect.gen(function* () {
          const fake = yield* FakeComfy.Fake
          const comfy = yield* ComfyClient.ComfyClient
          yield* finished(yield* queuedId(plain("first")))
          assert.strictEqual((yield* postPrompt(scenario("BadNode"))).status, 400)
          yield* ComfySchema.outputsOf(comfy("Run", { workflow: plain("second") }))
          assert.deepStrictEqual(yield* fake.submittedWorkflows, [plain("first"), plain("second")])
        })
      )
    )

    it.effect("lists the files uploads wrote, then clears them as a cleaned input folder", () =>
      withFake(
        env({}),
        Effect.gen(function* () {
          const fake = yield* FakeComfy.Fake
          const comfy = yield* ComfyClient.ComfyClient
          const photo = new Uint8Array([7, 7, 7])
          const other = new Uint8Array([8, 8])
          assert.deepStrictEqual(yield* fake.uploads, [])
          yield* uploadImage("photo.png", photo)
          // Another file under the same name is kept under a name of its own.
          const renamed = yield* uploadImage("photo.png", other)
          assert.strictEqual(renamed.filename, "photo (1).png")
          yield* comfy("UploadImage", { image: other, filename: "a.png", subfolder: "x/../masks", type: "temp" })
          yield* comfy("UploadMask", {
            image: FakeComfy.imageBytes,
            filename: "mask.png",
            originalRef: { filename: "cat.png", subfolder: "", type: "input" }
          })
          const uploads = yield* fake.uploads
          assert.deepStrictEqual(
            Array.map(uploads, (stored) => stored.file),
            [
              { filename: "photo.png", subfolder: "", type: "input" },
              { filename: "photo (1).png", subfolder: "", type: "input" },
              { filename: "a.png", subfolder: "masks", type: "temp" },
              { filename: "mask.png", subfolder: "", type: "input" }
            ]
          )
          assert.deepStrictEqual(
            Array.map(Array.take(uploads, 3), (stored) => stored.bytes),
            [photo, other, other]
          )
          assert.deepStrictEqual(yield* choicesAt("/object_info", "LoadImage", "image"), [
            "cat.png",
            "dog.png",
            "mask.png",
            "photo (1).png",
            "photo.png"
          ])
          yield* fake.clearUploads
          assert.deepStrictEqual(yield* fake.uploads, [])
          assert.strictEqual(yield* view("photo.png&type=input"), 404)
          assert.strictEqual(yield* view("a.png&type=temp&subfolder=masks"), 404)
          // What the fake had before any upload stays.
          assert.strictEqual(yield* view("cat.png&type=input"), 200)
          assert.deepStrictEqual(yield* choicesAt("/object_info", "LoadImage", "image"), ["cat.png", "dog.png"])
        })
      )
    )

    it.effect("leaves a file it started with out of the uploads when one with the same bytes is sent", () =>
      withFake(
        env({}),
        Effect.gen(function* () {
          const fake = yield* FakeComfy.Fake
          const comfy = yield* ComfyClient.ComfyClient
          assert.strictEqual((yield* uploadImage("cat.png", FakeComfy.imageBytes)).filename, "cat.png")
          yield* comfy("UploadMask", {
            image: FakeComfy.imageBytes,
            filename: "dog.png",
            originalRef: { filename: "cat.png", subfolder: "", type: "input" }
          })
          assert.deepStrictEqual(yield* fake.uploads, [])
          yield* fake.clearUploads
          assert.strictEqual(yield* view("cat.png&type=input"), 200)
          assert.strictEqual(yield* view("dog.png&type=input"), 200)
        })
      )
    )

    it.effect("offers an upload in the inputs of the given node classes that upload files of its kind", () =>
      withFake(
        env({
          objectInfo: {
            LoadImage: {
              name: "LoadImage",
              input: { required: { image: [["a.png"], { image_upload: true }] } },
              output: ["IMAGE"]
            },
            LoadImageOutput: {
              name: "LoadImageOutput",
              input: { required: { image: ["COMBO", { image_upload: true, image_folder: "output" }] } },
              output: ["IMAGE"]
            },
            LoadVideo: {
              name: "LoadVideo",
              input: { required: { file: ["COMBO", { options: [], video_upload: true }] } },
              output: []
            },
            Pick: { name: "Pick", input: { required: { name: [["a.png"], {}] } }, output: [] }
          }
        }),
        Effect.gen(function* () {
          const comfy = yield* ComfyClient.ComfyClient
          const inputs = Effect.map(comfy("GetObjectInfo", {}), (info) =>
            Record.map(info, (definition) => definition.input.required)
          )
          const before = yield* inputs
          yield* uploadImage("b.png", FakeComfy.imageBytes)
          yield* uploadImage("c.mp4", new Uint8Array([1]))
          assert.deepStrictEqual(yield* inputs, {
            ...before,
            LoadImage: { image: [["a.png", "b.png"], { image_upload: true }] },
            LoadVideo: { file: ["COMBO", { options: ["c.mp4"], video_upload: true }] }
          })
        })
      )
    )

    it.effect("refuses a missing file of each of ComfyUI's loaders, with the loader's own reason", () =>
      withFake(
        env({}),
        Effect.gen(function* () {
          const comfy = yield* ComfyClient.ComfyClient
          const details = yield* Effect.forEach(
            [
              loads("LoadAudio", { audio: "a.wav" }),
              loads("LoadVideo", { file: "a.mp4" }),
              loads("LoadLatent", { latent: "a.latent" }),
              loads("Load3D", { model_file: "3d/a.glb" })
            ],
            (workflow) =>
              Effect.map(Effect.flip(comfy("QueuePrompt", { workflow })), (error) =>
                Schema.is(ComfyError.PromptValidationError)(error)
                  ? error.nodeErrors["1"]?.errors[0]?.details
                  : error.message
              )
          )
          assert.deepStrictEqual(details, [
            "audio - Invalid audio file: a.wav",
            "file - Invalid video file: a.mp4",
            "latent - Invalid latent file: a.latent",
            "model_file - Invalid 3D model file: 3d/a.glb"
          ])
          // `none` is no file.
          yield* comfy("QueuePrompt", { workflow: loads("Load3D", { model_file: "none" }) })
        })
      )
    )

    it.effect("runs only the output nodes that pass and what they read from, and queues those", () =>
      Effect.gen(function* () {
        const missing = yield* Ref.make<ReadonlyArray<string>>([])
        yield* withFake(
          env({
            onPrompt: (prompt) =>
              Effect.as(
                Ref.set(missing, prompt.missingFiles),
                cases.Succeed.make({ outputs: { "2": caption, "4": caption } })
              )
          }),
          Effect.gen(function* () {
            const workflow = {
              "1": { class_type: "LoadImage", inputs: { image: "cat.png" } },
              "2": save("1"),
              "3": { class_type: "LoadImage", inputs: { image: "gone.png" } },
              "4": save("3"),
              "5": { class_type: "LoadImage", inputs: { image: "dog.png" } }
            }
            const promptId = ComfySchema.PromptId.make("7d1f7c52-0a43-4f2e-9b7e-0a5f6d0c1e2b")
            const ran = yield* runOf(workflow, promptId)
            assert.deepStrictEqual(executingOf(ran), ["1", "2"])
            assert.deepStrictEqual(outputsOfRun(ran), Option.some({ "2": caption }))
            assert.deepStrictEqual(yield* Ref.get(missing), ["4"])
            const entries = yield* Schema.decodeUnknownEffect(Entries)(yield* jsonAt(`/history/${promptId}`))
            assert.deepStrictEqual(entries[promptId]?.prompt[4], ["2"])
          })
        )
      })
    )

    it.effect("writes the files a node's outputs name once the node finishes", () =>
      withFake(
        env({
          onPrompt: () =>
            Effect.succeed(
              cases.Fail.make({
                nodeId: "3",
                exceptionType: "ValueError",
                message: "boom",
                outputs: { "4": { images: [thumbnail] }, "9": { images: [upscaled] } }
              })
            )
        }),
        Effect.gen(function* () {
          yield* runOf(Samples.txt2img, ComfySchema.PromptId.make("2f3f7c52-0a43-4f2e-9b7e-0a5f6d0c1e2b"))
          assert.strictEqual(yield* view("thumb.png&type=temp"), 200)
          assert.strictEqual(yield* view("upscaled.png&type=output&subfolder=big"), 404)
        })
      )
    )

    it.effect("gives a file the type its name says, and none that can carry a script", () =>
      withFake(
        env({
          files: Array.map(["a.png", "a.webp", "a.mp4", "a.svg", "a.latent"], (filename) => ({
            file: { filename, subfolder: "", type: "input" as const },
            bytes: new Uint8Array([1])
          }))
        }),
        Effect.gen(function* () {
          const types = yield* Effect.forEach(["a.png", "a.webp", "a.mp4", "a.svg", "a.latent"], (name) =>
            Effect.map(get(`/view?filename=${name}&type=input`), (response) => response.headers["content-type"])
          )
          assert.deepStrictEqual(types, [
            "image/png",
            "image/webp",
            "video/mp4",
            "application/octet-stream",
            "application/octet-stream"
          ])
        })
      )
    )

    it.effect("replaces a class it lacks as ComfyUI does before it checks the prompt", () =>
      Effect.gen(function* () {
        const seen = yield* Ref.make<ReadonlyArray<unknown>>([])
        yield* withFake(
          env({
            nodeReplacements: {
              OldLoader: [
                {
                  new_node_id: "LoadImage",
                  old_node_id: "OldLoader",
                  old_widget_ids: null,
                  input_mapping: [
                    { new_id: "image", old_id: "file" },
                    { new_id: "upload", set_value: "image" }
                  ],
                  output_mapping: [
                    { new_idx: 1, old_idx: 0 },
                    { new_idx: 0, old_idx: 1 }
                  ]
                }
              ],
              // The fake lacks the new class too, so the node stays.
              OldOther: [{ new_node_id: "NewOther", old_node_id: "OldOther", old_widget_ids: null }]
            },
            onPrompt: (prompt) =>
              Effect.as(
                Ref.update(seen, (all) => [...all, prompt.workflow]),
                cases.Succeed.make({})
              )
          }),
          Effect.gen(function* () {
            const comfy = yield* ComfyClient.ComfyClient
            const saved = { class_type: "SaveImage", inputs: { images: ["1", 1], filename_prefix: "x" } }
            const other = { class_type: "OldOther", inputs: { a: 1 } }
            const old = { class_type: "OldLoader", inputs: { file: "cat.png", extra: 1 }, _meta: { title: "Mine" } }
            yield* comfy("QueuePrompt", { workflow: { "1": old, "2": saved, "3": other } })
            assert.deepStrictEqual(yield* Ref.get(seen), [
              {
                "1": {
                  class_type: "LoadImage",
                  inputs: { image: "cat.png", upload: "image" },
                  _meta: { title: "Mine" }
                },
                "2": { ...saved, inputs: { ...saved.inputs, images: ["1", 0] } },
                "3": other
              }
            ])
          })
        )
      })
    )

    it.effect(
      "refuses a workflow whose upload is gone, as ComfyUI's LoadImage check does, until it is uploaded again",
      () =>
        withFake(
          env({}),
          Effect.gen(function* () {
            const fake = yield* FakeComfy.Fake
            const comfy = yield* ComfyClient.ComfyClient
            const run = Effect.flatMap(uploadImage("photo.png", FakeComfy.imageBytes), (stored) =>
              ComfySchema.outputsOf(comfy("Run", { workflow: loading(stored.filename) }))
            )
            yield* run
            yield* fake.clearUploads
            const stale = yield* Effect.flip(ComfySchema.outputsOf(comfy("Run", { workflow: loading("photo.png") })))
            assert.instanceOf(stale, ComfyError.PromptValidationError)
            assert.deepStrictEqual(ComfyError.missingInputFiles(stale), [
              { nodeId: "1", classType: "LoadImage", inputName: "image", file: "photo.png" }
            ])
            // Uploaded again, the same workflow runs.
            yield* run
            assert.deepStrictEqual(yield* fake.submittedWorkflows, [loading("photo.png"), loading("photo.png")])
          })
        )
    )
  })
}

layer(fakeComfyNodeWith({ features: customFeatures }))("FakeComfy options over a socket", (it) => {
  it.effect("answers a client's feature flags with those it is given", () =>
    Effect.gen(function* () {
      const { baseUrl } = yield* ComfyConnection.ComfyConnection
      const url = new URL("/ws?clientId=flags", baseUrl)
      url.protocol = "ws:"
      const socket = yield* Socket.makeWebSocket(url.href)
      const writer = yield* socket.writer
      const reader = yield* socket.reader
      yield* reader.pull
      yield* writer.write(ComfyEvents.featureFlags)
      const [reply] = yield* reader.pull
      assert.deepStrictEqual(yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))(reply), {
        type: "feature_flags",
        data: customFeatures
      })
    }).pipe(Effect.scoped)
  )
})

layer(FakeComfy.layerClient, { buildPerTest: true })("FakeComfy in memory", (it) => {
  it.effect("connects, asks for previews with metadata and hears the queue, as over TCP", () =>
    Effect.gen(function* () {
      const connection = yield* ComfyConnection.ComfyConnection
      const events = yield* connection.events
      assert.deepStrictEqual(yield* PubSub.take(events), ComfyEvents.ServerEvent.cases.Connected.make({}))
      assert.deepStrictEqual(
        yield* PubSub.take(events),
        ComfyEvents.ServerEvent.cases.Status.make({ queueRemaining: 0 })
      )
      assert.deepStrictEqual(
        yield* Stream.runHead(Stream.filter((yield* FakeComfy.Fake).hellos, (all) => all.length > 0)),
        Option.some([ComfyEvents.featureFlags])
      )
      assert.isTrue(connection.baseUrl.hostname === "comfyui.invalid")
    }).pipe(Effect.scoped)
  )

  it.effect("connects again when the fake drops its socket", () =>
    Effect.gen(function* () {
      const fake = yield* FakeComfy.Fake
      const connection = yield* ComfyConnection.ComfyConnection
      const events = yield* connection.events
      // `Connected`, `Status` and `FeatureFlags`.
      yield* PubSub.takeBetween(events, 3, 3)
      // Up for a second, so the socket is opened again as soon as it closes.
      yield* TestClock.adjust("1 second")
      yield* fake.dropSockets
      assert.deepStrictEqual(yield* PubSub.take(events), ComfyEvents.ServerEvent.cases.Connected.make({}))
      assert.strictEqual(yield* connection.connects, 2)
      assert.deepStrictEqual(
        yield* Stream.runHead(Stream.filter(fake.clients, (clients) => clients.length === 1)),
        Option.some([connection.clientId])
      )
    }).pipe(Effect.scoped)
  )

  it.effect("runs a prompt queued without a client by its class types, and interrupts it when asked", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const busy = yield* ComfySchema.randomPromptId
      yield* comfy("QueuePrompt", { workflow: scenario("Busy"), promptId: busy })
      yield* Stream.runHead(Stream.filter(comfy("QueueStatus"), (queue) => queue.running.length === 1))
      yield* comfy("Interrupt", { any: true })
      const ended = yield* Effect.flip(Stream.runDrain(comfy("WatchPrompt", { promptId: busy })))
      assert.instanceOf(ended, ComfyError.RunInterrupted)
    }).pipe(Effect.scoped)
  )
})

const RawLogs = Schema.Struct({
  entries: Schema.Array(Schema.Struct({ t: Schema.String, m: Schema.String })),
  size: Schema.Struct({ cols: Schema.Int, rows: Schema.Int })
})

const rawLogs = Effect.flatMap(jsonAt("/internal/logs/raw"), (body) => Schema.decodeUnknownEffect(RawLogs)(body))

const subscribeLogs = (body: string) =>
  Effect.map(
    execute(HttpClientRequest.patch("/internal/logs/subscribe").pipe(HttpClientRequest.bodyText(body))),
    (response) => response.status
  )

const LogsMessage = Schema.Struct({
  type: Schema.Literal("logs"),
  data: Schema.Struct({
    entries: Schema.Array(Schema.Struct({ t: Schema.String, m: Schema.String })),
    size: Schema.NullOr(Schema.Struct({ cols: Schema.Int, rows: Schema.Int }))
  })
})
const isLogsMessage = Schema.is(LogsMessage)

// The `logs` messages a socket gets, from now until it closes.
const logsMessages = (reader: Socket.Reader) => Stream.filter(messagesOf(reader), (message) => isLogsMessage(message))

layer(Env, { buildPerTest: true })("FakeComfy log", (it) => {
  it.effect("keeps each write with Python's time, a carriage return's in place of an unended line, the last 300", () =>
    Effect.gen(function* () {
      const fake = yield* FakeComfy.Fake
      yield* fake.log("loading\n")
      yield* TestClock.adjust("1500 millis")
      yield* fake.log("10%")
      yield* fake.log("\r20%")
      // A line that ended stays.
      yield* fake.log("\n")
      yield* fake.log("\rdone\n")
      const { entries, size } = yield* rawLogs
      assert.deepStrictEqual(entries, [
        { t: "1970-01-01T00:00:00", m: "loading\n" },
        { t: "1970-01-01T00:00:01.500000", m: "\r20%" },
        { t: "1970-01-01T00:00:01.500000", m: "\n" },
        { t: "1970-01-01T00:00:01.500000", m: "\rdone\n" }
      ])
      assert.deepStrictEqual(size, { cols: 80, rows: 24 })
      yield* Effect.forEach(Array.range(1, 300), (n) => fake.log(`${n}\n`), { discard: true })
      const kept = (yield* rawLogs).entries
      assert.strictEqual(kept.length, 300)
      assert.deepStrictEqual([kept[0]?.m, kept[299]?.m], ["1\n", "300\n"])
    }).pipe(Effect.scoped)
  )

  it.effect("logs a prompt as POST /prompt starts, before it reads the body", () =>
    Effect.gen(function* () {
      yield* execute(HttpClientRequest.post("/prompt").pipe(HttpClientRequest.bodyText("not json")))
      assert.deepStrictEqual(
        Array.map((yield* rawLogs).entries, (entry) => entry.m),
        ["\u{1b}[32m[INFO]\u{1b}[0m got prompt\n"]
      )
    }).pipe(Effect.scoped)
  )

  it.effect(
    "sends each write to the client ids subscribed, with the terminal's size once, and drops one with no socket",
    () =>
      Effect.gen(function* () {
        const fake = yield* FakeComfy.Fake
        const { reader } = yield* greeted("?clientId=x")
        const messages = yield* Stream.toQueue(logsMessages(reader), { capacity: "unbounded" })
        assert.strictEqual(yield* subscribeLogs('{"clientId":"x","enabled":true}'), 200)
        assert.strictEqual(yield* subscribeLogs('{"clientId":"gone","enabled":true}'), 200)
        yield* fake.log("one\n")
        yield* fake.log("two\n")
        assert.deepStrictEqual(
          Array.map(yield* Queue.takeN(messages, 2), (message) => message.data),
          [
            { entries: [{ t: "1970-01-01T00:00:00", m: "one\n" }], size: { cols: 80, rows: 24 } },
            { entries: [{ t: "1970-01-01T00:00:00", m: "two\n" }], size: null }
          ]
        )
        assert.deepStrictEqual(yield* Stream.runHead(fake.logSubscribers), Option.some(["x"]))
        // `enabled` is read as Python takes truth.
        assert.strictEqual(yield* subscribeLogs('{"clientId":"x","enabled":0}'), 200)
        assert.deepStrictEqual(yield* Stream.runHead(fake.logSubscribers), Option.some([]))
        yield* fake.log("three\n")
        assert.strictEqual(yield* Queue.size(messages), 0)
      }).pipe(Effect.scoped)
  )

  it.effect("drops a client id whose later socket closed, though an earlier one with that id is open", () =>
    Effect.gen(function* () {
      const fake = yield* FakeComfy.Fake
      yield* greeted("?clientId=x")
      yield* Effect.scoped(greeted("?clientId=x"))
      yield* fake.clients.pipe(
        Stream.filter((ids) => Array.length(Array.filter(ids, (id) => id === "x")) === 1),
        Stream.runHead
      )
      assert.strictEqual(yield* subscribeLogs('{"clientId":"x","enabled":true}'), 200)
      yield* fake.log("one\n")
      assert.deepStrictEqual(yield* Stream.runHead(fake.logSubscribers), Option.some([]))
    }).pipe(Effect.scoped)
  )

  it.effect("answers a subscription Python cannot read with a 500, and keeps no id that names no socket", () =>
    Effect.gen(function* () {
      const fake = yield* FakeComfy.Fake
      for (const body of [
        "not json",
        "[]",
        '{"enabled":true}',
        '{"clientId":"x"}',
        '{"clientId":["x"],"enabled":true}'
      ]) {
        assert.strictEqual(yield* subscribeLogs(body), 500, body)
      }
      assert.strictEqual(yield* subscribeLogs('{"clientId":1,"enabled":true}'), 200)
      assert.deepStrictEqual(yield* Stream.runHead(fake.logSubscribers), Option.some([]))
    }).pipe(Effect.scoped)
  )

  it.effect("serves ComfyUI's own node replacements", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* jsonAt("/node_replacements"), FakeComfy.nodeReplacements)
    }).pipe(Effect.scoped)
  )
})

layer(Layer.empty)("FakeComfy worker", (it) => {
  // Counts what the fake's fibers schedule, rather than running it under
  // `Atom.runtime`: that never yields to the event loop, so a worker that wakes
  // itself would hang the whole run there, past vitest's own timeout.
  it.effect("does nothing while no prompt comes", () =>
    Effect.gen(function* () {
      const scheduled = MutableRef.make(0)
      const scheduler = new Scheduler.MixedScheduler("async", (task) => {
        MutableRef.increment(scheduled)
        const handle = setImmediate(task)
        return () => clearImmediate(handle)
      })
      const turn = Effect.callback<void>((resume) => {
        const handle = setImmediate(() => resume(Effect.void))
        return Effect.sync(() => clearImmediate(handle))
      })
      const turns = Effect.repeat(turn, { times: 50 })
      yield* Layer.build(FakeComfy.layerClient).pipe(Effect.provideService(Scheduler.Scheduler, scheduler))
      yield* turns
      const settled = MutableRef.get(scheduled)
      assert.isAbove(settled, 0)
      yield* turns
      assert.strictEqual(MutableRef.get(scheduled), settled)
    }).pipe(Effect.scoped)
  )
})

layer(Layer.empty)("FakeComfy cache", (it) => {
  it.effect("runs no node that an outcome says is cached, and sends what it put out before", () =>
    withFake(
      FakeComfy.layerClientWith(
        always(
          cases.Succeed.make({
            cached: ["4", "6", "9"],
            outputs: { "9": { images: [FakeComfy.outputImage] } }
          })
        )
      ),
      Effect.gen(function* () {
        const comfy = yield* ComfyClient.ComfyClient
        const events = yield* Stream.runCollect(comfy("Run", { workflow: Samples.txt2img }))
        const ran: Ran = { events, error: Option.none() }
        assert.deepStrictEqual(
          Array.getSomes(
            Array.map(events, (event) =>
              Predicate.isTagged(event, "Cached") ? Option.some(event.nodes) : Option.none()
            )
          ),
          [["4", "6", "9"]]
        )
        assert.deepStrictEqual(Array.sort(Array.dedupe(executingOf(ran)), Order.String), ["3", "5", "7", "8"])
        assert.deepStrictEqual(ComfySchema.imagesOf(yield* ComfySchema.outputsOf(Stream.fromIterable(events))), [
          FakeComfy.outputImage
        ])
      })
    )
  )

  // As recorded: test/fixtures/comfyui/0.48.0/transcripts/cached.json.
  it.effect("finishes the output nodes of a prompt that is cached whole, and tells of no other node", () =>
    Effect.forEach(
      [
        { outputs: { "9": { images: [FakeComfy.outputImage] } }, executed: ["Executed"] },
        // ComfyUI sends an output of `null` for it, which a run leaves out.
        { outputs: {}, executed: [] }
      ],
      ({ executed, outputs }) =>
        withFake(
          FakeComfy.layerClientWith(always(cases.Succeed.make({ cached: txt2imgOrder, outputs }))),
          Effect.gen(function* () {
            const comfy = yield* ComfyClient.ComfyClient
            const events = yield* Stream.runCollect(comfy("Run", { workflow: Samples.txt2img }))
            assert.deepStrictEqual(
              Array.map(events, ({ _tag }) => _tag),
              ["Queued", "Started", "Cached", ...executed, "ProgressState", "Succeeded"]
            )
            assert.deepStrictEqual(
              Array.flatMap(events, (event) =>
                guards.ProgressState(event)
                  ? Array.map(Record.toEntries(event.nodes), ([node, { state }]) => [node, state])
                  : []
              ),
              [["9", "finished"]]
            )
          })
        ),
      { discard: true }
    )
  )

  it.effect("stops at the node an outcome names, though it is cached as well", () =>
    Effect.gen(function* () {
      const promptId = yield* ComfySchema.randomPromptId
      const stopped = (told: FakeComfy.Outcome) =>
        withFake(FakeComfy.layerClientWith(always(told)), runOf(Samples.txt2img, promptId))
      const failed = yield* stopped(
        cases.Fail.make({ cached: ["4", "3"], nodeId: "3", exceptionType: "RuntimeError", message: "no" })
      )
      assert.isTrue(Option.exists(failed.error, (error) => Schema.is(ComfyError.RunFailed)(error)))
      const interrupted = yield* stopped(cases.Interrupt.make({ cached: ["4", "3"], nodeId: "3" }))
      assert.deepStrictEqual(interrupted.error, Option.some(new ComfyError.RunInterrupted({ promptId, nodeId: "3" })))
    })
  )
})

layer(Layer.empty)("FakeComfy time", (it) => {
  it.effect("lets a node and its steps take their time, and tells nothing of the step that an interrupt ends", () =>
    withFake(
      FakeComfy.layerClientWith(
        always(
          cases.Succeed.make({
            takes: { "4": Duration.seconds(2) },
            progress: {
              "3": [
                { value: 1, max: 3, takes: Duration.seconds(1) },
                { value: 2, max: 3, takes: Duration.seconds(1) },
                { value: 3, max: 3, takes: Duration.seconds(1) }
              ]
            }
          })
        )
      ),
      Effect.gen(function* () {
        const comfy = yield* ComfyClient.ComfyClient
        const promptId = yield* ComfySchema.randomPromptId
        const seen = yield* SubscriptionRef.make<Ran>({ events: [], error: Option.none() })
        const running = yield* comfy("Run", { workflow: Samples.txt2img, promptId }).pipe(
          Stream.runForEach((event) =>
            SubscriptionRef.update(seen, (ran) => ({ ...ran, events: [...ran.events, event] }))
          ),
          Effect.flip,
          Effect.forkChild
        )
        const heard = (what: (ran: Ran) => boolean) =>
          Stream.runHead(Stream.filter(SubscriptionRef.changes(seen), (ran) => what(ran)))
        yield* heard((ran) => Array.contains(executingOf(ran), "4"))
        yield* TestClock.adjust("2 seconds")
        yield* heard((ran) => Array.contains(executingOf(ran), "3"))
        yield* TestClock.adjust("1 second")
        yield* heard((ran) => progressOf(ran).length === 1)
        yield* comfy("Interrupt", { promptId })
        yield* TestClock.adjust("1 second")
        const error = yield* Fiber.join(running)
        assert.deepStrictEqual(error, new ComfyError.RunInterrupted({ promptId, nodeId: "3" }))
        assert.deepStrictEqual(progressOf(yield* SubscriptionRef.get(seen)), [["3", 1, 3]])
      })
    )
  )
})
