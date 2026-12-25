/**
 * `SearchTemplates` over every recorded gallery: for what people ask most, the
 * first results are templates that ComfyUI itself tags as made for it, and
 * those marked with `apiNodes` are the ones that have partner nodes.
 */
import { NodeServices } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Layer, Option, Record, Result } from "effect"
import { GalleryEntry } from "../../src/ComfySchema.ts"
import { searchTemplates } from "../../src/internal/templateSearch.ts"
import * as Wire from "../../src/internal/wire.ts"
import { EditorWorkflow, NodeSpec } from "../../src/workflow/index.ts"
import * as Recording from "./Recording.ts"
import { decode } from "./replay.ts"

const requests: ReadonlyArray<readonly [query: string, ...tags: ReadonlyArray<string>]> = [
  ["text to image", "Text to Image"],
  ["txt2img", "Text to Image"],
  ["edit a photo with a prompt", "Image Edit"],
  ["upscaling images", "Image Upscale"],
  ["remove the background", "Remove Background"],
  ["outpaint", "Outpainting"],
  ["inpainting", "Inpainting"],
  ["virtual try on", "Virtual Try-On", "Fashion"],
  ["image to svg", "Vector"],
  ["text to video", "Text to Video"],
  ["i2v", "Image to Video"],
  ["first and last frame to video", "FLF2V"],
  ["video upscaler", "Video Upscale"],
  ["lip sync", "Lip Sync"],
  ["text to speech", "Text to Speech", "TTS"],
  ["clone my voice", "Voice Cloning"],
  ["text to music", "Text to Music"],
  ["image to 3D model", "Image to 3D"]
]

const tagsOf = (entry: GalleryEntry): ReadonlyArray<string> =>
  GalleryEntry.guards.Builtin(entry) ? (entry.tags ?? []) : []

// Their partner nodes are of classes that ComfyUI no longer has.
const ofRemovedClasses = ["api_luma_photon_i2i", "api_luma_photon_style_ref"]

const recordedGallery = Effect.gen(function* () {
  const recording = yield* Recording.Recording
  const index = yield* decode(Wire.RawGalleryIndex, yield* recording.galleryIndex)
  return Wire.toGalleryEntries(index, {})
})

for (const version of Recording.recorded) {
  layer(Recording.layer(version).pipe(Layer.provideMerge(NodeServices.layer)))(`ComfyUI ${version}`, (it) => {
    it.effect("the first templates found for a task are made for it", () =>
      Effect.gen(function* () {
        const gallery = yield* recordedGallery
        const wrong = Array.filterMap(requests, ([query, ...tags]) => {
          const others = Array.filter(
            searchTemplates(gallery, { query, limit: 3 }),
            (entry) => !Array.some(tagsOf(entry), (tag) => Array.contains(tags, tag))
          )
          return Array.isReadonlyArrayNonEmpty(others)
            ? Result.succeed([query, ...Array.map(others, (entry) => [entry.name, ...tagsOf(entry)])])
            : Result.failVoid
        })
        assert.deepStrictEqual(wrong, [])
      })
    )

    it.effect("a template with partner nodes is marked, and no other", () =>
      Effect.gen(function* () {
        const recording = yield* Recording.Recording
        const gallery = yield* recordedGallery
        const marked = Array.filter(gallery, (entry) => GalleryEntry.guards.Builtin(entry) && entry.apiNodes === true)
        const specs = NodeSpec.fromObjectInfo(yield* decode(NodeSpec.ObjectInfo, yield* recording.objectInfo))
        const having = yield* Effect.filter(yield* recording.templates, ({ workflow }) =>
          Effect.map(EditorWorkflow.decode(workflow), (editor) =>
            Array.some(EditorWorkflow.classTypes(editor), (classType) =>
              Option.exists(Record.get(specs, classType), (spec) => spec.apiNode === true)
            )
          )
        )
        assert.sameMembers(
          Array.map(marked, (entry) => entry.name),
          [...Array.map(having, (template) => template.name), ...ofRemovedClasses]
        )
      })
    )
  })
}
