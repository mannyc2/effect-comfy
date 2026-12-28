import { assert, describe, it } from "@effect/vitest"
import { Effect, Option } from "effect"
import * as Png from "../../src/picture/png.ts"

describe("png", () => {
  it.effect("keeps every pixel, and the colour of a transparent one", () =>
    Effect.gen(function* () {
      const data = Uint8ClampedArray.from({ length: 7 * 5 * 4 }, (_, i) =>
        i % 4 === 3 ? (i % 8 === 3 ? 0 : 255) : (i * 37) % 256
      )
      const read = yield* Png.read(yield* Png.write({ width: 7, height: 5, data }))
      assert.deepStrictEqual(read, Option.some({ width: 7, height: 5, data }))
    })
  )

  it.effect("gives none for a file that is no PNG", () =>
    Effect.gen(function* () {
      assert.isTrue(Option.isNone(yield* Png.read(new Uint8Array([255, 216, 255, 224, 0, 16, 74, 70, 73, 70]))))
    })
  )
})
