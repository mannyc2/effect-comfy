import { assert, it } from "@effect/vitest"
import { Array, Predicate, Result } from "effect"
import { Graph } from "../../src/graph/index.ts"
import { ValueNotHeld } from "../../src/session/SessionError.ts"
import { assemble, Source } from "../../src/session/internal/assemble.ts"
import { Add, Loader, Sample, Save } from "./nodes.ts"

const run = (called: Graph.Called) => Source.Run({ call: called[Graph.CallTypeId] })
const nothingHeld = (output: Graph.Output): Source => {
  const { node } = output[Graph.OutputTypeId]
  return Predicate.isString(node) ? Source.Held({ value: node }) : Source.Run({ call: node })
}

// What the add-on reads: `effect-comfy-bridge`'s bridge/nodes.py and
// bridge/sessions.py have these names too.
it("writes a step as the add-on reads it", () => {
  const loader = Loader({ name: "a.safetensors" })
  const held = { [Graph.OutputTypeId]: { node: "earlier.0.0", slot: 0 } }
  const step = Result.getOrThrow(
    assemble(
      "s1",
      [
        { source: run(Sample({ model: loader.MODEL, seed: 7 })), slots: [0] },
        { source: run(Sample({ model: held, seed: 7 })), slots: [0] },
        { source: run(Save({ image: held })), slots: [] }
      ],
      (output) => nothingHeld(output)
    )
  )
  assert.deepStrictEqual(step.workflow, {
    // Nothing else in it is new to ComfyUI's cache, so it says so itself.
    "1": {
      class_type: "Loader",
      inputs: { name: "a.safetensors", effect_comfy_call: "s1:1" },
      _meta: { title: "Loader" }
    },
    "2": { class_type: "Sample", inputs: { model: ["1", 0], seed: 7 }, _meta: { title: "Sample" } },
    "3": { class_type: "Sample", inputs: { model: ["value-1", 0], seed: 7 }, _meta: { title: "Sample" } },
    "4": { class_type: "Save", inputs: { image: ["value-1", 0] }, _meta: { title: "Save" } },
    "value-1": {
      class_type: "EffectComfyValue",
      inputs: { step: "s1", value: "earlier.0.0" },
      _meta: { title: "Held value" }
    },
    "keep-1": {
      class_type: "EffectComfyKeep",
      inputs: { step: "s1", slot: "0.0", value: ["2", 0] },
      _meta: { title: "Hold value" }
    },
    "keep-2": {
      class_type: "EffectComfyKeep",
      inputs: { step: "s1", slot: "1.0", value: ["3", 0], before: ["keep-1", 0] },
      _meta: { title: "Hold value" }
    },
    step: {
      class_type: "EffectComfyStep",
      inputs: { step: "s1", kept: ["keep-2", 0] },
      _meta: { title: "End of step" }
    }
  })
  assert.deepStrictEqual(step.outputs, ["step", "4"])
  assert.deepStrictEqual(step.ids, ["2", "3", "4"])
})

it("tells equal nodes apart, and only those", () => {
  const model = { [Graph.OutputTypeId]: { node: "earlier.0.0", slot: 0 } }
  const equal = Array.makeBy(3, () => ({ source: run(Sample({ model })), slots: [0] }))
  const step = Result.getOrThrow(assemble("s1", equal, (output) => nothingHeld(output)))
  assert.deepStrictEqual(
    Array.map(["1", "2", "3"], (id) => step.workflow[id]?.inputs["effect_comfy_call"]),
    [undefined, "s1:2", "s1:3"]
  )
})

it("tells nodes apart that are equal to ComfyUI, which reads their inputs by name", () => {
  const model = { [Graph.OutputTypeId]: { node: "earlier.0.0", slot: 0 } }
  const nodes = [Graph.unchecked("Custom", { model, seed: 1 }), Graph.unchecked("Custom", { seed: 1, model })]
  const step = Result.getOrThrow(
    assemble(
      "s1",
      Array.map(nodes, (node) => ({ source: run(node), slots: [0] })),
      (output) => nothingHeld(output)
    )
  )
  assert.deepStrictEqual(
    Array.map(["1", "2"], (id) => step.workflow[id]?.inputs["effect_comfy_call"]),
    [undefined, "s1:2"]
  )
})

it("refuses a value it cannot use, wherever it is read", () => {
  const error = new ValueNotHeld({ reason: "Released" })
  const lost = { [Graph.OutputTypeId]: { node: "gone", slot: 0 } }
  const step = assemble("s1", [{ source: run(Add({ a: Add({ a: lost }) })), slots: [0] }], (output) =>
    output === lost ? Source.Refused({ error }) : nothingHeld(output)
  )
  assert.deepStrictEqual(step, Result.fail(error))
})

it("takes a chain of nodes longer than the call stack", () => {
  const last = Array.reduce(Array.range(1, 20_000), Add({ a: 1 }), (a) => Add({ a, b: 1 }))
  const step = Result.getOrThrow(assemble("s1", [{ source: run(last), slots: [0] }], (output) => nothingHeld(output)))
  assert.strictEqual(step.ids[0], "20001")
})
