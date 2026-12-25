/** What a workflow is set to, read through the nodes that only hand a value on. */
import { Array, Number, Option, Predicate, Record, String } from "effect"
import type { ApiWorkflow } from "effect-comfy/workflow"
import type { Settings } from "../data/Collection.ts"
import { worked } from "./arithmetic.ts"

export type Api = Readonly<Record<string, ApiWorkflow.ApiNode>>

interface Linked {
  readonly nodeId: string
  readonly slot: number
}

export const linkIn = (value: unknown): Option.Option<Linked> =>
  Array.isArray(value) && value.length === 2 && Predicate.isString(value[0]) && Predicate.isNumber(value[1])
    ? Option.some({ nodeId: value[0], slot: value[1] })
    : Option.none()

export const inputsOf = (api: Api, nodeId: string): Readonly<Record<string, unknown>> =>
  Option.match(Record.get(api, nodeId), { onNone: () => ({}), onSome: ({ inputs }) => inputs })

export const inputOf = (api: Api, nodeId: string, key: string): Option.Option<unknown> =>
  Record.get(inputsOf(api, nodeId), key)

const holders = ["PrimitiveInt", "PrimitiveFloat", "PrimitiveBoolean", "PrimitiveString", "PrimitiveStringMultiline"]

/** What the node an input is linked to gives it, for the few nodes whose output is known without a run. */
const given = (api: Api, { nodeId, slot }: Linked, depth: number): Option.Option<unknown> =>
  Option.flatMap(Record.get(api, nodeId), ({ class_type: classType }) => {
    if (Array.contains(holders, classType)) {
      return valueOf(api, nodeId, "value", depth)
    }
    if (classType === "ComfySwitchNode") {
      return Option.flatMap(valueOf(api, nodeId, "switch", depth), (on) =>
        valueOf(api, nodeId, on === true ? "on_true" : "on_false", depth)
      )
    }
    if (classType === "ComfyMathExpression") {
      return Option.map(sumOf(api, nodeId, depth), (value) => (slot === 1 ? Math.trunc(value) : value))
    }
    return classType === "ResolutionSelector" ? resolution(api, nodeId, slot, depth) : Option.none()
  })

/** What a `ComfyMathExpression` comes to. Its slot 0 is a float, and 1 is an integer. */
const sumOf = (api: Api, nodeId: string, depth: number): Option.Option<number> =>
  Option.flatMap(
    Option.filter(valueOf(api, nodeId, "expression", depth), (each) => Predicate.isString(each)),
    (expression) =>
      worked(
        expression,
        Record.fromEntries(
          Array.flatMap(Record.keys(inputsOf(api, nodeId)), (key) =>
            Array.map(
              Option.toArray(
                Option.filter(valueOf(api, nodeId, key, depth), (each) => Predicate.isNumber(each))
              ),
              (value) => [String.replace(key, "values.", ""), value] as const
            )
          )
        )
      )
  )

/** The width (slot 0) or height (slot 1) that a `ResolutionSelector` works out. */
const resolution = (api: Api, nodeId: string, slot: number, depth: number): Option.Option<number> =>
  Option.map(
    Option.all({
      ratio: Option.flatMap(
        Option.filter(valueOf(api, nodeId, "aspect_ratio", depth), (each) => Predicate.isString(each)),
        (text) => Option.fromNullishOr(/^(\d+):(\d+)/.exec(text))
      ),
      pixels: Option.filter(valueOf(api, nodeId, "megapixels", depth), (each) => Predicate.isNumber(each))
    }),
    ({ pixels, ratio: [, across, down] }) => {
      const share = globalThis.Number(across) / globalThis.Number(down)
      const height = Math.sqrt((pixels * 1024 * 1024) / share)
      return Math.round((slot === 0 ? height * share : height) / 8) * 8
    }
  )

/** What an input comes to, when that is known without a run. */
export const valueOf = (api: Api, nodeId: string, key: string, depth = 0): Option.Option<unknown> =>
  depth > 12
    ? Option.none()
    : Option.flatMap(inputOf(api, nodeId, key), (value) =>
        Option.match(linkIn(value), {
          onNone: () => Option.some(value),
          onSome: (link) => given(api, link, depth + 1)
        })
      )

export const numberAt = (api: Api, nodeId: string, key: string) =>
  Option.filter(valueOf(api, nodeId, key), (each) => Predicate.isNumber(each))
export const textAt = (api: Api, nodeId: string, key: string) =>
  Option.filter(valueOf(api, nodeId, key), (each) => Predicate.isString(each))

/** The node an input is linked to, past the ones that only hand things on. */
export const sourceOf = (api: Api, nodeId: string, key: string): Option.Option<string> =>
  Option.flatMap(
    Option.flatMap(inputOf(api, nodeId, key), (each) => linkIn(each)),
    (link) =>
      Option.match(Record.get(api, link.nodeId), {
        onNone: () => Option.none(),
        onSome: ({ class_type: classType }) =>
          classType === "ComfySwitchNode"
            ? Option.flatMap(valueOf(api, link.nodeId, "switch"), (on) =>
                sourceOf(api, link.nodeId, on === true ? "on_true" : "on_false")
              )
            : Option.some(link.nodeId)
      })
  )

const firstSome = <A>(options: ReadonlyArray<Option.Option<A>>): Option.Option<A> => Option.firstSomeOf(options)

interface Sampling {
  readonly nodeId: string
  readonly steps: Option.Option<number>
}

/** The nodes that sample, and how many steps each makes. */
export const samplingsOf = (api: Api): ReadonlyArray<Sampling> =>
  Array.map(
    Array.filter(
      Record.toEntries(api),
      ([, { class_type: classType }]) => /^(?:KSampler|SamplerCustom)/.test(classType) && classType !== "KSamplerSelect"
    ),
    ([nodeId]) => ({
      nodeId,
      steps: firstSome([
        numberAt(api, nodeId, "steps"),
        Option.flatMap(sourceOf(api, nodeId, "sigmas"), (sigmas) =>
          firstSome([
            numberAt(api, sigmas, "steps"),
            Option.map(textAt(api, sigmas, "sigmas"), (text) => String.split(text, ",").length - 1)
          ])
        )
      ])
    })
  )

const sizeFrom = (api: Api, nodeId: string): Pick<Settings, "width" | "height" | "frames"> => {
  // A node that finds the size itself, from a picture or a part of the workflow, says so with 0.
  const sizeAt = (key: string) => Option.filter(numberAt(api, nodeId, key), (size) => size > 0)
  const width = sizeAt("width")
  const height = sizeAt("height")
  const frames = firstSome([sizeAt("length"), sizeAt("video_frames")])
  return Record.getSomes({ width, height, frames })
}

/** The one that takes the time. */
export const longestOf = (api: Api): Option.Option<Sampling> =>
  Array.head(Array.sortWith(samplingsOf(api), ({ steps }) => -Option.getOrElse(steps, () => 0), Number.Order))

const written = ["text", "prompt", "t5xxl", "text_g", "clip_l"]
const leading = ["positive", "guider", "conditioning", "cond", "positive_cond"]

/** Text, and the input that holds it. */
export interface Written {
  readonly node: string
  readonly key: string
  readonly text: string
}

/** The text of an input, wherever it is written. */
const writtenAt = (api: Api, node: string, key: string, depth: number): Option.Option<Written> =>
  Option.flatMap(inputOf(api, node, key), (value) =>
    Option.match(linkIn(value), {
      onNone: () => (Predicate.isString(value) ? Option.some({ node, key, text: value }) : Option.none()),
      onSome: ({ nodeId }) =>
        depth < 12 && Option.exists(Record.get(api, nodeId), (each) => Array.contains(holders, each.class_type))
          ? writtenAt(api, nodeId, "value", depth + 1)
          : Option.none()
    })
  )

/** The text that a node makes, or that it was told to follow, past what only changes it. */
export const textFrom = (api: Api, nodeId: string, depth: number): Option.Option<Written> =>
  depth > 12
    ? Option.none()
    : Option.orElse(firstSome(Array.map(written, (key) => writtenAt(api, nodeId, key, 0))), () =>
        firstSome(
          Array.map(leading, (key) =>
            Option.flatMap(sourceOf(api, nodeId, key), (source) => textFrom(api, source, depth + 1))
          )
        )
      )

/** What the sampler with the most steps is told to make, and the seed that it starts from. */
export const subjectOf = (
  api: Api
): { readonly prompt: Option.Option<Written>; readonly seed: Option.Option<number> } =>
  Option.match(longestOf(api), {
    onNone: () => ({ prompt: Option.none(), seed: Option.none() }),
    onSome: ({ nodeId }) => ({
      prompt: textFrom(api, nodeId, 0),
      seed: firstSome([
        numberAt(api, nodeId, "seed"),
        numberAt(api, nodeId, "noise_seed"),
        Option.flatMap(sourceOf(api, nodeId, "noise"), (noise) => numberAt(api, noise, "noise_seed"))
      ])
    })
  })

/** The settings of the sampler with the most steps. */
export const settingsOf = (api: Api): Settings =>
  Option.match(longestOf(api), {
    onNone: () => ({}),
    onSome: ({ nodeId, steps }) => {
      const guider = sourceOf(api, nodeId, "guider")
      const cfg = firstSome([numberAt(api, nodeId, "cfg"), Option.flatMap(guider, (id) => numberAt(api, id, "cfg"))])
      const guidance = firstSome([
        cfg,
        Option.flatMap(
          Array.findFirst(Record.toEntries(api), ([, { class_type: classType }]) => classType === "FluxGuidance"),
          ([id]) => numberAt(api, id, "guidance")
        )
      ])
      const sampler = firstSome([
        textAt(api, nodeId, "sampler_name"),
        Option.flatMap(sourceOf(api, nodeId, "sampler"), (id) => textAt(api, id, "sampler_name"))
      ])
      const scheduler = firstSome([
        textAt(api, nodeId, "scheduler"),
        Option.flatMap(sourceOf(api, nodeId, "sigmas"), (id) => textAt(api, id, "scheduler"))
      ])
      const latent = Option.match(sourceOf(api, nodeId, "latent_image"), {
        onNone: () => ({}),
        onSome: (id) => sizeFrom(api, id)
      })
      return {
        ...Record.getSomes({ steps, guidance }),
        ...(Option.exists(cfg, (value) => value !== 1) && { compared: true as const }),
        ...Record.getSomes({ sampler, scheduler }),
        ...latent
      }
    }
  })
