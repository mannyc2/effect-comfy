/** What the fake keeps of the prompts it ran, read as ComfyUI's `/history` and `/api/jobs` read their queries. */
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Layer, Record, Schema, String } from "effect"
import type { UrlParams } from "effect/http"
import { ComfySchema } from "../../../src/index.ts"
import { FakeComfy } from "../../../src/testing/index.ts"
import { save } from "../nodes.ts"
import { QueueItem, ask, ending, get, historyIds, post, serverError } from "./routes.ts"

const idOf = (name: string) => ComfySchema.PromptId.make(`${String.repeat(name, 8)}-0000-4000-8000-000000000000`)

// Runs a prompt of each name in turn, until that of `last` ends.
const run = (names: ReadonlyArray<string>, last: string) =>
  Effect.andThen(
    Effect.forEach(names, (name) => ask(post("/prompt", { prompt: { "1": save("0", name) }, prompt_id: idOf(name) }))),
    ending(idOf(last))
  )

const afterThree = Layer.effectDiscard(run(["a", "b", "c"], "c")).pipe(Layer.provideMerge(FakeComfy.layerClient))

layer(afterThree)("The history of prompts a, b and c", (it) => {
  it.effect.each<readonly [query: UrlParams.Input, kept: string]>([
    [{}, "abc"],
    // The newest ones, and none for 0 or less.
    [{ max_items: 1 }, "c"],
    [{ max_items: 2 }, "bc"],
    [{ max_items: 0 }, ""],
    [{ max_items: -1 }, ""],
    [{ offset: 1 }, "bc"],
    [{ offset: 5 }, ""],
    [{ offset: 1, max_items: 1 }, "b"],
    // It counts the entries only after adding one, so it keeps one at least.
    [{ offset: 0, max_items: 0 }, "a"],
    [{ offset: 2, max_items: -1 }, "c"],
    // A negative offset means the newest `max_items`.
    [{ offset: -2 }, "abc"],
    [{ offset: -2, max_items: 1 }, "c"],
    // Both are read with Python's `int()`, here an Arabic-Indic one.
    [{ offset: " \u0661" }, "bc"],
    [{ max_items: "+1" }, "c"],
    // aiohttp's `query.get` reads the first of a repeated parameter.
    [
      [
        ["max_items", "1"],
        ["max_items", "3"]
      ],
      "c"
    ],
    [
      [
        ["offset", "1"],
        ["offset", "2"]
      ],
      "bc"
    ]
  ])("for %j is %s", ([query, kept]) =>
    Effect.gen(function* () {
      assert.deepStrictEqual(
        yield* historyIds(query),
        Array.map(kept === "" ? [] : String.split(kept, ""), (name) => idOf(name))
      )
    })
  )

  it.effect.each<UrlParams.Input>([
    { max_items: "abc" },
    { max_items: "1.5" },
    { max_items: "" },
    { offset: "abc" },
    { offset: 1, max_items: "abc" },
    { offset: "abc", max_items: 1 }
  ])("for %j is an error", (query) =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* ask(get("/history", query)), serverError)
    })
  )
})

const decodeEntries = Schema.decodeUnknownEffect(Schema.Record(Schema.String, Schema.Struct({ prompt: QueueItem })))

layer(FakeComfy.layerClient, { buildPerTest: true })("A prompt id that runs again", (it) => {
  it.effect("keeps its place in the history, as in Python's dict, with what the second run gave", () =>
    Effect.gen(function* () {
      yield* run(["a", "b", "a", "c"], "c")
      assert.deepStrictEqual(yield* historyIds(), [idOf("a"), idOf("b"), idOf("c")])
      const [, body] = yield* ask(get(`/history/${idOf("a")}`))
      const [number] = (yield* Effect.fromOption(Record.get(yield* decodeEntries(body), idOf("a")))).prompt
      assert.strictEqual(number, 2)
    })
  )
})

layer(FakeComfy.layerClient)("The jobs", (it) => {
  it.effect.each<readonly [query: UrlParams.Input, error: string]>([
    [
      { status: "done,failed,Nope" },
      "Invalid status value(s): done, nope. Valid values: pending, in_progress, completed, failed, cancelled"
    ],
    [{ sort_by: "create_time" }, "sort_by must be 'created_at' or 'execution_duration'"],
    [{ sort_order: "up" }, "sort_order must be 'asc' or 'desc'"],
    [{ limit: "ten" }, "limit must be an integer"],
    [{ limit: 0 }, "limit must be a positive integer"],
    [{ offset: 1.5 }, "offset must be an integer"]
  ])("are not listed for %j", ([query, error]) =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* ask(get("/api/jobs", query)), [400, { error }])
    })
  )

  it.effect.each<readonly [query: UrlParams.Input, limit: number | null]>([
    [{}, null],
    // Case does not matter, a negative offset counts as none, and an empty filter too.
    [{ sort_by: "CREATED_AT", sort_order: "ASC", offset: -3, status: "", limit: "+5" }, 5]
  ])("are listed for %j", ([query, limit]) =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* ask(get("/api/jobs", query)), [
        200,
        { jobs: [], pagination: { offset: 0, limit, total: 0, has_more: false } }
      ])
    })
  )

  it.effect("have none for a prompt ComfyUI does not know", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* ask(get(`/api/jobs/${idOf("d")}`)), [404, { error: "Job not found" }])
    })
  )
})
