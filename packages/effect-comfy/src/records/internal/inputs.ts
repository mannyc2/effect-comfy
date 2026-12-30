/**
 * What an input of a node can do to a run, going by its name: take memory or
 * time, or make it fail.
 *
 * The names are those of ComfyUI's own nodes (0.48), which most custom ones
 * follow. An input that is not in here is `other`: what it does is not known, and
 * whoever goes by it has to say so.
 */
import { Array, Number, Option, Predicate, Record } from "effect"
import { isModelFile } from "../../internal/modelFiles.ts"
import type { InputDifference } from "../RunHistory.ts"
import { isHidden } from "../RunRecord.ts"
import { isLoraRow } from "./hiding.ts"
import { callsPerStep } from "./samplers.ts"
import { isNumber, type Json, valueText } from "./values.ts"

/**
 * - `amount`: how much is made, such as a width or a number of frames.
 * - `portion`: how much of that is worked on at once, such as the size of a tile.
 * - `steps`: which steps a sampler does, and how many.
 * - `sampler`, `scheduler`: how it does them.
 * - `guidance`: the one that takes a sampler twice the work, unless it is 1.
 * - `strength`: how much of something is applied. At 0 it is not there at all.
 * - `look`: what changes the result and nothing else.
 * - `words`: a prompt.
 * - `name`: what the files are called.
 * - `model`, `lora`: a file that is loaded.
 */
export type Kind =
  | "amount"
  | "guidance"
  | "look"
  | "lora"
  | "model"
  | "name"
  | "other"
  | "portion"
  | "sampler"
  | "scheduler"
  | "steps"
  | "strength"
  | "words"

type Powers = Record.ReadonlyRecord<string, 1 | 2>

// Each with the power that it counts with: one edge of a picture stands for both.
const pictureSizes: Powers = {
  height: 1,
  largest_size: 2,
  longer_edge: 2,
  megapixels: 1,
  output_height: 1,
  output_width: 1,
  resolution: 2,
  scale_by: 2,
  shorter_edge: 2,
  target_height: 1,
  target_width: 1,
  upscale_by: 2,
  width: 1
}

const amounts: Powers = {
  ...pictureSizes,
  batch_size: 1,
  duration: 1,
  frames: 1,
  frames_number: 1,
  length: 1,
  num_frames: 1,
  seconds: 1,
  video_frames: 1
}

const portions: Powers = {
  context_length: 1,
  temporal_size: 1,
  tile_height: 1,
  tile_size: 2,
  tile_width: 1
}

interface Named {
  readonly name: RegExp
  readonly kind: Kind
  /** The classes in which it is that. All of them when left out. */
  readonly of?: RegExp
}

const named: ReadonlyArray<Named> = [
  // Elsewhere it is how much of an effect.
  { name: /^amount$/, kind: "amount", of: /^(?:Repeat\w*Batch|LatentCut\w*)$/ },
  { name: /^(?:steps|refine_steps|start_at_step|end_at_step|sigmas)$/, kind: "steps" },
  // It leaves out steps there. A sampler does as many whatever it is.
  { name: /^denoise$/, kind: "steps", of: /^SplitSigmas/ },
  { name: /^sampler_name$/, kind: "sampler" },
  { name: /^scheduler$/, kind: "scheduler" },
  { name: /^(?:cfg|cfg_scale|guidance_scale)$/, kind: "guidance" },
  { name: /^filename_prefix$/, kind: "name" },
  // Not a `string`: ComfyUI's nodes that have one can work out a number from it.
  { name: /^(?:text(?:_[gl])?|(?:\w+_)?prompt|clip_[gl]|t5xxl|llama|caption|lyrics|tags)$/, kind: "words" },
  { name: /strength/, kind: "strength" },
  // Elsewhere it is a size.
  { name: /^scale$/, kind: "strength", of: /Guidance/ },
  // Elsewhere it can say how many frames are made.
  {
    name: /^(?:fps|frame_rate)$/,
    kind: "look",
    of: /^(?:Create|Preview|SVD_|Save|LTXVConditioning$|VHS_VideoCombine$)/
  },
  {
    name: /^(?:guidance|embedded_guidance(?:_scale)?)$|shift$|^sigma(?:_data|_max|_min)?$|^(?:add_noise|crop|denoise|eta|noise_augmentation|return_with_leftover_noise|rho|s_\w+|upscale_method)$/,
    kind: "look"
  }
]

/**
 * Whether nodes of this class only tell the sampler something, such as how large
 * the picture is or where in it something goes. They make nothing themselves, and
 * take no memory.
 */
export const isOnlyTold = (classType: string): boolean =>
  /^(?!.*Load)(?:CLIPSetLastLayer|CLIPTextEncode|Conditioning|FluxGuidance|GLIGEN|ModelSampling|RescaleCFG)/.test(
    classType
  )

/** Whether they take no time either. Another prompt for a part of the picture is one more for each step. */
export const isInstant = (classType: string): boolean =>
  /^(?:CLIPSetLastLayer$|CLIPTextEncode|ConditioningZeroOut$|FluxGuidance$|ModelSampling|RescaleCFG$)/.test(classType)

/** Whether a value is the file of a LoRA, or a list's row with one. */
export const isLora = (input: string, value: unknown): boolean =>
  Predicate.isString(value) ? /lora/i.test(input) && isModelFile(value) : Predicate.isObject(value) && isLoraRow(value)

/** What an input of a node of this class can do, once it was given this value. */
export const kindOf = (classType: string, input: string, value: unknown): Kind =>
  isLora(input, value)
    ? "lora"
    : Predicate.isString(value) && isModelFile(value)
      ? "model"
      : Record.has(amounts, input)
        ? isOnlyTold(classType)
          ? "look"
          : "amount"
        : Record.has(portions, input)
          ? "portion"
          : Option.match(
              Array.findFirst(named, ({ name, of }) => name.test(input) && (of === undefined || of.test(classType))),
              { onNone: (): Kind => "other", onSome: ({ kind }) => kind }
            )

// -----------------------------------------------------------------------------
// What of a value counts
// -----------------------------------------------------------------------------

/**
 * Whether something is applied with it: a LoRA that is on, or a strength that is not 0. A record shows the file of a
 * LoRA, so where one is chosen, what it hides is `None`.
 */
export const isApplied = (value: Json | undefined): boolean =>
  isLoraRow(value)
    ? value.on && value.lora !== null && (value.strength !== 0 || (value.strengthTwo ?? 0) !== 0)
    : value !== undefined && value !== 0 && !isHidden(value)

/** Whether an input belongs to a row that another input switches off: `lora_name_2`, when `switch_2` is `Off`. */
export const isSwitchedOff = (inputs: ReadonlyMap<string, Json>, input: string): boolean => {
  const [, row = ""] = /_(\d+)$/.exec(input) ?? []
  return row !== "" && input !== `switch_${row}` && inputs.get(`switch_${row}`) === "Off"
}

/** The name that counts for what an input does. The rows of a LoRA list have numbers that say nothing. */
export const rowless = (input: string, value: Json): string => (isLoraRow(value) ? "lora" : input)

const noTime = (): string => ""
const samplerText = (value: Json | undefined): string =>
  Predicate.isString(value) ? `${Option.getOrElse(callsPerStep(value), () => value)}` : valueText(value)

const timeTexts: Record<Kind, (value: Json | undefined) => string> = {
  amount: valueText,
  guidance: (value) => `${value === 1}`,
  look: noTime,
  lora: (value) => `${isApplied(value)}`,
  model: valueText,
  name: noTime,
  other: valueText,
  portion: valueText,
  sampler: samplerText,
  scheduler: noTime,
  steps: valueText,
  strength: (value) => `${isApplied(value)}`,
  words: noTime
}

/** What of a value a run can take longer for, as a text. */
export const timeText = (kind: Kind, value: Json | undefined): string => timeTexts[kind](value)

/** Whether an input says how large a single picture is. */
export const isPictureSize = (input: string): boolean => Record.has(pictureSizes, input)

const powerOf = (input: string): number =>
  Option.getOrElse(
    Option.orElse(Record.get(amounts, input), () => Record.get(portions, input)),
    () => 1
  )

/**
 * How many times as much a run asks for as the other, by all these inputs of one
 * node together. `NaN` when that is not known, because one of them was given
 * something else than a number.
 */
export const ratioOf = (inputs: ReadonlyArray<InputDifference>): number => {
  const given = (side: "other" | "own", { input, ...values }: InputDifference): number => {
    // Of a width and a height, ComfyUI works out the one that is 0 from the picture. When it is 0 in both
    // runs, it goes with the other one.
    const across = input === "width" ? "height" : input === "height" ? "width" : undefined
    const value =
      values.own === 0 && values.other === 0 && across !== undefined
        ? Option.getOrUndefined(
            Option.map(
              Array.findFirst(inputs, (each) => each.input === across),
              (each) => each[side]
            )
          )
        : values[side]
    return isNumber(value) && value > 0 ? value : globalThis.Number.NaN
  }
  return Number.multiplyAll(
    Array.map(inputs, (each) => (given("own", each) / given("other", each)) ** powerOf(each.input))
  )
}

// -----------------------------------------------------------------------------
// What goes through a link
// -----------------------------------------------------------------------------

/** What a node reads by an input that another one feeds. A `picture` is anything that has a size, also a latent or a video. */
export type Stuff = "clip" | "conditioning" | "model" | "picture" | "tool"

const stuffs: ReadonlyArray<readonly [name: RegExp, stuff: Stuff]> = [
  [/^(?:model\d*|unet)$/, "model"],
  [/^clip\d*$/, "clip"],
  [/^(?:positive|negative|cond(?:itioning)?(?:_\w+)?)$/, "conditioning"],
  [
    /^(?:clip_vision(?:_\w+)?|control_net|guider|insightface|ipadapter|noise|sampler|sigmas|\w*(?:_detector|_model|_opt|_pipe|pipe|vae))$/,
    "tool"
  ]
]

/** What goes through an input, going by its name. */
export const stuffOf = (input: string): Stuff =>
  Option.match(
    Array.findFirst(stuffs, ([name]) => name.test(input)),
    { onNone: () => "picture", onSome: ([, stuff]) => stuff }
  )
