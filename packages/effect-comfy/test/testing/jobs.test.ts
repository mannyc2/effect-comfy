import { assert, describe, it } from "@effect/vitest"
import { Array, String } from "effect"
import * as Jobs from "../../src/testing/internal/jobs.ts"

describe("jobs", () => {
  it("previews a text item that is no object as the text Python's str() writes", () => {
    const previews = Array.map([42, null, true, 1.5, ["a", "it's"], "words"], (item) =>
      Jobs.outputsSummary({ "5": { text: [item] } })
    )
    assert.deepStrictEqual(
      previews,
      Array.map(["42", "None", "True", "1.5", `['a', "it's"]`, "words"], (content) => ({
        count: 0,
        previewable: 0,
        preview: { content, nodeId: "5", mediaType: "text" }
      }))
    )
  })

  it("cuts text to 1024 characters, counting each character once", () => {
    const long = String.repeat("\u{1f600}", 1025)
    assert.deepStrictEqual(Jobs.outputsSummary({ "5": { text: [long, "later"] } }).preview, {
      content: String.repeat("\u{1f600}", 1024),
      truncated: true,
      nodeId: "5",
      mediaType: "text"
    })
  })

  it("counts objects and 3D files as items, and prefers what the editor shows to text", () => {
    const outputs = {
      "1": { text: ["first"] },
      "2": { text: [{ filename: "notes.txt", type: "output" }] },
      "3": { images: [{ filename: "a.png", type: "temp" }], animated: [true] },
      "4": { "3d": ["mesh.GLB", "notes"] }
    }
    assert.deepStrictEqual(Jobs.outputsSummary(outputs), {
      count: 3,
      previewable: 3,
      preview: { filename: "mesh.GLB", type: "output", subfolder: "", mediaType: "3d", nodeId: "4" }
    })
    assert.deepStrictEqual(Jobs.outputsSummary({ "1": outputs["1"], "2": outputs["2"], "3": outputs["3"] }).preview, {
      filename: "a.png",
      type: "temp",
      nodeId: "3",
      mediaType: "images"
    })
    assert.deepStrictEqual(Jobs.outputsSummary({ "1": outputs["1"], "2": outputs["2"] }).preview, {
      filename: "notes.txt",
      type: "output",
      nodeId: "2",
      mediaType: "text"
    })
  })
})
