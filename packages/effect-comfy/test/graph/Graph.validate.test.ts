/**
 * `Graph.validate` against the fixture classes, one problem at a time, and
 * against the classes `comfy codegen` writes for each recorded ComfyUI:
 * the prompts that ComfyUI ran pass, the ones it refused fail as it said,
 * and every gallery template, as the editor converts it, is reported in
 * `__snapshots__/validate-<version>.txt`.
 */
import { NodeServices } from "@effect/platform-node"
import { assert, describe, it, layer } from "@effect/vitest"
import { Array, Effect, Layer, Option, Order, Predicate, Record, Result, Schema, String } from "effect"
import { Graph, NodeCodegen } from "../../src/graph/index.ts"
import { ApiWorkflow, NodeSpec, Template } from "../../src/workflow/index.ts"
import * as Nodes from "../fixtures/nodes.ts"
import * as Recording from "../recorded/Recording.ts"

const Batch = Graph.node("BatchImagesNode", {
  inputs: { images: Graph.autogrow(Graph.link("IMAGE"), { names: { prefix: "image", max: 4 }, min: 2 }) },
  outputs: [["IMAGE", "IMAGE"]]
})

const SaveImageAdvanced = Graph.node("SaveImageAdvanced", {
  inputs: {
    images: Graph.link("IMAGE"),
    format: Graph.dynamicCombo({
      png: { compression: Graph.int({ default: 6, min: 0, max: 9 }) },
      exr: { bit_depth: Graph.combo(["16-bit", "32-bit"]) }
    })
  },
  outputs: []
})

const LoadLoras = Graph.node("LoadLoraModel", {
  inputs: {
    model: Graph.link("MODEL"),
    loras: Graph.dynamicGroup(
      { lora_name: Graph.file(), strength: Graph.optional(Graph.float({ default: 1, min: -10, max: 10 })) },
      { min: 1, max: 3 }
    )
  },
  outputs: [["MODEL", "MODEL"]]
})

const classes = { ...Nodes, Batch, SaveImageAdvanced, LoadLoras }

type Workflow = Readonly<Record<string, ApiWorkflow.ApiNode>>

const node = (classType: string, inputs: Readonly<Record<string, unknown>>): ApiWorkflow.ApiNode => ({
  class_type: classType,
  inputs
})

const txt2img: Workflow = {
  "1": node("CheckpointLoaderSimple", { ckpt_name: "v1-5-pruned-emaonly.safetensors" }),
  "2": node("CLIPTextEncode", { text: "a cat", clip: ["1", 1] }),
  "3": node("CLIPTextEncode", { text: "blurry", clip: ["1", 1] }),
  "4": node("EmptyLatentImage", { width: 512, height: 512, batch_size: 1 }),
  "5": node("KSampler", {
    model: ["1", 0],
    seed: 5,
    steps: 20,
    cfg: 8,
    sampler_name: "euler",
    scheduler: "normal",
    positive: ["2", 0],
    negative: ["3", 0],
    latent_image: ["4", 0],
    denoise: 1
  }),
  "6": node("VAEDecode", { samples: ["5", 0], vae: ["1", 2] }),
  "7": node("SaveImage", { images: ["6", 0], filename_prefix: "ComfyUI" })
}

// `txt2img` with `inputs` set on node `id`, or left out where `undefined`.
const changed = (id: string, inputs: Readonly<Record<string, unknown>>): Workflow =>
  Record.map(txt2img, (apiNode, key) =>
    key === id
      ? {
          ...apiNode,
          inputs: Record.filter({ ...apiNode.inputs, ...inputs }, (value) => Predicate.isNotUndefined(value))
        }
      : apiNode
  )

const validate = (workflow: Workflow) => Graph.validate(workflow, classes)

const tagsOf = (problems: ReadonlyArray<Graph.Problem>) => Array.map(problems, ({ _tag: tag }) => tag)

// `txt2img` with an upscale after its decode.
const scaledBy = (upscale_method: unknown): Workflow => ({
  ...txt2img,
  "8": node("ImageScaleBy", { image: ["6", 0], upscale_method, scale_by: 2 })
})

// A node whose inputs take one of two types, and any type.
const linked = (either: unknown, anything: unknown): Workflow => ({
  "1": node("LoadImage", { image: "cat.png" }),
  "2": node("ExampleDynamic", { either: ["1", 0], anything: ["1", 0] }),
  "3": node("ExampleDynamic", { either, anything })
})

const batched = (images: Readonly<Record<string, unknown>>): Workflow => ({
  "1": node("LoadImage", { image: "cat.png" }),
  "2": node("BatchImagesNode", images)
})

const saved = (inputs: Readonly<Record<string, unknown>>): Workflow => ({
  "1": node("LoadImage", { image: "cat.png" }),
  "2": node("SaveImageAdvanced", { images: ["1", 0], ...inputs })
})

const withLoras = (inputs: Readonly<Record<string, unknown>>): Workflow => ({
  "1": node("CheckpointLoaderSimple", { ckpt_name: "base.safetensors" }),
  "2": node("LoadLoraModel", { model: ["1", 0], ...inputs })
})

describe("Graph.validate", () => {
  it("finds nothing wrong with a workflow the builder makes from the same classes", () => {
    const workflow = Graph.build((graph) => {
      const checkpoint = graph.add(Nodes.CheckpointLoaderSimple, { ckpt_name: "any file at all.safetensors" })
      const positive = graph.add(Nodes.CLIPTextEncode, { text: "a cat", clip: checkpoint.CLIP })
      const negative = graph.add(Nodes.CLIPTextEncode, { text: "blurry", clip: checkpoint.CLIP })
      const latent = graph.add(Nodes.EmptyLatentImage, {})
      const loras = graph.add(LoadLoras, { model: checkpoint.MODEL, loras: [{ lora_name: "detail.safetensors" }] })
      const sampled = graph.add(Nodes.KSampler, { model: loras, seed: 1, positive, negative, latent_image: latent })
      const image = graph.add(Nodes.VAEDecode, { samples: sampled, vae: checkpoint.VAE })
      const photo = graph.add(Nodes.LoadImage, { image: "cat.png" })
      const batch = graph.add(Batch, { images: [image, photo.IMAGE] })
      graph.add(SaveImageAdvanced, { images: batch, format: { exr: { bit_depth: "32-bit" } } })
      graph.add(SaveImageAdvanced, { images: batch, format: "png" })
      graph.add(Nodes.ExampleDynamic, { either: photo.MASK, anything: latent, "values.a": 1 })
    })
    assert.deepStrictEqual(Graph.validate(workflow, classes), [])
  })

  it("takes the module comfy codegen writes, skipping its generatedFrom", () => {
    assert.deepStrictEqual(Graph.validate(txt2img, Nodes), [])
  })

  it("reports a class the node classes lack, with the classes nearest to it by name or title", () => {
    assert.deepStrictEqual(Graph.validate({ "1": node("KSamplr", {}), "2": node("LoadCheckpoint", {}) }, Nodes), [
      Graph.Problem.cases.UnknownNodeClass.make({ nodeId: "1", classType: "KSamplr", closest: ["KSampler"] }),
      Graph.Problem.cases.UnknownNodeClass.make({
        nodeId: "2",
        classType: "LoadCheckpoint",
        closest: ["CheckpointLoaderSimple"]
      })
    ])
    assert.deepStrictEqual(validate({ "1": node("Nothing", {}) }), [
      Graph.Problem.cases.UnknownNodeClass.make({ nodeId: "1", classType: "Nothing", closest: [] })
    ])
  })

  it("reports a required input missing, a default notwithstanding, and not an optional one", () => {
    assert.deepStrictEqual(validate(changed("5", { denoise: undefined, steps: undefined })), [
      Graph.Problem.cases.MissingInput.make({ nodeId: "5", classType: "KSampler", input: "steps" }),
      Graph.Problem.cases.MissingInput.make({ nodeId: "5", classType: "KSampler", input: "denoise" })
    ])
    assert.deepStrictEqual(
      validate({ ...txt2img, "8": node("ImageScaleBy", { image: ["6", 0], upscale_method: "area", scale_by: 2 }) }),
      []
    )
  })

  it("reports a value of the wrong kind for each kind of value input", () => {
    const workflow: Workflow = {
      ...txt2img,
      "8": node("ImageScaleBy", { image: ["6", 0], upscale_method: { pick: "area" }, scale_by: "2", sharpen: "yes" })
    }
    assert.deepStrictEqual(validate({ ...workflow, "2": node("CLIPTextEncode", { text: 5, clip: ["1", 1] }) }), [
      Graph.Problem.cases.WrongKind.make({
        nodeId: "2",
        classType: "CLIPTextEncode",
        input: "text",
        type: "STRING",
        value: 5
      }),
      Graph.Problem.cases.WrongKind.make({
        nodeId: "8",
        classType: "ImageScaleBy",
        input: "upscale_method",
        type: "COMBO",
        value: { pick: "area" }
      }),
      Graph.Problem.cases.WrongKind.make({
        nodeId: "8",
        classType: "ImageScaleBy",
        input: "scale_by",
        type: "FLOAT",
        value: "2"
      }),
      Graph.Problem.cases.WrongKind.make({
        nodeId: "8",
        classType: "ImageScaleBy",
        input: "sharpen",
        type: "BOOLEAN",
        value: "yes"
      })
    ])
    assert.deepStrictEqual(validate(changed("5", { steps: "20" })), [
      Graph.Problem.cases.WrongKind.make({
        nodeId: "5",
        classType: "KSampler",
        input: "steps",
        type: "INT",
        value: "20"
      })
    ])
  })

  it("reports a fraction for an integer, and a number past either bound", () => {
    assert.deepStrictEqual(validate(changed("5", { steps: 2.5, denoise: 1.5 })), [
      Graph.Problem.cases.NotInteger.make({ nodeId: "5", classType: "KSampler", input: "steps", value: 2.5 }),
      Graph.Problem.cases.AboveMax.make({ nodeId: "5", classType: "KSampler", input: "denoise", value: 1.5, max: 1 })
    ])
    assert.deepStrictEqual(validate(changed("4", { width: 8 })), [
      Graph.Problem.cases.BelowMin.make({
        nodeId: "4",
        classType: "EmptyLatentImage",
        input: "width",
        value: 8,
        min: 16
      })
    ])
  })

  it("reports a value not among a combo's choices, with the nearest or all of them", () => {
    assert.deepStrictEqual(validate(changed("5", { sampler_name: "eulr", scheduler: "linear" })), [
      Graph.Problem.cases.UnknownChoice.make({
        nodeId: "5",
        classType: "KSampler",
        input: "sampler_name",
        value: "eulr",
        choices: Template.Choices.cases.Closest.make({ choices: ["euler"] })
      }),
      Graph.Problem.cases.UnknownChoice.make({
        nodeId: "5",
        classType: "KSampler",
        input: "scheduler",
        value: "linear",
        choices: Template.Choices.cases.All.make({ choices: ["normal", "karras"] })
      })
    ])
  })

  it("takes any file for a file input, and unwraps a value sent as __value__", () => {
    assert.deepStrictEqual(validate(changed("1", { ckpt_name: "whatever.ckpt" })), [])
    assert.deepStrictEqual(validate(scaledBy({ __value__: "area" })), [])
    // Whether a combo takes several choices is not in the classes, so a list of
    // its choices passes, and each other one is reported.
    assert.deepStrictEqual(validate(scaledBy({ __value__: ["area", "bilinear"] })), [])
    assert.deepStrictEqual(tagsOf(validate(scaledBy({ __value__: ["area", "cubic"] }))), ["UnknownChoice"])
  })

  it("does not check a value given to an input that takes links, as ComfyUI does not", () => {
    assert.deepStrictEqual(validate(changed("6", { vae: "#ff0000" })), [])
  })

  it("reports a list that is no link, a link to a node or an output that is not there, and one of another type", () => {
    assert.deepStrictEqual(validate(changed("6", { samples: ["5"], vae: ["1", "2"] })), [
      Graph.Problem.cases.MalformedLink.make({ nodeId: "6", classType: "VAEDecode", input: "samples" }),
      Graph.Problem.cases.MalformedLink.make({ nodeId: "6", classType: "VAEDecode", input: "vae" })
    ])
    assert.deepStrictEqual(validate(changed("7", { images: ["99", 0] })), [
      Graph.Problem.cases.MissingSource.make({ nodeId: "7", classType: "SaveImage", input: "images", source: "99" })
    ])
    assert.deepStrictEqual(validate(changed("7", { images: ["6", 1] })), [
      Graph.Problem.cases.MissingOutput.make({
        nodeId: "7",
        classType: "SaveImage",
        input: "images",
        source: "6",
        sourceClass: "VAEDecode",
        slot: 1,
        outputs: 1
      })
    ])
    assert.deepStrictEqual(validate(changed("5", { model: ["1", 1], steps: ["1", 0] })), [
      Graph.Problem.cases.TypeMismatch.make({
        nodeId: "5",
        classType: "KSampler",
        input: "model",
        source: "1",
        sourceClass: "CheckpointLoaderSimple",
        slot: 1,
        received: "CLIP",
        expected: "MODEL"
      }),
      Graph.Problem.cases.TypeMismatch.make({
        nodeId: "5",
        classType: "KSampler",
        input: "steps",
        source: "1",
        sourceClass: "CheckpointLoaderSimple",
        slot: 0,
        received: "MODEL",
        expected: "INT"
      })
    ])
  })

  it("matches link types as ComfyUI does: one of several, and * either way", () => {
    assert.deepStrictEqual(validate(linked(["1", 0], ["1", 1])), [])
    assert.deepStrictEqual(validate(linked(["1", 1], ["2", 0])), [])
    assert.deepStrictEqual(validate(linked(["2", 0], ["1", 0])), [
      Graph.Problem.cases.TypeMismatch.make({
        nodeId: "3",
        classType: "ExampleDynamic",
        input: "either",
        source: "2",
        sourceClass: "ExampleDynamic",
        slot: 0,
        received: "COMBO",
        expected: "IMAGE,MASK"
      })
    ])
  })

  it("does not check a link from a node whose class is unknown, which is reported itself", () => {
    assert.deepStrictEqual(validate({ ...txt2img, "1": node("Mystery", {}) }), [
      Graph.Problem.cases.UnknownNodeClass.make({ nodeId: "1", classType: "Mystery", closest: [] })
    ])
  })

  it("reports nodes that feed each other in a loop", () => {
    assert.deepStrictEqual(
      validate({
        "1": node("ImageScaleBy", { image: ["2", 0], upscale_method: "area", scale_by: 2 }),
        "2": node("ImageScaleBy", { image: ["1", 0], upscale_method: "area", scale_by: 2 }),
        "3": node("ImageScaleBy", { image: ["3", 0], upscale_method: "area", scale_by: 2 })
      }),
      [Graph.Problem.cases.Loop.make({ nodes: ["1", "2"] }), Graph.Problem.cases.Loop.make({ nodes: ["3"] })]
    )
  })

  it("reports an Autogrow given fewer copies than its template requires, and checks each copy", () => {
    assert.deepStrictEqual(validate(batched({ "images.image0": ["1", 0], "images.image1": ["1", 0] })), [])
    assert.deepStrictEqual(validate(batched({ "images.image1": ["1", 0], "images.image3": ["1", 1] })), [
      Graph.Problem.cases.TooFewCopies.make({
        nodeId: "2",
        classType: "BatchImagesNode",
        input: "images",
        min: 2,
        missing: ["images.image0"]
      }),
      Graph.Problem.cases.TypeMismatch.make({
        nodeId: "2",
        classType: "BatchImagesNode",
        input: "images.image3",
        source: "1",
        sourceClass: "LoadImage",
        slot: 1,
        received: "MASK",
        expected: "IMAGE"
      })
    ])
  })

  it("checks a DynamicCombo's option and the inputs it adds", () => {
    assert.deepStrictEqual(validate(saved({ format: "png", "format.compression": 6 })), [])
    assert.deepStrictEqual(validate(saved({ format: "png", "format.compression": 12 })), [
      Graph.Problem.cases.AboveMax.make({
        nodeId: "2",
        classType: "SaveImageAdvanced",
        input: "format.compression",
        value: 12,
        max: 9
      })
    ])
    assert.deepStrictEqual(validate(saved({ format: "exr" })), [
      Graph.Problem.cases.MissingInput.make({ nodeId: "2", classType: "SaveImageAdvanced", input: "format.bit_depth" })
    ])
    assert.deepStrictEqual(validate(saved({ format: "gif", "format.compression": 6 })), [
      Graph.Problem.cases.UnknownOption.make({
        nodeId: "2",
        classType: "SaveImageAdvanced",
        input: "format",
        value: "gif",
        choices: Template.Choices.cases.All.make({ choices: ["png", "exr"] })
      })
    ])
    assert.deepStrictEqual(validate(saved({ format: ["1", 0] })), [
      Graph.Problem.cases.WrongKind.make({
        nodeId: "2",
        classType: "SaveImageAdvanced",
        input: "format",
        type: "COMFY_DYNAMICCOMBO_V3",
        value: ["1", 0]
      })
    ])
    assert.deepStrictEqual(validate(saved({})), [
      Graph.Problem.cases.MissingInput.make({ nodeId: "2", classType: "SaveImageAdvanced", input: "format" })
    ])
  })

  it("reports a DynamicGroup with too few rows, a row past its last, a name that is no row's field, and checks each row", () => {
    const at = { nodeId: "2", classType: "LoadLoraModel" }
    assert.deepStrictEqual(validate(withLoras({ "loras.0.lora_name": "a.safetensors", "loras.2.strength": 0.5 })), [
      Graph.Problem.cases.MissingInput.make({ ...at, input: "loras.2.lora_name" })
    ])
    assert.deepStrictEqual(validate(withLoras({})), [
      Graph.Problem.cases.TooFewRows.make({ ...at, input: "loras", rows: 0, min: 1 })
    ])
    assert.deepStrictEqual(
      validate(
        withLoras({ "loras.0.lora_name": "a.safetensors", "loras.3.lora_name": "b.safetensors", "loras.5.strength": 1 })
      ),
      [Graph.Problem.cases.TooManyRows.make({ ...at, input: "loras", row: 5, max: 3 })]
    )
    assert.deepStrictEqual(
      validate(
        withLoras({ "loras.0.lora_name": "a.safetensors", "loras.0.strenght": 1, "loras.01.strength": 1, "loras.x": 1 })
      ),
      [
        Graph.Problem.cases.UnknownRowInput.make({
          ...at,
          input: "loras.0.strenght",
          group: "loras",
          fields: ["lora_name", "strength"]
        }),
        Graph.Problem.cases.UnknownRowInput.make({
          ...at,
          input: "loras.01.strength",
          group: "loras",
          fields: ["lora_name", "strength"]
        }),
        Graph.Problem.cases.UnknownRowInput.make({
          ...at,
          input: "loras.x",
          group: "loras",
          fields: ["lora_name", "strength"]
        })
      ]
    )
    assert.deepStrictEqual(validate(withLoras({ "loras.0.lora_name": "a.safetensors", "loras.0.strength": 20 })), [
      Graph.Problem.cases.AboveMax.make({ ...at, input: "loras.0.strength", value: 20, max: 10 })
    ])
  })

  it("takes no value left undefined for an Autogrow's copy or a group's row", () => {
    const Grown = Graph.node("Batch", {
      inputs: {
        images: Graph.autogrow(Graph.link("IMAGE"), { names: ["a", "b"], min: 1 }),
        loras: Graph.dynamicGroup({ strength: Graph.float() }, { min: 1 })
      },
      outputs: []
    })
    const inputs = { "images.a": undefined, "loras.0.strength": undefined, "loras.x": undefined }
    const at = { nodeId: "1", classType: "Batch" }
    assert.deepStrictEqual(Graph.validate({ "1": { class_type: "Batch", inputs } }, { Batch: Grown }), [
      Graph.Problem.cases.TooFewCopies.make({ ...at, input: "images", min: 1, missing: ["images.a"] }),
      Graph.Problem.cases.TooFewRows.make({ ...at, input: "loras", rows: 0, min: 1 })
    ])
  })

  it("takes any link or value for an input that could not be read, and a link's type for a link of text", () => {
    const Odd = Graph.node("Odd", {
      inputs: { weird: Graph.opaque("WEIRD"), number: Graph.opaque("INT"), text: Graph.link("STRING") },
      outputs: [["IMAGE", "IMAGE"]]
    })
    const odd = (inputs: Readonly<Record<string, unknown>>) =>
      Graph.validate({ "1": { class_type: "Odd", inputs }, "2": { class_type: "Odd", inputs } }, { Odd })
    const problems = odd({ weird: ["3", 0], number: "seven", text: 5 })
    // No node 3, whatever the input takes; the values pass.
    assert.deepStrictEqual(
      problems,
      Array.map(["1", "2"], (id) =>
        Graph.Problem.cases.MissingSource.make({ nodeId: id, classType: "Odd", input: "weird", source: "3" })
      )
    )
    const fromImage = Graph.validate(
      {
        "1": { class_type: "LoadImage", inputs: { image: "cat.png" } },
        "2": { class_type: "Odd", inputs: { weird: ["1", 0], number: ["1", 0], text: ["1", 0] } }
      },
      { Odd, LoadImage: Nodes.LoadImage }
    )
    assert.deepStrictEqual(fromImage, [
      Graph.Problem.cases.TypeMismatch.make({
        nodeId: "2",
        classType: "Odd",
        input: "text",
        source: "1",
        sourceClass: "LoadImage",
        slot: 0,
        received: "IMAGE",
        expected: "STRING"
      })
    ])
  })

  it("describes each problem and what to do about it", () => {
    const described = Array.map(validate(changed("5", { sampler_name: "eulr", model: ["1", 1] })), (problem) =>
      Graph.describeProblem(problem)
    )
    assert.deepStrictEqual(described, [
      "Node 5 (KSampler)'s model takes MODEL, but is linked to output 1 of node 1 (CheckpointLoaderSimple), which gives CLIP. Link it to an output of a type it takes.",
      `Node 5 (KSampler)'s sampler_name is "eulr", which is not one of its choices. Did you mean "euler"?`
    ])
    assert.strictEqual(
      Graph.describeProblem(
        Graph.Problem.cases.UnknownNodeClass.make({ nodeId: "1", classType: "Nothing", closest: [] })
      ),
      "Node 1 is a Nothing, a class the node classes it was checked against do not have. Generate the node classes again (comfy codegen) from a server that has it, or remove node 1."
    )
  })
})

// -----------------------------------------------------------------------------
// Against recorded ComfyUIs
// -----------------------------------------------------------------------------

const importFrom = new URL("../../src/graph/index.ts", import.meta.url).href

// What `Graph.node` made: the module's classes, which it gives as plain objects.
const GeneratedClass = Schema.declare(
  (value: unknown): value is Graph.Node =>
    Predicate.hasProperty(value, "classType") &&
    Predicate.hasProperty(value, "inputs") &&
    Predicate.hasProperty(value, "outputs")
)

const isGeneratedClass = Schema.is(GeneratedClass)

const decodeModule = Schema.decodeUnknownEffect(Schema.Record(Schema.String, Schema.Unknown))

// The module `comfy codegen` writes for a recording's classes, loaded as Node
// loads it, and its classes.
const generatedClasses = Effect.fnUntraced(function* (recording: Recording.Recording["Service"]) {
  const objectInfo = yield* Schema.decodeUnknownEffect(NodeSpec.ObjectInfo)(yield* recording.objectInfo)
  const { source } = NodeCodegen.generate(NodeSpec.fromObjectInfo(objectInfo), { importFrom })
  const module = yield* Effect.flatMap(
    Effect.promise(
      (): Promise<unknown> => import(/* @vite-ignore */ `data:text/javascript,${encodeURIComponent(source)}`)
    ),
    (loaded) => decodeModule(loaded)
  )
  return Record.filterMap(module, (value) => (isGeneratedClass(value) ? Result.succeed(value) : Result.failVoid))
})

const decodeWorkflow = Schema.decodeUnknownResult(Schema.Record(Schema.String, ApiWorkflow.ApiNode))

const Rejected = Schema.Struct({ prompt: Schema.Record(Schema.String, ApiWorkflow.ApiNode) })

// The prompt a recorded exchange POSTed.
const promptOf = (recording: Recording.Recording["Service"], name: string) =>
  Effect.gen(function* () {
    const { body } = Option.getOrElse(
      Array.findFirst(recording.http, (exchange) => exchange.name === name),
      () => assert.fail(`no exchange ${name}`)
    ).request
    const sent = body !== undefined && Recording.Body.guards.Json(body) ? body.value : undefined
    return (yield* Schema.decodeUnknownEffect(Rejected)(sent)).prompt
  })

// A problem as one line of the report: its tag and where, then its text.
const reported = (template: string, problem: Graph.Problem): string => {
  const { _tag: tag } = problem
  return `${template}: ${tag}: ${Graph.describeProblem(problem)}`
}

for (const version of Recording.recorded) {
  layer(Recording.layer(version).pipe(Layer.provideMerge(NodeServices.layer)))(
    `Graph.validate with ComfyUI ${version}'s classes`,
    (recorded) => {
      recorded.effect("finds nothing wrong with the prompts ComfyUI ran", () =>
        Effect.gen(function* () {
          const recording = yield* Recording.Recording
          const nodes = yield* generatedClasses(recording)
          for (const scenario of recording.manifest.scenarios) {
            const transcript = yield* recording.transcript(scenario)
            for (const [id, prompt] of Record.toEntries(transcript.prompts)) {
              const workflow = yield* Schema.decodeUnknownEffect(Rejected.fields.prompt)(prompt)
              assert.deepStrictEqual(Graph.validate(workflow, nodes), [], `${scenario} ${id}`)
            }
          }
        })
      )

      recorded.effect("finds what ComfyUI refused in the prompts it refused", () =>
        Effect.gen(function* () {
          const recording = yield* Recording.Recording
          const nodes = yield* generatedClasses(recording)
          assert.deepStrictEqual(
            tagsOf(Graph.validate(yield* promptOf(recording, "reject an unknown node class"), nodes)),
            ["UnknownNodeClass"]
          )
          assert.deepStrictEqual(Graph.validate(yield* promptOf(recording, "reject a required input missing"), nodes), [
            Graph.Problem.cases.MissingInput.make({ nodeId: "1", classType: "SaveImage", input: "images" })
          ])
          assert.deepStrictEqual(
            Graph.validate(yield* promptOf(recording, "reject a link to a node that is not there"), nodes),
            [
              Graph.Problem.cases.MissingSource.make({
                nodeId: "1",
                classType: "SaveImage",
                input: "images",
                source: "99"
              })
            ]
          )
          // ComfyUI refused width and method; it does not check the
          // DynamicCombo's option, which it expands only when it finds it.
          assert.deepStrictEqual(
            Graph.validate(yield* promptOf(recording, "reject values out of range or not among the choices"), nodes),
            [
              Graph.Problem.cases.BelowMin.make({
                nodeId: "1",
                classType: "EmptyImage",
                input: "width",
                value: 0,
                min: 1
              }),
              Graph.Problem.cases.UnknownChoice.make({
                nodeId: "3",
                classType: "ColorTransfer",
                input: "method",
                value: "nope",
                choices: Template.Choices.cases.All.make({ choices: Recording.colorTransferMethods(version) })
              }),
              Graph.Problem.cases.UnknownOption.make({
                nodeId: "3",
                classType: "ColorTransfer",
                input: "source_stats",
                value: "nope",
                choices: Template.Choices.cases.All.make({ choices: ["per_frame", "uniform", "target_frame"] })
              })
            ]
          )
        })
      )

      // The gallery's templates were made for servers with models, a GPU and
      // the editor's widgets in step, so the report holds what this server
      // or the classes cannot take:
      // - a choice of this server's that lists none of its files: the
      //   approximations `VAELoader` lists besides the files in `vae`, and
      //   the attention backends a CPU has;
      // - a link of an input's other type to one the editor draws as one
      //   widget (`FLOAT,INT` as `FLOAT`), which `comfy codegen` writes as
      //   that widget's type, as `LTXVEmptyLatentAudio`'s `frame_rate`;
      // - a node no output node reads from, which ComfyUI never checks;
      // - a widget's value given to the one after it (`randomize`, the mode
      //   of a seed's control widget, as a boolean), as the editor does when
      //   a template's widgets are out of step with the class.
      recorded.effect(
        "reports on every gallery template as the editor converts it",
        ({ expect }) =>
          Effect.gen(function* () {
            const recording = yield* Recording.Recording
            const nodes = yield* generatedClasses(recording)
            const templates = yield* recording.templates
            const lines = Array.flatMap(templates, (template) => {
              if (!("output" in template.editor)) {
                return []
              }
              return Result.match(decodeWorkflow(template.editor.output), {
                // An entry the editor wrote without a class (`api_luma_photon_i2i`
                // names a class this server lacks), which ComfyUI refuses first.
                onFailure: () => [`${template.name}: not an API workflow`],
                onSuccess: (workflow) =>
                  Array.map(Graph.validate(workflow, nodes), (problem) => reported(template.name, problem))
              })
            })
            const report = Array.join(
              [
                `ComfyUI ${version}: ${templates.length} templates, ${Array.dedupe(Array.map(lines, (line) => String.split(line, ":")[0])).length} with problems`,
                "",
                ...Array.sort(lines, Order.String),
                ""
              ],
              "\n"
            )
            yield* Effect.promise(() => expect(report).toMatchFileSnapshot(`./__snapshots__/validate-${version}.txt`))
          }),
        { timeout: 120_000 }
      )
    }
  )
}
