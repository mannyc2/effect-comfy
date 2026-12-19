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

  it("counts an item the editor cannot show, and shows one only its format names as video", () => {
    // SaveLatent's file counts but cannot be shown; VideoHelperSuite's `gifs`
    // is no media type ComfyUI knows, but its `format` is a video's.
    const latent = { filename: "ComfyUI_00001_.latent", subfolder: "", type: "output" }
    const video = { filename: "clip_00001.mp4", subfolder: "", type: "output", format: "video/h264-mp4" }
    assert.deepStrictEqual(Jobs.outputsSummary({ "1": { latents: [latent] }, "2": { gifs: [video] } }), {
      count: 2,
      previewable: 1,
      preview: { ...video, nodeId: "2", mediaType: "gifs" }
    })
  })

  it("shows an item ComfyUI knows only by its audio format, or its 3D or text extension in any case", () => {
    // Under media types ComfyUI does not know, as custom nodes name them.
    const latent = { filename: "ComfyUI_00001_.latent", subfolder: "", type: "output" }
    const audio = { filename: "take.flac", subfolder: "", type: "output", format: "audio/flac" }
    const mesh = { filename: "MESH.GLB", subfolder: "", type: "temp" }
    const notes = { filename: "Notes.MD", subfolder: "", type: "output" }
    const outputs = {
      "1": { latents: [latent] },
      "2": { clips: [audio] },
      "3": { meshes: [mesh] },
      "4": { files: [notes] }
    }
    assert.deepStrictEqual(Jobs.outputsSummary(outputs), {
      count: 4,
      previewable: 3,
      preview: { ...audio, nodeId: "2", mediaType: "clips" }
    })
    // Without the saved audio, the 3D file shows before the text file.
    assert.deepStrictEqual(Jobs.outputsSummary({ "3": outputs["3"], "4": outputs["4"] }).preview, {
      ...mesh,
      nodeId: "3",
      mediaType: "meshes"
    })
    assert.deepStrictEqual(Jobs.outputsSummary({ "4": outputs["4"] }).preview, {
      ...notes,
      nodeId: "4",
      mediaType: "files"
    })
  })
})
