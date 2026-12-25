/**
 * A workflow as a function that a TypeScript program calls: what someone picks
 * are its inputs, and all else stays as the page has it.
 */
import { Array, Number, Option, Order, Predicate, Record, String } from "effect"
import type { Code, Doc, Setting, Value } from "../data/Doc.ts"
import { width } from "../engine/code.ts"
import { lineAt, linesOf } from "../engine/tokens.ts"
import { isOfFiles, type Offer } from "./offers.ts"
import { addressOf, valueIn } from "./places.ts"
import { callCode, concat, type Piece, plain, statementCode } from "./print.ts"
import { type Entry, Layout, type Program, type Statement } from "./program.ts"
import type { Role } from "./roles.ts"
import { quotedText } from "./text.ts"

/** An input of the function: what it sets, and what it is called. */
export interface Picked {
  readonly offer: Offer
  readonly name: string
}

/** Code whose lines are known by the inputs of the function that they are about. */
export interface FunctionCode extends Code {
  /** For each line, the ids of those inputs. */
  readonly about: ReadonlyArray<ReadonlyArray<string>>
}

interface Part {
  readonly piece: Piece
  /** Where in it an input of the function is, by its id. */
  readonly ids: ReadonlyArray<readonly [id: string, start: number, end: number]>
}

/** Whoever calls the function has to say what to make, and from what. The rest has a value already. */
export const isRequired = ({ media, role }: Offer): boolean =>
  media !== undefined || role === "prompt" || role === "words" || role === "seed"

export const literal = (value: Value): string => (Predicate.isString(value) ? quotedText(value) : `${value}`)

/** A number as people read it. */
const said = (value: number) => (Math.abs(value) >= 1e15 ? value.toExponential() : `${value}`)

/** What a number can be, where that says something: no limit that nobody meets, such as the largest seed. */
export const rangeOf = ({ max, min, step }: Setting): Option.Option<string> => {
  const low = Option.filter(Option.fromUndefinedOr(min), (each) => Math.abs(each) < 1e6)
  const high = Option.filter(Option.fromUndefinedOr(max), (each) => Math.abs(each) < 1e6)
  const range = Option.match(high, {
    onNone: () =>
      Option.map(
        Option.filter(low, (each) => each > 0),
        (from) => `at least ${said(from)}`
      ),
    onSome: (to) =>
      Option.some(
        Option.match(low, { onNone: () => `at most ${said(to)}`, onSome: (from) => `${said(from)} to ${said(to)}` })
      )
  })
  return Option.map(range, (text) => (step !== undefined && step > 1 ? `${text}, in steps of ${said(step)}` : text))
}

const files = { image: "an image", video: "a video", audio: "a sound file", model: "a 3D model" }

const sentence = (text: string) => {
  const trimmed = String.trim(text)
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`
}

/** What ComfyUI says of an input, when that is short enough to help. */
const tipOf = (setting: Setting | undefined): ReadonlyArray<string> => {
  const [first = ""] = String.split(setting?.text ?? "", /\n|(?<=\.)\s/)
  return first !== "" && first.length <= 90 ? [sentence(first)] : []
}

/** What ComfyUI says of these is longer, or says nothing. */
const purposes: Partial<Record<Role, string>> = {
  avoid: "What the result should not have in it.",
  guidance: "How closely it follows the prompt."
}

const upperFirst = (text: string) => `${String.toUpperCase(String.slice(text, 0, 1))}${String.slice(text, 1)}`

/** What is to be said of an input, for whoever calls the function. */
export const aboutInput = (offer: Offer, saysUsual = true): string => {
  const { media, role, setting, value } = offer
  const usual =
    !saysUsual || isRequired(offer) || (Predicate.isString(value) && value.length > 40)
      ? []
      : [`Defaults to ${literal(value)}.`]
  const range = Option.map(
    Option.flatMap(Option.fromUndefinedOr(setting), (each) => rangeOf(each)),
    (text) => `${upperFirst(text)}.`
  )
  const words =
    media !== undefined
      ? [`The name of ${files[media]} in ComfyUI’s input folder.`]
      : role === "seed"
        ? ["Another number makes another result."]
        : [...(role === undefined ? tipOf(setting) : Array.fromNullishOr(purposes[role])), ...Option.toArray(range)]
  return Array.join([...words, ...usual], " ")
}

const quotedOrMember = /("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')|\.([\p{ID_Continue}$]+)/gu

/** The type of what is at a path. Once a part of it is in brackets, TypeScript wants all after it in brackets too. */
const typeAt = (path: string): string => {
  const at = Option.getOrElse(String.indexOf(path, "["), () => path.length)
  const rest = String.slice(path, at).replace(quotedOrMember, (all, _, member: string | undefined) =>
    member === undefined ? all : `["${member}"]`
  )
  return `(typeof ${String.slice(path, 0, at)})${rest}`
}

/** The type of an input. A choice has that of the node's own, so that the compiler knows every one. */
export const typeOf = ({ places: [{ input }], setting, value }: Offer): string =>
  Option.match(
    Option.filter(input, () => setting?.type === "COMBO" && !isOfFiles(setting)),
    { onNone: () => typeof value, onSome: (path) => `${typeAt(`${path}.options`)}[number]` }
  )

/** Whether the class sends this value anyway, so that nobody has to read it. */
const isUsual = (setting: Setting | undefined, value: Value): boolean =>
  setting?.usual === value && !(setting.type === "COMBO" && (value === "" || value === 0 || isOfFiles(setting)))

const isAtom = Layout.$is("Atom")
const isEntries = Layout.$is("Entries")

/** As a comment before what it is about, on as many lines as it needs. */
const comment = (text: string, before: string): string => {
  const safe = String.replaceAll(String.replaceAll(text, "*/", "* /"), /\s+/g, " ")
  const flat = `${before}/** ${safe} */`
  if (flat.length <= width) {
    return `${flat}\n`
  }
  const lines = Array.reduce(String.split(safe, " "), Array.of(""), (all, word) => {
    const last = all.at(-1) ?? ""
    return last !== "" && before.length + 3 + last.length + 1 + word.length > width
      ? Array.append(all, word)
      : [...all.slice(0, -1), last === "" ? word : `${last} ${word}`]
  })
  return Array.join([`${before}/**`, ...Array.map(lines, (line) => `${before} * ${line}`), `${before} */`, ""], "\n")
}

/** The pieces after each other, cut into lines. */
const written = (pieces: ReadonlyArray<Part>): FunctionCode => {
  const { marks, text } = concat(Array.map(pieces, ({ piece }) => piece))
  const source = String.trimEnd(text)
  const lines = linesOf(source, marks)
  const lineOf = lineAt(source)
  const about = new Map<number, ReadonlyArray<string>>()
  let at = 0
  for (const { ids, piece } of pieces) {
    for (const [id, start, end] of ids) {
      for (const line of Array.range(lineOf(at + start), lineOf(at + end))) {
        about.set(line, Array.append(about.get(line) ?? [], id))
      }
    }
    at += piece.text.length
  }
  return { source, lines, about: Array.map(lines, (_, line) => about.get(line) ?? []) }
}

/** Writes the function. */
export const functionCode = (options: {
  readonly doc: Doc
  readonly program: Program
  readonly offers: ReadonlyArray<Offer>
  readonly picked: ReadonlyArray<Picked>
  readonly name: string
  /** What the function is for. */
  readonly about: string
}): FunctionCode => {
  const { about, doc, name, offers, picked, program } = options
  const classTypes = Record.fromEntries(
    Array.flatMap(doc.levels, ({ nodes }) => Array.map(nodes, ({ classType, id }) => [id, classType] as const))
  )
  const classOf = (node: string) =>
    Option.flatMap(Record.get(classTypes, node), (classType) => Record.get(doc.classes, classType))
  const pickedAt = new Map(
    Array.flatMap(picked, (each) => Array.map(each.offer.places, (place) => [addressOf(place), each] as const))
  )
  // What someone would look for in the code, whether it is picked or not, in every node that has it.
  const toKeep = new Set(
    Array.flatMap(offers, ({ places, role }) => (role === undefined ? [] : Array.map(places, ({ key }) => key)))
  )
  const taken = new Set(Array.flatMap(program.statements, ({ names }) => Array.map(names, ({ text }) => text)))
  // A node can be called so, too.
  const given = Option.getOrElse(
    Array.findFirst(["inputs", "options"], (each) => !taken.has(each)),
    () => "given"
  )
  const readAs = ({ name: called, offer }: Picked, key: string): Layout =>
    Layout.Atom({
      text: isRequired(offer) ? `${given}.${called}` : `${given}.${called} ?? ${literal(offer.value)}`,
      kind: "name",
      about: { input: key }
    })

  const rewritten = (statement: Statement): Statement => {
    const { inputs, isChecked, node } = statement
    const known = classOf(node)
    const settings = Option.match(known, { onNone: () => [], onSome: (each) => each.settings })
    // Only a class that is known for sure sends what a page says that it does.
    const isSure = isChecked && Option.exists(known, ({ isGuessed }) => isGuessed !== true)
    const settingOf = (key: string) => Option.getOrUndefined(Array.findFirst(settings, (each) => each.key === key))

    const changed = (value: Layout): Layout =>
      Layout.$match(value, {
        Atom: (atom) => {
          const { input } = atom.about
          const pick =
            input === undefined || atom.kind === "name" ? undefined : pickedAt.get(addressOf({ node, key: input }))
          return pick === undefined || input === undefined ? atom : readAs(pick, input)
        },
        List: ({ items }) => Layout.List({ items: Array.map(items, (item) => changed(item)) }),
        Entries: ({ entries }) => Layout.Entries({ entries: kept(entries) })
      })
    const kept = (entries: ReadonlyArray<Entry>): ReadonlyArray<Entry> =>
      Array.map(
        Array.filter(entries, ({ input, value }) => {
          if (!isSure || input === undefined || !isAtom(value) || value.about.input !== input) {
            return true
          }
          const address = addressOf({ node, key: input })
          return (
            pickedAt.has(address) ||
            toKeep.has(input) ||
            !Option.exists(valueIn(value), (each) => isUsual(settingOf(input), each))
          )
        }),
        (entry): Entry => {
          const value = changed(entry.value)
          // A choice whose inputs are all as they usually are is written as its name alone.
          const isChoice = isEntries(entry.value) && settingOf(entry.input ?? "")?.type === "COMFY_DYNAMICCOMBO_V3"
          const [only] = isChoice && isEntries(value) ? value.entries : []
          return only !== undefined && isEntries(only.value) && only.value.entries.length === 0
            ? {
                ...entry,
                value: Layout.Atom({ text: quotedText(only.name), kind: "text", about: { input: entry.input } })
              }
            : { ...entry, value }
        }
      )

    // What the class would send by itself comes back where someone picks it.
    const placeOf = (key: string | undefined) =>
      Option.getOrElse(
        Array.findFirstIndex(settings, (each) => each.key === key),
        () => settings.length
      )
    const back = Array.flatMap(picked, (each): ReadonlyArray<Entry> => {
      const [{ key, node: own }] = each.offer.places
      return own === node && each.offer.isLeftOut ? [{ name: key, input: key, value: readAs(each, key) }] : []
    })
    const all = kept(inputs)
    return {
      ...statement,
      inputs: back.length === 0 ? all : Array.sortWith([...all, ...back], ({ input }) => placeOf(input), Order.Number)
    }
  }

  const parts: Array<Part> = []
  const add = (piece: Piece, ids: Part["ids"] = []) => parts.push({ piece, ids })
  add(plain(`import { Graph } from "effect-comfy/graph"\nimport * as Nodes from "./nodes.ts"\n\n${comment(about, "")}`))
  add(plain(`export const ${name} = (${picked.length === 0 ? "" : `${given}: {\n`}`))
  for (const { name: called, offer } of picked) {
    const says = aboutInput(offer)
    const line = `  readonly ${called}${isRequired(offer) ? "" : "?"}: ${typeOf(offer)}`
    const piece = plain(`${says === "" ? "" : comment(says, "  ")}${line}\n`)
    add(piece, [[offer.id, 0, piece.text.length - 1]])
  }
  add(plain(`${picked.length === 0 ? "" : "}"}) => {\n`))
  for (const statement of program.statements) {
    const piece = concat([statementCode(rewritten(statement), { width, indent: 2 }), plain("\n")])
    add(
      piece,
      Array.flatMap(piece.marks, ({ end, start, token }) => {
        const pick = pickedAt.get(addressOf({ node: statement.node, key: token.input ?? "" }))
        return pick !== undefined && String.startsWith(piece.text.slice(start, end), `${given}.`)
          ? [[pick.offer.id, start, end] as const]
          : []
      })
    )
  }
  const ends = Layout.Entries({
    entries: Array.map(program.ends, (end) => ({
      name: end,
      input: undefined,
      value: Layout.Atom({ text: end, kind: "name", about: {} })
    }))
  })
  const start = "  return Graph.compile"
  add(callCode({ piece: plain(start), column: start.length, indent: 2 }, [ends], width))
  add(plain("\n}\n"))
  return written(parts)
}
