import { assert, describe, it } from "@effect/vitest"
import { Array, Option, String } from "effect"
import { AssetId, type ImageRef } from "../../../src/ComfySchema.ts"
import { canonicalRef, filesNamedBy, fileRefOf, isAskedFor } from "../../../src/pool/internal/uploads.ts"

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

  it("reads nothing from a payload with too many values", () => {
    const huge = Array.makeBy(50_000, (i) => `${i}.png`)
    assert.isTrue(Option.isNone(filesNamedBy({ params: { huge } })))
    assert.isTrue(Option.isNone(filesNamedBy({ params: { deep: [[[huge]]] } })))
    assert.isTrue(Option.isSome(filesNamedBy({ params: { few: Array.take(huge, 100) } })))
  })
})
