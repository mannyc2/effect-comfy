import { assert, layer } from "@effect/vitest"
import { Array, Effect, Equal, Layer } from "effect"
import { ComfyClient, ComfyError, ComfySchema } from "effect-comfy"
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

const txt2img = ComfySchema.TemplateSource.cases.Saved.make({ path: ComfySchema.WorkflowPath.make("txt2img.json") })

// The fake, but answering with an error status when it is asked about `txt2img.json`.
const layerAnswering = (status: number) =>
  ComfyClient.layerReplacing((comfy) => ({
    DescribeTemplate: (payload) =>
      Equal.equals(payload.source, txt2img)
        ? Effect.fail(
            new ComfyError.ComfyRequestError({
              reason: new ComfyError.ErrorStatus({ status, message: `answered ${status}` })
            })
          )
        : comfy("DescribeTemplate", payload)
  })).pipe(Layer.provide(FakeComfy.layerClient))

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

  it.effect("says why ComfyUI cannot run a workflow, but not what is saved in it, which can be a prompt", () =>
    Effect.gen(function* () {
      yield* save("shifted.json", "a prompt that an update moved here")
      const source = yield* ServerTypes.declarations
      assert.match(
        source,
        /cannot run it as it is[^/]*4\.ckpt_name holds a value[^/]*\*\/\n {4}"shifted\.json": Record<string, unknown>/
      )
      assert.notInclude(source, "a prompt that")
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

layer(layerAnswering(500))("ServerTypes, where a node class fails each time ComfyUI is asked about it", (it) => {
  it.effect("lacks the inputs of the workflows that use it, and has the others", () =>
    Effect.gen(function* () {
      const source = yield* ServerTypes.declarations
      assert.match(source, /answered 500\n {5}\*\/\n {4}"txt2img\.json": Record<string, unknown>/)
      assert.include(source, '"api/upscale.json": {')
    })
  )
})

layer(layerAnswering(503))("ServerTypes, where every ComfyUI of a host is busy", (it) => {
  it.effect("fails, and does not blame the workflow", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(ServerTypes.declarations)
      assert.strictEqual(error.message, "answered 503")
    })
  )
})
