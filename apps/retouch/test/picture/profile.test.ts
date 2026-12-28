import { assert, describe, it } from "@effect/vitest"
import { Array, Effect } from "effect"
import { hasMoreColours } from "../../src/picture/profile.ts"

const letters = (text: string) => Array.fromIterable(new TextEncoder().encode(text))
const zeros = (count: number) => Array.replicate(0, count)
const length = (count: number) => [0, 0, Math.floor(count / 256), count % 256]

// The head of a colour profile, and the words that say which colours it is for.
const profile = (says: string) => [...zeros(16), ...letters("RGB "), ...zeros(112), ...letters(says)]

const jpeg = (says: string) => {
  const own = [...letters("ICC_PROFILE"), 0, 1, 1, ...profile(says)]
  const size = own.length + 2
  return [
    0xff,
    0xd8,
    0xff,
    0xe0,
    0,
    4,
    1,
    1,
    0xff,
    0xe2,
    Math.floor(size / 256),
    size % 256,
    ...own,
    0xff,
    0xda,
    ...zeros(40)
  ]
}

const chunk = (name: string, own: ReadonlyArray<number>) => [
  ...length(own.length),
  ...letters(name),
  ...own,
  ...zeros(4)
]

const png = (bits: number) => [
  0x89,
  ...letters("PNG\r\n"),
  0x1a,
  0x0a,
  ...chunk("IHDR", [...length(4), ...length(4), bits, 2, 0, 0, 0]),
  ...chunk("IDAT", zeros(20))
]

const asks = (bytes: ReadonlyArray<number>) => hasMoreColours(Uint8Array.from(bytes))

describe("hasMoreColours", () => {
  it.effect("tells a photo with more colours than a page draws from an ordinary one", () =>
    Effect.gen(function* () {
      assert.isTrue(yield* asks(jpeg("Display P3")))
      assert.isFalse(yield* asks(jpeg("sRGB IEC61966-2.1")))
      assert.isTrue(yield* asks(png(16)))
      assert.isFalse(yield* asks(png(8)))
      assert.isFalse(yield* asks([0xff, 0xd8, 0xff, 0xd9]))
      assert.isFalse(yield* asks([]))
    })
  )
})
