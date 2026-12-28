/**
 * Inputs that take links of several types (`FLOAT,INT`), beside a value of
 * their own or not, and outputs of several, from the class generated for one to
 * the prompt. ComfyUI links the two when their lists share a type. The classes
 * are ComfyUI 0.48.0's, with the inputs that matter here.
 */
import { assert, describe, it } from "@effect/vitest"
import { Array, Effect, Record } from "effect"
import { Graph } from "../../src/graph/index.ts"
import { WorkflowProblem } from "../../src/workflow/index.ts"
import { classOf } from "../classes.ts"
import { asCode, inputsWritten } from "./written.ts"

const Problem = WorkflowProblem.WorkflowProblem

const Source = Graph.node("Source", {
  inputs: {},
  outputs: [
    ["whole", "INT"],
    ["real", "FLOAT"],
    ["text", "STRING"],
    ["flag", "BOOLEAN"],
    ["choice", "COMBO"],
    ["task", "MESHY_TASK_ID,STRING"],
    ["color", "COLOR"]
  ]
})

const Sink = Graph.node("Sink", {
  inputs: {
    rate: Graph.float({ default: 25, links: ["FLOAT", "INT"] }),
    whole: Graph.int({ default: 1 }),
    text: Graph.string({ default: "" }),
    task: Graph.optional(Graph.link("MESHY_TASK_ID", "STRING")),
    image: Graph.optional(Graph.link("IMAGE"))
  },
  outputs: []
})

const classes = { Source, Sink }

// The same classes as a server describes them.
const specs = Effect.all({
  Source: classOf("Source", {}, { output: ["INT", "FLOAT", "STRING", "BOOLEAN", "COMBO", "MESHY_TASK_ID,STRING"] }),
  Sink: classOf(
    "Sink",
    {
      rate: ["FLOAT,INT", { default: 25, widgetType: "FLOAT" }],
      whole: ["INT", { default: 1 }],
      text: ["STRING", { default: "" }]
    },
    { optional: { task: ["MESHY_TASK_ID,STRING", {}], image: ["IMAGE", {}] } }
  )
})

// The outputs of `Source` by slot.
const [whole, real, text, flag, choice, task] = [0, 1, 2, 3, 4, 5]

// `Source`, and a `Sink` with one input linked to one of its outputs.
const linked = (input: string, slot: number | undefined) => ({
  "1": { class_type: "Source", inputs: {} },
  "2": { class_type: "Sink", inputs: { rate: 25, whole: 1, text: "", [input]: ["1", slot] } }
})

describe("An input or an output of several types", () => {
  it.effect.each<readonly [what: string, declared: unknown, code: string]>([
    [
      "a number that takes a whole one too",
      ["FLOAT,INT", { default: 25, min: 1, max: 1000, widgetType: "FLOAT" }],
      'Graph.float({ default: 25, min: 1, max: 1000, links: ["FLOAT", "INT"] })'
    ],
    ["a whole number", ["INT,FLOAT", { widgetType: "INT" }], 'Graph.int({ links: ["INT", "FLOAT"] })'],
    [
      "a path that takes a 3D file too",
      ["STRING,FILE_3D_GLB,FILE_3D", { default: "", widgetType: "STRING" }],
      'Graph.string({ default: "", links: ["STRING", "FILE_3D_GLB", "FILE_3D"] })'
    ],
    ["a switch", ["BOOLEAN,INT", { widgetType: "BOOLEAN" }], 'Graph.boolean({ links: ["BOOLEAN", "INT"] })'],
    [
      "a choice",
      ["COMBO,STRING", { options: ["top", "bottom"], widgetType: "COMBO" }],
      'Graph.combo(["top", "bottom"], { default: "top", links: ["COMBO", "STRING"] })'
    ],
    [
      "a file",
      ["COMBO,STRING", { options: ["cat.png"], image_upload: true, widgetType: "COMBO" }],
      'Graph.file({ upload: "image", links: ["COMBO", "STRING"] })'
    ],
    [
      "a widget of a node pack's",
      ["PLACES,STRING", { default: { at: 1 } }],
      'Graph.widget("PLACES,STRING", { default: { at: 1 }, links: ["PLACES", "STRING"] })'
    ],
    ["one that takes links only", ["MASK,IMAGE", {}], 'Graph.link("MASK", "IMAGE")'],
    ["one of a single type, which needs no list", ["FLOAT", { default: 1 }], "Graph.float({ default: 1 })"]
  ])("is generated for %s", ([, declared, code]) =>
    Effect.gen(function* () {
      assert.deepStrictEqual(inputsWritten(yield* classOf("Made", { it: declared })), { it: code })
    })
  )

  it.effect.each<readonly [what: string, input: string, slot: number | undefined, call: string]>([
    ["a whole number for a FLOAT,INT", "rate", whole, "Nodes.Sink({ rate: int })"],
    ["a number for a FLOAT,INT", "rate", real, "Nodes.Sink({ rate: source.FLOAT })"],
    ["a task that is text too, for text", "text", task, "Nodes.Sink({ text: "],
    ["a task for a task", "task", task, "Nodes.Sink({ task: "],
    ["text for a task that can be text", "task", text, "Nodes.Sink({ task: "]
  ])("links %s, and is written so", ([, input, slot, call]) =>
    Effect.gen(function* () {
      const workflow = linked(input, slot)
      assert.deepStrictEqual(Graph.validate(workflow, classes), [])
      const { source, unchecked, workflow: built } = yield* asCode(workflow, yield* specs)
      assert.deepStrictEqual(unchecked, [])
      assert.include(source, call)
      assert.deepStrictEqual(
        Record.map(built, ({ inputs }) => inputs),
        Record.map(workflow, ({ inputs }) => inputs)
      )
    })
  )

  it.effect.each<readonly [what: string, input: string, slot: number | undefined, reason: string]>([
    ["text for a FLOAT,INT", "rate", text, '"rate" takes FLOAT or INT, and its link gives STRING'],
    ["a number for a whole one, which takes no other", "whole", real, '"whole" takes INT, and its link gives FLOAT'],
    ["a switch for a task", "task", flag, '"task" takes MESHY_TASK_ID or STRING, and its link gives BOOLEAN'],
    ["a choice for text", "text", choice, '"text" takes STRING, and its link gives COMBO'],
    ["a task for a picture", "image", task, '"image" takes IMAGE, and its link gives MESHY_TASK_ID,STRING']
  ])("does not link %s: validate reports it, and the code is not checked", ([, input, slot, reason]) =>
    Effect.gen(function* () {
      const workflow = linked(input, slot)
      assert.deepStrictEqual(
        Array.map(Graph.validate(workflow, classes), (problem) => Problem.guards.TypeMismatch(problem)),
        [true]
      )
      const { unchecked } = yield* asCode(workflow, yield* specs)
      assert.deepStrictEqual(unchecked, [{ nodeId: "2", classType: "Sink", reason }])
    })
  )
})

const Every = Graph.node("Every", {
  inputs: {
    float: Graph.optional(Graph.float({ links: ["FLOAT", "INT"] })),
    int: Graph.optional(Graph.int({ links: ["INT", "FLOAT"] })),
    string: Graph.optional(Graph.string({ links: ["STRING", "FLOAT"] })),
    boolean: Graph.optional(Graph.boolean({ links: ["BOOLEAN", "FLOAT"] })),
    combo: Graph.optional(Graph.combo(["top"], { links: ["COMBO", "FLOAT"] })),
    file: Graph.optional(Graph.file({ links: ["COMBO", "FLOAT"] })),
    widget: Graph.optional(Graph.widget("COLOR", { links: ["COLOR", "FLOAT"] })),
    any: Graph.optional(Graph.float({ links: ["*"] })),
    own: Graph.optional(Graph.float())
  },
  outputs: []
})

// Never run: each line is checked by the compiler.
export const typed = () =>
  Graph.build((graph) => {
    const from = graph.add(Source, {})
    const number = from.real
    graph.add(Every, {
      float: number,
      int: number,
      string: number,
      boolean: number,
      combo: number,
      file: number,
      widget: number,
      any: number,
      own: number
    })
    graph.add(Every, { float: 1.5, int: 1, string: "", boolean: true, combo: "top", file: "cat.png", widget: "#fff" })
    graph.add(Every, { float: from.whole, any: from.color })
    // @ts-expect-error text goes into no number, whatever else that takes
    graph.add(Every, { float: from.text })
    // @ts-expect-error nor does text itself
    graph.add(Every, { float: "1.5" })
    // @ts-expect-error COLOR is not in the list
    graph.add(Every, { combo: from.color })
    // @ts-expect-error a file name is no link of another type
    graph.add(Every, { file: from.color })
    // @ts-expect-error only a number goes where no list says more
    graph.add(Every, { own: from.whole })
    // The types cannot tell which of its types an output of several has, so it goes anywhere: `validate` tells.
    graph.add(Every, { own: from.task, string: from.task })
  })
