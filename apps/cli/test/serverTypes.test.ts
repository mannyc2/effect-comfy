import { assert, layer } from "@effect/vitest"
import { Array, Effect, Equal } from "effect"
import { ComfyClient, ComfySchema } from "effect-comfy"
import { FakeComfy, Samples } from "effect-comfy/testing"
import { EditorWorkflow } from "effect-comfy/workflow"
import * as ServerTypes from "../src/internal/serverTypes.ts"

// Saves a workflow on the fake, whose checkpoint loader takes `model`.
const save = Effect.fnUntraced(function* (path: string, model = "sd_xl_base_1.0.safetensors") {
  const comfy = yield* ComfyClient.ComfyClient
  const editor = yield* EditorWorkflow.decode(Samples.txt2imgEditor)
  const nodes = Array.map(editor.nodes, (node) =>
    node.type === "CheckpointLoaderSimple" ? { ...node, widgets_values: [model] } : node
  )
  yield* comfy("SaveWorkflow", { path: ComfySchema.WorkflowPath.make(path), workflow: { ...editor, nodes } })
})

layer(FakeComfy.layerClient)("ServerTypes", (it) => {
  it.effect("has the models, and the inputs of the workflows saved in either format", () =>
    Effect.gen(function* () {
      const source = yield* ServerTypes.declarations
      assert.include(source, 'declare module "effect-comfy/graph"')
      assert.include(source, "CheckpointLoaderSimple: {")
      assert.include(source, 'declare module "effect-comfy"')
      assert.include(source, '"txt2img.json": {')
      assert.include(source, '"KSampler.steps": number')
      assert.include(source, '"api/upscale.json": {')
    })
  )

  it.effect("says why ComfyUI cannot run a workflow, such as for a model it lacks", () =>
    Effect.gen(function* () {
      yield* save("lost.json", "gone.safetensors")
      const source = yield* ServerTypes.declarations
      assert.match(
        source,
        /cannot run it as it is[^/]*gone\.safetensors[^/]*\*\/\n {4}"lost\.json": Record<string, unknown>/
      )
    })
  )

  it.effect("has other contents once a workflow is saved, and the same ones until then", () =>
    Effect.gen(function* () {
      const before = yield* ServerTypes.contents
      assert.isTrue(Equal.equals(yield* ServerTypes.contents, before))
      yield* save("portraits/fox.json")
      assert.isFalse(Equal.equals(yield* ServerTypes.contents, before))
    })
  )
})

layer(FakeComfy.layerClientWith({ files: [] }))(
  "ServerTypes, where the picture a workflow was saved with is gone",
  (it) => {
    it.effect("has the workflow's inputs all the same, since a run can upload another", () =>
      Effect.gen(function* () {
        assert.include(yield* ServerTypes.declarations, '"Photo.image": string')
      })
    )
  }
)
