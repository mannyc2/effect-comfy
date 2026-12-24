/**
 * What a subgraph's node shows of a choice whose options add inputs, or of a
 * list that grows, and what the node inside has left. What each test expects is
 * what ComfyUI 0.48's editor (ComfyUI_frontend 1.61.13) showed of the file.
 */
import { NodeServices } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Layer, Option, Predicate } from "effect"
import { Fonts, Look, WorkflowView } from "../../src/draw/index.ts"
import * as Unfolding from "../workflow/unfolding.ts"
import { drawn, measure, nodeOf, open, specsOf, textsOf, viewOf } from "./samples.ts"

const classes = specsOf(Unfolding.definitions)

/** The node of the subgraph. */
const hostOf = (file: unknown) => Effect.flatMap(viewOf(file, classes), (view) => nodeOf(view, "5"))

const inside = Effect.fnUntraced(function* (file: unknown, subgraph: string, id: string) {
  const view = yield* WorkflowView.makeInside(yield* open(file), yield* classes, subgraph)
  return yield* nodeOf(view, id)
})

/** The size of a node's body, which both looks give it. */
const sizeOf = Effect.fnUntraced(function* (node: WorkflowView.Node) {
  const { box } = Look.classic.painter.arrange(node, yield* measure)
  return [box.width, box.height - 30]
})

const namesOf = ({ widgets }: WorkflowView.Node, which: "promoted" | "advanced") =>
  Array.map(
    Array.filter(widgets, (widget) => widget[which]),
    ({ name }) => name
  )

const labelsOf = ({ widgets }: WorkflowView.Node) => Array.map(widgets, ({ label }) => label)

layer(Fonts.layer.pipe(Layer.provideMerge(NodeServices.layer)))("a subgraph's node with inputs of its own", (it) => {
  it.effect("shows those of its option, by the names that the class has for them", () =>
    Effect.gen(function* () {
      const host = yield* hostOf(Unfolding.chosen)
      const controls = Array.makeBy(3, () => "control after generate")
      assert.deepStrictEqual(labelsOf(host), ["engine", "size", "seed", "color", "watermark", ...controls])
      assert.deepStrictEqual(namesOf(host, "advanced"), ["engine.watermark"])
      // Its choice is its own, and any other widget that of the node inside.
      assert.deepStrictEqual(namesOf(host, "promoted"), [])
      assert.deepStrictEqual(namesOf(yield* hostOf(Unfolding.older), "promoted"), ["words"])
      assert.deepStrictEqual(
        Array.map(host.inputs, ({ label, linked }) => [label, linked]),
        [
          ["engine", false],
          ["size", false],
          ["images", false],
          ["image_1", true],
          ["image_2", false],
          ["seed", false],
          ["color", false],
          ["watermark", false]
        ]
      )
    })
  )

  it.effect("has the list of a node inside, with an empty item after the last that is linked", () =>
    Effect.gen(function* () {
      const { inputs, widgets } = yield* hostOf(Unfolding.listed)
      assert.deepStrictEqual(widgets, [])
      assert.deepStrictEqual(
        Array.map(inputs, ({ label, linked, list }) => [label, linked, Option.getOrNull(list)]),
        [
          ["pictures", false, "Head"],
          ["image0", true, "Item"],
          ["image1", true, "Item"],
          ["image2", false, "Item"]
        ]
      )
    })
  )

  it.effect("keeps its size, and is no higher than it has to be once its option adds nothing", () =>
    Effect.gen(function* () {
      for (const file of [Unfolding.chosen, Unfolding.nested, Unfolding.kept, Unfolding.listed]) {
        assert.deepStrictEqual(yield* sizeOf(yield* hostOf(file)), [270, 500])
      }
      assert.deepStrictEqual(yield* sizeOf(yield* hostOf(Unfolding.emptied)), [270, 106])
    })
  )

  it.effect("leaves the node inside the choice alone, which is as high as that takes", () =>
    Effect.gen(function* () {
      const node = yield* inside(Unfolding.chosen, "5", "21")
      assert.deepStrictEqual(labelsOf(node), ["prompt", "model", ...Array.makeBy(2, () => "control after generate")])
      assert.deepStrictEqual(yield* sizeOf(node), [270, 160])
      assert.deepStrictEqual(yield* sizeOf(yield* inside(Unfolding.nested, "5", "31")), [270, 130])
      assert.deepStrictEqual(yield* sizeOf(yield* inside(Unfolding.listed, "5", "41")), [270, 26])
      // One that something else in there is linked to keeps them, and its size.
      const whole = yield* inside(Unfolding.kept, "5", "21")
      assert.include(labelsOf(whole), "size")
      assert.deepStrictEqual(yield* sizeOf(whole), [270, 500])
    })
  )

  it.effect("hides an advanced one of its option in Nodes 2.0 until it shows them all", () =>
    Effect.gen(function* () {
      const linesOf = Effect.fnUntraced(function* (more: object) {
        const { nodes, ...file } = Unfolding.chosen
        const changed = Array.map(nodes, (node) => (node.id === 5 ? { ...node, ...more } : node))
        const marks = yield* drawn(yield* viewOf({ ...file, nodes: changed }, classes), { look: Look.nodes2 })
        return Array.map(textsOf(marks, "5"), ({ text }) => text)
      })
      const lines = yield* linesOf({})
      assert.isTrue(Array.every(["size", "seed", "color"], (label) => Array.contains(lines, label)))
      assert.notInclude(lines, "watermark")
      assert.include(yield* linesOf({ showAdvanced: true }), "watermark")
    })
  )
})

// The class's list of files, which the editor asks the server for.
const remote = specsOf({
  LoadOutput: {
    name: "LoadOutput",
    input: {
      required: {
        file: ["COMBO", { remote: { route: "/files/output", refresh_button: true } }],
        strength: ["FLOAT", { default: 1, step: 0.1 }]
      }
    },
    output: ["IMAGE"]
  }
})

layer(Layer.empty)("a list that the editor fetches the choices of", (it) => {
  it.effect("has a switch and a button after it, whose values come before those of the next widget", () =>
    Effect.gen(function* () {
      const file = { nodes: [{ id: 1, type: "LoadOutput", widgets_values: ["a.png", true, "refresh", 0.5] }] }
      const { widgets } = yield* nodeOf(yield* viewOf(file, remote), "1")
      const { $is } = WorkflowView.WidgetKind
      assert.deepStrictEqual(
        Array.map(widgets, ({ label }) => label),
        ["file", "Auto-refresh after generation", "refresh", "strength"]
      )
      const [list, toggle, button, strength] = Array.map(widgets, ({ kind }) => kind)
      assert.isTrue($is("Choice")(list) && list.text === "a.png")
      assert.isTrue($is("Toggle")(toggle) && toggle.on)
      assert.isTrue($is("Button")(button))
      assert.isTrue($is("Number")(strength) && Predicate.isNumber(strength.value) && strength.value === 0.5)
    })
  )
})
