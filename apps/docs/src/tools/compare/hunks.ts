/** What of two programs isn't the same, node by node. Lines that both have are left out, but for the first and last of a call. */
import { Array, Option, Record, Schema } from "effect"
import { ApiWorkflow } from "effect-comfy/workflow"
import { Line, type LinkedCode, type Token } from "../../data/Doc.ts"
import { asked, namesIn, type Pair, telling, Whose } from "./pairs.ts"

export const HunkLine = Schema.Struct({
  whose: Whose,
  line: Line,
  /** There are more lines before it, which both have. */
  isAfterMore: Schema.optionalKey(Schema.Literal(true))
})
export type HunkLine = typeof HunkLine.Type

export const Hunk = Schema.Struct({
  /** The nodes of the drawing that these lines write: one, or one and what is there in its place. */
  parts: Schema.NonEmptyArray(Schema.String),
  lines: Schema.Array(HunkLine)
})
export type Hunk = typeof Hunk.Type

interface Program {
  readonly code: LinkedCode
  readonly workflow: ApiWorkflow.Nodes
}

/** The longest run of things that both lists have, in order. */
export const common = <A, B>(
  one: ReadonlyArray<A>,
  other: ReadonlyArray<B>,
  isSame: (a: A, b: B) => boolean
): ReadonlyArray<readonly [a: number, b: number]> => {
  // How long it can be from each place on, found from the end.
  const longest = Array.makeBy(one.length + 1, () => new globalThis.Array<number>(other.length + 1).fill(0))
  const at = (a: number, b: number): number => longest[a]?.[b] ?? 0
  for (let a = one.length - 1; a >= 0; a--) {
    for (let b = other.length - 1; b >= 0; b--) {
      const [left, right] = [one[a], other[b]]
      const row = longest[a]
      if (row !== undefined && left !== undefined && right !== undefined) {
        row[b] = isSame(left, right) ? 1 + at(a + 1, b + 1) : Math.max(at(a + 1, b), at(a, b + 1))
      }
    }
  }
  const found: Array<readonly [number, number]> = []
  for (let [a, b] = [0, 0]; a < one.length && b < other.length; ) {
    const [left, right] = [one[a], other[b]]
    if (left !== undefined && right !== undefined && isSame(left, right) && at(a, b) === 1 + at(a + 1, b + 1)) {
      found.push([a, b])
      a++
      b++
    } else if (at(a + 1, b) >= at(a, b + 1)) {
      a++
    } else {
      b++
    }
  }
  return found
}

/** Both lists as one: what only the first has comes before what only the second has. */
export const merged = <A, B, C>(
  one: ReadonlyArray<A>,
  other: ReadonlyArray<B>,
  isSame: (a: A, b: B) => boolean,
  make: { readonly a: (a: A) => C; readonly b: (b: B) => C; readonly both: (a: A, b: B) => C }
): ReadonlyArray<C> => {
  const places = [...common(one, other, isSame), [one.length, other.length] as const]
  return Array.flatMap(places, ([a, b], index) => {
    const [fromA, fromB] = Option.match(Array.get(places, index - 1), {
      onNone: () => [0, 0] as const,
      onSome: ([lastA, lastB]) => [lastA + 1, lastB + 1] as const
    })
    return [
      ...Array.map(one.slice(fromA, a), (each) => make.a(each)),
      ...Array.map(other.slice(fromB, b), (each) => make.b(each)),
      ...Option.toArray(Option.map(Option.all([Array.get(one, a), Array.get(other, b)]), ([x, y]) => make.both(x, y)))
    ]
  })
}

/** The lines of each node, by its name in the drawing, in the program's order. */
const statementsOf = ({ code }: Program, names: Readonly<Record<string, string>>) =>
  Array.getSomes(
    Array.map(code.statements, ({ from, node, to }) =>
      Option.map(Record.get(names, node), (part) => ({ part, node, lines: code.lines.slice(from, to + 1) }))
    )
  )
type Statement = ReturnType<typeof statementsOf>[number]

/** What a line says, whatever the names of the constants in it are. */
const saidBy = ({ workflow }: Program, names: Readonly<Record<string, string>>, node: string) => (line: Line): string =>
  Array.join(
    Array.map(line, ({ input, output, text, wire }) => {
      if (output === true) {
        return "="
      }
      const source =
        wire === undefined || input === undefined
          ? Option.none()
          : Option.flatMap(Record.get(workflow, node), ({ inputs }) =>
              Option.flatMap(Record.get(inputs, input), (value) => ApiWorkflow.followLink(workflow, value))
            )
      return Option.match(source, {
        onNone: () => text,
        onSome: ({ id, slot }) => `<${Option.getOrElse(Record.get(names, id), () => id)}.${slot}>`
      })
    }),
    ""
  )

// Of a prompt, enough to know it by.
const most = 130
const shortened = (token: Token): Token =>
  token.kind === "s" && token.text.length > most
    ? { ...token, text: `${token.text.slice(0, most).trimEnd()}…${token.text.slice(-1)}` }
    : token
const readable = (line: Line): Line => Array.map(line, (token) => shortened(token))

const inputsOf = (line: Line): ReadonlyArray<string> =>
  Array.getSomes(Array.map(line, ({ input }) => Option.fromUndefinedOr(input)))

/** The lines without those in the middle that both have. */
const without = (lines: ReadonlyArray<HunkLine>): ReadonlyArray<HunkLine> =>
  Array.getSomes(
    Array.map(lines, (each, index) => {
      const isEnd = index === 0 || index === lines.length - 1
      return each.whose === "both" && !isEnd
        ? Option.none()
        : Option.some(index > 0 && lines[index - 1]?.whose === "both" && index - 1 > 0 ? { ...each, isAfterMore: true as const } : each)
    })
  )

const lineFor = (whose: Whose) => (line: Line): HunkLine => ({ whose, line: readable(line) })

export const hunksOf = (options: {
  readonly pairs: ReadonlyArray<Pair>
  readonly a: Program
  readonly b: Program
}): ReadonlyArray<Hunk> => {
  const { a, b, pairs } = options
  const [inA, inB] = [namesIn(pairs, "a"), namesIn(pairs, "b")]
  const pairOf = new Map(Array.map(pairs, (pair) => [pair.id, pair] as const))
  const [first, second] = [statementsOf(a, inA), statementsOf(b, inB)]
  const [earlier, later] = [
    new Map(Array.map(first, (each) => [each.part, each] as const)),
    new Map(Array.map(second, (each) => [each.part, each] as const))
  ]

  const alone = (whose: "a" | "b", { lines, part }: Statement): Hunk => ({
    parts: [part],
    lines: Array.map(lines, (line) => lineFor(whose)(line))
  })
  const both = (one: Statement, other: Statement, isTelling: (line: Line) => boolean): ReadonlyArray<HunkLine> => {
    const [says, saysToo] = [saidBy(a, inA, one.node), saidBy(b, inB, other.node)]
    return merged(
      Array.filter(one.lines, (line) => isTelling(line)),
      Array.filter(other.lines, (line) => isTelling(line)),
      (left, right) => says(left) === saysToo(right),
      { a: (line) => lineFor("a")(line), b: (line) => lineFor("b")(line), both: (_, line) => lineFor("both")(line) }
    )
  }
  const together = (one: Statement, other: Statement): Hunk | undefined => {
    const pair = pairOf.get(one.part)
    const tells = pair === undefined ? [] : telling(pair)
    // A seed is another one in every workflow, which says nothing next to what does.
    const said = new Set(Array.map(tells.length > 0 || pair === undefined ? tells : asked(pair), ({ key }) => key))
    if (pair === undefined || said.size === 0) {
      return undefined
    }
    const unsaid = new Set(Array.map(Array.filter(pair.unlike, ({ key }) => !said.has(key)), ({ key }) => key))
    const lines = both(one, other, (line) => {
      const inputs = inputsOf(line)
      return inputs.length === 0 || !Array.every(inputs, (input) => unsaid.has(input))
    })
    return Array.every(lines, ({ whose }) => whose === "both")
      ? undefined
      : { parts: [one.part], lines: without(lines) }
  }
  const only = (statement: Statement): Hunk | undefined => {
    const pair = pairOf.get(statement.part)
    if (pair === undefined || pair.whose === "both") {
      return undefined
    }
    if (pair.instead === undefined) {
      return alone(pair.whose, statement)
    }
    // It is told where the one that takes its place is.
    const one = pair.whose === "b" ? earlier.get(pair.instead) : undefined
    return one === undefined
      ? undefined
      : { parts: [statement.part, one.part], lines: both(one, statement, () => true) }
  }

  const isPaired = ({ part }: Statement): boolean => pairOf.get(part)?.whose === "both"
  // Two programs can have the same nodes in another order. They are where the second has them.
  const order = merged(first, second, (one, other) => one.part === other.part, {
    a: (one) => (isPaired(one) ? undefined : only(one)),
    b: (other) => {
      const one = earlier.get(other.part)
      return one === undefined ? only(other) : together(one, other)
    },
    both: (one) => {
      const other = later.get(one.part)
      return other === undefined ? undefined : together(one, other)
    }
  })
  return Array.filter(order, (hunk) => hunk !== undefined)
}
