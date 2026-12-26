/** Which of a prompt's outputs `GET /api/jobs/{id}` counts, and which it gives the editor to show. */
import { assert, layer } from "@effect/vitest"
import { Effect, Record, Schema, String } from "effect"
import { FakeComfy } from "../../../src/testing/index.ts"
import { ask, ending, get, queue } from "./routes.ts"

// Each node gives its inputs as its outputs.
const Nodes = Schema.Record(
  Schema.String,
  Schema.Struct({ inputs: Schema.Record(Schema.String, Schema.Array(Schema.Unknown)) })
)
const echoing = FakeComfy.layerClientWith({
  onPrompt: ({ workflow }) =>
    Effect.map(Effect.orDie(Schema.decodeUnknownEffect(Nodes)(workflow)), (nodes) =>
      FakeComfy.Outcome.cases.Succeed.make({ outputs: Record.map(nodes, ({ inputs }) => inputs) })
    )
})

const Summary = Schema.Struct({
  outputs_count: Schema.Int,
  previewable_outputs_count: Schema.Int,
  // Left out when there is nothing to show.
  preview_output: Schema.optionalKey(Schema.Unknown)
})

type Outputs = Readonly<Record<string, Readonly<Record<string, ReadonlyArray<unknown>>>>>

const saved = (filename: string) => ({ filename, subfolder: "", type: "output" })
const temporary = (filename: string) => ({ filename, subfolder: "", type: "temp" })

const grins = (count: number) => String.repeat("\u{1f600}", count)

// How many outputs a job that made these says it has, how many the editor can show, and which it shows.
const summarized = Effect.fnUntraced(function* (outputs: Outputs) {
  const promptId = yield* queue(Record.map(outputs, (inputs) => ({ class_type: "Echo", inputs })))
  assert.strictEqual(yield* ending(promptId), "succeeded")
  const [, job] = yield* ask(get(`/api/jobs/${promptId}`))
  const summary = yield* Schema.decodeUnknownEffect(Summary)(job)
  return [summary.outputs_count, summary.previewable_outputs_count, summary.preview_output]
})

layer(echoing)("Of a prompt's outputs, a job", (it) => {
  it.effect.each<readonly [what: string, mediaType: string, output: Readonly<Record<string, unknown>>]>([
    ["an image", "images", temporary("a.bin")],
    ["a video", "video", saved("a.bin")],
    ["a sound", "audio", saved("a.bin")],
    ["a 3D file", "3d", saved("a.bin")],
    ["a text file", "text", saved("a.bin")],
    ["what has a video's format", "gifs", { ...saved("a.bin"), format: "video/h264-mp4" }],
    ["what has a sound's format", "clips", { ...saved("a.bin"), format: "audio/flac" }],
    ["what has a 3D file's extension", "meshes", temporary("A.GLB")],
    ["what has a text file's extension", "files", saved("Notes.MD")]
  ])("shows %s", ([, mediaType, output]) =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* summarized({ "1": { [mediaType]: [output] } }), [
        1,
        1,
        { ...output, nodeId: "1", mediaType }
      ])
    })
  )

  it.effect.each<readonly [what: string, output: unknown, shown: Readonly<Record<string, unknown>>]>([
    ["words", "words", { content: "words" }],
    ["a number", 42, { content: "42" }],
    ["None", null, { content: "None" }],
    ["True", true, { content: "True" }],
    ["a list", ["a", "it's"], { content: `['a', "it's"]` }],
    ["1024 characters of two units each", grins(1024), { content: grins(1024) }],
    ["a longer text, cut", grins(1025), { content: grins(1024), truncated: true }]
  ])("shows text without counting it: %s", ([, output, shown]) =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* summarized({ "1": { text: [output, "later"] } }), [
        0,
        0,
        { ...shown, nodeId: "1", mediaType: "text" }
      ])
    })
  )

  it.effect.each<readonly [what: string, outputs: Outputs[string], count: number]>([
    ["no outputs", {}, 0],
    ["`animated`, a flag, whatever it holds", { animated: [saved("a.webp")] }, 0],
    ["strings that are no text", { names: ["words"] }, 0],
    ["a file the editor cannot show", { latents: [saved("ComfyUI_00001_.latent")] }, 1]
  ])("shows nothing of %s", ([, outputs, count]) =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* summarized({ "1": outputs }), [count, 0, undefined])
    })
  )

  it.effect("shows a 3D file given as its name, and counts no other name", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* summarized({ "1": { "3d": ["mesh.GLB", "notes"] } }), [
        1,
        1,
        { ...saved("mesh.GLB"), nodeId: "1", mediaType: "3d" }
      ])
    })
  )

  it.effect("keeps the media type that a file names itself", () =>
    Effect.gen(function* () {
      const [, , shown] = yield* summarized({ "1": { images: [{ ...saved("a.png"), mediaType: "mine" }] } })
      assert.deepStrictEqual(shown, { ...saved("a.png"), nodeId: "1", mediaType: "mine" })
    })
  )

  // From the last choice to the first, each made of the outputs before it and its own.
  const words = { "1": { text: ["words", "more"] } }
  const textFiles = { ...words, "2": { text: [saved("a.txt"), saved("b.txt")] } }
  const previews = { ...textFiles, "3": { images: [temporary("a.png"), temporary("b.png")] } }
  const all = { ...previews, "4": { images: [saved("c.png"), saved("d.png")] } }
  it.effect.each<readonly [which: string, outputs: Outputs, count: number, shown: Readonly<Record<string, unknown>>]>([
    ["text when there is nothing else", words, 0, { content: "words", nodeId: "1", mediaType: "text" }],
    ["a text file before that", textFiles, 2, { ...saved("a.txt"), nodeId: "2", mediaType: "text" }],
    ["a temporary image before those", previews, 4, { ...temporary("a.png"), nodeId: "3", mediaType: "images" }],
    ["a saved image before all others", all, 6, { ...saved("c.png"), nodeId: "4", mediaType: "images" }]
  ])("shows the first of its kind: %s", ([, outputs, count, shown]) =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* summarized(outputs), [count, count, shown])
    })
  )
})
