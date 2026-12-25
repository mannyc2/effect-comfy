/** ComfyUI's node classes, for a workflow that someone opens here. They load when they are first asked for. */
import { Array, Effect, Layer, Option, Record } from "effect"
import { NodeSpec } from "effect-comfy/workflow"
import { NodeSpecs } from "../export/Specs.ts"
import { reader } from "./Pages.ts"

export const nodeSpecsLayer = Layer.effect(
  NodeSpecs,
  Effect.gen(function* () {
    const read = yield* reader(NodeSpec.ObjectInfo)
    const all = yield* Effect.cached(
      Effect.map(read("nodes"), (definitions) => NodeSpec.fromObjectInfo(definitions)).pipe(
        // A workflow can be drawn without them, from what it says of its nodes.
        Effect.orElseSucceed((): ReturnType<typeof NodeSpec.fromObjectInfo> => ({}))
      )
    )
    return NodeSpecs.of({
      specsFor: (classTypes) =>
        Effect.map(all, (specs) =>
          Record.fromEntries(
            Array.getSomes(
              Array.map(classTypes, (classType) =>
                Option.map(Record.get(specs, classType), (spec) => [classType, spec] as const)
              )
            )
          )
        )
    })
  })
)
