/**
 * `PoolAffinity.builtinLoaders` against the node classes of a clean ComfyUI.
 * Every input it names is a list of choices there. A clean ComfyUI has no
 * model downloaded, so the lists it leaves empty are the ones that name
 * files a user adds: each is one the table names, or one listed here as
 * naming something other than weights.
 */
import { NodeServices } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Layer, Option, Record, Result, Schema, String } from "effect"
import { PoolAffinity } from "../../src/pool/index.ts"
import { NodeSpec } from "../../src/workflow/index.ts"
import * as Recording from "./Recording.ts"

const version = "0.46.4"

// The choice lists a clean ComfyUI leaves empty that name no weights.
const notWeights: ReadonlyArray<string> = [
  // Saved conditioning and latents, a run's input data.
  "ConditioningLoader.conditioning_name",
  "LoadLatent.latent",
  // Files a run reads as its input, outputs of earlier runs included.
  "LoadAudio.audio",
  "LoadImageOutput.image",
  "LoadVideo.file",
  "GeminiInputFiles.file",
  "OpenAIInputFiles.file",
  "LoadTrainingDataset.folder_name",
  // Choices the user types in.
  "CustomCombo.choice"
]

// ComfyUI-GGUF's loaders, which a clean ComfyUI does not have.
const isGguf = (classType: string) => String.includes(classType, "GGUF")

// Every input of `spec` that takes a choice, a DynamicGroup's fields written
// as the loader table writes them (`loras.*.lora_name`), with its choices.
const combos = (spec: NodeSpec.NodeSpec): ReadonlyArray<readonly [input: string, choices: number]> =>
  Array.flatMap(spec.inputs, (slot) => {
    if (NodeSpec.InputSpec.guards.Combo(slot.spec)) {
      return [[slot.name, slot.spec.options.length] as const]
    }
    return Array.filterMap(NodeSpec.expandedInputs(slot, 1), (field) =>
      NodeSpec.InputSpec.guards.Combo(field.spec)
        ? Result.succeed([
            String.replace(field.name, `${slot.name}.0.`, `${slot.name}.*.`),
            field.spec.options.length
          ] as const)
        : Result.failVoid
    )
  })

layer(Recording.layer(version).pipe(Layer.provideMerge(NodeServices.layer)))(`ComfyUI ${version} loaders`, (it) => {
  it.effect("names inputs that take a choice of file, and every empty choice list that names weights", () =>
    Effect.gen(function* () {
      const recording = yield* Recording.Recording
      const specs = NodeSpec.fromObjectInfo(
        yield* Schema.decodeUnknownEffect(NodeSpec.ObjectInfo)(yield* recording.objectInfo)
      )
      const choices = Record.map(specs, (spec) => Record.fromEntries(combos(spec)))

      const named = Array.flatMap(Record.toEntries(PoolAffinity.builtinLoaders), ([classType, inputs]) =>
        Array.map(Record.keys(inputs), (input) => [classType, input] as const)
      )
      const missing = Array.filterMap(named, ([classType, input]) =>
        isGguf(classType) || Option.exists(Record.get(choices, classType), (inputs) => Record.has(inputs, input))
          ? Result.failVoid
          : Result.succeed(`${classType}.${input}`)
      )
      assert.deepStrictEqual(missing, [], "inputs the table names that ComfyUI has no choice list for")

      const empty = Array.flatMap(Record.toEntries(choices), ([classType, inputs]) =>
        Array.filterMap(Record.toEntries(inputs), ([input, count]) =>
          count === 0 ? Result.succeed(`${classType}.${input}`) : Result.failVoid
        )
      )
      assert.deepStrictEqual(
        Array.sort(
          Array.difference(empty, [
            ...Array.map(named, ([classType, input]) => `${classType}.${input}`),
            ...notWeights
          ]),
          String.Order
        ),
        [],
        "empty choice lists the table leaves out"
      )
    })
  )
})
