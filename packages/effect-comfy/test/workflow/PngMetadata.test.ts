import { assert, describe, it } from "@effect/vitest"
import { Array, Effect, Option, Record } from "effect"
import { PngMetadata } from "../../src/workflow/index.ts"
import { png, pngChunk, pngText } from "../../src/testing/Samples.ts"

const prompt = '{"9":{"class_type":"SaveImage","inputs":{"filename_prefix":"ComfyUI"}}}'

describe("PngMetadata", () => {
  it.effect("reads the API-format workflow ComfyUI stores in a saved image", () =>
    Effect.gen(function* () {
      const image = png(
        pngChunk("IHDR", new Uint8Array(13)),
        pngText("prompt", prompt),
        pngText("workflow", '{"nodes":[]}')
      )
      assert.deepStrictEqual(yield* PngMetadata.textChunks(image), { prompt, workflow: '{"nodes":[]}' })
      assert.deepStrictEqual(yield* PngMetadata.workflow(image), {
        "9": { class_type: "SaveImage", inputs: { filename_prefix: "ComfyUI" } }
      })
    })
  )

  // Texts were kept in a plain object, which already "has" `constructor` and
  // `__proto__`, so a chunk with such a keyword was dropped.
  it.effect("reads a keyword Object.prototype has like any other, and keeps the first of two", () =>
    Effect.gen(function* () {
      const image = png(
        pngText("__proto__", "a"),
        pngText("constructor", "b"),
        pngText("toString", "c"),
        pngText("toString", "d")
      )
      const texts = yield* PngMetadata.textChunks(image)
      assert.deepStrictEqual(
        Array.map(["__proto__", "constructor", "toString"], (keyword) => Record.get(texts, keyword)),
        [Option.some("a"), Option.some("b"), Option.some("c")]
      )
    })
  )

  it.effect("says why it cannot read a file", () =>
    Effect.gen(function* () {
      const notPng = yield* Effect.flip(PngMetadata.workflow(new TextEncoder().encode("GIF89a")))
      assert.strictEqual(notPng.message, "This file is not a PNG")
      const noWorkflow = yield* Effect.flip(PngMetadata.workflow(png(pngText("Software", "x"))))
      assert.include(noWorkflow.message, "holds no workflow")
      const cut = png(pngText("prompt", prompt)).subarray(0, 30)
      assert.include((yield* Effect.flip(PngMetadata.textChunks(cut))).message, "runs past the end")
    })
  )
})
