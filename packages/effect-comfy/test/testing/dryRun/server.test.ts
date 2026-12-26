/** The ComfyUI a dry run answers as: one described to it, or a server it read once. */
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Layer, Record } from "effect"
import { ComfyClient, ComfyError, ComfySchema } from "../../../src/index.ts"
import { DryRun, FakeComfy, Samples } from "../../../src/testing/index.ts"
import { EditorWorkflow } from "../../../src/workflow/index.ts"
import { node } from "../nodes.ts"
import { decodeObjectInfo, imagesOf, refusal, run, sampleDryRun } from "./workflows.ts"

layer(sampleDryRun)("A dry run told only of its classes and models", (it) => {
  const answers = Effect.gen(function* () {
    const comfy = yield* ComfyClient.ComfyClient
    return {
      embeddings: yield* comfy("ListEmbeddings"),
      replacements: yield* comfy("GetNodeReplacements"),
      workflows: yield* comfy("ListWorkflows"),
      templates: yield* comfy("ListTemplates")
    }
  })

  it.effect("names its embeddings without extensions, and has no workflows, templates or replacements", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* answers, {
        embeddings: ["moody", "mine/calm"],
        replacements: {},
        workflows: [],
        templates: []
      })
    })
  )

  it.effect("has no metadata of its models", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const model = { folder: "checkpoints", filename: "v1-5-pruned-emaonly.safetensors" }
      assert.instanceOf(yield* Effect.flip(comfy("GetModelMetadata", model)), ComfyError.ModelMetadataNotFound)
    })
  )
})

// Loaders, one of a class that ComfyUI does not have, and a DynamicCombo that an Autogrow copies.
const video = ["COMBO", { options: ["old.mp4"], video_upload: true }]
const blur = { key: "blur", inputs: { required: { radius: ["INT", { min: 1, max: 9 }] } } }
const part = ["COMFY_DYNAMICCOMBO_V3", { options: [blur] }]
const template = { input: { required: { part } }, prefix: "part", min: 1, max: 3 }

const classes = {
  LoadVideo: { input: { required: { file: video } }, output: ["VIDEO"] },
  MyLoader: { input: { required: { clip: video } }, output: ["VIDEO"] },
  SaveVideo: { input: { required: { video: ["VIDEO", {}] } }, output: [], output_node: true },
  Mix: { input: { required: { parts: ["COMFY_AUTOGROW_V3", { template }] } }, output: [], output_node: true }
}

const described = Layer.unwrap(
  Effect.map(
    Effect.orDie(decodeObjectInfo(Record.map(classes, (definition, name) => ({ name, ...definition })))),
    (objectInfo) =>
      DryRun.layer({
        objectInfo,
        models: { checkpoints: ["a.safetensors"] },
        modelMetadata: { checkpoints: { "a.safetensors": { "modelspec.title": "A" } } },
        features: { node_replacements: true },
        nodeReplacements: {
          OldLoadVideo: [
            {
              newClass: "LoadVideo",
              oldWidgets: [],
              inputs: [ComfySchema.InputMapping.cases.FromOld.make({ input: "file", oldInput: "video" })],
              outputs: []
            }
          ]
        }
      })
  )
)

const saving = (loader: ReturnType<typeof node>) => ({
  workflow: { "1": loader, "2": node("SaveVideo", { video: ["1", 0] }) }
})

const loading = (loader: string, input: string, file: string) => saving(node(loader, { [input]: file }))

layer(described, { buildPerTest: true })("A dry run of a server with classes of its own", (it) => {
  it.effect.each<readonly [loader: string, input: string, type: string, details: string]>([
    ["LoadVideo", "file", "custom_validation_failed", "file - Invalid video file: new.mp4"],
    ["MyLoader", "clip", "value_not_in_list", "clip: 'new.mp4' not in ['old.mp4']"]
  ])("lets %s load a file listed or uploaded, and no other", ([loader, input, type, details]) =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const [issue] = ComfyError.validationIssues(yield* refusal(loading(loader, input, "new.mp4")))
      assert.deepStrictEqual([issue?.type, issue?.details], [type, details])
      yield* comfy("UploadImage", { image: new Uint8Array([1]), filename: "new.mp4" })
      yield* Effect.forEach(["old.mp4", "new.mp4", "pasted/new.mp4"], (file) => run(loading(loader, input, file)))
    })
  )

  it.effect("checks an input that its classes make as the workflow is filled in", () =>
    Effect.gen(function* () {
      const workflow = { "1": node("Mix", { "parts.part0": "blur", "parts.part0.radius": 99 }) }
      const [issue] = ComfyError.validationIssues(yield* refusal({ workflow }))
      assert.deepStrictEqual(
        [issue?.type, issue?.extraInfo.inputConfig],
        ["value_bigger_than_max", ["INT", { min: 1, max: 9 }]]
      )
    })
  )

  it.effect("answers the metadata, flags and replacements it was given, and replaces the classes it renamed", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      assert.deepStrictEqual(
        [
          yield* comfy("GetModelMetadata", { folder: "checkpoints", filename: "a.safetensors" }),
          yield* comfy("GetFeatures"),
          Record.keys(yield* comfy("GetNodeReplacements"))
        ],
        [{ "modelspec.title": "A" }, { node_replacements: true }, ["OldLoadVideo"]]
      )
      yield* run(saving(node("OldLoadVideo", { video: "old.mp4" })))
    })
  )
})

const server = FakeComfy.layerClientWith({
  models: { checkpoints: ["mine.safetensors"], embeddings: ["mine.pt"] },
  features: { node_replacements: true, extension: { mine: 1 } },
  nodeReplacements: {
    Old: [
      { new_node_id: "New", old_node_id: "Old", old_widget_ids: ["a"], input_mapping: [{ new_id: "b", set_value: 1 }] }
    ]
  }
})

// Beside each answer of the server's, the dry run's.
layer(Layer.provideMerge(DryRun.layerFromClient, server), { buildPerTest: true })("A dry run of a server", (it) => {
  const mine = Effect.gen(function* () {
    const comfy = yield* ComfyClient.ComfyClient
    return {
      classes: yield* comfy("GetObjectInfo", {}),
      folders: yield* comfy("ListModelFolders"),
      checkpoints: yield* comfy("ListModels", { folder: "checkpoints" }),
      embeddings: yield* comfy("ListEmbeddings"),
      stats: yield* comfy("GetSystemStats"),
      features: yield* comfy("GetFeatures"),
      replacements: yield* comfy("GetNodeReplacements")
    }
  })

  it.effect("answers what the server says of itself, and runs nothing on it", () =>
    Effect.gen(function* () {
      const fake = yield* FakeComfy.Fake
      const real = yield* Effect.provide(mine, yield* Layer.build(server))
      assert.deepStrictEqual(yield* mine, real)
      assert.deepStrictEqual([real.checkpoints, real.embeddings], [["mine.safetensors"], ["mine"]])
      assert.deepStrictEqual(yield* imagesOf({ workflow: Samples.txt2img }), { "9": ["output/ComfyUI_00001_.png"] })
      assert.deepStrictEqual(yield* fake.submittedWorkflows, [])
    })
  )

  it.effect("has a workflow saved on the server only once the program saves it", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const path = ComfySchema.WorkflowPath.make("txt2img.json")
      const saved = { source: ComfySchema.TemplateSource.cases.Saved.make({ path }) }
      const missing = yield* Effect.flip(ComfySchema.outputsOf(comfy("RunTemplate", saved)))
      assert.instanceOf(missing, ComfyError.WorkflowNotFound)
      yield* comfy("SaveWorkflow", { path, workflow: yield* EditorWorkflow.decode(Samples.txt2imgEditor) })
      const outputs = yield* ComfySchema.outputsOf(comfy("RunTemplate", saved))
      assert.deepStrictEqual(
        Array.map(ComfySchema.imagesOf(outputs), ({ filename }) => filename),
        ["ComfyUI_00001_.png"]
      )
    })
  )
})
