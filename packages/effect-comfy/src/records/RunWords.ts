/**
 * What `RunHistory` finds, in plain English: phrases that fit behind a word or two
 * of your own (`Make it` + `with guidance 7`, `Two pictures` + `ran out of
 * memory`), and sentences that say why.
 *
 * Settings have the names that people use for them: `cfg` is guidance, and
 * `dpmpp_2m` is DPM++ 2M. A model is called what its file is, without its folder
 * and its ending. Of a text that the record hides, all that can be said is that it
 * is another one.
 *
 * @since 0.0.13
 */
import { Array, Number, Option, Order, Predicate, Record, String } from "effect"
import { isLink } from "../internal/apiGraph.ts"
import { isModelFile, modelName } from "../internal/modelFiles.ts"
import { touches } from "./internal/comparing.ts"
import { isLoraRow } from "./internal/hiding.ts"
import { isLora, ratioOf } from "./internal/inputs.ts"
import { isFromBetween } from "./internal/troubles.ts"
import { isNumber, type Json } from "./internal/values.ts"
import {
  Difference,
  Fix,
  type InputDifference,
  type NodeRef,
  type NodeWithHelpers,
  Reason,
  type Slow,
  type Trouble,
  What,
  Why
} from "./RunHistory.ts"
import { compare, type Gone, type Loaded, Part, type PartChange, type Spent, type Where } from "./RunInside.ts"
import { isHidden } from "./RunRecord.ts"

// -----------------------------------------------------------------------------
// Names
// -----------------------------------------------------------------------------

const settingNames: ReadonlyArray<readonly [input: RegExp, name: string]> = [
  [/^(?:cfg|guidance)$/, "guidance"],
  [/^sampler_name$/, "sampler"],
  [/^(?:ckpt|checkpoint)_name$/, "checkpoint"],
  [/^(?:unet|(?:diffusion_)?model|gguf)_name$/, "model"],
  [/^lora(?:_name)?(?:_?\d+)?$/, "LoRA"],
  [/^vae_name$/, "VAE"],
  [/^clip_name\d*$/, "text encoder"],
  [/^control_?net(?:_name)?$/, "ControlNet"],
  [/^filename_prefix$/, "file name"],
  [/^(?:text|text_g|text_l|prompt|clip_l|clip_g|t5xxl)$/, "prompt"]
]

// What a setting is of, when several kinds of nodes have one of that name.
const settingOwners: ReadonlyArray<readonly [input: RegExp, classType: RegExp, name: string]> = [
  [/^model_name$/, /upscale/i, "upscaler"],
  [/^clip_name$/, /vision/i, "CLIP vision model"],
  [/^guidance$/, /flux/i, "Flux guidance"],
  [/^strength(?:_model)?$/, /lora/i, "LoRA strength"],
  [/^strength$/, /controlnet/i, "ControlNet strength"]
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
 * @since 0.0.13
 * @category naming
 */
export const setting = (input: string, classType = ""): string => {
  if (isHidden(input)) {
    return "setting"
  }
  const owned = Array.findFirst(settingOwners, ([name, owner]) => name.test(input) && owner.test(classType))
  const named = Array.findFirst(settingNames, ([name]) => name.test(input))
  return Option.match(owned, {
    onNone: () => Option.match(named, { onNone: () => String.replaceAll(input, "_", " "), onSome: ([, name]) => name }),
    onSome: ([, , name]) => name
  })
}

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
 * @since 0.0.13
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
  return isHidden(of)
    ? `another ${setting(input)}`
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

const nameAs = (form: Form, naming: Naming, count: number, model = ""): string => {
  const { isClass = false, isInAll = false, several } = naming
  const one = model === "" ? naming.one : `${naming.one} ${modelName(model)}`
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
 * @since 0.0.13
 * @category naming
 */
export const node = (classType: string): string => nameAs("the", namingOf(classType), 1)

// -----------------------------------------------------------------------------
// Differences
// -----------------------------------------------------------------------------

type InputsOf = Extract<Difference, { readonly _tag: "Inputs" }>
type Inputs = InputsOf["inputs"]
type Nodes = Extract<Difference, { readonly _tag: "Nodes" }>

// A difference as the other run would tell it.
const turnedInputs = (inputs: Inputs): Inputs =>
  Array.map(inputs, ({ input, other: theirs, own: mine }) => ({ input, own: theirs, other: mine }))

const turned = (difference: Difference): Difference =>
  Difference.match(difference, {
    Inputs: (each): Difference => ({ ...each, inputs: turnedInputs(each.inputs) }),
    Nodes: (each): Difference => ({ ...each, own: each.other, other: each.own })
  })

// The file of the LoRA that an input has.
const loraIn = (input: string, of: Json | undefined): string | null =>
  isLoraRow(of) ? (of.on ? of.lora : null) : Predicate.isString(of) && isLora(input, of) ? of : null

// A LoRA that only one of the runs has is spoken of as if a node had been put there for it, also when both have the node.
const told = (difference: Difference): Difference => {
  if (Predicate.isTagged(difference, "Nodes")) {
    return difference
  }
  const [{ input, other: theirs, own: mine }] = difference.inputs
  const nodesFor = (of: Json | undefined): ReadonlyArray<NodeWithHelpers> => {
    const model = loraIn(input, of)
    return model === null ? [] : [{ node: difference.nodes[0].node, classType: "LoraLoader", model, helpers: [] }]
  }
  const [has, lacks] = [nodesFor(mine), nodesFor(theirs)]
  return has.length === lacks.length ? difference : { _tag: "Nodes", own: has, other: lacks, readers: [] }
}

// A value with what `value` leaves out: its folder, its ending and the last of its digits.
const inFull = (input: string, of: Json): string =>
  isNumber(of)
    ? `${of}`
    : isLoraRow(of) && of.on && of.lora !== null
      ? `${of.lora} at ${of.strength}`
      : Predicate.isString(of) && String.isNonEmpty(of) && !isHidden(of)
        ? of
        : value(input, of)

// What the run gave an input. In full, when both runs would seem to have given it the same.
const valueOf = ({ input, other: theirs = null, own: mine = null }: InputDifference): string => {
  const short = value(input, mine)
  return short === value(input, theirs) ? inFull(input, mine) : short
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

const inputPhrase = (each: InputDifference, classType: string): string => {
  const { input, own: of } = each
  const name = setting(input, classType)
  if (of === undefined || of === "") {
    return `no ${name}`
  }
  if (isLink(of)) {
    return `the ${name} from another node`
  }
  const [unit, shown] = [counted.get(input), valueOf(each)]
  return unit !== undefined && isNumber(of)
    ? `${shown} ${of === 1 ? String.replace(unit, /s$/, "") : unit}`
    : // These say by themselves what they are.
      isHidden(of) || input === "sampler_name"
      ? shown
      : // As a node of its own is spoken of: `the LoRA ink`.
        `${loraIn(input, of) === null ? "" : "the "}${name} ${shown}`
}

const listed = (parts: ReadonlyArray<string>, and = " and "): string =>
  parts.length < 2
    ? Array.join(parts, "")
    : `${Array.join(Array.dropRight(parts, 1), ", ")}${and}${Array.join(Array.takeRight(parts, 1), "")}`

// More than this at once say nothing.
const mostNamed = 3

// Nodes in the order that they are in, those that go by one name together. In the place of others, a node
// goes by its class when its name does not tell them apart: every workflow has a sampler.
const namesOf = (
  nodes: ReadonlyArray<NodeRef & Partial<NodeWithHelpers>>,
  form: Form,
  others: ReadonlyArray<NodeRef> = []
): string => {
  const isTaken = (classType: string): boolean =>
    !isHidden(classType) &&
    ((others.length > 0 && namingOf(classType).isInAll === true) ||
      Array.some(others, (each) => each.classType !== classType && node(each.classType) === node(classType)))
  const alike = Record.values(
    Array.groupBy(
      Array.map(
        Array.dedupeWith(nodes, (one, two) => one.node === two.node),
        ({ classType, model }) => ({
          model,
          naming: isTaken(classType) ? classNaming(classType) : namingOf(classType)
        })
      ),
      ({ naming }) => naming.one
    )
  )
  const [shown, rest] = Array.splitAt(alike, alike.length > mostNamed ? mostNamed - 1 : mostNamed)
  const names = Array.map(shown, ([{ model, naming }, ...more]) => nameAs(form, naming, 1 + more.length, model))
  return listed(rest.length === 0 ? names : [...names, `${Array.flatten(rest).length} more nodes`])
}

// The value alone: `7`, or `1152 \u{d7} 768`.
const valuesOf = (inputs: Inputs): string => {
  if (!isSize(inputs)) {
    return listed(Array.map(inputs, (each) => valueOf(each)))
  }
  // ComfyUI works out the one that is 0 from the picture.
  const given = Array.filter(inputs, (each) => each.own !== 0)
  return given.length === 1
    ? listed(Array.map(given, (each) => `${valueOf(each)} ${each.input === "width" ? "wide" : "high"}`))
    : listed(
        Array.map(inputs, (each) => valueOf(each)),
        " \u{d7} "
      )
}

// Every workflow has a sampler with these settings, so it has to be said when they are those of another node.
const whereOf = ({
  inputs: [{ input }],
  nodes: [{ classType }, ...others]
}: Pick<InputsOf, "inputs" | "nodes">): string =>
  others.length === 0 &&
  /^(?:cfg|denoise|sampler_name|scheduler|steps)$/.test(input) &&
  !/^$|sampler|scheduler|guider|sigmas/i.test(classType)
    ? ` in ${node(classType)}`
    : ""

const inputsPhrase = ({ inputs, nodes }: Pick<InputsOf, "inputs" | "nodes">): string =>
  isSize(inputs) ? valuesOf(inputs) : listed(Array.map(inputs, (each) => inputPhrase(each, nodes[0].classType)))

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
 * @since 0.0.13
 * @category differences
 */
export const own = (difference: Difference): string =>
  Difference.match(told(difference), {
    Inputs: (each) => `${inputsPhrase(each)}${whereOf(each)}`,
    Nodes: ({ other: lacks, own: has }) =>
      has.length === 0
        ? `without ${namesOf(lacks, "the extra")}`
        : lacks.length === 0
          ? `with ${namesOf(has, "an extra")}`
          : namesOf(has, "the", lacks)
  })

/**
 * What the run that it is compared with has.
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
 * @since 0.0.13
 * @category differences
 */
export const other = (difference: Difference): string => own(turned(difference))

const isGiven = (of: Json | undefined): of is Json => of !== undefined && of !== ""

// Whether both runs gave the input a value of its own.
const isPlain = ([{ other: theirs, own: mine }]: Inputs): boolean =>
  mine !== undefined && theirs !== undefined && !isLink(mine) && !isLink(theirs)

const isSwap = ({ other: theirs, own: mine }: Nodes): boolean => mine.length > 0 && theirs.length > 0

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
 * @since 0.0.13
 * @category differences
 */
export const instead = (difference: Difference): string => {
  const mine = own(difference)
  return Difference.match(told(difference), {
    Inputs: (each) =>
      isPlain(each.inputs) && !isHidden(each.inputs[0].own) && !isHidden(each.inputs[0].other)
        ? `${inputsPhrase(each)} instead of ${valuesOf(turnedInputs(each.inputs))}${whereOf(each)}`
        : mine,
    Nodes: (nodes) => {
      const theirs = other(difference)
      return isSwap(nodes) ? `${mine} instead of ${theirs === mine ? "another one" : theirs}` : mine
    }
  })
}

// How a run was made, or is to be: `at 1152 \u{d7} 768, with guidance 7 and without the upscaler`. Each part says for
// itself whether it is with or without, so that nobody has to guess how far an `instead of` reaches.
const how = (all: ReadonlyArray<Difference>, say: (difference: Difference) => string): string => {
  const differences = Array.map(all, (each) => told(each))
  const nodes = Array.filter(differences, (each) => Predicate.isTagged(each, "Nodes"))
  const inputs = Array.filter(differences, (each) => Predicate.isTagged(each, "Inputs"))
  const settings = Array.dedupe(
    Array.map(
      Array.filter(inputs, (each) => !isSize(each.inputs)),
      (each) => say(each)
    )
  )
  const added = Array.flatMap(nodes, (each) => (each.other.length === 0 ? each.own : []))
  const left = Array.flatMap(nodes, (each) => (each.own.length === 0 ? each.other : []))
  const parts = [
    ...Array.map(
      Array.filter(inputs, (each) => isSize(each.inputs)),
      (each) => `at ${say(each)}`
    ),
    ...(settings.length > 0 ? [`with ${listed(settings)}`] : []),
    ...Array.map(
      Array.filter(nodes, (each) => isSwap(each)),
      (each) => `with ${instead(each)}`
    ),
    ...(added.length > 0 ? [`with ${namesOf(added, "an extra")}`] : []),
    ...(left.length > 0 ? [`without ${namesOf(left, "the extra")}`] : [])
  ]
  const isLong = parts.length > 2 || Array.some(parts, (each) => String.includes(each, " and "))
  return listed(parts, isLong ? ", and " : " and ")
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
 * @since 0.0.13
 * @category troubles
 */
export const what = ({ what: went }: Pick<Trouble, "what">): string =>
  What.match(went, {
    Black: () => "came out black",
    Dropped: () => "disappeared from ComfyUI",
    Failed: () => "stopped with an error",
    Lost: () => "lost the connection to ComfyUI",
    NotQueued: () => "most likely did not start",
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

const failedNode = (went: What): string | undefined =>
  Predicate.isTagged(went, "OutOfMemory") || Predicate.isTagged(went, "Failed") ? went.node : undefined

// What the one difference is that is left as the reason.
const blame = (difference: Difference, went: What, isSure: boolean): string => {
  const is = isSure ? "is most likely" : "may be"
  const worked = `a run with ${other(difference)} worked`
  return Difference.match(told(difference), {
    Inputs: ({ inputs, nodes }) => {
      const [first] = inputs
      const name = setting(first.input, nodes[0].classType)
      if (!isPlain(inputs) || !isGiven(first.own) || !isGiven(first.other)) {
        return !isGiven(first.other)
          ? `it ${is} the ${name}: a run without it worked`
          : `${worked}, so that ${is} the reason`
      }
      const theirs = `${valuesOf(turnedInputs(inputs))} worked`
      if (!isNumber(first.own) || !isNumber(first.other)) {
        const its = isHidden(first.own) ? "" : ` ${valuesOf(inputs)}`
        return `it ${is} the ${name}${its}${whereOf({ inputs, nodes })}: ${theirs}`
      }
      const isMany = counted.has(first.input) && first.own !== 1
      // Of what an error can be about, nobody knows whether it was too much.
      const degree = Predicate.isTagged(went, "Failed") ? "the reason" : degreeOf(inputs)
      return `${own(difference)} ${isSure && isMany ? "are most likely" : is} ${degree}: ${theirs}`
    },
    Nodes: (nodes) => {
      if (nodes.own.length === 0) {
        return `a run ${other(difference)} worked, so that ${is} the reason`
      }
      const failed = failedNode(went)
      // That it is the node which failed goes without saying.
      const isFailed = Array.some(nodes.own, (each) =>
        Array.some([each, ...each.helpers], (one) => one.node === failed)
      )
      return isSwap(nodes)
        ? isFailed && nodes.own.length === 1
          ? `a run with ${other(difference)} in its place worked`
          : `it ${is} ${own(difference)}: ${other(difference) === own(difference) ? "a run with another one worked" : worked}`
        : isFailed
          ? `a run ${other(difference)} worked`
          : `it ${is} ${namesOf(nodes.own, "the extra")}: a run without ${nodes.own.length > 1 ? "them" : "it"} worked`
    }
  })
}

type NotSettings = Extract<Why, { readonly _tag: "NotSettings" }>

// What a run did that differs only in what can't be the reason.
const elsewhere = ({ differences, isSameSeed }: NotSettings, went: What): string => {
  const isSame = differences.length === 0
  const isMemory = Predicate.isTagged(went, "OutOfMemory")
  const others = isSame
    ? "the same settings"
    : isMemory
      ? "a run that needs as much or more"
      : "a run that differs in nothing that matters here"
  // What comes after the node that failed may differ.
  const where = `${failedNode(went) === undefined ? "" : " there"}${isSame ? " in another run" : ""}`
  return isMemory
    ? `${others} had enough memory${where}, so something else most likely used it`
    : Predicate.isTagged(went, "Failed")
      ? `${others} worked${where}, so the reason is most likely not in the settings`
      : isSameSeed
        ? `${others} gave a picture${where}, so this was most likely chance`
        : `${others} gave a picture with another seed, so another seed may help`
}

const surroundings: Record<Extract<Why, { readonly _tag: "Surroundings" }>["what"], string> = {
  access: "ComfyUI isn't allowed to read or write a file that it needs",
  disk: "the disk of ComfyUI's computer is full",
  network: "the node tried to reach something over the network and got no answer"
}

const reasonOf = ({ what: went, why: because }: Omit<Trouble, "fixes" | "run">): string =>
  Why.match(because, {
    NotSettings: (each) => elsewhere(each, went),
    Setting: ({ differences }) => blame(differences[0], went, true),
    Surroundings: ({ what: cause }) => surroundings[cause],
    Unclear: ({ differences }) =>
      differences.length === 1
        ? blame(differences[0], went, false)
        : differences.length > mostNamed
          ? "it is too different from the runs that worked to tell the reason"
          : `the most similar run that worked was made ${how(
              Array.map(differences, (each) => turned(each)),
              (each) => instead(each)
            )}, which may be the reason`,
    Unknown: ({ isGpuUnknown = false }) =>
      isGpuUnknown
        ? "its record doesn't say which GPU it ran on, so it can't be compared with other runs"
        : "the other runs don't show why"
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

const isCompared = Why.isAnyOf(["NotSettings", "Setting", "Unclear"])

const problemOf = (problem: Problem, because: Why): string => {
  const { classType = "", code, input, value: given = null } = problem
  const whole = Array.findFirst(wholeProblems, ([known]) => known.test(code))
  if (Option.isSome(whole)) {
    return whole.value[1]
  }
  const name = setting(input ?? "", classType)
  const its = classType === "" ? "a node" : node(classType)
  const here = isCompared(because) ? Array.filter(because.differences, (each) => touches(each, problem)) : undefined
  // The other run had the same there, and ComfyUI took it.
  const before = here?.length === 0 ? ", though it did for another run" : ""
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
    return `${its} can't use what is connected to its ${name}`
  }
  // ComfyUI refuses a picture that is not there with a check of the node's own.
  const isLacking =
    /^(?:MissingInputFile|MissingModel|UnknownChoice|value_not_in_list)$/.test(code) ||
    (code === "custom_validation_failed" && /^(?:audio|file|image|mask|video)$/.test(input))
  const changed = Array.findFirst(
    Array.map(here ?? [], (each) => told(each)),
    (each) =>
      Predicate.isTagged(each, "Inputs") && isPlain(each.inputs)
        ? Option.map(
            Array.findFirst(each.inputs, (one) => one.input === input),
            (one) => ({ shown: valueOf(one), worked: `: ${valuesOf(turnedInputs(each.inputs))} worked` })
          )
        : Option.none()
  )
  const { shown, worked } = Option.getOrElse(changed, () => ({ shown: value(input, given), worked: before }))
  const asked =
    given === null || isHidden(given)
      ? `the requested ${name}`
      : isLacking
        ? `the ${name} "${shown}"`
        : `${name} ${shown}`
  return `${given === "" ? `${its} got no ${name}` : `ComfyUI does not ${isLacking ? "have" : "take"} ${asked}`}${worked}`
}

const refusalOf = ({ error, problems }: Extract<What, { readonly _tag: "Refused" }>, because: Why) =>
  error === "WorkflowNotFound"
    ? ["ComfyUI does not have this workflow"]
    : problems.length === 0
      ? ["ComfyUI did not take the workflow"]
      : Array.take(Array.dedupe(Array.map(problems, (each) => problemOf(each, because))), mostNamed)

const sentencesOf = (sentences: ReadonlyArray<string>): string =>
  Array.join(
    Array.map(sentences, (each) => `${String.capitalize(each)}.`),
    " "
  )

// What came instead of the answer.
const answerOf = ({ error, status }: { readonly error: string; readonly status?: number | undefined }): string =>
  status === undefined || error === "InvalidAnswer"
    ? error === "ComfyUnreachable"
      ? "ComfyUI did not answer"
      : error === "InvalidAnswer"
        ? "what ComfyUI answered could not be read"
        : "something went wrong on the way to ComfyUI"
    : status === 401 || status === 403
      ? `ComfyUI wants a login (${status})`
      : isFromBetween(status)
        ? `a server in front of ComfyUI got no answer from it (${status})`
        : status >= 500
          ? `ComfyUI had an error of its own (${status})`
          : `ComfyUI answered with ${status}`

const lookFirst = "look in ComfyUI's queue and output folder before you make it again"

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
 * @since 0.0.13
 * @category troubles
 */
export const why = (trouble: Omit<Trouble, "run">): string => {
  const { fixes, open, what: went, why: because } = trouble
  const isOpen = open !== undefined && fixes.length === 0
  const isLeft =
    Predicate.isTagged(went, "Dropped") ||
    Predicate.isTagged(went, "Lost") ||
    (Predicate.isTagged(went, "NotQueued") && went.mayBeThere)
  return sentencesOf([
    ...What.match(went, {
      Black: () => ["ComfyUI reported no error", reasonOf(trouble)],
      Dropped: () => [
        "someone may have taken it out of the queue, or ComfyUI was restarted, or it finished before that"
      ],
      Failed: ({ classType, message }) => [
        ...(Predicate.isTagged(because, "Surroundings")
          ? [placeOf(classType)]
          : isHidden(message)
            ? [placeOf(classType), "ComfyUI's log has the message"]
            : [`${placeOf(classType)}: ${message}`]),
        reasonOf(trouble)
      ],
      Lost: (each) => [
        each.error === "PromptNotFound"
          ? "ComfyUI no longer knows it, so it may have finished, or ComfyUI was restarted"
          : `${answerOf(each)}, so the run may have finished, or may still be going on`
      ],
      NotQueued: (each) => [
        answerOf(each),
        ...(each.mayBeThere && !isOpen ? ["ComfyUI may have it from an earlier try"] : [])
      ],
      OutOfMemory: ({ classType }) => [
        Array.some(fixes, (each) => Predicate.isTagged(each, "LeaveOut"))
          ? `${placeOf(classType)}, once the picture itself was made`
          : placeOf(classType),
        reasonOf(trouble)
      ],
      Refused: (each) => refusalOf(each, because)
    }),
    ...(isOpen ? ["another run may be making it already, or may have made it"] : []),
    ...(isOpen || (isLeft && fixes.length === 0) ? [lookFirst] : [])
  ])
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
 * @since 0.0.13
 * @category troubles
 */
export const fix = (of: Fix): string =>
  Fix.match(of, {
    Again: () => "again",
    Change: ({ changes }) =>
      how(
        Array.map(changes, (each) => turned(each)),
        (each) => own(each)
      ),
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
 * @since 0.0.13
 * @category times
 */
export const duration = (ms: number): string => (ms < 500 ? "less than a second" : inUnit(ms, unitOf(ms)))

// Two times that are not far apart are easier to compare in one unit, and in one in which they differ.
const insteadOf = (ms: number, usual: number): string => {
  if (usual < 500) {
    return `${duration(ms)} instead of ${duration(usual)}`
  }
  const [near, less] = [ms < 5 * usual ? unitOf(usual) : unitOf(ms), unitOf(usual)]
  if (near !== less) {
    return `${duration(ms)} instead of the usual ${duration(usual)}`
  }
  const isSame = inUnit(ms, less) === inUnit(usual, less)
  const unit = isSame ? (less === hours ? minutes : seconds) : less
  return `${inUnit(ms, unit)} instead of the usual ${Number.round(usual / unit.ms, unit.digits)}`
}

/**
 * How long a run took, behind what it is about: `It` + `took 17 seconds instead of
 * the usual 10`.
 *
 * **Example** (Heading a run that was slow)
 *
 * ```ts import.meta.vitest
 * import { RunWords } from "effect-comfy/records"
 *
 * RunWords.took({ ms: 16_800, usual: 9_700 }) // => "took 17 seconds instead of the usual 10"
 * RunWords.took({ ms: 300_000, usual: 42_000 }) // => "took 5 minutes instead of the usual 42 seconds"
 * ```
 *
 * @since 0.0.13
 * @category times
 */
export const took = ({ ms, usual }: Pick<Slow, "ms" | "usual">): string => `took ${insteadOf(ms, usual)}`

const madeOf = (because: ReadonlyArray<Difference>): string => `it was made ${how(because, (each) => instead(each))}`

const slowReason = (reason: Reason): string =>
  Reason.match(reason, {
    Anew: ({ because, nodes }) => {
      const ms = Number.sumAll(Array.map(nodes, (each) => each.ms))
      const isTold = because.length > 0 && because.length <= mostNamed
      return `${namesOf(nodes, "the")} had to run again, which took ${duration(ms)}${isTold ? `: ${madeOf(because)}` : ""}`
    },
    Busy: ({ nodes: [first] }) =>
      `each step of ${node(first.classType)} took ${Number.round(first.ms / first.usual, 1)} times as long as it should, so something else most likely used the GPU or its memory`,
    Loading: ({ after, ms, usual }) =>
      `${after === undefined ? "loading the model" : "the run before used another model, and loading this one"} took ${
        usual * 10 < ms ? duration(ms) : insteadOf(ms, usual)
      }`,
    Longer: ({ maybe, nodes: [first] }) => {
      const isTold = maybe.length > 0 && maybe.length <= mostNamed
      return `${node(first.classType)} took ${insteadOf(first.ms, first.usual)}${isTold ? `, maybe because ${madeOf(maybe)}` : ", and the other runs don't show why"}`
    },
    More: ({ because }) =>
      `it had more to do: ${madeOf(Array.take(because, mostNamed))}${because.length > mostNamed ? ", among other things" : ""}`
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
 * @since 0.0.13
 * @category times
 */
export const whySlow = ({ reasons }: Pick<Slow, "reasons">): string =>
  reasons.length === 0
    ? "The other runs don't show why."
    : sentencesOf(Array.map(Array.take(reasons, 2), (each) => slowReason(each)))

// -----------------------------------------------------------------------------
// Where the time went
// -----------------------------------------------------------------------------

type Loading = Extract<Part, { readonly _tag: "Loading" }>

const isLoading = (part: Part): part is Loading => Predicate.isTagged(part, "Loading")

const sumOf = (parts: ReadonlyArray<Part>): number => Number.sumAll(Array.map(parts, ({ ms }) => ms))

const thousandths: Unit = { name: "ms", ms: 1, digits: 0 }

// The unit for someone who compares two times: a few of a unit are told to the tenth, and 100 seconds are not 2 minutes.
const nearUnit = (ms: number): Unit => {
  if (ms < 0.9995 * seconds.ms) {
    return thousandths
  }
  const unit = ms < 2 * minutes.ms ? seconds : unitOf(ms)
  return ms < 10 * unit.ms ? { ...unit, digits: 1 } : unit
}

const inNearUnit = (ms: number, unit: Unit): string =>
  unit === thousandths ? `${Math.round(ms)} ms` : inUnit(ms, unit)

// `400 ms`, `3.8 seconds`, `38 seconds`, `2.5 minutes`.
const lasting = (ms: number): string => inNearUnit(ms, nearUnit(ms))

// `38 of 51 seconds`, `40 seconds of 3.5 minutes`, `38 of 40 ms`, or `all 51 seconds`.
const outOf = (ms: number, all: number): string => {
  const unit = nearUnit(all)
  const whole = inNearUnit(all, unit)
  if (inNearUnit(ms, unit) === whole) {
    return `all ${whole}`
  }
  return `${
    ms < unit.ms ? lasting(ms) : Number.round(ms / unit.ms, ms < 10 * unit.ms && unit !== thousandths ? 1 : unit.digits)
  } of ${whole}`
}

// `took 140 seconds instead of 100`, or `took 13 seconds instead of 20 ms` when they are far apart.
const tookInstead = (ms: number, before: number): string => {
  const [less, more] = [Math.min(ms, before), Math.max(ms, before)]
  if (more >= seconds.ms && more >= 5 * less) {
    return `took ${lasting(ms)} instead of ${lasting(before)}`
  }
  const near = nearUnit(less)
  const unit = near === thousandths && more >= seconds.ms ? { ...seconds, digits: 1 } : near
  return `took ${inNearUnit(ms, unit)} instead of ${Number.round(before / unit.ms, unit.digits)}`
}

// What comes from a disk is counted as files are, and what is in the memory of a GPU as that is.
const bytesRead = (count: number): string =>
  count >= 1e9 ? `${Number.round(count / 1e9, 1)} GB` : `${Math.max(1, Math.round(count / 1e6))} MB`
const bytesHeld = (count: number): string => `${Number.round(count / 1024 ** 3, 1)} GB`

const whereName = ({ classType, node: id }: Where): string => (classType === undefined ? `node ${id}` : node(classType))

// A model by its file, or else by what it is for, and by its class (`Flux`) where ComfyUI has one for each family.
const modelOf = ({ files, kind, model }: Pick<Loading, "files" | "kind" | "model">): string =>
  Option.match(
    Option.filter(Array.last(files), (file) => !isHidden(file)),
    {
      onNone: () =>
        ({
          clip: "the text encoder",
          model: model === undefined ? "the model" : `the ${model} model`,
          other: "a model",
          vae: "the VAE"
        })[kind],
      onSome: (file) => modelName(file)
    }
  )

// ComfyUI had it a moment ago, and not in some other session.
const justNow = 30 * minutes.ms

const partName = (part: Part): string =>
  Part.match(part, {
    Between: () => "ComfyUI's own work between the nodes",
    Busy: ({ node: at, what: cause }) =>
      ({
        compiles: `compiling a model for ${whereName(at)}`,
        downloads: `a download in ${whereName(at)}`,
        program: `another program that ${whereName(at)} started`,
        waits: `an answer from elsewhere that ${whereName(at)} waited for`
      })[cause],
    Loading: (load) => `loading ${modelOf(load)}`,
    Moving: ({ held, kind }) =>
      held === undefined
        ? `moving the weights of ${modelOf({ files: [], kind })} to the GPU again in every step`
        : `moving the part of ${modelOf({ files: [], kind })} that did not fit on the GPU`,
    Steps: ({ node: at, steps }) => `the ${steps} steps of ${whereName(at)}`,
    Work: ({ isOutsideSteps = false, node: at }) =>
      isOutsideSteps ? `what ${whereName(at)} did outside its steps` : whereName(at)
  })

// Behind a model that was loaded, and `that` or `which`.
const hadBefore = ({ ago, from, why: cause }: NonNullable<Loading["gone"]>): string =>
  ({
    emptied: "ComfyUI had been told to drop",
    idle: "ComfyUI had dropped while nobody used it",
    other: "ComfyUI had had before",
    room: `ComfyUI had ${ago < justNow ? "just " : ""}${from === "GPU" ? "moved off the GPU" : "dropped from memory"}`
  })[cause]

/**
 * What most of a run's time went on, as one sentence without its full stop. It is empty when
 * there are no parts.
 *
 * **Example** (A model that ComfyUI had, and dropped)
 *
 * ```ts import.meta.vitest
 * import { RunWords } from "effect-comfy/records"
 *
 * const nodes = [{ node: "4", classType: "CheckpointLoaderSimple" }] as const
 * const gone = { why: "room", ago: 60_000, from: "memory" } as const
 *
 * RunWords.went({
 *   ms: 51_000,
 *   parts: [{ _tag: "Loading", ms: 38_000, nodes, files: ["ink.safetensors"], kind: "model", gone }],
 *   again: [],
 *   always: []
 * }) // => "38 of 51 seconds went on loading a model that ComfyUI had just dropped from memory"
 * ```
 *
 * @since 0.0.14
 * @category times
 */
export const went = ({ ms, parts }: Spent): string => {
  const all = Array.filter(parts, (part) => isLoading(part))
  // A small VAE next to a checkpoint is not worth counting.
  const loads = Array.filter(all, (part) => part.ms >= sumOf(all) / 20)
  const loading = sumOf(loads)
  // A run can sample in several nodes, and what matters is all of it. The tiles of an upscaler are no such steps.
  const steps = Array.filter(
    Array.filter(parts, (part) => Predicate.isTagged(part, "Steps")),
    (part) => /sampler|detailer/i.test(part.node.classType ?? "")
  )
  const sampling =
    steps.length > 1
      ? [
          {
            ms: sumOf(steps),
            said: `the ${Number.sumAll(Array.map(steps, (each) => each.steps))} steps of ${steps.length} nodes`
          }
        ]
      : []
  const others = Array.map(
    Array.filter(parts, (part) => !isLoading(part)),
    (part) => ({ ms: part.ms, said: partName(part) })
  )
  const [longest = { ms: 0, said: "" }] = Array.sortWith([...sampling, ...others], (each) => -each.ms, Order.Number)
  const most = Math.max(loading, longest.ms)
  if (most < ms / 10) {
    return most > 0 ? `no part of the ${lasting(ms)} took longer than ${lasting(most)}` : ""
  }
  if (longest.ms > loading) {
    return `${outOf(longest.ms, ms)} went on ${longest.said}`
  }
  const headline = `${outOf(loading, ms)} went on loading ${loads.length === 1 ? "a model" : `${loads.length} models`}`
  // What is said of the models that ComfyUI had is said of them alone, and why they went when that is the same for all.
  const again = Array.filter(loads, ({ gone }) => gone !== undefined)
  const reasons = Array.dedupe(Array.flatMap(again, ({ gone }) => (gone === undefined ? [] : [hadBefore(gone)])))
  const reason = reasons.length === 1 ? reasons[0] : "ComfyUI had had before"
  return again.length === 0 || 2 * sumOf(again) < loading
    ? headline
    : again.length === loads.length
      ? `${headline} that ${reason}`
      : `${headline}, ${lasting(sumOf(again))} of it on ${again.length === 1 ? "one" : again.length} that ${reason}`
}

/**
 * What the words about a run need to know of others: the id of its own prompt, and of the run of
 * another prompt what to call it and whether it used other models (`RunInside.hasOtherModels`), when
 * that is known.
 *
 * @since 0.0.14
 * @category models
 */
export interface Others {
  readonly prompt?: string | undefined
  readonly nameOf?: ((prompt: string) => string | undefined) | undefined
  readonly hasOtherModels?: ((prompt: string) => boolean) | undefined
}

const isOthers = ({ by, why: cause }: Gone, { prompt }: Others): boolean =>
  cause === "room" && by !== undefined && by !== prompt

const whyGone = (name: string, gone: Gone & { readonly from?: "memory" | "GPU" }, others: Others): string => {
  const place = gone.from === "GPU" ? "on the GPU" : "in memory"
  const before = `${duration(gone.ago)} before`
  const needed =
    gone.for === undefined
      ? undefined
      : { clip: "the text encoder", model: "another model", other: "another model", vae: "the VAE" }[gone.for.kind]
  if (gone.why === "room" && gone.by === undefined) {
    return `ComfyUI had ${name} ${place} until it needed the room${needed === undefined ? "" : ` for ${needed}`}, ${before}`
  }
  const run = (gone.by === undefined ? undefined : others.nameOf?.(gone.by)) ?? "another run"
  return {
    emptied: `ComfyUI had ${name} ${place} until it was told to free its memory, ${before}`,
    idle: `ComfyUI had ${name} ${place} until nobody had used it for a while`,
    other: `ComfyUI still had ${name} ${place} ${before}`,
    room: isOthers(gone, others)
      ? // It can be the very run that made it.
        `ComfyUI had ${name} ${place} until ${run}${needed === undefined ? "" : ` needed the room for ${needed}`}, ${before}`
      : `earlier in the same run, ${name} had to make room for ${needed ?? "something else"}`
  }[gone.why]
}

// Two models that the run needed, and that had to make room for each other: `ink's text encoder and model`.
const bothOf = (load: Loading, rival: NonNullable<Loading["rival"]>): string => {
  const [mine, its] = [modelOf(load), modelOf(rival)]
  const parts = { clip: "text encoder", model: "model", other: "model", vae: "VAE" }
  return mine === its && load.files.length > 0
    ? `the ${parts[load.kind]} and the ${parts[rival.kind]} of ${mine}`
    : `${mine} and ${its}`
}

// A file that Linux still had in memory says nothing of the disk, and nor does the time that the model then took to get
// to the GPU.
const fromDisk = ({ read = 0, reading = 0, size = 0 }: Loading): ReadonlyArray<string> =>
  read < 1e8 || read < size * 0.4
    ? []
    : [
        `${bytesRead(read)} came from the disk${
          reading < 100 ? "" : `, at ${bytesRead(read / (reading / seconds.ms))} a second`
        }`
      ]

const whyMoved = (part: Extract<Part, { readonly _tag: "Moving" }>, isTold: boolean): ReadonlyArray<string> => {
  const { held, kind, ms, size } = part
  const model = modelOf({ files: [], kind })
  return held === undefined || size === undefined
    ? isTold
      ? []
      : [`${partName(part)} took ${lasting(ms)}`]
    : [
        `only ${bytesHeld(held)} of the ${bytesHeld(size)} of ${model} fitted on the GPU`,
        `the rest was moved there again in every step${isTold ? "" : `, which took ${lasting(ms)}`}`
      ]
}

/**
 * Why a run's time went there, in a few short sentences: how long it had waited in ComfyUI's queue
 * before, what had become of the model, how fast it came from the disk, how much of it fitted on the GPU, and what was made again though nothing about
 * it had changed. It can be empty.
 *
 * **Example** (Why the model had to be loaded)
 *
 * ```ts import.meta.vitest
 * import { RunWords } from "effect-comfy/records"
 *
 * const nodes = [{ node: "4", classType: "CheckpointLoaderSimple" }] as const
 * const gone = { why: "emptied", ago: 60_000, from: "memory" } as const
 *
 * RunWords.whyWent({
 *   ms: 51_000,
 *   parts: [{ _tag: "Loading", ms: 38_000, nodes, files: ["ink.safetensors"], kind: "model", gone }],
 *   again: [],
 *   always: []
 * }) // => "ComfyUI had ink in memory until it was told to free its memory, 60 seconds before."
 * ```
 *
 * @since 0.0.14
 * @category times
 */
export const whyWent = ({ again, always, ms, parts, waited = 0 }: Spent, others: Others = {}): string => {
  // What is said first is not said again.
  const most = went({ again, always, ms, parts })
  // What is less than this of a run is not worth a sentence.
  const isMuch = (part: { readonly ms: number }): boolean => part.ms >= ms / 20
  const loads = Array.take(
    Array.filter(
      Array.filter(parts, (part) => isLoading(part)),
      (part) => isMuch(part)
    ),
    2
  )
  const isTold = new Set(Array.flatMap(loads, ({ nodes }) => Array.map(nodes, ({ node: id }) => id)))
  const madeAgain = Array.filter(again, (each) => isMuch(each) && !isTold.has(each.node))
  // Of two that took turns, that is said once.
  const isSaid = (load: Loading): boolean =>
    loads[1] === load && loads[0]?.rival !== undefined && modelOf(loads[0].rival) === modelOf(load)
  const isForOthers = ({ gone }: Loading): boolean =>
    gone?.from === "memory" && isOthers(gone, others) && others.hasOtherModels?.(gone.by ?? "") === true
  return sentencesOf([
    ...(waited >= Math.max(seconds.ms, ms / 5) ? [`before that it waited ${lasting(waited)} in ComfyUI's queue`] : []),
    ...Array.flatMap(loads, (load) => [
      ...(loads.length === 1 && load === parts[0] ? [] : [`loading ${modelOf(load)} took ${lasting(load.ms)}`]),
      ...(load.gone === undefined
        ? []
        : load.gone.from !== "GPU" || load.rival === undefined
          ? [whyGone(modelOf(load), load.gone, others)]
          : isSaid(load)
            ? []
            : [`on the GPU, ${bothOf(load, load.rival)} took turns`]),
      ...fromDisk(load)
    ]),
    ...Array.flatMap(parts, (part) =>
      Predicate.isTagged(part, "Moving") && isMuch(part) ? whyMoved(part, String.endsWith(most, partName(part))) : []
    ),
    ...Array.map(Array.take(madeAgain, 1), (each) => {
      const result = `the result of ${whereName(each)}`
      return `${whyGone(result, each.gone, others)}, and making it again took ${lasting(each.ms)}`
    }),
    ...(Array.some(loads, (load) => isForOthers(load))
      ? ["runs with the same models one after another load them once"]
      : []),
    ...Array.flatMap(Array.take(always, 1), (each) =>
      each.ms >= ms / 4
        ? [
            `${whereName(each)} runs every time, because ${
              each.check === "always" ? "its own code asks for it" : "its check for changes fails"
            }, and it took ${lasting(each.ms)} with all that comes after it`
          ]
        : []
    )
  ])
}

// What made the difference, after `nearly all of it`.
const becauseOf = ({ after, before }: PartChange): string => {
  const both = tookInstead(after?.ms ?? 0, before?.ms ?? 0)
  if (after === undefined) {
    return before === undefined
      ? ""
      : Part.match(before, {
          Between: () => "without the time between the nodes",
          Busy: (part) => `without ${partName(part)}`,
          Loading: (part) => `as ${modelOf(part)} did not have to be loaded`,
          Moving: (part) => `without ${partName(part)}`,
          Steps: (part) => `without ${partName(part)}`,
          Work: (part) => `without ${part.isOutsideSteps === true ? "" : "the work of "}${partName(part)}`
        })
  }
  if (Predicate.isTagged(after, "Loading")) {
    const { gone } = after
    return before === undefined
      ? `for loading ${modelOf(after)}${gone === undefined ? "" : `, which ${hadBefore(gone)}`}`
      : `as loading ${modelOf(after)} ${both}`
  }
  if (Predicate.isTagged(after, "Steps") && before !== undefined && Predicate.isTagged(before, "Steps")) {
    // The time of all steps is their number times that of one, and what changed it more is said.
    const towards = Math.sign(after.ms - before.ms)
    const byCount = towards * (after.steps - before.steps) * before.perStep
    const byTime = towards * (after.perStep - before.perStep) * after.steps
    const [is, was] = [lasting(after.perStep), lasting(before.perStep)]
    const fewOrMany = `for ${after.steps} steps instead of ${before.steps}`
    if (is !== was && Math.min(byCount, byTime) > (towards * (after.ms - before.ms)) / 5) {
      return `${fewOrMany}, which took ${is} each instead of ${was}`
    }
    if (byCount > byTime) {
      return fewOrMany
    }
    if (is !== was) {
      return `as each step of ${whereName(after.node)} took ${is} instead of ${was}`
    }
  }
  return before === undefined ? `for ${partName(after)}` : `as ${partName(after)} ${both}`
}

interface Cause {
  readonly difference: number
  readonly said: string
}

const nodeOf = (part: Part | undefined): Where | undefined =>
  part === undefined || isLoading(part) || Predicate.isTagged(part, "Between") ? undefined : part.node

// The nodes that a run was in, those that only loaded a model before it was stopped as well.
const ranIn = (parts: ReadonlyArray<Part | undefined>): ReadonlySet<string> =>
  new Set(
    Array.flatMap(parts, (part) =>
      part !== undefined && isLoading(part)
        ? Array.map(part.nodes, ({ node: id }) => id)
        : Array.map(Array.fromNullishOr(nodeOf(part)), ({ node: id }) => id)
    )
  )

// All that a node did is one cause when it ran in one of the two alone: ComfyUI kept its result, say.
const causesOf = (changes: ReadonlyArray<PartChange>): ReadonlyArray<Cause> => {
  const ranBefore = ranIn(Array.map(changes, ({ before }) => before))
  const ranAfter = ranIn(Array.map(changes, ({ after }) => after))
  // A workflow that was numbered anew has the same node under another id.
  const earlier = new Map(
    Array.flatMap(changes, (change) => {
      const [was, is] = [nodeOf(change.before), nodeOf(change.after)]
      return was === undefined || is === undefined ? [] : [[is.node, was.node] as const]
    })
  )
  const idOf = (change: PartChange): string => {
    const id = nodeOf(change.after)?.node ?? ""
    return nodeOf(change.before)?.node ?? earlier.get(id) ?? id
  }
  return Array.sortWith(
    Array.flatMap(Record.values(Array.groupBy(changes, (change) => idOf(change))), (ofNode): ReadonlyArray<Cause> => {
      const [{ after, before }] = ofNode
      const difference = Number.sumAll(Array.map(ofNode, (change) => change.difference))
      const [was, is] = [nodeOf(before), nodeOf(after)]
      return was !== undefined && !ranAfter.has(was.node) && Array.every(ofNode, (change) => change.after === undefined)
        ? [{ difference, said: `as ${whereName(was)} did not run` }]
        : is !== undefined && !ranBefore.has(is.node) && Array.every(ofNode, (change) => change.before === undefined)
          ? [{ difference, said: `for ${whereName(is)}, which did not run in the earlier one` }]
          : Array.map(ofNode, (change) => ({ difference: change.difference, said: becauseOf(change) }))
    }),
    ({ difference }) => -Math.abs(difference),
    Order.Number
  )
}

/**
 * How much longer or shorter the later of two runs took, its wait in ComfyUI's queue included, and
 * what made most of the difference, as one sentence without its full stop.
 *
 * **Example** (The model had to be loaded again)
 *
 * ```ts import.meta.vitest
 * import { RunWords } from "effect-comfy/records"
 *
 * const node = { node: "3", classType: "KSampler" }
 * const steps = { _tag: "Steps", ms: 10_000, node, steps: 20, perStep: 500 } as const
 * const gone = { why: "room", ago: 60_000, from: "memory" } as const
 * const loading = { _tag: "Loading", ms: 38_000, nodes: [node], files: ["ink.safetensors"], kind: "model", gone } as const
 *
 * const before = { ms: 10_000, parts: [steps], again: [], always: [] }
 * const after = { ms: 48_000, parts: [loading, steps], again: [], always: [] }
 *
 * RunWords.differed(before, after) // => "the later run took 38 seconds longer, nearly all of it for loading ink, which ComfyUI had just dropped from memory"
 * ```
 *
 * @since 0.0.14
 * @category times
 */
export const differed = (before: Spent, after: Spent): string => {
  // What it waited is known of both, or it is left out.
  const queue =
    before.waited === undefined || after.waited === undefined
      ? { difference: 0, said: "" }
      : {
          difference: after.waited - before.waited,
          said: `as the wait in ComfyUI's queue ${tookInstead(after.waited, before.waited)}`
        }
  const longer = after.ms - before.ms + queue.difference
  // Two runs of the same are never equally long.
  if (Math.abs(longer) < Math.max(before.ms / 20, seconds.ms / 2)) {
    return "both runs took about as long"
  }
  const all = `the later run took ${lasting(Math.abs(longer))} ${longer > 0 ? "longer" : "less"}`
  const causes = Array.sortWith(
    [queue, ...causesOf(compare(before, after))],
    ({ difference }) => -Math.abs(difference),
    Order.Number
  )
  return Option.match(
    Array.findFirst(causes, ({ difference }) => Math.sign(difference) === Math.sign(longer)),
    {
      onNone: () => all,
      onSome: (most) => {
        const share = most.difference / longer
        const part = share > 0.9 ? "nearly all" : share > 0.5 ? "most" : lasting(Math.abs(most.difference))
        return `${all}, ${part} of it ${most.said}`
      }
    }
  )
}

/**
 * How much of several runs' time went on loading models, as one sentence without its full stop.
 *
 * **Example** (Two workflows in turn)
 *
 * ```ts import.meta.vitest
 * import { RunWords } from "effect-comfy/records"
 *
 * RunWords.loaded({ runs: 40, ms: 51 * 60_000, loading: 22 * 60_000, again: 18 * 60_000 }) // => "22 of 51 minutes in 40 runs went on loading models, 18 minutes of it on models that ComfyUI had dropped for those of another run"
 * ```
 *
 * @since 0.0.14
 * @category times
 */
export const loaded = ({ again, loading, ms, runs }: Loaded): string => {
  const part = again >= loading * 0.95 ? "all" : lasting(again)
  return `${outOf(loading, ms)} in ${runs === 1 ? "one run" : `${runs} runs`} went on loading models${
    again >= seconds.ms && again >= loading / 10
      ? `, ${part} of it on models that ComfyUI had dropped for those of another run`
      : ""
  }`
}
