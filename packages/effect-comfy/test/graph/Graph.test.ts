import { assert, describe, expectTypeOf, it } from "@effect/vitest"
import { Array, pipe, Record, Result, Schema } from "effect"
import { Graph } from "../../src/graph/index.ts"
import { Samples } from "../../src/testing/index.ts"
import { ApiWorkflow } from "../../src/workflow/index.ts"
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

// As ComfyUI 0.46.4 lists SaveImageAdvanced (without its tooltips), with its
// format a DynamicCombo whose avif option holds another.
const SaveImageAdvanced = Graph.node("SaveImageAdvanced", {
  inputs: {
    images: Graph.link("IMAGE"),
    filename_prefix: Graph.string({ default: "ComfyUI" }),
    format: Graph.dynamicCombo({
      png: {
        bit_depth: Graph.combo(["8-bit", "16-bit"], { default: "8-bit" }),
        input_color_space: Graph.combo(["sRGB"], { default: "sRGB" }),
        channels: Graph.optional(
          Graph.combo(["auto", "grayscale (1 channel)", "RGB (3 channels)", "RGBA (4 channels)"], { default: "auto" })
        )
      },
      exr: {
        bit_depth: Graph.combo(["32-bit float", "16-bit float"], { default: "16-bit float" }),
        input_color_space: Graph.combo(["sRGB", "HDR", "linear", "linear ACEScg"], { default: "sRGB" })
      },
      avif: {
        bit_depth: Graph.combo(["auto", "8-bit YUV420", "10-bit YUV420"], { default: "auto" }),
        input_color_space: Graph.combo(["sRGB", "HDR", "HDR PQ"], { default: "sRGB" }),
        crf: Graph.int({ default: 18, min: 1, max: 63 }),
        save_mode: Graph.dynamicCombo({
          "still images": {},
          animated: {
            fps: Graph.float({ default: 6, min: 0.01, max: 1000 }),
            loop_count: Graph.int({ default: 0, min: 0, max: 1000 })
          }
        })
      }
    })
  },
  outputs: [["images", "IMAGE"]]
})

describe("Graph.dynamicCombo", () => {
  it("sends its option under its own name, and the inputs the option adds at their defaults, as dotted names", () => {
    const workflow = Graph.build((graph) => {
      const photo = graph.add(Nodes.LoadImage, { image: "cat.png" })
      graph.add(SaveImageAdvanced, { images: photo.IMAGE, filename_prefix: "front_view", format: "png" })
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

  it("sends an option given with its inputs, and an option within it, each under the one before", () => {
    const workflow = Graph.build((graph) => {
      const photo = graph.add(Nodes.LoadImage, { image: "cat.png" })
      graph.add(SaveImageAdvanced, {
        images: photo.IMAGE,
        format: { avif: { crf: 30, save_mode: { animated: { fps: 12 } } } }
      })
      graph.add(SaveImageAdvanced, { images: photo.IMAGE, format: { exr: { bit_depth: "32-bit float" } } })
    })
    assert.deepStrictEqual(workflow["2"]?.inputs, {
      images: ["1", 0],
      filename_prefix: "ComfyUI",
      format: "avif",
      "format.bit_depth": "auto",
      "format.input_color_space": "sRGB",
      "format.crf": 30,
      "format.save_mode": "animated",
      "format.save_mode.fps": 12,
      "format.save_mode.loop_count": 0
    })
    assert.deepStrictEqual(workflow["3"]?.inputs, {
      images: ["1", 0],
      filename_prefix: "ComfyUI",
      format: "exr",
      "format.bit_depth": "32-bit float",
      "format.input_color_space": "sRGB"
    })
  })
})

// BatchImagesNode's images and StringFormat's values, as ComfyUI 0.46.4 lists them.
const BatchImages = Graph.node("BatchImagesNode", {
  inputs: { images: Graph.autogrow(Graph.link("IMAGE"), { names: { prefix: "image", max: 50 }, min: 2 }) },
  outputs: [["IMAGE", "IMAGE"]]
})
const StringFormat = Graph.node("StringFormat", {
  inputs: {
    values: Graph.autogrow(Graph.link("*"), { names: ["a", "b", "c"], min: 0 }),
    f_string: Graph.string({ default: "{a}" })
  },
  outputs: [["STRING", "STRING"]]
})
// ReferenceMultiLatent's images, whose template is optional.
const References = Graph.node("ReferenceMultiLatent", {
  inputs: {
    images: Graph.autogrow(Graph.optional(Graph.link("IMAGE")), { names: { prefix: "image_", max: 4 }, min: 1 })
  },
  outputs: []
})

describe("Graph.autogrow", () => {
  it("sends each value of a list as the copy of its template at that place, leaving out the ones not given", () => {
    const workflow = Graph.build((graph) => {
      const cat = graph.add(Nodes.LoadImage, { image: "cat.png" })
      graph.add(BatchImages, { images: [cat.IMAGE, cat.IMAGE, undefined, cat.IMAGE] })
      graph.add(StringFormat, { values: [cat.IMAGE, undefined, cat.MASK] })
      graph.add(StringFormat, { values: { c: cat.MASK, a: cat.IMAGE }, f_string: "{a}{c}" })
    })
    assert.deepStrictEqual(workflow["2"]?.inputs, {
      "images.image0": ["1", 0],
      "images.image1": ["1", 0],
      "images.image3": ["1", 0]
    })
    assert.deepStrictEqual(workflow["3"]?.inputs, { "values.a": ["1", 0], "values.c": ["1", 1], f_string: "{a}" })
    assert.deepStrictEqual(workflow["4"]?.inputs, { "values.c": ["1", 1], "values.a": ["1", 0], f_string: "{a}{c}" })
  })

  it("names the copies past a prefix's max as it would, which ComfyUI reads none of, and none past a list", () => {
    const Two = Graph.node("Two", {
      inputs: { images: Graph.autogrow(Graph.link("IMAGE"), { names: { prefix: "image", max: 2 } }) },
      outputs: []
    })
    // Names known only at run time, so the types do not count them.
    const names: ReadonlyArray<string> = ["a"]
    const Listed = Graph.node("Listed", {
      inputs: { values: Graph.autogrow(Graph.string(), { names }) },
      outputs: []
    })
    const loose: ReadonlyArray<string> = ["x", "y"]
    const workflow = Graph.build((graph) => {
      const cat = graph.node("LoadImage", { image: "cat.png" })
      graph.add(Two, { images: [cat.output(0), cat.output(0), cat.output(0)] })
      graph.add(Listed, { values: loose })
    })
    assert.deepStrictEqual(Record.keys(workflow["2"]?.inputs ?? {}), [
      "images.image0",
      "images.image1",
      "images.image2"
    ])
    assert.deepStrictEqual(workflow["3"]?.inputs, { "values.a": "x" })
  })
})

// LoadLoraModel's loras, as ComfyUI 0.46.4 lists it (without its tooltips).
const LoadLoras = Graph.node("LoadLoraModel", {
  inputs: {
    model: Graph.link("MODEL"),
    loras: Graph.dynamicGroup(
      { lora_name: Graph.file(), strength: Graph.float({ default: 1, min: -100, max: 100 }) },
      { min: 1, max: 20 }
    )
  },
  outputs: [["MODEL", "MODEL"]]
})

describe("Graph.dynamicGroup", () => {
  it("sends each row's fields under the row's index, at their defaults when left out", () => {
    const workflow = Graph.build((graph) => {
      const checkpoint = graph.add(Nodes.CheckpointLoaderSimple, { ckpt_name: "base.safetensors" })
      graph.add(LoadLoras, {
        model: checkpoint.MODEL,
        loras: [{ lora_name: "detail.safetensors" }, { lora_name: "style.safetensors", strength: 0.5 }]
      })
    })
    assert.deepStrictEqual(workflow["2"]?.inputs, {
      model: ["1", 0],
      "loras.0.lora_name": "detail.safetensors",
      "loras.0.strength": 1,
      "loras.1.lora_name": "style.safetensors",
      "loras.1.strength": 0.5
    })
    assert.deepStrictEqual([LoadLoras.inputs.loras.min, LoadLoras.inputs.loras.max], [1, 20])
    assert.deepStrictEqual(
      [Graph.dynamicGroup({ x: Graph.int() }).min, Graph.dynamicGroup({ x: Graph.int() }).max],
      [0, 20]
    )
  })
})

describe("Graph.Builder.memo", () => {
  it("returns the node already added with the same class and inputs, whatever its title or how it was added", () => {
    const { result, workflow } = Graph.buildWith((graph) => {
      const checkpoint = graph.add(Nodes.CheckpointLoaderSimple, { ckpt_name: "base.safetensors" })
      const again = graph.memo(Nodes.CheckpointLoaderSimple, { ckpt_name: "base.safetensors" }, { title: "Other" })
      const other = graph.memo(Nodes.CheckpointLoaderSimple, { ckpt_name: "other.safetensors" })
      const cat = graph.memo(Nodes.CLIPTextEncode, { text: "a cat", clip: checkpoint.CLIP })
      // The same link, from the node memo returned.
      const sameCat = graph.memo(Nodes.CLIPTextEncode, { text: "a cat", clip: again.CLIP })
      // Another node's output is another input.
      const otherCat = graph.memo(Nodes.CLIPTextEncode, { text: "a cat", clip: other.CLIP })
      return Array.map([checkpoint, again, other, cat, sameCat, otherCat], (handle) => Graph.nodeId(handle))
    })
    assert.deepStrictEqual(result, ["1", "1", "2", "3", "3", "4"])
    assert.deepStrictEqual(Record.keys(workflow), ["1", "2", "3", "4"])
  })
})

describe("Graph.Builder.scope", () => {
  it("puts the titles of the nodes added within under its name, within the scopes it is in", () => {
    const workflow = Graph.build((graph) => {
      const photo = graph.add(Nodes.LoadImage, { image: "cat.png" }, { title: "Photo" })
      graph.scope("upscale", (upscale) => {
        upscale.add(Nodes.ImageScaleBy, { image: photo.IMAGE })
        upscale.scope("second", (second) => second.node("ImageInvert", { image: photo.IMAGE }, { title: "Invert" }))
      })
      graph.add(Nodes.SaveImage, { images: photo.IMAGE })
    })
    assert.deepStrictEqual(
      Array.map(Record.values(workflow), ({ _meta: meta }) => meta?.title),
      ["Photo", "upscale/Upscale Image By", "upscale/second/Invert", "Save Image"]
    )
  })

  it("takes a DynamicCombo's option from the key that holds inputs, not one left undefined", () => {
    // Typed as any class: only without `exactOptionalPropertyTypes` do the types take an `undefined`.
    const Save: Graph.Node = Graph.node("Save", {
      inputs: {
        format: Graph.dynamicCombo({ png: { level: Graph.int({ default: 6 }) }, exr: { depth: Graph.int() } })
      },
      outputs: []
    })
    const workflow = Graph.build((graph) => {
      graph.add(Save, { format: { png: undefined, exr: { depth: 16 } } })
    })
    assert.deepStrictEqual(workflow["1"]?.inputs, { format: "exr", "format.depth": 16 })
  })

  it("remembers a node, and names it by its content, whatever the order of the names it is given", () => {
    const Switch = Graph.node("Switch", {
      inputs: { slot: Graph.dynamic("COMFY_DYNAMICSLOT_V3") },
      outputs: [["OUT", "*"]]
    })
    const { result } = Graph.buildWith((graph) => [
      graph.memo(Switch, { "slot.a": 1, "slot.b": 2 }),
      graph.memo(Switch, { "slot.b": 2, "slot.a": 1 }),
      graph.memo(Switch, { "slot.a": 2, "slot.b": 1 })
    ])
    assert.deepStrictEqual(
      Array.map(result, (handle) => Graph.nodeId(handle)),
      ["1", "1", "2"]
    )
    assert.deepStrictEqual(idsOf({ a: 1, b: 2 }), idsOf({ b: 2, a: 1 }))
  })

  it("returns what its function returns", () => {
    const { result } = Graph.buildWith((graph) =>
      graph.scope("load", (scoped) => scoped.add(Nodes.LoadImage, { image: "cat.png" }))
    )
    assert.strictEqual(Graph.nodeId(result.MASK), "1")
  })
})

// A photo scaled three times, two of them under the same title with a dot in
// it; `extra` adds another photo first, which none of them reads.
const chain = (graph: Graph.Builder, extra: boolean) => {
  if (extra) {
    graph.add(Nodes.LoadImage, { image: "dog.png" })
  }
  const photo = graph.add(Nodes.LoadImage, { image: "cat.png" })
  graph.scope("pass", (scoped) => scoped.add(Nodes.ImageScaleBy, { image: photo.IMAGE, scale_by: 2 }))
  graph.add(Nodes.ImageScaleBy, { image: photo.IMAGE, scale_by: 2 }, { title: "Upscale.Image By" })
  graph.add(Nodes.ImageScaleBy, { image: photo.IMAGE, scale_by: 2 }, { title: "Upscale.Image By" })
}

// The ids of a node of `inputs`, named by its content.
const idsOf = (inputs: Readonly<Record<string, unknown>>) =>
  Record.keys(Graph.build((graph) => void graph.node("Note", inputs), { ids: "content" }))

describe("Graph.build ids", () => {
  it("names nodes by their titles, with their scopes, numbering repeats and keeping names free of dots", () => {
    const workflow = Graph.build((graph) => chain(graph, false), { ids: "semantic" })
    assert.deepStrictEqual(Record.keys(workflow), [
      "Load Image",
      "pass/Upscale Image By",
      "Upscale_Image By",
      "Upscale_Image By_2"
    ])
    assert.deepStrictEqual(workflow["pass/Upscale Image By"]?.inputs.image, ["Load Image", 0])
  })

  it("names nodes by their content, so a node keeps its id when another it does not read from is added", () => {
    const one = Graph.build((graph) => chain(graph, false), { ids: "content" })
    const two = Graph.build((graph) => chain(graph, true), { ids: "content" })
    for (const id of Record.keys(one)) {
      assert.deepStrictEqual(two[id], one[id], id)
    }
    assert.strictEqual(Record.keys(two).length, 5)
    const [photo, , titled, repeated] = Record.keys(one)
    assert.match(photo ?? "", /^[0-9a-f]{8}$/)
    // The same class, title and inputs: the hash again, numbered.
    assert.strictEqual(repeated, `${titled}_2`)
    // A link names the hash of the node it reads from.
    assert.deepStrictEqual(one[titled ?? ""]?.inputs.image, [photo, 0])
    // A node whose input changes gets another id.
    const changed = Graph.build(
      (graph) => {
        graph.add(Nodes.LoadImage, { image: "bird.png" })
      },
      { ids: "content" }
    )
    assert.notDeepEqual(Record.keys(changed), [photo])
  })
})

describe("Graph.nodeId", () => {
  it("reads the id of a node, with no output or with some, and of each of its outputs", () => {
    const { result, workflow } = Graph.buildWith((graph) => {
      const photo = graph.add(Nodes.LoadImage, { image: "cat.png" })
      const untyped = graph.node("ImageInvert", { image: photo.IMAGE })
      const saved = graph.add(Nodes.SaveImage, { images: untyped.output(0) })
      return { photo, untyped, saved }
    })
    assert.deepStrictEqual(Record.keys(workflow), ["1", "2", "3"])
    assert.deepStrictEqual(
      [
        Graph.nodeId(result.photo),
        Graph.nodeId(result.photo.MASK),
        Graph.nodeId(result.untyped),
        Graph.nodeId(result.untyped.output(0)),
        Graph.nodeId(result.saved)
      ],
      ["1", "1", "2", "2", "3"]
    )
    // The id is no input: a handle passed as one is still its output.
    assert.deepStrictEqual(workflow["3"]?.inputs, { images: ["2", 0], filename_prefix: "ComfyUI" })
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
    // @ts-expect-error not one of the upscale methods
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
export const undefinedOptions = (given: {
  readonly title: string | undefined
  readonly int: { readonly default: 5 } | undefined
  readonly float: { readonly default: 1.5 } | undefined
  readonly string: { readonly default: "a" } | undefined
  readonly boolean: { readonly default: false } | undefined
  readonly combo: { readonly default: "a" } | undefined
  readonly unionInt: { readonly default: 5 } | { readonly min: 0 }
  readonly bothDefaults: { readonly default: 5 } | { readonly default: 10 }
}) => {
  const { title } = given
  const FromSpecs = fromSpecs(title, undefined, undefined)
  // Options that may be undefined, or a union where one branch lacks a default, may give no default, so `add` asks
  // for the input.
  const seed: Graph.Input<number | Graph.Output<"INT">> = Graph.int(given.int)
  const cfg: Graph.Input<number | Graph.Output<"FLOAT">> = Graph.float(given.float)
  const text: Graph.Input<string | Graph.Output<"STRING">> = Graph.string(given.string)
  const flag: Graph.Input<boolean | Graph.Output<"BOOLEAN">> = Graph.boolean(given.boolean)
  const method: Graph.Combo<readonly ["a", "b"]> = Graph.combo(["a", "b"], given.combo)
  const steps: Graph.Input<number | Graph.Output<"INT">> = Graph.int(given.unionInt)
  const batch: Graph.Input<number | Graph.Output<"INT">, true> = Graph.int(given.bothDefaults)
  const omitted: Graph.Input<number | Graph.Output<"INT">, false> = Graph.int()
  const explicit: Graph.Input<number | Graph.Output<"INT">, false> = Graph.int(undefined)
  const MaybeSeed = Graph.node("MaybeSeed", { inputs: { seed: Graph.int(given.int) }, outputs: [] })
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
  // A combo's options are its exact literal choices, in a generated class or through optional.
  expectTypeOf(Nodes.ImageScaleBy.inputs.upscale_method.options).toEqualTypeOf<
    readonly ["nearest-exact", "bilinear", "area"]
  >()
  expectTypeOf(Device.inputs.device.options).toEqualTypeOf<readonly ["default", "cpu"]>()
  return Graph.build((graph) => {
    // An optional combo can still be left out, and still takes only its choices.
    graph.add(Device, {})
    graph.add(Device, { device: "cpu" })
    // @ts-expect-error "gpu" is not one of the choices
    graph.add(Device, { device: "gpu" })
  })
}

const Remesh = Graph.node("Remesh", {
  inputs: {
    sign_mode: Graph.optional(Graph.dynamicCombo({ solid: {}, hollow: { fill: Graph.int({ min: 0 }) } }))
  },
  outputs: []
})

// Never run: each line is checked by the compiler.
export const dynamicCombos = () => {
  // A DynamicCombo's options are its literal keys, in its class or through optional.
  const formats: ReadonlyArray<"png" | "exr" | "avif"> = SaveImageAdvanced.inputs.format.options
  const modes: ReadonlyArray<"solid" | "hollow"> = Remesh.inputs.sign_mode.options
  return [
    formats,
    modes,
    Graph.build((graph) => {
      const photo = graph.add(Nodes.LoadImage, { image: "cat.png" })
      const untyped = graph.node("PrimitiveNode", {}).output(0)
      graph.add(SaveImageAdvanced, { images: photo.IMAGE, format: { exr: { bit_depth: "16-bit float" } } })
      graph.add(SaveImageAdvanced, { images: photo.IMAGE, format: { avif: { save_mode: "still images" } } })
      // @ts-expect-error the option decides which inputs follow, so it must be given
      graph.add(SaveImageAdvanced, { images: photo.IMAGE })
      // @ts-expect-error the inputs an option adds are given with it, not by dotted name
      graph.add(SaveImageAdvanced, { images: photo.IMAGE, format: "png", "format.bit_depth": "8-bit" })
      // @ts-expect-error "gif" is not one of the options
      graph.add(SaveImageAdvanced, { images: photo.IMAGE, format: "gif" })
      // @ts-expect-error avif needs its save mode, so it cannot be given by its key alone
      graph.add(SaveImageAdvanced, { images: photo.IMAGE, format: "avif" })
      // @ts-expect-error "8-bit" is not one of exr's bit depths
      graph.add(SaveImageAdvanced, { images: photo.IMAGE, format: { exr: { bit_depth: "8-bit" } } })
      // @ts-expect-error one option at a time
      graph.add(SaveImageAdvanced, { images: photo.IMAGE, format: { png: {}, exr: {} } })
      // @ts-expect-error ComfyUI matches a link against no key, so it takes none, even one of any type
      graph.add(SaveImageAdvanced, { images: photo.IMAGE, format: untyped })
      // An optional one can be left out, and still takes only its options.
      graph.add(Remesh, {})
      graph.add(Remesh, { sign_mode: "solid" })
      graph.add(Remesh, { sign_mode: { hollow: { fill: 20 } } })
      // @ts-expect-error hollow needs its fill
      graph.add(Remesh, { sign_mode: "hollow" })
      // @ts-expect-error "open" is not one of the options
      graph.add(Remesh, { sign_mode: "open" })
    })
  ]
}

// Never run: each line is checked by the compiler.
export const autogrows = () =>
  Graph.build((graph) => {
    const photo = graph.add(Nodes.LoadImage, { image: "cat.png" })
    const text = graph.node("PrimitiveString", { value: "cat" }).output(0)
    graph.add(BatchImages, { images: [photo.IMAGE, photo.IMAGE] })
    // @ts-expect-error the first two images are required
    graph.add(BatchImages, {})
    // @ts-expect-error a mask is not an image
    graph.add(BatchImages, { images: [photo.IMAGE, photo.MASK] })
    // @ts-expect-error its copies are given in a list, not by dotted name
    graph.add(BatchImages, { images: [photo.IMAGE], "images.image1": photo.IMAGE })
    // Values named from a list: by place, up to as many as it names, or by name.
    graph.add(StringFormat, {})
    graph.add(StringFormat, { values: [text, photo.IMAGE, photo.MASK] })
    graph.add(StringFormat, { values: { b: text } })
    // @ts-expect-error it names three
    graph.add(StringFormat, { values: [text, text, text, text] })
    // @ts-expect-error "d" is not one of its names
    graph.add(StringFormat, { values: { d: text } })
    // A template that is optional makes every copy optional.
    graph.add(References, {})
  })

// Never run: each line is checked by the compiler.
export const dynamicGroups = () =>
  Graph.build((graph) => {
    const checkpoint = graph.add(Nodes.CheckpointLoaderSimple, { ckpt_name: "base.safetensors" })
    graph.add(LoadLoras, { model: checkpoint.MODEL, loras: [{ lora_name: "a.safetensors", strength: 0.8 }] })
    // @ts-expect-error at least one row
    graph.add(LoadLoras, { model: checkpoint.MODEL })
    // @ts-expect-error a row's lora_name has no default
    graph.add(LoadLoras, { model: checkpoint.MODEL, loras: [{ strength: 0.8 }] })
    // @ts-expect-error strength is a number
    graph.add(LoadLoras, { model: checkpoint.MODEL, loras: [{ lora_name: "a.safetensors", strength: "high" }] })
    const Rows = Graph.node("Rows", {
      inputs: { rows: Graph.dynamicGroup({ x: Graph.int({ default: 0 }) }) },
      outputs: []
    })
    // A group from no rows can be left out.
    graph.add(Rows, {})
    graph.add(Rows, { rows: [{}, { x: 2 }] })
  })

const Join = Graph.node("Join", {
  inputs: { slot: Graph.optional(Graph.dynamic("COMFY_DYNAMICSLOT_V3")) },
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
  const mixed = Array.map([Graph.dynamic("COMFY_DYNAMICSLOT_V3"), Graph.combo(["default", "cpu"])], (input) =>
    Graph.optional(input)
  )
  const narrowed: ReadonlyArray<"Dynamic" | readonly ["default", "cpu"]> = Array.map(mixed, (input) =>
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
      graph.add(Join, { "slot.value0": "a cat" })
      // @ts-expect-error a dynamic input it cannot check takes nothing under its own name
      graph.add(Join, { slot: "a cat" })
    })
  ]
}

// A workflow someone saved, and a class to put between its loader and sampler.
const saved = Result.getOrThrow(Schema.decodeUnknownResult(ApiWorkflow.Nodes)(Samples.txt2img))
const LoraLoader = Graph.node("LoraLoaderModelOnly", {
  inputs: { model: Graph.link("MODEL"), lora_name: Graph.file(), strength_model: Graph.float({ default: 1 }) },
  outputs: [["MODEL", "MODEL"]]
})
const loader = Result.getOrThrow(Graph.findSingle(saved, Nodes.CheckpointLoaderSimple))
const modelOf = (workflow: ApiWorkflow.Nodes, id: string) => workflow[id]?.inputs["model"]

const foundIn = (found: Result.Result<unknown, ApiWorkflow.SingleNodeNotFound>) =>
  Result.match(found, { onSuccess: () => undefined, onFailure: (error) => error.ids })

describe("Graph.findSingle", () => {
  it("gives the one node of a class, or the one a filter picks, with typed outputs", () => {
    assert.strictEqual(Graph.nodeId(loader), "4")
    expectTypeOf(loader.CLIP).toEqualTypeOf<Graph.Output<"CLIP">>()
    const negative = Graph.findSingle(saved, Nodes.CLIPTextEncode, { title: "Negative" })
    assert.deepStrictEqual(
      Result.map(negative, (node) => Graph.nodeId(node)),
      Result.succeed("7")
    )
    const byId = Graph.findSingle(saved, Nodes.CLIPTextEncode, (_, id) => id === "6")
    assert.deepStrictEqual(
      Result.map(byId, (node) => Graph.nodeId(node)),
      Result.succeed("6")
    )
  })

  it("fails with the ids it found when there is none or several, and finds no node of another class", () => {
    assert.deepStrictEqual(foundIn(Graph.findSingle(saved, LoraLoader)), [])
    assert.deepStrictEqual(foundIn(Graph.findSingle(saved, Nodes.CLIPTextEncode)), ["6", "7"])
    // The title is the sampler's.
    assert.deepStrictEqual(foundIn(Graph.findSingle(saved, Nodes.VAEDecode, { title: "KSampler" })), [])
  })
})

describe("Graph.build onto", () => {
  it("adds nodes under ids the workflow does not use, and leaves its nodes and the workflow given as they were", () => {
    const before = structuredClone(saved)
    const { result, workflow } = Graph.buildWith(
      (graph) =>
        Array.makeBy(4, (index) =>
          Graph.nodeId(graph.add(LoraLoader, { model: loader.MODEL, lora_name: `${index}.safetensors` }))
        ),
      { onto: saved }
    )
    // The workflow has 3 to 9.
    assert.deepStrictEqual(result, ["1", "2", "10", "11"])
    assert.deepStrictEqual(
      Record.filter(workflow, (_, id) => Record.has(saved, id)),
      saved
    )
    assert.deepStrictEqual(saved, before)
  })

  it("keeps ids free of the workflow's own when they are titles", () => {
    const photo = Graph.build((graph) => graph.node("LoadImage", { image: "a.png" }), { ids: "semantic" })
    const both = Graph.build((graph) => graph.node("LoadImage", { image: "b.png" }), { ids: "semantic", onto: photo })
    assert.deepStrictEqual(Record.keys(both), ["LoadImage", "LoadImage_2"])
  })

  it("lets memo find the workflow's nodes", () => {
    const { result, workflow } = Graph.buildWith(
      (graph) => graph.memo(Nodes.CheckpointLoaderSimple, { ckpt_name: "v1-5-pruned-emaonly.safetensors" }),
      { onto: saved }
    )
    assert.strictEqual(Graph.nodeId(result), "4")
    assert.deepStrictEqual(workflow, saved)
  })
})

describe("Graph.Builder.replaceUses", () => {
  it("puts a node between an output and what reads it, and changes nothing else", () => {
    const workflow = Graph.build(
      (graph) =>
        graph.replaceUses(loader.MODEL, graph.add(LoraLoader, { model: loader.MODEL, lora_name: "a.safetensors" })),
      { onto: saved }
    )
    assert.deepStrictEqual(modelOf(workflow, "1"), ["4", 0])
    const { added, changed, removed } = ApiWorkflow.diff(saved, workflow)
    assert.deepStrictEqual([added, removed], [["1"], []])
    assert.deepStrictEqual(
      Array.map(changed, ({ before, inputs }) => ({ before, inputs })),
      [{ before: "3", inputs: [{ input: "model", before: ["4", 0], after: ["1", 0] }] }]
    )
  })

  it("leaves every node the new output comes from, and one added afterwards, reading what they were given", () => {
    const workflow = Graph.build(
      (graph) => {
        const first = graph.add(LoraLoader, { model: loader.MODEL, lora_name: "a.safetensors" })
        const second = graph.add(LoraLoader, { model: first, lora_name: "b.safetensors" })
        graph.replaceUses(loader.MODEL, second)
        graph.add(LoraLoader, { model: loader.MODEL, lora_name: "c.safetensors" })
      },
      { onto: saved }
    )
    assert.deepStrictEqual(
      Array.map(["1", "2", "3", "10"], (id) => modelOf(workflow, id)),
      [
        ["4", 0],
        ["1", 0],
        ["2", 0],
        ["4", 0]
      ]
    )
    // Done again with a node the workflow has by now, it still makes no loop.
    const again = Graph.build(
      (graph) => {
        const second = Graph.findSingle(workflow, LoraLoader, (node) => node.inputs["lora_name"] === "b.safetensors")
        graph.replaceUses(loader.MODEL, Result.getOrThrow(second))
      },
      { onto: workflow }
    )
    assert.deepStrictEqual(
      Array.map(["1", "2", "3", "10"], (id) => modelOf(again, id)),
      [
        ["4", 0],
        ["1", 0],
        ["2", 0],
        ["2", 0]
      ]
    )
  })

  it("replaces one output of a node, not its others", () => {
    const workflow = Graph.build(
      (graph) => {
        const other = graph.add(Nodes.CheckpointLoaderSimple, { ckpt_name: "other.safetensors" })
        graph.replaceUses(loader.CLIP, other.CLIP)
      },
      { onto: saved }
    )
    assert.deepStrictEqual(
      [workflow["6"]?.inputs["clip"], workflow["7"]?.inputs["clip"]],
      [
        ["1", 1],
        ["1", 1]
      ]
    )
    assert.deepStrictEqual(
      [modelOf(workflow, "3"), workflow["8"]?.inputs["vae"]],
      [
        ["4", 0],
        ["4", 2]
      ]
    )
  })

  it("makes memo compare a node by the inputs it has now", () => {
    const { result } = Graph.buildWith((graph) => {
      const base = graph.memo(Nodes.CheckpointLoaderSimple, { ckpt_name: "base.safetensors" })
      const read = { model: base.MODEL, lora_name: "a.safetensors" }
      const first = graph.memo(LoraLoader, read)
      const other = graph.add(Nodes.CheckpointLoaderSimple, { ckpt_name: "other.safetensors" })
      graph.replaceUses(base.MODEL, other.MODEL)
      return Array.map(
        [first, graph.memo(LoraLoader, { ...read, model: other.MODEL }), graph.memo(LoraLoader, read)],
        (handle) => Graph.nodeId(handle)
      )
    })
    assert.deepStrictEqual(result, ["2", "2", "4"])
  })
})

// Compile errors, never run.
export const wrongTypesOnto = () =>
  Graph.build(
    (graph) => {
      const lora = graph.add(LoraLoader, { model: loader.MODEL, lora_name: "a.safetensors" })
      // @ts-expect-error a CLIP the workflow has does not go where a MODEL goes
      graph.add(LoraLoader, { model: loader.CLIP, lora_name: "a.safetensors" })
      // @ts-expect-error what reads a CLIP does not read a MODEL
      graph.replaceUses(loader.CLIP, lora)
    },
    { onto: saved }
  )
