import { assert, describe, it } from "@effect/vitest"
import { Array, Option, String } from "effect"
import { AssetId, type ImageRef } from "../../../src/ComfySchema.ts"
import type { EditorWorkflow } from "../../../src/workflow/index.ts"
import {
  canonicalRef,
  filesNamedBy,
  fileRefOf,
  type FileSources,
  isAskedFor
} from "../../../src/pool/internal/uploads.ts"

describe("fileRefOf", () => {
  it("reads a name as ComfyUI reads an input's file name", () => {
    assert.deepStrictEqual(fileRefOf("cat.png"), Option.some({ filename: "cat.png", subfolder: "", type: "input" }))
    assert.deepStrictEqual(
      fileRefOf("pets/cats/cat.png"),
      Option.some({ filename: "cat.png", subfolder: "pets/cats", type: "input" })
    )
    assert.deepStrictEqual(
      fileRefOf("cat.png [output]"),
      Option.some({ filename: "cat.png", subfolder: "", type: "output" })
    )
    assert.deepStrictEqual(
      fileRefOf("pets/cat.png [temp]"),
      Option.some({ filename: "cat.png", subfolder: "pets", type: "temp" })
    )
    assert.deepStrictEqual(
      fileRefOf("cat.png [input]"),
      Option.some({ filename: "cat.png", subfolder: "", type: "input" })
    )
  })

  it("reads the separator of a ComfyUI on Windows", () => {
    assert.deepStrictEqual(
      fileRefOf("pets\\cats\\cat.png [output]"),
      Option.some({ filename: "cat.png", subfolder: "pets/cats", type: "output" })
    )
  })

  it("names no file for an empty name or a folder", () => {
    assert.isTrue(Option.isNone(fileRefOf("")))
    assert.isTrue(Option.isNone(fileRefOf("pets/")))
    assert.isTrue(Option.isNone(fileRefOf(" [output]")))
  })
})

const canonicalSubfolder = (subfolder: string) =>
  canonicalRef({ filename: "cat.png", subfolder, type: "input" }).subfolder

describe("canonicalRef", () => {
  it("writes a subfolder one way and strips any asset id", () => {
    assert.strictEqual(canonicalSubfolder("pets/"), "pets")
    assert.strictEqual(canonicalSubfolder("./pets//cats/"), "pets/cats")
    assert.strictEqual(canonicalSubfolder("pets\\cats"), "pets/cats")
    assert.strictEqual(canonicalSubfolder(""), "")
    assert.deepStrictEqual(
      canonicalRef({
        filename: "cat.png",
        subfolder: "pets/",
        type: "output",
        id: AssetId.make("00000000-0000-4000-8000-000000000000")
      }),
      { filename: "cat.png", subfolder: "pets", type: "output" }
    )
  })
})

describe("isAskedFor", () => {
  it("is true of a picture, a video, a sound and a 3D model, and not of a prompt or a checkpoint", () => {
    const loaded = [
      "cat.png",
      "CAT.FLAC",
      "cat.wav",
      "cat.mkv",
      "cat.avi",
      "cat.glb",
      "cat.fbx",
      "cat.ply",
      "cat.latent"
    ]
    const others = ["euler", "a cat, 4.5 stars", "v1.5.safetensors", "avi", "cat.avi.txt"]
    const asked = Array.filter([...loaded, ...others], (filename) =>
      isAskedFor({ filename, subfolder: "", type: "input" })
    )
    assert.deepStrictEqual(asked, loaded)
  })
})

const names = (refs: Option.Option<ReadonlyArray<ImageRef>>): ReadonlyArray<string> =>
  Array.sort(
    Array.map(
      Option.getOrElse(refs, () => []),
      (ref) => `${ref.type}:${ref.subfolder}:${ref.filename}`
    ),
    String.Order
  )

const load = (image: string, title?: string) => ({
  class_type: "LoadImage",
  inputs: { image },
  ...(title === undefined ? {} : { _meta: { title } })
})
const node = (id: number, image: string, title?: string) => ({
  id,
  type: "LoadImage",
  ...(title === undefined ? {} : { title }),
  widgets_values: [image]
})
const instance = (id: number) => ({ id, type: "sub" })
const photo = (value?: string) => ({ params: { photo: { input: "Photo.image", default: value } } })

describe("filesNamedBy", () => {
  it("reads an API workflow's node inputs, not its links, titles or classes", () => {
    const refs = filesNamedBy({
      workflow: {
        "1": {
          class_type: "Load/Class.png",
          inputs: { image: "cat.png", list: ["pets/dog.png"] },
          _meta: { title: "title.png" }
        },
        "2": { class_type: "Mask", inputs: { mask: "dog.png [temp]", from: ["1", 0] } }
      }
    })
    assert.deepStrictEqual(names(refs), ["input::cat.png", "input:pets:dog.png", "temp::dog.png"])
  })

  it("reads an editor workflow's widget values, its subgraphs' included", () => {
    const refs = filesNamedBy({
      workflow: {
        nodes: [{ id: 1, type: "LoadImage", title: "title.png", widgets_values: ["cat.png", "image"] }],
        links: [],
        definitions: {
          subgraphs: [{ id: "sub", nodes: [{ id: 2, type: "LoadImage", widgets_values: ["pets/dog.png"] }] }]
        }
      }
    })
    assert.deepStrictEqual(names(refs), ["input::cat.png", "input::image", "input:pets:dog.png"])
  })

  it("reads params however nested, and each file once", () => {
    const refs = filesNamedBy({ params: { image: "cat.png", more: { list: ["cat.png", 3, null] } } })
    assert.deepStrictEqual(names(refs), ["input::cat.png"])
  })

  const api = { "1": load("cat.png", "Photo"), "2": load("dog.png") }
  it.for<readonly [what: string, given: Omit<FileSources, "workflow">, files: ReadonlyArray<string>]>([
    ["by its address", { params: { "1.image": "fox.png" } }, ["dog.png", "fox.png"]],
    ["by its title", { params: { "Photo.image": "fox.png" } }, ["dog.png", "fox.png"]],
    ["by a name of the settings", { params: { photo: "fox.png" }, settings: photo() }, ["dog.png", "fox.png"]],
    ["by an upload", { uploads: ["Photo.image"] }, ["dog.png"]],
    ["by a default", { settings: photo("fox.png") }, ["dog.png", "fox.png"]],
    ["by a value before a default", { params: { photo: "a.png" }, settings: photo("b.png") }, ["a.png", "dog.png"]],
    ["by nothing, when another input is given", { params: { "1.mask": "fox.png" } }, ["cat.png", "dog.png", "fox.png"]],
    ["by nothing, when its value is undefined", { params: { "Photo.image": undefined } }, ["cat.png", "dog.png"]]
  ])("leaves out a file of a template that is replaced %s", ([, given, files]) => {
    const refs = filesNamedBy({ workflow: api, ...given })
    assert.deepStrictEqual(
      names(refs),
      Array.map(files, (file) => `input::${file}`)
    )
  })

  const editor = {
    nodes: [node(1, "cat.png", "Photo"), node(2, "dog.png"), { ...node(5, "in.png"), type: "sub" }],
    links: [],
    definitions: { subgraphs: [{ id: "sub", nodes: [node(12, "old.png", "Inner")] }] }
  }
  it.for<readonly [what: string, name: string, value: unknown, files: ReadonlyArray<string>]>([
    ["by its address", "1.image", "fox.png", ["dog.png", "fox.png", "in.png", "old.png"]],
    ["by its title", "Photo.image", "fox.png", ["dog.png", "fox.png", "in.png", "old.png"]],
    ["by nothing, when another input is given", "1.scale", 2, ["cat.png", "dog.png", "in.png", "old.png"]]
  ])("leaves out a file of an editor's template that is replaced %s", ([, name, value, files]) => {
    const refs = filesNamedBy({ workflow: editor, params: { [name]: value } })
    assert.deepStrictEqual(
      names(refs),
      Array.map(files, (file) => `input::${file}`)
    )
  })

  const cat = node(1, "cat.png", "Photo")
  const dog = node(2, "dog.png", "My")
  const both = "cat.png dog.png"
  type Nodes = ReadonlyArray<EditorWorkflow.Node>
  it.for<readonly [what: string, name: string, nodes: Nodes, inside: Nodes, kept: string]>([
    ["is the only one without a title", "Load Image.image", [cat, node(2, "dog.png")], [], "cat.png"],
    ["is one of two without a title", "Load Image.image", [node(1, "cat.png"), node(2, "dog.png")], [], both],
    ["has a title that starts as an address", "2.5D.image", [node(1, "cat.png", "2.5D"), dog], [], both],
    ["has a title that starts as another's", "My.Photo.image", [node(1, "cat.png", "My.Photo"), dog], [], both],
    ["may have it for another input", "Photo.image", [{ ...cat, type: "LoadPair" }, dog], [], both],
    ["gets another value", "Photo.upload", [cat, dog], [], both],
    ["has the id of one in a subgraph", "2.image", [node(2, "cat.png"), instance(5)], [dog], "dog.png"],
    ["is in a subgraph, which may be there twice", "5:2.image", [node(1, "cat.png"), instance(5)], [dog], both],
    ["is beside one that is muted", "Photo.image", [cat, dog, { ...node(3, "off.png"), mode: 2 }], [], "dog.png"]
  ])("leaves out only a file that is surely replaced, when its node %s", ([, name, nodes, inside, kept]) => {
    const definitions = { subgraphs: [{ id: "sub", nodes: inside }] }
    const refs = filesNamedBy({ workflow: { nodes, links: [], definitions }, uploads: [name] })
    assert.deepStrictEqual(
      names(refs),
      Array.map(String.split(kept, " "), (file) => `input::${file}`)
    )
  })

  it("goes by an address, though a node of an API workflow has it for a title", () => {
    const workflow = { "1": load("cat.png"), "2": load("dog.png", "1") }
    assert.deepStrictEqual(names(filesNamedBy({ workflow, uploads: ["1.image"] })), ["input::dog.png"])
  })

  it("reads nothing from a payload with too many values", () => {
    const huge = Array.makeBy(50_000, (i) => `${i}.png`)
    assert.isTrue(Option.isNone(filesNamedBy({ params: { huge } })))
    assert.isTrue(Option.isNone(filesNamedBy({ params: { deep: [[[huge]]] } })))
    assert.isTrue(Option.isSome(filesNamedBy({ params: { few: Array.take(huge, 100) } })))
  })
})
