/**
 * An input of a type the editor has a widget of its own for (`Graph.widget`: a
 * color, a curve, a comparison), from the class generated for it to the prompt.
 * The classes are ComfyUI 0.48.0's, with the inputs that matter here.
 */
import { assert, describe, expectTypeOf, it } from "@effect/vitest"
import { Array, Effect, Record, Schema } from "effect"
import { Graph } from "../../src/graph/index.ts"
import type { ApiNode } from "../../src/workflow/ApiWorkflow.ts"
import { WorkflowProblem } from "../../src/workflow/index.ts"
import { classOf, type Inputs } from "../classes.ts"
import { asCode, inputsWritten } from "./written.ts"

const straight = {
  points: [
    [0, 0],
    [1, 1]
  ],
  interpolation: "monotone_cubic"
}

const TextOverlay = Graph.node("TextOverlay", {
  inputs: { color: Graph.widget("COLOR", { default: "#ffffff" }) },
  outputs: []
})

const CurveEditor = Graph.node("CurveEditor", {
  inputs: { curve: Graph.widget("CURVE") },
  outputs: [["CURVE", "CURVE"]]
})

const ImageCompare = Graph.node("ImageCompare", {
  inputs: {
    compare_view: Graph.widget("IMAGECOMPARE", { default: ["", ""] }),
    image_a: Graph.optional(Graph.link("IMAGE"))
  },
  outputs: []
})

const PickColor = Graph.node("PickColor", {
  inputs: { color: Graph.optional(Graph.widget("COLOR")) },
  outputs: [["COLOR", "COLOR"]]
})

const classes = { TextOverlay, CurveEditor, ImageCompare, PickColor }

// The same classes as a server describes them.
const specs = Effect.all({
  TextOverlay: classOf("TextOverlay", { color: ["COLOR", { default: "#ffffff", socketless: true }] }),
  CurveEditor: classOf(
    "CurveEditor",
    { curve: ["CURVE", { default: straight, socketless: true }] },
    { output: ["CURVE"] }
  ),
  ImageCompare: classOf(
    "ImageCompare",
    { compare_view: ["IMAGECOMPARE", { socketless: true }] },
    { optional: { image_a: ["IMAGE", {}] } }
  ),
  PickColor: classOf("PickColor", {}, { optional: { color: ["COLOR", {}] }, output: ["COLOR"] })
})

const inputsOf = (workflow: Readonly<Record<string, ApiNode>>) =>
  Array.map(Record.values(workflow), ({ inputs }) => inputs)

describe("An input the editor has a widget of its own for", () => {
  it.effect.each<readonly [what: string, classType: string, declared: unknown, code: string]>([
    [
      "a color at its default",
      "TextOverlay",
      ["COLOR", { default: "#ffffff", socketless: true }],
      'Graph.widget("COLOR", { default: "#ffffff" })'
    ],
    [
      "a curve, whose default is no plain value",
      "CurveEditor",
      ["CURVE", { default: straight, socketless: true }],
      'Graph.widget("CURVE", { default: { points: [[0, 0], [1, 1]], interpolation: "monotone_cubic" } })'
    ],
    [
      "a comparison, as the editor sends one without a default",
      "ImageCompare",
      ["IMAGECOMPARE", { socketless: true }],
      'Graph.widget("IMAGECOMPARE", { default: ["", ""] })'
    ],
    ["a recording, none yet", "RecordAudio", ["AUDIO_RECORD", {}], 'Graph.widget("AUDIO_RECORD", { default: "" })'],
    ["a 3D view of a node pack's", "ShowModel", ["LOAD_3D", {}], 'Graph.widget("LOAD_3D", { default: "" })'],
    [
      "a 3D view whose class has a default of its own",
      "ShowModel",
      ["PREVIEW_3D", { default: "cat.glb" }],
      'Graph.widget("PREVIEW_3D", { default: "cat.glb" })'
    ],
    [
      "one whose class names another type's widget",
      "ShowMask",
      ["SCRIBBLE", { widgetType: "PAINTER" }],
      'Graph.widget("SCRIBBLE")'
    ],
    ["one whose class says the default is null", "PickColor", ["COLOR", { default: null }], 'Graph.widget("COLOR")'],
    ["one without a default", "PickColor", ["COLOR"], 'Graph.widget("COLOR")'],
    [
      "one no link is meant for, of a type the editor does not know",
      "ShowBars",
      ["HISTOGRAM", { socketless: true }],
      'Graph.widget("HISTOGRAM")'
    ],
    [
      "one of a node pack's own type, whose default tells that it takes a value",
      "Places",
      ["PLACES", { default: { "a-b": [null, true], none: [], empty: {} } }],
      'Graph.widget("PLACES", { default: { "a-b": [null, true], none: [], empty: {} } })'
    ]
  ])("is generated for %s", ([, classType, declared, code]) =>
    Effect.gen(function* () {
      assert.deepStrictEqual(inputsWritten(yield* classOf(classType, { it: declared })), { it: code })
      assert.deepStrictEqual(inputsWritten(yield* classOf(classType, {}, { optional: { it: declared } })), {
        it: `Graph.optional(${code})`
      })
    })
  )

  it.effect.each<readonly [what: string, classType: string, input: string, declared: unknown, code: string]>([
    [
      "the picture the editor takes of a 3D view as it queues",
      "Load3D",
      "image",
      ["LOAD_3D", {}],
      'Graph.widget("LOAD_3D")'
    ],
    [
      "one shown as a socket",
      "TextOverlay",
      "color",
      ["COLOR", { default: "#fff", forceInput: true }],
      'Graph.link("COLOR")'
    ],
    ["one of a type that only links", "KSampler", "model", ["MODEL", {}], 'Graph.link("MODEL")']
  ])("has no value to start at: %s", ([, classType, input, declared, code]) =>
    Effect.gen(function* () {
      assert.deepStrictEqual(inputsWritten(yield* classOf(classType, { [input]: declared })), { [input]: code })
    })
  )

  it("is sent as given, at its default when it is left out, or as a link", () => {
    assert.deepStrictEqual(
      inputsOf(
        Graph.build((graph) => {
          const curve = graph.add(CurveEditor, { curve: straight })
          graph.add(CurveEditor, { curve })
          graph.add(TextOverlay, { color: "#ff8800" })
          graph.add(TextOverlay, { color: graph.add(PickColor, {}) })
          graph.add(TextOverlay, {})
          // ComfyUI reads a list as a link unless it is wrapped.
          graph.add(ImageCompare, {})
        })
      ),
      [
        { curve: straight },
        { curve: ["1", 0] },
        { color: "#ff8800" },
        {},
        { color: ["4", 0] },
        { color: "#ffffff" },
        { compare_view: { __value__: ["", ""] } }
      ]
    )
  })

  it.effect.each<readonly [what: string, classType: string, inputs: Inputs, call: string]>([
    ["a value", "TextOverlay", { color: "#ff8800" }, 'Nodes.TextOverlay({ color: "#ff8800" })'],
    ["its default, left out", "TextOverlay", { color: "#ffffff" }, "Nodes.TextOverlay()"],
    ["a curve like the default, left out", "CurveEditor", { curve: straight }, "Nodes.CurveEditor()"],
    [
      "another curve",
      "CurveEditor",
      { curve: { points: [[0, 1]] } },
      "Nodes.CurveEditor({ curve: { points: [[0, 1]] } })"
    ],
    [
      "a comparison of nothing, left out",
      "ImageCompare",
      { compare_view: { __value__: ["", ""] } },
      "Nodes.ImageCompare()"
    ],
    [
      "a comparison of two pictures",
      "ImageCompare",
      { compare_view: { __value__: ["a.png", "b.png"] } },
      'Nodes.ImageCompare({ compare_view: ["a.png", "b.png"] })'
    ]
  ])("is written as code: %s", ([, classType, inputs, call]) =>
    Effect.gen(function* () {
      const { source, unchecked, workflow } = yield* asCode({ "1": { class_type: classType, inputs } }, yield* specs)
      assert.deepStrictEqual(unchecked, [])
      assert.include(source, ` = ${call}\n`)
      assert.deepStrictEqual(inputsOf(workflow), [inputs])
    })
  )

  it.effect.each<readonly [what: string, inputs: Inputs, reason: string]>([
    [
      "its class would send it, although the workflow leaves it out",
      {},
      'the workflow leaves out "compare_view", which ImageCompare would send as ["", ""]'
    ],
    [
      "a value is given to an input that only links",
      { compare_view: "", image_a: "cat.png" },
      'ImageCompare does not take "cat.png" for "image_a"'
    ]
  ])("is written unchecked when %s", ([, inputs, reason]) =>
    Effect.gen(function* () {
      const { unchecked } = yield* asCode({ "1": { class_type: "ImageCompare", inputs } }, yield* specs)
      assert.deepStrictEqual(unchecked, [{ nodeId: "1", classType: "ImageCompare", reason }])
    })
  )

  it("takes any JSON in a form, and starts it at the default", () => {
    const color = Graph.toSchema(TextOverlay.inputs.color)
    expectTypeOf(color).toEqualTypeOf<Schema.Codec<Schema.Json>>()
    assert.strictEqual(Schema.toJsonSchemaDocument(color).schema["default"], "#ffffff")
    const takes = Schema.is(Schema.toType(color))
    assert.deepStrictEqual(
      Array.map(["#ff8800", 7, straight, null, undefined, () => "#fff"], (value) => takes(value)),
      [true, true, true, true, false, false]
    )
  })

  it("passes Graph.validate with any value or a link of its type, and no other link", () => {
    const problems = Graph.validate(
      {
        "1": { class_type: "PickColor", inputs: {} },
        "2": { class_type: "CurveEditor", inputs: { curve: straight } },
        "3": { class_type: "TextOverlay", inputs: { color: "#ff8800" } },
        "4": { class_type: "TextOverlay", inputs: { color: ["1", 0] } },
        "5": { class_type: "TextOverlay", inputs: { color: ["2", 0] } },
        "6": { class_type: "CurveEditor", inputs: {} }
      },
      classes
    )
    assert.deepStrictEqual(
      Array.map(problems, (problem) => WorkflowProblem.describe(problem)),
      [
        "Node 5 (TextOverlay)'s color takes COLOR, but is linked to output 0 of node 2 (CurveEditor), which gives CURVE. Link it to an output of a type it takes.",
        "Node 6 (CurveEditor) requires curve, which it neither links nor gives a value. Link it to another node's output or give it a value. If only the editor fills it, as with a 3D viewer's state, export the workflow from there with File > Export (API)."
      ]
    )
  })
})

// Never run: each line is checked by the compiler.
export const typed = () =>
  Graph.build((graph) => {
    const curve = graph.add(CurveEditor, { curve: straight })
    const color = graph.add(PickColor, {})
    const compared = graph.add(ImageCompare, {})
    graph.add(TextOverlay, { color: "#ff8800" })
    graph.add(TextOverlay, { color })
    // @ts-expect-error a CURVE output does not go where COLOR goes
    graph.add(TextOverlay, { color: curve })
    // @ts-expect-error a node with no output is no value
    graph.add(TextOverlay, { color: compared })
    // @ts-expect-error `curve` has no default, so it must be given
    graph.add(CurveEditor, {})
    // @ts-expect-error a function is no JSON
    graph.add(CurveEditor, { curve: () => straight })
  })
