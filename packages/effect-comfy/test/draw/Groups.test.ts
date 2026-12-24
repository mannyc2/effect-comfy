import { Frame, Look, WorkflowImage } from "../../src/draw/index.ts"
import * as Scene from "@effect-diagram/scene/Scene"
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Predicate } from "effect"
import { drawn, Env, linesOf, viewOf } from "./samples.ts"

// The filled boxes of a drawing, without the half that keeps a line sharp.
const boxesOf = (marks: ReadonlyArray<Scene.Mark>) =>
  Array.flatMap(marks, (mark) =>
    Predicate.isTagged(mark, "Rect") && mark.paint?.fill !== "none"
      ? [[mark.paint?.fill, mark.x - 0.5, mark.y - 0.5, mark.width, mark.height] as const]
      : []
  )

// One group in either look, which draw it alike.
const groupDrawn = Effect.fnUntraced(function* (group: object) {
  const view = yield* viewOf({ nodes: [], groups: [group] })
  const [classic, modern] = [yield* drawn(view, { look: Look.classic }), yield* drawn(view, { look: Look.nodes2 })]
  assert.deepStrictEqual(classic, modern)
  return classic
})

// As measured in the editor of ComfyUI 0.48.
layer(Env)("a group", (it) => {
  it.effect("is a box in its color with a strip for its title", () =>
    Effect.gen(function* () {
      const marks = yield* groupDrawn({ title: "Step 1", bounding: [10, 20, 400, 300], color: "#3f789e" })
      assert.deepStrictEqual(boxesOf(marks), [
        ["#3f789e", 10, 20, 400, 30],
        ["#3f789e", 10, 20, 400, 300]
      ])
      assert.deepStrictEqual(linesOf(marks), ["Step 1"])
    })
  )

  it.effect("is dark blue without a color, or with one that nothing can read", () =>
    Effect.gen(function* () {
      for (const color of [undefined, null, "", "no color"]) {
        const marks = yield* groupDrawn({ title: "Step 1", bounding: [0, 0, 400, 300], color })
        assert.deepStrictEqual(
          Array.map(boxesOf(marks), ([fill]) => fill),
          ["#333355", "#333355"]
        )
      }
    })
  )

  it.effect("has a pin after its title when it is pinned", () =>
    Effect.gen(function* () {
      const group = { title: "Step 1", bounding: [0, 0, 400, 300] }
      assert.deepStrictEqual(linesOf(yield* groupDrawn({ ...group, flags: { pinned: true } })), ["Step 1", "\u{1f4cc}"])
      assert.deepStrictEqual(linesOf(yield* groupDrawn({ ...group, flags: { pinned: false } })), ["Step 1"])
    })
  )

  it.effect("goes to the other side when its size is below zero, and is all in the drawing", () =>
    Effect.gen(function* () {
      const flipped = { title: "Step 1", bounding: [200, 100, -120, -60] }
      const marks = yield* groupDrawn(flipped)
      assert.deepStrictEqual(
        Array.map(boxesOf(marks), ([, ...box]) => box),
        [
          [80, 100, 120, 30],
          [80, 40, 120, 60]
        ]
      )
      for (const group of [flipped, { title: "A very long group title", bounding: [0, 0, 40, 20] }]) {
        const view = yield* viewOf({ nodes: [], groups: [group] })
        const scene = yield* WorkflowImage.scene(view, { frame: Frame.none })
        assert.deepStrictEqual(Scene.lint(scene, { checks: ["bounds"] }), [])
      }
    })
  )
})
