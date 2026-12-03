import { assert, describe, it } from "@effect/vitest"
import { Array, pipe } from "effect"
import { Graph } from "../../src/graph/index.ts"
import * as Nodes from "../fixtures/nodes.ts"

describe("Graph.build", () => {
  it("builds the default workflow as Export (API) writes it", () => {
    const workflow = Graph.build((graph) => {
      const checkpoint = graph.add(Nodes.CheckpointLoaderSimple, { ckpt_name: "v1-5-pruned-emaonly.safetensors" })
      const positive = graph.add(
        Nodes.CLIPTextEncode,
        { text: "a cat in a hat", clip: checkpoint.CLIP },
        { title: "Positive" }
      )
      const negative = graph.add(Nodes.CLIPTextEncode, { text: "blurry", clip: checkpoint.CLIP }, { title: "Negative" })
      const latent = graph.add(Nodes.EmptyLatentImage, {})
      const sampled = graph.add(Nodes.KSampler, {
        model: checkpoint.MODEL,
        seed: 156680208700286,
        positive,
        negative,
        latent_image: latent
      })
      graph.add(Nodes.SaveImage, { images: graph.add(Nodes.VAEDecode, { samples: sampled, vae: checkpoint.VAE }) })
    })
    // txt2img's nodes, numbered in the order they were added.
    assert.deepStrictEqual(workflow, {
      "1": {
        class_type: "CheckpointLoaderSimple",
        inputs: { ckpt_name: "v1-5-pruned-emaonly.safetensors" },
        _meta: { title: "Load Checkpoint" }
      },
      "2": {
        class_type: "CLIPTextEncode",
        inputs: { text: "a cat in a hat", clip: ["1", 1] },
        _meta: { title: "Positive" }
      },
      "3": { class_type: "CLIPTextEncode", inputs: { text: "blurry", clip: ["1", 1] }, _meta: { title: "Negative" } },
      "4": {
        class_type: "EmptyLatentImage",
        inputs: { width: 512, height: 512, batch_size: 1 },
        _meta: { title: "Empty Latent Image" }
      },
      "5": {
        class_type: "KSampler",
        inputs: {
          seed: 156680208700286,
          steps: 20,
          cfg: 8,
          sampler_name: "euler",
          scheduler: "normal",
          denoise: 1,
          model: ["1", 0],
          positive: ["2", 0],
          negative: ["3", 0],
          latent_image: ["4", 0]
        },
        _meta: { title: "KSampler" }
      },
      "6": { class_type: "VAEDecode", inputs: { samples: ["5", 0], vae: ["1", 2] }, _meta: { title: "VAE Decode" } },
      "7": {
        class_type: "SaveImage",
        inputs: { filename_prefix: "ComfyUI", images: ["6", 0] },
        _meta: { title: "Save Image" }
      }
    })
  })

  it("sends defaults for inputs left out or given as undefined, and leaves out optional ones without one", () => {
    const workflow = Graph.build((graph) => {
      const photo = graph.add(Nodes.LoadImage, { image: "cat.png" })
      graph.add(Nodes.ImageScaleBy, { image: photo.IMAGE, scale_by: undefined, upscale_method: "area" })
    })
    assert.deepStrictEqual(workflow["2"], {
      class_type: "ImageScaleBy",
      inputs: { image: ["1", 0], upscale_method: "area", scale_by: 1, sharpen: false },
      _meta: { title: "Upscale Image By" }
    })
  })

  it("links any output to an input of type *, and either output to one of IMAGE,MASK", () => {
    const workflow = Graph.build((graph) => {
      const photo = graph.add(Nodes.LoadImage, { image: "cat.png" })
      graph.add(Nodes.ExampleDynamic, {
        either: photo.MASK,
        anything: photo.IMAGE,
        "values.value0": photo.IMAGE,
        "values.value1": 3
      })
    })
    assert.deepStrictEqual(workflow["2"]?.inputs, {
      either: ["1", 1],
      anything: ["1", 0],
      "values.value0": ["1", 0],
      "values.value1": 3
    })
  })

  it("adds a class without types by name, its outputs by slot", () => {
    const workflow = Graph.build((graph) => {
      const upscaled = graph.node("ImageUpscaleWithModel", { scale: 2 }, { title: "Upscale" })
      graph.add(Nodes.SaveImage, { images: upscaled.output(0), filename_prefix: "big" })
    })
    assert.deepStrictEqual(workflow, {
      "1": { class_type: "ImageUpscaleWithModel", inputs: { scale: 2 }, _meta: { title: "Upscale" } },
      "2": {
        class_type: "SaveImage",
        inputs: { images: ["1", 0], filename_prefix: "big" },
        _meta: { title: "Save Image" }
      }
    })
  })

  it("sends a list value as __value__, which ComfyUI does not read as a link", () => {
    // What the editor queued for these in the recorded gallery (ImageCompare, BuildJsonPromptIdeogram).
    const Palette = Graph.node("BuildJsonPromptIdeogram", {
      inputs: {
        color_palette: Graph.opaque("COLORS"),
        boxes: { type: "BOUNDING_BOXES", required: false, default: [] }
      },
      outputs: []
    })
    const workflow = Graph.build((graph) => {
      graph.node("ImageCompare", { compare_view: ["", ""] })
      graph.add(Palette, { color_palette: ["#0a1628", "#ffffff"] })
    })
    assert.deepStrictEqual(workflow["1"]?.inputs, { compare_view: { __value__: ["", ""] } })
    assert.deepStrictEqual(workflow["2"]?.inputs, {
      color_palette: { __value__: ["#0a1628", "#ffffff"] },
      boxes: { __value__: [] }
    })
  })

  it("takes an output where a value goes", () => {
    const workflow = Graph.build((graph) => {
      const seed = graph.node("RandomSeed", {}).output(0)
      graph.add(Nodes.EmptyLatentImage, { width: seed })
    })
    assert.deepStrictEqual(workflow["2"]?.inputs["width"], ["1", 0])
  })
})

describe("Graph.combo", () => {
  it("keeps its own choices over an options setting", () => {
    const settings = { default: "a", options: ["z"] } as const
    assert.deepStrictEqual(Graph.combo(["a", "b"], settings).options, ["a", "b"])
  })
})

describe("Graph.int", () => {
  it("sends nothing for a default given as undefined, which is no default", () => {
    const Seeded = Graph.node("Seeded", {
      inputs: { seed: Graph.optional(Graph.int({ default: undefined })) },
      outputs: []
    })
    const workflow = Graph.build((graph) => {
      graph.add(Seeded, {})
      graph.add(Seeded, { seed: undefined })
    })
    assert.deepStrictEqual(workflow["1"]?.inputs, {})
    assert.isFalse("seed" in (workflow["1"]?.inputs ?? {}))
    assert.deepStrictEqual(workflow["2"]?.inputs, {})
    assert.isFalse("seed" in (workflow["2"]?.inputs ?? {}))
  })
})

// As ComfyUI 0.46.4 lists SaveImageAdvanced, with its format a DynamicCombo.
const SaveImageAdvanced = Graph.node("SaveImageAdvanced", {
  inputs: {
    images: Graph.link("IMAGE"),
    filename_prefix: Graph.string({ default: "ComfyUI" }),
    format: Graph.dynamicCombo(["png", "exr", "avif"])
  },
  outputs: [["images", "IMAGE"]]
})

describe("Graph.dynamicCombo", () => {
  it("takes its option under its own name, and the inputs the option adds as dotted names", () => {
    const workflow = Graph.build((graph) => {
      const photo = graph.add(Nodes.LoadImage, { image: "cat.png" })
      graph.add(SaveImageAdvanced, {
        images: photo.IMAGE,
        filename_prefix: "front_view",
        format: "png",
        "format.bit_depth": "8-bit",
        "format.input_color_space": "sRGB",
        "format.channels": "auto"
      })
    })
    // What the editor queued for it in the recorded gallery (3d_pixal3d_multi_views).
    assert.deepStrictEqual(workflow["2"]?.inputs, {
      filename_prefix: "front_view",
      images: ["1", 0],
      format: "png",
      "format.bit_depth": "8-bit",
      "format.input_color_space": "sRGB",
      "format.channels": "auto"
    })
  })
})

describe("Graph.optional", () => {
  it("keeps a combo's choices and default", () => {
    assert.deepStrictEqual(Graph.optional(Graph.combo(["default", "cpu"], { default: "default" })), {
      type: "COMBO",
      required: false,
      options: ["default", "cpu"],
      default: "default"
    })
  })
})

// Never run: each line is checked by the compiler.
export const typeErrors = () =>
  Graph.build((graph) => {
    const checkpoint = graph.add(Nodes.CheckpointLoaderSimple, { ckpt_name: "model.safetensors" })
    const photo = graph.add(Nodes.LoadImage, { image: "cat.png" })
    // @ts-expect-error a MODEL output does not go where CLIP goes
    graph.add(Nodes.CLIPTextEncode, { text: "a cat", clip: checkpoint.MODEL })
    // @ts-expect-error `text` has no default, so it must be given
    graph.add(Nodes.CLIPTextEncode, { clip: checkpoint.CLIP })
    // @ts-expect-error not one of the sampler names
    graph.add(Nodes.ImageScaleBy, { image: photo.IMAGE, upscale_method: "lanczos" })
    // @ts-expect-error a class with two outputs is not itself an output
    graph.add(Nodes.ImageScaleBy, { image: photo })
    // @ts-expect-error ImageScaleBy has no input called scale
    graph.add(Nodes.ImageScaleBy, { image: photo.IMAGE, scale: 2 })
    // @ts-expect-error a number does not go where text goes
    graph.add(Nodes.SaveImage, { images: photo.IMAGE, filename_prefix: 1 })
  })

// A class made from values that may be missing, as code reading a server's
// specs makes one: under exactOptionalPropertyTypes an optional option still
// takes undefined, as Effect's do.
const fromSpecs = (title: string | undefined, seed: number | undefined, upload: "image" | undefined) =>
  Graph.node("FromSpecs", {
    title,
    inputs: {
      seed: Graph.int({ default: seed, min: undefined, max: undefined, control: undefined }),
      cfg: Graph.float({ default: undefined }),
      text: Graph.string({ default: undefined }),
      flag: Graph.boolean({ default: undefined }),
      method: Graph.combo(["a", "b"], { default: undefined }),
      image: Graph.file({ upload }),
      steps: Graph.int({ default: 20 })
    },
    outputs: []
  })

// Never run: each line is checked by the compiler.
export const undefinedOptions = (
  title: string | undefined,
  maybeInt: { readonly default: 5 } | undefined,
  maybeFloat: { readonly default: 1.5 } | undefined,
  maybeString: { readonly default: "a" } | undefined,
  maybeBoolean: { readonly default: false } | undefined,
  maybeCombo: { readonly default: "a" } | undefined,
  unionInt: { readonly default: 5 } | { readonly min: 0 },
  bothDefaults: { readonly default: 5 } | { readonly default: 10 }
) => {
  const FromSpecs = fromSpecs(title, undefined, undefined)
  // Options that may be undefined, or a union where one branch lacks a default, give no default.
  const seed: Graph.Input<number | Graph.Output<"INT">, false> = Graph.int(maybeInt)
  const cfg: Graph.Input<number | Graph.Output<"FLOAT">, false> = Graph.float(maybeFloat)
  const text: Graph.Input<string | Graph.Output<"STRING">, false> = Graph.string(maybeString)
  const flag: Graph.Input<boolean | Graph.Output<"BOOLEAN">, false> = Graph.boolean(maybeBoolean)
  const method: Graph.Combo<readonly ["a", "b"], false> = Graph.combo(["a", "b"], maybeCombo)
  const steps: Graph.Input<number | Graph.Output<"INT">, false> = Graph.int(unionInt)
  const batch: Graph.Input<number | Graph.Output<"INT">, true> = Graph.int(bothDefaults)
  const omitted: Graph.Input<number | Graph.Output<"INT">, false> = Graph.int()
  const explicit: Graph.Input<number | Graph.Output<"INT">, false> = Graph.int(undefined)
  const MaybeSeed = Graph.node("MaybeSeed", { inputs: { seed: Graph.int(maybeInt) }, outputs: [] })
  return [
    seed,
    cfg,
    text,
    flag,
    method,
    steps,
    batch,
    omitted,
    explicit,
    Graph.build((graph) => {
      // A default that may be undefined is none, as `build` sends nothing for it, so each input must be given.
      // @ts-expect-error seed, cfg, text, flag and method may have no default
      graph.add(FromSpecs, { image: "cat.png" }, { title })
      graph.add(FromSpecs, { seed: 1, cfg: 1, text: "", flag: true, method: "a", image: "cat.png" }, { title })
      // @ts-expect-error options that may be undefined give no default, so seed must be given
      graph.add(MaybeSeed, {})
      graph.add(MaybeSeed, { seed: 5 })
    })
  ]
}

const Device = Graph.node("Device", {
  inputs: { device: Graph.optional(Graph.combo(["default", "cpu"])) },
  outputs: []
})

// Never run: each line is checked by the compiler.
export const comboOptions = () => {
  // A combo's options are its literal choices, in a generated class or through optional.
  const methods: readonly ["nearest-exact", "bilinear", "area"] = Nodes.ImageScaleBy.inputs.upscale_method.options
  const devices: readonly ["default", "cpu"] = Device.inputs.device.options
  // @ts-expect-error "lanczos" is not one of the choices
  const lanczos: ReadonlyArray<"lanczos"> = Nodes.ImageScaleBy.inputs.upscale_method.options
  // @ts-expect-error an optional combo's options are still exactly its choices
  const gpu: ReadonlyArray<"gpu"> = Device.inputs.device.options
  return [
    methods,
    devices,
    lanczos,
    gpu,
    Graph.build((graph) => {
      // An optional combo can still be left out, and still takes only its choices.
      graph.add(Device, {})
      graph.add(Device, { device: "cpu" })
      // @ts-expect-error "gpu" is not one of the choices
      graph.add(Device, { device: "gpu" })
    })
  ]
}

const Remesh = Graph.node("Remesh", {
  inputs: { sign_mode: Graph.optional(Graph.dynamicCombo(["solid", "hollow"])) },
  outputs: []
})

// Never run: each line is checked by the compiler.
export const dynamicCombos = () => {
  // A DynamicCombo's options are its literal keys, in its class or through optional.
  const formats: readonly ["png", "exr", "avif"] = SaveImageAdvanced.inputs.format.options
  const modes: readonly ["solid", "hollow"] = Remesh.inputs.sign_mode.options
  return [
    formats,
    modes,
    Graph.build((graph) => {
      const photo = graph.add(Nodes.LoadImage, { image: "cat.png" })
      const untyped = graph.node("PrimitiveNode", {}).output(0)
      graph.add(SaveImageAdvanced, { images: photo.IMAGE, format: "exr", "format.bit_depth": "16-bit float" })
      // @ts-expect-error the option decides which inputs follow, so it must be given
      graph.add(SaveImageAdvanced, { images: photo.IMAGE, "format.bit_depth": "8-bit" })
      // @ts-expect-error "gif" is not one of the options
      graph.add(SaveImageAdvanced, { images: photo.IMAGE, format: "gif" })
      // @ts-expect-error ComfyUI matches a link against no key, so it takes none, even one of any type
      graph.add(SaveImageAdvanced, { images: photo.IMAGE, format: untyped })
      // An optional one can be left out, and still takes only its keys.
      graph.add(Remesh, {})
      graph.add(Remesh, { sign_mode: "solid", "sign_mode.fill": 20 })
      // @ts-expect-error "open" is not one of the options
      graph.add(Remesh, { sign_mode: "open" })
    })
  ]
}

const Join = Graph.node("Join", {
  inputs: { values: Graph.optional(Graph.dynamic("COMFY_AUTOGROW_V3")) },
  outputs: []
})

// Generic code, as a user might write it: an optional input of a type
// parameter is still an Input, so it can go into a node class.
const WithOptional = <I extends Graph.Input>(input: I) =>
  Graph.node("WithOptional", { inputs: { input: Graph.optional(input) }, outputs: [] })

// Never run: each line is checked by the compiler.
export const optionalInputs = () => {
  // Still an Input that can be left out, as `optional` typed it before
  // `Optional`; and `required` is false, as in the value.
  const mask: Graph.Input<Graph.Output<"MASK">, true> = Nodes.ImageScaleBy.inputs.mask
  const generic = WithOptional(Graph.link("MASK"))
  const required: false = Nodes.ImageScaleBy.inputs.mask.required
  // One generic signature, so a combo passed point-free stays one.
  const piped: readonly ["default", "cpu"] = pipe(Graph.combo(["default", "cpu"]), Graph.optional).options
  // A list of different kinds of input: each keeps its own fields, so it can be narrowed.
  const mixed = Array.map([Graph.dynamic("COMFY_AUTOGROW_V3"), Graph.combo(["default", "cpu"])], (input) =>
    Graph.optional(input)
  )
  const narrowed: ReadonlyArray<true | readonly ["default", "cpu"]> = Array.map(mixed, (input) =>
    "dynamic" in input ? input.dynamic : input.options
  )
  return [
    mask,
    generic,
    required,
    piped,
    narrowed,
    // A dynamic input stays one: it still takes dotted names.
    Graph.build((graph) => {
      graph.add(Join, { "values.value0": "a cat" })
      // @ts-expect-error a growing input takes nothing under its own name
      graph.add(Join, { values: "a cat" })
    })
  ]
}
