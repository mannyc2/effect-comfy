/** A plan as code: the layers put together, and a program that runs with them. */
import { Array, Option, Order, Record, String } from "effect"
import type { Code } from "../../data/Doc.ts"
import { linesOf, type Mark } from "../../engine/tokens.ts"
import type { Giver, Platform } from "../Data.ts"
import type { Plan, Step } from "./plan.ts"

/** How many characters a line has on the page. */
const width = 66

const indented = (text: string): string => String.replaceAll(text, "\n", "\n  ")

/** What is between brackets, on lines of its own where it doesn't fit beside them. */
const between = (start: string, items: ReadonlyArray<string>, end: string): string => {
  const line = `${start}${Array.join(items, ", ")}${end}`
  return !String.includes(line, "\n") && line.length <= width - 3
    ? line
    : `${start}\n  ${indented(Array.join(items, ",\n"))}\n${end}`
}

/** A layer as one writes it. The fields of an only argument go on lines of their own where it is too long for one. */
const written = ({ args, name }: Giver, room = width - 6): string => {
  if (args === undefined) {
    return name
  }
  const line = `${name}(${args})`
  const fields = Option.flatMapNullishOr(String.match(args, /^\{ (.*) \}$/), ([, each]) => each)
  return line.length <= room
    ? line
    : Option.match(fields, { onNone: () => line, onSome: (each) => `${name}({\n  ${each}\n})` })
}

const provide = (how: "provide" | "provideMerge", items: ReadonlyArray<string>): string =>
  items.length === 1 ? between(`Layer.${how}(`, items, ")") : between(`Layer.${how}([`, items, "])")

interface Import {
  readonly name: string
  readonly from: string
}

/** How a program is run there. */
const runs: Readonly<Record<Platform, Import & { readonly how: string }>> = {
  node: { how: "NodeRuntime.runMain", name: "NodeRuntime", from: "@effect/platform-node" },
  bun: { how: "BunRuntime.runMain", name: "BunRuntime", from: "@effect/platform-bun" },
  browser: { how: "Effect.runFork", name: "Effect", from: "effect" }
}

const importsOf = (all: ReadonlyArray<Import>): string =>
  Array.join(
    Array.map(
      Array.sortWith(Record.toEntries(Array.groupBy(all, ({ from }) => from)), ([from]) => from, Order.String),
      ([from, names]) => {
        const each = Array.sort(Array.dedupe(Array.map(names, ({ name }) => name)), Order.String)
        const line = `import { ${Array.join(each, ", ")} } from "${from}"`
        return line.length <= width ? `${line}\n` : `import {\n  ${Array.join(each, ",\n  ")}\n} from "${from}"\n`
      }
    ),
    ""
  )

const writtenIn = (row: ReadonlyArray<Step>, room?: number) => Array.map(row, ({ giver }) => written(giver, room))

/** The layers as one. Each `provide` is for all that is before it, so what several need comes after them. */
const together = ({ links, steps }: Plan): string => {
  const forProgram = new Set(Array.flatMap(links, ({ from, to }) => (to === undefined ? [from] : [])))
  const [first, ...others] = Array.map(Array.range(1, Math.max(1, ...Array.map(steps, ({ depth }) => depth))), (at) =>
    Array.filter(steps, ({ depth }) => depth === at)
  )
  const calls = Array.flatMap(others, (row) => {
    // The program needs some of these too, so they have to stay.
    const kept = Array.filter(row, ({ giver }) => forProgram.has(giver.name))
    const used = Array.filter(row, ({ giver }) => !forProgram.has(giver.name))
    return [
      ...(kept.length > 0 ? [provide("provideMerge", writtenIn(kept))] : []),
      ...(used.length > 0 ? [provide("provide", writtenIn(used))] : [])
    ]
  })
  const [only = ""] = writtenIn(first, width - "const layer = .pipe(".length)
  const start = first.length === 1 ? only : between("Layer.mergeAll(", writtenIn(first), ")")
  return calls.length === 0 ? start : `${start}.pipe(\n  ${indented(Array.join(calls, ",\n"))}\n)`
}

export const codeOf = (plan: Plan, on: Platform): Code => {
  const givers = Array.map(plan.steps, ({ giver }) => giver)
  const run = runs[on]
  const imports = importsOf([
    { name: "Effect", from: "effect" },
    ...(givers.length > 1 ? [{ name: "Layer", from: "effect" }] : []),
    run,
    ...Array.flatMap(givers, ({ from, name, uses = [] }) => [
      { name: String.replace(name, /\..*$/, ""), from },
      ...uses
    ])
  ])
  const source = `${imports}
const layer = ${together(plan)}

program.pipe(Effect.provide(layer), ${run.how})`
  const marks = Array.flatMap(givers, ({ name, to }): ReadonlyArray<Mark> => {
    const own = String.replace(name, /^.*\./, "")
    return Array.map(
      Array.fromIterable(String.matchAll(source, new RegExp(`\\b${String.replaceAll(name, ".", "\\.")}\\b`, "g"))),
      ({ index = 0 }) => ({ start: index + name.length - own.length, end: index + name.length, token: { to } })
    )
  })
  return { source, lines: linesOf(source, marks) }
}
