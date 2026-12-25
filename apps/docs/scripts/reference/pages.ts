/** The data of each module's page. */
import { Array, Option, Predicate, Record, String } from "effect"
import type { Markdown } from "effect/ui/html"
import type { Code } from "../../src/data/Doc.ts"
import type {
  Call,
  Channels,
  Example,
  Export,
  Fields,
  Index,
  Known,
  ModulePage,
  Named
} from "../../src/reference/Data.ts"
import type { Example as Written } from "./comments.ts"
import { documentOf, fencesOf, type Find, firstSentence } from "./docs.ts"
import type { Entry } from "./exports.ts"
import { headingOf, ordered } from "./headings.ts"
import type { KnownNames } from "./known.ts"
import type { Entry as EntryPoint, Module } from "./library.ts"
import { placeOf } from "./names.ts"
import { byName, type Relations } from "./relations.ts"
import type { Tones } from "./tones.ts"

/** An export of a module, read. */
export interface Read {
  readonly entry: Entry
  readonly relations: Relations
}

const isTypeScript = (language: string) => language === "ts" || language === "typescript"

/** The TypeScript in a module's comments: its examples, and what is in the middle of a text. */
export const codesOf = (module: Module, entries: ReadonlyArray<Entry>): ReadonlyArray<string> => {
  const documents = [documentOf(module.comment.text, () => Option.none()), ...Array.map(entries, ({ docs }) => docs)]
  return Array.dedupe([
    ...Array.flatMap([module.comment, ...Array.map(entries, ({ comment }) => comment)], ({ examples }) =>
      Array.map(examples, ({ code }) => code)
    ),
    ...Array.flatMap(documents, ({ blocks }) =>
      Array.flatMap(fencesOf(blocks), ({ code, language }) => (isTypeScript(language) ? [code] : []))
    )
  ])
}

const plain = (source: string): Code => ({ source, lines: Array.map(String.split(source, "\n"), (text) => [{ text }]) })

const fieldsIn = (groups: ReadonlyArray<Fields>) => Array.flatMap(groups, ({ fields }) => fields)

export const makePages = (options: {
  readonly names: KnownNames
  readonly users: (to: string) => Relations
  readonly codes: ReadonlyMap<string, Code>
  readonly find: (module: Module) => Find
  readonly calls: ReadonlyMap<string, Call>
  readonly handling: (channels: Channels) => Option.Option<Code>
  readonly together: (entry: Entry) => Export["together"] | undefined
  readonly tones: Tones
  readonly entryPoints: ReadonlyArray<EntryPoint>
  /** Whether a version is out. */
  readonly isOut: (version: string) => boolean
}) => {
  const { calls, codes, entryPoints, find, handling, isOut, names, together, tones, users } = options
  const around = Array.map(entryPoints, ({ from, id, modules }) => ({
    id,
    from,
    modules: Array.map(modules, ({ name }) => name)
  }))

  const examplesOf = (examples: ReadonlyArray<Written>): ReadonlyArray<Example> =>
    Array.map(examples, ({ code, title }) => ({ title, code: tones.code(codes.get(code) ?? plain(code)) }))

  const listed = (places: ReadonlyArray<string>) =>
    Array.sortWith(
      Array.map(places, (to) => names.named(to)),
      ({ name }: Named) => name,
      byName
    )

  const exportOf = (entry: Entry): Export => {
    const by = users(entry.origin)
    const built = together(entry)
    return {
      name: entry.name,
      kind: entry.kind,
      group: headingOf(entry),
      since: entry.since,
      ...(isOut(entry.since) ? {} : { isNext: true as const }),
      source: entry.source,
      docs: entry.docs,
      examples: examplesOf(entry.comment.examples),
      ...Record.getSomes({ shape: Option.map(entry.shape, (shape) => tones.code(shape)) }),
      ...Record.getSomes({ channels: Option.map(entry.channels, (channels) => tones.channels(channels)) }),
      ...Record.getSomes({ returns: Option.map(entry.returns, (line) => tones.line(line)) }),
      takes: Array.map(entry.takes, (group) => tones.fields(group)),
      has: Array.map(entry.has, (group) => tones.fields(group)),
      lists: Array.map(entry.lists, ({ items, name }) => ({ items, ...(name === undefined ? {} : { name }) })),
      ...Record.getSomes({ call: Option.map(Option.fromNullishOr(calls.get(entry.to)), (call) => tones.call(call)) }),
      ...Record.getSomes({
        handling: Option.map(
          Option.flatMap(entry.channels, (each) => handling(each)),
          (code) => tones.code(code)
        )
      }),
      ...(built === undefined ? {} : { together: built }),
      users: {
        gives: listed(by.gives),
        takes: listed(by.takes),
        fails: listed(by.fails),
        needs: listed(by.needs),
        holds: listed(by.holds)
      }
    }
  }

  /** The code in the middle of texts, by itself. */
  const fencesIn = (documents: ReadonlyArray<Markdown.Document>): Readonly<Record<string, Code>> =>
    Record.fromEntries(
      Array.flatMap(documents, ({ blocks }) =>
        Array.flatMap(fencesOf(blocks), ({ code }) =>
          Option.toArray(Option.map(Option.fromNullishOr(codes.get(code)), (read) => [code, tones.code(read)] as const))
        )
      )
    )

  /** The errors and services of everything on a page, with what each says and what gives it. */
  const namesOf = (exports: ReadonlyArray<Export>, own: ReadonlyArray<string>) => {
    const channels = Array.flatMap(exports, ({ channels: main, has, takes }) => [
      ...(main === undefined ? [] : [main]),
      ...Array.flatMap([...fieldsIn(has), ...fieldsIn(takes)], ({ channels: each }) =>
        each === undefined ? [] : [each]
      )
    ])
    const places = Array.dedupe([
      ...Array.flatMap(channels, (each) => [
        ...each.fails.names,
        ...each.needs.names,
        ...(Predicate.isTagged(each, "Layer") ? each.gives.names : [])
      ]),
      ...Array.flatMap(exports, ({ lists }) => Array.flatMap(lists, ({ items }) => items)),
      ...own
    ])
    return Record.fromEntries(
      Array.flatMap(places, (to) =>
        Option.match(names.known(to), {
          onNone: () => [],
          onSome: ({ shape: _, ...known }): ReadonlyArray<readonly [string, Known]> => [[to, known]]
        })
      )
    )
  }

  const pageOf = (module: Module, entries: ReadonlyArray<Entry>): ModulePage => {
    const all = Array.map(entries, (entry) => exportOf(entry))
    const headings = ordered(
      module.name,
      Array.map(all, ({ group }) => group)
    )
    const exports = Array.flatMap(headings, (heading) => Array.filter(all, ({ group }) => group === heading))
    const docs = documentOf(module.comment.text, find(module))
    return {
      entry: module.entry,
      name: module.name,
      from: module.from,
      since: Option.getOrElse(module.comment.since, () => "0.0.0"),
      source: module.file,
      says: firstSentence(docs),
      docs,
      examples: examplesOf(module.comment.examples),
      exports,
      fences: fencesIn([docs, ...Array.map(exports, ({ docs: own }) => own)]),
      names: namesOf(
        exports,
        Array.flatMap(exports, ({ kind, name }) =>
          kind === "service" || kind === "error" ? [placeOf(module, name)] : []
        )
      ),
      around
    }
  }

  return { pageOf, exportOf, fencesIn, namesOf }
}
export type Pages = ReturnType<typeof makePages>

/** Every entry point with its modules, and what each is in a sentence. */
export const indexOf = (options: {
  readonly version: string
  readonly comfys: ReadonlyArray<string>
  readonly entryPoints: ReadonlyArray<EntryPoint>
  readonly find: (module: Module) => Find
}): Index => ({
  version: options.version,
  comfys: options.comfys,
  entries: Array.map(options.entryPoints, ({ comment, from, id, modules }) => ({
    id,
    from,
    says: firstSentence(documentOf(comment.text, () => Option.none())),
    modules: Array.map(modules, (module) => ({
      name: module.name,
      says: firstSentence(documentOf(module.comment.text, options.find(module))),
      exports: module.exports.length,
      since: Option.getOrElse(module.comment.since, () => "0.0.0")
    }))
  }))
})
