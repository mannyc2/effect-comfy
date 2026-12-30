import { assert, describe, it, layer } from "@effect/vitest"
import { Array, Effect, Option, Predicate } from "effect"
import * as Labels from "../../../src/draw/internal/labels.ts"
import * as Pen from "../../../src/draw/internal/pen.ts"
import * as Typeset from "../../../src/draw/internal/typeset.ts"
import { Env } from "../samples.ts"

// The hidden link with this id, from node 1 at the left to node 2, 400 to the right.
const wire = (
  id: number,
  {
    from = 0,
    name,
    slot = 0,
    to = 0,
    ...given
  }: Partial<{
    readonly from: number
    readonly to: number
    readonly slot: number
    readonly name: string
    readonly type: string
    readonly faded: boolean
    readonly hidden: boolean
  }> = {}
) => ({
  link: {
    id: `${id}`,
    type: "IMAGE",
    from: { nodeId: "1", slot },
    to: { nodeId: "2", slot: id },
    through: [],
    hidden: true,
    name: Option.fromUndefinedOr(name),
    faded: false,
    ...given
  },
  from: { x: 0, y: from },
  to: { x: 400, y: to }
})

// What each label says, its left side and its top, where every letter is 10 wide.
const placed = (wires: Parameters<typeof Labels.labelsOf>[0]) =>
  Array.map(
    Labels.labelsOf(wires, (text) => text.length * 10),
    ({ box, text }) => [text, box.x, box.y]
  )

// What the first label of these says.
const textOf = (...wires: Parameters<typeof Labels.labelsOf>[0]) =>
  Option.getOrThrow(Array.head(Labels.labelsOf(wires, () => 0))).text

// Whether the label that some links share is faded, by whether each of them is.
const fadedOf = (...faded: ReadonlyArray<boolean>) =>
  Labels.labelsOf(
    Array.map(faded, (each, index) => wire(index + 1, { faded: each })),
    () => 0
  )[0]?.faded

describe("labelsOf", () => {
  it("gives a hidden link one beside each of its sockets, and any other link none", () => {
    assert.deepStrictEqual(placed([wire(1), wire(2, { hidden: false, slot: 1 })]), [
      ["IMAGE", 14, -9],
      ["IMAGE", 400 - 14 - 62, -9]
    ])
  })

  it("says the type of a link without a name, and a star for one without a type or for several", () => {
    assert.strictEqual(textOf(wire(1, { name: "cat" })), "cat")
    assert.strictEqual(textOf(wire(1, { type: "" })), "*")
    assert.strictEqual(textOf(wire(1), wire(2)), "IMAGE \u{d7}2")
    assert.strictEqual(textOf(wire(1), wire(2, { type: "MASK" })), "* \u{d7}2")
  })

  it("puts one below those of its side that are in its way, and below what shows from behind them", () => {
    // Three links leave the first socket, whose label has two more behind it.
    const shared = [wire(1, { to: 0 }), wire(2, { to: 100 }), wire(3, { to: 200 })]
    assert.deepStrictEqual(placed([...shared, wire(4, { from: 20, to: 300, slot: 1 })]).slice(0, 2), [
      ["IMAGE \u{d7}3", 14, -9],
      ["IMAGE", 14, -9 + 18 + 2 * 3 + 4]
    ])
    // Those on the other side are too far away to be.
    assert.deepStrictEqual(
      Array.map(placed([wire(1, { to: 5 }), wire(4, { from: 200, to: 10, slot: 1 })]), ([, , y]) => y),
      [-9, 191, -4, -4 + 18 + 4]
    )
  })

  // Each has nodes of its own, so it goes down past all before it. Looking through all of them again at each step took
  // 10 seconds.
  it("puts hundreds that are tied to one place below each other", { timeout: 5_000 }, () => {
    const all = Array.map(
      Array.makeBy(500, (index) => wire(index + 1)),
      (each, index) => ({
        ...each,
        link: { ...each.link, from: { nodeId: `${index}`, slot: 0 }, to: { nodeId: `${index + 500}`, slot: 0 } }
      })
    )
    assert.deepStrictEqual(
      Array.map(placed(all), ([, , y]) => y),
      Array.flatMap([0, 1], () => Array.makeBy(500, (index) => -9 + index * (18 + 4)))
    )
  })

  it("fades one only when all its links are", () => {
    assert.deepStrictEqual([fadedOf(true, true), fadedOf(true, false), fadedOf(false)], [true, false, false])
  })
})

layer(Env)("drawLabel", ({ effect }) => {
  effect("writes in black on a bright color, and in white on a dark one", () =>
    Effect.gen(function* () {
      const run = yield* Typeset.measure
      const [label] = Labels.labelsOf([wire(1)], () => 40)
      const inkOn = (color: string) => {
        const pen = Pen.make(run)
        Labels.drawLabel(pen, label ?? assert.fail("no label"), color)
        return Array.flatMap(pen.drawing().marks, (mark) =>
          Predicate.isTagged(mark, "Text") ? [mark.paint?.fill] : []
        )
      }
      assert.deepStrictEqual(
        Array.map(["#ffd500", "#64b5f6", "#29699c"], (color) => inkOn(color)),
        [["#000000"], ["#000000"], ["#ffffff"]]
      )
    })
  )
})
