/** Which widget each saved value belongs to, and what the editor makes of it when it opens the file. */
import { assert, describe, it } from "@effect/vitest"
import { Effect, Record } from "effect"
import { EditorWorkflow, WorkflowProblem } from "../../../src/workflow/index.ts"
import { classOf, type Inputs, pack } from "../../classes.ts"
import { type Node, outside, problemsOf, sent, subgraph, widget, workflowOf } from "./graphs.ts"

const Problem = WorkflowProblem.WorkflowProblem

type Values = NonNullable<Node["values"]>

const forced = (type: string) => [type, { forceInput: true }]
const byPosition = Effect.provideService(EditorWorkflow.NamedValuesRestore, false)

// What a single node of this class sends for the values that it saved.
const sentBy = Effect.fnUntraced(function* (required: Inputs, saved: Pick<Node, "inputs" | "named" | "values">) {
  const Own = yield* classOf("Own", required, pack)
  const api = yield* sent(workflowOf({ 1: { type: "Own", ...saved } }), { Own })
  return api["1"]
})

const latent = (...values: ReadonlyArray<unknown>) => workflowOf({ 1: { type: "Latent", values } })

describe("A list of values", () => {
  it.effect.each<readonly [list: string, values: Values | undefined, sends: Inputs]>([
    ["one for each widget", [640, 480, 2], { width: 640, height: 480, batch_size: 2 }],
    ["too few, and the rest start at their defaults", [640, 480], { width: 640, height: 480, batch_size: 1 }],
    ["none", undefined, { width: 512, height: 512, batch_size: 1 }],
    ["one for a widget that ComfyUI's class had once", [640, 480, 2, "old"], { width: 640, height: 480, batch_size: 2 }]
  ])("goes to the widgets in order: %s", ([, values, sends]) =>
    Effect.gen(function* () {
      const node: Node = { type: "EmptyLatentImage", ...(values === undefined ? {} : { values }) }
      const api = yield* sent(workflowOf({ 1: node }))
      assert.deepStrictEqual(api["1"], sends)
    })
  )

  it.effect("starts a number without a default at zero, whatever its range is", () =>
    Effect.gen(function* () {
      const sends = yield* sentBy({ whole: ["INT", { min: -9, max: 9 }], part: ["FLOAT", { min: 0.5, max: 2 }] }, {})
      assert.deepStrictEqual(sends, { whole: 0, part: 0 })
    })
  )

  it.effect("of a node pack's class is refused when it is longer, unless what is past the widgets is empty", () =>
    Effect.gen(function* () {
      // Its script can make a widget before another, and move its value.
      const Latent = yield* classOf("Latent", { width: ["INT", {}], batch_size: ["INT", {}] }, pack)
      assert.deepStrictEqual(yield* problemsOf(latent(640, "preview", 2), { Latent }), [
        Problem.cases.WidgetsMismatch.make({ nodeId: "1", classType: "Latent", expected: 2, actual: 3 })
      ])
      const api = yield* sent(latent(640, 2, null), { Latent })
      assert.deepStrictEqual(api["1"], { width: 640, batch_size: 2 })
    })
  )
})

// Before 1.16, the editor saved a value for an input that its class makes a
// socket, though no widget shows it. A node that shows a text has one like it.
describe("A value saved for an input that is only a socket", () => {
  const styled = { text: forced("STRING"), strength: ["FLOAT", {}], mode: [["a", "b"], {}] }

  it.effect.each<readonly [node: string, required: Inputs, values: Values, sends: Inputs]>([
    ["with no widget", { text: forced("STRING") }, ["hello"], {}],
    ["with no widget, for each text it showed", { text: forced("STRING") }, ["hello", ["again", ""]], {}],
    ["before the widgets", styled, ["", 0.8, "b"], { strength: 0.8, mode: "b" }],
    ["when the last widget is empty", styled, ["", 0.8, null], { strength: 0.8, mode: null }],
    [
      "between a seed's control and another widget",
      { seed: ["INT", { control_after_generate: true }], text: forced("STRING"), steps: ["INT", {}] },
      [5, "fixed", "", 20],
      { seed: 5, steps: 20 }
    ]
  ])("is left out: %s", ([, required, values, sends]) =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* sentBy(required, { values }), sends)
    })
  )

  it.effect.each<readonly [node: string, required: Inputs, values: Values, sends: Inputs]>([
    ["a newer editor saved it", styled, [0.8, "b"], { strength: 0.8, mode: "b" }],
    [
      "its widgets are those of the option it holds, which only newer editors know",
      {
        text: forced("STRING"),
        mode: [
          "COMFY_DYNAMICCOMBO_V3",
          { options: [{ key: "own", inputs: { required: { caption: ["STRING", {}] } } }] }
        ]
      },
      ["own", "a cat"],
      { mode: "own", "mode.caption": "a cat" }
    ]
  ])("is not looked for in a node without one: %s", ([, required, values, sends]) =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* sentBy(required, { values }), sends)
    })
  )

  it.effect("is not taken for that of a widget which the class does not tell of", () =>
    Effect.gen(function* () {
      const Shown = yield* classOf("Shown", { image: ["IMAGE"] }, pack)
      assert.deepStrictEqual(yield* problemsOf(workflowOf({ 1: { type: "Shown", values: ["hello"] } }), { Shown }), [
        Problem.cases.WidgetsMismatch.make({ nodeId: "1", classType: "Shown", expected: 0, actual: 1 })
      ])
      // Nor is what is no text for one that the node showed: its script may send it.
      const Rows = yield* classOf("Rows", { text: forced("STRING") }, pack)
      const rows = workflowOf({ 1: { type: "Rows", values: ["hello", { lora: "a.safetensors" }] } })
      assert.deepStrictEqual(yield* problemsOf(rows, { Rows }), [
        Problem.cases.WidgetsMismatch.make({ nodeId: "1", classType: "Rows", expected: 0, actual: 2 })
      ])
    })
  )

  it.effect("is gone once a value is written into the node, as when the editor saves it", () =>
    Effect.gen(function* () {
      const specs = { Own: yield* classOf("Own", styled, pack) }
      const editor = yield* EditorWorkflow.decode(workflowOf({ 1: { type: "Own", values: ["", 0.8, "b"] } }))
      const api = yield* EditorWorkflow.toApi(editor, specs)
      const changed = Record.map(api, (node) => ({ ...node, inputs: { ...node.inputs, strength: 0.5 } }))
      const written = yield* EditorWorkflow.withValues(editor, changed, specs)
      assert.deepStrictEqual(written.nodes[0]?.widgets_values, [0.5, "b"])
    })
  )
})

describe("A value saved as a text", () => {
  const BOOLEAN = ["BOOLEAN", {}]
  const INT = ["INT", {}]
  const FLOAT = ["FLOAT", {}]
  const cases: ReadonlyArray<readonly [saved: string, input: ReadonlyArray<unknown>, sends: unknown]> = [
    // ComfyUI takes any text but an empty one for true.
    ["false", BOOLEAN, false],
    [" True ", BOOLEAN, true],
    ["no", BOOLEAN, "no"],
    ["20", INT, 20],
    [" -3 ", INT, -3],
    ["1e-3", FLOAT, 0.001],
    [".5", FLOAT, 0.5],
    ["0x10", INT, "0x10"],
    ["", INT, ""],
    ["12345678901234567890", INT, "12345678901234567890"],
    ["1e999", FLOAT, "1e999"],
    ["20", ["STRING", {}], "20"],
    ["true", [["true", "false"], {}], "true"]
  ]

  it.effect.each(cases)("%j in %j is sent as %j", ([saved, input, sends]) =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* sentBy({ value: input }, { values: [saved] }), { value: sends })
      assert.deepStrictEqual(yield* sentBy({ value: input }, { named: { value: saved } }), { value: sends })
    })
  )

  it.effect("is read by the widget that a PrimitiveNode puts it into", () =>
    Effect.gen(function* () {
      const Own = yield* classOf("Own", { on: BOOLEAN })
      const api = yield* sent(
        workflowOf({
          1: { type: "PrimitiveNode", outputs: ["BOOLEAN"], values: ["false"] },
          2: { type: "Own", inputs: { on: widget("BOOLEAN", [1, 0]) }, values: [true] }
        }),
        { Own }
      )
      assert.deepStrictEqual(api["2"], { on: false })
    })
  )

  it.effect("is read by the widgets that a subgraph's node shows", () =>
    Effect.gen(function* () {
      const Own = yield* classOf("Own", { on: BOOLEAN, count: INT })
      const own: Node = {
        type: "Own",
        inputs: { on: widget("BOOLEAN", [outside, 0]), count: widget("INT", [outside, 1]) },
        values: [true, 1]
      }
      const shown = subgraph("shown", { on: "BOOLEAN", count: "INT" }, {}, { 1: own })
      const node: Node = {
        type: "shown",
        inputs: { on: widget("BOOLEAN"), count: widget("INT") },
        values: ["false", "20"]
      }
      assert.deepStrictEqual(yield* sent(workflowOf({ 9: node }, [shown]), { Own }), {
        "9:1": { on: false, count: 20 }
      })
    })
  )
})

describe("Values saved by name", () => {
  it.effect("count before those saved in order, unless the editor is told to read the order", () =>
    Effect.gen(function* () {
      const both = sent(
        workflowOf({
          // It has no name for `batch_size`, which starts at its default.
          1: { type: "EmptyLatentImage", values: [640, 480, 2], named: { width: 768, height: 1024 } },
          2: { type: "EmptyLatentImage", values: [640, 480, 2] }
        })
      )
      const inOrder = { width: 640, height: 480, batch_size: 2 }
      assert.deepStrictEqual(yield* both, { "1": { width: 768, height: 1024, batch_size: 1 }, "2": inOrder })
      assert.deepStrictEqual(yield* byPosition(both), { "1": inOrder, "2": inOrder })
    })
  )

  it.effect("are a PrimitiveNode's too", () =>
    Effect.gen(function* () {
      const primitive = sent(
        workflowOf({
          1: {
            type: "PrimitiveNode",
            outputs: ["INT"],
            values: [640, "fixed"],
            named: { value: 768, control_after_generate: "fixed" }
          },
          2: { type: "EmptyLatentImage", inputs: { width: widget("INT", [1, 0]) }, values: [512, 480, 2] }
        })
      )
      assert.deepStrictEqual(yield* primitive, { "2": { width: 768, height: 480, batch_size: 2 } })
      assert.deepStrictEqual(yield* byPosition(primitive), { "2": { width: 640, height: 480, batch_size: 2 } })
    })
  )

  it.effect("are those of the inputs on a subgraph's node, and one it lacks is the inner widget's", () =>
    Effect.gen(function* () {
      const size = subgraph(
        "size",
        { wide: "INT", tall: "INT" },
        {},
        {
          1: {
            type: "EmptyLatentImage",
            inputs: { width: widget("INT", [outside, 0]), height: widget("INT", [outside, 1]) },
            values: [512, 256, 2]
          }
        }
      )
      const instance: Node = {
        type: "size",
        inputs: { wide: widget("INT"), tall: widget("INT") },
        values: [640, 480],
        named: { wide: 768 }
      }
      const api = sent(workflowOf({ 9: instance }, [size]))
      assert.deepStrictEqual(yield* api, { "9:1": { width: 768, height: 256, batch_size: 2 } })
      assert.deepStrictEqual(yield* byPosition(api), { "9:1": { width: 640, height: 480, batch_size: 2 } })
    })
  )

  const sized = { width: ["INT", { default: 512 }], length: ["INT", { default: 25 }], batch: ["INT", { default: 1 }] }
  it.effect.each<readonly [object: string, values: Values, sends: Inputs]>([
    ["by name", { width: 640, batch: 2 }, { width: 640, length: 25, batch: 2 }],
    ["by name, one of them called length", { width: 640, length: 81 }, { width: 640, length: 81, batch: 1 }],
    ["by index, with their count", { 0: 640, 1: 33, 2: 2, length: 3 }, { width: 640, length: 33, batch: 2 }],
    [
      "by index and name, with another count",
      { 0: 640, width: 768, length: 2 ** 40 },
      { width: 768, length: 2 ** 40, batch: 1 }
    ]
  ])("can be in an object in the place of the list: %s", ([, values, sends]) =>
    Effect.gen(function* () {
      const Latent = yield* classOf("Latent", sized)
      const api = yield* sent(workflowOf({ 1: { type: "Latent", values } }), { Latent })
      assert.deepStrictEqual(api["1"], sends)
    })
  )

  // A node pack's script makes widgets that its class does not tell of, and
  // the editor sends each by its name.
  it.effect.each<readonly [saved: string, node: Pick<Node, "named" | "values">]>([
    ["beside the list", { values: [24, 19, "mp4"], named: { rate: 24, crf: 19, format: "mp4" } }],
    ["in an object", { values: { rate: 24, format: "mp4", crf: 19 } }]
  ])("are sent for the widgets of a script too: %s", ([, node]) =>
    Effect.gen(function* () {
      const required = { rate: ["FLOAT", {}], format: [["gif", "mp4"], {}] }
      assert.deepStrictEqual(yield* sentBy(required, node), { rate: 24, format: "mp4", crf: 19 })
      const Own = yield* classOf("Own", required, pack)
      const Quality = yield* classOf("Quality", {}, { output: ["INT"] })
      const linked = yield* sent(
        workflowOf({
          1: { type: "Quality", outputs: ["INT"] },
          2: { type: "Own", inputs: { crf: widget("INT", [1, 0]) }, ...node }
        }),
        { Own, Quality }
      )
      assert.deepStrictEqual(linked["2"], { rate: 24, format: "mp4", crf: ["1", 0] })
    })
  )
})
