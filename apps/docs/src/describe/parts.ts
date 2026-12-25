/** What a workflow has that not every workflow has, in words. */
import { Array, Record } from "effect"
import type { Api } from "../estimate/settings.ts"

const parts: ReadonlyArray<readonly [part: string, classes: RegExp]> = [
  ["LoRA", /^Lora/],
  ["ControlNet", /^ControlNet(?:Apply|Loader)|^SetUnionControlNet|^QwenImageDiffsynthControlnet|^ModelPatchLoader/],
  ["prompt rewriting", /^TextGenerate/],
  ["reference picture", /^ReferenceLatent$|^TextEncodeQwenImageEdit|^FluxKontext/],
  ["picture prompt", /^CLIPVision|^IPAdapter|^StyleModel|^unCLIP/],
  ["mask", /Mask(?!ed)|^InpaintModel|^VAEEncodeForInpaint/],
  ["model upscaler", /^ImageUpscaleWithModel|^UpscaleModelLoader|SeedVR2/],
  ["edge detection", /^Canny$/],
  ["pose detection", /Pose/],
  ["depth", /Depth|^MoGe/],
  ["frame interpolation", /RIFE|FILM|Interpolat/],
  ["sound track", /Audio/],
  ["second pass", /^LatentUpscale|^LTXVLatentUpsampler/]
]

/** The parts of a workflow that not every workflow has. */
export const partsOf = (api: Api): ReadonlyArray<string> => {
  const classes = Array.map(Record.values(api), (node) => node.class_type)
  return Array.map(
    Array.filter(parts, ([, pattern]) => Array.some(classes, (name) => pattern.test(name))),
    ([part]) => part
  )
}
