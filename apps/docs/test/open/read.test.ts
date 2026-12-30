import { assert, describe, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { Samples } from "effect-comfy/testing"
import { NodeSpec } from "effect-comfy/workflow"
import { read } from "../../src/open/read.ts"
import { jsonOf } from "../../src/value/json.ts"

const specs = Effect.map(
  Effect.orDie(Schema.decodeUnknownEffect(NodeSpec.ObjectInfo)(Samples.objectInfo)),
  (definitions) => NodeSpec.fromObjectInfo(definitions)
)
const opened = (bytes: Uint8Array) => read(bytes, () => specs)
const inText = (value: unknown) => new TextEncoder().encode(jsonOf(value))
const refusal = (bytes: Uint8Array) => Effect.map(Effect.flip(opened(bytes)), ({ reason }) => reason)

describe("read", () => {
  it.effect("opens what the editor saves, what ComfyUI runs, and what it is sent", () =>
    Effect.gen(function* () {
      for (const each of [Samples.txt2imgEditor, Samples.txt2img, { prompt: Samples.txt2img, client_id: "a" }]) {
        const { editor, isResult } = yield* opened(inText(each))
        assert.isAbove(editor.nodes.length, 5)
        assert.isFalse(isResult)
      }
    })
  )

  it.live("opens a PNG that ComfyUI made, and knows that it is what came out", () =>
    Effect.gen(function* () {
      const { editor, isResult } = yield* opened(Samples.png(Samples.pngText("prompt", jsonOf(Samples.txt2img))))
      assert.isAbove(editor.nodes.length, 5)
      assert.isTrue(isResult)
    })
  )

  it.live("says of a PNG without a workflow why that can be", () =>
    Effect.gen(function* () {
      assert.include(yield* refusal(Samples.png()), "many sites take it out")
    })
  )

  it.effect("says what it reads when it is given something else", () =>
    Effect.gen(function* () {
      const webp = new TextEncoder().encode("RIFF\u{0}\u{0}\u{0}\u{0}WEBPVP8 ")
      assert.include(yield* refusal(webp), "This is neither JSON nor a PNG")
      assert.include(yield* refusal(new TextEncoder().encode('{"nodes": [')), "This is neither JSON nor a PNG")
      assert.include(
        yield* refusal(inText({ name: "effect-comfy", version: "0.0.6" })),
        "This is not a ComfyUI workflow"
      )
    })
  )

  it.effect("names the nodes that it would have to know", () =>
    Effect.gen(function* () {
      const reason = yield* refusal(inText({ "1": { class_type: "SomeonesNode", inputs: {} } }))
      assert.include(reason, "this site doesn’t know SomeonesNode")
    })
  )
})
