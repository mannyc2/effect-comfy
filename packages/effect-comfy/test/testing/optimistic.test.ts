import { assert, describe, it } from "@effect/vitest"
import { Effect, Ref, String } from "effect"
import * as Optimistic from "../../src/testing/internal/optimistic.ts"

interface Files {
  readonly original: string
  readonly mask: string
}

// Writes the mask made from the original, the way `/upload/mask` does.
const writeMask = (files: Files, mask: string): readonly [string, Files] => [mask, { ...files, mask }]

describe("modifyAfter", () => {
  it.effect("writes what it made at once when the value it watches did not change", () =>
    Effect.gen(function* () {
      const files = yield* Ref.make<Files>({ original: "a", mask: "" })
      const read: Array<string> = []
      const mask = yield* Optimistic.modifyAfter(
        files,
        (state) => state.original,
        (original) =>
          Effect.sync(() => {
            read.push(original)
            return String.toUpperCase(original)
          }),
        (state, made) => writeMask(state, made)
      )
      assert.strictEqual(mask, "A")
      assert.deepStrictEqual(read, ["a"])
      assert.deepStrictEqual(yield* Ref.get(files), { original: "a", mask: "A" })
    })
  )

  it.effect("starts over from the new value when it changed while the work ran", () =>
    Effect.gen(function* () {
      const files = yield* Ref.make<Files>({ original: "a", mask: "" })
      const read: Array<string> = []
      const mask = yield* Optimistic.modifyAfter(
        files,
        (state) => state.original,
        (original) =>
          Effect.gen(function* () {
            read.push(original)
            // Another upload replaces the original while the first mask is made.
            if (read.length === 1) {
              yield* Ref.update(files, (state) => ({ ...state, original: "b" }))
            }
            return String.toUpperCase(original)
          }),
        (state, made) => writeMask(state, made)
      )
      assert.strictEqual(mask, "B")
      assert.deepStrictEqual(read, ["a", "b"])
      assert.deepStrictEqual(yield* Ref.get(files), { original: "b", mask: "B" })
    })
  )

  it.effect("does not start over for a change to what it does not watch", () =>
    Effect.gen(function* () {
      const files = yield* Ref.make<Files>({ original: "a", mask: "" })
      const read: Array<string> = []
      const mask = yield* Optimistic.modifyAfter(
        files,
        (state) => state.original,
        (original) =>
          Effect.gen(function* () {
            read.push(original)
            yield* Ref.update(files, (state) => ({ ...state, mask: "other" }))
            return String.toUpperCase(original)
          }),
        (state, made) => writeMask(state, made)
      )
      assert.strictEqual(mask, "A")
      assert.deepStrictEqual(read, ["a"])
    })
  )
})
