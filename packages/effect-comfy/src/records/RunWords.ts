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
import { Array, Number, Option, Predicate, Record, String } from "effect"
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
