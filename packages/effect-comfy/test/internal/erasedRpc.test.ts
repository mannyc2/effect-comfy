import { assert, layer } from "@effect/vitest"
import { Effect, Layer, String } from "effect"
import { clashes } from "../../src/internal/erasedRpc.ts"

layer(Layer.empty)("clashes", (it) => {
  it.effect("names each item with the one before it that takes the same name", () =>
    Effect.sync(() => {
      const problems = clashes(
        ["a", "B", "b", "A", "c"],
        (name) => String.toLowerCase(name),
        (x, y, name) => `${x}+${y}=${name}`
      )
      assert.deepStrictEqual(problems, ["a+A=a", "B+b=b"])
    })
  )
})
