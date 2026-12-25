import { assert, describe, it } from "@effect/vitest"
import { Array, Effect, Stream } from "effect"
import { run } from "../../src/lab/cuts/lab.ts"
import type { Way } from "../../src/lab/cuts/Tried.ts"

const first = (way: Way) =>
  Effect.map(Stream.runCollect(Stream.take(run(way), 2)), (tries) =>
    Array.map(tries, ({ cut, isDone }) => [cut, isDone])
  )

describe("the cuts", () => {
  it.live(
    "gives the picture to the library, wherever it is cut off, and none to a script that doesn't connect again",
    () =>
      Effect.gen(function* () {
        assert.deepStrictEqual(yield* first("library"), [
          [0, true],
          [200, true]
        ])
        assert.deepStrictEqual(yield* first("plain"), [
          [0, false],
          [200, false]
        ])
      })
  )
})
