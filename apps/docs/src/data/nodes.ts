/** ComfyUI's node classes, for a workflow that someone opens here. They load when they are first asked for. */
import { Array, Cache, Duration, Effect, Exit, Layer, Option, Record } from "effect"
import { NodeSpec } from "effect-comfy/workflow"
import { NodeSpecs } from "../export/Specs.ts"
import { reader } from "./Pages.ts"

export const nodeSpecsLayer = Layer.effect(
  NodeSpecs,
  Effect.gen(function* () {
    const read = yield* reader(NodeSpec.ObjectInfo)
    // Those that did not load are asked for again with the next workflow.
    const all = yield* Cache.makeWith(
      (name: string) => Effect.map(read(name), (definitions) => NodeSpec.fromObjectInfo(definitions)),
      { capacity: 1, timeToLive: (exit) => (Exit.isSuccess(exit) ? Duration.infinity : Duration.zero) }
    )
    // A workflow can be drawn without them, from what it says of its nodes.
    const known = Effect.orElseSucceed(Cache.get(all, "nodes"), (): ReturnType<typeof NodeSpec.fromObjectInfo> => ({}))
    return NodeSpecs.of({
      specsFor: (classTypes) =>
        Effect.map(known, (specs) =>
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
