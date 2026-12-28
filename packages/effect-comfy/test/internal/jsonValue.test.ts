import { assert, describe, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { JsonRecord } from "../../src/internal/jsonValue.ts"

const nothing = () => {}

describe("The JSON of values that a caller gives", () => {
  it.effect("is what `JSON.stringify` writes, which leaves out what it has no word for", () =>
    Effect.gen(function* () {
      const values = {
        at: { toJSON: () => "today" },
        endless: Infinity,
        list: [nothing, 1, Symbol("s"), undefined],
        nested: { nothing, kept: 1 },
        nothing,
        symbol: Symbol("s"),
        missing: undefined,
        silent: { toJSON: nothing }
      }
      const written = yield* Schema.encodeEffect(Schema.toCodecJson(JsonRecord))(values)
      assert.deepStrictEqual(written, {
        at: "today",
        endless: null,
        list: [null, 1, null, null],
        nested: { kept: 1 }
      })
    })
  )
})
