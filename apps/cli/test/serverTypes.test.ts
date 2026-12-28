import { assert, layer } from "@effect/vitest"
import { Array, Effect, Equal, Layer } from "effect"
import { ComfyClient, ComfyError, ComfySchema } from "effect-comfy"
import { FakeComfy, Samples } from "effect-comfy/testing"
import { EditorWorkflow } from "effect-comfy/workflow"
import * as ServerTypes from "../src/internal/serverTypes.ts"

// Saves a workflow on the fake.
const save = Effect.fnUntraced(function* (path: string, workflow: unknown = Samples.txt2imgEditor) {
  const comfy = yield* ComfyClient.ComfyClient
  yield* comfy("SaveWorkflow", {
    path: ComfySchema.WorkflowPath.make(path),
    workflow: yield* EditorWorkflow.decode(workflow)
  })
})

const saysWhy = (source: string, reason: string) =>
  assert.include(source, `so it takes any:\n     * ${reason}\n     */\n    "txt2img.json": Record<string, unknown>`)

const answered = (status: number) =>
  new ComfyError.ComfyRequestError({
    reason: new ComfyError.ErrorStatus({ status, message: `answered ${status}` })
  })

const txt2img = ComfySchema.TemplateSource.cases.Saved.make({ path: ComfySchema.WorkflowPath.make("txt2img.json") })

// The fake, but failing with `error` when it is asked about `txt2img.json`.
const layerFailing = (error: ComfyError.ComfyRequestError) =>
  ComfyClient.layerReplacing((comfy) => ({
    DescribeTemplate: (payload) =>
      Equal.equals(payload.source, txt2img) ? Effect.fail(error) : comfy("DescribeTemplate", payload)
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

  it.effect("says why it does not know a workflow's inputs, but not what is saved in it, which can be a prompt", () =>
    Effect.gen(function* () {
      const editor = yield* EditorWorkflow.decode(Samples.txt2imgEditor)
      const nodes = Array.map(editor.nodes, (node) =>
        node.type === "CheckpointLoaderSimple"
          ? { ...node, widgets_values: ["a prompt that an update moved here"] }
          : node
      )
      yield* save("shifted.json", { ...editor, nodes })
      const source = yield* ServerTypes.declarations
      assert.match(
        source,
        /inputs are not known[^/]*4\.ckpt_name holds a value[^/.]*\.\s+\*\/\n {4}"shifted\.json": Record<string, unknown>/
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

layer(layerFailing(answered(500)))("ServerTypes, where ComfyUI fails each time it is asked about a workflow", (it) => {
  it.effect("lacks the inputs of that one, and has the others", () =>
    Effect.gen(function* () {
      const source = yield* ServerTypes.declarations
      saysWhy(source, "answered 500")
      assert.include(source, '"api/upscale.json": {')
    })
  )
})

const unreadable = new ComfyError.ComfyRequestError({
  reason: new ComfyError.InvalidAnswer({
    status: 200,
    message: 'Expected a workflow, got "a prompt that was in the file"'
  })
})

layer(layerFailing(unreadable))("ServerTypes, where a workflow's file holds something else", (it) => {
  it.effect("says so without a word of what is in it", () =>
    Effect.gen(function* () {
      saysWhy(
        yield* ServerTypes.declarations,
        "The answer about it could not be read. The file may hold something else than a workflow."
      )
    })
  )
})

layer(layerFailing(answered(503)))("ServerTypes, where every ComfyUI of a host is busy", (it) => {
  it.effect("fails, and does not blame the workflow", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(ServerTypes.declarations)
      assert.strictEqual(error.message, "answered 503")
    })
  )
})

// A ComfyUI with one model, that lists `folders` too and answers with `error` when it is asked for one of these.
const layerWithFolders = (folders: ReadonlyArray<string>, error: ComfyError.ComfyRequestError) =>
  ComfyClient.layerReplacing((comfy) => ({
    ListModelFolders: () => Effect.succeed(["checkpoints", ...folders]),
    ListModels: (payload) =>
      Array.contains(folders, payload.folder) ? Effect.fail(error) : comfy("ListModels", payload)
  })).pipe(Layer.provide(FakeComfy.layerClientWith({ models: { checkpoints: ["fox.safetensors"] } })))

layer(layerWithFolders(["custom_nodes", "datasets"], answered(503)))(
  "ServerTypes, of the folders ComfyUI lists that hold no models",
  (it) => {
    it.effect("asks for no file in them, since ComfyUI would list every one", () =>
      Effect.gen(function* () {
        const { models } = yield* ServerTypes.contents
        assert.deepStrictEqual(models, [["fox.safetensors"]])
      })
    )
  }
)

layer(layerWithFolders(["loras"], answered(500)))("ServerTypes, where ComfyUI cannot read a model folder", (it) => {
  it.effect("counts it as empty, and has the others", () =>
    Effect.gen(function* () {
      const { models } = yield* ServerTypes.contents
      assert.deepStrictEqual(models, [["fox.safetensors"], []])
    })
  )
})

layer(layerWithFolders(["loras"], answered(503)))("ServerTypes, where a host is too busy to list a folder", (it) => {
  it.effect("fails, and does not count the folder as empty", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(ServerTypes.contents)
      assert.strictEqual(error.message, "answered 503")
    })
  )
})

const layerWithoutFeatures = ComfyClient.layerReplacing(() => ({
  GetFeatures: () => Effect.fail(answered(404))
})).pipe(Layer.provide(FakeComfy.layerClient))

layer(layerWithoutFeatures)("ServerTypes, of a ComfyUI from before it listed its features", (it) => {
  it.effect("knows what it has all the same", () =>
    Effect.gen(function* () {
      const { bootId, workflows } = yield* ServerTypes.contents
      assert.isUndefined(bootId)
      assert.lengthOf(workflows, 2)
    })
  )
})
