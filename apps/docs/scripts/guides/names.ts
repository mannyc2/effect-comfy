/**
 * Where the names in a guide's words lead: into the reference, which the build
 * writes before the guides, or into Effect's documentation.
 */
import * as Effects from "effect"
import {
  Array,
  Context,
  Effect,
  FileSystem,
  HashMap,
  Layer,
  Match,
  Option,
  Predicate,
  Record,
  Schema,
  String
} from "effect"
import type { Markdown } from "effect/ui/html"
import { CommandsData, Listing } from "../../src/reference/Data.ts"

/** Names that guides use for something else than what the library exports under them. */
const others = ["nodeId", "Progress"]

export class Names extends Context.Service<
  Names,
  {
    /** Where a piece of code leads, in words that stand beside this code. */
    readonly find: (code: string, beside: string) => Option.Option<string>
    /** Whether the reference has a place with this address. */
    readonly has: (address: string) => boolean
  }
>()("docs/guides/Names") {}

const title = (to: string): Option.Option<readonly [module: string, name: string]> =>
  Option.map(String.match(to, /\/(\w+)#(.+)$/), ([, module = "", name = ""]) => [module, name] as const)

/** `Effect.retry` and its like, in Effect's documentation. */
const ofEffect = (code: string): Option.Option<string> =>
  Option.flatMap(String.match(code, /^([A-Z]\w+)\.(\w+)$/), ([, module = "", name = ""]) =>
    Option.map(
      Option.filter(Record.get<string, unknown>(Effects, module), (each) => Predicate.hasProperty(each, name)),
      () => `https://effect.website/docs/v4/api/effect/${module}#${name}`
    )
  )

export const layer = Layer.effect(
  Names,
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const read = <S extends Schema.ConstraintCodec<unknown, unknown>>(schema: S, name: string) =>
      Effect.flatMap(fs.readFileString(`.generated/public/data/reference/${name}.json`), (json) =>
        Schema.decodeEffect(Schema.fromJsonString(schema))(json)
      )
    const { exports } = yield* read(Listing, "exports")
    const { groups } = yield* read(CommandsData, "commands")

    const places = Array.map(exports, ({ to }) => to)
    const modules = HashMap.fromIterable(
      Array.map(Array.dedupe(Array.map(places, (to) => String.replace(to, /#.*$/, ""))), (page) => [
        String.replace(page, /^.*\//, ""),
        page
      ])
    )
    const named = Array.getSomes(Array.map(places, (to) => Option.map(title(to), (each) => [each, to] as const)))
    const qualified = HashMap.fromIterable<string, string>(
      Array.map(named, ([[module, name], to]) => [`${module}.${name}`, to] as const)
    )
    // By itself, a name has to be the only one, and not a plain word.
    const alone = HashMap.fromIterable(
      Array.getSomes(
        Array.map(Record.toEntries(Array.groupBy(named, ([[, name]]) => name)), ([name, [[, to], ...more]]) =>
          more.length === 0 && /[A-Z]/.test(name) && !Array.contains(others, name)
            ? Option.some([name, to] as const)
            : Option.none()
        )
      )
    )
    const commands = HashMap.fromIterable<string, string>(
      Array.flatMap(groups, (group) =>
        Array.map(group.commands, ({ id, name }) => [`comfy ${name}`, `/reference/commands#${id}`] as const)
      )
    )
    const pages = ["/reference", "/reference/errors", "/reference/commands", "/reference/layers"]
    const known = [...pages, ...places, ...HashMap.values(modules), ...HashMap.values(commands)]

    /** The module that a program calls something by: `ApiWorkflow` for `patch`, in one with `ApiWorkflow.patch(…)`. */
    const called = (code: string, beside: string): Option.Option<string> =>
      /^\w+$/.test(code)
        ? Array.findFirst(
            Array.map(
              Array.fromIterable(String.matchAll(beside, new RegExp(`\\b([A-Z]\\w+)\\.${code}\\b`, "g"))),
              ([name]) => name
            ),
            (name) => HashMap.get(qualified, name)
          )
        : Option.none()

    return Names.of({
      find: (code, beside) => {
        // By itself, what the code beside declares is its own, whatever the library calls so.
        const byItself = (all: HashMap.HashMap<string, string>) =>
          declares(beside, code) ? Option.none() : HashMap.get(all, code)
        return Option.firstSomeOf([
          HashMap.get(qualified, code),
          byItself(modules),
          HashMap.get(commands, code),
          called(code, beside),
          byItself(alone),
          ofEffect(code)
        ])
      },
      has: (address) => Array.contains(known, address)
    })
  })
)

/** Whether this code gives something the name itself. */
export const declares = (code: string, name: string): boolean =>
  /^\w+$/.test(name) &&
  new RegExp(`\\b(?:(?:const|let|function|class|interface)\\s+${name}\\b|type\\s+${name}\\s*[=<])`).test(code)

/** The same words, where each name leads to its place the first time that it comes up. */
export const withLinks = (
  blocks: ReadonlyArray<Markdown.Block>,
  find: (code: string) => Option.Option<string>
): ReadonlyArray<Markdown.Block> => {
  const done = new Set<string>()
  const inlines = (all: ReadonlyArray<Markdown.Inline>): ReadonlyArray<Markdown.Inline> =>
    Array.map(all, (each) =>
      Match.value(each).pipe(
        Match.withReturnType<Markdown.Inline>(),
        Match.tag("InlineCode", (code) => {
          const place = done.has(code.value) ? Option.none() : find(code.value)
          done.add(code.value)
          return Option.match(place, {
            onNone: () => code,
            onSome: (url) => ({ _tag: "Link", url, title: Option.none(), content: [code] })
          })
        }),
        Match.tag("Strong", "Emphasis", (marked) => ({ ...marked, content: inlines(marked.content) })),
        Match.orElse((other) => other)
      )
    )
  const inside = (all: ReadonlyArray<Markdown.Block>): ReadonlyArray<Markdown.Block> =>
    Array.map(all, (block) =>
      Match.value(block).pipe(
        Match.withReturnType<Markdown.Block>(),
        Match.tag("Paragraph", (paragraph) => ({ ...paragraph, content: inlines(paragraph.content) })),
        Match.tag("List", (list) => ({
          ...list,
          items: Array.map(list.items, (item) => ({ ...item, blocks: inside(item.blocks) }))
        })),
        Match.tag("Blockquote", (quote) => ({ ...quote, blocks: inside(quote.blocks) })),
        Match.tag("Table", (table) => ({
          ...table,
          bodyRows: Array.map(table.bodyRows, (row) => ({
            ...row,
            cells: Array.map(row.cells, (cell) => ({ ...cell, content: inlines(cell.content) }))
          }))
        })),
        Match.orElse((other) => other)
      )
    )
  return inside(blocks)
}
