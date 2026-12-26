/**
 * Inputs that depend on a value: the options of a DynamicCombo and the rows of
 * a DynamicGroup. The saves are what the editor (1.61.13) wrote for a node of
 * each class that it had opened.
 */
import { assert, describe, it } from "@effect/vitest"
import { Array, Effect, Record, String } from "effect"
import { classOf, type Inputs } from "../../classes.ts"
import { type Node, sent, type Shown, shown, socket, widget, workflowOf } from "./graphs.ts"

const seed = ["INT", { default: 0, min: 0, max: 1000, control_after_generate: true }]
const style = [["x", "y"], { control_after_generate: true }]
const steps = ["INT", { default: 3, min: 0, max: 1000 }]
const flag = ["BOOLEAN", { default: false }]
const box = { x: 0, y: 0, width: 512, height: 512 }
const boxed = ["BOUNDING_BOX", { default: box }]
const rows = ["COMFY_DYNAMICGROUP_V3", { template: { required: { seed, steps } }, min: 1, max: 3 }]

// A DynamicCombo of these options, each with the inputs it adds.
const choice = (options: Readonly<Record<string, Inputs>>) => [
  "COMFY_DYNAMICCOMBO_V3",
  { options: Array.map(Record.toEntries(options), ([key, required]) => ({ key, inputs: { required } })) }
]

// The editor numbers the widgets of one name that a node has, which it shows
// without the number, and names a row's control after its seed.
const nameOf = (saved: string) =>
  saved === "rows.0.seed.0" ? "control_after_generate" : String.replace(saved, /#[0-9]$/, "")

// The widgets of the option that a DynamicCombo starts with are made twice: with
// the node, and again as the editor opens it. The second ones stay after all of
// the option that the node holds, and they save values too.
describe("Every widget that a node saved a value for", () => {
  it.effect.each<readonly [node: string, required: Inputs, saved: Inputs, sends: Inputs]>([
    [
      "two seeds",
      { one: seed, two: seed },
      { one: 10, control_after_generate: "fixed", two: 20, "control_after_generate#1": "increment" },
      { one: 10, two: 20 }
    ],
    [
      "a seed in the first option, and one after it",
      { model: choice({ a: { seed } }), last: seed },
      {
        model: "a",
        "model.seed": 10,
        "control_after_generate#2": "fixed",
        control_after_generate: "increment",
        last: 20,
        "control_after_generate#1": "decrement"
      },
      { model: "a", "model.seed": 10, last: 20 }
    ],
    [
      "a seed in the first option of two inputs",
      { one: choice({ a: { seed } }), two: choice({ a: { seed } }), steps },
      {
        one: "a",
        "one.seed": 10,
        "control_after_generate#2": "fixed",
        control_after_generate: "increment",
        two: "a",
        "two.seed": 20,
        "control_after_generate#3": "decrement",
        "control_after_generate#1": "increment-wrap",
        steps: 31
      },
      { one: "a", "one.seed": 10, two: "a", "two.seed": 20, steps: 31 }
    ],
    [
      "a box in the first option",
      { model: choice({ a: { box: boxed } }), steps },
      {
        model: "a",
        "model.box": { ...box, width: 256 },
        "x#1": 0,
        "y#1": 0,
        "width#1": 256,
        "height#1": 512,
        x: 1,
        y: 2,
        width: 3,
        height: 4,
        steps: 11
      },
      { model: "a", "model.box": { ...box, width: 256 }, steps: 11 }
    ],
    [
      "a list with a control and a filter in the first option",
      { model: choice({ a: { style } }), steps },
      {
        model: "a",
        "model.style": "x",
        "control_after_generate#1": "fixed",
        "control_filter_list#1": "",
        control_after_generate: "increment",
        control_filter_list: "x",
        steps: 21
      },
      { model: "a", "model.style": "x", steps: 21 }
    ],
    [
      "a row with a seed",
      { rows, steps },
      { rows: 1, "rows.0.seed": 10, "rows.0.seed.0": "fixed", "rows.0.steps": 11, steps: 12 },
      { "rows.0.seed": 10, "rows.0.steps": 11, steps: 12 }
    ]
  ])("is shown, and read alike by name and by place: %s", ([, required, saved, sends]) =>
    Effect.gen(function* () {
      const specs = { Custom: yield* classOf("Custom", required) }
      const node: Node = { type: "Custom", values: Record.values(saved) }
      const workflow = workflowOf({ 1: { ...node, named: saved }, 2: node })
      assert.deepStrictEqual(yield* sent(workflow, specs), { "1": sends, "2": sends })
      const found = yield* shown(workflow, specs)
      const expected = Array.map(Record.toEntries(saved), ([name, value]) => [nameOf(name), value])
      for (const widgets of Record.values(found)) {
        assert.deepStrictEqual(
          Array.map(widgets, ([name, value]) => [name, value]),
          expected
        )
      }
      assert.deepStrictEqual(Record.keys(found), ["1", "2"])
    })
  )

  // Kling 4.0 has its seed so.
  it.effect("is shown with what is done to its own seed after a run", () =>
    Effect.gen(function* () {
      const Video = yield* classOf("Video", { model: choice({ v4: { seed } }), watermark: flag })
      const found = yield* shown(workflowOf({ 1: { type: "Video", values: ["v4", 42, "increment", "fixed", true] } }), {
        Video
      })
      assert.deepStrictEqual(found["1"], [
        ["model", "v4", null],
        ["model.seed", 42, "increment"],
        ["control_after_generate", "increment", null],
        ["control_after_generate", "fixed", null],
        ["watermark", true, null]
      ] satisfies ReadonlyArray<Shown>)
    })
  )
})

describe("A DynamicCombo", () => {
  it.effect.each<readonly [holds: string, required: Inputs, values: ReadonlyArray<unknown>, sends: Inputs]>([
    [
      "another option than the first, whose control stays",
      { model: choice({ a: { seed }, b: { seed, steps } }), last: steps },
      ["b", 10, "fixed", 5, "increment", 21],
      { model: "b", "model.seed": 10, "model.steps": 5, last: 21 }
    ],
    [
      "another option than the first, which has nothing that could stay",
      { model: choice({ none: {}, a: { seed } }), last: steps },
      ["a", 10, "fixed", 21],
      { model: "a", "model.seed": 10, last: 21 }
    ],
    [
      "the first, saved before the editor had opened the node, which it misreads",
      { model: choice({ v4: { seed } }), watermark: flag },
      ["v4", 10, "fixed", true],
      { model: "v4", "model.seed": 10, watermark: false }
    ]
  ])("sends the inputs of the option that it holds: %s", ([, required, values, sends]) =>
    Effect.gen(function* () {
      const Custom = yield* classOf("Custom", required)
      const api = yield* sent(workflowOf({ 1: { type: "Custom", values } }), { Custom })
      assert.deepStrictEqual(api["1"], sends)
    })
  )
})

// What row `index` of LoadLoraModel's loras sends.
const row = (index: number, name: unknown, strength: number, enabled: boolean): Inputs => ({
  [`loras.${index}.lora_name`]: name,
  [`loras.${index}.strength`]: strength,
  [`loras.${index}.enabled`]: enabled
})

// LoadLoraModel, as ComfyUI 0.46.4 declares it. The editor saves the number of
// rows, which it never sends, then the fields of each.
describe("A DynamicGroup", () => {
  const loras = [
    "COMFY_DYNAMICGROUP_V3",
    {
      template: {
        required: {
          lora_name: ["COMBO", { multiselect: false, options: ["a.safetensors"] }],
          strength: ["FLOAT", { default: 1, min: -100, max: 100, step: 0.01 }],
          enabled: ["BOOLEAN", { default: true }]
        }
      },
      min: 1,
      max: 20,
      group_name: "LoRA"
    }
  ]
  it.effect.each<readonly [saved: string, node: Omit<Node, "type">, sends: Inputs]>([
    [
      "as many as it has",
      { values: [2, "a.safetensors", 0.5, true, "b.safetensors", 1, false] },
      { ...row(0, "a.safetensors", 0.5, true), ...row(1, "b.safetensors", 1, false) }
    ],
    [
      "at least `min`, where a field without a value starts at its default",
      { values: [0, "a.safetensors"] },
      row(0, "a.safetensors", 1, true)
    ],
    [
      "with the link into a field",
      {
        inputs: { model: socket("MODEL"), "loras.0.lora_name": widget("COMBO", [4, 0]) },
        values: [1, "a.safetensors", 0.75, true]
      },
      row(0, ["4", 0], 0.75, true)
    ],
    [
      "from values saved by name",
      { values: { loras: 1, ...row(0, "c.safetensors", 2, false) } },
      row(0, "c.safetensors", 2, false)
    ]
  ])("sends its rows, each under its number: %s", ([, node, sends]) =>
    Effect.gen(function* () {
      const specs = {
        LoadLoraModel: yield* classOf("LoadLoraModel", { model: ["MODEL", {}], loras }),
        Name: yield* classOf("Name", {}, { output: ["COMBO"] })
      }
      const api = yield* sent(workflowOf({ 1: { type: "LoadLoraModel", ...node }, 4: { type: "Name" } }), specs)
      assert.deepStrictEqual(api["1"], sends)
    })
  )

  it.effect("starts with as many rows as it must have", () =>
    Effect.gen(function* () {
      const specs = { LoadLoraModel: yield* classOf("LoadLoraModel", { loras }) }
      assert.deepStrictEqual(yield* shown(workflowOf({ 1: { type: "LoadLoraModel" } }), specs), {
        "1": [
          ["loras", 1, null],
          ["loras.0.lora_name", "a.safetensors", null],
          ["loras.0.strength", 1, null],
          ["loras.0.enabled", true, null]
        ]
      })
    })
  )
})
