import { assert, describe, it } from "@effect/vitest"
import { taskOf } from "../../src/describe/task.ts"

const node = (class_type: string, inputs: Readonly<Record<string, unknown>> = {}) => ({ class_type, inputs })

const pictureToVideo = {
  "1": node("LoadImage", { image: "example.png" }),
  "2": node("LoadAudio", { audio: "voice.mp3" }),
  "3": node("WanHuMoImageToVideo", { ref_image: ["1", 0], audio: ["2", 0] }),
  "4": node("KSampler", { latent_image: ["3", 2] }),
  "5": node("VAEDecode", { samples: ["4", 0] }),
  "6": node("CreateVideo", { images: ["5", 0], audio: ["2", 0] }),
  "7": node("SaveVideo", { video: ["6", 0] })
}

describe("taskOf", () => {
  it("takes the gallery's word for what the nodes can do", () => {
    assert.strictEqual(taskOf(pictureToVideo, "animate"), "animate")
  })

  it("goes by the nodes where the gallery says something that they don't do", () => {
    // Nothing reads a video here, so none is changed.
    assert.strictEqual(taskOf(pictureToVideo, "restage"), "animate")
    assert.strictEqual(taskOf(pictureToVideo, "image"), "animate")
  })

  it("takes a video apart when nothing makes a new one", () => {
    const depth = {
      "1": node("LoadVideo", { file: "dance.mp4" }),
      "2": node("GetVideoComponents", { video: ["1", 0] }),
      "3": node("DepthAnything3Estimate", { image: ["2", 0] }),
      "4": node("CreateVideo", { images: ["3", 0] }),
      "5": node("SaveVideo", { video: ["4", 0] })
    }
    assert.strictEqual(taskOf(depth), "separate")
  })
})
