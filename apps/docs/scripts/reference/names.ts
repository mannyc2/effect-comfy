/** Where a name leads: to its place in this reference, or in Effect's documentation. */
import {
  Array,
  Context,
  Effect,
  FileSystem,
  Layer,
  Option,
  Order,
  type PlatformError,
  Record,
  Result,
  String
} from "effect"
import type { Node } from "typescript/unstable/ast"
import {
  isModuleDeclaration,
  isSourceFile,
  isVariableDeclaration,
  isVariableStatement
} from "typescript/unstable/ast/is"
import type { Symbol } from "typescript/unstable/async"
import type { Known } from "../../src/reference/Data.ts"
import { readComment } from "./comments.ts"
import { Compiler, type CompilerError, declarationKey } from "./compiler.ts"
import { brief, documentOf, firstSentence } from "./docs.ts"
import type { Entry, Exported, Module } from "./library.ts"

/** The address of a module, or of an export in it, on this site. */
export const placeOf = ({ entry, name }: Pick<Module, "entry" | "name">, exported?: string): string =>
  `/reference/${entry}/${name}${exported === undefined ? "" : `#${exported}`}`

export class Names extends Context.Service<
  Names,
  {
    /** Where each of these names in the source leads. */
    readonly ofNodes: (nodes: ReadonlyArray<Node>) => Effect.Effect<ReadonlyArray<Option.Option<string>>, CompilerError>
    readonly ofSymbol: (symbol: Symbol) => Effect.Effect<Option.Option<string>, CompilerError>
    /** Where a mention of this export leads: to the first module that has it, when another passes it on. */
    readonly originOf: (module: Module, exported: Exported) => string
    /** Where a name in a comment of this module leads. */
    readonly inComment: (module: Module) => (code: string) => Option.Option<string>
    /** Where a name of Effect's leads: `DateTime.Utc`. */
    readonly ofEffect: (code: string) => Effect.Effect<Option.Option<string>, PlatformError.PlatformError>
    /** What to call an export of this library away from its module: `ComfyClient`, `ComfyClient.layer`. */
    readonly titleOf: (to: string) => string
    /** What is known of a name of Effect's that one of these gave. */
    readonly effects: (to: string) => Option.Option<Known>
  }
>()("docs/Names") {}

const documentation = "https://effect.website/docs/v4/api"

const isEffects = (path: string) => /\/node_modules\/(?:effect|@effect|@?effect-diagram)\//.test(path)

/** The entry point, the module and the page of a declaration file of Effect's, or of effect-diagram's. */
const moduleOf = (path: string) =>
  String.includes(path, "effect-diagram/")
    ? Option.map(
        String.match(path, /@effect-diagram\/(\w+)\/.*?(\w+)\.d\.ts$/),
        ([, name = "", module = ""]) => ({
          // The file has another name than what it is exported as.
          module: module === "rasterizer" ? "Png" : module,
          from: `@effect-diagram/${name}`,
          page: "https://github.com/mannyc2/effect-diagram"
        })
      )
    : Option.flatMap(
        String.match(path, /\/node_modules\/(?:@effect\/)?([\w-]+)\/dist\/((?:[\w-]+\/)*)(\w+)\.d\.ts$/),
        ([, name = "", folder = "", module = ""]) =>
          // What is internal has no page.
          isEffects(path) && !String.includes(folder, "internal")
            ? Option.some({
                module,
                from: `${name === "effect" ? "effect" : `@effect/${name}`}${folder === "" ? "" : `/${String.slice(folder, 0, -1)}`}`,
                page: `${documentation}/${name}/${folder}${module}`
              })
            : Option.none()
      )

const knownOf = (options: {
  readonly name: string
  readonly module: string
  readonly from: string
  readonly comment: string
}): Known => ({
  name: options.name === options.module ? options.name : `${options.module}.${options.name}`,
  from: options.from,
  says: brief(firstSentence(documentOf(readComment(options.comment).text, () => Option.none())))
})

const outermost = (node: Node): Node =>
  node.parent === undefined || isSourceFile(node.parent) ? node : outermost(node.parent)

const declared =
  /^(?:export |declare |default |abstract )*(?:const |let |function |class |interface |type |namespace )?([\w$]+)/

const nameIn = (statement: Node, inner: Node): Option.Option<string> =>
  Option.flatMapNullishOr(
    String.match(
      (isVariableStatement(statement) && isVariableDeclaration(inner) ? inner : statement).getText(),
      declared
    ),
    ([, name]) => name
  )

/** What the comments write in code, such as `Effect.retry`. */
const written = (entries: ReadonlyArray<Entry>) => {
  const modules = Array.flatMap(entries, (entry) => entry.modules)
  const comments = Array.map(
    [
      ...Array.map(entries, ({ comment }) => comment),
      ...Array.map(modules, ({ comment }) => comment),
      ...Array.flatMap(modules, ({ exports }) => Array.map(exports, ({ comment }) => comment))
    ],
    ({ text }) => text
  )
  return Array.dedupe(
    Array.flatMap(comments, (text) =>
      Array.map(Array.fromIterable(String.matchAll(text, /`([\w$]+(?:\.[\w$]+)*)`/g)), ([, code = ""]) => code)
    )
  )
}

/**
 * What a comment means by these alone is seldom the export that is called so:
 * they are types of ComfyUI's, or parts of what it is about.
 */
const seldomNames = new Set(["Boolean", "Config", "Files", "Head", "Inputs", "Number", "Reroute", "String"])

/** The names of this library that a comment can write by themselves. */
const glossaryOf = (entries: ReadonlyArray<Entry>) => {
  const modules = Array.flatMap(entries, (entry) => entry.modules)
  const all = Array.flatMap(modules, (module) =>
    Array.map(module.exports, ({ name }) => ({ name, module: module.name, to: placeOf(module, name) }))
  )
  const byName = Array.groupBy(all, ({ name }) => name)
  return {
    modules: new Map(Array.map(modules, (module) => [module.name, placeOf(module)])),
    qualified: new Map(Array.map(all, ({ module, name, to }) => [`${module}.${name}`, to])),
    // A word such as `status` is more often a field than the one function of that name.
    alone: new Map(
      Array.filterMap(Record.toEntries(byName), ([name, [first, ...others]]) =>
        others.length === 0 && /[A-Z]/.test(name) ? Result.succeed([name, first.to] as const) : Result.failVoid
      )
    )
  }
}

export const layer = (entries: ReadonlyArray<Entry>) =>
  Layer.effect(
    Names,
    Effect.gen(function* () {
      const compiler = yield* Compiler
      const fs = yield* FileSystem.FileSystem
      const effects = new Map<string, Known>()

      // A name that two modules export leads to the first.
      const own = new Map(
        Array.flatMap(Array.reverse(Array.flatMap(entries, ({ modules }) => modules)), (module) =>
          Array.flatMap(module.exports, ({ keys, name }) =>
            Array.map(keys, (key) => [key, placeOf(module, name)] as const)
          )
        )
      )

      const ofEffect = Effect.fnUntraced(function* (symbol: Symbol) {
        // A type and a namespace can share a name. The type's comment says what it is.
        const nodes = Array.sortWith(
          yield* compiler.declarations(symbol),
          (node) => isModuleDeclaration(node),
          Order.Boolean
        )
        return Option.gen(function* () {
          // A module by itself has no name to lead to.
          const node = yield* Array.findFirst(nodes, (each) => !isSourceFile(each))
          const { from, module, page } = yield* moduleOf(node.getSourceFile().fileName)
          const name = yield* nameIn(outermost(node), node)
          const comment = Option.firstSomeOf(Array.map(nodes, (each) => Array.last(outermost(each).jsDoc ?? [])))
          const to = `${page}#${name}`
          effects.set(
            to,
            knownOf({
              name,
              module,
              from,
              comment: Option.getOrElse(
                Option.map(comment, (each) => each.getText()),
                () => ""
              )
            })
          )
          return to
        })
      })

      const seen = new Map<string, Option.Option<string>>()
      const ofSymbol = Effect.fnUntraced(function* (symbol: Symbol) {
        const keys = Array.map(symbol.declarations, (handle) => declarationKey(handle))
        const mine = Array.findFirst(keys, (key) => Option.fromNullishOr(own.get(key)))
        const [first] = keys
        if (Option.isSome(mine) || first === undefined || !isEffects(first)) {
          return mine
        }
        const place = seen.get(first) ?? (yield* ofEffect(symbol))
        seen.set(first, place)
        return place
      })

      // Effect's modules by name. Those in folders, such as `ai` and `cli`, can have the same one, which then tells nothing.
      const dist = yield* fs.realPath(`${import.meta.dirname}/../../node_modules/effect/dist`)
      const files = Array.filter(yield* fs.readDirectory(dist, { recursive: true }), (file) =>
        /^(?:(?!internal)[\w-]+\/)*[A-Z]\w+\.d\.ts$/.test(file)
      )
      const called = Array.groupBy(files, (file) => String.replace(file, /^.*\/|\.d\.ts$/g, ""))
      const effectModules = new Map(
        Array.flatMap(Record.toEntries(called), ([name, [first, ...others]]) => {
          const top = Array.findFirst([first, ...others], (file) => !String.includes(file, "/"))
          const only = Option.orElse(top, () => (others.length === 0 ? Option.some(first) : Option.none()))
          return Array.map(Option.toArray(only), (file) => [name, `${dist}/${file}`] as const)
        })
      )
      const texts = new Map<string, Option.Option<string>>()
      const inEffect = Effect.fnUntraced(function* (code: string) {
        const [module, name = module] = String.split(code, ".")
        const path = effectModules.get(module)
        const known = texts.get(code)
        if (known !== undefined || path === undefined) {
          return known ?? Option.none()
        }
        const found = String.match(
          yield* fs.readFileString(path),
          new RegExp(
            `(/\\*\\*(?:(?!\\*/)[\\s\\S])*\\*/\\s*)?export (?:declare )?(?:abstract )?(?:const|function|class|interface|type|namespace) ${String.replaceAll(name, "$", "\\$")}\\b`
          )
        )
        const place = Option.map(Option.all({ found, at: moduleOf(path) }), ({ at, found: [, comment = ""] }) => {
          const to = `${at.page}#${name}`
          effects.set(to, effects.get(to) ?? knownOf({ name, module, from: at.from, comment }))
          return to
        })
        texts.set(code, place)
        return place
      })
      const { alone, modules, qualified } = glossaryOf(entries)
      // A type or a service says enough by itself, when no other module has one of its name.
      const titles = new Map(
        Array.map(Array.fromIterable(qualified), ([title, to]) => {
          const name = String.replace(title, /^\w+\./, "")
          return [to, /^[A-Z]/.test(name) && alone.has(name) ? name : title]
        })
      )
      yield* Effect.forEach(written(entries), (code) => inEffect(code), { concurrency: 16 })

      return Names.of({
        ofSymbol,
        ofNodes: Effect.fnUntraced(function* (nodes) {
          return yield* Effect.forEach(
            yield* compiler.symbols(nodes),
            (symbol) => Option.match(symbol, { onNone: () => Effect.succeedNone, onSome: (each) => ofSymbol(each) }),
            { concurrency: 16 }
          )
        }),
        originOf: (module, { keys, name }) =>
          Option.getOrElse(
            Array.findFirst(keys, (key) => Option.fromNullishOr(own.get(key))),
            () => placeOf(module, name)
          ),
        inComment: (module) => {
          const here = new Map(Array.map(module.exports, ({ name }) => [name, placeOf(module, name)]))
          return (code) =>
            Option.firstSomeOf(
              Array.map(seldomNames.has(code) ? [here] : [here, qualified, alone, modules], (each) =>
                Option.fromNullishOr(each.get(code))
              )
            ).pipe(Option.orElse(() => (seldomNames.has(code) ? Option.none() : (texts.get(code) ?? Option.none()))))
        },
        ofEffect: (code) => inEffect(code),
        titleOf: (to) => titles.get(to) ?? to,
        effects: (to) => Option.fromNullishOr(effects.get(to))
      })
    })
  )
