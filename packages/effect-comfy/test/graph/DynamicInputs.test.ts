/**
 * Inputs that expand into others (ComfyUI's V3 dynamic inputs): a DynamicCombo,
 * an Autogrow and a DynamicGroup, given as values of their own and sent under
 * the dotted names ComfyUI reads.
 */
import { assert, describe, it } from "@effect/vitest"
import { Graph } from "../../src/graph/index.ts"
import * as Nodes from "../fixtures/nodes.ts"
import { BatchImages, LoadLoras, References, Remesh, SaveImageAdvanced } from "./dynamicClasses.ts"
import { sent } from "./workflows.ts"

type Inputs = Readonly<Record<string, unknown>>

const { IMAGE: image, MASK: mask } = Nodes.LoadImage({ image: "cat.png" })

// What an input reads from that node.
const [fromImage, fromMask] = [
  ["1", 0],
  ["1", 1]
]

describe("A DynamicCombo", () => {
  it.each<readonly [what: string, node: Graph.Called, inputs: Inputs]>([
    [
      "an option by its key, with the defaults of the inputs it adds",
      SaveImageAdvanced({ images: image, format: "png" }),
      { images: fromImage, format: "png", "format.bit_depth": "8-bit", "format.channels": "auto" }
    ],
    [
      "an option with some of its inputs",
      SaveImageAdvanced({ images: image, format: { exr: { bit_depth: "32-bit float" } } }),
      { images: fromImage, format: "exr", "format.bit_depth": "32-bit float" }
    ],
    [
      "an option within an option",
      SaveImageAdvanced({ images: image, format: { avif: { crf: 30, save_mode: { animated: { fps: 12 } } } } }),
      {
        images: fromImage,
        format: "avif",
        "format.crf": 30,
        "format.save_mode": "animated",
        "format.save_mode.fps": 12,
        "format.save_mode.loop_count": 0
      }
    ],
    ["nothing for an optional one left out", Remesh(), {}]
  ])("is sent as %s", (_what, node, inputs) => {
    assert.deepStrictEqual(sent(node), inputs)
  })

  // Values the types refuse, which code without them may give.
  it.each<readonly [what: string, format: unknown, inputs: Inputs]>([
    [
      "the option whose key holds inputs, not one left undefined",
      { png: undefined, exr: { bit_depth: "32-bit float" } },
      { format: "exr", "format.bit_depth": "32-bit float" }
    ],
    ["an option it does not have, for ComfyUI or Graph.validate to name", "gif", { format: "gif" }],
    ["that option's inputs too", { gif: { colors: 256 } }, { format: "gif", "format.colors": 256 }],
    ["nothing for what names no option", 7, {}]
  ])("sends %s", (_what, format, inputs) => {
    const Save: Graph.Node = SaveImageAdvanced
    const workflow = Graph.build((graph) => void graph.add(Save, { images: undefined, format }))
    assert.deepStrictEqual(workflow["1"]?.inputs, inputs)
  })
})

const StringFormat = Graph.node("StringFormat", {
  inputs: { values: Graph.autogrow(Graph.link("*"), { names: ["a", "b", "c"], min: 0 }) },
  outputs: [["STRING", "STRING"]]
})

const ManyFiles = Graph.node("ManyFiles", {
  inputs: { files: Graph.autogrow(Graph.file({ multiselect: true }), { names: ["a", "b"] }) },
  outputs: []
})

// Names and values that only running the code tells, so the types count neither.
const names: ReadonlyArray<string> = ["a"]
const texts: ReadonlyArray<string> = ["x", "y"]
const Listed = Graph.node("Listed", { inputs: { values: Graph.autogrow(Graph.string(), { names }) }, outputs: [] })

describe("An Autogrow", () => {
  it.each<readonly [what: string, node: Graph.Called, inputs: Inputs]>([
    [
      "each value of a list as the copy at its place, leaving out those not given",
      BatchImages({ images: [image, undefined, image] }),
      { "images.image0": fromImage, "images.image2": fromImage }
    ],
    [
      "the copies past its prefix's max under the names they would have, which ComfyUI does not read",
      BatchImages({ images: [image, image, image, image] }),
      {
        "images.image0": fromImage,
        "images.image1": fromImage,
        "images.image2": fromImage,
        "images.image3": fromImage
      }
    ],
    [
      "a list by the names it is given",
      StringFormat({ values: [image, undefined, mask] }),
      { "values.a": fromImage, "values.c": fromMask }
    ],
    [
      "values by name",
      StringFormat({ values: { c: mask, a: image } }),
      { "values.c": fromMask, "values.a": fromImage }
    ],
    [
      "a list for one copy wrapped, in a list of them",
      ManyFiles({ files: [["x.png", "y.png"]] }),
      { "files.a": { __value__: ["x.png", "y.png"] } }
    ],
    [
      "a list for one copy wrapped, by its name",
      ManyFiles({ files: { a: undefined, b: ["x.png"] } }),
      { "files.b": { __value__: ["x.png"] } }
    ],
    ["none of the values past its last name", Listed({ values: texts }), { "values.a": "x" }],
    ["nothing when it is left out", StringFormat(), {}]
  ])("is sent as %s", (_what, node, inputs) => {
    assert.deepStrictEqual(sent(node), inputs)
  })
})

const Rows = Graph.node("Rows", {
  inputs: { rows: Graph.dynamicGroup({ x: Graph.int({ default: 0 }) }) },
  outputs: []
})

const { MODEL: model } = Nodes.CheckpointLoaderSimple({ ckpt_name: "base.safetensors" })

describe("A DynamicGroup", () => {
  it.each<readonly [what: string, node: Graph.Called, inputs: Inputs]>([
    [
      "each row's fields under its index, at their defaults when left out",
      LoadLoras({ model, loras: [{ lora_name: "a.safetensors" }, { lora_name: "b.safetensors", strength: 0.5 }] }),
      {
        model: ["1", 0],
        "loras.0.lora_name": "a.safetensors",
        "loras.0.strength": 1,
        "loras.1.lora_name": "b.safetensors",
        "loras.1.strength": 0.5
      }
    ],
    ["nothing when it is left out", Rows(), {}]
  ])("is sent as %s", (_what, node, inputs) => {
    assert.deepStrictEqual(sent(node), inputs)
  })

  it("has from no rows to 20 unless it says otherwise", () => {
    const { max, min } = Rows.inputs.rows
    assert.deepStrictEqual({ max, min }, { max: 20, min: 0 })
    assert.strictEqual(LoadLoras.inputs.loras.min, 1)
  })
})

// The rest is never run: each line is checked by the compiler.

export const dynamicCombos = () => {
  const formats: ReadonlyArray<"png" | "exr" | "avif"> = SaveImageAdvanced.inputs.format.options
  const modes: ReadonlyArray<"solid" | "hollow"> = Remesh.inputs.sign_mode.options
  SaveImageAdvanced({ images: image, format: { avif: { save_mode: "still images" } } })
  // @ts-expect-error the option decides which inputs follow, so it must be given
  SaveImageAdvanced({ images: image })
  // @ts-expect-error the inputs an option adds are given with it, not by dotted name
  SaveImageAdvanced({ images: image, format: "png", "format.bit_depth": "8-bit" })
  // @ts-expect-error "gif" is not one of the options
  SaveImageAdvanced({ images: image, format: "gif" })
  // @ts-expect-error avif needs its save mode, so it cannot be given by its key alone
  SaveImageAdvanced({ images: image, format: "avif" })
  // @ts-expect-error "8-bit" is not one of exr's bit depths
  SaveImageAdvanced({ images: image, format: { exr: { bit_depth: "8-bit" } } })
  // @ts-expect-error one option at a time
  SaveImageAdvanced({ images: image, format: { png: {}, exr: {} } })
  // @ts-expect-error ComfyUI matches a link against no key, so it takes none, even one of any type
  SaveImageAdvanced({ images: image, format: Graph.unchecked("PrimitiveNode").output(0) })
  Remesh({ sign_mode: "solid" })
  Remesh({ sign_mode: { hollow: { fill: 20 } } })
  // @ts-expect-error hollow needs its fill
  Remesh({ sign_mode: "hollow" })
  // @ts-expect-error "open" is not one of the options
  Remesh({ sign_mode: "open" })
  return [formats, modes]
}

export const autogrows = () => {
  // @ts-expect-error the first two images are required
  BatchImages()
  // @ts-expect-error a mask is not an image
  BatchImages({ images: [image, mask] })
  // @ts-expect-error a node is no list of its outputs
  BatchImages({ images: BatchImages({ images: [image, image] }) })
  // @ts-expect-error its copies are given in a list, not by dotted name
  BatchImages({ images: [image], "images.image1": image })
  StringFormat({ values: { b: mask } })
  // @ts-expect-error it names three
  StringFormat({ values: [image, image, image, image] })
  // @ts-expect-error "d" is not one of its names
  StringFormat({ values: { d: image } })
  // A template that is optional makes every copy optional.
  References()
}

export const dynamicGroups = () => {
  // @ts-expect-error at least one row
  LoadLoras({ model })
  // @ts-expect-error a row's lora_name has no default
  LoadLoras({ model, loras: [{ strength: 0.8 }] })
  // @ts-expect-error strength is a number
  LoadLoras({ model, loras: [{ lora_name: "a.safetensors", strength: "high" }] })
  Rows({ rows: [{}, { x: 2 }] })
}

export const unreadable = () => {
  const Join = Graph.node("Join", {
    inputs: { slot: Graph.optional(Graph.dynamic("COMFY_DYNAMICSLOT_V3")) },
    outputs: []
  })
  Join({ "slot.value0": "a cat" })
  // @ts-expect-error a dynamic input it cannot check takes nothing under its own name
  Join({ slot: "a cat" })
}
