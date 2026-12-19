import { assert, describe, it } from "@effect/vitest"
import { Array, Option } from "effect"
import { fileRefOf, fileRefsIn } from "../../../src/pool/internal/uploads.ts"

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

  it("names no file for an empty name or a folder", () => {
    assert.isTrue(Option.isNone(fileRefOf("")))
    assert.isTrue(Option.isNone(fileRefOf("pets/")))
    assert.isTrue(Option.isNone(fileRefOf(" [output]")))
  })
})

describe("fileRefsIn", () => {
  it("finds names nested in objects and arrays, once each", () => {
    const refs = fileRefsIn([
      { "1": { class_type: "LoadImage", inputs: { image: "cat.png", links: ["2", 0] } } },
      { mask: "dog.png [temp]" },
      undefined,
      "cat.png"
    ])
    assert.isTrue(Array.some(refs, (ref) => ref.filename === "cat.png" && ref.type === "input"))
    assert.isTrue(Array.some(refs, (ref) => ref.filename === "dog.png" && ref.type === "temp"))
    assert.strictEqual(Array.filter(refs, (ref) => ref.filename === "cat.png").length, 1)
  })

  it("reads a bounded number of values from a huge payload", () => {
    const huge = Array.makeBy(50_000, (i) => `${i}.png`)
    assert.isAtMost(fileRefsIn([huge]).length, 10_000)
  })
})
