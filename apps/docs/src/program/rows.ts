/** What a program's page shows of its lines: which are folded away, what each said, and what someone changed in them. */
import { Array, Option, Record, String } from "effect"
import type { Code, Line } from "../data/Doc.ts"
import { keyOf, written } from "./forPage.ts"
import type { Output, Setting } from "./Output.ts"

export type Printed = Extract<Output, { readonly _tag: "Printed" }>
export type Saved = Extract<Output, { readonly _tag: "Saved" }>

/** Lines that follow each other, from 0, and whether they are folded away. */
export interface Stretch {
  readonly from: number
  readonly to: number
  readonly isFolded: boolean
}

/** Fewer than this aren't worth a fold. */
const least = 3

/**
 * Of a file with some new lines, those to show: the new ones, each with a line
 * around it that is not. What is between is folded, unless someone unfolded it.
 */
export const stretchesOf = (
  count: number,
  lit: ReadonlyArray<number>,
  unfolded: ReadonlyArray<number>
): ReadonlyArray<Stretch> => {
  const isShown = (line: number): boolean => Array.some(lit, (each) => Math.abs(each - line) <= 1)
  const runs = Array.reduce(
    Array.makeBy(count, (line) => ({ line, isFolded: !isShown(line) })),
    Array.empty<Stretch>(),
    (all: ReadonlyArray<Stretch>, { isFolded, line }) =>
      Option.match(Array.last(all), {
        onSome: (last) =>
          last.isFolded === isFolded
            ? [...Array.dropRight(all, 1), { ...last, to: line }]
            : [...all, { from: line, to: line, isFolded }],
        onNone: () => [{ from: line, to: line, isFolded }]
      })
  )
  return Array.map(runs, (each) => ({
    ...each,
    isFolded: each.isFolded && each.to - each.from + 1 >= least && !Array.contains(unfolded, each.from)
  }))
}

/** Of the new lines, those to look at first: what the program does with them, before what it imports for that. */
export const telling = (source: string, lit: ReadonlyArray<number>): ReadonlyArray<number> => {
  const lines = String.split(source, "\n")
  const last = Option.getOrElse(
    Array.findLastIndex(lines, (line) => /^(?:import |\} from )/.test(line)),
    () => -1
  )
  const past = Array.filter(lit, (line) => line > last)
  return past.length > 0 ? past : lit
}

/** One line, however many the text has. */
export const flat = (text: string): string => String.replace(text, /\s*\n\s*/g, " ")

/** What a line printed so far, when it is to stand under the line. */
export interface Said {
  readonly all: ReadonlyArray<Printed>
  /** How often it printed, when that is too often to show it all. */
  readonly times: number | undefined
  /** How many are still to come, as far as an earlier run tells, for the lines below to stay where they are. */
  readonly room: number
}

const most = 3

/** Whether a line went through a list, all at once, and didn't say the same thing anew as time went by. */
const isList = (printed: ReadonlyArray<Printed>): boolean => {
  const [first] = printed
  const last = printed[printed.length - 1]
  return first !== undefined && last !== undefined && printed.length <= 24 && last.at - first.at < 250
}

export const saidOf = (printed: ReadonlyArray<Printed>, before: ReadonlyArray<Printed>): Said => {
  const isMany =
    Math.max(printed.length, before.length) > most && !isList(printed.length < before.length ? before : printed)
  const shown = isMany ? Array.takeRight(printed, 1) : printed
  const wanted = isMany ? 1 : before.length
  return {
    all: shown,
    times: isMany && printed.length > 1 ? printed.length : undefined,
    room: Math.max(0, wanted - shown.length)
  }
}

/** Of files that were written more than once, what each holds in the end. */
export const lastOf = (saved: ReadonlyArray<Saved>): ReadonlyArray<Saved> =>
  Array.filter(saved, ({ path }, index) => !Array.some(Array.drop(saved, index + 1), (each) => each.path === path))

/** Values by the line and the column that they are in the place of. */
export type Values = Record.ReadonlyRecord<string, string | number>

/** A line of code, each token with where it starts. */
export const placed = (line: Line) =>
  Array.mapAccum(line, 0, (column, token) => [column + token.text.length, { column, token }] as const)[1]

/** The code with the values that someone put in it. */
export const sourceWith = (code: Code, settings: ReadonlyArray<Setting>, values: Values): string => {
  const changed = Array.filter(settings, ({ column, line }) => Record.has(values, keyOf(line, column)))
  if (changed.length === 0) {
    return code.source
  }
  return Array.join(
    Array.map(code.lines, (line, index) =>
      Array.join(
        Array.map(placed(line), ({ column, token }) =>
          Option.match(Record.get(values, keyOf(index, column)), {
            onNone: () => token.text,
            onSome: (value) => written(value)
          })
        ),
        ""
      )
    ),
    "\n"
  )
}
