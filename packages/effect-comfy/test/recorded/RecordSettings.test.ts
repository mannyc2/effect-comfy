/**
 * The settings that a run record shows (`src/records/internal/settings.ts`)
 * against the choices each recorded ComfyUI ships.
 */
import { NodeServices } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Layer, Order, Predicate, Record, Result, String } from "effect"
import { isSetting } from "../../src/records/internal/settings.ts"
import { NodeSpec } from "../../src/workflow/index.ts"
import * as Recording from "./Recording.ts"
import { decode } from "./replay.ts"

// Names that are left out of the table: a list of things to look for in a
// picture tells what is in it.
const leftOut = ["class_name"]

const looksLikeFile = (choice: NodeSpec.Choice): boolean => /\.[A-Za-z][A-Za-z0-9]{1,11}$/.test(`${choice}`)

// An input, and those that its choices or a row of it add.
const withExpanded = (slot: NodeSpec.InputSlot): ReadonlyArray<NodeSpec.InputSlot> => {
  const values = NodeSpec.InputSpec.guards.DynamicCombo(slot.spec)
    ? Array.map(slot.spec.options, (option): unknown => option.key)
    : [1]
  const added = Array.flatMap(values, (value) => NodeSpec.expandedInputs(slot, value))
  return [slot, ...Array.flatMap(added, (input) => withExpanded(input))]
}

const choicesOf = ({ name, spec }: NodeSpec.InputSlot): ReadonlyArray<readonly [name: string, choice: string]> => {
  const choices = NodeSpec.InputSpec.guards.DynamicCombo(spec)
    ? Array.map(spec.options, (option): NodeSpec.Choice => option.key)
    : NodeSpec.InputSpec.guards.Combo(spec) &&
        spec.upload === undefined &&
        spec.remote === undefined &&
        spec.files !== true &&
        !Array.some(spec.options, (choice) => looksLikeFile(choice))
      ? spec.options
      : []
  return Array.map(
    Array.filter(choices, (choice) => Predicate.isString(choice)),
    (choice) => [name, choice] as const
  )
}

for (const version of Recording.recorded) {
  layer(Recording.layer(version).pipe(Layer.provideMerge(NodeServices.layer)))(`ComfyUI ${version} settings`, (it) => {
    it.effect("are all in the table of a run record", () =>
      Effect.gen(function* () {
        const recording = yield* Recording.Recording
        const objectInfo = yield* decode(NodeSpec.ObjectInfo, yield* recording.objectInfo)
        const own = Record.filter(
          NodeSpec.fromObjectInfo(objectInfo),
          ({ module }) => module === "nodes" || String.startsWith(module, "comfy_extras")
        )
        const slots = Array.flatMap(Record.values(own), ({ inputs }) =>
          Array.flatMap(inputs, (slot) => withExpanded(slot))
        )
        const texts = Array.filterMap(slots, ({ name, spec }) =>
          NodeSpec.InputSpec.guards.String(spec) ? Result.succeed(name) : Result.failVoid
        )
        const all = Array.flatMap(slots, (slot) => choicesOf(slot))
        assert.isAbove(all.length, 1_000)
        const missing = Array.filter(
          all,
          ([name, choice]) => !Array.contains([...leftOut, ...texts], name) && !isSetting(name, choice)
        )
        // Add these to the table, once they are read: a choice can be a text of its own.
        assert.deepStrictEqual(
          Array.sort(Array.dedupe(Array.map(missing, ([name, choice]) => `${name}: ${choice}`)), Order.String),
          []
        )
        // An input of the same name in another node takes any text.
        for (const name of [...leftOut, ...texts]) {
          assert.deepStrictEqual(
            Array.filter(all, ([other, choice]) => other === name && isSetting(name, choice)),
            []
          )
        }
      })
    )
  })
}
