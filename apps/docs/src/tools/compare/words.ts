/** What someone gives up and gets who goes from one workflow to another, in sentences. */
import { Array, Option, Order } from "effect"
import type { Recipe } from "../../data/Collection.ts"
import type { ModelFile } from "../../data/RecipePage.ts"
import { fitOf, type Gpu } from "../../data/Gpus.ts"
import { madeOf } from "../../data/Tasks.ts"
import { spoken } from "../../data/Time.ts"
import { listed } from "../../describe/summary.ts"
import { gigabytes } from "../../workbench/Facts.ts"
import { prefer } from "../../workflows/field.ts"
import type { Comparison, Part } from "./Comparison.ts"
import { spokenKey } from "./pairs.ts"

/** One of the two. */
export interface One {
  readonly recipe: Recipe
  /** There is something to go by for how long it takes. */
  readonly isTimed: boolean
  /** Someone opened it here, so nobody has voted on it. */
  readonly isOpened: boolean
}
export interface Two {
  readonly a: One
  readonly b: One
}

/** A sentence around the name of what the two run on, which can be changed there. */
export interface Speed {
  readonly before: string
  readonly after: string
}

const times = (share: number): string => `${share >= 10 ? Math.round(share) : Math.round(share * 10) / 10} times`

const counted = (count: number, one: string, more: string): string => `${count} ${count === 1 ? one : more}`

export const speedOf = ({ a, b }: Two, gpu: Gpu): Speed => {
  const [one, other] = [fitOf(a.recipe.cost, gpu), fitOf(b.recipe.cost, gpu)]
  const [first, second] = [a.recipe.title, b.recipe.title]
  if (!a.isTimed || !b.isTimed) {
    const unknown = a.isTimed ? second : b.isTimed ? first : "either of them"
    return { before: `Nobody can say how long ${unknown} takes on `, after: ". This site has nothing like it." }
  }
  if (!one.fits && !other.fits) {
    return { before: "Neither of them fits on ", after: "." }
  }
  if (!other.fits) {
    return {
      before: `${second} doesn’t fit on `,
      after: `. It needs ${gigabytes(b.recipe.cost.memory)} of memory. ${first} runs there in ${spoken(one.seconds)}.`
    }
  }
  if (!one.fits) {
    return { before: `${second} takes ${spoken(other.seconds)} on `, after: `. ${first} doesn’t fit there.` }
  }
  const share = other.seconds / one.seconds
  if (share > 0.93 && share < 1.07) {
    return { before: `Both take ${spoken(other.seconds)} on `, after: "." }
  }
  const [isFaster, by] = [share < 1, share < 1 ? 1 / share : share]
  const how = by < 1.5 ? (isFaster ? "a little faster" : "a little slower") : isFaster ? `${times(by)} as fast` : undefined
  return {
    before:
      how === undefined
        ? `${second} takes ${times(by)} as long: ${spoken(other.seconds)} on `
        : `${second} is ${how}: ${spoken(other.seconds)} on `,
    after: `, not ${spoken(one.seconds)}.`
  }
}

/** What makes the difference in time. */
export const reasonOf = ({ a, b }: Two): Option.Option<string> => {
  const [one, other] = [a.recipe, b.recipe]
  const [from, to] = [one.settings.steps, other.settings.steps]
  const steps =
    from === undefined || to === undefined || from === to
      ? Option.none()
      : Option.some(`It makes ${counted(to, "step", "steps")} instead of ${from}`)
  const [was, is] = [one.settings.compared === true, other.settings.compared === true]
  const isAlike = from !== undefined && to !== undefined
  // At a cfg of 1, ComfyUI leaves the negative prompt out.
  const half =
    !isAlike || was === is
      ? Option.none()
      : Option.some(
          is
            ? "each step runs the model twice, to steer away from a negative prompt"
            : "each step runs the model once, not twice, so a negative prompt does nothing"
        )
  return Option.match(steps, {
    onNone: () => Option.map(half, (words) => `${words.charAt(0).toUpperCase()}${words.slice(1)}.`),
    onSome: (words) =>
      Option.some(Option.match(half, { onNone: () => `${words}.`, onSome: (more) => `${words}, and ${more}.` }))
  })
}

export const memoryOf = ({ a, b }: Two): string => {
  const [one, other] = [a.recipe.cost.memory, b.recipe.cost.memory]
  return Math.abs(one / other - 1) < 0.05
    ? `It needs as much memory, ${gigabytes(other)}`
    : `It needs ${gigabytes(other)} of memory instead of ${gigabytes(one)}`
}

const nameIn = (file: string): string => file.slice(Math.max(file.lastIndexOf("/"), file.lastIndexOf("\\")) + 1)

/** The files of the second one that the first one doesn't load. */
export const lackedOf = ({ a, b }: Pick<Comparison, "a" | "b">): ReadonlyArray<ModelFile> => {
  const own = new Set(Array.map(a.files, ({ file }) => nameIn(file)))
  return Array.filter(b.files, ({ file }) => !own.has(nameIn(file)))
}

/** Before and after the words for the files that are to be downloaded. */
export const filesOf = (comparison: Pick<Comparison, "a" | "b">): { readonly before: string; readonly words: string } => {
  const lacked = lackedOf(comparison).length
  const all = comparison.b.files.length
  return lacked === 0
    ? { before: all === 0 ? " and loads no files" : " and no other files", words: "" }
    : lacked === all
      ? { before: " and none of the same files. There is ", words: `${counted(lacked, "file", "files")} to download` }
      : { before: `. ${all - lacked} of its ${all} model files are the same, which leaves `, words: `${lacked} to download` }
}

export const votesOf = ({ a, b }: Two): Option.Option<string> => {
  if (a.isOpened || b.isOpened || a.recipe.task !== b.recipe.task) {
    return Option.none()
  }
  const votes = prefer(b.recipe, a.recipe)
  return Option.some(
    votes === 5
      ? "People like what they make as much."
      : votes < 5
        ? `${10 - votes} of 10 people prefer what ${a.recipe.title} makes.`
        : `${votes} of 10 people prefer what it makes.`
  )
}

/** How much of the two is the same nodes, from 0 to 1. */
export const likenessOf = (parts: ReadonlyArray<Pick<Part, "whose">>): number => {
  const both = Array.countBy(parts, ({ whose }) => whose === "both")
  return parts.length === 0 ? 0 : (2 * both) / (parts.length + both)
}

/** Below this, what two workflows share is what nearly all have: a sampler, a VAE, a node that saves. */
const strange = 0.45

export const areStrangers = ({ parts }: Comparison): boolean => likenessOf(parts) < strange

/** What to say of two that have little in common. */
export const strangeOf = ({ a, b }: Two, { parts }: Comparison): string => {
  const both = Array.filter(parts, ({ whose }) => whose === "both")
  const shared =
    both.length === 0
      ? "They have no node in common."
      : `They share ${counted(both.length, "node", "nodes")}, as most workflows do: ${listed(
          Array.take(Array.dedupe(Array.map(both, ({ title }) => title)), 4)
        )}.`
  return a.recipe.task === b.recipe.task
    ? `Both make ${madeOf(a.recipe.task)}, each in its own way. ${shared}`
    : `One makes ${madeOf(a.recipe.task)}, the other ${madeOf(b.recipe.task)}. ${shared}`
}

/** The names of some nodes, each once, with how many there are of it. */
export const namesOf = (titles: ReadonlyArray<string>, most: number): string => {
  const groups = Array.map(Array.dedupe(titles), (title) => ({
    title,
    count: Array.countBy(titles, (each) => each === title)
  }))
  const first = Array.map(
    Array.take(
      Array.sortWith(groups, ({ count }) => -count, Order.Number),
      most
    ),
    ({ count, title }) => (count === 1 ? title : `${count} \u{d7} ${title}`)
  )
  const rest = groups.length - first.length
  return listed(rest > 0 ? [...first, `${rest} more`] : first)
}

/** Each difference on a line, as text for a pull request. */
export const markdownOf = ({ a, b }: Two, { parts }: Comparison): string => {
  const [first, second] = [a.recipe.title, b.recipe.title]
  const byId = new Map(Array.map(parts, (part) => [part.id, part] as const))
  const quoted = (words: string) => `\`${words.replaceAll("`", "'")}\``
  const lineOf = (part: Part): Option.Option<string> => {
    const { changes, files, instead, title, whose } = part
    if (whose === "both") {
      const said = Array.filter(changes, ({ about }) => part.matter === "asked" || about !== "asked")
      return Option.some(
        `- **${title}**: ${Array.join(
          Array.map(
            said,
            ({ a: was, b: is, key }) =>
              `${spokenKey(key)} ${was === undefined ? "not set" : quoted(was)} \u{2192} ${is === undefined ? "not set" : quoted(is)}`
          ),
          ", "
        )}`
      )
    }
    const loaded = files.length === 0 ? "" : `: ${Array.join(Array.map(files, (file) => quoted(file)), ", ")}`
    const other = instead === undefined ? undefined : byId.get(instead)
    return other === undefined
      ? Option.some(`- **${title}** ${whose === "a" ? "removed" : "added"}${loaded}`)
      : // Said once, where the new one is.
        whose === "a"
        ? Option.none()
        : Option.some(`- **${title}** in place of **${other.title}**${loaded}`)
  }
  const group = (name: string, matter: Part["matter"]): ReadonlyArray<string> => {
    const lines = Array.getSomes(
      Array.map(
        Array.filter(parts, (part) => part.matter === matter),
        (part) => lineOf(part)
      )
    )
    return lines.length === 0 ? [] : ["", `### ${name}`, "", ...lines]
  }
  return Array.join(
    [
      `## ${first} \u{2192} ${second}`,
      ...group("Models", "models"),
      ...group("How it is made", "making"),
      ...group("What it is asked for", "asked")
    ],
    "\n"
  )
}

/** The values that turn the first into the second, as a program that sets them. */
export const programOf = ({ parts, patch }: Comparison): string => {
  const nodes = Object.keys(patch)
  const lines = Array.map(
    nodes,
    (id) =>
      `  ${JSON.stringify(id)}: { inputs: { ${Array.join(
        Array.map(
          Object.entries(patch[id] ?? {}),
          ([key, value]) => `${/^[a-z_$][\w$]*$/i.test(key) ? key : JSON.stringify(key)}: ${JSON.stringify(value)}`
        ),
        ", "
      )} } }`
  )
  const [added, removed] = [
    Array.countBy(parts, ({ whose }) => whose === "b"),
    Array.countBy(parts, ({ whose }) => whose === "a")
  ]
  const missing = [
    ...(added > 0 ? [`adds ${counted(added, "node", "nodes")}`] : []),
    ...(removed > 0 ? [`takes out ${removed}`] : [])
  ]
  return Array.join(
    [
      'import { ApiWorkflow } from "effect-comfy/workflow"',
      "",
      ...(missing.length > 0 ? [`// It sets values. The other workflow also ${listed(missing)}, which this doesn’t do.`] : []),
      "const changed = ApiWorkflow.patch(workflow, {",
      Array.join(lines, ",\n"),
      "})"
    ],
    "\n"
  )
}
