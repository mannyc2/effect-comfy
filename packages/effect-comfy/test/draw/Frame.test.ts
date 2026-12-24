import { Frame, Theme, WorkflowImage } from "../../src/draw/index.ts"
import type * as Scene from "@effect-diagram/scene/Scene"
import { assert, describe, it, layer } from "@effect/vitest"
import { Array, Effect, Option, Predicate, Record, String } from "effect"
import { Env, measure, viewOf } from "./samples.ts"

// A sampler alone, a usual workflow, a very wide one and a very tall one, and
// one with a node far away from the others.
const contents = [
  { width: 315, height: 292 },
  { width: 2400, height: 1300 },
  { width: 12_000, height: 900 },
  { width: 700, height: 8000 },
  { width: 1e9, height: 500 }
]

const sizes = [
  ...Record.values(Frame.sizes),
  { width: 1500, height: 100 },
  { width: 90, height: 1500 },
  { width: 13, height: 7 },
  { width: 1, height: 1 }
]

// How much taller a window is above its canvas than below: its bar.
const barOf = (frame: Frame.Frame) => {
  const { canvas, height } = frame.framing.arrange({ width: 1000, height: 1000 }, Option.none())
  return canvas.y - (height - canvas.y - canvas.height)
}

const unitOf = (width: number, height: number) => Frame.window().framing.arrange({ width, height }, Option.none()).unit

const widthOf = (frame: Frame.Frame) => frame.framing.arrange({ width: 100, height: 100 }, Option.none()).canvas.width

const stopsOf = (backdrop?: ReadonlyArray<string>) => {
  const { framing } = Frame.window({ backdrop })
  const { backdrop: fill } =
    framing.defs(Theme.dark, framing.arrange({ width: 1, height: 1 }, Option.none())).fills ?? {}
  return Predicate.isTagged(fill, "LinearGradient") ? Array.map(fill.stops, ({ color, offset }) => [color, offset]) : []
}

describe("Frame.window", () => {
  it("fits any workflow in a picture of any size, in a window in the middle", () => {
    for (const frame of [Frame.window({ title: "flux" }), Frame.window(), Frame.none]) {
      for (const size of sizes) {
        for (const content of contents) {
          const { canvas, height, scale, width } = frame.framing.arrange(content, Option.some(size))
          assert.deepStrictEqual([width, height], [size.width, size.height])
          assert.isAtMost(content.width * scale, canvas.width)
          assert.isAtMost(content.height * scale, canvas.height)
          assert.isAtLeast(canvas.x, 0)
          assert.isAtLeast(canvas.y, 0)
          assert.isAtMost(canvas.x + canvas.width, width)
          assert.isAtMost(canvas.y + canvas.height, height)
          assert.isAbove(scale, 0)
          assert.approximately(canvas.x * 2 + canvas.width, width, 1)
          // A sampler alone is not blown up to fill a poster.
          assert.isAtMost(scale, 1.5)
        }
      }
    }
  })

  it("shows a workflow at its own size when no other is asked for", () => {
    for (const content of contents) {
      const stage = Frame.window({ title: "flux" }).framing.arrange(content, Option.none())
      assert.strictEqual(stage.scale, 1)
      assert.isAtLeast(stage.canvas.width, content.width)
      assert.isAtLeast(stage.width - stage.canvas.width, 128)
      const bare = Frame.none.framing.arrange(content, Option.none())
      assert.deepStrictEqual(bare.canvas, { x: 0, y: 0, width: bare.width, height: bare.height })
    }
  })

  it("has a bar only for a title or a caption", () => {
    assert.strictEqual(barOf(Frame.window()), 0)
    assert.strictEqual(barOf(Frame.window({ title: "flux" })), 46)
    assert.strictEqual(barOf(Frame.window({ caption: "by me" })), 46)
  })

  it("is drawn larger around a large workflow, at most four times, whichever way that is long", () => {
    assert.deepStrictEqual([unitOf(1000, 1000), unitOf(3200, 100), unitOf(100, 3200), unitOf(1e9, 500)], [1, 2, 2, 4])
  })

  it("leaves at least half of each side of a picture to the workflow, and room around its window", () => {
    const { framing } = Frame.window({ title: "flux" })
    for (const size of sizes) {
      for (const content of [
        { width: 1e9, height: 1 },
        { width: 1, height: 1e9 }
      ]) {
        const { canvas, scale, unit } = framing.arrange(content, Option.some(size))
        const [share, side] =
          content.width > 1 ? [content.width * scale, size.width] : [content.height * scale, size.height]
        assert.isAtLeast(share, side / 2 - 1)
        assert.isAtLeast(canvas.x, 64 * unit - 1)
      }
    }
  })

  it("is wide enough for a title, however narrow the workflow is", () => {
    assert.deepStrictEqual([widthOf(Frame.window({ title: "flux" })), widthOf(Frame.window())], [360, 180])
  })

  it("spreads the colors of its backdrop evenly", () => {
    assert.deepStrictEqual(stopsOf(["red"]), [["red", 0]])
    assert.deepStrictEqual(stopsOf(["red", "blue"]), [
      ["red", 0],
      ["blue", 1]
    ])
    assert.deepStrictEqual(
      Array.map(stopsOf(["red", "lime", "blue"]), ([, offset]) => offset),
      [0, 0.5, 1]
    )
    const { IMAGE, MODEL } = Theme.dark.slots
    assert.deepStrictEqual(stopsOf(), [
      [MODEL, 0],
      [IMAGE, 1]
    ])
  })
})

const isText = Predicate.isTagged("Text")

const isBackdrop = ({ paint }: Scene.Mark) => paint?.fill === "backdrop"

const marksOf = Effect.fnUntraced(function* (options: Frame.WindowOptions) {
  const view = yield* viewOf({ nodes: [{ id: 1, type: "Reroute", size: [75, 26] }] })
  return (yield* WorkflowImage.scene(view, { frame: Frame.window(options) })).marks
})

const textsOf = Effect.fnUntraced(function* (options: Frame.WindowOptions) {
  const texts = Array.filter(yield* marksOf(options), (mark): mark is Scene.Text => isText(mark))
  const width = yield* measure
  return Array.map(texts, ({ anchor, font, lines, x }) => {
    const across = width(Array.join(lines, ""), { size: font.size, weight: font.weight })
    return {
      text: Array.join(lines, ""),
      left: anchor === "end" ? x - across : x,
      right: anchor === "end" ? x : x + across
    }
  })
})

layer(Env)("the bar of a window", ({ effect }) => {
  effect("has room for a title and a caption beside each other, however long they are", () =>
    Effect.gen(function* () {
      const long = String.repeat("a long name ", 20)
      const [caption, title] = yield* textsOf({ title: long, caption: long })
      assert.isAtMost(title?.right ?? Infinity, caption?.left ?? 0)
      // Neither is cut without need.
      const short = yield* textsOf({ title: "A name for this", caption: "me" })
      assert.sameMembers(
        Array.map(short, ({ text }) => text),
        ["A name for this", "me"]
      )
    })
  )

  effect("stands on its backdrop, unless it has none", () =>
    Effect.gen(function* () {
      assert.isTrue(Array.some(yield* marksOf({}), (mark) => isBackdrop(mark)))
      assert.isFalse(Array.some(yield* marksOf({ backdrop: [] }), (mark) => isBackdrop(mark)))
    })
  )
})
