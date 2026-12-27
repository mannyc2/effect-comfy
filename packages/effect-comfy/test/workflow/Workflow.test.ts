/** Files that hold a workflow in either format, or none, read as whoever opens one gives them. */
import { assert, describe, it } from "@effect/vitest"
import { Effect, Formatter } from "effect"
import { Samples } from "../../src/testing/index.ts"
import { Workflow } from "../../src/workflow/index.ts"

const { txt2img, txt2imgEditor } = Samples

const ran = Formatter.formatJson(txt2img)
const drawn = Formatter.formatJson(txt2imgEditor)

const file = (text: string) => new TextEncoder().encode(text)
const saved = Samples.png(Samples.pngText("prompt", ran), Samples.pngText("workflow", drawn))

describe("Workflow.fromBytes", () => {
  it.effect.each<
    readonly [what: string, bytes: Uint8Array, prefer: "api" | "editor" | undefined, workflow: Workflow.Workflow]
  >([
    ["what Export (API) writes", file(ran), undefined, txt2img],
    ["what Save writes", file(drawn), undefined, txt2imgEditor],
    ["what Save writes, when the other is preferred", file(drawn), "api", txt2imgEditor],
    ["what ComfyUI ran for a picture", saved, undefined, txt2img],
    ["the graph that a picture was made from", saved, "editor", txt2imgEditor],
    ["the only one a picture has", Samples.png(Samples.pngText("workflow", drawn)), undefined, txt2imgEditor],
    ["the only one, when the other is preferred", Samples.png(Samples.pngText("prompt", ran)), "editor", txt2img],
    [
      "a number that Python writes and JSON has no word for",
      file('{"1":{"class_type":"KSampler","inputs":{"cfg":NaN}}}'),
      undefined,
      { "1": { class_type: "KSampler", inputs: { cfg: null } } }
    ]
  ])("reads %s", ([, bytes, prefer, workflow]) =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* Workflow.fromBytes(bytes, { prefer }), workflow)
    })
  )

  // None of these says any of what the file holds.
  it.effect.each<readonly [what: string, bytes: Uint8Array, message: string]>([
    [
      "a text",
      file("a secret fox"),
      "This is neither JSON nor a PNG, the two kinds of file that a workflow is read from. If ComfyUI made it, open it there, and save the workflow as a file."
    ],
    [
      "JSON of something else",
      file('["a secret fox"]'),
      "This is not a ComfyUI workflow. Save one from ComfyUI with File > Save, or export it with File > Export (API)."
    ],
    [
      "the body of a request",
      file(`{"prompt":${ran}}`),
      "This is what is sent to ComfyUI to queue a workflow, not the workflow. Give what its prompt field holds."
    ],
    [
      "a picture without a workflow",
      Samples.png(),
      "This PNG holds no workflow. ComfyUI's SaveImage stores one unless metadata is turned off, and many sites take it out of the pictures that people put there."
    ],
    [
      "a picture whose graph is cut short",
      Samples.png(Samples.pngText("workflow", '{"nodes":["a secret fox"')),
      "The workflow in this PNG is not JSON that can be read."
    ],
    [
      "a picture whose prompt is cut short",
      Samples.png(Samples.pngText("prompt", '{"1":"a secret fox"')),
      "This PNG's workflow is broken: Expected a valid JSON string"
    ]
  ])("refuses %s, and says what it is", ([, bytes, message]) =>
    Effect.gen(function* () {
      const refused = yield* Effect.flip(Workflow.fromBytes(bytes))
      assert.instanceOf(refused, Workflow.InvalidWorkflow)
      assert.strictEqual(refused.message, message)
    })
  )
})
