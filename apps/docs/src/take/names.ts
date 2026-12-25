/** What a function calls its inputs, and itself. */
import { Array, Option, Record, String } from "effect"

/** Words of a title or a key, in Latin letters, which every keyboard has. */
const wordsIn = (text: string): ReadonlyArray<string> =>
  String.split(
    String.trim(
      String.replaceAll(
        // `CLIPLoader` is two words, and so is `loraName`, but `LoRA` is one.
        String.replaceAll(
          String.replaceAll(String.replaceAll(text, "LoRA", "Lora"), /([a-z\d])([A-Z])/g, "$1 $2"),
          /([A-Z])([A-Z][a-z])/g,
          "$1 $2"
        ),
        /[^A-Za-z\d]+/g,
        " "
      )
    ),
    " "
  )

const upperFirst = (text: string) => `${String.toUpperCase(String.slice(text, 0, 1))}${String.slice(text, 1)}`

/** `sampler_name` as `samplerName`. Two numbers beside each other stay two: `wan2_2`. */
export const camelCase = (text: string): string =>
  Array.reduce(wordsIn(text), "", (name, word) => {
    const lower = String.toLowerCase(word)
    return name === ""
      ? lower
      : /\d$/.test(name) && /^\d/.test(word)
        ? `${name}_${lower}`
        : `${name}${upperFirst(lower)}`
  })

/** Whether it can stand after a dot. */
export const isName = (text: string): boolean => /^[A-Za-z_$][\w$]*$/.test(text)

export interface Unnamed {
  readonly id: string
  /** What it is called if nothing else is. */
  readonly base: string
  /** It has that name before any other. */
  readonly isMain: boolean
  /** What tells it from the others with that name, the best first. */
  readonly tells: ReadonlyArray<string>
}

/** The name, with a number after it if something else has it. */
export const freeName = (name: string, taken: ReadonlyArray<string>, from = 2): string =>
  !Array.contains(taken, name)
    ? name
    : Array.contains(taken, `${name}${from}`)
      ? freeName(name, taken, from + 1)
      : `${name}${from}`

/** `styleImage` for the image of a node called Style, and too for one called Style image. */
const joinedName = (tell: string, base: string): string =>
  String.includes(String.toLowerCase(tell), String.toLowerCase(base)) ? tell : `${tell}${upperFirst(base)}`

/** A name for each, all different, whichever of them someone picks. */
export const namesOf = (all: ReadonlyArray<Unnamed>): Readonly<Record<string, string>> => {
  const groups = Array.groupBy(all, ({ base }) => base)
  const given: Record<string, string> = {}
  const give = (id: string, name: string) => {
    given[id] = freeName(name, Record.values(given))
  }
  const isAlone = ({ base }: Unnamed) => Option.exists(Record.get(groups, base), (group) => group.length === 1)
  for (const each of Array.filter(all, (one) => one.isMain || isAlone(one))) {
    give(each.id, each.base)
  }
  for (const [base, group] of Record.toEntries(groups)) {
    const rest = Array.filter(group, (one) => !one.isMain && !isAlone(one))
    for (const { id, tells } of rest) {
      // It has to tell this one from all others that are called the same.
      const tell = Array.findFirst(
        Array.filter(tells, (text) => isName(text)),
        (text) => Array.every(group, (other) => other.id === id || !Array.contains(other.tells, text))
      )
      give(id, Option.match(tell, { onNone: () => base, onSome: (text) => joinedName(text, base) }))
    }
  }
  return given
}

// What a function can't be called, since the language has another use for it or the code itself does.
const reserved = String.split(
  "arguments await break case catch class const continue debugger default delete do else enum eval export extends false finally for function if implements import in instanceof interface let new null package private protected public return static super switch this throw true try typeof var void while with yield Graph Nodes inputs undefined",
  " "
)

export const isFunctionName = (text: string): boolean => isName(text) && !Array.contains(reserved, text)

/** What the function for a workflow is called: `z-image-turbo` as `zImageTurbo`. */
export const functionNameOf = (text: string): string => {
  const name = camelCase(text)
  return name === "" ? "makeIt" : isFunctionName(name) ? name : `make${upperFirst(name)}`
}

/** The name of its file, and of an agent's tool: `zImageTurbo` as `z-image-turbo`. */
export const kebabCase = (name: string): string =>
  Array.join(
    Array.map(wordsIn(name), (word) => String.toLowerCase(word)),
    "-"
  )
