/**
 * The names by which `RunHistory` knows an output node before any run shows it
 * (`src/records/internal/results.ts`), against the nodes of each recorded ComfyUI.
 */
import { NodeServices } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Layer, Record } from "effect"
import { isNamedOutput } from "../../src/records/internal/results.ts"
import { NodeSpec } from "../../src/workflow/index.ts"
import * as Recording from "./Recording.ts"
import { decode } from "./replay.ts"

for (const version of Recording.recorded) {
  layer(Recording.layer(version).pipe(Layer.provideMerge(NodeServices.layer)))(`ComfyUI ${version} nodes`, (it) => {
    it.effect("that are called like outputs are outputs", () =>
      Effect.gen(function* () {
        const recording = yield* Recording.Recording
        const nodes = NodeSpec.fromObjectInfo(yield* decode(NodeSpec.ObjectInfo, yield* recording.objectInfo))
        const named = Array.filter(Record.toEntries(nodes), ([classType]) => isNamedOutput(classType))
        assert.isAbove(named.length, 30)
        assert.deepStrictEqual(
          Array.flatMap(named, ([classType, { outputNode }]) => (outputNode ? [] : [classType])),
          []
        )
      })
    )
  })
}
