import { NodeServices } from "@effect/platform-node"
import { assert, describe, it, layer } from "@effect/vitest"
import { Array, Effect, FileSystem, Option, Path } from "effect"
import { FakeComfy, Samples } from "../../src/testing/index.ts"
import * as Png from "../../src/testing/internal/png.ts"
import { PngMetadata } from "../../src/workflow/index.ts"

// A 3 by 5 RGB PNG whose rows use the five filter types in turn (None, Sub,
// Up, Average, Paeth), with one tEXt chunk, as Python's zlib and a hand-made
// encoder wrote it.
const allFilters = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00,
  0x03, 0x00, 0x00, 0x00, 0x05, 0x08, 0x02, 0x00, 0x00, 0x00, 0x0f, 0x13, 0xc1, 0xf5, 0x00, 0x00, 0x00, 0x0d, 0x74,
  0x45, 0x58, 0x74, 0x6e, 0x6f, 0x74, 0x65, 0x00, 0x66, 0x69, 0x6c, 0x74, 0x65, 0x72, 0x65, 0x64, 0x9d, 0x57, 0x44,
  0x5c, 0x00, 0x00, 0x00, 0x28, 0x49, 0x44, 0x41, 0x54, 0x78, 0xda, 0x63, 0x60, 0x70, 0xeb, 0xd1, 0xc8, 0xdb, 0x12,
  0x30, 0xed, 0x0e, 0xa3, 0x5c, 0xca, 0x2a, 0x0d, 0x30, 0x60, 0x92, 0x83, 0x01, 0x66, 0x9b, 0xf8, 0x26, 0x65, 0x30,
  0x60, 0x01, 0xf3, 0x35, 0x80, 0x18, 0x00, 0x34, 0xa2, 0x0a, 0x1a, 0xd7, 0x38, 0x65, 0x83, 0x00, 0x00, 0x00, 0x00,
  0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82
])

const allFiltersSamples = [
  0, 70, 140, 40, 110, 180, 80, 150, 220, 30, 100, 170, 70, 140, 210, 110, 180, 250, 60, 130, 200, 100, 170, 240, 140,
  210, 24, 90, 160, 230, 130, 200, 14, 170, 240, 54, 120, 190, 4, 160, 230, 44, 200, 14, 84
]

// An IHDR chunk: width, height, bit depth, color type, and interlacing.
const header = (width: number, height: number, depth: number, colorType: number, interlace = 0) => {
  const data = new Uint8Array(13)
  const view = new DataView(data.buffer)
  view.setUint32(0, width)
  view.setUint32(4, height)
  view.setUint8(8, depth)
  view.setUint8(9, colorType)
  view.setUint8(12, interlace)
  return Samples.pngChunk("IHDR", data)
}

const image = (mode: Png.Mode, width: number, height: number, samples: ReadonlyArray<number>): Png.Image => ({
  width,
  height,
  mode,
  samples: Uint8Array.from(samples),
  text: []
})

// Fails the test when `bytes` do not decode.
const decodeSome = (bytes: Uint8Array) => Effect.flatMap(Png.decode(bytes), (option) => Effect.fromOption(option))

const shown = (decoded: Png.Image) => ({
  size: [decoded.width, decoded.height],
  mode: decoded.mode,
  samples: [...decoded.samples]
})

describe("png", () => {
  it.effect("undoes each of the five filter types and keeps the text chunks", () =>
    Effect.gen(function* () {
      const decoded = yield* decodeSome(allFilters)
      assert.deepStrictEqual(shown(decoded), { size: [3, 5], mode: "RGB", samples: allFiltersSamples })
      assert.deepStrictEqual(
        Array.map(decoded.text, ([type, data]) => [type, new TextDecoder().decode(data)]),
        [["tEXt", "note\0filtered"]]
      )
      const again = yield* Effect.flatMap(Png.encode(decoded), (bytes) => Png.decode(bytes))
      assert.deepStrictEqual(
        Option.map(again, (written) => shown(written)),
        Option.some(shown(decoded))
      )
      assert.deepStrictEqual(
        Option.map(again, (written) => written.text),
        Option.some(decoded.text)
      )
    })
  )

  it.effect("reads FakeComfy's image", () =>
    Effect.map(Png.decode(FakeComfy.imageBytes), (decoded) =>
      assert.deepStrictEqual(
        Option.map(decoded, (read) => shown(read)),
        Option.some({
          size: [2, 2],
          mode: "RGBA" as const,
          samples: [255, 0, 0, 255, 0, 255, 0, 128, 0, 0, 255, 0, 255, 255, 255, 255]
        })
      )
    )
  )

  it.effect("reads nothing that is not an 8-bit PNG without a palette or interlacing", () =>
    Effect.gen(function* () {
      const refused = [
        new Uint8Array([1, 2, 3]),
        Samples.png(header(1, 1, 16, 2)),
        Samples.png(header(1, 1, 8, 3)),
        Samples.png(header(1, 1, 8, 2, 1)),
        Samples.png(header(0, 1, 8, 2)),
        Samples.png(header(1, 1, 8, 2)),
        allFilters.subarray(0, allFilters.length - 20)
      ]
      for (const bytes of refused) {
        assert.isTrue(Option.isNone(yield* Png.decode(bytes)))
      }
    })
  )

  it.effect("converts as Pillow does", () =>
    Effect.sync(() => {
      const la = image("LA", 2, 1, [10, 20, 30, 40])
      assert.deepStrictEqual([...Png.toRgba(la).samples], [10, 10, 10, 20, 30, 30, 30, 40])
      assert.deepStrictEqual([...Png.toRgba(image("L", 1, 1, [7])).samples], [7, 7, 7, 255])
      assert.deepStrictEqual([...Png.rgbChannels(la).samples], [10, 10, 10, 30, 30, 30])
      // Only an RGBA image has alpha to `/view?channel=a`.
      assert.deepStrictEqual([...Png.alphaChannel(la).samples], [0, 0, 0, 255, 0, 0, 0, 255])
      assert.deepStrictEqual([...Png.alphaChannel(image("RGBA", 1, 1, [1, 2, 3, 4])).samples], [0, 0, 0, 4])
      assert.deepStrictEqual(
        Option.map(Png.withAlphaOf(image("RGB", 1, 1, [1, 2, 3]), la), (masked) => [...masked.samples]),
        Option.none()
      )
      assert.deepStrictEqual(
        Option.map(Png.withAlphaOf(image("RGB", 2, 1, [1, 2, 3, 4, 5, 6]), la), (masked) => [...masked.samples]),
        Option.some([1, 2, 3, 20, 4, 5, 6, 40])
      )
    })
  )

  layer(NodeServices.layer)((withFiles) => {
    withFiles.effect("writes back an image ComfyUI saved with its workflow still readable", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const file = yield* path.fromFileUrl(
          new URL("../fixtures/comfyui/0.46.4/images/fixture_00001_.png", import.meta.url)
        )
        const saved = yield* fs.readFile(file)
        const decoded = yield* decodeSome(saved)
        assert.deepStrictEqual([decoded.width, decoded.height, decoded.mode], [64, 64, "RGB"])
        const written = yield* Png.encode(decoded)
        assert.deepStrictEqual(yield* PngMetadata.workflow(written), yield* PngMetadata.workflow(saved))
        const again = yield* decodeSome(written)
        assert.deepStrictEqual([...again.samples], [...decoded.samples])
      })
    )
  })
})
