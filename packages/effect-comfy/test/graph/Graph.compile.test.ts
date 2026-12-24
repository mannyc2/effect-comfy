import { assert, describe, expectTypeOf, it } from "@effect/vitest"
import { Array, Option, Record, Result, Schema } from "effect"
import { Graph } from "../../src/graph/index.ts"
import { Samples } from "../../src/testing/index.ts"
import { ApiWorkflow } from "../../src/workflow/index.ts"
import * as Nodes from "../fixtures/nodes.ts"

// The default workflow, its loader's outputs taken by position.
const cat = () => {
  const [model, clip, vae] = Nodes.CheckpointLoaderSimple({ ckpt_name: "base.safetensors" })
  const sampled = Nodes.KSampler({
    model,
    seed: 7,
    positive: Nodes.CLIPTextEncode({ text: "a cat in a hat", clip }, "Positive"),
    negative: Nodes.CLIPTextEncode({ text: "blurry", clip }, "Negative"),
    latent_image: Nodes.EmptyLatentImage()
  })
  return Nodes.VAEDecode({ samples: sampled, vae })
}

const encodeJson = Schema.encodeOption(Schema.fromJsonString(Schema.Unknown))

const idsAndClasses = (workflow: Readonly<Record<string, ApiWorkflow.ApiNode>>) =>
  Array.map(Record.toEntries(workflow), ([id, node]) => [id, node.class_type])

const inputsOf = (workflow: Readonly<Record<string, ApiWorkflow.ApiNode>>) =>
  Array.map(Record.values(workflow), (node) => node.inputs)

describe("Graph.compile", () => {
  it("makes the workflow Graph.build makes of the same nodes, and gives the ids of the nodes given", () => {
    const { ids, workflow } = Graph.compile({ saved: Nodes.SaveImage({ images: cat() }) })
    assert.deepStrictEqual(
      workflow,
      Graph.build((graph) => {
        const checkpoint = graph.add(Nodes.CheckpointLoaderSimple, { ckpt_name: "base.safetensors" })
        // A node's sources come in the order of its class's inputs.
        const sampled = graph.add(Nodes.KSampler, {
          model: checkpoint.MODEL,
          seed: 7,
          positive: graph.add(
            Nodes.CLIPTextEncode,
            { text: "a cat in a hat", clip: checkpoint.CLIP },
            { title: "Positive" }
          ),
          negative: graph.add(Nodes.CLIPTextEncode, { text: "blurry", clip: checkpoint.CLIP }, { title: "Negative" }),
          latent_image: graph.add(Nodes.EmptyLatentImage, {})
        })
        graph.add(Nodes.SaveImage, { images: graph.add(Nodes.VAEDecode, { samples: sampled, vae: checkpoint.VAE }) })
      })
    )
    assert.deepStrictEqual(ids, { saved: "7" })
  })

  it("has a node read by several once, and leaves out one that no node given reads", () => {
    const image = cat()
    // Made and not given: nothing in the workflow reads it.
    Nodes.SaveImage({ images: image, filename_prefix: "forgotten" })
    const { ids, workflow } = Graph.compile({
      small: Nodes.SaveImage({ images: image, filename_prefix: "small" }),
      large: Nodes.SaveImage({ images: Nodes.ImageScaleBy({ image, scale_by: 2 }), filename_prefix: "large" })
    })
    assert.deepStrictEqual(idsAndClasses(workflow), [
      ["1", "CheckpointLoaderSimple"],
      ["2", "CLIPTextEncode"],
      ["3", "CLIPTextEncode"],
      ["4", "EmptyLatentImage"],
      ["5", "KSampler"],
      ["6", "VAEDecode"],
      ["7", "SaveImage"],
      ["8", "ImageScaleBy"],
      ["9", "SaveImage"]
    ])
    assert.deepStrictEqual(ids, { small: "7", large: "9" })
  })

  it("leaves out a node given as undefined, whose id is undefined", () => {
    const image = Nodes.LoadImage({ image: "cat.png" }).IMAGE
    const saving = (upscale: number | undefined) =>
      Graph.compile({
        saved: Nodes.SaveImage({ images: image }),
        larger:
          upscale === undefined
            ? undefined
            : Nodes.SaveImage({ images: Nodes.ImageScaleBy({ image, scale_by: upscale }) })
      })
    assert.deepStrictEqual(saving(undefined).ids, { saved: "2", larger: undefined })
    assert.deepStrictEqual(saving(2).ids, { saved: "2", larger: "4" })
    assert.strictEqual(Record.size(saving(undefined).workflow), 2)
  })

  it("gives a node an id in each workflow it is in", () => {
    const photo = Nodes.LoadImage({ image: "cat.png" })
    const saved = Nodes.SaveImage({ images: photo.IMAGE })
    const alone = Graph.compile({ saved })
    const after = Graph.compile({ first: Nodes.EmptyLatentImage(), saved })
    assert.deepStrictEqual([alone.ids.saved, after.ids.saved], ["2", "3"])
    assert.deepStrictEqual(after.workflow["3"]?.inputs["images"], ["2", 0])
  })

  it("names the nodes by their titles or their content when asked, and adds them onto a workflow", () => {
    const image = Nodes.LoadImage({ image: "cat.png" }, "Photo").IMAGE
    const saved = Nodes.SaveImage({ images: image })
    assert.deepStrictEqual(Graph.compile({ saved }, { ids: "semantic" }).ids, { saved: "Save Image" })
    const byContent = Graph.compile({ saved }, { ids: "content" })
    const withAnother = Graph.compile({ other: Nodes.EmptyLatentImage(), saved }, { ids: "content" })
    assert.strictEqual(byContent.ids.saved, withAnother.ids.saved)

    const existing = Result.getOrThrow(Schema.decodeUnknownResult(ApiWorkflow.Nodes)(Samples.txt2img))
    const decoded = Result.getOrThrow(Graph.findSingle(existing, Nodes.VAEDecode))
    const { ids, workflow } = Graph.compile(
      { larger: Nodes.SaveImage({ images: Nodes.ImageScaleBy({ image: decoded, scale_by: 2 }) }) },
      { onto: existing }
    )
    const { added, changed, removed } = ApiWorkflow.diff(existing, workflow)
    assert.deepStrictEqual([added, changed, removed], [["1", "2"], [], []])
    assert.deepStrictEqual(ids, { larger: "2" })
    assert.deepStrictEqual(workflow["1"]?.inputs["image"], [Graph.nodeId(decoded), 0])
  })

  it("makes a workflow of a chain of nodes longer than the call stack is deep", () => {
    const length = 20_000
    const last = Array.reduce(Array.range(2, length), Nodes.LoadImage({ image: "cat.png" }).IMAGE, (image) =>
      Graph.unchecked("ImageInvert", { image }).output(0)
    )
    const { ids, workflow } = Graph.compile({ saved: Nodes.SaveImage({ images: last }) })
    assert.strictEqual(Record.size(workflow), length + 1)
    assert.strictEqual(ids.saved, `${length + 1}`)
  })
})

describe("Calling a node class", () => {
  it("expands and fills in inputs as Graph.build does", () => {
    const Batch = Graph.node("Batch", {
      inputs: {
        images: Graph.autogrow(Graph.link("IMAGE"), { names: { prefix: "image", max: 8 } }),
        format: Graph.dynamicCombo({ png: { level: Graph.int({ default: 6 }) }, exr: { depth: Graph.int() } }),
        loras: Graph.dynamicGroup({ lora_name: Graph.file(), strength: Graph.float({ default: 1 }) }),
        palette: Graph.opaque("COLORS")
      },
      outputs: []
    })
    const photo = Nodes.LoadImage({ image: "cat.png" })
    const { workflow } = Graph.compile({
      batch: Batch({
        images: [photo.IMAGE, undefined, photo.IMAGE],
        format: "png",
        loras: [{ lora_name: "ink.safetensors" }],
        palette: ["#fff"]
      })
    })
    assert.deepStrictEqual(workflow["2"]?.inputs, {
      "images.image0": ["1", 0],
      "images.image2": ["1", 0],
      format: "png",
      "format.level": 6,
      "loras.0.lora_name": "ink.safetensors",
      "loras.0.strength": 1,
      palette: { __value__: ["#fff"] }
    })
  })

  it("gives outputs by name and by position, and lists only the names", () => {
    const photo = Nodes.LoadImage({ image: "cat.png" })
    const [image, mask, ...none] = photo
    assert.deepStrictEqual([image, mask], [photo.IMAGE, photo.MASK])
    assert.deepStrictEqual(none, [])
    assert.deepStrictEqual(encodeJson(photo), Option.some('{"IMAGE":{},"MASK":{}}'))
    // A node added to a graph has them too.
    const { result } = Graph.buildWith((graph) => graph.add(Nodes.LoadImage, { image: "cat.png" }))
    const [, added] = result
    assert.deepStrictEqual(added, result.MASK)
  })

  it("takes the outputs of a class that calls one `length` or by a number by position and by name", () => {
    // As ComfyUI's GetAudioLatentSize names its outputs, with one more.
    const Size = Graph.node("Size", {
      inputs: {},
      outputs: [
        ["length", "INT"],
        ["batch_size", "INT"],
        ["0", "INT"]
      ]
    })
    const size = Size()
    const [first, second, third] = size
    const slots = Array.map(
      [size.length, size.batch_size, size[0], first, second, third],
      (output) => output[Graph.OutputTypeId].slot
    )
    // The name `0` is the third output's, which is what `size[0]` reads, and the first position with it.
    assert.deepStrictEqual(slots, [0, 1, 2, 2, 1, 2])
  })

  it("makes a node of a class without types by name, its outputs by slot", () => {
    const upscaled = Graph.unchecked(
      "UpscaleModel",
      { scale: 2, sizes: [1, 2], left: undefined, image: Nodes.LoadImage({ image: "cat.png" }).IMAGE },
      "Upscale"
    )
    const { ids, workflow } = Graph.compile({
      upscaled,
      note: Graph.unchecked("Note"),
      saved: Nodes.SaveImage({ images: upscaled.output(1) })
    })
    assert.deepStrictEqual(ids, { upscaled: "2", note: "3", saved: "4" })
    assert.deepStrictEqual(workflow["2"], {
      class_type: "UpscaleModel",
      inputs: { scale: 2, sizes: { __value__: [1, 2] }, image: ["1", 0] },
      _meta: { title: "Upscale" }
    })
    assert.deepStrictEqual(workflow["3"], { class_type: "Note", inputs: {}, _meta: { title: "Note" } })
    assert.deepStrictEqual(workflow["4"]?.inputs["images"], ["2", 1])
  })

  it("leaves a class what it was as data", () => {
    const { classType, inputs, outputs, title } = Nodes.VAEDecode
    const data = { classType, title, inputs, outputs }
    assert.deepStrictEqual({ ...Nodes.VAEDecode }, data)
    assert.deepStrictEqual(encodeJson(Nodes.VAEDecode), encodeJson(data))
    assert.strictEqual(Nodes.VAEDecode.name, "VAEDecode")
  })
})

describe("A called node in Graph.build", () => {
  it("is added once, by the first node that reads it, under its own title", () => {
    const { result, workflow } = Graph.buildWith((graph) => {
      const image = Nodes.LoadImage({ image: "cat.png" }, "Photo").IMAGE
      graph.scope("save", (scoped) => {
        scoped.add(Nodes.SaveImage, { images: Nodes.ImageScaleBy({ image }) })
        scoped.node("PreviewImage", { images: image })
      })
      // `memo` finds it as it does any other node.
      return Graph.nodeId(graph.memo(Nodes.LoadImage, { image: "cat.png" }))
    })
    assert.deepStrictEqual(
      Array.map(Record.toEntries(workflow), ([id, { _meta: meta }]) => [id, meta?.title]),
      [
        ["1", "Photo"],
        ["2", "Upscale Image By"],
        ["3", "save/Save Image"],
        ["4", "save/PreviewImage"]
      ]
    )
    assert.strictEqual(result, "1")
    assert.deepStrictEqual(inputsOf(workflow)[3], { images: ["1", 0] })
  })

  it("goes between an output and what reads it", () => {
    const saved = Result.getOrThrow(Schema.decodeUnknownResult(ApiWorkflow.Nodes)(Samples.txt2img))
    const loader = Result.getOrThrow(Graph.findSingle(saved, Nodes.CheckpointLoaderSimple))
    const Lora = Graph.node("LoraLoaderModelOnly", {
      inputs: { model: Graph.link("MODEL"), lora_name: Graph.file() },
      outputs: [["MODEL", "MODEL"]]
    })
    const workflow = Graph.build(
      (graph) => graph.replaceUses(loader.MODEL, Lora({ model: loader.MODEL, lora_name: "ink.safetensors" })),
      { onto: saved }
    )
    assert.deepStrictEqual(
      [workflow["1"]?.inputs["model"], workflow["3"]?.inputs["model"]],
      [
        ["4", 0],
        ["1", 0]
      ]
    )
  })

  it("has no id for nodeId to read", () => {
    const photo = Nodes.LoadImage({ image: "cat.png" })
    const read = Result.try(() => Graph.nodeId(photo.IMAGE))
    assert.deepStrictEqual(Result.flip(read), Result.succeed(new Graph.NoNodeId({ classType: "LoadImage" })))
  })
})

// A part of a workflow is a function of outputs, called nodes' and added ones' alike.
const encode = (text: string, clip: Graph.Output<"CLIP">) => Nodes.CLIPTextEncode({ text, clip })

// Never run: each line is checked by the compiler.
export const typeErrors = () => {
  const checkpoint = Nodes.CheckpointLoaderSimple({ ckpt_name: "model.safetensors" })
  const [model, clip, vae, extra] = checkpoint
  const photo = Nodes.LoadImage({ image: "cat.png" })
  const saved = Nodes.SaveImage({ images: photo.IMAGE })
  const Batch = Graph.node("Batch", {
    inputs: { images: Graph.autogrow(Graph.link("IMAGE"), { names: { prefix: "image", max: 8 } }) },
    outputs: [["IMAGE", "IMAGE"]]
  })
  expectTypeOf(model).toEqualTypeOf<Graph.Output<"MODEL">>()
  expectTypeOf(clip).toEqualTypeOf<Graph.Output<"CLIP">>()
  expectTypeOf(vae).toEqualTypeOf<Graph.Output<"VAE">>()
  // SaveImage has no outputs to take by position. (Taking one is TS2488, which `tsc -b` leaves out of its report.)
  expectTypeOf<Extract<keyof typeof saved, typeof Symbol.iterator>>().toBeNever()
  // @ts-expect-error a MODEL output does not go where CLIP goes
  Nodes.CLIPTextEncode({ text: "a cat", clip: model })
  // @ts-expect-error a loader has no fourth output
  Nodes.CLIPTextEncode({ text: "a cat", clip: extra })
  // @ts-expect-error `text` has no default, so it must be given
  Nodes.CLIPTextEncode({ clip })
  // @ts-expect-error nor can both be left out
  Nodes.CLIPTextEncode()
  // @ts-expect-error not one of the upscale methods
  Nodes.ImageScaleBy({ image: photo.IMAGE, upscale_method: "lanczos" })
  // @ts-expect-error a node with two outputs is not itself an output
  Nodes.ImageScaleBy({ image: photo })
  // @ts-expect-error ImageScaleBy has no input called scale
  Nodes.ImageScaleBy({ image: photo.IMAGE, scale: 2 })
  // @ts-expect-error a class is not a node until it is called
  Nodes.VAEDecode({ samples: Nodes.EmptyLatentImage, vae })
  // @ts-expect-error a node is no list of its outputs
  Batch({ images: Batch() })
  // @ts-expect-error the nodes are given by name
  Graph.compile(saved)
  // @ts-expect-error nor is a node with one output taken for its names
  Graph.compile(Nodes.EmptyLatentImage())
  // @ts-expect-error an output is not a node
  Graph.compile({ model })
  // @ts-expect-error a class is not a node until it is called
  Graph.compile({ saved: Nodes.SaveImage })
  // @ts-expect-error a node that was not given has no id, which is how a forgotten one shows
  const forgotten = Graph.compile({ saved }).ids.larger
  // @ts-expect-error a called node has no id of its own
  Graph.nodeId(photo)
  // @ts-expect-error one with an output does not either
  Graph.nodeId(Nodes.EmptyLatentImage())
  const { ids } = Graph.compile({ saved, larger: Nodes.VAEDecode.title === "" ? saved : undefined })
  expectTypeOf(ids).toEqualTypeOf<{ readonly saved: string; readonly larger: string | undefined }>()
  return [
    forgotten,
    encode("a cat", clip),
    Graph.build((graph) => {
      const added = graph.add(Nodes.CheckpointLoaderSimple, { ckpt_name: "model.safetensors" })
      graph.add(Nodes.CLIPTextEncode, { text: "a cat", clip: added.CLIP })
      encode("a cat", added.CLIP)
      // @ts-expect-error a MODEL output does not go where CLIP goes, called or added
      graph.add(Nodes.CLIPTextEncode, { text: "a cat", clip: model })
    })
  ]
}
