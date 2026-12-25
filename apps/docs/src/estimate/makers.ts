/**
 * What ComfyUI's own code says of each family of models: how much room it
 * keeps free for a step, and how large a piece of a picture the model looks at.
 *
 * Read in ComfyUI 0.50.0. `room` is `memory_usage_factor` in
 * `comfy/supported_models.py`, `latent` and `frames` are the ratios in
 * `comfy/latent_formats.py`, and `token` is `latent` times the patch size in
 * `comfy/model_detection.py` or `comfy/ldm/<family>/model.py`.
 */
import { Array, Option } from "effect"

export interface Maker {
  /** Times `latentRoom`, for each place of the latent. */
  readonly room: number
  /** Pixels on a side that are one place of the latent. */
  readonly latent: number
  /** Pixels on a side that the model looks at as one. */
  readonly token: number
  /** Frames that are one in the latent. */
  readonly frames: number
  /** An older kind of model, which works at several sizes at once and is done sooner for its weights. */
  readonly isUnet?: true
}

const maker = (room: number, latent = 8, token = 16, frames = 1): Maker => ({ room, latent, token, frames })
const unet = (room: number): Maker => ({ ...maker(room), isUnet: true })

/** ComfyUI counts the values of a latent of video and sound in one row, so its factor there is for each channel. */
const packed = (factor: number, channels: number): number => factor * channels

// The first that a file or a family is called after. A narrower name comes before a wider one.
const makers: ReadonlyArray<readonly [name: RegExp, maker: Maker]> = [
  // `dim / 2222`: 5,120 for the models of 14B, 3,072 for 5B, 1,536 for 1.3B. The one for VACE has 1.2 times that.
  [/vace.*14b/i, maker(2.76, 8, 16, 4)],
  [/wan.*5b|relayvsr/i, maker(1.38, 16, 32, 4)],
  [/wan.*1[._]3b/i, maker(0.69, 8, 16, 4)],
  [/wan|scail|bernini|humo|infinitetalk/i, maker(2.3, 8, 16, 4)],
  [/ltx(?:v|-av)?[-_.]?2(?!b)/i, maker(packed(0.077, 128), 32, 32, 8)],
  [/ltx/i, maker(5.5, 32, 32, 8)],
  // 17 frames for every 5 of the latent.
  [/minimax.?h3|fasth3|h3.?flex|p.?h3/i, maker(packed(0.114, 24), 16, 32, 3.4)],
  [/hunyuan.?video.?1[._]?5|capybara/i, maker(4, 16, 16, 4)],
  [/hunyuan.?video/i, maker(1.8, 8, 16, 4)],
  [/hunyuan.?image/i, maker(8.7, 32, 32)],
  [/kandinsky/i, maker(1.25, 8, 16, 4)],
  [/pan.?2/i, maker(3.5, 16, 32, 4)],
  // `3.1 * 4 * hidden_size / 2604`: 3,072 for 4B, 4,096 for 9B, 6,144 for dev.
  [/flux.?2.*4b/i, maker(14.6, 16, 16)],
  [/flux.?2.*(?:9b|klein)/i, maker(19.5, 16, 16)],
  [/flux.?2/i, maker(29.3, 16, 16)],
  [/flux.?3/i, maker(14.6, 16, 16)],
  [/ideogram/i, maker(11.6, 16, 16)],
  [/moss/i, maker(14.6, 16, 16)],
  [/fibo/i, maker(17, 16, 16)],
  [/mage.?flow/i, maker(6.5, 16, 16)],
  [/ernie/i, maker(10, 16, 16)],
  [/lens/i, maker(4, 16, 16)],
  [/qwen.?image.?2[._]1/i, maker(6, 16, 16)],
  [/qwen|firered|joy/i, maker(1.8)],
  [/krea.?2/i, maker(2.2)],
  [/longcat/i, maker(2.5)],
  [/z.?image|ming/i, maker(2.8)],
  [/lumina|newbie|netayume/i, maker(1.4)],
  [/anima/i, maker(0.95)],
  [/chroma/i, maker(3.2)],
  [/pixeldit|(?:^|[-_])pid[-_]/i, maker(0.04, 1, 16)],
  [/flux/i, maker(3.1)],
  // These work on pixels, as PixelDiT above does.
  [/hidream.?o1/i, maker(0.033, 1, 32)],
  [/sensenova/i, maker(0.033, 1, 32)],
  [/hidream/i, maker(2)],
  [/omnigen/i, maker(1.95)],
  [/boogu/i, maker(2.15)],
  [/sd.?3/i, maker(1.6)],
  [/seedvr/i, maker(2, 8, 16, 4)],
  [/svd/i, unet(2)],
  [/[a-z][-_]?xl|pony|illustrious|noob|animagine/i, unet(0.8)],
  [/sd.?v?1[._-]?5|v1-5|dreamshaper|realisticvision/i, unet(1)]
]

/** For one that isn't among them: about the middle of those that are. */
export const unknown: Maker = maker(2.5)

/** By the name of its file, or else by what its family is called. */
export const makerOf = (file: string, family: string | undefined): Option.Option<Maker> => {
  const called = (name: string) =>
    Option.map(
      Array.findFirst(makers, ([names]) => names.test(name)),
      ([, found]) => found
    )
  return Option.orElse(called(file), () => called(family ?? ""))
}

// The first of these that the name of a file has in it says what it takes to keep one weight.
const formats: ReadonlyArray<readonly [name: RegExp, bytes: number]> = [
  [/w4a8|nvfp4|int4|fp4|svdq/i, 0.56],
  [/q8/i, 1.06],
  [/q6/i, 0.82],
  [/q5/i, 0.69],
  [/q4/i, 0.56],
  [/q3/i, 0.43],
  [/q2/i, 0.33],
  [/fp8|int8|e4m3fn/i, 1],
  [/fp32/i, 4]
]

/** The bytes of one weight, by the name of the file. Two, if the name doesn't say it. */
export const bytesEach = (file: string): number =>
  Option.match(
    Array.findFirst(formats, ([name]) => name.test(file)),
    { onNone: () => 2, onSome: ([, bytes]) => bytes }
  )
