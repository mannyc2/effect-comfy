/** What the inputs of a workflow are for: which one says what to make, which one is its size, and so on. */
import { Array, Option, Predicate, Record, String } from "effect"
import { ApiWorkflow } from "effect-comfy/workflow"
import type { Key, Value } from "../data/Doc.ts"
import { type Api, longestOf, sourceOf, subjectOf, textFrom, valueOf } from "../estimate/settings.ts"
import { addressOf } from "./places.ts"

export const roles = [
  "prompt",
  "words",
  "avoid",
  "seed",
  "shape",
  "width",
  "height",
  "length",
  "steps",
  "guidance",
  "sampler",
  "scheduler"
] as const
export type Role = (typeof roles)[number]

const holders = /^Primitive(?:Int|Float|Boolean|String|StringMultiline)$/

const inputOf = (api: Api, node: string, key: string) =>
  Option.flatMap(Record.get(api, node), ({ inputs }) => Record.get(inputs, key))

/** Where the value of an input is written: there, or in a node that only hands it on. */
export const placeOf = (api: Api, node: string, key: string, depth = 0): Option.Option<Key> =>
  depth > 12
    ? Option.none()
    : Option.flatMap(inputOf(api, node, key), (value) =>
        Option.match(ApiWorkflow.followLink(api, value), {
          onNone: () => (Predicate.isObject(value) ? Option.none() : Option.some({ node, key })),
          onSome: ({ id, node: { class_type: classType } }) =>
            holders.test(classType)
              ? placeOf(api, id, "value", depth + 1)
              : classType === "ComfySwitchNode"
                ? Option.flatMap(valueOf(api, id, "switch"), (on) =>
                    placeOf(api, id, on === true ? "on_true" : "on_false", depth + 1)
                  )
                : Option.none()
        })
      )

type Found = ReadonlyArray<readonly [Role, Option.Option<Key>]>

const first = (options: ReadonlyArray<Option.Option<Key>>): Option.Option<Key> => Option.firstSomeOf(options)

/** The place of an input of the node that another one is linked to. */
const placeBehind = (api: Api, node: string, link: string, key: string) =>
  Option.flatMap(sourceOf(api, node, link), (source) => placeOf(api, source, key))

const sizeOf = (api: Api, node: string): Found => {
  // A node that takes its size from a picture says so with 0.
  const sizeAt = (key: string) =>
    Option.filter(placeOf(api, node, key), (place) =>
      Option.exists(inputOf(api, place.node, place.key), (size) => size !== 0)
    )
  const selector = Option.filter(sourceOf(api, node, "width"), (id) =>
    Option.exists(Record.get(api, id), ({ class_type: classType }) => classType === "ResolutionSelector")
  )
  return [
    ["width", sizeAt("width")],
    ["height", sizeAt("height")],
    [
      "length",
      first([placeOf(api, node, "length"), placeOf(api, node, "video_frames"), placeOf(api, node, "seconds")])
    ],
    ...Array.map(
      ["aspect_ratio", "megapixels"],
      (key) => ["shape", Option.flatMap(selector, (id) => placeOf(api, id, key))] as const
    )
  ]
}

/** What the sampler with the most steps is set to. */
const sampling = (api: Api): Found =>
  Option.match(longestOf(api), {
    onNone: () => [],
    onSome: ({ nodeId }) => {
      const behind = (link: string, key: string) => placeBehind(api, nodeId, link, key)
      const guidance = first([placeOf(api, nodeId, "cfg"), behind("guider", "cfg")])
      const isCompared = Option.exists(guidance, ({ key, node }) =>
        Option.exists(inputOf(api, node, key), (value) => value !== 1)
      )
      const prompt = subjectOf(api).prompt
      const against = first(
        Array.map(
          Array.getSomes([
            sourceOf(api, nodeId, "negative"),
            Option.flatMap(sourceOf(api, nodeId, "guider"), (guider) => sourceOf(api, guider, "negative"))
          ]),
          (source) => textFrom(api, source, 0)
        )
      )
      return [
        ["prompt", prompt],
        [
          "avoid",
          // A sampler that compares with nothing never reads it. Where it is made of the prompt, it is no text of its own.
          Option.filter(
            against,
            ({ key, node }) => isCompared && !Option.exists(prompt, (main) => main.node === node && main.key === key)
          )
        ],
        [
          "seed",
          first([
            placeOf(api, nodeId, "seed"),
            placeOf(api, nodeId, "noise_seed"),
            behind("noise", "noise_seed"),
            behind("noise", "seed")
          ])
        ],
        ["steps", first([placeOf(api, nodeId, "steps"), behind("sigmas", "steps")])],
        [
          "guidance",
          isCompared
            ? guidance
            : first([
                Option.flatMap(
                  Array.findFirst(
                    Record.toEntries(api),
                    ([, { class_type: classType }]) => classType === "FluxGuidance"
                  ),
                  ([id]) => placeOf(api, id, "guidance")
                ),
                guidance
              ])
        ],
        ["sampler", first([placeOf(api, nodeId, "sampler_name"), behind("sampler", "sampler_name")])],
        ["scheduler", first([placeOf(api, nodeId, "scheduler"), behind("sigmas", "scheduler")])],
        ...Option.match(sourceOf(api, nodeId, "latent_image"), { onNone: () => [], onSome: (id) => sizeOf(api, id) })
      ]
    }
  })

/** A value of the workflow, with all that its author calls it. */
export interface Called {
  readonly node: string
  readonly key: string
  readonly value: Value
  /** It is no choice, and no file. */
  readonly isText: boolean
  /** The title of its node, and the name it has on the subgraph's. */
  readonly title: string
  /** It is set on the node of a subgraph, for all to see. */
  readonly isOutside: boolean
}

const ofItsOwn = /^(?:tags|lyrics|caption|style)$/
const calledSo = /\b(?:tags|lyrics|caption|style)\b/i
const partsOfText = /^(?:find|replace|delimiter|key|regex_pattern|f_string|json_string)$/
const asides = /negative|system|template|policy|rule|instruct|trigger|classif|enhance|rewrit|guide\b|preset/i

/** Some workflows have a text rewritten on its way to the sampler, or have no sampler. Then what its author calls it tells. */
const promptIn = (texts: ReadonlyArray<Called>): Option.Option<Called> => {
  const own = Array.filter(
    texts,
    ({ isOutside, key, title }) => !asides.test(title) && !asides.test(key) && (isOutside || !partsOfText.test(key))
  )
  const inOrder: ReadonlyArray<(text: Called) => boolean> = [
    ({ title }) => /\buser(?:\b|_)/i.test(title),
    ({ key, title }) => key !== "text" && /\bprompt\b|_prompt/i.test(title),
    ({ key, value }) => /^(?:prompt|on_false|on_true)$/.test(key) && value !== "",
    ({ key, isOutside }) => /^(?:value|string|string_a)$/.test(key) && isOutside,
    ({ key }) => key === "prompt",
    ({ key, value }) => (key === "text" || key === "query") && value !== ""
  ]
  return Option.firstSomeOf(
    Array.flatMap(inOrder, (is) => {
      const found = Array.filter(own, (text) => is(text))
      return [Array.findFirst(found, ({ isOutside }) => isOutside), Array.head(found)]
    })
  )
}

/** The role of each input that has one, by address. */
export const rolesOf = (api: Api, values: ReadonlyArray<Called>): Readonly<Record<string, Role>> => {
  const found = sampling(api)
  const texts = Array.filter(values, ({ isText }) => isText)
  const words = Array.filter(
    texts,
    ({ key, title, value }) =>
      value !== "" && (key === "value" ? calledSo.test(title) : ofItsOwn.test(key)) && !asides.test(title)
  )
  const hasPrompt = words.length > 0 || Array.some(found, ([role, place]) => role === "prompt" && Option.isSome(place))
  const hasSeed = Array.some(found, ([role, place]) => role === "seed" && Option.isSome(place))
  const seeds = Array.filter(
    values,
    ({ key, title, value }) =>
      Predicate.isNumber(value) && (/^(?:noise_)?seed$/.test(key) || (key === "value" && /\bseed\b/i.test(title)))
  )
  const all: Found = [
    ...Array.map(words, (text) => ["words", Option.some(text)] as const),
    ...(hasPrompt ? [] : [["prompt", promptIn(texts)] as const]),
    ...(hasSeed ? [] : [["seed", Array.head(seeds)] as const]),
    ...found
  ]
  return Record.fromEntries(
    // The first role that a place is given counts, and so does the first place for a role.
    Array.dedupeWith(
      Array.flatMap(all, ([role, place]) =>
        Array.map(Option.toArray(place), (each) => [addressOf(each), role] as const)
      ),
      ([a], [b]) => a === b
    )
  )
}
