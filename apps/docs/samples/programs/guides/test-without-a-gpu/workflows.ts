// @name workflows.test.ts
// @file object-info.json /data/files/object-info.json
// oxlint-disable effecttsgo/strict-effect-provide -- each test has a ComfyUI of its own
import { NodeServices } from "@effect/platform-node"
import { it } from "@effect/vitest"
import { Effect, FileSystem, Layer, Schema } from "effect"
import { ComfyPreflight } from "effect-comfy"
import { DryRun } from "effect-comfy/testing"
import { NodeSpec } from "effect-comfy/workflow"
import { picture } from "./workflow.ts"

const ObjectInfo = Schema.fromJsonString(NodeSpec.ObjectInfo)

/** A ComfyUI with the nodes and the models that ours has. */
const Ours = Layer.unwrap(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const text = yield* fs.readFileString("object-info.json")
    const objectInfo = yield* Schema.decodeEffect(ObjectInfo)(text)
    return DryRun.layer({ objectInfo })
  })
).pipe(Layer.provide(NodeServices.layer))

const { workflow } = picture({
  text: "hot air balloons over a meadow",
  width: 1536,
  height: 640
})

it.effect("has a workflow that our ComfyUI takes", () =>
  ComfyPreflight.checkOrFail(workflow).pipe(Effect.provide(Ours))
)
