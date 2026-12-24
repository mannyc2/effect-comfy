/**
 * Reads the top-level declarations, exports and imports of one of this repo's
 * own `.ts` files, for the `no-point-free` rule, which asks whether a
 * name a file imports from another is a function, or a value built by
 * `Schema.TaggedUnion` and the like. `export default` is not read.
 */
import { Array, Option, Record } from "effect"
import type { Argument, Expression, Super, TSType } from "oxc-parser"
import { type Links, type Source, declaredIn, linksOf, statementsOf } from "./syntax.ts"

/** A top-level `const` or function of a file, exported or not. */
export interface SourceDeclaration {
  readonly name: string
  /** Declared with `function`, so a function whatever its body. */
  readonly isFunctionDeclaration: boolean
  /** The type a const is declared with. */
  readonly type: Option.Option<TSType>
  /** The value of a const, without a cast around it. */
  readonly init: Option.Option<Expression>
}

/** What one of this repo's files declares, exports and imports. */
export interface SourceModule extends Links {
  /** Its top-level `const`s and functions, exported or not, by name. */
  readonly declarations: ReadonlyMap<string, SourceDeclaration>
}

const uncast = (node: Expression): Expression =>
  node.type === "TSAsExpression" || node.type === "TSSatisfiesExpression" || node.type === "TSNonNullExpression"
    ? uncast(node.expression)
    : node

export const sourceModuleOf = (text: string): SourceModule => {
  // What a type-only import names is no value.
  const statements = Array.filter(
    statementsOf(text, "ts"),
    (statement) => !(statement.type === "ImportDeclaration" && statement.importKind === "type")
  )
  const declared = declaredIn(statements)
  const links = linksOf(statements)
  return {
    ...links,
    declarations: new Map(
      Array.map(declared, ({ name, node }) => {
        const isConst = node.type === "VariableDeclarator"
        return [
          name,
          {
            name,
            isFunctionDeclaration: !isConst,
            type: isConst ? Option.fromNullishOr(node.id.typeAnnotation?.typeAnnotation) : Option.none(),
            init: isConst ? Option.map(Option.fromNullishOr(node.init), (init) => uncast(init)) : Option.none()
          }
        ] as const
      })
    ),
    exports: new Map([
      ...Array.map(
        Array.filter(declared, ({ isExported }) => isExported),
        ({ name }): readonly [string, Source] => [name, ["", name]]
      ),
      ...links.exports
    ])
  }
}

/**
 * The declaration that `name`, an export of the module at `file`, names, and
 * the file that holds it: followed through `export { … }` lists, with or
 * without `from`, the imports a list passes on, and `export * from`, visiting
 * each module and name at most once and a few modules deep at most. `sourceAt`
 * reads a module, and `pathOf` gives the file an import path names from
 * `file`, if it is one of this repo's.
 */
export const exportedDeclarationOf = (
  sourceAt: (file: string) => SourceModule,
  pathOf: (from: string, file: string) => Option.Option<string>,
  file: string,
  name: string
): Option.Option<readonly [declaration: SourceDeclaration, file: string]> => {
  const visited = new Set<string>()
  const walk = (
    at: string,
    exported: string,
    hops: number
  ): Option.Option<readonly [declaration: SourceDeclaration, file: string]> => {
    const key = `${at}\0${exported}`
    if (hops > 8 || visited.has(key)) {
      return Option.none()
    }
    visited.add(key)
    const module = sourceAt(at)
    const exportedBy = (from: string, target: string) =>
      Option.flatMap(pathOf(from, at), (path) => walk(path, target, hops + 1))
    return Option.match(Option.fromUndefinedOr(module.exports.get(exported)), {
      onNone: () => Array.findFirst(module.reexports, (from) => exportedBy(from, exported)),
      onSome: ([from, local]) =>
        from !== ""
          ? exportedBy(from, local)
          : Option.orElse(
              Option.map(
                Option.fromUndefinedOr(module.declarations.get(local)),
                (declaration) => [declaration, at] as const
              ),
              // A name the file imports and passes on: `import { a } from "./a.ts"`, then `export { a }`.
              () =>
                Option.flatMap(Option.fromUndefinedOr(module.imports.get(local)), ([importedFrom, imported]) =>
                  imported === "*" ? Option.none() : exportedBy(importedFrom, imported)
                )
            )
    })
  }
  return walk(file, name, 0)
}

/** Whether `init`, a const's value, writes out a function: an arrow or a `function` expression. */
export const isFunctionExpression = (init: Expression): boolean =>
  init.type === "ArrowFunctionExpression" || init.type === "FunctionExpression"

/** The names a chain of members reads, `["Schema", "is"]` for `Schema.is`. */
const namesOf = (node: Expression | Super): Option.Option<ReadonlyArray<string>> =>
  node.type === "Identifier"
    ? Option.some([node.name])
    : node.type === "MemberExpression" && !node.computed
      ? Option.map(namesOf(node.object), (names) => [...names, node.property.name])
      : Option.none()

/**
 * The callee and the number of arguments of `init` when it is a call of a name
 * or a chain of members: `Schema.decodeUnknownResult(schema)`, not
 * `f(a).pipe(g)`, nor one with a spread argument, whose count is unknown.
 */
export const callOf = (
  init: Argument
): Option.Option<readonly [callee: ReadonlyArray<string>, argumentCount: number]> =>
  init.type === "CallExpression" && !Array.some(init.arguments, (argument) => argument.type === "SpreadElement")
    ? Option.map(namesOf(init.callee), (callee) => [callee, init.arguments.length] as const)
    : Option.none()

/** What a value built by `Schema.TaggedUnion` or `Data.taggedEnum` is, which says which of its members are functions. */
export type Tagged = "TaggedUnion" | "TaggedEnum"

/**
 * The Effect functions, by their module and name, that build a `Tagged` value.
 * `Schema.toTaggedUnion(tag)` makes one too, as the last step of a pipe.
 */
export const makesTagged: Readonly<Record<string, Tagged>> = {
  "Schema.TaggedUnion": "TaggedUnion",
  "Data.taggedEnum": "TaggedEnum"
}

/** What `node` calls, `Schema.TaggedUnion`. */
const makerOf = (node: Argument): Option.Option<string> =>
  Option.map(callOf(node), ([callee]) => Array.join(callee, "."))

const isPipe = (callee: Expression): boolean =>
  callee.type === "Identifier"
    ? callee.name === "pipe"
    : callee.type === "MemberExpression" && !callee.computed && callee.property.name === "pipe"

/**
 * The `Tagged` value an exported const of one of this repo's files builds,
 * written as the repo writes one: `Schema.TaggedUnion({...})`,
 * `Data.taggedEnum<A>()`, or a pipe whose last step is `Schema.toTaggedUnion(tag)`,
 * `x.pipe(...)` or `pipe(x, ...)`.
 */
export const taggedOfInit = (init: Expression): Option.Option<Tagged> => {
  if (init.type !== "CallExpression") {
    return Option.none()
  }
  return isPipe(init.callee)
    ? Option.as(
        Option.filter(
          Option.flatMap(Array.last(init.arguments), (step) => makerOf(step)),
          (maker) => maker === "Schema.toTaggedUnion"
        ),
        "TaggedUnion" as const
      )
    : Option.flatMap(makerOf(init), (maker) => Record.get(makesTagged, maker))
}
