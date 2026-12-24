import { Look, Theme, WorkflowImage, WorkflowView } from "../../src/draw/index.ts"
import type * as Scene from "@effect-diagram/scene/Scene"
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Option } from "effect"
import { Samples } from "../../src/testing/index.ts"
import { drawn, Env, strengths, viewOf } from "./samples.ts"

// The names of things in the order they are painted, of those in `among`.
const orderOf = (marks: ReadonlyArray<Scene.Mark>, among: ReadonlyArray<string>): ReadonlyArray<string> =>
  Array.filter(
    Array.map(strengths(marks), ([what]) => what),
    (what) => Array.contains(among, what)
  )

// A prompt and a saved picture in this mode.
const pair = (mode: number) => ({
  nodes: [
    {
      id: 1,
      type: "CLIPTextEncode",
      mode,
      size: [300, 130],
      color: "#232",
      bgcolor: "#353",
      widgets_values: ["a cat"]
    },
    { id: 2, type: "SaveImage", mode, pos: [400, 0], size: [300, 300], widgets_values: ["out"] }
  ]
})

layer(Env)("a node that does not run", (it) => {
  it.effect("fades in the classic look thing by thing, but for its text box and its picture", () =>
    Effect.gen(function* () {
      const dot = yield* WorkflowImage.png(yield* viewOf({ nodes: [] }), { size: { width: 40, height: 30 } })
      const pictures = { "2": Option.getOrThrow(WorkflowView.picture(dot)) }
      const shownIn = (mode: number) =>
        Effect.gen(function* () {
          const view = WorkflowView.withPictures(yield* viewOf(pair(mode)), pictures)
          return strengths(yield* drawn(view, { look: Look.classic }))
        })
      const bypassed = yield* shownIn(4)
      // The body is purple, and shows through the title bar.
      for (const each of ["#ff00ff", "#232", "CLIP Text Encode (Prompt)", "out", "80 \u{d7} 60"]) {
        assert.deepInclude(bypassed, [each, 0.2])
      }
      for (const each of ["a cat", "a picture"]) {
        assert.deepInclude(bypassed, [each, 1])
      }
      const muted = yield* shownIn(2)
      assert.deepInclude(muted, ["#353", 0.4])
      assert.deepInclude(muted, ["a cat", 1])
    })
  )

  it.effect("shows its body and the shadows under the bar of a collapsed one in the classic look", () =>
    Effect.gen(function* () {
      const file = { nodes: [{ id: 1, type: "KSampler", mode: 4, flags: { collapsed: true } }] }
      const marks = yield* drawn(yield* viewOf(file), { look: Look.classic })
      const { shadow } = Theme.dark.classic
      assert.deepStrictEqual(strengths(marks), [
        [shadow, 0.2],
        ["#ff00ff", 0.2],
        [shadow, 0.2],
        ["#333333", 0.2],
        ["#666666", 0.2],
        ["KSampler", 0.2]
      ])
    })
  )

  it.effect("has the purple of Nodes 2.0 over its labels and its footer, but under its widgets", () =>
    Effect.gen(function* () {
      const { workflow } = yield* viewOf(Samples.subgraphEditor)
      const file = { ...workflow, nodes: Array.map(workflow.nodes, (node) => ({ ...node, mode: 4 })) }
      const marks = Array.filter(
        yield* drawn(yield* viewOf(file), { look: Look.nodes2 }),
        ({ part }) => part === "node-2"
      )
      const parts = ["Enter subgraph", "#6a246a", "Scale", "Bypassed", "scale"]
      assert.deepStrictEqual(orderOf(marks, parts), parts)
    })
  )
})
