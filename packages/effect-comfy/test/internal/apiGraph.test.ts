import { assert, describe, it } from "@effect/vitest"
import { Array, Option, Order, Record } from "effect"
import * as ApiGraph from "../../src/internal/apiGraph.ts"

const sorted = (nodes: Readonly<Record<string, Readonly<Record<string, unknown>>>>) =>
  ApiGraph.sourcesFirst(ApiGraph.fromNodes(Record.map(nodes, (inputs) => ({ class_type: "Any", inputs }))).graph)

const indexOf = (ids: ReadonlyArray<string>, id: string) =>
  Option.getOrElse(
    Array.findFirstIndex(ids, (each) => each === id),
    () => assert.fail(`no ${id}`)
  )

describe("sourcesFirst", () => {
  it("puts each node after the nodes it reads from", () => {
    const { ids, loopOf } = sorted({
      save: { images: ["scale", 0] },
      scale: { image: ["load", 0], mask: ["load", 1] },
      load: {},
      preview: { images: ["load", 0] }
    })
    assert.deepStrictEqual(Array.sort(ids, Order.String), ["load", "preview", "save", "scale"])
    assert.isBelow(indexOf(ids, "load"), indexOf(ids, "scale"))
    assert.isBelow(indexOf(ids, "scale"), indexOf(ids, "save"))
    assert.isBelow(indexOf(ids, "load"), indexOf(ids, "preview"))
    // No loops: every node has a number of its own.
    assert.strictEqual(Array.dedupe(Record.values(loopOf)).length, 4)
  })

  it("gives the nodes of a loop one number, and puts each node after what it reads from outside its loop", () => {
    const { ids, loopOf } = sorted({
      a: { from: ["b", 0], model: ["source", 0] },
      b: { from: ["a", 0] },
      self: { from: ["self", 0] },
      source: { gone: ["missing", 0] },
      save: { images: ["b", 0] }
    })
    assert.strictEqual(ids.length, 5)
    assert.deepStrictEqual(Record.get(loopOf, "a"), Record.get(loopOf, "b"))
    assert.notDeepEqual(Record.get(loopOf, "a"), Record.get(loopOf, "self"))
    assert.notDeepEqual(Record.get(loopOf, "a"), Record.get(loopOf, "save"))
    assert.isBelow(indexOf(ids, "source"), indexOf(ids, "a"))
    assert.isBelow(indexOf(ids, "b"), indexOf(ids, "save"))
  })
})
