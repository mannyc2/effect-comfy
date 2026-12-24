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
import type { Argument, Expression } from "oxc-parser"
import { type EffectName, type Import, isEffect } from "./bindings.ts"
import { givesFunction, signaturesOfType } from "./declarations.ts"
import { effectFn, effectSignatures, isListed, makesFunction } from "./effect-modules.ts"
import { dirname, entriesIn, join, repoRoot, resolve, textOf } from "./files.ts"
import {
  type SourceDeclaration,
  type SourceModule,
  callOf,
  exportedDeclarationOf,
  isFunctionExpression,
  sourceModuleOf
} from "./sources.ts"
import type { Links } from "./syntax.ts"

/** An export's declaration, with the imports of the file that holds it. */
export type Exported = readonly [declaration: SourceDeclaration, imports: Links["imports"]]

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

const packagesDir = resolve(repoRoot, "packages")

/**
 * The barrel of each entry point of a workspace package, by import path:
 * `packages/effect-comfy/src/workflow/index.ts` for `effect-comfy/workflow`.
 */
const barrels: ReadonlyMap<string, string> = new Map(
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
                  join(packagesDir, folder, target["@effect-comfy/source"])
                ] as const)
          )
      }
    )
  )
)

/** The Effect function that `node` calls, in a file that imports `imports`, and with how many arguments. */
const effectCallOf = (
  node: Argument,
  imports: Links["imports"]
): Option.Option<readonly [name: EffectName, argumentCount: number]> =>
  Option.flatMap(callOf(node), ([[head = "", ...members], argumentCount]) =>
    Option.map(
      Option.filter(Option.fromUndefinedOr(imports.get(head)), ([from]) => isEffect(from)),
      ([from, name]) => [[from, name === "*" ? members : [name, ...members]], argumentCount] as const
    )
  )

/**
 * Whether `init` is a call that gives back a function: `Effect.fn("name")(function* () {})`,
 * `Function.dual(2, f)`, or, as its overloads declare, `Schema.decodeUnknownResult(schema)`.
 */
const callGivesFunction = (init: Expression, imports: Links["imports"]): boolean =>
  (init.type === "CallExpression" &&
    Option.exists(effectCallOf(init.callee, imports), ([name]) => isListed(effectFn, name))) ||
  Option.exists(
    effectCallOf(init, imports),
    ([name, argumentCount]) =>
      isListed(makesFunction, name) ||
      Option.exists(effectSignatures(name), (signatures) => givesFunction(signatures, argumentCount))
  )

export const declaresFunction = ([{ init, isFunctionDeclaration, type }, imports]: Exported): boolean =>
  isFunctionDeclaration ||
  Option.exists(type, (declared) => Array.isReadonlyArrayNonEmpty(signaturesOfType(declared))) ||
  Option.exists(init, (value) => isFunctionExpression(value) || callGivesFunction(value, imports))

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
    name === "*"
      ? pathOf(from, filename)
      : Option.flatMap(
          Option.orElse(pathOf(from, filename), () => Option.fromUndefinedOr(barrels.get(from))),
          (barrel) =>
            // `export * as Template from "./Template.ts"`
            Option.flatMap(Option.fromUndefinedOr(sourceAt(barrel).exports.get(name)), ([target, exported]) =>
              exported === "*" ? pathOf(target, barrel) : Option.none()
            )
        )

  /** What `name` names in the namespace that `imported` names, `Template.isRunnable`. */
  const exportIn = (imported: Import, name: string): Option.Option<Exported> =>
    Option.flatMap(namespaceFileOf(imported), (file) => exportedAt(file, name))

  return { exportOf, exportIn, isNamespace: (imported: Import) => Option.isSome(namespaceFileOf(imported)) }
}
