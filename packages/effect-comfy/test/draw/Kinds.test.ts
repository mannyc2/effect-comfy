/**
 * What the widgets of ComfyUI's own nodes are in a view: the ones an input's
 * type alone does not tell, and those the editor adds or hides by the class.
 */
import { assert, describe, it } from "@effect/vitest"
import { Array, Effect, Option } from "effect"
import { WorkflowView } from "../../src/draw/index.ts"
import { nodeOf, specsOf, viewOf } from "./samples.ts"

const { Choice, Control, Model, Number, Player, Text } = WorkflowView.WidgetKind

const wide = ["INT", { default: 512 }]
const kept = { default: 1, min: 0, max: 9, control_after_generate: true }
const viewer = (name: string, type: string, sized: boolean) => ({
  name,
  input: { required: { image: [type, {}], ...(sized ? { width: wide, height: wide } : {}) } },
  output: []
})

const classes = specsOf({
  LoadAudio: {
    name: "LoadAudio",
    input: { required: { audio: ["COMBO", { audio_upload: true, options: ["rain.flac"] }] } },
    output: ["AUDIO"]
  },
  RecordAudio: { name: "RecordAudio", input: { required: { audio: ["AUDIO_RECORD", {}] } }, output: ["AUDIO"] },
  PreviewAudio: { name: "PreviewAudio", input: { required: { audio: ["AUDIO", {}] } }, output: [] },
  Load3D: viewer("Load3D", "LOAD_3D", true),
  Load3DAdvanced: viewer("Load3DAdvanced", "LOAD_3D_ADVANCED", true),
  Preview3D: viewer("Preview3D", "PREVIEW_3D", false),
  Silent: { name: "Silent", input: {}, output: [] },
  Counter: {
    name: "Counter",
    input: {
      required: {
        count: ["INT", kept],
        mode: [["slow", "fast"], { tooltip: "how" }],
        name: ["STRING", { default: "x" }],
        secret: ["INT", { default: 5, hidden: true }]
      }
    },
    output: []
  },
  CustomCombo: {
    name: "CustomCombo",
    input: { required: { choice: [["one"], {}], index: ["INT", { default: 0 }] } },
    output: ["STRING"]
  }
})

const kindsOf = Effect.fnUntraced(function* (node: Readonly<Record<string, unknown>>) {
  const { widgets } = yield* nodeOf(yield* viewOf({ nodes: [{ id: 1, ...node }] }, classes), "1")
  return Array.map(widgets, ({ kind }) => kind)
})

const isModel = WorkflowView.WidgetKind.$is("Model")

describe("a node of ComfyUI's own", () => {
  it.effect("plays the file it has, and nothing while it has none or has yet to run", () =>
    Effect.gen(function* () {
      const playerOf = Effect.fnUntraced(function* (node: Readonly<Record<string, unknown>>) {
        return Array.filter(yield* kindsOf(node), (kind) => WorkflowView.WidgetKind.$is("Player")(kind))
      })
      const loaded = yield* playerOf({ type: "LoadAudio", widgets_values: ["rain.flac", "", ""] })
      assert.deepStrictEqual(loaded, [Player({ plays: "File" })])
      const empty = yield* playerOf({ type: "LoadAudio", widgets_values: ["", "", ""] })
      assert.deepStrictEqual(empty, [Player({ plays: "Nothing" })])
      assert.deepStrictEqual(yield* playerOf({ type: "PreviewAudio" }), [Player({ plays: "Nothing" })])
      assert.deepStrictEqual(yield* playerOf({ type: "RecordAudio" }), [Player({ plays: "Recording" })])
    })
  )

  it.effect("shows what a 3D view renders where it has a size for that, with the tools of its class", () =>
    Effect.gen(function* () {
      const stageOf = Effect.fnUntraced(function* (type: string, values: Readonly<Record<string, unknown>>) {
        return Array.filter(yield* kindsOf({ type, widgets_values_named: values }), (kind) => isModel(kind))
      })
      const frame = Option.some({ x: 1024, y: 512 })
      const sized = { width: 1024, height: 512 }
      const [none, records, backdrop] = [Option.none(), true, true]
      assert.deepStrictEqual(yield* stageOf("Load3D", sized), [Model({ frame, records, backdrop })])
      assert.deepStrictEqual(yield* stageOf("Load3D", { width: 1024, height: 0 }), [
        Model({ frame: none, records, backdrop })
      ])
      assert.deepStrictEqual(yield* stageOf("Load3DAdvanced", sized), [
        Model({ frame, records: false, backdrop: false })
      ])
      assert.deepStrictEqual(yield* stageOf("Preview3D", {}), [Model({ frame: none, records: false, backdrop })])
    })
  )

  it.effect("hides the widgets that its class or the editor does", () =>
    Effect.gen(function* () {
      const namesOf = Effect.fnUntraced(function* (node: Readonly<Record<string, unknown>>) {
        const { widgets } = yield* nodeOf(yield* viewOf({ nodes: [{ id: 1, ...node }] }, classes), "1")
        return Array.map(widgets, ({ name }) => name)
      })
      const counter = yield* namesOf({ type: "Counter", widgets_values: [3, "fixed", "fast", "x", 5] })
      assert.deepStrictEqual(counter, ["count", "control_after_generate", "mode", "name"])
      const combo = yield* namesOf({ type: "CustomCombo", widgets_values: ["one", 0, "one"] })
      assert.notInclude(combo, "index")
    })
  )

  it.effect("has the shape it was given, by its number or its name, and else round corners", () =>
    Effect.gen(function* () {
      const shapes = [undefined, 1, "box", 2, "round", 4, "card", {}]
      const { nodes } = yield* viewOf(
        { nodes: Array.map(shapes, (shape, index) => ({ id: index + 1, type: "Silent", shape })) },
        classes
      )
      assert.deepStrictEqual(
        Array.map(nodes, ({ shape }) => shape),
        ["Round", "Box", "Box", "Round", "Round", "Card", "Card", "Round"]
      )
    })
  )
})

// A PrimitiveNode with these values that a link takes to an input of a Counter.
const primitive = (input: string, held: Readonly<Record<string, unknown>>) => ({
  links: [[7, 1, 0, 2, 0, "INT"]],
  nodes: [
    { id: 1, type: "PrimitiveNode", outputs: [{ name: "INT", type: "INT", links: [7] }], ...held },
    {
      id: 2,
      type: "Counter",
      inputs: [{ name: input, type: "INT", link: 7, widget: { name: input } }],
      widgets_values: [3, "randomize", "fast", "a name", 5]
    }
  ]
})

describe("a Primitive", () => {
  const widgetsOf = Effect.fnUntraced(function* (file: unknown) {
    const { title, widgets } = yield* nodeOf(yield* viewOf(file, classes), "1")
    assert.strictEqual(title, "Primitive")
    return Array.map(widgets, ({ kind, label }) => [label, kind] as const)
  })
  const after = "control after generate"
  const three = { places: 0, lowest: false, highest: false, share: Option.some(1 / 3) }

  it.effect("shows the widget it feeds, and nothing while it feeds none", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* widgetsOf({ nodes: [{ id: 1, type: "PrimitiveNode", widgets_values: [4] }] }), [])
      const text = yield* widgetsOf(primitive("name", { widgets_values: ["hello"] }))
      assert.deepStrictEqual(text, [["value", Text({ text: "hello" })]])
    })
  )

  it.effect("has a control after a number or a choice, and a filter after that of a choice", () =>
    Effect.gen(function* () {
      const fast = Choice({ text: "fast", first: false, last: true, file: Option.none(), model: false })
      const choice = yield* widgetsOf(primitive("mode", { widgets_values: ["fast", "increment-wrap", "f"] }))
      assert.deepStrictEqual(choice, [
        ["value", fast],
        [after, Control({ mode: "increment-wrap" })],
        [after, Text({ text: "f" })]
      ])
      const named = { value: "fast", control_after_generate: "decrement" }
      const byName = yield* widgetsOf(primitive("mode", { widgets_values_named: named, widgets_values: ["slow"] }))
      assert.deepStrictEqual(byName, [
        ["value", fast],
        [after, Control({ mode: "decrement" })],
        [after, Text({ text: "" })]
      ])
    })
  )

  it.effect("starts with the value of what it feeds and the mode of its class, or else fixed", () =>
    Effect.gen(function* () {
      const number = Number({ ...three, value: 3 })
      assert.deepStrictEqual(yield* widgetsOf(primitive("count", {})), [
        ["value", number],
        [after, Control({ mode: "randomize" })]
      ])
      const [, control] = yield* widgetsOf(primitive("mode", {}))
      assert.deepStrictEqual(control, [after, Control({ mode: "fixed" })])
    })
  )

  it.effect("guesses from its own values what it feeds in a class that is not known", () =>
    Effect.gen(function* () {
      const file = primitive("count", { widgets_values: [4, "increment"] })
      const [first, second] = file.nodes
      const { nodes } = yield* viewOf({ ...file, nodes: [first, { ...second, type: "SomeonesNode" }] }, classes)
      const labels = Array.map(nodes[0]?.widgets ?? [], ({ kind, label }) => [label, kind] as const)
      assert.deepStrictEqual(labels, [
        ["value", Number({ value: 4, places: 0, lowest: false, highest: false, share: Option.none() })],
        [after, Control({ mode: "increment" })]
      ])
    })
  )
})

describe("a value that is a list", () => {
  it.effect.each<readonly [what: string, value: unknown, text: string]>([
    [
      "what its lists hold",
      [
        [0, 0],
        [1, 0.5]
      ],
      "0, 0, 1, 0.5"
    ],
    [
      "nothing of thousands of them, one in the other",
      Array.reduce<number, unknown>(Array.range(0, 5_000), 0, (inner) => [inner]),
      ""
    ]
  ])("shows %s", ([, value, text]) =>
    Effect.gen(function* () {
      const kinds = yield* kindsOf({ type: "Counter", widgets_values: [0, "fixed", "slow", value] })
      assert.deepStrictEqual(Array.last(kinds), Option.some(Text({ text })))
    })
  )
})
