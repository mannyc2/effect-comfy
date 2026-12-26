/** The PNGs the fake reads and writes, and what it makes of their channels, where ComfyUI uses Pillow. */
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

type Shown = readonly [mode: Png.Mode, width: number, height: number, samples: ReadonlyArray<number>]

const shown = ({ height, mode, samples, width }: Png.Image): Shown => [mode, width, height, [...samples]]

const image = (mode: Png.Mode, samples: ReadonlyArray<number>, width = 1): Png.Image => ({
  width,
  height: 1,
  mode,
  samples: Uint8Array.from(samples),
  text: []
})

// A PNG that ends after its IHDR chunk.
const headerOnly = (header: {
  readonly width?: number
  readonly depth?: number
  readonly colorType?: number
  readonly interlace?: number
}) => {
  const data = new Uint8Array(13)
  const view = new DataView(data.buffer)
  view.setUint32(0, header.width ?? 1)
  view.setUint32(4, 1)
  view.setUint8(8, header.depth ?? 8)
  view.setUint8(9, header.colorType ?? 2)
  view.setUint8(12, header.interlace ?? 0)
  return Samples.png(Samples.pngChunk("IHDR", data))
}

describe("A PNG", () => {
  it.effect.each<readonly [what: string, bytes: Uint8Array, holds: Shown]>([
    ["whose rows use each of the five filters", allFilters, ["RGB", 3, 5, allFiltersSamples]],
    [
      "as the fake's nodes make it",
      FakeComfy.imageBytes,
      ["RGBA", 2, 2, [255, 0, 0, 255, 0, 255, 0, 128, 0, 0, 255, 0, 255, 255, 255, 255]]
    ]
  ])("%s is read, and written to be read the same", ([, bytes, holds]) =>
    Effect.gen(function* () {
      const read = yield* Effect.fromOption(yield* Png.decode(bytes))
      assert.deepStrictEqual(shown(read), holds)
      assert.deepStrictEqual(yield* Png.decode(yield* Png.encode(read)), Option.some(read))
    })
  )

  it.effect("keeps its text chunks", () =>
    Effect.gen(function* () {
      const { text } = yield* Effect.fromOption(yield* Png.decode(allFilters))
      assert.deepStrictEqual(
        Array.map(text, ([type, data]) => [type, new TextDecoder().decode(data)]),
        [["tEXt", "note\0filtered"]]
      )
    })
  )

  it.effect.each<readonly [what: string, bytes: Uint8Array]>([
    ["is no PNG", new Uint8Array([1, 2, 3])],
    ["has 16-bit samples", headerOnly({ depth: 16 })],
    ["has a palette", headerOnly({ colorType: 3 })],
    ["is interlaced", headerOnly({ interlace: 1 })],
    ["has no width", headerOnly({ width: 0 })],
    ["has no pixels", headerOnly({})],
    ["is cut off", allFilters.subarray(0, allFilters.length - 20)]
  ])("is not read when it %s", ([, bytes]) =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* Png.decode(bytes), Option.none())
    })
  )
})

layer(NodeServices.layer)("A PNG that ComfyUI saved", (files) => {
  files.effect("is written back with its workflow", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const saved = yield* fs.readFile(
        yield* path.fromFileUrl(new URL("../fixtures/comfyui/0.46.4/images/fixture_00001_.png", import.meta.url))
      )
      const read = yield* Effect.fromOption(yield* Png.decode(saved))
      assert.deepStrictEqual([read.mode, read.width, read.height], ["RGB", 64, 64])
      const written = yield* Png.encode(read)
      assert.deepStrictEqual(yield* Png.decode(written), Option.some(read))
      assert.deepStrictEqual(yield* PngMetadata.workflow(written), yield* PngMetadata.workflow(saved))
    })
  )
})

describe("Channels, as Pillow gives them:", () => {
  const la = image("LA", [10, 20, 30, 40], 2)
  it.each<readonly [what: string, made: Option.Option<Png.Image>, is: Option.Option<Shown>]>([
    ["gray as RGBA", Option.some(Png.toRgba(image("L", [7]))), Option.some(["RGBA", 1, 1, [7, 7, 7, 255]])],
    [
      "gray with alpha as RGBA",
      Option.some(Png.toRgba(la)),
      Option.some(["RGBA", 2, 1, [10, 10, 10, 20, 30, 30, 30, 40]])
    ],
    ["the colors of an image", Option.some(Png.rgbChannels(la)), Option.some(["RGB", 2, 1, [10, 10, 10, 30, 30, 30]])],
    [
      "the alpha of an RGBA image",
      Option.some(Png.alphaChannel(image("RGBA", [1, 2, 3, 4]))),
      Option.some(["RGBA", 1, 1, [0, 0, 0, 4]])
    ],
    // `/view?channel=a` looks for alpha in an RGBA image only.
    [
      "no alpha of an image that is not RGBA",
      Option.some(Png.alphaChannel(la)),
      Option.some(["RGBA", 2, 1, [0, 0, 0, 255, 0, 0, 0, 255]])
    ],
    [
      "an image with the alpha of another",
      Png.withAlphaOf(image("RGB", [1, 2, 3, 4, 5, 6], 2), la),
      Option.some(["RGBA", 2, 1, [1, 2, 3, 20, 4, 5, 6, 40]])
    ],
    ["nothing with the alpha of an image of another size", Png.withAlphaOf(image("RGB", [1, 2, 3]), la), Option.none()]
  ])("%s", (_, made, is) => {
    assert.deepStrictEqual(
      Option.map(made, (each) => shown(each)),
      is
    )
  })
})
