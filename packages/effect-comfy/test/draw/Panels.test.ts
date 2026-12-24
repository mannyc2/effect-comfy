import { Frame, Look, WorkflowImage, WorkflowView } from "../../src/draw/index.ts"
import { assert, layer } from "@effect/vitest"
import { Array, Effect, type Option, Predicate, String } from "effect"
import * as Panels from "../../src/draw/internal/panels.ts"
import { Env, measure, nodeOf, open, specsOf } from "./samples.ts"

const classes = specsOf({
  Mesh: {
    name: "Mesh",
    input: {
      required: {
        image: ["IMAGE", {}],
        text: ["STRING", { multiline: true }],
        resolution: ["INT", { default: 1024, min: 0, max: 8192, control_after_generate: true }]
      }
    },
    output: ["MESH"]
  }
})

// What feeds which widget of a node in a subgraph.
interface Fed {
  readonly name: string
  readonly to: "image" | "text" | "resolution"
}

// A subgraph with an input for each of `fed`, all of which go to nodes of their
// own, and these outputs. The panels are where and as large as a file had them.
const file = (fed: ReadonlyArray<Fed>, outputs: ReadonlyArray<string>, values: ReadonlyArray<unknown>) => ({
  nodes: [{ id: 1, type: "meshes", title: "Meshes", widgets_values: values }],
  definitions: {
    subgraphs: [
      {
        id: "meshes",
        name: "Meshes",
        inputNode: { id: -10, bounding: [133, -338, 200, 88] },
        outputNode: { id: -20, bounding: [750, -343, 200, 88] },
        inputs: Array.map(fed, ({ name }) => ({ name, type: "*" })),
        outputs: Array.map(outputs, (name) => ({ name, type: "MESH" })),
        nodes: Array.map(fed, ({ to }, index) => ({
          id: 10 + index,
          type: "Mesh",
          pos: [450, index * 300],
          inputs: [
            { name: "image", type: "IMAGE", link: to === "image" ? index : null },
            { name: "text", type: "STRING", widget: { name: "text" }, link: to === "text" ? index : null },
            {
              name: "resolution",
              type: "INT",
              widget: { name: "resolution" },
              link: to === "resolution" ? index : null
            }
          ]
        })),
        links: Array.map(fed, ({ to }, index) => ({
          id: index,
          origin_id: -10,
          origin_slot: index,
          target_id: 10 + index,
          target_slot: { image: 0, text: 1, resolution: 2 }[to],
          type: "*"
        }))
      }
    ]
  }
})

const inside = Effect.fnUntraced(function* (workflow: unknown) {
  return yield* WorkflowView.makeInside(yield* open(workflow), yield* classes, "1")
})

const placed = Effect.fnUntraced(function* (view: WorkflowView.WorkflowView, id: string) {
  return Panels.arrange(yield* nodeOf(view, id), yield* measure)
})

const at = (points: ReadonlyArray<Option.Option<WorkflowView.Point>>) =>
  Array.map(Array.getSomes(points), ({ x, y }) => [x, y])

layer(Env)("the panels beside what is in a subgraph", (it) => {
  // As the editor has those of the "Control Settings" in ComfyUI's template
  // `3d_ultratex_texture_3d_model`.
  it.effect("grow to the side their sockets are not on, with one more socket than the subgraph has", () =>
    Effect.gen(function* () {
      const names = ["Rendered Mesh Resolution", "Texture Resolution"]
      const view = yield* inside(
        file(
          Array.map(names, (name) => ({ name, to: "resolution" })),
          names,
          [1024, 4096]
        )
      )
      const inputs = yield* placed(view, "-10")
      assert.deepStrictEqual(inputs.box, { x: 108, y: -338, width: 225, height: 116 })
      assert.deepStrictEqual(at(inputs.outputs), [
        [333, -304],
        [333, -276],
        [333, -252]
      ])
      assert.deepStrictEqual(
        Array.map(inputs.widgets, ({ box, widget }) => [widget.label, box]),
        [
          [names[0], { x: 124, y: -316, width: 209, height: 24 }],
          [names[1], { x: 124, y: -288, width: 209, height: 24 }]
        ]
      )
      const outputs = yield* placed(view, "-20")
      assert.deepStrictEqual([outputs.box.x, outputs.box.y, outputs.box.height], [750, -343, 100])
      assert.closeTo(outputs.box.width, 215, 3)
      assert.deepStrictEqual(at(outputs.inputs), [
        [750, -313],
        [750, -293],
        [750, -273]
      ])
    })
  )

  it.effect("have the inputs with a widget under the others, whatever their order in the file", () =>
    Effect.gen(function* () {
      const view = yield* inside(
        file(
          [
            { name: "size", to: "resolution" },
            { name: "photo", to: "image" },
            { name: "prompt", to: "text" }
          ],
          [],
          [512, "a cat"]
        )
      )
      const { box, outputs } = yield* placed(view, "-10")
      // 20 above, 20 for the photo, 28 for the number, 66 for the text and 20
      // for one more, and 20 below.
      assert.strictEqual(box.height, 174)
      assert.deepStrictEqual(at(outputs), [
        [333, -338 + 20 + 10],
        [333, -338 + 20 + 20 + 14],
        [333, -338 + 20 + 20 + 28 + 33],
        [333, -338 + 20 + 20 + 28 + 66 + 10]
      ])
    })
  )

  it.effect("have a grip of six dots in the row of each socket that the subgraph has", () =>
    Effect.gen(function* () {
      const fed: ReadonlyArray<Fed> = [
        { name: "photo", to: "image" },
        { name: "size", to: "resolution" }
      ]
      const view = yield* inside(file(fed, ["mesh"], [512]))
      const { marks } = yield* WorkflowImage.scene(view, { frame: Frame.none, look: Look.nodes2 })
      const dotsOf = (part: string) =>
        Array.filter(marks, (mark) => mark.part === part && Predicate.isTagged(mark, "Ellipse") && mark.rx < 1)
      assert.lengthOf(dotsOf("node--10"), 12)
      assert.lengthOf(dotsOf("node--20"), 6)
    })
  )

  // The label gives way to the value and to the mark of what changes it.
  it.effect("look the same in both looks", () =>
    Effect.gen(function* () {
      const names = ["Rendered Mesh Resolution", "Texture Resolution"]
      const view = yield* inside(
        file(
          Array.map(names, (name) => ({ name, to: "resolution" })),
          ["mesh"],
          [1024, 4096]
        )
      )
      const linesIn = (look: Look.Look) =>
        Effect.map(WorkflowImage.scene(view, { frame: Frame.none, look }), ({ marks }) =>
          Array.flatMap(marks, (mark) =>
            Predicate.isTagged(mark, "Text") && String.startsWith(mark.part ?? "", "node--") ? mark.lines : []
          )
        )
      const lines = ["Rend\u{2026}", "1024", "Text\u{2026}", "4096", "mesh"]
      assert.deepStrictEqual(yield* linesIn(Look.nodes2), lines)
      assert.deepStrictEqual(yield* linesIn(Look.classic), lines)
    })
  )
})
