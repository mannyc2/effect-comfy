/**
 * Whether a node can have run out of memory for what differs between two runs.
 *
 * Both answers need a reason. A difference is to blame when the node was not there in
 * the other run, when it got a larger picture or more of the same model, or when it
 * uses another model, unless the names say that this is the smaller one. It is not when
 * it surely takes no more, since the other run had enough for that. Anything else is
 * a maybe: a node of someone's own can do what it likes.
 */
import { Array, Option, Order, Predicate, String } from "effect"
import { isLink } from "../../internal/apiGraph.ts"
import { isHidden } from "../RunRecord.ts"
import type { Found } from "./comparing.ts"
import { areAll, clearly, isAbout, isAdded, type Say, sizing } from "./costs.ts"
import { type Facts, type Node, upstream } from "./facts.ts"
import { acrossFrom, type Side } from "./groups.ts"
import { isOnlyTold, isPictureSize, stuffOf } from "./inputs.ts"
import {
  isAboutKept,
  isNoMore,
  isSameModel,
  isSmallerByName,
  type Kept,
  keptAs,
  keptIn,
  type Weight
} from "./precision.ts"
import { isNumber, type Json } from "./values.ts"

/** Where a run ran out of memory. */
export interface Place {
  /** The node. Not known when ComfyUI named none that the workflow has. */
  readonly node: string | undefined
  /** The nodes whose size counts for it. */
  readonly sizes: ReadonlySet<string>
  /** The nodes that it uses, itself among them: the loader of its model, or a ControlNet with what that needs. */
  readonly tools: ReadonlySet<string>
}

// What a text encoder made is there before anything uses it. Its own model is not needed any more then.
const isInUse = (input: string): boolean => !Array.contains(["clip", "picture"], stuffOf(input))

/** What counts for a node. All of the workflow when it is not known which node it is. */
export const placeOf = (own: Facts, node: string | undefined): Place => {
  if (node === undefined) {
    const all = new Set(own.byId.keys())
    return { node, sizes: all, tools: all }
  }
  const given = Array.flatMap(Array.fromIterable(own.byId.get(node)?.links ?? []), ([input, [source]]) =>
    stuffOf(input) === "picture" ? [] : [source]
  )
  return {
    node,
    sizes: sizing(own, node),
    tools: new Set([node, ...upstream(own.byId, given, (input) => isInUse(input))])
  }
}

// -----------------------------------------------------------------------------
// Sizes
// -----------------------------------------------------------------------------

const muchMemory = (found: Found, { sizes }: Place): Say => {
  const { difference, nodeRatio, ratio } = found
  if (Number.isNaN(ratio) || Number.isNaN(nodeRatio)) {
    return "maybe"
  }
  const isMore = ratio > 1 && nodeRatio > 1
  const isMuchMore = ratio >= clearly && nodeRatio >= clearly
  // A decoder needs what one picture takes. So a larger one can be too much, though there are fewer.
  const isLarger = ratio > 1 && Predicate.isTagged(difference, "Inputs") && isPictureSize(difference.inputs[0].input)
  return isMuchMore && isAbout(found, sizes) ? "yes" : isMore || isLarger ? "maybe" : "no"
}

/** How many times as large a picture gets, at least and at most. */
type Growth = readonly [least: number, most: number]

const growths: ReadonlyArray<readonly [classType: RegExp, growth: Growth]> = [
  [/^(?:KSampler|SamplerCustom|VAE(?:De|En)code)(?:Advanced|Tiled)?$/, [1, 1]],
  [/^(?:Image(?:Blur|Invert|Quantize|Sharpen)|Latent(?:Flip|Rotate))$/, [1, 1]],
  [/^(?:(?:Image|Latent)Crop(?:V\d)?|(?:Center|Random)CropImages)$/, [0, 1]],
  [/^ImageUpscaleWithModel/, [1, Number.POSITIVE_INFINITY]]
]
const anyGrowth: Growth = [0, Number.POSITIVE_INFINITY]

const growthIn = ({ classType, inputs }: Node): Growth => {
  const by = inputs.get("scale_by") ?? inputs.get("upscale_by")
  return isNumber(by)
    ? [by ** 2, by ** 2]
    : Option.match(
        Array.findFirst(growths, ([name]) => name.test(classType)),
        { onNone: () => anyGrowth, onSome: ([, growth]) => growth }
      )
}

// The nodes that only one of the runs has, without their helpers.
const lineOf = ({ difference, nodes }: Found, side: Side): ReadonlyArray<Node> =>
  Predicate.isTagged(difference, "Nodes")
    ? Array.filter(nodes[side], ({ id }) => Array.some(difference[side], ({ node }) => node === id))
    : []

// Whether it is a picture, and nothing else, that the others get from the nodes that only one of the runs has.
const isOfPictures = ({ difference }: Found): boolean =>
  Predicate.isTagged(difference, "Nodes") &&
  Array.every(difference.readers, ({ inputs }) => Array.every(inputs, ({ input }) => stuffOf(input) === "picture"))

const picturesOf = ({ links }: Node): ReadonlyArray<string> =>
  Array.filter(Array.fromIterable(links.keys()), (input) => stuffOf(input) === "picture")

// Whether each of them works on the one picture that the node before gives, so that only the last one's counts.
const isRow = (line: ReadonlyArray<Node>, { shape }: Facts): boolean => {
  const ids = new Set(Array.map(line, ({ id }) => id))
  const last = Array.filter(line, ({ id }) => Array.some(shape.readers.get(id) ?? [], (reader) => !ids.has(reader.id)))
  return last.length === 1 && Array.every(line, (each) => picturesOf(each).length === 1)
}

// How much larger a picture comes out of them than it went in, when they were put in between.
const growthOf = (found: Found, side: Side): Growth => {
  const line = lineOf(found, side)
  return found.isBetween && isOfPictures(found) && isRow(line, found.runs[side])
    ? Array.reduce(line, [1, 1], ([least, most]: Growth, each): Growth => {
        const [low, high] = growthIn(each)
        return [least * low, most * high]
      })
    : anyGrowth
}

// -----------------------------------------------------------------------------
// Models
// -----------------------------------------------------------------------------

/** A model file with the node that loads it. */
interface Loaded extends Weight {
  readonly node: string
}

// An option such as `fp8_e4m3fn` or `4bit` says how much of the model is kept. The name of a way to pay
// attention can have `fp8` in it as well.
const saidBy = (input: string, value: Json | undefined): Option.Option<Kept> =>
  Predicate.isString(value) && isAboutKept(input) ? keptAs(value) : Option.none()

const byBits = Order.mapInput(Order.Number, ({ bits }: Kept) => bits)

// When no option of the node says anything else, it keeps what the file has. A GGUF file stays as it is.
const keptBy = ({ inputs }: Node, file: string | undefined): Kept => {
  const said = Array.getSomes(Array.map(Array.fromIterable(inputs), ([input, value]) => saidBy(input, value)))
  const isFixed = file !== undefined && /\.gguf$/i.test(file)
  return !isFixed && Array.isReadonlyArrayNonEmpty(said) ? Array.min(said, byBits) : keptIn(file)
}

const loadedBy = (nodes: ReadonlyArray<Node>, isMeant: (file: string) => boolean = () => true): ReadonlyArray<Loaded> =>
  Array.flatMap(nodes, (each) =>
    Array.map(
      Array.filter(each.models, (file) => isMeant(file)),
      (file) => ({ node: each.id, file, kept: keptBy(each, file) })
    )
  )

// The model files of a difference that only this side uses.
const broughtBy = ({ difference, nodes, runs }: Found, side: Side): ReadonlyArray<Loaded> =>
  loadedBy(nodes[side], (file) =>
    Predicate.isTagged(difference, "Inputs")
      ? Array.some(difference.inputs, (each) => each[side] === file)
      : !runs[acrossFrom(side)].files.has(file)
  )

// The model files that the other run used in the place of a difference. Both can have the node that loads one: a
// checkpoint is still there for its decoder when the model comes from a loader of its own.
const replacedBy = (found: Found): ReadonlyArray<Loaded> => {
  const { difference, isBetween, runs } = found
  const { byId } = runs.other
  const before =
    Predicate.isTagged(difference, "Inputs") || isBetween
      ? []
      : Array.flatMap(difference.readers, ({ inputs }) =>
          Array.flatMap(inputs, ({ input, other }) =>
            other !== undefined && isLink(other)
              ? Array.fromIterable(upstream(byId, [other[0]], (each) => stuffOf(each) === stuffOf(input)))
              : []
          )
        )
  return [
    ...broughtBy(found, "other"),
    ...loadedBy(Array.flatMap(Array.dedupe(before), (id) => Option.toArray(Option.fromUndefinedOr(byId.get(id)))))
  ]
}

// A record can hide a value, and what comes from another node is not in it.
const isTold = (value: Json | undefined): boolean => !isHidden(value) && !isLink(value)

const areTold = ({ difference }: Found): boolean =>
  Predicate.isTagged(difference, "Nodes") ||
  Array.every(difference.inputs, ({ other, own }) => isTold(own) && isTold(other))

// Whether a model takes more memory than those that the other run had in its place.
const isHeavier = (own: Weight, others: ReadonlyArray<Weight>): Say => {
  const same = Array.filter(others, ({ file }) => isSameModel(own.file, file))
  if (Array.some(same, ({ kept }) => isNoMore(own.kept, kept))) {
    return "no"
  }
  // The same model takes more when more bits of it are kept. Another one does unless the names say otherwise.
  const isOpen =
    same.length > 0
      ? Array.some(same, ({ kept }) => own.kept.bits === kept.bits)
      : Array.some(others, (other) => isSmallerByName(own, other))
  return isOpen ? "maybe" : "yes"
}

const mostOf = (says: ReadonlyArray<Say>): Say =>
  Option.getOrElse(
    Array.findFirst(["yes", "maybe"] as const, (say) => Array.contains(says, say)),
    () => "no"
  )

const modelMemory = (found: Found, { tools }: Place): Say => {
  const others = replacedBy(found)
  const says = Array.map(broughtBy(found, "own"), (each): Say => {
    const say = isHeavier(each, others)
    return say === "yes" && !tools.has(each.node) ? "maybe" : say
  })
  return areTold(found) ? mostOf(says) : "maybe"
}

/** The nodes that a difference in their inputs is about, each with what it was in the other run. */
const pairsOf = ({ nodes }: Found): ReadonlyArray<readonly [mine: Node, theirs: Node]> =>
  Array.zip(nodes.own, nodes.other)

const optionMemory = (found: Found, { tools }: Place): Say => {
  const { difference } = found
  if (Predicate.isTagged(difference, "Nodes") || !areTold(found)) {
    return "maybe"
  }
  const [{ input, other, own }] = difference.inputs
  const [its, across] = [saidBy(input, own), saidBy(input, other)]
  if (Option.isNone(its) && Option.isNone(across)) {
    return "maybe"
  }
  // A workflow can load two models with the same option, and need only one of them where it failed.
  return mostOf(
    Array.map(pairsOf(found), ([mine, theirs]): Say => {
      const [file, otherFile] = [mine.models[0], theirs.models[0]]
      const kept = Option.getOrElse(its, () => keptIn(file))
      const otherKept = Option.getOrElse(across, () => keptIn(otherFile))
      if (isNoMore(kept, otherKept)) {
        return "no"
      }
      // Another option of the node can still have the model kept small.
      return tools.has(mine.id) && keptBy(mine, file).bits > keptBy(theirs, otherFile).bits ? "yes" : "maybe"
    })
  )
}

/** Whether a node would keep more of the other run's model than that run did, for an option such as `weight_dtype`. */
export const keepsMore = (found: Found): boolean =>
  Predicate.isTagged(found.difference, "Inputs") &&
  Array.every(found.difference.inputs, ({ input }) => isAboutKept(input)) &&
  Array.some(pairsOf(found), ([mine, theirs]) => {
    const file = theirs.models[0]
    return !isNoMore(keptBy(mine, file), keptBy(theirs, file))
  })

// -----------------------------------------------------------------------------
// Nodes
// -----------------------------------------------------------------------------

const isAmong = ({ nodes }: Found, node: string | undefined): boolean => Array.some(nodes.own, ({ id }) => id === node)

const addedMemory = (found: Found, place: Place): Say => {
  const ofModels = modelMemory(found, place)
  const [least, most] = growthOf(found, "own")
  return isAmong(found, place.node) || ofModels === "yes" || (least >= clearly && isAbout(found, place.sizes))
    ? "yes"
    : ofModels === "no" && most <= 1
      ? "no"
      : "maybe"
}

// What two nodes make is as large when they are given the same numbers for it. Those that differ are differences
// of their own. A size that comes from another node, or goes by a name, is in no record.
const isSameBySize = (mine: Node, theirs: Node): boolean => {
  const isGiven = (input: string): boolean => isNumber(mine.inputs.get(input)) && isNumber(theirs.inputs.get(input))
  const areBoth = (name: RegExp): boolean => name.test(mine.classType) && name.test(theirs.classType)
  return (
    (areBoth(/^Empty\w*(?:Image|Latent)\w*$/) &&
      Array.every(Array.fromIterable(mine.inputs.keys()), (input) => isGiven(input))) ||
    (areBoth(/^(?:ImageScaleBy|LatentUpscaleBy)$/) && isGiven("scale_by"))
  )
}

// The loaders of ComfyUI, and those for GGUF files, have all of a model on the GPU. Others can keep a part elsewhere.
const isPlainLoader = ({ classType, inputs }: Node): boolean =>
  /^(?:(?:ImageOnly)?CheckpointLoader(?:Simple)?|(?:(?:Dual|Quadruple|Triple)?CLIP|CLIPVision|ControlNet|UNET|VAE)Loader|(?:(?:Dual|Quadruple|Triple)?CLIP|Unet)LoaderGGUF(?:Advanced)?)$/.test(
    classType
  ) && !Array.contains(Array.fromIterable(inputs.values()), "cpu")

// Whether a node does piece by piece what another one does at once, as `VAEDecodeTiled` and `VAEDecode`.
const isTiledFrom = (tiled: Node, whole: Node): boolean =>
  tiled.classType !== whole.classType && String.replace(tiled.classType, /[ _]?tiled/i, "") === whole.classType

const swappedMemory = (found: Found, place: Place): Say => {
  const [own, other] = [lineOf(found, "own"), lineOf(found, "other")]
  const ofModels = modelMemory(found, place)
  const isWhole = Array.some(
    own,
    (mine) => mine.id === place.node && Array.some(other, (theirs) => isTiledFrom(theirs, mine))
  )
  if (ofModels === "yes" || isWhole) {
    return "yes"
  }
  const isLighter =
    ofModels === "no" &&
    broughtBy(found, "own").length > 0 &&
    Array.every([...own, ...other], (each) => isPlainLoader(each))
  const isNoLarger = Array.every(own, (mine) =>
    Array.every(other, (theirs) => isTiledFrom(mine, theirs) || isSameBySize(mine, theirs))
  )
  return isLighter || isNoLarger ? "no" : "maybe"
}

const nodesMemory = (found: Found, place: Place): Say =>
  areAll(found, (classType) => isOnlyTold(classType)) && !isAmong(found, place.node)
    ? "no"
    : isAdded(found)
      ? addedMemory(found, place)
      : swappedMemory(found, place)

// A run does not fail for want of what only takes more.
const missingMemory = (found: Found): Say => {
  const [least] = growthOf(found, "other")
  const isMore = isOfPictures(found) ? least >= 1 : found.isBetween && broughtBy(found, "other").length > 0
  return isMore || areAll(found, (classType) => isOnlyTold(classType)) ? "no" : "maybe"
}

// -----------------------------------------------------------------------------
// By kind
// -----------------------------------------------------------------------------

const no = (): Say => "no"
const maybe = (): Say => "maybe"

const memory: Record<Found["kind"], (found: Found, place: Place) => Say> = {
  amount: muchMemory,
  guidance: no,
  look: no,
  lora: maybe,
  missing: missingMemory,
  model: modelMemory,
  name: no,
  nodes: nodesMemory,
  other: optionMemory,
  portion: muchMemory,
  sampler: no,
  scheduler: no,
  steps: no,
  strength: (found) => (isAdded(found) ? "maybe" : "no"),
  words: no
}

/** Whether a node can have run out of memory for a difference. */
export const canTakeMemory = (found: Found, place: Place): Say => memory[found.kind](found, place)
