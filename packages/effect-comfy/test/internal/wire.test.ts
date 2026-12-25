import { assert, describe, it } from "@effect/vitest"
import { Array, Effect, Schema } from "effect"
import { GalleryEntry, GalleryName } from "../../src/ComfySchema.ts"
import * as Wire from "../../src/internal/wire.ts"

interface Template {
  readonly name: string
  readonly [field: string]: unknown
}

const read = Effect.fnUntraced(function* (...templates: ReadonlyArray<Template>) {
  const index = yield* Schema.decodeEffect(Wire.RawGalleryIndex)([{ title: "Video", templates }])
  return Array.filter(Wire.toGalleryEntries(index, {}), (entry) => GalleryEntry.guards.Builtin(entry))
})

describe("a template of ComfyUI's gallery", () => {
  // Each as the gallery of that ComfyUI has it, but for its texts
  // (github.com/Comfy-Org/workflow_templates, MIT).
  const templates: ReadonlyArray<readonly [comfyui: string, paid: boolean, template: Template]> = [
    ["0.3.44", true, { name: "api_kling_i2v", mediaType: "image", mediaSubtype: "webp" }],
    ["0.3.44", false, { name: "image_omnigen2_t2i", mediaType: "image", mediaSubtype: "webp" }],
    ["0.3.59", true, { name: "api_bfl_flux_pro_t2i", tags: ["Image Edit", "Image"], models: ["Flux"] }],
    ["0.3.59", false, { name: "video_wan2_2_14B_t2v", tags: ["Text to Video", "Video"], size: 35.42 }],
    ["0.3.60", true, { name: "api_bfl_flux_pro_t2i", tags: ["Image Edit", "Image"], OpenSource: false }],
    ["0.48.0", true, { name: "api_kling_vto", tags: ["Virtual Try-On"], openSource: false, size: 0, usage: 28 }],
    ["0.48.0", false, { name: "utility-gan_upscaler", tags: ["Video Upscale", "API"], openSource: true, usage: 60 }],
    ["0.48.0", false, { name: "flux_canny_model_example", tags: ["ControlNet", "Image"] }]
  ]
  for (const [comfyui, paid, template] of templates) {
    it.effect(`is ${paid ? "" : "not "}marked as paid: ${template.name} of ${comfyui}`, () =>
      Effect.gen(function* () {
        assert.deepStrictEqual(
          Array.map(yield* read(template), ({ apiNodes }) => apiNodes === true),
          [paid]
        )
      })
    )
  }

  it.effect("has its size in bytes, which ComfyUI 0.3.55 to 0.3.66 gave in GB", () =>
    Effect.gen(function* () {
      const entries = yield* read(
        { name: "old", size: 35.42 },
        { name: "new", size: 38_031_935_406 },
        { name: "no", size: 0 }
      )
      assert.deepStrictEqual(
        Array.map(entries, ({ size }) => size),
        [38_031_935_406, 38_031_935_406, 0]
      )
    })
  )

  it.effect("is read without a field that has another type", () =>
    Effect.gen(function* () {
      const odd = {
        name: "default",
        title: "Default",
        tags: "Image",
        models: [1],
        size: "2 GB",
        usage: null,
        openSource: "no"
      }
      assert.deepStrictEqual(yield* read(odd), [
        GalleryEntry.cases.Builtin.make({ name: GalleryName.make("default"), title: "Default", group: "Video" })
      ])
    })
  )
})
