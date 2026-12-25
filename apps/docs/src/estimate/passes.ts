/** What each sampler of a workflow is asked for: how many steps, of which model, at what size. */
import { Array, Option, Predicate, Record, String } from "effect"
import { type Api, inputOf, inputsOf, numberAt, samplingsOf, sourceOf, textAt } from "./settings.ts"

/** What a sampler works on. */
export interface Size {
  /** In millions. */
  readonly pixels: number
  /** Not known, if only the picture's size is. */
  readonly frames: Option.Option<number>
  /** Pictures at once. */
  readonly batch: number
}

export interface Pass {
  readonly node: string
  readonly steps: Option.Option<number>
  /** How often a step runs the model. */
  readonly looks: number
  readonly size: Option.Option<Size>
  /** Pictures that the model looks at beside the one that it makes. */
  readonly references: number
  /** The file that its model is in. */
  readonly file: Option.Option<string>
}

const most = 24

/** The first that is found on the way back from a node along inputs of these names. */
const back = <A>(
  api: Api,
  node: string,
  keys: ReadonlyArray<string>,
  look: (node: string) => Option.Option<A>,
  depth = 0
): Option.Option<A> =>
  depth > most
    ? Option.none()
    : Option.orElse(look(node), () =>
        Option.flatMap(Option.firstSomeOf(Array.map(keys, (key) => sourceOf(api, node, key))), (source) =>
          back(api, source, keys, look, depth + 1)
        )
      )

const classOf = (api: Api, node: string): string =>
  Option.match(Record.get(api, node), { onNone: () => "", onSome: ({ class_type: classType }) => classType })

const above = (value: Option.Option<number>): Option.Option<number> => Option.filter(value, (each) => each > 0)

const toSize = ["latent_image", "samples", "latent", "video_latent", "av_latent", "latents", "pixels", "image", "images", "input"]

/** The size of what comes out of a node. */
const sizeAt = (api: Api, node: string, depth = 0): Option.Option<Size> => {
  const at = (key: string) => above(numberAt(api, node, key))
  const classType = classOf(api, node)
  const pixels = Option.firstSomeOf([
    Option.map(Option.all([at("width"), at("height")]), ([width, height]) => (width * height) / 1_000_000),
    Option.map(Option.firstSomeOf([at("megapixels"), at("resize_type.megapixels")]), (each) => each * 1.048_576),
    classType === "FluxKontextImageScale" ? Option.some(1.05) : Option.none()
  ])
  const frames = Option.firstSomeOf([at("length"), at("video_frames"), at("num_frames")])
  const batch = Option.getOrElse(at("batch_size"), () => 1)
  if (Option.isSome(pixels) && (Option.isSome(frames) || !/Upscale/.test(classType))) {
    return Option.some({ pixels: pixels.value, frames, batch })
  }
  if (depth > most) {
    return Option.none()
  }
  const times = Option.getOrElse(at("scale_by"), () => (/LatentUpsampler/.test(classType) ? 2 : 1))
  return Option.map(
    Option.flatMap(Option.firstSomeOf(Array.map(toSize, (key) => sourceOf(api, node, key))), (source) =>
      sizeAt(api, source, depth + 1)
    ),
    (size) => ({
      ...size,
      pixels: Option.getOrElse(pixels, () => size.pixels * times * times),
      frames: Option.orElse(frames, () => size.frames)
    })
  )
}

// Those that look twice, or three times, before they take a step.
const twice = /^(?:heun|heunpp2|dpm_2|dpm_2_ancestral|dpmpp_2s_ancestral|dpmpp_sde|seeds_2|exp_heun)/
const thrice = /^seeds_3/

/** How often a step runs the model: once more where it is also asked what it would do without the prompt. */
const looksOf = (api: Api, node: string): number => {
  const guider = Option.getOrElse(sourceOf(api, node, "guider"), () => node)
  const isOn = (key: string) => Option.exists(numberAt(api, guider, key), (value) => value !== 1)
  const compared =
    classOf(api, guider) === "DualCFGGuider"
      ? 3
      : Array.some(["cfg", "video_cfg", "audio_cfg"], (key) => isOn(key))
        ? 2
        : 1
  const sampler = Option.getOrElse(
    Option.orElse(textAt(api, node, "sampler_name"), () =>
      Option.flatMap(sourceOf(api, node, "sampler"), (id) => textAt(api, id, "sampler_name"))
    ),
    () => ""
  )
  return compared * (thrice.test(sampler) ? 3 : twice.test(sampler) ? 2 : 1)
}

const isModel = (value: unknown): value is string =>
  Predicate.isString(value) && /\.(?:safetensors|sft|ckpt|pth|pt|gguf)$/.test(value)

const fileAt = (api: Api, node: string): Option.Option<string> =>
  Option.firstSomeOf(
    Array.map(["unet_name", "ckpt_name", "model_name", "diffusion_name"], (key) =>
      Option.filter(inputOf(api, node, key), (each) => isModel(each))
    )
  )

const toText = ["guider", "positive", "conditioning", "cond1", "cond"]

const referencesOf = (api: Api, node: string, depth = 0): number => {
  const own = /^TextEncode.*Edit/.test(classOf(api, node))
    ? Array.filter(Record.keys(inputsOf(api, node)), (key) =>
        /^image\d?$/.test(key)
      ).length
    : classOf(api, node) === "ReferenceLatent"
      ? 1
      : 0
  return depth > most
    ? own
    : own +
        Option.match(Option.firstSomeOf(Array.map(toText, (key) => sourceOf(api, node, key))), {
          onNone: () => 0,
          onSome: (source) => referencesOf(api, source, depth + 1)
        })
}

/** The steps that a sampler makes itself, where several share a schedule. */
const stepsOf = (api: Api, node: string, all: Option.Option<number>): Option.Option<number> => {
  const sigmas = sourceOf(api, node, "sigmas")
  const split = Option.filter(sigmas, (id) => classOf(api, id) === "SplitSigmas")
  if (Option.isSome(split)) {
    const slot = Option.getOrElse(
      Option.filter(
        Option.map(inputOf(api, node, "sigmas"), (value) => (Array.isArray(value) ? value[1] : 0)),
        (value) => Predicate.isNumber(value)
      ),
      () => 0
    )
    const at = numberAt(api, split.value, "step")
    const total = Option.flatMap(sourceOf(api, split.value, "sigmas"), (id) =>
      Option.orElse(numberAt(api, id, "steps"), () =>
        Option.map(textAt(api, id, "sigmas"), (text) => String.split(text, ",").length - 1)
      )
    )
    return slot === 0
      ? at
      : Option.map(Option.all([total, at]), ([every, first]) => Math.max(1, every - first))
  }
  const end = numberAt(api, node, "end_at_step")
  const start = numberAt(api, node, "start_at_step")
  return Option.map(all, (steps) =>
    Math.max(
      1,
      Math.min(
        steps,
        Option.getOrElse(end, () => steps)
      ) - Option.getOrElse(start, () => 0)
    )
  )
}

export const passesOf = (api: Api): ReadonlyArray<Pass> =>
  Array.map(samplingsOf(api), ({ nodeId: node, steps }) => ({
    node,
    steps: stepsOf(api, node, steps),
    looks: looksOf(api, node),
    size: sizeAt(api, node),
    references: referencesOf(api, node),
    file: back(api, node, ["model", "guider", "unet"], (id) => fileAt(api, id))
  }))
