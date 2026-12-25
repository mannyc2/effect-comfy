/**
 * What made a picture: the prompt, the models and the settings, read from the
 * workflow that ran (`ApiWorkflow`).
 *
 * A workflow has many texts, models and numbers, and most did not make the
 * picture one asks about. This starts at the node that gave the picture and goes
 * back to the sampler that made it from noise, and from there to its model, its
 * prompt and its seed. So a negative prompt is never taken for the prompt, nor an
 * upscaler for the model. What it cannot tell for certain it leaves out, such as a
 * prompt that another model wrote.
 *
 * @since 0.0.8
 */
import { Array, Equal, Number, Option, Predicate, Record, Result, Schema, String } from "effect"
import * as ModelFiles from "../internal/modelFiles.ts"
import * as ApiWorkflow from "./ApiWorkflow.ts"
import * as NodeSpec from "./NodeSpec.ts"

// -----------------------------------------------------------------------------
// Models
// -----------------------------------------------------------------------------

/**
 * How a sampler was set. `denoise` is how much of the picture it made anew, 1
 * being all of it.
 *
 * @since 0.0.8
 * @category models
 */
export const Pass = Schema.Struct({
  steps: Schema.optional(Schema.Finite),
  cfg: Schema.optional(Schema.Finite),
  guidance: Schema.optional(Schema.Finite),
  sampler: Schema.optional(Schema.String),
  scheduler: Schema.optional(Schema.String),
  denoise: Schema.optional(Schema.Finite)
})

/**
 * @since 0.0.8
 * @category models
 */
export type Pass = typeof Pass.Type

/**
 * A LoRA and the strength it was used with.
 *
 * @since 0.0.8
 * @category models
 */
export const Lora = Schema.Struct({ name: Schema.String, strength: Schema.optional(Schema.Finite) })

/**
 * @since 0.0.8
 * @category models
 */
export type Lora = typeof Lora.Type

/**
 * What made a picture. `models` and `loras` are named as their files, without the
 * folder and the ending, or as one of ComfyUI's partner nodes calls its model.
 * `passes` has the sampler that began the picture first, and then each that
 * worked on it further. What a workflow does not tell is missing.
 *
 * @since 0.0.8
 * @category models
 */
export const Recipe = Schema.Struct({
  prompt: Schema.optional(Schema.String),
  models: Schema.Array(Schema.String),
  loras: Schema.Array(Lora),
  passes: Schema.Array(Pass),
  seed: Schema.optional(Schema.Int)
})

/**
 * @since 0.0.8
 * @category models
 */
export type Recipe = typeof Recipe.Type

/**
 * The recipe that tells nothing.
 *
 * @since 0.0.8
 * @category constructors
 */
export const empty: Recipe = { models: [], loras: [], passes: [] }

// -----------------------------------------------------------------------------
// Following links
// -----------------------------------------------------------------------------

type Specs = Readonly<Record<string, NodeSpec.NodeSpec>>

// What is read once is kept. In a broken workflow, texts and switches can lead to
// themselves by several ways, and following each way anew would never end.
interface Run {
  readonly nodes: ApiWorkflow.Nodes
  readonly specs: Specs
  /** What the outputs that only hand a value on give. */
  readonly values: Map<string, unknown>
  readonly texts: Map<string, Option.Option<string>>
}

const runOf = (nodes: ApiWorkflow.Nodes, specs: Specs): Run => ({ nodes, specs, values: new Map(), texts: new Map() })

/** A link into a node: the input it goes to, the type of what it gives, and where from. */
interface Wire {
  readonly input: string
  readonly type: string
  readonly source: ApiWorkflow.LinkSource
}

// More than any workflow has in a row. A broken one can go round.
const farthest = 1000

// What an input was given, past the nodes that only hand a value on: one that holds
// a number or a text, one that shows it, and ComfyUI's switch, which takes one of two
// as its toggle says. Of another node that switches, a workflow does not tell which one
// it took.
const settled = (run: Run, value: unknown, hops = 0): unknown =>
  Option.match(ApiWorkflow.followLink(run.nodes, value), {
    onNone: () => value,
    onSome: ({ id, node: { class_type: classType, inputs }, slot }) => {
      const next = (input: string) =>
        hops > farthest ? undefined : settled(run, Option.getOrUndefined(Record.get(inputs, input)), hops + 1)
      const read = () => {
        if (/^Primitive(?:Int|Float|Boolean|String|StringMultiline)$/.test(classType)) {
          return next("value")
        }
        if (classType === "PreviewAny") {
          return next("source")
        }
        if (classType === "ComfySwitchNode") {
          const isOn = next("switch")
          return Predicate.isBoolean(isOn) ? next(isOn ? "on_true" : "on_false") : undefined
        }
        // `BeebleSwitchXImageEdit` is no switch.
        return /switch(?!x)/i.test(classType) ? undefined : value
      }
      const key = `${id} ${slot}`
      if (!run.values.has(key)) {
        // What leads back here gives nothing.
        run.values.set(key, undefined)
        run.values.set(key, read())
      }
      return run.values.get(key)
    }
  })

const given = (run: Run, { inputs }: ApiWorkflow.ApiNode, input: string): unknown =>
  settled(run, Option.getOrUndefined(Record.get(inputs, input)))

const isNumber = Schema.is(Schema.Finite)

// Whether an input has a value that is not known here, such as one that a node of a node pack works out.
const isUnread = (run: Run, node: ApiWorkflow.ApiNode, input: string): boolean => {
  const value = given(run, node, input)
  return Record.has(node.inputs, input) && !isNumber(value) && !Predicate.isString(value) && !Predicate.isBoolean(value)
}

const numberAt = (run: Run, node: ApiWorkflow.ApiNode, input: string): Option.Option<number> =>
  Option.liftPredicate(given(run, node, input), (value) => isNumber(value))

const nameAt = (run: Run, node: ApiWorkflow.ApiNode, input: string): Option.Option<string> =>
  Option.filter(
    Option.liftPredicate(given(run, node, input), (value) => Predicate.isString(value)),
    (text) => String.isNonEmpty(text)
  )

// The types of the links that lead from a picture to what made it, by what their
// inputs are called in ComfyUI's nodes, for a class that no spec is given for.
const typesByName: ReadonlyArray<readonly [name: RegExp, type: string]> = [
  [/^(?:model\d?|model_negative)$/, "MODEL"],
  [/^guider$/, "GUIDER"],
  [/^sampler$/, "SAMPLER"],
  [/^sigmas$/, "SIGMAS"],
  [/^noise$/, "NOISE"],
  [/^(?:positive|negative|cond\d|conditioning(?:_\w+)?)$/, "CONDITIONING"],
  [/^(?:samples\d*|latent|latent_image)$/, "LATENT"],
  [/^(?:images?_?\d*|pixels)$/, "IMAGE"]
]

// Of an input that takes anything, the type tells nothing.
const isOneType = (type: string): boolean => /^[^*,]+$/.test(type) && !String.startsWith(type, "COMFY_")

// `image0` of `images.image0`, which a node with any number of images has.
const lastName = (input: string): string => String.replace(input, /^.*\./, "")

// What an input takes: by its class, or else by what it is called.
const takenBy = ({ specs }: Run, node: ApiWorkflow.ApiNode, input: string): Option.Option<string> =>
  Option.firstSomeOf([
    Option.filter(
      Option.map(
        Option.flatMap(Record.get(specs, node.class_type), ({ inputs }) =>
          Array.findFirst(inputs, ({ name }) => name === input)
        ),
        (slot) => NodeSpec.socketType(slot)
      ),
      (type) => isOneType(type)
    ),
    Option.map(
      Array.findFirst(typesByName, ([name]) => name.test(lastName(input))),
      ([, type]) => type
    )
  ])

const typeOf = (run: Run, node: ApiWorkflow.ApiNode, input: string, { node: source, slot }: ApiWorkflow.LinkSource) =>
  Option.orElse(
    Option.filter(
      Option.map(
        Option.flatMap(Record.get(run.specs, source.class_type), ({ outputs }) => Array.get(outputs, slot)),
        ({ type }) => type
      ),
      (type) => isOneType(type)
    ),
    () => takenBy(run, node, input)
  )

/** The links into a node that give one of these types. */
const wiresOf = (run: Run, node: ApiWorkflow.ApiNode, ...types: ReadonlyArray<string>): ReadonlyArray<Wire> =>
  Array.filter(
    Array.getSomes(
      Array.map(Record.toEntries(node.inputs), ([input, value]) =>
        Option.flatMap(ApiWorkflow.followLink(run.nodes, settled(run, value)), (source) =>
          Option.map(typeOf(run, node, input, source), (type): Wire => ({ input, type, source }))
        )
      )
    ),
    ({ type }) => Array.contains(types, type)
  )

// How many of its inputs of these types are linked to something, also where that is not known.
const linkedOf = (run: Run, node: ApiWorkflow.ApiNode, ...types: ReadonlyArray<string>): number =>
  Array.countBy(
    Record.toEntries(node.inputs),
    ([input, value]) =>
      Option.isSome(ApiWorkflow.followLink(run.nodes, value)) &&
      Option.exists(takenBy(run, node, input), (type) => Array.contains(types, type))
  )

// All that is reached from a node, itself first and the nearest before the rest.
const reached = (
  from: ApiWorkflow.LinkSource,
  next: (source: ApiWorkflow.LinkSource) => ReadonlyArray<Wire>
): Array.NonEmptyReadonlyArray<ApiWorkflow.LinkSource> => {
  const found: Array.NonEmptyArray<ApiWorkflow.LinkSource> = [from]
  const seen = new Set([`${from.id} ${from.slot}`])
  for (const source of found) {
    for (const wire of next(source)) {
      const key = `${wire.source.id} ${wire.source.slot}`
      if (!seen.has(key)) {
        seen.add(key)
        found.push(wire.source)
      }
    }
  }
  return found
}

// Each node once, also one that is reached by several of its outputs.
const onceEach = (sources: ReadonlyArray<ApiWorkflow.LinkSource>): ReadonlyArray<ApiWorkflow.LinkSource> =>
  Array.dedupeWith(sources, (one, other) => one.id === other.id)

// -----------------------------------------------------------------------------
// What a picture was made by
// -----------------------------------------------------------------------------

// What leads from a picture to the picture that it was made of.
const pictures = ["IMAGE", "LATENT", "VIDEO"]

const isPass = (run: Run, node: ApiWorkflow.ApiNode): boolean =>
  linkedOf(run, node, "MODEL", "GUIDER") > 0 &&
  (Record.has(node.inputs, "sampler_name") || linkedOf(run, node, "SAMPLER") > 0)

/** The node that a node has this from, such as its `GUIDER`. */
const part = (run: Run, node: ApiWorkflow.ApiNode, type: string): Option.Option<ApiWorkflow.LinkSource> =>
  Option.map(Array.head(wiresOf(run, node, type)), ({ source }) => source)

// The node that says how the noise goes down, past those that cut a piece off, and which piece that is.
const sigmasOf = (run: Run, node: ApiWorkflow.ApiNode) =>
  Option.map(part(run, node, "SIGMAS"), (first) => {
    const all = reached(first, ({ node: each }) => wiresOf(run, each, "SIGMAS"))
    return {
      node: Array.lastNonEmpty(all).node,
      // The second output of `SplitSigmas` is what is left when most of the noise is gone.
      isRest: Array.some(all, ({ node: each, slot }) => String.startsWith(each.class_type, "SplitSigmas") && slot > 0)
    }
  })

// The numbers of ComfyUI's `ManualSigmas`: how much noise there is before each step, and after the last.
const listed = (run: Run, node: ApiWorkflow.ApiNode): ReadonlyArray<number> =>
  node.class_type === "ManualSigmas"
    ? Array.getSomes(
        Array.map(
          Array.fromIterable(
            String.matchAll(
              Option.getOrElse(nameAt(run, node, "sigmas"), () => ""),
              /[-+]?(?:\d*\.?\d+)(?:e[-+]?\d+)?/gi
            )
          ),
          ([text]) => Number.parse(text)
        )
      )
    : []

const denoiseOf = (run: Run, node: ApiWorkflow.ApiNode): Option.Option<number> =>
  Option.orElse(numberAt(run, node, "denoise"), () =>
    Option.flatMap(sigmasOf(run, node), (sigmas) => numberAt(run, sigmas.node, "denoise"))
  )

// Whether a pass begins with nothing but noise. One that goes on from a picture keeps some of what is in it.
// None when a value that says so is not known.
const isFresh = (run: Run, node: ApiWorkflow.ApiNode): Option.Option<boolean> => {
  const sigmas = sigmasOf(run, node)
  const adds = given(run, node, "add_noise")
  const isPartial =
    adds === "disable" ||
    adds === false ||
    Option.exists(numberAt(run, node, "start_at_step"), (step) => step > 0) ||
    Option.exists(part(run, node, "NOISE"), ({ node: noise }) => noise.class_type === "DisableNoise") ||
    Option.exists(denoiseOf(run, node), (denoise) => denoise < 1) ||
    Option.exists(
      sigmas,
      ({ isRest, node: from }) => isRest || Option.exists(Array.head(listed(run, from)), (most) => most < 1)
    )
  const isUnknown =
    Array.some(["add_noise", "start_at_step", "denoise"], (input) => isUnread(run, node, input)) ||
    Option.exists(sigmas, ({ node: from }) =>
      Array.some(["denoise", "sigmas"], (input) => isUnread(run, from, input))
    ) ||
    Array.some(["NOISE", "SIGMAS"], (type) => linkedOf(run, node, type) > 0 && Option.isNone(part(run, node, type)))
  return isPartial ? Option.some(false) : isUnknown ? Option.none() : Option.some(true)
}

// Nodes that ask a company's service for a picture say what for in an input called `prompt`, or `model.prompt`.
const inputNamed = (node: ApiWorkflow.ApiNode, name: string): Option.Option<string> =>
  Array.findFirst(Record.keys(node.inputs), (input) => lastName(input) === name)

const isPartner = ({ specs }: Run, node: ApiWorkflow.ApiNode): boolean =>
  Option.exists(Record.get(specs, node.class_type), ({ apiNode }) => apiNode === true) &&
  Option.isSome(inputNamed(node, "prompt"))

// -----------------------------------------------------------------------------
// The prompt
// -----------------------------------------------------------------------------

// What a node that holds one text calls it.
const textNames = ["value", "text", "string", "prompt", "positive"]

// More than any prompt. A few nodes that each join a text to itself make one that no computer can hold.
const longest = 1_000_000

// A text that an input was given. None when another model wrote it, or a node made it in a way that is not known here.
const textOf = (run: Run, value: unknown, hops = 0): Option.Option<string> => {
  const own = settled(run, value)
  if (Predicate.isString(own)) {
    return Option.some(own)
  }
  return Option.flatMap(ApiWorkflow.followLink(run.nodes, own), ({ id, node: { class_type: classType, inputs } }) => {
    const get = (input: string) =>
      hops > farthest ? Option.none() : Option.flatMap(Record.get(inputs, input), (each) => textOf(run, each, hops + 1))
    const read = () => {
      if (classType === "StringConcatenate") {
        return Option.filter(
          Option.map(Option.all([get("string_a"), get("delimiter"), get("string_b")]), (parts) =>
            Array.join(parts, "")
          ),
          (text) => text.length <= longest
        )
      }
      const [only, ...others] = Record.keys(inputs)
      const isText =
        /text|string|prompt/i.test(classType) &&
        Array.contains(textNames, String.toLowerCase(only ?? "")) &&
        others.length === 0
      return only !== undefined && isText ? get(only) : Option.none()
    }
    if (!run.texts.has(id)) {
      // What leads back here gives nothing.
      run.texts.set(id, Option.none())
      run.texts.set(id, read())
    }
    return Option.flatten(Option.fromUndefinedOr(run.texts.get(id)))
  })
}

// What encoders call their text, the one that says most first: some take a list of tags for a second encoder too.
const promptNames = ["prompt", "text", "t5xxl", "text_g", "clip_g", "text_l", "clip_l", "positive", "caption"]

// The first of these inputs that has any text. None when one before it has a text that is not known.
const promptOf = (run: Run, node: ApiWorkflow.ApiNode): Option.Option<string> => {
  const texts = Array.map(Array.getSomes(Array.map(promptNames, (name) => inputNamed(node, name))), (input) =>
    Option.map(textOf(run, Option.getOrUndefined(Record.get(node.inputs, input))), (text) => String.trim(text))
  )
  return Option.filter(
    Option.flatten(Array.findFirst(texts, (text) => Option.isNone(text) || String.isNonEmpty(text.value))),
    (text) => String.isNonEmpty(text)
  )
}

const isNegative = ({ input }: Wire): boolean => /neg/i.test(input)

// Which of the outputs of this type a link is from.
const nthOf = ({ specs }: Run, { node, slot }: ApiWorkflow.LinkSource, type: string): number =>
  Option.match(Record.get(specs, node.class_type), {
    onNone: () => slot,
    onSome: ({ outputs }) => Array.countBy(Array.take(outputs, slot), (output) => output.type === type)
  })

// The conditions that a condition was made of. A node that has a positive and a negative one gives them in this order.
const conditionsOf = (run: Run, source: ApiWorkflow.LinkSource): ReadonlyArray<Wire> => {
  const wires = wiresOf(run, source.node, "CONDITIONING")
  const [negative, positive] = Array.partition(wires, (wire) =>
    isNegative(wire) ? Result.succeed(wire) : Result.fail(wire)
  )
  // This one takes out what the text says.
  if (source.node.class_type === "ConditioningZeroOut") {
    return []
  }
  const nth = nthOf(run, source, "CONDITIONING")
  return negative.length > 0 ? (nth === 0 ? positive : nth === 1 ? negative : []) : positive
}

// Of a sampler, or else of its guider.
const positiveOf = (run: Run, node: ApiWorkflow.ApiNode): Option.Option<ApiWorkflow.LinkSource> => {
  const guiders = Array.flatMap(Array.fromOption(part(run, node, "GUIDER")), (first) =>
    reached(first, ({ node: guider }) => wiresOf(run, guider, "GUIDER"))
  )
  return Option.map(
    Array.findFirst(
      Array.flatMap([node, ...Array.map(guiders, (each) => each.node)], (each) => wiresOf(run, each, "CONDITIONING")),
      (wire) => !isNegative(wire)
    ),
    ({ source }) => source
  )
}

// The nodes that the positive condition of a pass was made by.
const conditioning = (run: Run, node: ApiWorkflow.ApiNode): ReadonlyArray<ApiWorkflow.LinkSource> =>
  Option.match(positiveOf(run, node), {
    onNone: () => [],
    onSome: (first) => reached(first, (source) => conditionsOf(run, source))
  })

const promptOfPass = (run: Run, node: ApiWorkflow.ApiNode): Option.Option<string> => {
  const sources = conditioning(run, node)
  // Without a text that is not known, the others would be half the prompt.
  if (
    Array.some(
      sources,
      (each) => linkedOf(run, each.node, "CONDITIONING") > wiresOf(run, each.node, "CONDITIONING").length
    )
  ) {
    return Option.none()
  }
  // The ones that a condition starts from.
  const texts = Array.map(
    Array.filter(
      sources,
      (source) =>
        source.node.class_type !== "ConditioningZeroOut" &&
        conditionsOf(run, source).length === 0 &&
        nthOf(run, source, "CONDITIONING") === 0
    ),
    (source) => promptOf(run, source.node)
  )
  return Option.filter(
    Option.map(Option.all(texts), (all) => Array.join(Array.dedupe(all), "\n")),
    (text) => String.isNonEmpty(text)
  )
}

// -----------------------------------------------------------------------------
// Models and settings
// -----------------------------------------------------------------------------

// What loaders call the file of the model itself. A checkpoint's can load a text encoder and a VAE too.
const modelInput = /^(?:ckpt|checkpoint|unet|model|diffusion_model|transformer|gguf)(?:_(?:name|path|file))?$/i

const modelOf = (run: Run, node: ApiWorkflow.ApiNode): Option.Option<string> =>
  Option.map(
    Option.filter(
      Option.flatMap(
        Array.findFirst(Record.keys(node.inputs), (input) => modelInput.test(lastName(input))),
        (input) => nameAt(run, node, input)
      ),
      // An address on the web can have a key in it.
      (file) => /^[^\p{Cc}?"<>|]{1,250}$/u.test(file) && !String.includes(file, "://")
    ),
    (file) => ModelFiles.modelName(file)
  )

// A row of rgthree's Power Lora Loader, whose inputs hold objects.
const decodeRow = Schema.decodeUnknownOption(
  Schema.Struct({ on: Schema.Boolean, lora: Schema.String, strength: Schema.Finite })
)

const strengthNames = ["strength_model", "strength", "model_strength", "model_str", "lora_strength"]

// The LoRAs that a node puts on a model, without those that are off.
const lorasOf = (run: Run, node: ApiWorkflow.ApiNode): ReadonlyArray<Lora> =>
  Array.filter(
    Array.getSomes(
      Array.map(Record.toEntries(node.inputs), ([input, value]): Option.Option<Lora> => {
        const row = decodeRow(value)
        if (Option.isSome(row)) {
          return row.value.on && ModelFiles.isModelFile(row.value.lora)
            ? Option.some({ name: ModelFiles.modelName(row.value.lora), strength: row.value.strength })
            : Option.none()
        }
        // `lora_name`, `lora_name_2`, `loras.0.lora_name`: what belongs to it is named in the same way.
        return Option.flatMap(String.match(input, /^(.*\.)?lora(?:_name)?(_?\d+)?$/i), ([, group = "", nth = ""]) => {
          const isOff = Array.some(["enabled", "on"], (name) => given(run, node, `${group}${name}${nth}`) === false)
          return Option.map(
            Option.filter(nameAt(run, node, input), (file) => ModelFiles.isModelFile(file) && !isOff),
            (file) => ({
              name: ModelFiles.modelName(file),
              strength: Option.getOrUndefined(
                Option.firstSomeOf(Array.map(strengthNames, (name) => numberAt(run, node, `${group}${name}${nth}`)))
              )
            })
          )
        })
      })
    ),
    ({ strength }) => strength !== 0
  )

// The models that a pass used and the LoRAs on them, in the order they were put on.
const modelsOf = (run: Run, node: ApiWorkflow.ApiNode) => {
  const wires = (from: ApiWorkflow.ApiNode) => {
    const all = wiresOf(run, from, "MODEL")
    // Which of several models a node goes on with is known only of those that merge them.
    return all.length < 2 || /merge/i.test(from.class_type) ? all : Array.filter(all, ({ input }) => input === "model")
  }
  const holder = Option.getOrElse(
    Option.map(part(run, node, "GUIDER"), ({ node: guider }) => guider),
    () => node
  )
  const nodes = onceEach(Array.flatMap(wires(holder), ({ source }) => reached(source, (each) => wires(each.node))))
  return {
    models: Array.getSomes(
      Array.map(nodes, ({ node: each }) => (wires(each).length === 0 ? modelOf(run, each) : Option.none()))
    ),
    loras: Array.reverse(Array.flatMap(nodes, ({ node: each }) => Array.reverse(lorasOf(run, each))))
  }
}

const passOf = (run: Run, node: ApiWorkflow.ApiNode): Pass => {
  const sigmas = Option.map(sigmasOf(run, node), (from) => from.node)
  const guider = Option.map(part(run, node, "GUIDER"), (from) => from.node)
  const sampler = Option.map(part(run, node, "SAMPLER"), (from) => from.node)
  // Of this node, or else of the other.
  const numberOf = (input: string, other: Option.Option<ApiWorkflow.ApiNode>) =>
    Option.orElse(numberAt(run, node, input), () => Option.flatMap(other, (each) => numberAt(run, each, input)))
  const nameOf = (input: string, other: Option.Option<ApiWorkflow.ApiNode>) =>
    Option.orElse(nameAt(run, node, input), () => Option.flatMap(other, (each) => nameAt(run, each, input)))
  const numbers = Record.getSomes({
    steps: Option.orElse(numberOf("steps", sigmas), () =>
      Option.flatMap(sigmas, (each) => Option.liftPredicate(listed(run, each).length - 1, (steps) => steps > 0))
    ),
    cfg: numberOf("cfg", guider),
    guidance: Option.firstSomeOf(Array.map(conditioning(run, node), (each) => numberAt(run, each.node, "guidance"))),
    denoise: denoiseOf(run, node)
  })
  const names = Record.getSomes({
    sampler: nameOf("sampler_name", sampler),
    scheduler: nameOf("scheduler", sigmas)
  })
  return { ...numbers, ...names }
}

const seedNames = ["seed", "noise_seed"]

// ComfyUI draws seeds that JSON's numbers cannot hold too. One that was read wrong gives another picture.
const seedOf = (run: Run, node: ApiWorkflow.ApiNode): Option.Option<number> =>
  Option.filter(
    Option.firstSomeOf(
      Array.flatMap([node, ...Array.fromOption(Option.map(part(run, node, "NOISE"), (from) => from.node))], (each) =>
        Array.flatMap(seedNames, (input) => [
          numberAt(run, each, input),
          // A node that only holds a seed.
          Option.flatMap(ApiWorkflow.followLink(run.nodes, given(run, each, input)), (from) =>
            Option.firstSomeOf(Array.map(seedNames, (name) => numberAt(run, from.node, name)))
          )
        ])
      )
    ),
    (seed) => globalThis.Number.isSafeInteger(seed) && seed >= 0
  )

// -----------------------------------------------------------------------------
// The recipe
// -----------------------------------------------------------------------------

const from = (run: Run, id: string, node: ApiWorkflow.ApiNode): Recipe => {
  // Whether this is a pass that makes a picture from nothing. None where that is not known.
  const freshness = (each: ApiWorkflow.LinkSource) =>
    isPass(run, each.node) ? isFresh(run, each.node) : Option.some(false)
  // What such a node was given before that, it only looked at.
  const isStart = (each: ApiWorkflow.LinkSource) => isPartner(run, each.node) || Option.contains(freshness(each), true)
  const upstream = (source: ApiWorkflow.LinkSource) =>
    onceEach(reached(source, (each) => (isStart(each) ? [] : wiresOf(run, each.node, ...pictures))))
  const sources = upstream({ id, node, slot: 0 })
  const passes = Array.filter(sources, (each) => isPass(run, each.node))
  const fresh = Array.filter(sources, (each) => isStart(each))
  // What began the picture, or else the first that worked on one. A picture that is put together from
  // several has several.
  const certain = Array.isReadonlyArrayNonEmpty(fresh) ? fresh : Array.fromOption(Array.last(passes))
  // One that may have begun it too leaves only what is true either way.
  const starts = onceEach([...certain, ...Array.filter(passes, (each) => Option.isNone(freshness(each)))])
  return ofAll(
    Array.map(starts, (first) => {
      const later = Array.reverse(
        Array.filter(
          passes,
          (each) => each.id !== first.id && Array.some(upstream(each), ({ id: at }) => at === first.id)
        )
      )
      const isAsked = isPartner(run, first.node)
      const all = isAsked ? later : [first, ...later]
      const used = Array.map(all, (each) => modelsOf(run, each.node))
      const asked = isAsked
        ? Option.orElse(modelOf(run, first.node), () =>
            Option.map(Record.get(run.specs, first.node.class_type), ({ displayName }) => displayName)
          )
        : Option.none()
      return {
        ...Record.getSomes({
          prompt: isAsked ? promptOf(run, first.node) : promptOfPass(run, first.node)
        }),
        ...Record.getSomes({ seed: isAsked ? Option.none<number>() : seedOf(run, first.node) }),
        models: Array.dedupe([...Array.fromOption(asked), ...Array.flatMap(used, ({ models }) => models)]),
        loras: Array.dedupe(Array.flatMap(used, ({ loras }) => loras)),
        passes: Array.map(all, (each) => passOf(run, each.node))
      }
    })
  )
}

const same = <A>(one: A, other: A): Option.Option<A> => (Equal.equals(one, other) ? Option.some(one) : Option.none())

/**
 * What two recipes have in common: what can be said of both their pictures.
 *
 * @since 0.0.8
 * @category combining
 */
export const common = (one: Recipe, other: Recipe): Recipe => ({
  ...Record.filter({ prompt: one.prompt, seed: one.seed }, (value, key) => value !== undefined && value === other[key]),
  models: Array.intersection(one.models, other.models),
  loras: Array.intersection(one.loras, other.loras),
  passes: Option.getOrElse(same(one.passes, other.passes), () => [])
})

// What can be said of all.
const ofAll = ([first, ...others]: ReadonlyArray<Recipe>): Recipe =>
  first === undefined ? empty : Array.reduce(others, first, (all, each) => common(all, each))

// The nodes that show or save what is of these types, also where the workflow does not tell which one they got.
const outputsOf = (run: Run, ...types: ReadonlyArray<string>) =>
  Array.filter(
    Record.toEntries(run.nodes),
    ([, node]) =>
      (Option.exists(Record.get(run.specs, node.class_type), ({ outputNode }) => outputNode) ||
        Record.has(node.inputs, "filename_prefix") ||
        /^(?:Save|Preview)/.test(node.class_type)) &&
      // It writes out what a value is.
      node.class_type !== "PreviewAny" &&
      wiresOf(run, node, ...types).length + linkedOf(run, node, ...types) > 0
  )

const isSaving = ([, { inputs }]: readonly [id: string, node: ApiWorkflow.ApiNode]): boolean =>
  Record.has(inputs, "filename_prefix")

// Those that save, or else those that show.
const savingFirst = (all: ReturnType<typeof outputsOf>): ReadonlyArray<string> => {
  const saving = Array.filter(all, (each) => isSaving(each))
  return Array.map(saving.length > 0 ? saving : all, ([id]) => id)
}

// What the names of a node's files start with, without their folder and up to the first
// `%pattern%`, which ComfyUI fills in. None when that is nothing, or is not known.
const startOf = (run: Run, node: ApiWorkflow.ApiNode): Option.Option<string> =>
  Option.filter(
    Option.map(nameAt(run, node, "filename_prefix"), (prefix) =>
      // A pattern can have a slash in it.
      String.replace(String.replace(String.replaceAll(prefix, /%[^%]*%/g, "%"), /^.*[\\/]/su, ""), /%.*$/su, "")
    ),
    (start) => String.isNonEmpty(start)
  )

/**
 * The nodes that may have given a picture whose file has this name: those that save
 * under a name like it, or for a preview (`ComfyUI_temp_…`) those that show one. One whose
 * name for its files is not known may have too. For a file that was renamed it is every
 * node that saves a picture.
 *
 * **Example** (Finding what saved a file)
 *
 * ```ts import.meta.vitest
 * import { Schema } from "effect"
 * import { Samples } from "effect-comfy/testing"
 * import { ApiWorkflow, Recipe } from "effect-comfy/workflow"
 *
 * const ran = Schema.decodeUnknownSync(ApiWorkflow.Nodes)(Samples.txt2img)
 *
 * Recipe.makersOf(ran, {}, "ComfyUI_00001_.png") // => ["9"]
 * ```
 *
 * @since 0.0.8
 * @category getters
 */
export const makersOf = (ran: ApiWorkflow.Nodes, specs: Specs, fileName: string): ReadonlyArray<string> => {
  const run = runOf(ran, specs)
  const all = outputsOf(run, "IMAGE")
  if (/_temp_[a-z]{5}_/.test(fileName)) {
    const showing = Array.filter(all, (each) => !isSaving(each))
    return Array.map(showing.length > 0 ? showing : all, ([id]) => id)
  }
  const saving = Array.map(
    Array.filter(all, (each) => isSaving(each)),
    ([id, node]) => ({ id, start: startOf(run, node) })
  )
  const isLike = (start: string) => String.startsWith(fileName, start)
  return Array.some(saving, ({ start }) => Option.exists(start, (text) => isLike(text)))
    ? Array.map(
        Array.filter(saving, ({ start }) => Option.isNone(start) || isLike(start.value)),
        ({ id }) => id
      )
    : savingFirst(all)
}

/**
 * Reads what made a picture from the workflow that ran. `madeBy` has the ids of the
 * nodes that gave it, such as the `SaveImage` that ComfyUI lists it under, and is all
 * nodes that save a picture when it is left out (`makersOf` finds them by the name of a
 * file). Of several, the recipe has what they have in common, as it does of a picture put
 * together from several. It tells more with the `specs` of ComfyUI, and needs them for
 * nodes whose inputs are called other things than in ComfyUI's own.
 *
 * The seed is that of the workflow. In one that the editor saved it can be the seed of
 * the next run, so leave it out there.
 *
 * **Example** (Reading what made a picture)
 *
 * ```ts import.meta.vitest
 * import { Schema } from "effect"
 * import { Samples } from "effect-comfy/testing"
 * import { ApiWorkflow, Recipe } from "effect-comfy/workflow"
 *
 * const ran = Schema.decodeUnknownSync(ApiWorkflow.Nodes)(Samples.txt2img)
 * const recipe = Recipe.make(ran, {})
 *
 * recipe.prompt // => "a cat in a hat"
 * recipe.models // => ["v1-5-pruned-emaonly"]
 * recipe.passes // => [{ steps: 20, cfg: 8, sampler: "euler", scheduler: "normal", denoise: 1 }]
 * recipe.seed // => 156680208700286
 * ```
 *
 * @since 0.0.8
 * @category constructors
 */
export const make = (ran: ApiWorkflow.Nodes, specs: Specs, madeBy?: ReadonlyArray<string>): Recipe => {
  const run = runOf(ran, specs)
  // A picture that nothing is known of has nothing in common with the others.
  return ofAll(
    Array.map(madeBy ?? savingFirst(outputsOf(run, ...pictures)), (id) =>
      Option.match(Record.get(ran, id), { onNone: () => empty, onSome: (node) => from(run, id, node) })
    )
  )
}
