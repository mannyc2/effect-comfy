/**
 * What to look at in a workflow: what ComfyUI refuses, what does nothing, and
 * what is far from what others do with the same model. Each is about a node,
 * and some come with the values that would settle it.
 */
import { Array, Equal, Option, Predicate, Record, Schema, String } from "effect"
import { ApiWorkflow } from "effect-comfy/workflow"
import { type Settings } from "../data/Collection.ts"
import { type Doc, Key, type Node, Value } from "../data/Doc.ts"
import { type Api, longestOf, samplingsOf, sourceOf, textFrom, valueOf } from "../estimate/settings.ts"
import type { Norms } from "./norms.ts"
import { listed } from "./summary.ts"

export const Finding = Schema.Struct({
  id: Schema.String,
  /** ComfyUI refuses it, it is likely a mistake, or it is good to know. */
  weight: Schema.Literals(["refused", "likely", "known"]),
  title: Schema.String,
  text: Schema.String,
  /** What it is about. */
  at: Schema.optionalKey(Schema.Struct({ node: Schema.String, input: Schema.optionalKey(Schema.String) })),
  fix: Schema.optionalKey(
    Schema.Struct({ label: Schema.String, values: Schema.Array(Schema.Struct({ of: Key, value: Value })) })
  ),
  /** The model file that is missing, if it is about one. */
  file: Schema.optionalKey(Schema.String)
})
export type Finding = typeof Finding.Type

export interface Examined {
  /** With the values that are set. */
  readonly workflow: Api
  readonly doc: Doc
  readonly settings: Settings
  readonly family: string | undefined
  readonly norms: Norms | undefined
}

const classOf = (api: Api, node: string): string =>
  Option.getOrElse(
    Option.map(Record.get(api, node), (each) => each.class_type),
    () => ""
  )

const numberAt = (api: Api, node: string, key: string) =>
  Option.filter(valueOf(api, node, key), (one) => Predicate.isNumber(one))

const nodesOf = ({ levels }: Doc): ReadonlyArray<Node> => Array.flatMap(levels, ({ nodes }) => nodes)

const titled = (nodes: ReadonlyArray<Node>, id: string): string =>
  Option.getOrElse(
    Option.map(
      Array.findFirst(nodes, (node) => node.id === id),
      ({ title }) => title
    ),
    () => `node ${id}`
  )

/** A few names, and how many more there are. */
const several = (names: ReadonlyArray<string>): string =>
  names.length > 4 ? `${Array.join(Array.take(names, 3), ", ")} and ${names.length - 3} more` : listed(names)

type Check = (examined: Examined) => ReadonlyArray<Finding>

/** What the library's own check of the workflow says. */
const refused: Check = ({ doc: { problems = [] } }) =>
  Array.map(problems, ({ input, node, text }, index) => ({
    id: `refused ${node ?? ""} ${input ?? index}`,
    weight: "refused",
    title: node === undefined ? "ComfyUI has nothing to run" : "ComfyUI refuses this",
    text,
    ...(node !== undefined && { at: { node, ...(input !== undefined && { input }) } })
  }))

/** The texts that a run does read: those to follow, and those to avoid where `cfg` has them count. */
const readIn = (workflow: Api) => {
  const text = (node: string, key: string) =>
    Option.flatMap(sourceOf(workflow, node, key), (source) => textFrom(workflow, source, 0))
  return Array.getSomes(
    Array.flatMap(Record.keys(workflow), (node) => [
      text(node, "positive"),
      Option.flatMap(
        Option.filter(numberAt(workflow, node, "cfg"), (cfg) => cfg !== 1),
        () => text(node, "negative")
      )
    ])
  )
}

/** At a `cfg` of 1 ComfyUI leaves the negative prompt out. */
export const unread = ({ workflow }: Pick<Examined, "workflow">): ReadonlyArray<Finding> => {
  const read = readIn(workflow)
  return Array.flatMap(samplingsOf(workflow), ({ nodeId }) => {
    const guided = Option.orElse(
      Option.map(numberAt(workflow, nodeId, "cfg"), (cfg) => ({ node: nodeId, cfg })),
      () =>
        Option.flatMap(sourceOf(workflow, nodeId, "guider"), (node) =>
          Option.map(numberAt(workflow, node, "cfg"), (cfg) => ({ node, cfg }))
        )
    )
    return Option.match(
      Option.flatMap(
        Option.filter(guided, ({ cfg }) => cfg === 1),
        ({ node }) =>
          Option.filter(
            Option.flatMap(sourceOf(workflow, node, "negative"), (source) => textFrom(workflow, source, 0)),
            // Some workflows make the negative one by emptying the positive one.
            (each) => String.trim(each.text) !== "" && !Array.some(read, (other) => Equal.equals(other, each))
          )
      ),
      {
        onNone: () => [],
        onSome: ({ key, node }): ReadonlyArray<Finding> => [
          {
            id: `unread ${node}`,
            weight: "known",
            title: "Nothing reads the negative prompt",
            text: "With cfg at 1, ComfyUI leaves it out, and each step takes about half the time.",
            at: { node, input: key }
          }
        ]
      }
    )
  })
}

/** A latent that is empty has nothing to keep. */
const pale: Check = ({ workflow }) =>
  Array.flatMap(samplingsOf(workflow), ({ nodeId }) => {
    const isEmpty = Option.exists(sourceOf(workflow, nodeId, "latent_image"), (source) =>
      /^Empty.*Latent/.test(classOf(workflow, source))
    )
    return Option.match(
      Option.filter(numberAt(workflow, nodeId, "denoise"), (denoise) => isEmpty && denoise < 1 && denoise > 0),
      {
        onNone: () => [],
        onSome: (denoise): ReadonlyArray<Finding> => [
          {
            id: `pale ${nodeId}`,
            weight: "likely",
            title: "It skips the steps that lay out the picture",
            text: `It starts from an empty latent, and a denoise of ${denoise} leaves out the first part of the way. That gives pale, blurred pictures.`,
            at: { node: nodeId, input: "denoise" },
            fix: { label: "Set denoise to 1", values: [{ of: { node: nodeId, key: "denoise" }, value: 1 }] }
          }
        ]
      }
    )
  })

// The side of the squares that each was trained on.
const sides: Readonly<Record<string, readonly [side: number, least: number, most: number]>> = {
  "SD1.5": [512, 0.15, 0.62],
  SDXL: [1024, 0.55, 2.4]
}
/** The fast SDXL that was trained on small pictures. */
const isTurbo = (api: Api): boolean =>
  Array.some(Record.values(api), ({ inputs }) =>
    Array.some(
      Record.values(inputs),
      (value) => Predicate.isString(value) && /xl[^/\\]*turbo|turbo[^/\\]*xl/i.test(value)
    )
  )

const latents = ["EmptyLatentImage", "EmptySD3LatentImage"]

/** The first pictures of a workflow whose size is written in the node that makes them. */
const sizesIn = (api: Api) =>
  Array.getSomes(
    Array.map(Record.toEntries(api), ([node, { class_type: name, inputs }]) => {
      const [width, height] = [inputs["width"], inputs["height"]]
      return Array.contains(latents, name) && Predicate.isNumber(width) && Predicate.isNumber(height)
        ? Option.some({ node, width, height })
        : Option.none()
    })
  )

/** A first picture of a size that the model never saw. */
const sized: Check = ({ family = "", workflow }) =>
  Option.match(Record.get(sides, isTurbo(workflow) ? "SD1.5" : family), {
    onNone: () => [],
    onSome: ([side, least, most]) =>
      Array.flatMap(sizesIn(workflow), ({ height, node, width }): ReadonlyArray<Finding> => {
        const pixels = (width * height) / 1_000_000
        const isSmall = pixels < least
        const scale = Math.sqrt((side * side) / (width * height))
        const fitted = (length: number) => Math.round((length * scale) / 64) * 64
        const square = `${side} \u{d7} ${side}`
        return !isSmall && pixels <= most
          ? []
          : [
              {
                id: `sized ${node}`,
                weight: "likely",
                title: `${width} \u{d7} ${height} is ${isSmall ? "small" : "large"} for ${family}`,
                text: isSmall
                  ? `It learned from pictures of about ${square}. Below that, things come out cut off or badly formed.`
                  : `It learned from pictures of about ${square}. Above that it likes to draw things twice. Make a small one first, and enlarge it.`,
                at: { node, input: "width" },
                fix: {
                  label: `Set ${fitted(width)} \u{d7} ${fitted(height)}`,
                  values: [
                    { of: { node, key: "width" }, value: fitted(width) },
                    { of: { node, key: "height" }, value: fitted(height) }
                  ]
                }
              }
            ]
      })
  })

/** Where a number is written that a node uses, if it can be changed there. */
const settable = (api: Api, node: string, key: string): Option.Option<Key> =>
  Option.flatMap(Record.get(api, node), ({ inputs }) =>
    Option.flatMap(Record.get(inputs, key), (value) =>
      Predicate.isNumber(value)
        ? Option.some({ node, key })
        : Option.flatMap(ApiWorkflow.followLink(api, value), ({ id }) =>
            /^Primitive(?:Int|Float)$/.test(classOf(api, id)) ? settable(api, id, "value") : Option.none()
          )
    )
  )

const those = ({ count, family }: Norms): string => `the ${count} workflows here with ${family}`

/** Many more steps than others take with the model, or many fewer. */
const stepped: Check = ({ norms, workflow }) => {
  const steps = norms?.steps
  if (norms === undefined || steps === undefined) {
    return []
  }
  const { least, most, usual } = steps
  // A second pass that only sharpens takes few steps, and the ranges are of the first.
  return Array.flatMap(Option.toArray(longestOf(workflow)), ({ nodeId, steps: own }): ReadonlyArray<Finding> => {
    const count = Option.getOrElse(own, () => usual)
    const isMore = count > most * 1.6 && count > most + 4
    const isLess = count < least * 0.5
    const at = Option.orElse(settable(workflow, nodeId, "steps"), () =>
      Option.flatMap(sourceOf(workflow, nodeId, "sigmas"), (sigmas) => settable(workflow, sigmas, "steps"))
    )
    return !isMore && !isLess
      ? []
      : [
          {
            id: `stepped ${nodeId}`,
            weight: "likely",
            title: `${count} steps are ${isMore ? "many" : "few"} for ${norms.family}`,
            text:
              least === most
                ? `All of ${those(norms)} take ${usual}.`
                : `${String.capitalize(those(norms))} take ${least} to ${most}.`,
            at: Option.match(at, {
              onNone: () => ({ node: nodeId }),
              onSome: ({ key, node }) => ({ node, input: key })
            }),
            ...Record.getSomes({
              fix: Option.map(at, (of) => ({ label: `Set ${usual} steps`, values: [{ of, value: usual }] }))
            })
          }
        ]
  })
}

/** A model that was taught to go without guidance, with guidance. */
const burnt: Check = ({ norms, workflow }) =>
  norms?.guidance === undefined || norms.guidance.most > 1
    ? []
    : Array.flatMap(samplingsOf(workflow), ({ nodeId }) => {
        const at = Option.orElse(settable(workflow, nodeId, "cfg"), () =>
          Option.flatMap(sourceOf(workflow, nodeId, "guider"), (guider) => settable(workflow, guider, "cfg"))
        )
        return Option.match(
          Option.filter(at, ({ key, node }) => Option.exists(numberAt(workflow, node, key), (cfg) => cfg > 1.5)),
          {
            onNone: () => [],
            onSome: (of): ReadonlyArray<Finding> => [
              {
                id: `burnt ${nodeId}`,
                weight: "likely",
                title: `${norms.family} is made to run at a cfg of 1`,
                text: "Above it, each step runs the model twice, and the picture gets harsh. All of the ones here have 1.",
                at: { node: of.node, input: of.key },
                fix: { label: "Set cfg to 1", values: [{ of, value: 1 }] }
              }
            ]
          }
        )
      })

const strengths = ["strength_model", "strength_clip", "strength", "lora_strength"]

/** A LoRA at a strength of 0 changes nothing. */
const idle: Check = ({ workflow }) =>
  Array.flatMap(Record.toEntries(workflow), ([node, { class_type: name, inputs }]): ReadonlyArray<Finding> => {
    const set = Array.filter(strengths, (key) => Predicate.isNumber(inputs[key]))
    const [first] = set
    return !/lora/i.test(name) || first === undefined || Array.some(set, (key) => inputs[key] !== 0)
      ? []
      : [
          {
            id: `idle ${node}`,
            weight: "likely",
            title: "This LoRA does nothing",
            text: "Its strength is 0, so ComfyUI skips it.",
            at: { node, input: first }
          }
        ]
  })

/** From latent to picture and back again between two samplers. */
const detour: Check = ({ workflow }) =>
  Array.flatMap(Record.toEntries(workflow), ([node, { class_type: name, inputs }]): ReadonlyArray<Finding> => {
    const decoded = Option.filter(
      ApiWorkflow.followLink(workflow, inputs["pixels"]),
      ({ id }) => classOf(workflow, id) === "VAEDecode"
    )
    const isSame = Option.exists(decoded, ({ id }) => {
      const theirs = Option.flatMap(Record.get(workflow, id), (each) => Record.get(each.inputs, "vae"))
      return Option.exists(theirs, (vae) => Equal.equals(vae, inputs["vae"]))
    })
    return name !== "VAEEncode" || !isSame
      ? []
      : [
          {
            id: `detour ${node}`,
            weight: "likely",
            title: "It decodes a picture, only to encode it again",
            text: "The same VAE does both. Pass the latent on as it is: that is faster, and nothing gets lost.",
            at: { node }
          }
        ]
  })

/** What no end of the workflow needs. */
const skipped: Check = ({ doc, workflow }) => {
  const classes = doc.classes
  const isEnd = (id: string) => Option.exists(Record.get(classes, classOf(workflow, id)), (each) => each.isEnd === true)
  const isKnown = Array.every(Record.values(classes), ({ isGuessed }) => isGuessed !== true)
  const needed = new Set<string>()
  const queue = Array.filter(Record.keys(workflow), (id) => isEnd(id))
  if (!isKnown || queue.length === 0) {
    return []
  }
  for (let id = queue.pop(); id !== undefined; id = queue.pop()) {
    const node = Option.getOrUndefined(Record.get(workflow, id))
    if (node !== undefined && !needed.has(id)) {
      needed.add(id)
      queue.push(
        ...Array.getSomes(
          Array.map(Record.values(node.inputs), (value) =>
            Option.map(ApiWorkflow.followLink(workflow, value), (link) => link.id)
          )
        )
      )
    }
  }
  const nodes = nodesOf(doc)
  const rest = Array.filter(Record.keys(workflow), (id) => !needed.has(id))
  return Option.toArray(
    Option.map(Array.head(rest), (node): Finding => ({
      id: "skipped",
      weight: "known",
      title: rest.length === 1 ? "One node never runs" : `${rest.length} nodes never run`,
      text: `Nothing that is saved or shown needs ${several(Array.map(rest, (id) => titled(nodes, id)))}, so ComfyUI skips ${rest.length === 1 ? "it" : "them"}.`,
      at: { node }
    }))
  )
}

/** Only previews, which ComfyUI doesn't keep. */
const unsaved: Check = ({ doc, workflow }) => {
  const ends = Array.filter(Record.toEntries(workflow), ([, { class_type: name }]) =>
    Option.exists(Record.get(doc.classes, name), ({ isEnd }) => isEnd === true)
  )
  const isKnown = Array.every(Record.values(doc.classes), ({ isGuessed }) => isGuessed !== true)
  return isKnown && Array.every(ends, ([, { class_type: name }]) => /^Preview(?:Image|Audio)/.test(name))
    ? Option.toArray(
        Option.map(Array.head(ends), ([node]): Finding => ({
          id: "unsaved",
          weight: "known",
          title: "It saves nothing",
          text: "ComfyUI throws previews away when it starts again. A Save Image node keeps them.",
          at: { node }
        }))
      )
    : []
}

/** What runs somewhere else, for money. */
const paid: Check = ({ doc, workflow }) => {
  const nodes = Array.filter(Record.toEntries(workflow), ([, { class_type: name }]) =>
    Option.exists(Record.get(doc.classes, name), ({ isPaid }) => isPaid === true)
  )
  const names = Array.dedupe(Array.map(nodes, ([id]) => titled(nodesOf(doc), id)))
  return Option.toArray(
    Option.map(Array.head(nodes), ([node]): Finding => ({
      id: "paid",
      weight: "known",
      title: names.length === 1 ? "One node costs money" : `${names.length} nodes cost money`,
      text: `${listed(names)} ${names.length === 1 ? "calls" : "call"} a service outside. ComfyUI needs the key of a Comfy account with credits for that.`,
      at: { node }
    }))
  )
}

const checks: ReadonlyArray<Check> = [
  refused,
  pale,
  sized,
  burnt,
  stepped,
  detour,
  idle,
  unread,
  skipped,
  unsaved,
  paid
]

const order: ReadonlyArray<Finding["weight"]> = ["refused", "likely", "known"]

/** The most pressing first. Two samplers that read the same prompt give one. */
export const findingsOf = (examined: Examined): ReadonlyArray<Finding> => {
  const all: ReadonlyArray<Finding> = Array.flatMap(checks, (check) => check(examined))
  const found = Array.dedupeWith(all, (one, other) => one.id === other.id)
  return Array.flatMap(order, (weight) => Array.filter(found, (each) => each.weight === weight))
}
