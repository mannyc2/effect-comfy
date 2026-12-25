import { assert, describe, it } from "@effect/vitest"
import { settingsOf } from "../../src/estimate/settings.ts"

const sampled = (latent: Readonly<Record<string, unknown>>) => ({
  "1": { class_type: "EmptyLatentImage", inputs: latent },
  "2": { class_type: "KSampler", inputs: { steps: 20, cfg: 7, latent_image: ["1", 0] } }
})

describe("settingsOf", () => {
  it("has the size of what the sampler begins with", () => {
    const { height, width } = settingsOf(sampled({ width: 1024, height: 768 }))
    assert.deepStrictEqual([width, height], [1024, 768])
  })

  it("has no size where a node with 0 finds it itself", () => {
    const settings = settingsOf(sampled({ width: 0, height: 0 }))
    assert.isUndefined(settings.width)
    assert.isUndefined(settings.height)
  })
})
