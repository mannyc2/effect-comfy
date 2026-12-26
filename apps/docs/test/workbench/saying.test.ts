import { assert, describe, it } from "@effect/vitest"
import { Option } from "effect"

import { sayingOf } from "../../src/workbench/saying.ts"

const run = { broke: null, isMade: true, isReal: false, mode: "still" as const }
const none = {}
const steps = { "3": { steps: 8 } }

describe("what is read aloud of a workflow's run", () => {
  it("is that it goes on, and that it is done", () => {
    const made = Option.some({ took: 12 })
    assert.strictEqual(
      sayingOf({ run: { ...run, isMade: false, mode: "live" }, changes: none, ran: null, made: Option.none() }),
      "Running"
    )
    assert.strictEqual(
      sayingOf({ run: { ...run, isReal: true }, changes: none, ran: none, made }),
      "Done in 12 seconds"
    )
    // The page plays it, so nobody knows how long it takes.
    assert.strictEqual(sayingOf({ run, changes: none, ran: none, made }), "Done")
  })

  it("is nothing for a clock that someone moved, before a run or after other values", () => {
    assert.isUndefined(sayingOf({ run, changes: none, ran: null, made: Option.none() }))
    assert.isUndefined(sayingOf({ run, changes: steps, ran: none, made: Option.none() }))
  })

  it("is nothing for a run that someone paused, or moved the clock of, before it was through", () => {
    const paused = { ...run, isMade: false }
    assert.isUndefined(sayingOf({ run: paused, changes: none, ran: none, made: Option.some({ took: 12 }) }))
  })

  it("stays the same while a run that is over plays once more, so that it isn't read again", () => {
    const over = { changes: none, ran: none, made: Option.none() }
    assert.strictEqual(sayingOf({ run: { ...run, mode: "replay" }, ...over }), sayingOf({ run, ...over }))
  })

  it("leaves a failure to the code, which says it", () => {
    const broke = { node: "3", type: "RunFailed", message: "Value not in list", isLost: false }
    assert.isUndefined(sayingOf({ run: { ...run, broke }, changes: none, ran: null, made: Option.none() }))
  })
})
