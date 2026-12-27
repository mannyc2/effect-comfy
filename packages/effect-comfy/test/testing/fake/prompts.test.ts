/** What the fake makes of the body of a `POST /prompt`, as ComfyUI's `post_prompt` does. */
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Option, Record, Schema, String } from "effect"
import { HttpClientRequest } from "effect/http"
import { ComfyClient, ComfySchema } from "../../../src/index.ts"
import { FakeComfy } from "../../../src/testing/index.ts"
import { node, save } from "../nodes.ts"
import { type Answer, QueueItem, ask, ending, get, pending, post, send, serverError } from "./routes.ts"

const prompt = { "1": save("0") }

const refused = (type: string, message: string, details = message, extraInfo = {}): Answer => [
  400,
  { error: { type, message, details, extra_info: extraInfo }, node_errors: {} }
]

const uuid = "1b4e28ba-2fa1-41d2-883f-0016d3cca427"
const nilUuid = "00000000-0000-0000-0000-000000000000"

const decodeAccepted = Schema.decodeUnknownEffect(
  Schema.Struct({ prompt_id: Schema.String, number: Schema.Finite, node_errors: Schema.Struct({}) })
)

layer(FakeComfy.layerClient)("The id of a prompt", (it) => {
  it.effect.each<readonly [what: string, promptId: unknown]>([
    ["a word", "fake-success"],
    ["in capitals", String.toUpperCase(uuid)],
    ["in braces", `{${uuid}}`],
    ["without its hyphens", String.replaceAll(uuid, "-", "")],
    ["a number", 7]
  ])("is refused when it is %s", ([, promptId]) =>
    Effect.gen(function* () {
      assert.deepStrictEqual(
        yield* ask(post("/prompt", { prompt, prompt_id: promptId })),
        refused(
          "invalid_prompt_id",
          "prompt_id must be a valid UUID",
          "prompt_id must be a UUID string in canonical lowercase hyphenated form; omit it to let the server generate one"
        )
      )
    })
  )

  it.effect.each(["1b4e28ba-2fa1-11d2-883f-0016d3cca427", nilUuid])("may be a UUID of any version: %s", (promptId) =>
    Effect.gen(function* () {
      const [, body] = yield* ask(post("/prompt", { prompt, prompt_id: promptId }))
      assert.deepInclude(body, { prompt_id: promptId, node_errors: {} })
    })
  )

  it.effect("is ComfyUI's to make when none is sent, or null, another one each time", () =>
    Effect.gen(function* () {
      const ids = yield* Effect.forEach([{}, {}, { prompt_id: null }], (body) =>
        Effect.flatMap(ask(post("/prompt", { prompt, ...body })), ([, accepted]) =>
          Effect.map(decodeAccepted(accepted), ({ prompt_id }) => prompt_id)
        )
      )
      assert.isTrue(Array.every(ids, (id) => Schema.is(ComfySchema.NewPromptId)(id)))
      assert.strictEqual(Array.dedupe(ids).length, 3)
      assert.deepStrictEqual(yield* Effect.forEach(ids, (id) => ending(id)), ["succeeded", "succeeded", "succeeded"])
    })
  )
})

layer(FakeComfy.layerClient)("The number of a prompt", (it) => {
  it.effect("is its count, which also counts those refused, or the number sent", () =>
    Effect.gen(function* () {
      const sent: ReadonlyArray<readonly [body: Readonly<Record<string, unknown>>, numberOrStatus: number]> = [
        [{ prompt }, 0],
        // `front` puts it before the rest, when Python takes it as true.
        [{ prompt, front: true }, -1],
        [{ prompt, front: [0] }, -2],
        [{ prompt, front: [] }, 3],
        [{ prompt, front: null }, 4],
        // A number that is sent, as `float()` reads it, counts for none.
        [{ prompt, number: " 1_0.5e1 " }, 105],
        [{ prompt, number: "-3", front: true }, -3],
        [{ prompt, number: true }, 1],
        [{ prompt, number: "abc" }, 500],
        [{ prompt, number: null }, 500],
        [{ number: 1 }, 400],
        [{ prompt }, 5],
        [{}, 400],
        [{ prompt, prompt_id: "refused" }, 400],
        [{ prompt }, 8]
      ]
      const answers = yield* Effect.forEach(sent, ([body]) =>
        Effect.map(ask(post("/prompt", body)), ([status, answer]) =>
          Option.getOrElse(
            Option.map(
              Schema.decodeUnknownOption(Schema.Struct({ number: Schema.Finite }))(answer),
              (each) => each.number
            ),
            () => status
          )
        )
      )
      assert.deepStrictEqual(
        answers,
        Array.map(sent, ([, number]) => number)
      )
    })
  )

  it.effect.each([
    ["nan", "NaN"],
    ["-inf", "-Infinity"],
    ["Infinity", "Infinity"]
  ])("%s is written as %s, for which JSON has no word", ([number, written]) =>
    Effect.gen(function* () {
      const { text } = yield* send(post("/prompt", { prompt, number }))
      assert.include(yield* text, `"number":${written},`)
    })
  )
})

layer(FakeComfy.layerClient)("A body that ComfyUI cannot take", (it) => {
  it.effect("names no prompt", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* ask(post("/prompt", {})), refused("no_prompt", "No prompt provided"))
    })
  )

  it.effect.each<readonly [what: string, node: unknown, answer: Answer]>([
    [
      "a node without a class",
      { inputs: {}, _meta: { title: "Mine" } },
      refused(
        "missing_node_type",
        "Node 'Mine' has no class_type. The workflow may be corrupted or a custom node is missing.",
        "Node ID '#2'",
        { node_id: "2", class_type: null, node_title: "Mine" }
      )
    ],
    [
      "one without a title either",
      {},
      refused(
        "missing_node_type",
        "Node 'ID #2' has no class_type. The workflow may be corrupted or a custom node is missing.",
        "Node ID '#2'",
        { node_id: "2", class_type: null, node_title: null }
      )
    ],
    [
      "one whose class is no text",
      { class_type: null, inputs: {} },
      refused("missing_node_type", "Node 'None' not found. The custom node may not be installed.", "Node ID '#2'", {
        node_id: "2",
        class_type: null,
        node_title: null
      })
    ],
    ["a text for a node", "a fox", serverError],
    ["a node with a text for its inputs", { class_type: "SaveImage", inputs: "a fox" }, serverError]
  ])("has %s", ([, broken, answer]) =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* ask(post("/prompt", { prompt: { ...prompt, "2": broken } })), answer)
    })
  )

  it.effect("has a number that is none", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* ask(post("/prompt", { prompt, number: "abc" })), serverError)
    })
  )
})

const waiting = { "1": node("Waits") }

const Kept = Schema.Struct({ prompt: QueueItem })
const Job = Schema.Struct({
  workflow: Schema.Struct({ extra_data: Schema.Record(Schema.String, Schema.Unknown) }),
  create_time: Schema.Finite
})

const editorWorkflow = (id: string) => ({ extra_pnginfo: { workflow: { id } } })

layer(FakeComfy.layerClient, { buildPerTest: true })("The extra_data of a prompt", (it) => {
  it.effect.each<
    readonly [what: string, body: Readonly<Record<string, unknown>>, kept: Array<[key: string, value: unknown]>]
  >([
    [
      "with the client, the editor workflow's id and the header's source, and without its own metadata or keys",
      {
        client_id: "x",
        extra_data: {
          ...editorWorkflow("w-1"),
          workflow_metadata: { stale: true },
          api_key_comfy_org: "secret",
          auth_token_comfy_org: "secret"
        }
      },
      [
        ["extra_pnginfo", { workflow: { id: "w-1" } }],
        ["client_id", "x"],
        ["workflow_metadata", { workflow_id: "w-1" }],
        ["comfy_usage_source", "tests"]
      ]
    ],
    [
      "with the body's metadata before the workflow's id, and its own source before the header's",
      {
        workflow_metadata: { name: "txt2img" },
        extra_data: { comfy_usage_source: "editor", ...editorWorkflow("w-1") }
      },
      [
        ["comfy_usage_source", "editor"],
        ["extra_pnginfo", { workflow: { id: "w-1" } }],
        ["workflow_metadata", { name: "txt2img" }]
      ]
    ]
  ])("is kept %s", ([, body, kept]) =>
    Effect.gen(function* () {
      yield* ask(
        HttpClientRequest.setHeader(
          post("/prompt", { ...body, prompt: waiting, prompt_id: uuid }),
          "Comfy-Usage-Source",
          "tests"
        )
      )
      const inQueue = Array.map(yield* pending, ([, , , extraData]) => extraData)
      yield* (yield* FakeComfy.Fake).release
      yield* ending(uuid)
      const [, history] = yield* ask(get(`/history/${uuid}`))
      const inHistory = Record.map(
        yield* Schema.decodeUnknownEffect(Schema.Record(Schema.String, Kept))(history),
        (entry) => entry.prompt[3]
      )
      const [, body2] = yield* ask(get(`/api/jobs/${uuid}`))
      const job = yield* Schema.decodeUnknownEffect(Job)(body2)
      // Its keys come in this order everywhere.
      assert.deepStrictEqual(
        Array.map([...inQueue, ...Record.values(inHistory), job.workflow.extra_data], (extraData) =>
          Record.toEntries(extraData)
        ),
        Array.makeBy(3, (): typeof kept => [...kept, ["create_time", job.create_time]])
      )
    })
  )
})

const withId = (id: string) => ({ workflow_id: id })

// `{"workflow_id": "..."}` is 19 characters around the id.
const longest = String.repeat("x", 237)

layer(FakeComfy.layerClient)("Workflow metadata", (it) => {
  it.effect.each<readonly [what: string, body: Readonly<Record<string, unknown>>, kept: unknown]>([
    ["of 256 characters is kept", { workflow_metadata: withId(longest) }, withId(longest)],
    ["of 257 is not", { workflow_metadata: withId(`${longest}x`) }, undefined],
    // As Python's `json.dumps` writes it: an é is `\u00e9`, and a character past U+FFFF two such escapes.
    [
      "counts an é as 6",
      { workflow_metadata: withId(`${String.repeat("\u{e9}", 39)}xxx`) },
      withId(`${String.repeat("\u{e9}", 39)}xxx`)
    ],
    ["counts 40 of them as too many", { workflow_metadata: withId(String.repeat("\u{e9}", 40)) }, undefined],
    [
      "counts an emoji as 12",
      { workflow_metadata: withId(`${String.repeat("\u{1f600}", 19)}xxxxxxxxx`) },
      withId(`${String.repeat("\u{1f600}", 19)}xxxxxxxxx`)
    ],
    ["counts 20 of them as too many", { workflow_metadata: withId(String.repeat("\u{1f600}", 20)) }, undefined],
    [
      "that is too long gives way to the workflow's id",
      { workflow_metadata: withId(`${longest}x`), extra_data: editorWorkflow("w-1") },
      withId("w-1")
    ],
    ["of the workflow's id may be as long", { extra_data: editorWorkflow(longest) }, withId(longest)],
    ["of the workflow's id may be no longer", { extra_data: editorWorkflow(`${longest}x`) }, undefined]
  ])("%s", ([, body, kept]) =>
    Effect.gen(function* () {
      const promptId = yield* ComfySchema.randomPromptId
      yield* ask(post("/prompt", { ...body, prompt: waiting, prompt_id: promptId }))
      const listed = Array.findFirst(yield* pending, ([, id]) => id === promptId)
      assert.deepStrictEqual(
        Option.map(listed, ([, , , extraData]) => extraData["workflow_metadata"]),
        Option.some(kept)
      )
    })
  )
})

// What became of a request through the fake's connection: its status, or `lost`.
const fate = (path: string, body: unknown) =>
  Effect.match(send(post(path, body)), { onSuccess: ({ status }) => `${status}`, onFailure: () => "lost" })

layer(FakeComfy.layerClient, { buildPerTest: true })("A request that gets lost", (it) => {
  it.effect("is the first of each prompt with a DropsRequest node, by its id, or by its body without one", () =>
    Effect.gen(function* () {
      const dropped = { "1": node("DropsRequest") }
      const fates = yield* Effect.forEach(
        [
          { prompt: dropped, prompt_id: uuid },
          { prompt: dropped, prompt_id: uuid },
          { prompt: dropped, prompt_id: nilUuid },
          { prompt: dropped, prompt_id: nilUuid },
          { prompt: dropped },
          { prompt: dropped },
          { prompt: { ...dropped, "2": save("1") } }
        ],
        (body) => fate("/prompt", body)
      )
      assert.deepStrictEqual(fates, ["lost", "200", "lost", "200", "lost", "200", "lost"])
      assert.strictEqual((yield* (yield* FakeComfy.Fake).submittedWorkflows).length, 3)
    })
  )

  it.effect("is every one with a DropsReply node, once ComfyUI has queued it", () =>
    Effect.gen(function* () {
      const workflow = { "1": node("DropsReply") }
      assert.deepStrictEqual(yield* Effect.forEach([1, 2], () => fate("/prompt", { prompt: workflow })), [
        "lost",
        "lost"
      ])
      assert.deepStrictEqual(yield* (yield* FakeComfy.Fake).submittedWorkflows, [workflow, workflow])
    })
  )

  it.effect.each(["DropsRequest", "DropsReply"])("is none that only holds a workflow with a %s node", (classType) =>
    Effect.gen(function* () {
      const body = { prompt: { "1": node(classType) } }
      assert.strictEqual(yield* fate("/userdata/workflows%2Fmine.json", body), "200")
      const files = yield* (yield* FakeComfy.Fake).files
      assert.deepStrictEqual(Record.get(files, "workflows/mine.json"), Option.some(body))
    })
  )
})

layer(FakeComfy.layerClient)("The words that name a scenario", (it) => {
  it.effect("mean nothing outside a class type: in an input, a title or another class's name", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const words = "Waits Fails Interrupted Busy BadNode DropsRequest DropsReply"
      const workflow = {
        "3": { ...node("BusyBoxLoader", { text: words, image: "Fails" }), _meta: { title: words } },
        "9": save("3", "Fails")
      }
      const outputs = yield* ComfySchema.outputsOf(comfy("Run", { workflow }))
      assert.deepStrictEqual(ComfySchema.imagesOf(outputs), [FakeComfy.outputImage])
    })
  )
})
