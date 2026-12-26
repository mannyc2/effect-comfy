/** `modifyAfter`, on files that change while a mask is made of one, as the fake's `/upload/mask` uses it. */
import { assert, describe, it } from "@effect/vitest"
import { Array, Effect, Ref, String } from "effect"
import * as Optimistic from "../../src/testing/internal/optimistic.ts"

interface Files {
  readonly original: string
  readonly mask: string
  readonly other: string
}

const files: Files = { original: "a", mask: "", other: "" }

describe("modifyAfter", () => {
  it.effect.each<
    readonly [
      when: string,
      /** What another upload changes during each pass, the first one first. */
      changes: ReadonlyArray<Partial<Files>>,
      read: ReadonlyArray<string>,
      left: Files
    ]
  >([
    ["once, when nothing changes", [], ["a"], { original: "a", mask: "A", other: "" }],
    ["once, when only something else changes", [{ other: "x" }], ["a"], { original: "a", mask: "A", other: "x" }],
    ["again, when the original changes", [{ original: "b" }], ["a", "b"], { original: "b", mask: "B", other: "" }],
    [
      "until the original stays as it was read",
      [{ original: "b" }, { original: "c" }],
      ["a", "b", "c"],
      { original: "c", mask: "C", other: "" }
    ]
  ])("does its work %s", ([, changes, read, left]) =>
    Effect.gen(function* () {
      const state = yield* Ref.make(files)
      const passes = yield* Ref.make<ReadonlyArray<string>>([])
      const made = yield* Optimistic.modifyAfter(
        state,
        // A new object on each read, which only `Equal` finds the same.
        ({ original }) => ({ original }),
        ({ original }) =>
          Effect.gen(function* () {
            const pass = yield* Ref.getAndUpdate(passes, (all) => Array.append(all, original))
            // One pass more than there are changes is the last: it may not go round for ever.
            assert.isAtMost(pass.length, changes.length)
            yield* Ref.update(state, (now) => ({ ...now, ...changes[pass.length] }))
            return String.toUpperCase(original)
          }),
        (now, mask) => [mask, { ...now, mask }]
      )
      assert.deepStrictEqual(yield* Ref.get(passes), read)
      assert.deepStrictEqual(yield* Ref.get(state), left)
      assert.strictEqual(made, left.mask)
    })
  )
})
