/** `EditorWorkflow.widgets`: what each node shows when the editor opens the workflow. */
import { assert, describe, it } from "@effect/vitest"
import { Array, Effect, Option, Record } from "effect"
import { EditorWorkflow, NodeSpec } from "../../../src/workflow/index.ts"
import { classOf } from "../../classes.ts"
import { type Node, outside, samples, type Shown, shown, socket, subgraph, widget, workflowOf } from "./graphs.ts"

const widgetsOf = Effect.fnUntraced(function* (
  workflow: unknown,
  node: string,
  specs?: Readonly<Record<string, NodeSpec.NodeSpec>>
) {
  const editor = yield* EditorWorkflow.decode(workflow)
  const found = yield* EditorWorkflow.widgets(editor, specs ?? (yield* samples))
  return Option.getOrElse(Record.get(found, node), () => [])
})

describe("A node", () => {
  const seeded = [7, "increment", 30, 6, "euler", "normal", 0.5]

  it.effect.each<readonly [shows: string, node: Node, widgets: ReadonlyArray<Shown>]>([
    [
      "the control beside a seed, whose value says what is done to the seed",
      { type: "KSampler", values: seeded },
      [
        ["seed", 7, "increment"],
        ["control_after_generate", "increment", null],
        ["steps", 30, null],
        ["cfg", 6, null],
        ["sampler_name", "euler", null],
        ["scheduler", "normal", null],
        ["denoise", 0.5, null]
      ]
    ],
    [
      "an upload button",
      { type: "LoadImage", values: ["cat.png", "image"] },
      [
        ["image", "cat.png", null],
        ["upload", "image", null]
      ]
    ],
    [
      "the default of a widget without a saved value",
      { type: "EmptyLatentImage", values: [640] },
      [
        ["width", 640, null],
        ["height", 512, null],
        ["batch_size", 1, null]
      ]
    ],
    [
      "zero for a number without a default, whatever its range is",
      { type: "Amounts" },
      [
        ["whole", 0, null],
        ["part", 0, null]
      ]
    ]
  ])("shows its widgets in the editor's order: %s", ([, node, widgets]) =>
    Effect.gen(function* () {
      const specs = {
        ...(yield* samples),
        Amounts: yield* classOf("Amounts", {
          whole: ["INT", { min: -9, max: 9 }],
          part: ["FLOAT", { min: 0.5, max: 2 }]
        })
      }
      assert.deepStrictEqual(yield* shown(workflowOf({ 1: node }), specs), { "1": [...widgets] })
    })
  )

  it.effect("is left out when its widgets are not known, or it is one of the editor's own", () =>
    Effect.gen(function* () {
      const found = yield* shown(
        workflowOf({
          1: { type: "NotInstalled", values: [1, 2] },
          2: { type: "Note", values: ["a note"] },
          3: { type: "PrimitiveNode", values: [1, "fixed"] },
          4: { type: "EmptyLatentImage", values: [640, 480, 1] }
        })
      )
      assert.deepStrictEqual(Record.keys(found), ["4"])
    })
  )
})

describe("A widget", () => {
  it.effect("has the label that someone gave the input beside it", () =>
    Effect.gen(function* () {
      const workflow = workflowOf({
        1: { type: "EmptyLatentImage", inputs: { width: widget("INT") }, values: [640, 480, 1] }
      })
      const labelled = Array.map(workflow.nodes, (node) => ({
        ...node,
        inputs: Array.map(node.inputs, (input) => ({ ...input, label: "How wide" }))
      }))
      assert.deepStrictEqual(
        Array.map(yield* widgetsOf({ ...workflow, nodes: labelled }, "1"), ({ label }) => label),
        [Option.some("How wide"), Option.none(), Option.none()]
      )
    })
  )

  // The class declares none: the editor makes them of the node's own texts.
  it.effect.each<readonly [on: string, node: string, name: string]>([
    ["on the node", "5", "choice"],
    ["on the node of a subgraph around it", "1", "tone"]
  ])("that picks one of a CustomCombo's options has them, %s", ([, node, name]) =>
    Effect.gen(function* () {
      const tone: Node = { type: "CustomCombo", values: ["warm", 1, "cold", "warm", ""] }
      const tones = subgraph(
        "tones",
        { tone: "COMBO" },
        {},
        { 5: { ...tone, inputs: { choice: widget("COMBO", [outside, 0]) } } }
      )
      const [first] = yield* widgetsOf(workflowOf({ 1: { type: "tones", values: ["cold"] }, 5: tone }, [tones]), node, {
        CustomCombo: yield* classOf("CustomCombo", { choice: ["COMBO", { options: [] }] })
      })
      assert.isDefined(first)
      assert.strictEqual(first.name, name)
      const { spec } = yield* Effect.fromOption(first.input)
      assert.deepStrictEqual(NodeSpec.InputSpec.guards.Combo(spec) ? spec.options : [], ["cold", "warm"])
    })
  )
})

describe("A subgraph's node", () => {
  const seed = { seed: widget("INT", [outside, 0]) }
  const sampler = subgraph(
    "sampler",
    { seed: "INT" },
    {},
    { 7: { type: "KSampler", inputs: seed, values: [5, "increment", 20, 8, "euler", "normal", 1] } }
  )

  it.effect("shows the inner widgets that its inputs feed, under their names and with its own values", () =>
    Effect.gen(function* () {
      const scaling = subgraph(
        "scale",
        { image: "IMAGE", scale: "FLOAT" },
        {},
        {
          4: {
            type: "ImageScaleBy",
            inputs: { image: socket("IMAGE", [outside, 0]), scale_by: widget("FLOAT", [outside, 1]) },
            values: ["area", 2, false]
          }
        }
      )
      const workflow = workflowOf({ 2: { type: "scale", values: [3] } }, [scaling])
      assert.deepStrictEqual(yield* shown(workflow), { "2": [["scale", 3, null]] })
      const [scale] = yield* widgetsOf(workflow, "2")
      assert.isDefined(scale)
      assert.strictEqual((yield* Effect.fromOption(scale.input)).name, "scale_by")
    })
  )

  // The editor gives each an input of its own as it opens the file.
  it.effect("shows the inner widgets that an older editor listed on it, each once, and not those that are gone", () =>
    Effect.gen(function* () {
      const workflow = workflowOf({ 1: { type: "sampler", inputs: { seed: widget("INT") }, values: [9] } }, [sampler])
      const listed = {
        proxyWidgets: [
          // An input of the subgraph feeds this one, so it is there already.
          ["7", "seed"],
          ["7", "steps"],
          ["99", "steps"]
        ]
      }
      const nodes = Array.map(workflow.nodes, (node) => ({ ...node, properties: listed }))
      assert.deepStrictEqual(yield* shown({ ...workflow, nodes }), {
        "1": [
          ["seed", 9, "increment"],
          ["steps", 20, null]
        ]
      })
    })
  )
})
