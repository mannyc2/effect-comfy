/**
 * What this repo's own files export. An export is a function when its file
 * declares it with `function`, types it as one, writes it out as an arrow, or
 * builds it with `Effect.fn` or a call of Effect's that gives back a function
 * (`Schema.decodeUnknownResult(schema)`).
 *
 * The file is the one an import names by its path, a namespace that a barrel
 * imported by its path exports, or one that a workspace package's entry point
 * exports (`import { Template } from "effect-comfy/workflow"`). A name is
 * followed through `export { ... }` lists, with or without `from`, and
 * `export * from`. A file that is not there tells nothing. `sources.ts` says
 * how one is read.
 */
import { Array, Option, Predicate, Record, Result, Schema, String } from "effect"
import { type EffectName, type Import, isEffect } from "./bindings.ts"
import { givesFunction, signaturesOfType } from "./declarations.ts"
import { effectSignatures, isListed, makesFunction } from "./effect-modules.ts"
import { dirname, entriesIn, join, repoRoot, resolve, textOf } from "./files.ts"
import {
  type SourceDeclaration,
  type SourceImports,
  type SourceModule,
  callOf,
  exportedDeclarationOf,
  isFunctionExpression,
  sourceModuleOf
} from "./sources.ts"

/** An export's declaration, with the imports of the file that holds it. */
export type Exported = readonly [declaration: SourceDeclaration, imports: SourceImports]

/** The file that an import path of `file` names, when it is one of this repo's, `./Template.ts`. */
const pathOf = (from: string, file: string): Option.Option<string> =>
  String.startsWith(from, ".") && String.endsWith(from, ".ts")
    ? Option.some(resolve(dirname(file), from))
    : Option.none()

/**
 * A workspace package's `package.json`: its name, and the barrel of each
 * entry point under the `@effect-comfy/source` condition.
 */
const manifestOf = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      name: Schema.String,
      exports: Schema.Record(
        Schema.String,
        Schema.Union([Schema.String, Schema.Struct({ "@effect-comfy/source": Schema.optional(Schema.String) })])
      )
    })
  )
)

/** The namespaces a barrel exports, by name: `export * as Template from "./Template.ts"`. */
const namespacesOf = (barrel: string): ReadonlyMap<string, string> =>
  new Map(
    Array.map(
      Array.fromIterable(
        String.matchAll(
          Option.getOrElse(textOf(barrel), () => ""),
          /^export \* as (\w+) from "(\.\/[^"]+)"/gm
        )
      ),
      (match) => [match[1] ?? "", resolve(dirname(barrel), match[2] ?? "")] as const
    )
  )

const packagesDir = resolve(repoRoot, "packages")

/**
 * The namespaces each entry point of a workspace package exports, by import
 * path: `export * as Template from "./Template.ts"` in
 * `packages/effect-comfy/src/workflow/index.ts` maps `effect-comfy/workflow`
 * and `Template` to that file.
 */
const barrels: ReadonlyMap<string, ReadonlyMap<string, string>> = new Map(
  Array.flatMap(entriesIn(packagesDir), (folder) =>
    Option.match(
      Option.flatMap(textOf(join(packagesDir, folder, "package.json")), (text) => manifestOf(text)),
      {
        onNone: () => [],
        onSome: ({ name, exports }) =>
          Array.filterMap(Record.toEntries(exports), ([subpath, target]) =>
            Predicate.isString(target) || target["@effect-comfy/source"] === undefined
              ? Result.failVoid
              : Result.succeed([
                  subpath === "." ? name : `${name}${String.slice(subpath, 1)}`,
                  namespacesOf(join(packagesDir, folder, target["@effect-comfy/source"]))
                ] as const)
          )
      }
    )
  )
)

/** The Effect name that `callee`, a chain of names in a file that imports `imports`, reads. */
const effectNameIn = (
  imports: SourceImports,
  [head = "", ...members]: ReadonlyArray<string>
): Option.Option<EffectName> =>
  Option.map(
    Option.filter(Option.fromUndefinedOr(imports.get(head)), ([from]) => isEffect(from)),
    ([from, name]) => [from, name === "*" ? members : [name, ...members]] as const
  )

/**
 * Whether a call gives back a function: `Schema.decodeUnknownResult(schema)`,
 * as its overloads declare, or `Function.dual(2, f)`.
 */
const callGivesFunction = (name: EffectName, argumentCount: number): boolean =>
  isListed(makesFunction, name) ||
  Option.exists(effectSignatures(name), (signatures) => givesFunction(signatures, argumentCount))

export const declaresFunction = ([declaration, imports]: Exported): boolean =>
  declaration.isFunctionDeclaration ||
  Array.isReadonlyArrayNonEmpty(signaturesOfType(declaration.type)) ||
  isFunctionExpression(declaration.init) ||
  /^Effect\.fn(?:Untraced)?\(/u.test(declaration.init) ||
  Option.exists(callOf(declaration.init), ([callee, argumentCount]) =>
    Option.exists(effectNameIn(imports, callee), (name) => callGivesFunction(name, argumentCount))
  )

/** What a module of this repo's declares when its file is missing: nothing. */
const emptySource: SourceModule = { declarations: new Map(), exports: new Map(), reexports: [], imports: new Map() }

/** What the imports of the linted file `filename` name among this repo's files, each read once per linted file. */
export const repoModulesFor = (filename: string) => {
  const sources = new Map<string, SourceModule>()
  const sourceAt = (file: string): SourceModule => {
    const found =
      sources.get(file) ??
      Option.match(textOf(file), { onNone: () => emptySource, onSome: (text) => sourceModuleOf(text) })
    sources.set(file, found)
    return found
  }

  const namespacesByBarrel = new Map<string, ReadonlyMap<string, string>>()
  const namespacesAt = (barrel: string): ReadonlyMap<string, string> => {
    const found = namespacesByBarrel.get(barrel) ?? namespacesOf(barrel)
    namespacesByBarrel.set(barrel, found)
    return found
  }

  const exportedAt = (file: string, name: string): Option.Option<Exported> =>
    Option.map(
      exportedDeclarationOf(
        (at) => sourceAt(at),
        (from, at) => pathOf(from, at),
        file,
        name
      ),
      ([declaration, at]) => [declaration, sourceAt(at).imports] as const
    )

  /** What an import of one name names, `import { isRunnable } from "./Template.ts"`. */
  const exportOf = ({ from, name }: Import): Option.Option<Exported> =>
    name === "*" ? Option.none() : Option.flatMap(pathOf(from, filename), (file) => exportedAt(file, name))

  /**
   * The file of this repo's module that `imported` names as a namespace:
   * `import * as Template from "./Template.ts"`, `import { Template } from
   * "../src/index.ts"` through a barrel, or `import { Template } from
   * "effect-comfy/workflow"` through one of the package's entry points.
   */
  const namespaceFileOf = ({ from, name }: Import): Option.Option<string> =>
    Option.match(pathOf(from, filename), {
      onNone: () => Option.fromUndefinedOr(barrels.get(from)?.get(name)),
      onSome: (file) => (name === "*" ? Option.some(file) : Option.fromUndefinedOr(namespacesAt(file).get(name)))
    })

  /** What `name` names in the namespace that `imported` names, `Template.isRunnable`. */
  const exportIn = (imported: Import, name: string): Option.Option<Exported> =>
    Option.flatMap(namespaceFileOf(imported), (file) => exportedAt(file, name))

  return { exportOf, exportIn, isNamespace: (imported: Import) => Option.isSome(namespaceFileOf(imported)) }
}
