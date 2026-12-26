/**
 * A workflow written in code: its nodes added to a graph (`Graph.build`) or made
 * by calling their classes (`Graph.compile`), and what each of them is sent.
 */
import { assert, describe, expectTypeOf, it } from "@effect/vitest"
import { Array, Option, pipe, Record, Schema } from "effect"
import { Graph } from "../../src/graph/index.ts"
import * as Nodes from "../fixtures/nodes.ts"
import { canonical } from "./canonical.ts"
import { inputsOf, saved, sent, type Workflow } from "./workflows.ts"

const encodeJson = Schema.encodeOption(Schema.fromJsonString(Schema.Unknown))

const checkpoint = { ckpt_name: "v1-5-pruned-emaonly.safetensors" }
const cat = { text: "a cat in a hat" }
const seed = 156680208700286

// The sample workflow as calls, its loader's outputs taken by position.
const decoded = () => {
  const [model, clip, vae] = Nodes.CheckpointLoaderSimple(checkpoint)
  const samples = Nodes.KSampler({
    model,
    seed,
    positive: Nodes.CLIPTextEncode({ ...cat, clip }, "Positive"),
    negative: Nodes.CLIPTextEncode({ text: "blurry", clip }, "Negative"),
    latent_image: Nodes.EmptyLatentImage()
  })
  return Nodes.VAEDecode({ samples, vae })
}

const classesOf = (workflow: Workflow) => Array.map(Record.values(workflow), ({ class_type: classType }) => classType)

describe("A workflow in code", () => {
  it.each<readonly [how: string, make: () => Workflow]>([
    [
      "added to a graph",
      () =>
        Graph.build((graph) => {
          const loader = graph.add(Nodes.CheckpointLoaderSimple, checkpoint)
          const positive = graph.add(Nodes.CLIPTextEncode, { ...cat, clip: loader.CLIP }, { title: "Positive" })
          const negative = graph.add(Nodes.CLIPTextEncode, { text: "blurry", clip: loader.CLIP }, { title: "Negative" })
          const samples = graph.add(Nodes.KSampler, {
            model: loader.MODEL,
            seed,
            positive,
            negative,
            latent_image: graph.add(Nodes.EmptyLatentImage, {})
          })
          graph.add(Nodes.SaveImage, { images: graph.add(Nodes.VAEDecode, { samples, vae: loader.VAE }) })
        })
    ],
    ["made by calls", () => Graph.compile({ saved: Nodes.SaveImage({ images: decoded() }) }).workflow],
    [
      "made by calls that a graph's node reads",
      () => Graph.build((graph) => void graph.add(Nodes.SaveImage, { images: decoded() }))
    ]
  ])("is the one ComfyUI exports, with its nodes %s, numbered from 1 after the nodes they read", (_how, make) => {
    const workflow = make()
    assert.deepStrictEqual(canonical(workflow), canonical(saved))
    assert.deepStrictEqual(Record.keys(workflow), ["1", "2", "3", "4", "5", "6", "7"])
    assert.deepStrictEqual(classesOf(workflow), [
      "CheckpointLoaderSimple",
      "CLIPTextEncode",
      "CLIPTextEncode",
      "EmptyLatentImage",
      "KSampler",
      "VAEDecode",
      "SaveImage"
    ])
  })

  it("has a node that several read once, and not one that none of the nodes given reads", () => {
    const image = decoded()
    Nodes.SaveImage({ images: image, filename_prefix: "forgotten" })
    const { ids, workflow } = Graph.compile({
      small: Nodes.SaveImage({ images: image, filename_prefix: "small" }),
      large: Nodes.SaveImage({ images: Nodes.ImageScaleBy({ image, scale_by: 2 }), filename_prefix: "large" })
    })
    assert.deepStrictEqual(Array.drop(classesOf(workflow), 5), ["VAEDecode", "SaveImage", "ImageScaleBy", "SaveImage"])
    assert.deepStrictEqual(ids, { small: "7", large: "9" })
  })

  it("leaves out a node given as undefined, whose id is undefined", () => {
    const image = Nodes.LoadImage({ image: "cat.png" }).IMAGE
    const larger = Nodes.SaveImage({ images: Nodes.ImageScaleBy({ image }) })
    const saving = (upscale: boolean) =>
      Graph.compile({ saved: Nodes.SaveImage({ images: image }), larger: upscale ? larger : undefined })
    assert.deepStrictEqual(saving(true).ids, { saved: "2", larger: "4" })
    assert.deepStrictEqual(saving(false).ids, { saved: "2", larger: undefined })
    assert.deepStrictEqual(classesOf(saving(false).workflow), ["LoadImage", "SaveImage"])
  })

  it("has a called node once, added by the first node that reads it, under its own title", () => {
    const workflow = Graph.build((graph) => {
      const image = Nodes.LoadImage({ image: "cat.png" }, "Photo").IMAGE
      graph.scope("save", (scoped) => {
        scoped.add(Nodes.SaveImage, { images: Nodes.ImageScaleBy({ image }) })
        scoped.node("PreviewImage", { images: image })
      })
    })
    assert.deepStrictEqual(
      Array.map(Record.values(workflow), ({ _meta: meta }) => meta?.title),
      ["Photo", "Upscale Image By", "save/Save Image", "save/PreviewImage"]
    )
    assert.deepStrictEqual(inputsOf(workflow)[3], { images: ["1", 0] })
  })

  it("can be a chain of nodes longer than the call stack is deep", () => {
    const length = 20_000
    const last = Array.reduce(Array.range(2, length), Nodes.LoadImage({ image: "cat.png" }).IMAGE, (image) =>
      Graph.unchecked("ImageInvert", { image }).output(0)
    )
    const { ids, workflow } = Graph.compile({ saved: Nodes.SaveImage({ images: last }) })
    assert.strictEqual(Record.size(workflow), length + 1)
    assert.strictEqual(ids.saved, `${length + 1}`)
  })
})

const photo = Nodes.LoadImage({ image: "cat.png" })

// ComfyUI's BuildJsonPromptIdeogram, whose palette `NodeCodegen` cannot read.
const Palette = Graph.node("BuildJsonPromptIdeogram", {
  inputs: {
    color_palette: Graph.opaque("COLORS"),
    boxes: { type: "BOUNDING_BOXES", required: false, default: [] }
  },
  outputs: []
})

const Seeded = Graph.node("Seeded", {
  inputs: { seed: Graph.optional(Graph.int({ default: undefined })) },
  outputs: []
})

describe("A node", () => {
  it.each<readonly [what: string, node: Graph.Called, inputs: Readonly<Record<string, unknown>>]>([
    [
      "its defaults for what is left out or undefined, but nothing for an optional input without one",
      Nodes.ImageScaleBy({ image: photo.IMAGE, upscale_method: "area", scale_by: undefined }),
      { image: ["1", 0], upscale_method: "area", scale_by: 1, sharpen: false }
    ],
    ["nothing for a default that is undefined", Seeded(), {}],
    ["nothing for it given as undefined either", Seeded({ seed: undefined }), {}],
    [
      "a list wrapped, as ComfyUI reads a bare one as a link",
      Palette({ color_palette: ["#0a1628", "#ffffff"] }),
      { color_palette: { __value__: ["#0a1628", "#ffffff"] }, boxes: { __value__: [] } }
    ],
    [
      "an output where a value goes",
      Nodes.EmptyLatentImage({ width: Graph.unchecked("RandomSeed").output(2) }),
      { width: ["1", 2], height: 512, batch_size: 1 }
    ],
    [
      "either output for an input of two types, any for one of `*`, and what an unread input's dotted names hold",
      Nodes.ExampleDynamic({
        either: photo.MASK,
        anything: photo.IMAGE,
        "values.value0": photo.IMAGE,
        "values.value1": 3
      }),
      { either: ["1", 1], anything: ["1", 0], "values.value0": ["1", 0], "values.value1": 3 }
    ]
  ])("is sent %s", (_what, node, inputs) => {
    assert.deepStrictEqual(sent(node), inputs)
  })

  it("gives its outputs by name and by position, and lists only the names", () => {
    const [image, mask, ...none] = photo
    assert.deepStrictEqual([image, mask], [photo.IMAGE, photo.MASK])
    assert.deepStrictEqual(none, [])
    assert.deepStrictEqual(encodeJson(photo), Option.some('{"IMAGE":{},"MASK":{}}'))
    const { result: added } = Graph.buildWith((graph) => graph.add(Nodes.LoadImage, { image: "cat.png" }))
    const [, second] = added
    assert.deepStrictEqual(second, added.MASK)
  })

  it("gives an output that is called `length` or by a number by that name", () => {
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
    // `size[0]` reads the name `0`, the third output's, and the first position with it.
    assert.deepStrictEqual(
      Array.map(
        [size.length, size.batch_size, size[0], first, second, third],
        (output) => output[Graph.OutputTypeId].slot
      ),
      [0, 1, 2, 2, 1, 2]
    )
  })
})

describe("A node class", () => {
  it("is the data it was made of, though it can be called", () => {
    const { classType, inputs, outputs, title } = Nodes.VAEDecode
    const data = { classType, title, inputs, outputs }
    assert.deepStrictEqual({ ...Nodes.VAEDecode }, data)
    assert.deepStrictEqual(encodeJson(Nodes.VAEDecode), encodeJson(data))
    assert.strictEqual(Nodes.VAEDecode.name, "VAEDecode")
  })

  it("keeps a combo's own choices over an `options` in its settings, and all of it through optional", () => {
    const settings = { default: "a", options: ["z"] } as const
    assert.deepStrictEqual(Graph.optional(Graph.combo(["a", "b"], settings)), {
      type: "COMBO",
      required: false,
      options: ["a", "b"],
      default: "a"
    })
  })
})

// Part of a workflow is a function of outputs, called nodes' and added ones' alike.
const encode = (text: string, clip: Graph.Output<"CLIP">) => Nodes.CLIPTextEncode({ text, clip })

// The rest is never run: each line is checked by the compiler.

export const calls = () => {
  const [model, clip, vae, extra] = Nodes.CheckpointLoaderSimple({ ckpt_name: "model.safetensors" })
  const output = Nodes.SaveImage({ images: photo.IMAGE })
  expectTypeOf(model).toEqualTypeOf<Graph.Output<"MODEL">>()
  expectTypeOf(clip).toEqualTypeOf<Graph.Output<"CLIP">>()
  expectTypeOf(vae).toEqualTypeOf<Graph.Output<"VAE">>()
  // SaveImage has no outputs to take by position. (Taking one is TS2488, which `tsc -b` leaves out of its report.)
  expectTypeOf<Extract<keyof typeof output, typeof Symbol.iterator>>().toBeNever()
  encode("a cat", clip)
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
  // @ts-expect-error the nodes are given by name
  Graph.compile(output)
  // @ts-expect-error nor is a node with one output taken for its names
  Graph.compile(Nodes.EmptyLatentImage())
  // @ts-expect-error an output is not a node
  Graph.compile({ model })
  // @ts-expect-error a class is not a node until it is called
  Graph.compile({ saved: Nodes.SaveImage })
  // @ts-expect-error a node that was not given has no id, which is how a forgotten one shows
  const forgotten = Graph.compile({ saved: output }).ids.larger
  const { ids } = Graph.compile({ saved: output, larger: Nodes.VAEDecode.title === "" ? output : undefined })
  expectTypeOf(ids).toEqualTypeOf<{ readonly saved: string; readonly larger: string | undefined }>()
  return forgotten
}

export const additions = () =>
  Graph.build((graph) => {
    const [model] = Nodes.CheckpointLoaderSimple({ ckpt_name: "model.safetensors" })
    const loader = graph.add(Nodes.CheckpointLoaderSimple, { ckpt_name: "model.safetensors" })
    encode("a cat", loader.CLIP)
    // @ts-expect-error a MODEL output does not go where CLIP goes, added or called
    graph.add(Nodes.CLIPTextEncode, { text: "a cat", clip: loader.MODEL })
    // @ts-expect-error a MODEL output does not go where CLIP goes, called or added
    graph.add(Nodes.CLIPTextEncode, { text: "a cat", clip: model })
    // @ts-expect-error `text` has no default, so it must be given
    graph.add(Nodes.CLIPTextEncode, { clip: loader.CLIP })
    // @ts-expect-error a node with several outputs is not itself an output
    graph.add(Nodes.SaveImage, { images: loader })
    // @ts-expect-error a number does not go where text goes
    graph.add(Nodes.SaveImage, { images: photo.IMAGE, filename_prefix: 1 })
  })

// Options that may be undefined, as code reading a server's specs has them.
export const missingOptions = (given: {
  readonly title: string | undefined
  readonly seed: number | undefined
  readonly upload: "image" | undefined
  readonly int: { readonly default: 5 } | undefined
  readonly float: { readonly default: 1.5 } | undefined
  readonly string: { readonly default: "a" } | undefined
  readonly boolean: { readonly default: false } | undefined
  readonly combo: { readonly default: "a" } | undefined
  readonly either: { readonly default: 5 } | { readonly min: 0 }
  readonly both: { readonly default: 5 } | { readonly default: 10 }
}) => {
  // One may be left out only when it has a default whichever it is.
  expectTypeOf(Graph.int(given.int)).toEqualTypeOf<Graph.Input<number | Graph.Output<"INT">>>()
  expectTypeOf(Graph.float(given.float)).toEqualTypeOf<Graph.Input<number | Graph.Output<"FLOAT">>>()
  expectTypeOf(Graph.string(given.string)).toEqualTypeOf<Graph.Input<string | Graph.Output<"STRING">>>()
  expectTypeOf(Graph.boolean(given.boolean)).toEqualTypeOf<Graph.Input<boolean | Graph.Output<"BOOLEAN">>>()
  const method: Graph.Combo<readonly ["a", "b"]> = Graph.combo(["a", "b"], given.combo)
  expectTypeOf(Graph.int(given.either)).toEqualTypeOf<Graph.Input<number | Graph.Output<"INT">>>()
  expectTypeOf(Graph.int(given.both)).toEqualTypeOf<Graph.Input<number | Graph.Output<"INT">, true>>()
  expectTypeOf(Graph.int()).toEqualTypeOf<Graph.Input<number | Graph.Output<"INT">, false>>()
  expectTypeOf(Graph.int(undefined)).toEqualTypeOf<Graph.Input<number | Graph.Output<"INT">, false>>()
  const FromSpecs = Graph.node("FromSpecs", {
    title: given.title,
    inputs: {
      seed: Graph.int({ default: given.seed, min: undefined, max: undefined, control: undefined }),
      cfg: Graph.float({ default: undefined }),
      text: Graph.string({ default: undefined }),
      flag: Graph.boolean({ default: undefined }),
      method,
      image: Graph.file({ upload: given.upload }),
      steps: Graph.int({ default: 20 })
    },
    outputs: []
  })
  FromSpecs({ seed: 1, cfg: 1, text: "", flag: true, method: "a", image: "cat.png" }, given.title)
  // @ts-expect-error seed, cfg, text, flag and method may have no default
  FromSpecs({ image: "cat.png" })
}

// Generic code, as a user might write it: an optional input of a type parameter is still an Input.
const withOptional = <I extends Graph.Input>(input: I) =>
  Graph.node("WithOptional", { inputs: { input: Graph.optional(input) }, outputs: [] })

export const optionalInputs = () => {
  const mask: Graph.Input<Graph.Output<"MASK">, true> = Nodes.ImageScaleBy.inputs.mask
  const required: false = Nodes.ImageScaleBy.inputs.mask.required
  // Its choices are literal, in a generated class or through optional, passed point-free or not.
  expectTypeOf(Nodes.ImageScaleBy.inputs.upscale_method.options).toEqualTypeOf<
    readonly ["nearest-exact", "bilinear", "area"]
  >()
  const device = pipe(Graph.combo(["default", "cpu"]), Graph.optional)
  expectTypeOf(device.options).toEqualTypeOf<readonly ["default", "cpu"]>()
  const Device = Graph.node("Device", { inputs: { device }, outputs: [] })
  Device()
  Device({ device: "cpu" })
  // @ts-expect-error "gpu" is not one of the choices
  Device({ device: "gpu" })
  // Each of a list of different kinds keeps its own fields, so it can be narrowed.
  const mixed = Array.map([Graph.dynamic("COMFY_DYNAMICSLOT_V3"), Graph.combo(["default", "cpu"])], (input) =>
    Graph.optional(input)
  )
  const narrowed: ReadonlyArray<"Dynamic" | readonly ["default", "cpu"]> = Array.map(mixed, (input) =>
    "dynamic" in input ? input.dynamic : input.options
  )
  return [mask, required, narrowed, withOptional(Graph.link("MASK"))]
}
