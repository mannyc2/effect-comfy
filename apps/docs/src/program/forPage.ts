/** Makes a program for Node one that a page can run, and that says which of its lines did what. */
import { Array, Number, Option, Predicate, Record, String } from "effect"
import { jsonOf } from "../value/json.ts"
import type { Setting } from "./Output.ts"

const cuts = { above: /^\s*\/\/ ---cut---\s*$/, below: /^\s*\/\/ ---cut-after---\s*$/ }

/** A line at the top of a file that says how to run it, such as `// @args "a fox" --steps 12`, or what lint is to leave. */
const note = /^\/\/ (?:@(\w+)(?: (.+))?|oxlint-disable.*)$/

const notesOf = (lines: ReadonlyArray<string>): ReadonlyArray<readonly [name: string, text: string]> =>
  Array.getSomes(
    Array.map(
      Array.takeWhile(lines, (line) => note.test(line)),
      (line) => Option.map(String.match(line, note), ([, name = "", text = ""]) => [name, text] as const)
    )
  )

/** A server that can't be reached for a while: from when until when, in milliseconds, or from then on. */
export interface Away {
  readonly host: string
  readonly from: number
  readonly to: Option.Option<number>
  /** Whether it stopped itself: then it comes back with nothing in its queue or its history. */
  readonly restarts: boolean
}

/** When a program is stopped, and when someone starts it again, in milliseconds: `// @stop kill 3000 4000`. */
export interface Stop {
  /** Ctrl+C lets it clean up. `kill` is any end that doesn't: `kill -9`, a crash, a power cut. */
  readonly by: "ctrl-c" | "kill"
  readonly at: number
  readonly again: number
}

/** How a program is run. */
export interface Setup {
  /** What to call the file, if not by its own name. */
  readonly name: Option.Option<string>
  /** What the command line gives it. */
  readonly args: Option.Option<string>
  /** The programs of `samples/programs` that run while it does, from before it starts, each by its path. */
  readonly beside: ReadonlyArray<string>
  /** The one that calls it, for a program that is a server. It has done when that one has. */
  readonly caller: Option.Option<string>
  /** The file beside it that a reader sees first, if that isn't its own. */
  readonly open: Option.Option<string>
  /** What it finds in its environment. */
  readonly env: Readonly<Record<string, string>>
  /** The files it finds, each with its address on the site. */
  readonly files: ReadonlyArray<readonly [path: string, address: string]>
  /** The servers that it can't reach all along. */
  readonly away: ReadonlyArray<Away>
  readonly stop: Option.Option<Stop>
  /** Whether to show its workflow under it. */
  readonly hasGraph: boolean
  /** What it and ComfyUI say to each other, if that is to be seen, and whether it looks into the queue itself. */
  readonly talk: Option.Option<{ readonly looks: boolean }>
  /** Whether to show how its prompts wait for each other. */
  readonly hasQueue: boolean
}

const timeOf = (text: string): number => Option.getOrElse(Number.parse(text), () => 0)

export const setupOf = (source: string): Setup => {
  const notes = notesOf(String.split(source, "\n"))
  const all = (wanted: string) =>
    Array.map(
      Array.filter(notes, ([name]) => name === wanted),
      ([, text]) => text
    )
  const has = (wanted: string) => Array.some(notes, ([name]) => name === wanted)
  return {
    name: Array.head(all("name")),
    args: Array.head(all("args")),
    beside: all("beside"),
    caller: Array.head(all("caller")),
    open: Array.head(all("open")),
    env: Record.fromEntries(
      Array.map(all("env"), (text) => {
        const [name, ...rest] = String.split(text, " ")
        return [name, Array.join(rest, " ")] as const
      })
    ),
    files: Array.map(all("file"), (text) => {
      const [path, address = ""] = String.split(text, " ")
      return [path, address] as const
    }),
    away: Array.map(all("away"), (text) => {
      const [host, from = "", to = "", how] = String.split(text, " ")
      return { host, from: timeOf(from), to: Number.parse(to), restarts: how === "restarts" }
    }),
    stop: Option.map(Array.head(all("stop")), (text) => {
      const [by, at = "", again = ""] = String.split(text, " ")
      return { by: by === "kill" ? "kill" : "ctrl-c", at: timeOf(at), again: timeOf(again) }
    }),
    hasGraph: has("graph"),
    talk: Option.map(Array.head(all("talk")), (text) => ({ looks: text === "looks" })),
    hasQueue: has("queue")
  }
}

/** The file without what it says of how to run it, for the compiler and the reader. */
export const withoutNotes = (source: string): string => {
  const lines = String.split(source, "\n")
  return Array.join(Array.drop(lines, notesOf(lines).length), "\n")
}

const unescaped = (text: string): string => String.replaceAll(text, /\\(.)/g, "$1")

/** The words of a command line, as a shell gives them to a program. */
export const wordsOf = (text: string): ReadonlyArray<string> =>
  Array.map(Array.fromIterable(String.matchAll(text, /(?:"(?:[^"\\]|\\.)*"|'[^']*'|\\.|[^\s"'\\])+/g)), ([word]) => {
    const parts = Array.fromIterable(String.matchAll(word, /"((?:[^"\\]|\\.)*)"|'([^']*)'|\\(.)|([^"'\\]+)/g))
    return Array.join(
      Array.map(parts, ([, double, single, escaped, plain]) =>
        double === undefined ? (single ?? escaped ?? plain ?? "") : unescaped(double)
      ),
      ""
    )
  })

/** Of each line of a file, which line of the shown code it is, if it is shown. */
export const shownLines = (lines: ReadonlyArray<string>): ReadonlyArray<Option.Option<number>> => {
  const where = (cut: RegExp) => Array.findFirstIndex(lines, (line) => cut.test(line))
  const first = Option.match(where(cuts.above), { onNone: () => notesOf(lines).length, onSome: (index) => index + 1 })
  const last = Option.getOrElse(where(cuts.below), () => lines.length)
  return Array.map(lines, (_, index) => (index >= first && index < last ? Option.some(index - first) : Option.none()))
}

// Values that a program goes on with, whatever they are. Others are for the compiler to check.
const settable =
  /(?<name>\b(?:text|prompt|width|height|steps|seed|cfg|batch_size|folder|ckpt_name|filename_prefix)|"[\w ]+\.(?:text|width|height|steps|seed|cfg)"): (?<value>"(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?)/g

const literalsIn = (line: string): ReadonlyArray<{ readonly column: number; readonly text: string }> =>
  Array.map(Array.fromIterable(String.matchAll(line, settable)), ({ 0: found, groups = {}, index = 0 }) => {
    const text = groups["value"] ?? ""
    return { column: index + found.length - text.length, text }
  })

/** The text of a value, as code has it. */
export const written = (value: string | number): string => (Predicate.isString(value) ? jsonOf(value) : `${value}`)

const valueOf = (literal: string): string | number =>
  String.startsWith(literal, '"')
    ? unescaped(String.slice(literal, 1, -1))
    : Option.getOrElse(Number.parse(literal), () => 0)

export const settingsIn = (shown: string): ReadonlyArray<Setting> =>
  Array.flatMap(String.split(shown, "\n"), (text, line) =>
    Array.map(literalsIn(text), ({ column, text: literal }) => ({ line, column, value: valueOf(literal) }))
  )

/** By what a program asks for one of its values. */
export const keyOf = (line: number, column: number): string => `${line}:${column}`

/** Gives a program what to put in the place of a value. */
export type Set = (key: string, value: string | number) => string | number

/** What a printing call is given first, so that the page's console knows the line. */
export const lineMark = "@line"

/** The same for a call that takes a text first: the path of a file, or the name of a test. */
const textMark = /^@line (\d+) /
export const readTextMark = (text: string): readonly [line: number | undefined, text: string] =>
  Option.match(String.match(text, textMark), {
    onNone: () => [undefined, text] as const,
    onSome: ([mark, line = ""]) => [Option.getOrUndefined(Number.parse(line)), String.slice(text, mark.length)] as const
  })

/** The modules that a page has its own of. */
export interface Modules {
  readonly platform: string
  readonly tests: string
}

const imports: ReadonlyArray<readonly [name: string, of: keyof Modules]> = [
  ["@effect/platform-node", "platform"],
  ["node:http", "platform"],
  ["@effect/vitest", "tests"]
]

const isImportEnd = (line: string): boolean => /^(?:import .*|\} )from "[^"]+"$/.test(line)
const withModules = (line: string, modules: Modules): string =>
  Array.reduce(imports, line, (text, [name, of]) =>
    String.endsWith(text, `from "${name}"`) ? `${String.slice(text, 0, -name.length - 2)}${written(modules[of])}` : text
  )

/** A shown line, with what it does marked as its own and its values open to be set. */
const marked = (line: string, at: number): string => {
  const literals = literalsIn(line)
  const [open, end] = Array.reduce(
    literals,
    ["", 0] as readonly [text: string, done: number],
    ([text, done], { column, text: literal }) => [
      `${text}${String.slice(line, done, column)}$set(${written(keyOf(at, column))}, ${literal})`,
      column + literal.length
    ]
  )
  return String.replaceAll(
    String.replaceAll(
      `${open}${String.slice(line, end)}`,
      /\bConsole\.(?:log|error)\(/g,
      `$&{ "${lineMark}": ${at} }, `
    ),
    /\b(?:fs\.(?:writeFile|writeFileString|sink)|it\.(?:effect|live))\(/g,
    `$&"${lineMark} ${at} " + `
  )
}

/**
 * The module of a program for Node becomes one that makes the program: `make`,
 * which is given what to put in the place of its values. So each run starts it
 * anew. Its lines stay where they are, and its names are its own: those that
 * come from here start with a `$`.
 */
export const forPage = (source: string, modules: Modules): string => {
  const lines = String.split(source, "\n")
  // One that others import has only their modules to change.
  if (!/\brunMain\b|\bit\.(?:effect|live)\(/.test(source)) {
    return Array.join(
      Array.map(lines, (line) => withModules(line, modules)),
      "\n"
    )
  }
  const shown = shownLines(lines)
  const lastImport = Option.getOrElse(
    Array.findLastIndex(lines, (line) => isImportEnd(line)),
    () => -1
  )
  const isTests = /\bit\b.* from "@effect\/vitest"$/m.test(source)
  // The statement that has `runMain` in it, wherever in it that is.
  const running = Option.flatMap(
    Array.findLastIndex(lines, (line) => /\bNodeRuntime\.runMain\b/.test(line)),
    (at) => Array.findLastIndex(Array.take(lines, at + 1), (line) => /^[^\s)\]}]/.test(line))
  )
  const open = `; export const make = ($set) => {${isTests ? " const { it, main: $main } = suite();" : ""}`
  const body = Array.map(lines, (line, index) => {
    if (index <= lastImport) {
      const text = withModules(line, modules)
      const own = isTests ? String.replace(text, /^(import \{.*)\bit\b(.*)$/, "$1suite$2") : text
      return index === lastImport ? `${own}${open}` : own
    }
    const text = Option.match(Option.flatten(Array.get(shown, index)), {
      onNone: () => line,
      onSome: (at) => marked(line, at)
    })
    const inside = String.replace(text, /^export (?=const |interface |type |class )/, "")
    return Option.contains(running, index) ? `const $main = ${inside}` : inside
  })
  return `${Array.join(body, "\n")}\n; return $main }\n`
}
