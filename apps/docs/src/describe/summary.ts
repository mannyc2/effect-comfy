/** What a workflow does, in a sentence, for one that nobody has described. */
import { Array, Option, String } from "effect"
import type { Settings, Task } from "../data/Collection.ts"

const does: Readonly<Record<Task, string>> = {
  image: "Makes a picture from words",
  edit: "Makes a picture from another one",
  follow: "Makes a picture that follows another one",
  fill: "Paints in a part of a picture",
  enlarge: "Makes a picture larger",
  separate: "Takes a picture apart",
  video: "Makes a video from words",
  animate: "Makes a video from a picture",
  restage: "Makes a video that follows another one",
  sound: "Makes sound",
  shape: "Makes a shape in 3D",
  other: "Works on what you give it"
}

const isPlural = (part: string): boolean => /ing$|detection|track$/.test(part)

export const listed = (words: ReadonlyArray<string>): string =>
  Array.matchRight(words, {
    onEmpty: () => "",
    onNonEmpty: (init, last) => (Array.isReadonlyArrayNonEmpty(init) ? `${Array.join(init, ", ")} and ${last}` : last)
  })

/** One of its parts as a sentence has it: a kind of thing, unless a capital inside makes it a name. */
export const spokenPart = (part: string): string =>
  isPlural(part) || /\s[A-Z]/.test(part) ? part : `${/^[aeiou]/i.test(part) ? "an" : "a"} ${part}`

export const summaryOf = (about: {
  readonly task: Task
  readonly family: Option.Option<string>
  readonly parts: ReadonlyArray<string>
  readonly settings: Settings
}): string => {
  const { family, parts, settings, task } = about
  const { height, steps, width } = settings
  const size = width === undefined || height === undefined ? "" : ` of ${width} \u{d7} ${height}`
  const made = String.replace(does[task], /picture(?= from words| that follows| from another)/, `picture${size}`)
  const using = [
    ...Option.toArray(family),
    ...Array.map(parts, (part) => spokenPart(part))
  ]
  const withParts = using.length === 0 ? "" : ` with ${listed(using)}`
  const inSteps = steps === undefined ? "" : `, in ${steps === 1 ? "one step" : `${steps} steps`}`
  return `${made}${withParts}${inSteps}.`
}
