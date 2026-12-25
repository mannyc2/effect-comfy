/**
 * `SuggestNodes` over the node classes of every recorded ComfyUI: next to the
 * nodes people use most it offers what ComfyUI's own templates link there.
 */
import { NodeServices } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Layer, Record } from "effect"
import { typesMatch } from "../../src/internal/linkTypes.ts"
import { suggestNodes } from "../../src/internal/suggestNodes.ts"
import { NodeSpec } from "../../src/workflow/index.ts"
import * as Recording from "./Recording.ts"
import { decode } from "./replay.ts"

const after: ReadonlyArray<readonly [nodeClass: string, output: string, next: string]> = [
  ["CheckpointLoaderSimple", "MODEL", "KSampler.model"],
  ["CheckpointLoaderSimple", "CLIP", "CLIPTextEncode.clip"],
  ["CheckpointLoaderSimple", "VAE", "VAEDecode.vae"],
  ["CLIPTextEncode", "CONDITIONING", "KSampler.positive"],
  ["EmptyLatentImage", "LATENT", "KSampler.latent_image"],
  ["KSampler", "LATENT", "VAEDecode.samples"],
  ["VAEDecode", "IMAGE", "SaveImage.images"],
  ["ControlNetLoader", "CONTROL_NET", "ControlNetApplyAdvanced.control_net"],
  ["ControlNetApplyAdvanced", "negative", "KSampler.negative"],
  ["CreateVideo", "VIDEO", "SaveVideo.video"],
  ["WanImageToVideo", "latent", "KSampler.latent_image"]
]

const before: ReadonlyArray<readonly [nodeClass: string, input: string, previous: string]> = [
  ["KSampler", "model", "CheckpointLoaderSimple.MODEL"],
  ["KSampler", "negative", "CLIPTextEncode.CONDITIONING"],
  ["VAEDecode", "vae", "VAELoader.VAE"],
  ["VAEEncode", "pixels", "ImageScaleToTotalPixels.IMAGE"],
  ["WanImageToVideo", "start_image", "LoadImage.IMAGE"],
  ["CLIPVisionEncode", "clip_vision", "CLIPVisionLoader.CLIP_VISION"],
  ["SamplerCustomAdvanced", "noise", "RandomNoise.NOISE"],
  ["CreateVideo", "images", "VAEDecode.IMAGE"]
]

const recordedInfo = Effect.gen(function* () {
  const recording = yield* Recording.Recording
  return yield* decode(NodeSpec.ObjectInfo, yield* recording.objectInfo)
})

for (const version of Recording.recorded) {
  layer(Recording.layer(version).pipe(Layer.provideMerge(NodeServices.layer)))(`ComfyUI ${version}`, (it) => {
    it.effect("the nodes that its templates link are among the first three", () =>
      Effect.gen(function* () {
        const info = yield* recordedInfo
        for (const [nodeClass, output, next] of after) {
          const { outputs } = yield* suggestNodes(info, { nodeClass, output, limit: 3 })
          const found = Array.flatMap(outputs, ({ to }) =>
            Array.map(to, ({ classType, input }) => `${classType}.${input}`)
          )
          assert.include(found, next, `after ${nodeClass}'s ${output}`)
        }
        for (const [nodeClass, input, previous] of before) {
          const { inputs } = yield* suggestNodes(info, { nodeClass, input, limit: 3 })
          const found = Array.flatMap(inputs, ({ from }) =>
            Array.map(from, ({ classType, output }) => `${classType}.${output}`)
          )
          assert.include(found, previous, `before ${nodeClass}'s ${input}`)
        }
      })
    )

    it.effect("what gives a picture or a mask goes to what takes one, and to no deprecated node", () =>
      Effect.gen(function* () {
        const info = yield* recordedInfo
        const specs = NodeSpec.fromObjectInfo(info)
        const deprecated = Record.keys(Record.filter(specs, (spec) => spec.deprecated === true))
        assert.isNotEmpty(deprecated)
        const { outputs } = yield* suggestNodes(info, { nodeClass: "ResizeImageMaskNode", limit: 10_000 })
        const [resized] = outputs
        assert.strictEqual(resized?.type, "IMAGE,MASK")
        const offered = resized?.to ?? []
        assert.isAbove(offered.length, 100)
        const takesNeither = Array.filter(
          offered,
          ({ classType, input }) =>
            Array.contains(deprecated, classType) ||
            Array.some(
              specs[classType]?.inputs ?? [],
              (slot) => slot.name === input && !typesMatch("IMAGE,MASK", NodeSpec.socketType(slot))
            )
        )
        assert.isEmpty(takesNeither)
      })
    )
  })
}
