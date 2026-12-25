/** Says what a value is, as Node's `console.log` does, since that is where the programs are from. */
import { Array, Option, Predicate, Record, String } from "effect"

/** How long a line gets, how deep it looks into a value, and how much of a list it shows. */
const widest = 80
const deepest = 2
const most = 100

/** What an object has under this name says what to show in its place. */
const own = Symbol.for("nodejs.util.inspect.custom")

const escapes = new Map([
  ["\b", "\\b"],
  ["\t", "\\t"],
  ["\n", "\\n"],
  ["\f", "\\f"],
  ["\r", "\\r"],
  ["\\", "\\\\"]
])
const escaped = (letter: string): string => {
  const code = Option.getOrElse(String.codePointAt(letter, 0), () => 0)
  return (
    escapes.get(letter) ??
    (code < 32 || (code > 126 && code < 160)
      ? `\\x${String.padStart(String.toUpperCase(code.toString(16)), 2, "0")}`
      : letter)
  )
}

/** In the first quotes that it has none of. */
const quoted = (text: string): string => {
  const quote = Option.getOrElse(
    Array.findFirst(
      ["'", '"', "`"],
      (each) => !String.includes(text, each) && !(each === "`" && String.includes(text, "${"))
    ),
    () => "'"
  )
  const inside = Array.join(
    Array.map(Array.fromIterable(text), (letter) => (letter === quote ? `\\${letter}` : escaped(letter))),
    ""
  )
  return `${quote}${inside}${quote}`
}

/** One that is longer than a line has each of its own lines on one. */
const textOf = (text: string, indent: number): string =>
  text.length > 16 && text.length > widest - indent - 4
    ? Array.join(
        Array.map(String.split(text, /(?<=\n)/), (line) => quoted(line)),
        ` +\n${String.repeat(" ", indent + 2)}`
      )
    : quoted(text)

const sum = (numbers: ReadonlyArray<number>): number => Array.reduce(numbers, 0, (all, each) => all + each)

/** What is in the brackets of a value: its entries, and how many more there are. */
interface Inside {
  readonly entries: ReadonlyArray<string>
  readonly more?: number
  /** Whether many short ones can be in columns, and are lined up as numbers are. */
  readonly columns?: "texts" | "numbers"
}

/** The entries of a long list, some on each line, for it to be about as wide as it is high. */
const inColumns = (entries: ReadonlyArray<string>, more: number, isNumbers: boolean, indent: number) => {
  const widths = Array.map(entries, (entry) => entry.length + 2)
  const largest = Math.max(...widths)
  const all = sum(widths)
  if (largest * 3 + indent >= widest || (all / largest <= 5 && largest > 8)) {
    return entries
  }
  const usual = Math.max(largest - 3 - Math.sqrt(largest - all / (entries.length + (more > 0 ? 1 : 0))), 1)
  const count = Math.min(
    Math.round(Math.sqrt(2.5 * usual * entries.length) / usual),
    Math.floor((widest - indent) / largest),
    12
  )
  if (count <= 1) {
    return entries
  }
  const rows = Array.chunksOf(entries, count)
  const wideAt = (column: number): number =>
    Math.max(
      ...Array.map(rows, (row) =>
        Option.match(Array.get(row, column), { onNone: () => 0, onSome: (entry) => entry.length })
      )
    )
  return Array.map(rows, (row) =>
    Array.join(
      Array.map(row, (entry, column) => {
        const isLast = column === row.length - 1
        const wide = wideAt(column)
        return isNumbers
          ? `${String.padStart(entry, wide)}${isLast ? "" : ", "}`
          : isLast
            ? entry
            : String.padEnd(`${entry}, `, wide + 2)
      }),
      ""
    )
  )
}

/** On one line if there is room, else each on its own. */
const enclosed = (open: string, { columns, entries, more = 0 }: Inside, close: string, indent: number): string => {
  const rest = more > 0 ? [`... ${more} more item${more > 1 ? "s" : ""}`] : []
  const lines = [
    ...(columns !== undefined && entries.length + rest.length > 6
      ? inColumns(entries, more, columns === "numbers", indent)
      : entries),
    ...rest
  ]
  const isWhole = lines.length === entries.length + rest.length
  const long = sum(Array.map(lines, (line) => line.length)) + 2 * lines.length + indent + open.length
  const margin = String.repeat(" ", indent)
  return isWhole && long <= widest - 10 && !Array.some(lines, (line) => String.includes(line, "\n"))
    ? `${open} ${Array.join(lines, ", ")} ${close}`
    : `${open}\n${margin}  ${Array.join(lines, `,\n${margin}  `)}\n${margin}${close}`
}

const nameOf = (value: object): string => {
  const maker: unknown = value.constructor
  return Predicate.isFunction(maker) ? maker.name : "Object"
}

const functionOf = (value: Function): string => {
  const name = value.name === "" ? "(anonymous)" : value.name
  const parent: unknown = Object.getPrototypeOf(value)
  return /^class\b/.test(globalThis.String(value))
    ? `[class ${name}${Predicate.isFunction(parent) && parent.name !== "" ? ` extends ${parent.name}` : ""}]`
    : value.name === ""
      ? "[Function (anonymous)]"
      : `[Function: ${name}]`
}

/** The brackets of a value, and what is in them, or nothing if it has none. */
const partsOf = (value: object, depth: number): readonly [open: string, inside: Inside, close: string] => {
  const show = (each: unknown): string => shown(each, depth + 1)
  const name = nameOf(value)
  const isList = Array.isArray(value)
  if (isList || value instanceof Uint8Array) {
    const all: ReadonlyArray<unknown> = isList ? value : Array.fromIterable(value)
    return [
      isList ? "[" : `${name}(${value.length}) [`,
      {
        entries: Array.map(Array.take(all, most), (each) => show(each)),
        more: Math.max(0, all.length - most),
        columns: Array.every(all, (each) => Predicate.isNumber(each) || Predicate.isBigInt(each)) ? "numbers" : "texts"
      },
      "]"
    ]
  }
  if (value instanceof Map || value instanceof Set) {
    const entries =
      value instanceof Map
        ? Array.map(Array.fromIterable(value), ([key, each]) => `${show(key)} => ${show(each)}`)
        : Array.map(Array.fromIterable(value), (each) => show(each))
    return [
      `${name}(${value.size}) {`,
      { entries: Array.take(entries, most), more: Math.max(0, value.size - most) },
      "}"
    ]
  }
  const isBare = Object.getPrototypeOf(value) === null
  return [
    isBare ? "[Object: null prototype] {" : name === "Object" ? "{" : `${name} {`,
    {
      entries: Array.map(
        Record.toEntries({ ...value }),
        ([key, each]) => `${/^[A-Za-z_]\w*$/.test(key) ? key : quoted(key)}: ${show(each)}`
      )
    },
    "}"
  ]
}

const shown = (value: unknown, depth: number): string => {
  const indent = 2 * depth
  if (Predicate.isString(value)) {
    return textOf(value, indent)
  }
  if (Predicate.isBigInt(value)) {
    return `${value}n`
  }
  if (Predicate.isFunction(value)) {
    return functionOf(value)
  }
  if (!Predicate.isObjectOrArray(value)) {
    return Object.is(value, -0) ? "-0" : globalThis.String(value)
  }
  if (Predicate.hasProperty(value, own) && Predicate.isFunction(value[own])) {
    const left = deepest - depth
    const instead: unknown = value[own](left, { depth: left }, (each: unknown) => inspect(each))
    return Predicate.isString(instead) ? instead : shown(instead, depth)
  }
  if (value instanceof Date) {
    return value.toISOString()
  }
  // Node says where in the code it is from, too. Nobody here has those files.
  if (value instanceof Error) {
    return `${value.name}: ${value.message}`
  }
  const [open, inside, close] = partsOf(value, depth)
  return inside.entries.length === 0
    ? `${open}${close}`
    : depth > deepest
      ? `[${Array.isArray(value) ? "Array" : nameOf(value)}]`
      : enclosed(open, inside, close, indent)
}

/** What a program prints is a text as it is, and anything else as it looks inside. */
export const inspect = (value: unknown): string => (Predicate.isString(value) ? value : shown(value, 0))
