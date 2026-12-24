/**
 * What effect exports: each entry point's values, and the signatures its
 * published `.d.ts` files declare. The values tell a function from a schema or
 * a tag; the signatures tell whether a call gives back a function, as a dual
 * called data-last (`String.split(",")`, `Array.map(f)`) and a curried function
 * (`String.replace(a, b)`, `Schema.decodeUnknownSync(s)`) do.
 */
import { Array, Match, Option, Predicate, Record, String } from "effect"
import { type EffectName, type Import, qualifiedName } from "./bindings.ts"
import { type Declaration, type Module, type Signature, moduleOf } from "./declarations.ts"
import { dirname, fileExists, join, repoRoot, resolve, textOf } from "./files.ts"
import { property } from "./nodes.ts"

// Effect's entry points this repo imports from, read to tell its functions from its values.
const entryPoints: Readonly<Record<string, unknown>> = {
  effect: await import("effect"),
  "effect/ai": await import("effect/ai"),
  "effect/cli": await import("effect/cli"),
  "effect/crypto": await import("effect/crypto"),
  "effect/encoding": await import("effect/encoding"),
  "effect/http": await import("effect/http"),
  "effect/process": await import("effect/process"),
  "effect/rpc": await import("effect/rpc"),
  "effect/socket": await import("effect/socket"),
  "effect/testing": await import("effect/testing")
}

/**
 * The module of Effect's an import path names: an entry point, `effect` or
 * `effect/http`, or one of an entry point's modules, `effect/String` or
 * `effect/http/HttpServerRequest`.
 */
const moduleNamed = (from: string): unknown =>
  Option.getOrUndefined(
    Option.match(String.match(from, /^(effect(?:\/[a-z]+)?)\/([A-Z]\w*)$/u), {
      onNone: () => Record.get(entryPoints, from),
      onSome: ([, entry = "", module = ""]) =>
        Option.map(Record.get(entryPoints, entry), (exported) => property(exported, module))
    })
  )

/** The value of an export of Effect's: `Effect` for `import { Effect } from "effect"`, `Effect` for `import * as Effect from "effect/Effect"`. */
export const effectExport = (imported: Import): unknown => {
  const module = moduleNamed(imported.from)
  return imported.name === "*" ? module : property(module, imported.name)
}

/** Names of Effect functions, by module. */
type Listed = Readonly<Record<string, RegExp>>

/** `Effect.fn`, whose call with a name gives back a function that takes the body. */
export const effectFn: Listed = { Effect: /^(?:fn|fnUntraced)$/u }

/**
 * The Effect functions a `const` can be built with that give back a function,
 * though their types name what they give (`fn.Traced`), so their overloads
 * cannot tell.
 */
export const makesFunction: Listed = { ...effectFn, Function: /^dual$/u }

/** Whether `name` is one of the functions in `listed`: `Effect.fn`, or `fn` imported from `effect/Effect`. */
export const isListed = (listed: Listed, name: EffectName): boolean => {
  const [module = "", exported = ""] = Array.takeRight(qualifiedName(name), 2)
  return Option.exists(Record.get(listed, module), (pattern) => pattern.test(exported))
}

const effectDist = resolve(repoRoot, "node_modules/effect/dist")

/**
 * The `.d.ts` file of what an import from effect names, as its `exports` map
 * them: `effect/http` is `http/index.d.ts`, `effect/String` is `String.d.ts`.
 */
const fileOf = (from: string): Option.Option<string> => {
  const subpath = from === "effect" ? "" : String.slice(from, "effect/".length)
  return Array.findFirst([join(effectDist, subpath, "index.d.ts"), join(effectDist, `${subpath}.d.ts`)], (file) =>
    fileExists(file)
  )
}

// Each `.d.ts` file's declarations, read once for every file a lint run checks: `Effect.d.ts` alone is 900 KB.
const modules = new Map<string, Module>()

const moduleAt = (file: string): Module => {
  const module =
    modules.get(file) ??
    Option.match(textOf(file), {
      onNone: () => ({ declarations: new Map(), reexports: [] }),
      onSome: (text) => moduleOf(text)
    })
  modules.set(file, module)
  return module
}

/**
 * What `path` names in the module of `file`: `["String", "split"]` in
 * effect's `index.d.ts` is the function `split` in `String.d.ts`, and
 * `["String"]` the namespace. Namespaces and aliases are followed to the file
 * that declares it, visiting each file and path at most once and a few files
 * deep at most. A `const` or a function is found; a `let`, a `var` or a
 * class, which the reader does not read, is not.
 */
const declarationAt = (file: string, path: ReadonlyArray<string>): Option.Option<Declaration> => {
  const visited = new Set<string>()
  const walk = (at: string, current: ReadonlyArray<string>, hops: number): Option.Option<Declaration> => {
    const [name, ...rest] = current
    const key = `${at}\0${Array.join(current, "\0")}`
    if (name === undefined || hops > 8 || visited.has(key)) {
      return Option.none()
    }
    visited.add(key)
    const module = moduleAt(at)
    // The file's imports spell the `.d.ts` file of a module as its source, `./Parser.ts`.
    const pathOf = (from: string) => (from === "" ? at : resolve(dirname(at), String.replace(from, /\.ts$/u, ".d.ts")))
    return Option.match(Option.fromUndefinedOr(module.declarations.get(name)), {
      onNone: () => Option.firstSomeOf(Array.map(module.reexports, (from) => walk(pathOf(from), current, hops + 1))),
      onSome: (declaration) =>
        Match.valueTags(declaration, {
          Function: () => (Array.isReadonlyArrayEmpty(rest) ? Option.some(declaration) : Option.none()),
          Namespace: ({ from }) =>
            Array.isReadonlyArrayEmpty(rest) ? Option.some(declaration) : walk(pathOf(from), rest, hops + 1),
          Alias: (alias) => walk(pathOf(alias.from), [...alias.path, ...rest], hops + 1)
        })
    })
  }
  return walk(file, path, 0)
}

/** Whether effect declares what an import names as a `const`, a function or a namespace. */
export const isDeclared = ({ from, name }: Import): boolean =>
  Option.exists(fileOf(from), (file) => Option.isSome(declarationAt(file, [name])))

/**
 * The signatures of the function `name` names, `String.split`; an empty list
 * when it is not a function, and none when effect has no such module.
 */
export const effectSignatures = ([from, path]: EffectName): Option.Option<ReadonlyArray<Signature>> =>
  Option.map(fileOf(from), (file) =>
    Option.match(declarationAt(file, path), {
      onNone: () => [],
      onSome: (declaration) => (Predicate.isTagged(declaration, "Function") ? declaration.signatures : [])
    })
  )
