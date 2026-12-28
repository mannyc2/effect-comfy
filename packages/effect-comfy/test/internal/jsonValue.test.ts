import { assert, describe, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { GivenRecord, JsonRecord } from "../../src/internal/jsonValue.ts"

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

  it.effect("is null for a value that a handler checks, so that it is not taken for one not given", () =>
    Effect.gen(function* () {
      const values = { missing: undefined, nothing, steps: 7, symbol: Symbol("s"), silent: { toJSON: nothing } }
      const written = yield* Schema.encodeEffect(Schema.toCodecJson(GivenRecord))(values)
      assert.deepStrictEqual(written, { nothing: null, steps: 7, symbol: null, silent: null })
    })
  )
})
