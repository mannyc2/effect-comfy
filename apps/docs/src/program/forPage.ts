/** Makes a program for Node one that a page can run, and that says which of its lines did what. */
import { Array, Number, Option, Predicate, Record, String } from "effect"
import { jsonOf } from "../value/json.ts"
import type { Setting } from "./Output.ts"

const cuts = { above: /^\s*\/\/ ---cut---\s*$/, below: /^\s*\/\/ ---cut-after---\s*$/ }

/** A line at the top of a file that says how to run it, such as `// @env GREETING hello`, or what lint is to leave. */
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
  /** Whether it is ComfyUI itself that ends: then it comes back with an empty queue and an empty history. */
  readonly restarts: boolean
}

/** When a program is stopped, and when it is started again, in milliseconds. */
export interface Stop {
  /** Ctrl+C lets it clean up. A kill doesn't, and neither does a crash or a power cut. */
  readonly by: "ctrl-c" | "kill"
  readonly at: number
  readonly again: number
}

/** What someone does in a web page: what they type into its field, and which buttons they press, each after a while. */
export interface Visit {
  readonly words: string
  /** How long they take to look, and to type, in milliseconds. */
  readonly pause: number
  readonly presses: ReadonlyArray<{ readonly button: string; readonly after: number }>
}

/** How a program is run. */
export interface Setup {
  /** What to call the file, if not by its own name. */
  readonly name: Option.Option<string>
  /** The programs of `samples/programs` that run while it does, from before it starts, each by its path. */
  readonly beside: ReadonlyArray<string>
  /** The one that calls it, for a program that is a server. It has done when that one has, which may also be the one that starts it. */
  readonly caller: Option.Option<{ readonly id: string; readonly starts: boolean }>
  /** The file beside it that a reader sees first, if that isn't its own. */
  readonly open: Option.Option<string>
  /** What it finds in its environment. */
  readonly env: Readonly<Record<string, string>>
  /** The files it finds, each with its address on the site. */
  readonly files: ReadonlyArray<readonly [path: string, address: string]>
  /** The servers that it can't reach all along. */
  readonly away: ReadonlyArray<Away>
  /** Where a web framework has it, for a file with a function for each method. It has done when its caller has. */
  readonly route: Option.Option<string>
  /** What someone does in the web page that it is the script of. */
  readonly visit: Option.Option<Visit>
  /** Someone stops it and starts it again: `// @stop kill 3000 4000`. */
  readonly stop: Option.Option<Stop>
  /** Whether to show its workflow under it. */
  readonly hasGraph: boolean
  /** What it and ComfyUI say to each other, if that is to be seen, and whether it looks into the queue itself. */
  readonly talk: Option.Option<{ readonly looks: boolean }>
  /** Whether it is there to show a failure. The build stops at any other that fails. */
  readonly fails: boolean
}

/** Each says which button it is, and before that how long after the last one, if it isn't at once. */
const pressesIn = (texts: ReadonlyArray<string>): Visit["presses"] =>
  Array.map(texts, (text) => {
    const [first, ...rest] = String.split(text, " ")
    return Option.match(Number.parse(first), {
      onNone: () => ({ button: text, after: 0 }),
      onSome: (after) => ({ button: Array.join(rest, " "), after })
    })
  })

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
    beside: all("beside"),
    caller: Option.map(Array.head(all("caller")), (text) => {
      const [id, how] = String.split(text, " ")
      return { id, starts: how === "starts" }
    }),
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
    route: Array.head(all("route")),
    visit: Option.map(Array.head(all("page")), (words) => ({ words, pause: 350, presses: pressesIn(all("press")) })),
    hasGraph: has("graph"),
    talk: Option.map(Array.head(all("talk")), (text) => ({ looks: text === "looks" })),
    fails: has("fails")
  }
}

/** What to call the file of a program: by its own name, or by what it says. */
export const fileOf = (id: string, { name }: Setup): string =>
  Option.getOrElse(name, () => `${String.replace(id, /^.*\//, "")}.ts`)

/** The file without what it says of how to run it, for the compiler and the reader. */
export const withoutNotes = (source: string): string => {
  const lines = String.split(source, "\n")
  return Array.join(Array.drop(lines, notesOf(lines).length), "\n")
}

const unescaped = (text: string): string => String.replaceAll(text, /\\(.)/g, "$1")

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
  readonly browser: string
  readonly server: string
}

const imports: ReadonlyArray<readonly [name: string, of: keyof Modules]> = [
  ["@effect/platform-node", "platform"],
  ["node:http", "platform"],
  ["@effect/vitest", "tests"]
]

/** Whether a file is there to be run, and not only for others to import. */
export const isProgram = (source: string): boolean => {
  const { route, visit } = setupOf(source)
  return /\brunMain\b|\bit\.(?:effect|live)\(/.test(source) || Option.isSome(route) || Option.isSome(visit)
}

/** What a file gets from a module of the site's own, behind its last import, so that no line moves. */
const importing = (name: string, module: string): string =>
  Array.join(["; import { ", name, " as $", name, " } from ", written(module)], "")

/** A file keeps its runtime for as long as it is loaded, and here each run has a network of its own. */
const makesRuntime = /\bManagedRuntime\.make\(/

/** The functions of a route, each named after its method. */
const methodsIn = (source: string): ReadonlyArray<string> =>
  Array.map(Array.fromIterable(String.matchAll(source, /^export const ([A-Z]+) =/gm)), ([, method = ""]) => method)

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
  const lines = Array.map(String.split(source, "\n"), (line) => String.replace(line, makesRuntime, "$$managed("))
  const lastImport = Option.getOrElse(
    Array.findLastIndex(lines, (line) => isImportEnd(line)),
    () => -1
  )
  const managed = makesRuntime.test(source) ? importing("managed", modules.server) : ""
  // One that others import has only their modules to change.
  if (!isProgram(source)) {
    return Array.join(
      Array.map(lines, (line, index) => `${withModules(line, modules)}${index === lastImport ? managed : ""}`),
      "\n"
    )
  }
  const { route, visit } = setupOf(source)
  const isPage = Option.isSome(visit)
  const shown = shownLines(lines)
  const isTests = /\bit\b.* from "@effect\/vitest"$/m.test(source)
  // The statement that has `runMain` in it, wherever in it that is.
  const running = Option.flatMap(
    Array.findLastIndex(lines, (line) => /\bNodeRuntime\.runMain\b/.test(line)),
    (at) => Array.findLastIndex(Array.take(lines, at + 1), (line) => /^[^\s)\]}]/.test(line))
  )
  const open = Array.join(
    [
      managed,
      Option.isSome(route) ? importing("serve", modules.server) : "",
      isPage ? importing("page", modules.browser) : "",
      "; export const make = ($set) => {",
      isTests ? " const { it, main: $main } = suite();" : "",
      isPage ? " const { document, fetch, URL, main: $main } = $page();" : ""
    ],
    ""
  )
  const main = Option.match(route, {
    onNone: () => "$main",
    onSome: (address) => `$serve(${written(address)}, { ${Array.join(methodsIn(source), ", ")} })`
  })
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
  // The script of a page can do without imports.
  const first = lastImport === -1 ? open : ""
  return `${first}${Array.join(body, "\n")}\n; return ${main} }\n`
}
