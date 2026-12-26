/**
 * What `RunHistory` finds, in plain English: phrases that fit behind a word or two
 * of your own (`Make it` + `with guidance 7`, `Two pictures` + `ran out of
 * memory`, `It` + `took 17 seconds instead of 10`), and sentences that say why.
 *
 * Settings have the names that people use for them: `cfg` is guidance, and
 * `dpmpp_2m` is DPM++ 2M. A model is called what its file is, without its folder
 * and its ending. Of a text that the record hides, all that can be said is that it
 * is another one.
 *
 * @since 0.0.12
 */
import { Array, Number, Option, Predicate, Record, Result, String } from "effect"
import { isLink } from "../internal/apiGraph.ts"
import { isModelFile, modelName } from "../internal/modelFiles.ts"
import { touches } from "./internal/comparing.ts"
import type { Side } from "./internal/groups.ts"
import { isLoraRow } from "./internal/hiding.ts"
import { ratioOf } from "./internal/inputs.ts"
import { isFromBetween } from "./internal/troubles.ts"
import { isNumber, type Json } from "./internal/values.ts"
import {
  Difference,
  Fix,
  type InputDifference,
  type NodeRef,
  Reason,
  type Slow,
  type Trouble,
  What,
  Why
} from "./RunHistory.ts"
import { isHidden } from "./RunRecord.ts"

// -----------------------------------------------------------------------------
// Names
// -----------------------------------------------------------------------------

const settingNames: ReadonlyArray<readonly [input: RegExp, name: string]> = [
  [/^(?:cfg|guidance)$/, "guidance"],
  [/^sampler_name$/, "sampler"],
  [/^(?:ckpt|checkpoint|unet|diffusion_model|gguf)_name$/, "model"],
  [/^lora(?:_name)?(?:_?\d+)?$/, "LoRA"],
  [/^vae_name$/, "VAE"],
  [/^clip_name\d*$/, "text encoder"],
  [/^control_?net(?:_name)?$/, "ControlNet"],
  [/^filename_prefix$/, "file name"],
  [/^(?:text|text_g|text_l|prompt|clip_l|clip_g|t5xxl)$/, "words"]
]

/**
 * What a setting is called: by its input's name, and for some the class of the
 * node.
 *
 * **Example** (Naming settings)
 *
 * ```ts import.meta.vitest
 * import { RunWords } from "effect-comfy/records"
 *
 * RunWords.setting("cfg") // => "guidance"
 * RunWords.setting("batch_size") // => "batch size"
 * RunWords.setting("model_name", "UpscaleModelLoader") // => "upscaler"
 * ```
 *
 * @since 0.0.12
 * @category naming
 */
export const setting = (input: string, classType = ""): string =>
  isHidden(input)
    ? "setting"
    : input === "model_name" && /upscale/i.test(classType)
      ? "upscaler"
      : Option.match(
          Array.findFirst(settingNames, ([name]) => name.test(input)),
          { onNone: () => String.replaceAll(input, "_", " "), onSome: ([, name]) => name }
        )

// How the parts of ComfyUI's names for samplers are written elsewhere.
const samplerParts: ReadonlyMap<string, string> = new Map([
  ["ddim", "DDIM"],
  ["ddpm", "DDPM"],
  ["deis", "DEIS"],
  ["dpm", "DPM"],
  ["dpmpp", "DPM++"],
  ["er", "ER"],
  ["gpu", "GPU"],
  ["heunpp2", "Heun++ 2"],
  ["ipndm", "iPNDM"],
  ["lcm", "LCM"],
  ["lms", "LMS"],
  ["sa", "SA"],
  ["sde", "SDE"]
])

const samplerName = (name: string): string =>
  String.capitalize(
    Array.join(
      Array.map(
        // `uni_pc` is one word, and `cfg_pp` one way of going about it.
        String.split(String.replaceAll(String.replace(name, "uni_pc", "UniPC"), "cfg_pp", "CFG++"), "_"),
        (part) => samplerParts.get(part) ?? (/^\d[ms]$/.test(part) ? String.toUpperCase(part) : part)
      ),
      " "
    )
  )

// What a computer rounded, as someone would have written it. Of a small number the first digits count.
const numberText = (of: number): string =>
  `${Math.abs(of) < 1 ? globalThis.Number(of.toPrecision(3)) : Number.round(of, 3)}`

/**
 * A value as people read it.
 *
 * **Example** (A sampler, a model and a number that a computer rounded)
 *
 * ```ts import.meta.vitest
 * import { RunWords } from "effect-comfy/records"
 *
 * RunWords.value("sampler_name", "dpmpp_2m_sde") // => "DPM++ 2M SDE"
 * RunWords.value("ckpt_name", "portraits/ink-v2.safetensors") // => "ink-v2"
 * RunWords.value("denoise", 0.30000000000000004) // => "0.3"
 * ```
 *
 * @since 0.0.12
 * @category naming
 */
export const value = (input: string, of: Json): string => {
  if (isNumber(of)) {
    return numberText(of)
  }
  if (Predicate.isBoolean(of)) {
    return of ? "on" : "off"
  }
  if (isLoraRow(of)) {
    return of.on && of.lora !== null ? `${modelName(of.lora)} at ${numberText(of.strength)}` : "no LoRA"
  }
  if (!Predicate.isString(of)) {
    return of === null ? "none" : "other values"
  }
  if (String.isEmpty(of)) {
    return "none"
  }
  const name = setting(input)
  return isHidden(of)
    ? name === "words"
      ? "other words"
      : `another ${name}`
    : isModelFile(of)
      ? modelName(of)
      : input === "sampler_name"
        ? samplerName(of)
        : of
}

interface Naming {
  readonly one: string
  readonly several: string
  /** Whether it goes by its class, which has no `the` in front of it. */
  readonly isClass?: boolean
  /** Whether every workflow has one, so that one more of them is an extra one. */
  readonly isInAll?: boolean
}

const namings: ReadonlyArray<readonly [classType: RegExp, naming: Naming]> = [
  [/^(?!latent).*upscale(?!modelloader)/i, { one: "upscaler", several: "upscalers" }],
  [/^VAEDecode/, { one: "decoder", several: "decoders", isInAll: true }],
  [/^(?:KSampler|SamplerCustom)/, { one: "sampler", several: "samplers", isInAll: true }],
  [/^CLIPTextEncode/, { one: "text encoder", several: "text encoders", isInAll: true }],
  [/lora/i, { one: "LoRA", several: "LoRAs" }],
  [/^ControlNetApply/, { one: "ControlNet", several: "ControlNets" }],
  [/^(?:CheckpointLoader|UNETLoader)/, { one: "model loader", several: "model loaders", isInAll: true }],
  [/^Save/, { one: "save node", several: "save nodes", isInAll: true }],
  [/^Preview/, { one: "preview", several: "previews" }]
]

const classNaming = (classType: string): Naming => ({ one: classType, several: `${classType} nodes`, isClass: true })

const namingOf = (classType: string): Naming =>
  isHidden(classType)
    ? { one: "a node of your own", several: "nodes of your own", isClass: true }
    : Option.match(
        Array.findFirst(namings, ([name]) => name.test(classType)),
        { onNone: () => classNaming(classType), onSome: ([, naming]) => naming }
      )

/** How nodes are spoken of. The extra ones are those that the other run does without, though it can have others of the kind. */
type Form = "an extra" | "the" | "the extra"

const nameAs = (form: Form, { isClass = false, isInAll = false, one, several }: Naming, count: number): string => {
  if (form === "the" || (count === 1 && !isInAll)) {
    return count > 1 ? `the ${several}` : isClass ? one : `the ${one}`
  }
  return count === 1
    ? `${form} ${one}`
    : `${form === "the extra" ? "the " : ""}${count} ${isInAll ? "extra " : ""}${several}`
}

/**
 * What a node is called in a sentence: `the upscaler`, or its class when that is
 * not one that everyone has.
 *
 * **Example** (Naming nodes)
 *
 * ```ts import.meta.vitest
 * import { RunWords } from "effect-comfy/records"
 *
 * RunWords.node("KSamplerAdvanced") // => "the sampler"
 * RunWords.node("FaceDetailer") // => "FaceDetailer"
 * ```
 *
 * @since 0.0.12
 * @category naming
 */
export const node = (classType: string): string => nameAs("the", namingOf(classType), 1)

// -----------------------------------------------------------------------------
// Differences
// -----------------------------------------------------------------------------

type Inputs = Extract<Difference, { readonly _tag: "Inputs" }>["inputs"]
type Nodes = Extract<Difference, { readonly _tag: "Nodes" }>

// A value with what `value` leaves out: its folder, its ending and the last of its digits.
const inFull = (input: string, of: Json): string =>
  isNumber(of)
    ? `${of}`
    : isLoraRow(of) && of.on && of.lora !== null
      ? `${of.lora} at ${of.strength}`
      : Predicate.isString(of) && String.isNonEmpty(of) && !isHidden(of)
        ? of
        : value(input, of)

// What a run gave an input. In full, when both runs would seem to have given it the same.
const valueOf = ({ input, other: theirs, own: mine }: InputDifference, side: Side): string => {
  const [its = null, across = null] = side === "own" ? [mine, theirs] : [theirs, mine]
  const short = value(input, its)
  return short === value(input, across) ? inFull(input, its) : short
}

const isSize = (inputs: Inputs): boolean =>
  inputs.length === 2 &&
  Array.every(inputs, (each) => /^(?:height|width)$/.test(each.input) && isNumber(each.own) && isNumber(each.other))

// Settings that are counted, by what of: `28 steps`.
const counted: ReadonlyMap<string, string> = new Map([
  ["length", "frames"],
  ["megapixels", "megapixels"],
  ["num_frames", "frames"],
  ["seconds", "seconds"],
  ["steps", "steps"],
  ["video_frames", "frames"]
])

// Whether a value says by itself what it is of.
const isSelfEvident = (input: string, of: Json): boolean =>
  isHidden(of) ||
  isLoraRow(of) ||
  input === "sampler_name" ||
  (Predicate.isString(of) && /^(?:ckpt|unet|lora)_name$/.test(input))

const inputPhrase = (each: InputDifference, side: Side, classType: string): string => {
  const { [side]: of, input } = each
  const name = setting(input, classType)
  if (of === undefined || of === "") {
    return `no ${name}`
  }
  if (isLink(of)) {
    return `another source for the ${name}`
  }
  const [unit, shown] = [counted.get(input), valueOf(each, side)]
  return unit !== undefined && isNumber(of)
    ? `${shown} ${of === 1 ? String.replace(unit, /s$/, "") : unit}`
    : isSelfEvident(input, of)
      ? shown
      : `${name} ${shown}`
}

const listed = (parts: ReadonlyArray<string>): string =>
  parts.length < 2
    ? Array.join(parts, "")
    : `${Array.join(Array.dropRight(parts, 1), ", ")} and ${Array.join(Array.takeRight(parts, 1), "")}`

// More than this at once say nothing.
const mostNamed = 3

// Nodes in the order that they are in, those that go by one name together. In the place of others, a node
// goes by its class when its name does not tell them apart: every workflow has a sampler.
const namesIn = (
  nodes: ReadonlyArray<NodeRef>,
  form: Form,
  others: ReadonlyArray<NodeRef> = []
): ReadonlyArray<string> => {
  const isTaken = (classType: string): boolean =>
    !isHidden(classType) &&
    ((others.length > 0 && namingOf(classType).isInAll === true) ||
      Array.some(others, (each) => each.classType !== classType && node(each.classType) === node(classType)))
  const alike = Record.values(
    Array.groupBy(
      Array.map(
        Array.dedupeWith(nodes, (one, two) => one.node === two.node),
        ({ classType }) => (isTaken(classType) ? classNaming(classType) : namingOf(classType))
      ),
      ({ one }) => one
    )
  )
  const [shown, rest] = Array.splitAt(alike, alike.length > mostNamed ? mostNamed - 1 : mostNamed)
  const names = Array.map(shown, (same) => nameAs(form, same[0], same.length))
  return rest.length === 0 ? names : [...names, `${Array.flatten(rest).length} more nodes`]
}

const namesOf = (nodes: ReadonlyArray<NodeRef>, form: Form, others: ReadonlyArray<NodeRef> = []): string =>
  listed(namesIn(nodes, form, others))

// The nodes that are in each other's place.
const sidesOf = ({ other: theirs, own: mine }: Nodes): Record<Side, string> => {
  const names = { own: namesOf(mine, "the", theirs), other: namesOf(theirs, "the", mine) }
  return names.own === names.other ? { own: names.own, other: theirs.length === 1 ? "another one" : "others" } : names
}

// The value alone: `7`, or `1152 \u{d7} 768`.
const valuesOf = (inputs: Inputs, side: Side): string => {
  const [first, second] = inputs
  if (second === undefined || !isSize(inputs)) {
    return listed(Array.map(inputs, (each) => valueOf(each, side)))
  }
  // ComfyUI works out the one that is 0 from the picture.
  const given = Array.filter([first, second], (each) => each[side] !== 0)
  return given.length === 1
    ? Array.join(
        Array.map(given, (each) => `${valueOf(each, side)} ${each.input === "width" ? "wide" : "high"}`),
        ""
      )
    : Array.join(
        Array.map([first, second], (each) => valueOf(each, side)),
        " \u{d7} "
      )
}

const phrase = (difference: Difference, side: Side): string =>
  Difference.match(difference, {
    Inputs: ({ inputs, nodes }) =>
      isSize(inputs)
        ? valuesOf(inputs, side)
        : listed(Array.map(inputs, (each) => inputPhrase(each, side, nodes[0].classType))),
    Nodes: (parts) => {
      const [has, lacks] = side === "own" ? [parts.own, parts.other] : [parts.other, parts.own]
      return has.length === 0
        ? `without ${namesOf(lacks, "the extra")}`
        : lacks.length === 0
          ? `with ${namesOf(has, "an extra")}`
          : sidesOf(parts)[side]
    }
  })

/**
 * What the run itself has, of what differs.
 *
 * **Example** (Both sides of a difference)
 *
 * ```ts import.meta.vitest
 * import { RunWords } from "effect-comfy/records"
 *
 * const nodes = [{ node: "3", classType: "KSampler" }] as const
 * const guidance = { _tag: "Inputs", nodes, inputs: [{ input: "cfg", own: 11, other: 7 }] } as const
 *
 * RunWords.own(guidance) // => "guidance 11"
 * RunWords.other(guidance) // => "guidance 7"
 * ```
 *
 * @since 0.0.12
 * @category differences
 */
export const own = (difference: Difference): string => phrase(difference, "own")

/**
 * What the run that it is held against has.
 *
 * **Example** (A node that only one of the runs has)
 *
 * ```ts import.meta.vitest
 * import { RunWords } from "effect-comfy/records"
 *
 * const upscaler = [{ node: "11", classType: "ImageUpscaleWithModel", helpers: [] }]
 *
 * RunWords.other({ _tag: "Nodes", own: upscaler, other: [], readers: [] }) // => "without the upscaler"
 * RunWords.other({ _tag: "Nodes", own: [], other: upscaler, readers: [] }) // => "with the upscaler"
 * ```
 *
 * @since 0.0.12
 * @category differences
 */
export const other = (difference: Difference): string => phrase(difference, "other")

// Whether both runs gave the input a value of its own.
const isPlain = ([first]: Inputs): boolean =>
  first.own !== undefined && first.other !== undefined && !isLink(first.own) && !isLink(first.other)

/**
 * What the run has instead of what the other has.
 *
 * **Example** (Saying what is unusual about a run)
 *
 * ```ts import.meta.vitest
 * import { RunWords } from "effect-comfy/records"
 *
 * const nodes = [{ node: "3", classType: "KSampler" }] as const
 *
 * RunWords.instead({ _tag: "Inputs", nodes, inputs: [{ input: "cfg", own: 11, other: 7 }] }) // => "guidance 11 instead of 7"
 * RunWords.instead({ _tag: "Inputs", nodes, inputs: [{ input: "steps", own: 10, other: 28 }] }) // => "10 steps instead of 28"
 * ```
 *
 * @since 0.0.12
 * @category differences
 */
export const instead = (difference: Difference): string =>
  Difference.match(difference, {
    Inputs: ({ inputs }) =>
      isPlain(inputs) && !isHidden(inputs[0].own)
        ? `${own(difference)} instead of ${valuesOf(inputs, "other")}`
        : own(difference),
    Nodes: (parts) =>
      parts.own.length > 0 && parts.other.length > 0
        ? `${own(difference)} instead of ${other(difference)}`
        : own(difference)
  })

const having = (parts: ReadonlyArray<string>): ReadonlyArray<string> =>
  parts.length > 0 ? [`with ${listed(parts)}`] : []

// How something is to be made, or was: `at 1152 \u{d7} 768 with guidance 7 without the upscaler`. That is
// as the other run did it, or with `isInstead` as this one did, and what the other had instead. Of nodes
// that took each other's place, both are always told.
const how = (differences: ReadonlyArray<Difference>, isInstead = false): string => {
  const say = (each: Difference): string => (isInstead ? instead(each) : other(each))
  const [nodes, inputs] = Array.partition(differences, (each) =>
    Predicate.isTagged(each, "Nodes") ? Result.succeed(each) : Result.fail(each)
  )
  const [sizes, values] = Array.partition(inputs, (each) =>
    isSize(each.inputs) ? Result.succeed(each) : Result.fail(each)
  )
  const swapped = Array.filter(nodes, (each) => each.own.length > 0 && each.other.length > 0)
  const only = (side: Side): ReadonlyArray<NodeRef> =>
    Array.flatMap(nodes, ({ other: theirs, own: mine }) =>
      side === "own" ? (theirs.length === 0 ? mine : []) : mine.length === 0 ? theirs : []
    )
  const [added, left] = isInstead ? [only("own"), only("other")] : [only("other"), only("own")]
  const [names, settings, others] = [
    namesIn(added, "an extra"),
    Array.dedupe(Array.map(values, (each) => say(each))),
    Array.map(swapped, (each) => (isInstead ? instead(each) : `${other(each)} instead of ${own(each)}`))
  ]
  const before = [
    ...Array.map(sizes, (each) => `at ${say(each)}`),
    ...having(isInstead ? [...names, ...settings] : [...settings, ...names])
  ]
  const after = left.length > 0 ? [`without ${namesOf(left, "the extra")}`] : []
  // What is next to `X instead of Y` would seem to be in the place of something as well.
  return others.length > 0
    ? Array.join(
        Array.flatMap([before, having(others), after], (each) =>
          Array.isReadonlyArrayNonEmpty(each) ? [Array.join(each, " ")] : []
        ),
        " and "
      )
    : Array.join([...before, ...after], " ")
}

// -----------------------------------------------------------------------------
// Troubles
// -----------------------------------------------------------------------------

/**
 * What went wrong, behind what it went wrong with: `Two pictures` + `ran out of
 * memory`. It is the same for one and for several.
 *
 * **Example** (Heading a list of runs that failed)
 *
 * ```ts import.meta.vitest
 * import { RunWords } from "effect-comfy/records"
 *
 * RunWords.what({ what: { _tag: "OutOfMemory", node: "3", classType: "KSampler" } }) // => "ran out of memory"
 * RunWords.what({ what: { _tag: "Black" } }) // => "came out black"
 * ```
 *
 * @since 0.0.12
 * @category troubles
 */
export const what = ({ what: went }: Pick<Trouble, "what">): string =>
  What.match(went, {
    Black: () => "came out black",
    Dropped: () => "disappeared from the queue",
    Failed: () => "stopped with an error",
    Lost: () => "lost contact with ComfyUI",
    NotQueued: () => "did not start",
    OutOfMemory: () => "ran out of memory",
    Refused: () => "did not start"
  })

const isLarge = (input: string): boolean => /size|scale|width|height|resolution|edge/.test(input)

// Of which there was too much or too little, for a run that something was too much for.
const degreeOf = (inputs: Inputs): string => {
  const [{ input, other: theirs, own: mine }] = inputs
  const [had, worked] = isSize(inputs) ? [ratioOf(inputs), 1] : [mine, theirs]
  const [most, least] = isLarge(input) ? ["large", "small"] : counted.has(input) ? ["many", "few"] : ["high", "low"]
  return !isNumber(had) || !isNumber(worked) || had === worked ? "the reason" : `too ${had > worked ? most : least}`
}

// What the one difference is that is left as the reason.
const blame = (difference: Difference, went: What): string =>
  Difference.match(difference, {
    Inputs: ({ inputs, nodes }) => {
      const [first] = inputs
      const name = setting(first.input, nodes[0].classType)
      if (!isPlain(inputs)) {
        return first.other === undefined
          ? `it is most likely the ${name}: it worked without`
          : `it worked with ${other(difference)}`
      }
      const worked = `${valuesOf(inputs, "other")} worked`
      const isMany = counted.has(first.input) && first.own !== 1
      // Of what an error can be about, nobody knows whether it was too much.
      const degree = Predicate.isTagged(went, "Failed") ? "the reason" : degreeOf(inputs)
      return isNumber(first.own) && isNumber(first.other)
        ? `${own(difference)} ${isMany ? "are" : "is"} most likely ${degree}: ${worked}`
        : `it is most likely the ${name}${isHidden(first.own) ? "" : ` ${valuesOf(inputs, "own")}`}: ${worked}`
    },
    Nodes: (parts) => {
      const failed = failedNode(went)
      // That it is the node which failed goes without saying.
      const isFailed = Array.some(
        parts.own,
        (each) => each.node === failed || Array.some(each.helpers, (one) => one.node === failed)
      )
      return parts.own.length === 0
        ? `it worked ${other(difference)}`
        : parts.other.length === 0
          ? isFailed
            ? `${other(difference)}, it worked`
            : `it is most likely ${namesOf(parts.own, "the extra")}: it worked without`
          : isFailed && parts.own.length === 1
            ? `with ${other(difference)} in its place, it worked`
            : `it is most likely ${own(difference)}: it worked with ${other(difference)}`
    }
  })

const failedNode = (went: What): string | undefined =>
  Predicate.isTagged(went, "OutOfMemory") || Predicate.isTagged(went, "Failed") ? went.node : undefined

type NotSettings = Extract<Why, { readonly _tag: "NotSettings" }>

// What a run did that differs only in what can't be the reason.
const elsewhere = ({ differences, isSameSeed }: NotSettings, went: What): string => {
  const [did, reason] = Predicate.isTagged(went, "Black")
    ? [`gave a picture${isSameSeed ? "" : " with another seed"}`, ""]
    : Predicate.isTagged(went, "OutOfMemory")
      ? ["had enough memory", ", so something else most likely used it"]
      : ["worked", ", so the reason is most likely not in the settings"]
  // What comes after the node that failed may differ.
  const there = failedNode(went) === undefined ? "" : " there"
  return differences.length === 0
    ? `the same settings ${did}${there} in another run${reason}`
    : differences.length <= mostNamed
      ? `another run ${how(differences)} ${did}${reason}`
      : `another run ${did}, and nothing that it did differently can be the reason`
}

const reasonOf = ({ what: went, why: because }: Omit<Trouble, "fixes" | "run">): string =>
  Why.match(because, {
    NotSettings: (each) => elsewhere(each, went),
    Setting: ({ differences }) => blame(differences[0], went),
    Surroundings: ({ what: cause }) =>
      ({
        access: "ComfyUI may not open or write one of the files that it needs",
        disk: "the disk of ComfyUI's computer is full",
        network: "something that the node needs did not answer"
      })[cause],
    Unclear: ({ differences }) =>
      differences.length <= mostNamed
        ? `the run most like it that worked was made ${how(differences)}`
        : "it is too different from the runs that worked to tell the reason",
    Unknown: () => ""
  })

type Problem = Extract<What, { readonly _tag: "Refused" }>["problems"][number]

// What is wrong with a workflow, by ComfyUI's codes and those of this library's own checks.
const wholeProblems: ReadonlyArray<readonly [code: RegExp, sentence: string]> = [
  [/^(?:NoOutputNode|prompt_no_outputs)$/, "the workflow has no node that saves or shows what it makes"],
  [/^(?:Loop|dependency_cycle)$/, "some nodes of the workflow read from each other in a circle"],
  [/^UnknownName$/, "the workflow has no input with a name that was given"],
  [/^AmbiguousName$/, "several inputs of the workflow go by a name that was given"],
  [/^UnknownOutput$/, "the workflow has no output with a name that was given"]
]

// What a run did differently from the one that it is held against.
const comparedOf = (because: Why): Option.Option<ReadonlyArray<Difference>> =>
  Why.match(because, {
    NotSettings: ({ differences }) => Option.some(differences),
    Setting: ({ differences }) => Option.some(differences),
    Surroundings: () => Option.none(),
    Unclear: ({ differences }) => Option.some(differences),
    Unknown: () => Option.none()
  })

const problemOf = (problem: Problem, because: Why): string => {
  const { classType = "", code, input, value: given } = problem
  const whole = Array.findFirst(wholeProblems, ([known]) => known.test(code))
  if (Option.isSome(whole)) {
    return whole.value[1]
  }
  const name = setting(input ?? "", classType)
  const its = classType === "" ? "a node" : node(classType)
  const here = Option.map(comparedOf(because), (differences) =>
    Array.filter(differences, (each) => touches(each, problem))
  )
  // The other run had the same there, and ComfyUI took it.
  const before = Option.exists(here, (differences) => differences.length === 0) ? ", though it did for another run" : ""
  if (/^(?:UnknownNodeClass|missing_node_type)$/.test(code)) {
    const missing = classType === "" || isHidden(classType) ? "one of the workflow's nodes" : `the node ${classType}`
    return `ComfyUI does not have ${missing}${before}`
  }
  if (input === undefined) {
    return "ComfyUI did not take the workflow"
  }
  if (/^(?:MissingInput|MissingValue|required_input_missing)$/.test(code)) {
    return `${its} got no ${name}`
  }
  if (/^UnknownInput$/.test(code)) {
    return `${its} has no ${name}`
  }
  if (/^(?:bad_linked_input|return_type_mismatch|MalformedLink|MissingOutput|MissingSource)$/.test(code)) {
    return `${its} can't use what its ${name} is connected to`
  }
  // ComfyUI refuses a picture that is not there with a check of the node's own.
  const isLacking =
    /^(?:UnknownChoice|value_not_in_list)$/.test(code) ||
    (code === "custom_validation_failed" && /^(?:audio|file|image|mask|video)$/.test(input))
  const said = (shown: string): string =>
    given === ""
      ? `${its} got no ${name}`
      : `ComfyUI does not ${isLacking ? "have" : "take"} the ${name} ${
          given === undefined || isHidden(given) ? "that was asked for" : shown
        }`
  const changed = Array.findFirst(
    Option.getOrElse(here, (): ReadonlyArray<Difference> => []),
    (each) =>
      Predicate.isTagged(each, "Inputs") && isPlain(each.inputs)
        ? Option.map(
            Array.findFirst(each.inputs, (one) => one.input === input),
            (one) => [one, each.inputs] as const
          )
        : Option.none()
  )
  return Option.match(changed, {
    onNone: () => `${said(value(input, given ?? null))}${before}`,
    onSome: ([one, inputs]) => `${said(valueOf(one, "own"))}: ${valuesOf(inputs, "other")} worked`
  })
}

const refusalOf = ({ error, problems }: Extract<What, { readonly _tag: "Refused" }>, because: Why) =>
  error === "WorkflowNotFound"
    ? ["ComfyUI does not have this workflow"]
    : problems.length === 0
      ? ["ComfyUI did not take the workflow"]
      : Array.take(Array.dedupe(Array.map(problems, (each) => problemOf(each, because))), mostNamed)

const sentencesOf = (sentences: ReadonlyArray<string>): string =>
  Array.join(
    Array.map(
      Array.filter(sentences, (each) => String.isNonEmpty(each)),
      (each) => `${String.capitalize(each)}.`
    ),
    " "
  )

const unknownEnd = "it is not known how it ended: it may have finished, or still run"

const lostEnd = (error: string, status: number | undefined): string =>
  error === "InvalidAnswer"
    ? `what ComfyUI answered could not be read, so ${unknownEnd}`
    : error === "PromptNotFound"
      ? "ComfyUI no longer has it, so it is not known how it ended: it may have finished, or ComfyUI was restarted"
      : status !== undefined
        ? `${isFromBetween(status) ? "a server in front of ComfyUI" : "ComfyUI"} answered with ${status}, so ${unknownEnd}`
        : error === "ComfyUnreachable"
          ? `ComfyUI stopped answering, so ${unknownEnd}`
          : unknownEnd

const unqueued = ({ error, mayBeThere, open, status }: Extract<What, { readonly _tag: "NotQueued" }>) => {
  const answer =
    status !== undefined
      ? `ComfyUI answered with ${status}`
      : error === "ComfyUnreachable"
        ? "ComfyUI did not answer"
        : undefined
  const failed = answer ?? "it failed before ComfyUI said that it had it"
  return open !== undefined
    ? [failed, "another run may have made the same already, or may still be making it"]
    : mayBeThere
      ? [failed, "ComfyUI may have the prompt from before"]
      : [answer === undefined ? failed : `${answer}, so it was most likely never queued`]
}

const placeOf = (classType: string | undefined): string =>
  `it happened in ${classType === undefined ? "one of its nodes" : node(classType)}`

/**
 * Why a run went wrong, as far as the other runs tell, in a few short sentences.
 *
 * **Example** (A size that was too large)
 *
 * ```ts import.meta.vitest
 * import { RunRecord, RunWords } from "effect-comfy/records"
 *
 * const like = RunRecord.RunId.make("20260314-150926535-5f0c1a")
 * const nodes = [{ node: "5", classType: "EmptyLatentImage" }] as const
 * const inputs = [{ input: "width", own: 1536, other: 1152 }, { input: "height", own: 1024, other: 768 }] as const
 *
 * RunWords.why({
 *   what: { _tag: "OutOfMemory", node: "3", classType: "KSampler" },
 *   why: { _tag: "Setting", like, differences: [{ _tag: "Inputs", nodes, inputs }] },
 *   fixes: []
 * }) // => "It happened in the sampler. 1536 \u{d7} 1024 is most likely too large: 1152 \u{d7} 768 worked."
 * ```
 *
 * @since 0.0.12
 * @category troubles
 */
export const why = (trouble: Omit<Trouble, "run">): string => {
  const { fixes, what: went, why: because } = trouble
  const isLast = Array.some(fixes, (each) => Predicate.isTagged(each, "LeaveOut"))
  return sentencesOf(
    What.match(went, {
      Black: () => ["ComfyUI counts it as a success", reasonOf(trouble)],
      Dropped: () => [
        "most likely someone took it out, or ComfyUI was restarted",
        "it may also have finished while the connection was gone"
      ],
      Failed: ({ classType, message }) => [
        isHidden(message) || Predicate.isTagged(because, "Surroundings")
          ? placeOf(classType)
          : `${placeOf(classType)}: ${message}`,
        reasonOf(trouble)
      ],
      Lost: ({ error, status }) => [lostEnd(error, status)],
      NotQueued: (each) => unqueued(each),
      OutOfMemory: ({ classType }) => [
        isLast ? `${placeOf(classType)}, and everything before it was done` : placeOf(classType),
        reasonOf(trouble)
      ],
      Refused: (each) => refusalOf(each, because)
    })
  )
}

/**
 * What a fix does, behind what is to be made: `Make it` + `with guidance 7`.
 *
 * **Example** (Naming a button)
 *
 * ```ts import.meta.vitest
 * import { RunWords } from "effect-comfy/records"
 *
 * const nodes = [{ node: "11", classType: "ImageUpscaleWithModel", helpers: [] }] as const
 *
 * RunWords.fix({ _tag: "LeaveOut", nodes, patch: { "9": { inputs: { images: ["8", 0] } } } }) // => "without the upscaler"
 * RunWords.fix({ _tag: "Again", patch: {} }) // => "again"
 * ```
 *
 * @since 0.0.12
 * @category troubles
 */
export const fix = (of: Fix): string =>
  Fix.match(of, {
    Again: () => "again",
    Change: ({ changes }) => how(changes),
    LeaveOut: ({ nodes }) => `without ${namesOf(nodes, "the extra")}`
  })

// -----------------------------------------------------------------------------
// Times
// -----------------------------------------------------------------------------

interface Unit {
  readonly name: string
  readonly ms: number
  readonly digits: number
}

const seconds: Unit = { name: "second", ms: 1000, digits: 0 }
const minutes: Unit = { name: "minute", ms: 60_000, digits: 0 }
const hours: Unit = { name: "hour", ms: 60 * 60_000, digits: 1 }

const unitOf = (ms: number): Unit => (ms < 90 * seconds.ms ? seconds : ms < 90 * minutes.ms ? minutes : hours)

const inUnit = (ms: number, unit: Unit): string => {
  const count = Number.round(ms / unit.ms, unit.digits)
  return `${count} ${unit.name}${count === 1 ? "" : "s"}`
}

/**
 * How long something took, as people say it.
 *
 * **Example** (From seconds to hours)
 *
 * ```ts import.meta.vitest
 * import { RunWords } from "effect-comfy/records"
 *
 * RunWords.duration(16_800) // => "17 seconds"
 * RunWords.duration(250_000) // => "4 minutes"
 * RunWords.duration(9_000_000) // => "2.5 hours"
 * ```
 *
 * @since 0.0.12
 * @category times
 */
export const duration = (ms: number): string => (ms < 500 ? "less than a second" : inUnit(ms, unitOf(ms)))

// Two times next to each other name their unit once, and one in which they differ.
const insteadOf = (ms: number, usual: number): string => {
  const isSame = duration(ms) === duration(usual)
  const smaller = unitOf(ms) === hours ? minutes : seconds
  const [more, less] = isSame ? [inUnit(ms, smaller), inUnit(usual, smaller)] : [duration(ms), duration(usual)]
  const [, unit = ""] = /^[\d.]+( .*?)s?$/.exec(more) ?? []
  return `${more} instead of ${unit === "" ? less : String.replace(less, new RegExp(`${unit}s?$`), "")}`
}

/**
 * How long a run took, behind what it is about: `It` + `took 17 seconds instead of
 * 10`.
 *
 * **Example** (Heading a run that was slow)
 *
 * ```ts import.meta.vitest
 * import { RunWords } from "effect-comfy/records"
 *
 * RunWords.took({ ms: 16_800, usual: 9_700 }) // => "took 17 seconds instead of 10"
 * RunWords.took({ ms: 300_000, usual: 42_000 }) // => "took 5 minutes instead of 42 seconds"
 * ```
 *
 * @since 0.0.12
 * @category times
 */
export const took = ({ ms, usual }: Pick<Slow, "ms" | "usual">): string => `took ${insteadOf(ms, usual)}`

const slowReason = (reason: Reason): string =>
  Reason.match(reason, {
    Anew: ({ because, nodes }) => {
      const changed = because.length === 0 || because.length > mostNamed ? "" : ` ${how(because, true)}`
      const ms = Number.sumAll(Array.map(nodes, (each) => each.ms))
      return `${namesOf(nodes, "the")} had to run again${changed}, which took ${duration(ms)}`
    },
    Busy: ({ nodes: [first] }) =>
      `each step of ${node(first.classType)} took ${Number.round(first.ms / first.usual, 1)} times as long as usual, so something else most likely used the GPU`,
    Loading: ({ after, ms, usual }) =>
      `${after === undefined ? "loading the model" : "the run before used another model, and loading this one"} took ${
        usual * 10 < ms ? duration(ms) : insteadOf(ms, usual)
      }`,
    Longer: ({ maybe, nodes: [first] }) => {
      const isKnown = maybe.length > 0 && maybe.length <= mostNamed
      const because = isKnown ? `, maybe because it was made ${how(maybe, true)}` : ""
      return `${node(first.classType)} took ${insteadOf(first.ms, first.usual)}${because}`
    },
    More: ({ because }) =>
      because.length > mostNamed ? "it had more to do than the others" : `it was made ${how(because, true)}`
  })

/**
 * Why a run took so long, as far as the other runs tell, in one or two sentences.
 *
 * **Example** (A run that had to load its model first)
 *
 * ```ts import.meta.vitest
 * import { RunWords } from "effect-comfy/records"
 *
 * RunWords.whySlow({ reasons: [{ _tag: "Loading", ms: 6_200, usual: 0 }] }) // => "Loading the model took 6 seconds."
 * ```
 *
 * @since 0.0.12
 * @category times
 */
export const whySlow = ({ reasons }: Pick<Slow, "reasons">): string =>
  reasons.length === 0
    ? "No part of it stands out."
    : sentencesOf(Array.map(Array.take(reasons, 2), (each) => slowReason(each)))
