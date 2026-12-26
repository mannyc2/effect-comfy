import { assert, describe, it } from "@effect/vitest"
import { lasting, lastingShort } from "../../src/data/Time.ts"

describe("how long a run takes, in words", () => {
  it("is more than what someone waited for", () => {
    assert.strictEqual(lasting({ seconds: 240, isCut: false }), "4 minutes")
    assert.strictEqual(lasting({ seconds: 240, isCut: true }), "more than 4 minutes")
    assert.strictEqual(lastingShort({ seconds: 240, isCut: true }), "over 4\u{a0}min")
  })
})
