/** Everything of a workflow that a function could take from whoever calls it, by the name that it would have. */
import { Array, Option, Order, Predicate, Record, Schema, String } from "effect"
import { ApiWorkflow } from "effect-comfy/workflow"
import type { Doc, Key, Setting, Value } from "../data/Doc.ts"
import { isValue } from "../engine/code.ts"
import { isPlaceholder } from "../open/guess.ts"
import type { Api } from "../estimate/settings.ts"
import { callings, lastOf, slotsOf, telling, usesOf } from "./called.ts"
import { camelCase, namesOf, type Unnamed } from "./names.ts"
import { addressOf, type Place, places } from "./places.ts"
import type { Program } from "./program.ts"
import { type Called, type Role, roles, rolesOf } from "./roles.ts"
import { memberCode } from "./text.ts"

/** The kinds of files that a workflow reads. */
export const Media = Schema.Literals(["image", "video", "audio", "model"])
export type Media = typeof Media.Type

export interface Offer {
  /** Its input, as `run --set` calls it: `57:27.text`. */
  readonly id: string
  /** What it is called unless someone calls it something else. */
  readonly name: string
  readonly value: Value
  readonly role: Role | undefined
  /** The kind of file that it is the name of, when that is one to upload. */
  readonly media: Media | undefined
  readonly setting: Setting | undefined
  /** What its node is called in the workflow. */
  readonly title: string
  /** All inputs that hold it, itself first. More than one where a subgraph's node sets several. */
  readonly places: Array.NonEmptyReadonlyArray<Place>
  /** The code leaves it out, since the class sends it anyway. */
  readonly isLeftOut: boolean
  /** Whether it is asked for before someone picks anything. */
  readonly isFirst: boolean
  /** Whether it stands before all else that could change. */
  readonly isFront: boolean
}

const decodeApi = Schema.decodeUnknownOption(Schema.fromJsonString(ApiWorkflow.Nodes))

/** The workflow as ComfyUI is sent it, of which the page has the text. */
export const apiOf = (doc: Doc): Api => Option.getOrElse(decodeApi(doc.code.json.source), () => ({}))

const endings: Readonly<Record<Media, RegExp>> = {
  image: /\.(?:png|jpe?g|webp|gif|bmp|avif|tiff?)$/i,
  video: /\.(?:mp4|webm|mov|mkv|avi|m4v)$/i,
  audio: /\.(?:wav|mp3|flac|ogg|opus|m4a|aac)$/i,
  model: /\.(?:glb|gltf|obj|fbx|stl|ply|usdz|splat|spz|ksplat)$/i
}

const isFileName = Predicate.compose(Predicate.isString, (each: string) => /\.[A-Za-z][A-Za-z\d]{1,11}$/.test(each))

/**
 * Whether an input takes the name of a file on ComfyUI's server, whose list is
 * another on every server. The page has no list of those, and none that is
 * very long either, but only the latter has a usual value.
 */
export const isOfFiles = ({ choices = [], type, usual }: Setting): boolean =>
  type === "COMBO" && (choices.length === 0 ? usual === undefined : Array.some(choices, (each) => isFileName(each)))

const mediaOf = (value: Value, setting: Setting | undefined): Media | undefined =>
  Predicate.isString(value) && (setting === undefined || isOfFiles(setting))
    ? Array.findFirst(Media.literals, (kind) => endings[kind].test(value)).pipe(Option.getOrUndefined)
    : undefined

/** Inputs whose own name says nothing of what they are for. */
const bare = ["value", "switch", "string", "on_true", "on_false", "number", "boolean"]

const calledFor: Partial<Record<Role | Media, string>> = {
  prompt: "prompt",
  avoid: "avoid",
  seed: "seed",
  width: "width",
  height: "height",
  steps: "steps",
  guidance: "guidance",
  sampler: "sampler",
  scheduler: "scheduler",
  image: "image",
  video: "video",
  audio: "audio",
  model: "mesh"
}

interface Found extends Omit<Offer, "name" | "places"> {
  readonly place: Place
  readonly unnamed: Unnamed
}

/** Whether a role gives an input its name before all others. */
const isMain = (role: Role | undefined) =>
  role !== undefined && role !== "words" && role !== "shape" && role !== "length"

/** What to make, what to make it from, and then how, with the first frame of a video before the last. */
const order = ({ media, role, unnamed: { tells } }: Found): number =>
  role === "prompt" || role === "words"
    ? 0
    : media !== undefined
      ? Array.some(tells, (tell) => /^(?:first|start)/.test(tell))
        ? 1
        : Array.some(tells, (tell) => /^(?:last|end)/.test(tell))
          ? 3
          : 2
      : role !== undefined
        ? 4 + roles.indexOf(role)
        : 99

/** How many more there are at the front than those whose role is known. */
const mostMore = 8

/**
 * Everything that could change, what is asked for first at the front. Without
 * a program, for code that can't be read, it is what a command can set.
 */
export const offersOf = (doc: Doc, program: Option.Option<Program>): ReadonlyArray<Offer> => {
  const api = apiOf(doc)
  const statements = Option.match(program, { onNone: () => [], onSome: (each) => each.statements })
  const written = places(statements)
  const [canvas] = doc.levels
  const titles = Record.fromEntries(
    Array.flatMap(doc.levels, ({ nodes }) => Array.map(nodes, ({ id, title }) => [id, title] as const))
  )
  const reach = Record.fromEntries(
    Array.map(statements, ({ isChecked, member, node, object }) => [
      node,
      isChecked ? Option.some(`${object}${member}.inputs`) : Option.none()
    ])
  )
  const slots = slotsOf(doc)
  const slotOf = (id: string) => Array.findFirst(slots, ({ sets }) => Array.contains(sets, id))
  const uses = usesOf(doc, api)
  const classOf = (node: string) =>
    Option.flatMap(Record.get(api, node), ({ class_type: classType }) =>
      Option.map(Record.get(doc.classes, classType), (known) => ({ classType, ...known }))
    )
  const settingOf = ({ key, node }: Key) =>
    Option.flatMap(classOf(node), ({ settings }) => Array.findFirst(settings, (setting) => setting.key === key))
  const titleOf = (node: string) => Option.getOrElse(Record.get(titles, node), () => "")

  const all = Array.flatMap(Record.toEntries(api), ([node, { inputs }]) =>
    Array.flatMap(Record.toEntries(inputs), ([key, value]) => {
      const setting = Option.getOrUndefined(settingOf({ node, key }))
      const known = Option.match(program, {
        onNone: () => Option.some({ node, key, input: Option.none<string>() }),
        onSome: () => Record.get(written, addressOf({ node, key }))
      })
      const place = Option.orElse(known, () =>
        // An input that comes with a choice can be left out there, but not put back without the choice.
        setting === undefined || String.includes(key, ".")
          ? Option.none()
          : Option.map(Option.flatten(Record.get(reach, node)), (inside) => ({
              node,
              key,
              input: Option.some(`${inside}${memberCode(key)}`)
            }))
      )
      // A choice that other inputs come with is no value that can change alone.
      return isValue(value) && Option.isSome(place) && setting?.type !== "COMFY_DYNAMICCOMBO_V3" && !isPlaceholder(key)
        ? [{ node, key, value, setting, place: { ...place.value, value } }]
        : []
    })
  )

  const roleOf = rolesOf(
    api,
    Array.map(all, ({ key, node, setting, value }): Called => {
      const slot = slotOf(addressOf({ node, key }))
      return {
        node,
        key,
        value,
        isText: Predicate.isString(value) && setting?.type !== "COMBO",
        title: Array.join([titleOf(node), ...Array.map(Option.toArray(slot), ({ label }) => label)], " "),
        isOutside: Option.isSome(slot)
      }
    })
  )

  const found = Array.map(all, ({ key, node, place, setting, value }): Found => {
    const id = addressOf({ node, key })
    const role = Option.getOrUndefined(Record.get(roleOf, id))
    const media = mediaOf(value, setting)
    const slot = slotOf(id)
    const { classType, name: className } = Option.getOrElse(classOf(node), () => ({ classType: "", name: "" }))
    const called = callings(titleOf(node), className, classType)
    const own = lastOf(key)
    const label = telling(Array.map(Option.toArray(slot), (each) => lastOf(each.label)))
    const tells = [...label, ...called, ...telling(Option.getOrElse(Record.get(uses, node), () => []))]
    const base =
      own === "mask"
        ? "mask"
        : (Option.getOrUndefined(
            Option.flatMap(Option.fromUndefinedOr(role ?? media), (each) => Record.get(calledFor, each))
          ) ??
          Option.getOrUndefined(Array.head(Array.contains(bare, own) ? tells : label)) ??
          camelCase(own))
    const isOnCanvas = Array.some(canvas.nodes, (each) => each.id === node)
    const isFile = setting !== undefined && isOfFiles(setting)
    return {
      id,
      value,
      role,
      media,
      setting,
      place,
      title: titleOf(node),
      isLeftOut: Option.isSome(program) && !Record.has(written, id),
      isFirst: role === "prompt" || role === "words" || role === "seed" || media !== undefined,
      isFront: (Option.isSome(slot) && !isFile) || (isOnCanvas && key === "value" && called.length > 0),
      unnamed: { id, base, isMain: isMain(role), tells }
    }
  })

  // A subgraph's node can give one value to several inputs, which are then one thing to change.
  const groupOf = (id: string): ReadonlyArray<string> =>
    Option.match(slotOf(id), { onNone: () => [id], onSome: ({ sets }) => sets })
  const heads = Array.dedupeWith(
    Array.sortWith(found, (offer) => order(offer), Order.Number),
    (a, b) => a.value === b.value && Array.contains(groupOf(a.id), b.id)
  )
  const isOnly = (media: Media | undefined) =>
    media !== undefined && Array.filter(heads, (other) => other.media === media).length === 1
  const given = namesOf(
    Array.map(heads, ({ media, unnamed }) => ({ ...unnamed, isMain: unnamed.isMain || isOnly(media) }))
  )
  const more = Array.take(
    Array.filter(heads, ({ isFront, media, role }) => isFront && role === undefined && media === undefined),
    mostMore
  )
  return Array.map(heads, ({ place, unnamed, ...offer }) => ({
    ...offer,
    isFront: offer.role !== undefined || offer.media !== undefined || Array.some(more, ({ id }) => id === offer.id),
    name: Option.getOrElse(Record.get(given, offer.id), () => unnamed.base),
    places: [
      place,
      ...Array.flatMap(found, (other) =>
        other.id !== offer.id && other.value === offer.value && Array.contains(groupOf(offer.id), other.id)
          ? [other.place]
          : []
      )
    ]
  }))
}
