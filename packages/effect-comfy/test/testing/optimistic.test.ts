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

  it.effect("finds a value that `watched` builds anew on each read unchanged, as Effect's Equal compares it", () =>
    Effect.gen(function* () {
      const files = yield* Ref.make<Files>({ original: "a", mask: "" })
      const read: Array<string> = []
      const mask = yield* Optimistic.modifyAfter(
        files,
        (state) => ({ original: state.original }),
        ({ original }) =>
          Effect.gen(function* () {
            read.push(original)
            // Compared by reference, every read would differ, and it would never stop.
            if (read.length > 2) {
              return yield* Effect.die(new Error("started over for a value that did not change"))
            }
            return String.toUpperCase(original)
          }),
        (state, made) => writeMask(state, made)
      )
      assert.strictEqual(mask, "A")
      assert.deepStrictEqual(read, ["a"])
    })
  )

  it.effect("takes the equivalence it is given, on every pass", () =>
    Effect.gen(function* () {
      const files = yield* Ref.make<Files>({ original: "a", mask: "" })
      const read: Array<string> = []
      const mask = yield* Optimistic.modifyAfter(
        files,
        (state) => state.original,
        (original) =>
          Effect.gen(function* () {
            read.push(original)
            // A new original, then the same one in capitals, which this equivalence takes for it.
            const next = read.length === 1 ? "b" : String.toUpperCase(original)
            yield* Ref.update(files, (state) => ({ ...state, original: next }))
            return String.toUpperCase(original)
          }),
        (state, made) => writeMask(state, made),
        (self, that) => String.toLowerCase(self) === String.toLowerCase(that)
      )
      assert.strictEqual(mask, "B")
      assert.deepStrictEqual(read, ["a", "b"])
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
