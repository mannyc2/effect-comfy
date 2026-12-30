/**
 * An input of a type whose values are lists, from the class generated for it to
 * the prompt: what goes where in a picture (`ARRAY`), which is a link in the
 * editor, and what its widgets hold, boxes drawn on a canvas (`BOUNDING_BOXES`)
 * and a palette (`COLORS`).
 */
import { assert, describe, expectTypeOf, it } from "@effect/vitest"
import { Array, Effect, Record, Result, Schema } from "effect"
import { Graph } from "../../src/graph/index.ts"
import { EditorWorkflow, NodeSpec, PromptElement, WorkflowProblem } from "../../src/workflow/index.ts"
import { classOf, type Inputs } from "../classes.ts"
import * as Nodes from "../fixtures/nodes.ts"
import { asCode, inputsWritten } from "./written.ts"

const Problem = WorkflowProblem.WorkflowProblem

// As ComfyUI 0.48.0 describes them, but the first with three of its inputs only.
const specs = {
  BuildJsonPromptIdeogram: NodeSpec.fromDefinition("BuildJsonPromptIdeogram", {
    name: "BuildJsonPromptIdeogram",
    input: {
      required: {
        element: ["ARRAY", {}],
        background: ["STRING", { default: "", multiline: true }],
        color_palette: ["COLORS", { default: [], socketless: false }]
      }
    },
    output: ["DICT"]
  }),
  CreateBoundingBoxes: NodeSpec.fromDefinition("CreateBoundingBoxes", {
    name: "CreateBoundingBoxes",
    input: {
      required: {
        width: ["INT", { default: 1024, min: 64, max: 16384, step: 16 }],
        height: ["INT", { default: 1024, min: 64, max: 16384, step: 16 }],
        editor_state: ["BOUNDING_BOXES", { default: [], socketless: false }]
      },
      optional: {
        background: ["IMAGE", {}],
        bboxes: ["BOUNDING_BOX,ARRAY,STRING", {}],
        last_incoming: ["BOUNDING_BOXES", { default: [], socketless: true }]
      }
    },
    output: ["IMAGE", "BOUNDING_BOX", "ARRAY"],
    output_name: ["preview", "bboxes", "elements"]
  }),
  PrimitiveStringMultiline: NodeSpec.fromDefinition("PrimitiveStringMultiline", {
    name: "PrimitiveStringMultiline",
    input: { required: { value: ["STRING", { multiline: true }] } },
    output: ["STRING"]
  })
}

// The same classes as they are generated.
const BuildJsonPrompt = Graph.node("BuildJsonPromptIdeogram", {
  inputs: {
    element: Graph.link("ARRAY"),
    background: Graph.string({ default: "" }),
    color_palette: Graph.widget("COLORS", { default: [] })
  },
  outputs: [["DICT", "DICT"]]
})

const CreateBoundingBoxes = Graph.node("CreateBoundingBoxes", {
  inputs: {
    width: Graph.int({ default: 1024, min: 64, max: 16384 }),
    height: Graph.int({ default: 1024, min: 64, max: 16384 }),
    editor_state: Graph.widget("BOUNDING_BOXES", { default: [] }),
    bboxes: Graph.optional(Graph.link("BOUNDING_BOX", "ARRAY", "STRING")),
    last_incoming: Graph.optional(Graph.widget("BOUNDING_BOXES", { default: [] }))
  },
  outputs: [
    ["preview", "IMAGE"],
    ["bboxes", "BOUNDING_BOX"],
    ["elements", "ARRAY"]
  ]
})

const PrimitiveString = Graph.node("PrimitiveStringMultiline", {
  inputs: { value: Graph.string() },
  outputs: [["STRING", "STRING"]]
})

const Elements = Schema.Array(PromptElement.PromptElement)
const elements: typeof Elements.Type = [
  { type: "obj", bbox: [150, 100, 900, 450], desc: "a white lighthouse", color_palette: ["#F5F5F0"] },
  { type: "text", bbox: [50, 500, 200, 950], text: "OPEN DAY", desc: "hand-painted capitals" }
]

// Writes a list as text, with fewer of its inputs than ComfyUI 0.48.0 gives it.
const ArrayToString = Graph.node("ConvertArrayToString", {
  inputs: { array: Graph.link("ARRAY") },
  outputs: [["STRING", "STRING"]]
})

// A node of that class in a workflow, as the editor sends one that nothing is drawn in.
const boundingBoxes = (inputs: Readonly<Record<string, unknown>>) => ({
  class_type: "CreateBoundingBoxes",
  inputs: {
    width: 1024,
    height: 1024,
    editor_state: { __value__: [] },
    last_incoming: { __value__: [] },
    ...inputs
  }
})

const inputsOf = (workflow: Readonly<Record<string, { readonly inputs: unknown }>>) =>
  Array.map(Record.values(workflow), ({ inputs }) => inputs)

describe("An input that takes a link or a list", () => {
  it("is generated as its class describes it: a link, or a widget with its default", () => {
    assert.deepStrictEqual(inputsWritten(specs.BuildJsonPromptIdeogram), {
      element: 'Graph.link("ARRAY")',
      background: 'Graph.string({ default: "" })',
      color_palette: 'Graph.widget("COLORS", { default: [] })'
    })
    assert.deepStrictEqual(inputsWritten(specs.CreateBoundingBoxes), {
      width: "Graph.int({ default: 1024, min: 64, max: 16384 })",
      height: "Graph.int({ default: 1024, min: 64, max: 16384 })",
      editor_state: 'Graph.widget("BOUNDING_BOXES", { default: [] })',
      background: 'Graph.optional(Graph.link("IMAGE"))',
      bboxes: 'Graph.optional(Graph.link("BOUNDING_BOX", "ARRAY", "STRING"))',
      last_incoming: 'Graph.optional(Graph.widget("BOUNDING_BOXES", { default: [] }))'
    })
  })

  // Any other default would not compile, or could not be sent.
  it.effect.each<readonly [what: string, declared: unknown, code: string]>([
    ["a list", ["ARRAY", { default: ["cat"] }], 'Graph.widget("ARRAY", { default: ["cat"] })'],
    ["a text for a list", ["ARRAY", { default: "" }], 'Graph.widget("ARRAY")'],
    ["numbers for colors", ["COLORS", { default: [16_711_680] }], 'Graph.widget("COLORS")'],
    ["a list that reads as a link", ["ARRAY", { default: ["cat", 2] }], 'Graph.widget("ARRAY")'],
    ["one for a type of a node pack's", ["PLACES", { default: ["cat", 2] }], 'Graph.widget("PLACES")']
  ])("is generated with its class's default when that is a value it takes: %s", ([, declared, code]) =>
    Effect.gen(function* () {
      assert.deepStrictEqual(inputsWritten(yield* classOf("Made", { it: declared })), { it: code })
    })
  )

  it("takes a list, which a prompt holds wrapped", () => {
    const { workflow } = Graph.compile({
      prompt: BuildJsonPrompt({ element: elements, background: "the sea", color_palette: ["#F5F5F0", "#1F4068"] }),
      empty: BuildJsonPrompt({ element: [], color_palette: [] })
    })
    assert.deepStrictEqual(inputsOf(workflow), [
      {
        element: { __value__: elements },
        background: "the sea",
        color_palette: { __value__: ["#F5F5F0", "#1F4068"] }
      },
      { element: { __value__: [] }, background: "", color_palette: { __value__: [] } }
    ])
  })

  // ComfyUI refuses a prompt that leaves out a required input, whatever its default.
  it("sends its default when it is left out", () => {
    const { workflow } = Graph.compile({ prompt: BuildJsonPrompt({ element: [] }), boxes: CreateBoundingBoxes() })
    assert.deepStrictEqual(inputsOf(workflow), [
      { element: { __value__: [] }, background: "", color_palette: { __value__: [] } },
      { width: 1024, height: 1024, editor_state: { __value__: [] }, last_incoming: { __value__: [] } }
    ])
  })

  it("takes a link of its type", () => {
    const { workflow } = Graph.compile({ prompt: BuildJsonPrompt({ element: CreateBoundingBoxes().elements }) })
    assert.deepStrictEqual(workflow["2"]?.inputs["element"], ["1", 2])
  })

  it.each<readonly [how: string, make: (array: ReadonlyArray<Schema.Json>) => unknown]>([
    ["by calling its class", (array) => ArrayToString({ array })],
    ["unchecked", (array) => Graph.unchecked("ConvertArrayToString", { array })],
    ["with add", (array) => Graph.buildWith((graph) => graph.add(ArrayToString, { array }))],
    ["with memo", (array) => Graph.buildWith((graph) => graph.memo(ArrayToString, { array }))],
    ["by name", (array) => Graph.buildWith((graph) => graph.node("ConvertArrayToString", { array }))]
  ])("refuses a list that ComfyUI reads as a link, for a node made %s", (_, make) => {
    const read = Array.map(
      [
        ["cat", 2],
        ["1", 0],
        ["cat", -0.5],
        ["cat", true]
      ] as const,
      (value) => [
        Result.flip(Result.try(() => make(value))),
        Result.succeed(new Graph.ListReadsAsLink({ classType: "ConvertArrayToString", input: "array", value }))
      ]
    )
    assert.deepStrictEqual(
      Array.map(read, ([refused]) => refused),
      Array.map(read, ([, error]) => error)
    )
    const others = [[], ["cat"], ["cat", "2"], ["cat", null], ["cat", 2, 3], [2, "cat"], [2, 2], [["cat", 2]]]
    assert.isTrue(Array.every(others, (list) => Result.isSuccess(Result.try(() => make(list)))))
  })

  it("names the input that such a list is sent under, and says what to do about it", () => {
    const Lists = Graph.node("Lists", {
      inputs: { lists: Graph.autogrow(Graph.link("ARRAY"), { names: { prefix: "list", max: 4 } }) },
      outputs: []
    })
    const made = Result.try({ try: () => Lists({ lists: [["a"], ["cat", 2]] }), catch: (error) => String(error) })
    assert.deepStrictEqual(
      made,
      Result.fail(
        `ListReadsAsLink: Lists's lists.list1 was given ["cat",2], which ComfyUI reads as a link to output 2 of node "cat", not as a list. To send a list, write its number as text; to link to a node, give one of its outputs.`
      )
    )
  })

  it("refuses such a list for every kind of input that takes a list", () => {
    const Kinds = Graph.node("Kinds", {
      inputs: {
        curve: Graph.optional(Graph.widget("CURVE")),
        choices: Graph.optional(Graph.combo(["cat", 2], { multiselect: true }))
      },
      outputs: []
    })
    const value = ["cat", 2] as const
    assert.deepStrictEqual(
      [
        Result.flip(Result.try(() => Kinds({ curve: value }))),
        Result.flip(Result.try(() => Kinds({ choices: value })))
      ],
      [
        Result.succeed(new Graph.ListReadsAsLink({ classType: "Kinds", input: "curve", value })),
        Result.succeed(new Graph.ListReadsAsLink({ classType: "Kinds", input: "choices", value }))
      ]
    )
  })

  it("does not compile with another type's output, a whole node, or an output in a list", () => {
    const boxes = CreateBoundingBoxes()
    // @ts-expect-error a BOUNDING_BOX is no ARRAY
    BuildJsonPrompt({ element: boxes.bboxes })
    // @ts-expect-error a node is no list of its outputs
    assert.throws(() => BuildJsonPrompt({ element: boxes }), Graph.NodeInValue)
    // @ts-expect-error ComfyUI follows no link within a list
    assert.throws(() => BuildJsonPrompt({ element: [boxes.elements] }), Graph.NodeInValue)
    // @ts-expect-error a list of nothing is not JSON
    BuildJsonPrompt({ element: [undefined] })
    // @ts-expect-error a color is a text
    BuildJsonPrompt({ element: [], color_palette: [0xf5f5f0] })
    // @ts-expect-error nor does a palette start with a number
    Graph.widget("COLORS", { default: [0xf5f5f0] })
    // @ts-expect-error boxes are a list
    CreateBoundingBoxes({ editor_state: { x: 96, y: 192 } })
    // @ts-expect-error an IMAGE is given by another node only
    Nodes.ImageScaleBy({ image: ["cat.png"] })
    // @ts-expect-error a link of any type takes no value
    Nodes.ExampleDynamic({ either: Nodes.LoadImage({ image: "cat.png" }).MASK, anything: ["cat.png"] })
    // @ts-expect-error it has no default, so nothing is sent in its place
    const { workflow } = Graph.compile({ prompt: BuildJsonPrompt({}) })
    assert.deepStrictEqual(inputsOf(workflow), [{ background: "", color_palette: { __value__: [] } }])
  })

  // A layout node has only a socket for its boxes there, and another node the canvas to draw them on.
  it.effect("opens in the editor when the node that draws the boxes has them", () =>
    Effect.gen(function* () {
      const given = Graph.compile({ prompt: BuildJsonPrompt({ element: elements }) })
      const { problems } = yield* Effect.flip(EditorWorkflow.fromApi(given.workflow, specs))
      assert.lengthOf(problems, 1)
      assert.isTrue(Array.every(problems, (problem) => Problem.guards.Unplaceable(problem)))

      const value = yield* Schema.encodeEffect(Schema.fromJsonString(Elements))(elements)
      const drawn = CreateBoundingBoxes({
        editor_state: [{ x: 96, y: 192, width: 672, height: 288, metadata: { type: "obj", desc: "a boat" } }],
        bboxes: PrimitiveString({ value })
      })
      const { workflow } = Graph.compile({
        prompt: BuildJsonPrompt({ element: drawn.elements, color_palette: ["#F5F5F0"] })
      })
      const back = yield* EditorWorkflow.toApi(yield* EditorWorkflow.fromApi(workflow, specs), specs)
      assert.deepStrictEqual(inputsOf(back), inputsOf(workflow))
      assert.deepStrictEqual(back["2"]?.inputs, {
        width: 1024,
        height: 1024,
        editor_state: {
          __value__: [{ x: 96, y: 192, width: 672, height: 288, metadata: { type: "obj", desc: "a boat" } }]
        },
        bboxes: ["1", 0],
        last_incoming: { __value__: [] }
      })
    })
  )

  it("has a schema for the list", () => {
    const element = Graph.toSchema(Graph.link("ARRAY"))
    expectTypeOf(element).toEqualTypeOf<Schema.Codec<ReadonlyArray<Schema.Json>>>()
    assert.isTrue(Schema.is(element)(elements))
    assert.isFalse(Schema.is(element)(elements[0]))
    assert.isFalse(Schema.is(element)([undefined]))
    assert.isFalse(Schema.is(element)(["cat", 2]))
    assert.isTrue(Schema.is(element)(["cat", 2, 3]))

    const palette = Graph.toSchema(Graph.optional(Graph.widget("COLORS")))
    expectTypeOf(palette).toEqualTypeOf<Schema.Codec<ReadonlyArray<string>>>()
    assert.isTrue(Schema.is(palette)(["#F5F5F0"]))
    assert.isFalse(Schema.is(palette)([1]))

    const drawn = Graph.toSchema(CreateBoundingBoxes.inputs.editor_state)
    expectTypeOf(drawn).toEqualTypeOf<Schema.Codec<ReadonlyArray<Schema.Json>>>()
    assert.isTrue(Schema.is(drawn)([{ x: 96, y: 192, width: 672, height: 288 }]))
    assert.deepStrictEqual(Schema.toJsonSchemaDocument(drawn).schema, {
      type: "array",
      items: { description: "Any JSON value" },
      default: []
    })

    // As CreateBoundingBoxes has its bboxes, and one that takes either list.
    const placed = Graph.toSchema(Graph.link("BOUNDING_BOX", "ARRAY", "STRING"))
    expectTypeOf(placed).toEqualTypeOf<Schema.Codec<ReadonlyArray<Schema.Json>>>()
    assert.isTrue(Schema.is(placed)(elements))
    assert.isFalse(Schema.is(placed)("[]"))
    const either = Graph.toSchema(Graph.link("COLORS", "ARRAY"))
    assert.isTrue(Schema.is(either)(["#F5F5F0"]))
    assert.isTrue(Schema.is(either)([1]))

    // A widget of any other type takes any JSON, but for a list that reads as a link.
    const curve = Graph.toSchema(Graph.widget("CURVE", { default: [[0, 0]] }))
    expectTypeOf(curve).toEqualTypeOf<Schema.Codec<Schema.Json>>()
    assert.isTrue(Schema.is(curve)([["cat", 2]]))
    assert.isFalse(Schema.is(curve)(["cat", 2]))
    assert.deepStrictEqual(Schema.toJsonSchemaDocument(curve).schema, { default: [[0, 0]] })

    // An `opaque` input is one whose definition could not be read, whatever its type.
    assert.isFalse(Schema.is(Graph.toSchema(Graph.opaque("ARRAY")))([]))
  })

  it("is one of the values that its class takes", () => {
    const values = Graph.toSchema(BuildJsonPrompt)
    expectTypeOf(values.Type).toEqualTypeOf<{
      readonly element: ReadonlyArray<Schema.Json>
      readonly background?: string
      readonly color_palette?: ReadonlyArray<string>
    }>()
    assert.deepStrictEqual(Record.keys(values.fields), ["element", "background", "color_palette"])
  })

  it.effect.each<readonly [what: string, inputs: Inputs, code: string, unchecked: number]>([
    [
      "the list as the list",
      { element: { __value__: [{ type: "obj" }] }, background: "", color_palette: { __value__: ["#F5F5F0"] } },
      `Nodes.BuildJsonPromptIdeogram({ element: [{ type: "obj" }], color_palette: ["#F5F5F0"] })`,
      0
    ],
    [
      "no list that is its default",
      { element: { __value__: [] }, background: "", color_palette: { __value__: [] } },
      `Nodes.BuildJsonPromptIdeogram({ element: [] })`,
      0
    ],
    [
      "what is no such list unchecked",
      { element: { __value__: [] }, background: "", color_palette: "#F5F5F0" },
      `Graph.unchecked("BuildJsonPromptIdeogram", { element: [], background: "", color_palette: "#F5F5F0" })`,
      1
    ]
  ])("is written from a workflow with %s", ([, inputs, code, unchecked]) =>
    Effect.gen(function* () {
      const written = yield* asCode({ "1": { class_type: "BuildJsonPromptIdeogram", inputs } }, specs, { width: 200 })
      assert.include(written.source, code)
      assert.lengthOf(written.unchecked, unchecked)
      assert.deepStrictEqual(inputsOf(written.workflow), [inputs])
    })
  )

  // Its bboxes take a list for one of their types, and links of all three.
  it.effect("is written so when a list is one of the things it takes", () =>
    Effect.gen(function* () {
      const workflow = {
        "1": boundingBoxes({ bboxes: { __value__: [{ type: "obj", bbox: [0, 0, 500, 500], desc: "a boat" }] } }),
        "2": boundingBoxes({ bboxes: ["1", 1] }),
        "3": boundingBoxes({ bboxes: "[]" })
      }
      const { source, unchecked } = yield* asCode(workflow, specs, { width: 200 })
      assert.include(
        source,
        `Nodes.CreateBoundingBoxes({ bboxes: [{ type: "obj", bbox: [0, 0, 500, 500], desc: "a boat" }] })`
      )
      assert.match(source, /Nodes\.CreateBoundingBoxes\(\{ bboxes: \w+\.bboxes \}\)/)
      // Text goes there from another node only.
      assert.deepStrictEqual(
        Array.map(unchecked, ({ nodeId }) => nodeId),
        ["3"]
      )
    })
  )
})
