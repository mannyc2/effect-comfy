import { assert, describe, it } from "@effect/vitest"
import { Array, DateTime, Effect, Option, Schema } from "effect"
import { SchemaBinary } from "effect/encoding"
import { ComfyEvents, ComfySchema } from "../src/index.ts"
import * as Wire from "../src/internal/wire.ts"
import { Samples } from "../src/testing/index.ts"

const promptId = ComfySchema.PromptId.make("00000000-0000-4000-8000-000000000001")
const image = { filename: "a.png", subfolder: "", type: "output" } as const
const video = { filename: "b.mp4", subfolder: "clips", type: "output", format: "video/h264-mp4" } as const

// A node's output with a value of each kind JSON has. ComfyUI lists every
// value a node returns, but a custom node can send its own `executed`, and
// `/api/jobs` passes on whatever the history holds.
const output = {
  images: [image],
  gifs: [video],
  text: "a cat in a hat",
  count: 3,
  animated: true,
  nothing: null,
  info: { seed: 7 }
}

describe("NodeOutput", () => {
  it.effect("takes values that are not lists from the history, a job and an executed message, as sent", () =>
    Effect.gen(function* () {
      const history = yield* Schema.decodeEffect(Wire.RawHistory)({
        [promptId]: {
          prompt: [0, promptId, {}, {}, ["9"]],
          outputs: { "9": output },
          status: { status_str: "success", messages: [] }
        }
      })
      const job = yield* Schema.decodeEffect(Wire.RawJobDetailResponse)({
        id: promptId,
        status: "completed",
        outputs: { "9": output }
      })
      const executed = ComfyEvents.decodeFrame(
        yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))({
          type: "executed",
          data: { prompt_id: promptId, node: "9", output }
        })
      )
      assert.deepStrictEqual(
        [
          Option.map(Wire.historyEntry(history, promptId), (entry) => entry.outputs),
          Option.fromNullishOr(Wire.toJobDetail(job, false).outputs),
          Option.map(
            Option.filter(executed, (event) => ComfyEvents.ServerEvent.guards.Executed(event)),
            (event) => ({ [event.nodeId]: event.output })
          )
        ],
        [Option.some({ "9": output }), Option.some({ "9": output }), Option.some({ "9": output })]
      )
    })
  )

  it("finds files only in the values that are lists", () => {
    const outputs: ComfySchema.Outputs = { "9": output, "12": { images: "a.png", audio: [image] } }
    assert.deepStrictEqual(ComfySchema.imagesOf(outputs), [image])
    assert.deepStrictEqual(ComfySchema.filesOf(outputs), [
      image,
      { filename: "b.mp4", subfolder: "clips", type: "output" },
      image
    ])
  })

  it("keeps the files of one node and of one folder", () => {
    const preview = { filename: "p.png", subfolder: "", type: "temp" } as const
    const outputs: ComfySchema.Outputs = { "9": output, "12": { images: [preview], audio: [image] } }
    assert.deepStrictEqual(ComfySchema.imagesOf(outputs, { nodeId: "12" }), [preview])
    assert.deepStrictEqual(ComfySchema.imagesOf(outputs, { type: "output" }), [image])
    assert.deepStrictEqual(ComfySchema.filesOf(outputs, { nodeId: "12", type: "output" }), [image])
    assert.deepStrictEqual(ComfySchema.filesOf(outputs, { nodeId: "4" }), [])
    // A node id is read as data, not as one of an object's own keys.
    assert.deepStrictEqual(ComfySchema.filesOf(outputs, { nodeId: "toString" }), [])
  })
})

describe("filePath", () => {
  it("names a file in its folder, as an input that loads it takes it", () => {
    assert.strictEqual(ComfySchema.filePath({ filename: "a.png", subfolder: "", type: "input" }), "a.png")
    assert.strictEqual(
      ComfySchema.filePath({ filename: "b.mp4", subfolder: "clips/2", type: "output" }),
      "clips/2/b.mp4 [output]"
    )
    assert.strictEqual(ComfySchema.filePath({ filename: "p.png", subfolder: "", type: "temp" }), "p.png [temp]")
  })
})

describe("fileRef", () => {
  for (const [value, filename, subfolder, type] of [
    ["a.png", "a.png", "", "input"],
    ["clips/2/b.mp4 [output]", "b.mp4", "clips/2", "output"],
    // As a ComfyUI on Windows writes it.
    ["pets\\cats\\cat.png [temp]", "cat.png", "pets/cats", "temp"],
    ["pets/", "", "pets", "input"]
  ] as const) {
    it(`finds the file that ${value} names`, () => {
      assert.deepStrictEqual(ComfySchema.fileRef(value), { filename, subfolder, type })
    })
  }
})

// The jobs ComfyUI lists as made at these times.
const pageOf = (...created: ReadonlyArray<number>) =>
  Effect.map(
    Schema.decodeEffect(Wire.RawJobsListResponse)({
      jobs: Array.map(created, (create_time) => ({
        id: promptId,
        status: "completed" as const,
        priority: 4,
        create_time
      })),
      pagination: { offset: 0, limit: null, total: created.length, has_more: false }
    }),
    (raw) => Wire.toJobsPage(raw, false)
  )

describe("JobEntry", () => {
  it.effect("reads times in milliseconds, and leaves out one that is no date without losing the page", () =>
    Effect.gen(function* () {
      const { jobs } = yield* pageOf(1_764_000_000_000, 1_764_000_000_000.7, 8_640_000_000_000_001)
      const job = { id: promptId, status: "completed" as const, queueNumber: 4 }
      const createTime = DateTime.makeUnsafe("2025-11-24T16:00:00Z")
      assert.deepStrictEqual(jobs, [{ ...job, createTime }, { ...job, createTime }, job])
    })
  )

  it.effect("goes through a host as JSON and as binary with its times", () =>
    Effect.gen(function* () {
      const { jobs } = yield* pageOf(1_764_000_000_123.7)
      const schema = Schema.Array(ComfySchema.JobEntry)
      const json = Schema.fromJsonString(Schema.toCodecJson(schema))
      assert.deepStrictEqual(yield* Schema.decodeEffect(json)(yield* Schema.encodeEffect(json)(jobs)), jobs)
      const binary = SchemaBinary.toCodec(schema)
      assert.deepStrictEqual(yield* Schema.decodeEffect(binary)(yield* Schema.encodeEffect(binary)(jobs)), jobs)
    })
  )
})

const queued = (workflow: unknown) => ({ _tag: "Queued", promptId, queueNumber: 1, nodeErrors: {}, workflow })

describe("RunEvent", () => {
  // A host's answer, or what `RunSse` sent, is checked by nothing else.
  it.effect("has a workflow when it is queued with one, and nothing else in its place", () =>
    Effect.gen(function* () {
      const decode = Schema.decodeUnknownEffect(Schema.toCodecJson(ComfySchema.RunEvent))
      const event = yield* decode(queued(Samples.txt2img))
      assert.deepStrictEqual<unknown>(event, queued(Samples.txt2img))
      for (const wrong of ["a fox", { "1": null }, Samples.txt2imgEditor]) {
        assert.instanceOf(yield* Effect.flip(decode(queued(wrong))), Schema.SchemaError)
      }
    })
  )
})

describe("WorkflowEntry", () => {
  it.effect("reads a file's time to the millisecond, and leaves out one that is no date without losing the file", () =>
    Effect.gen(function* () {
      const listed = yield* Schema.decodeEffect(Schema.Array(Wire.RawUserFile))(
        Array.map([1_764_000_000.123_456_7, 8_640_000_000_001, undefined], (modified) => ({
          name: "fox.json",
          path: "workflows/fox.json",
          type: "file" as const,
          ...(modified === undefined ? {} : { modified })
        }))
      )
      const entries = Array.getSuccesses(Array.map(listed, (file) => Wire.toWorkflowEntry(file)))
      const modified = DateTime.makeUnsafe("2025-11-24T16:00:00.123Z")
      assert.deepStrictEqual(
        Array.map(entries, (entry) => entry.modified),
        [modified, undefined, undefined]
      )
      const binary = SchemaBinary.toCodec(Schema.Array(ComfySchema.WorkflowEntry))
      assert.deepStrictEqual(yield* Schema.decodeEffect(binary)(yield* Schema.encodeEffect(binary)(entries)), entries)
    })
  )
})
