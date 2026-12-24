import { assert, describe, it } from "@effect/vitest"
import { Effect, Option, Schema } from "effect"
import { ComfyEvents, ComfySchema } from "../src/index.ts"
import * as Wire from "../src/internal/wire.ts"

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
            (event) => ({ [event.node]: event.output })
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
