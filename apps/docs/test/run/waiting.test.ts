import { assert, describe, it } from "@effect/vitest"
import { waitOf } from "../../src/run/waiting.ts"

const takes = [
  { node: "1", seconds: 0.1, load: 4 },
  { node: "2", seconds: 8 }
]
const run = { mode: "live" as const, isReal: true, node: null }

describe("why the clock of a run stands", () => {
  it("is that nothing works yet", () => {
    assert.strictEqual(waitOf(run, takes), "In the queue")
    assert.strictEqual(waitOf({ ...run, isReal: false }, takes), "Getting ready")
  })

  it("is a node that reads files, on a ComfyUI that has some to read", () => {
    assert.strictEqual(waitOf({ ...run, node: "1" }, takes), "Reading files")
    assert.isUndefined(waitOf({ ...run, node: "2" }, takes))
    assert.isUndefined(waitOf({ ...run, node: "1", isReal: false }, takes))
  })

  it("is nothing when no run goes on", () => {
    assert.isUndefined(waitOf(null, takes))
    assert.isUndefined(waitOf({ ...run, mode: "replay" }, takes))
  })
})
