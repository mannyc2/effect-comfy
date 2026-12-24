/**
 * What the names in a linted file refer to, from its scopes and imports: where
 * each is declared, what it is imported as, and which name of Effect's a chain
 * of members reads.
 */
import { Array, Effect, Option, String } from "effect"
import { type Definition, type ESTree, RuleContext, Scope, type Variable } from "effect-oxlint"
import { type Identifier, chainOf } from "./nodes.ts"

export interface Import {
  readonly from: string
  // The exported name, `*` for a namespace.
  readonly name: string
}

export type EffectName = readonly [from: string, path: ReadonlyArray<string>]

export const isEffect = (from: string): boolean => from === "effect" || String.startsWith(from, "effect/")

/**
 * The full name of an `EffectName`, from the import path after `effect`:
 * `["http", "HttpServerRequest", "ParsedSearchParams"]` whether it is read from
 * `effect/http` or `effect/http/HttpServerRequest`, `["Effect", "fn"]` whether
 * from `effect` or `effect/Effect`.
 */
export const qualifiedName = ([from, path]: EffectName): ReadonlyArray<string> => [
  ...Array.drop(String.split(from, "/"), 1),
  ...path
]

/** Whether `definition` is a `const`'s. */
export const isConst = ({ parent, type }: Definition): boolean =>
  type === "Variable" && parent?.type === "VariableDeclaration" && parent.kind === "const"

/** The value a variable is declared with, `f` for `const g = f`. */
export const initOf = ({ node, type }: Definition): Option.Option<ESTree.Expression> =>
  type === "Variable" && node.type === "VariableDeclarator" ? Option.fromNullishOr(node.init) : Option.none()

const importedAs = ({ node, parent, type }: Definition): Option.Option<Import> =>
  type === "ImportBinding" && parent?.type === "ImportDeclaration"
    ? Option.some({
        from: parent.source.value,
        name:
          node.type === "ImportNamespaceSpecifier"
            ? "*"
            : node.type === "ImportSpecifier" && node.imported.type === "Identifier"
              ? node.imported.name
              : "default"
      })
    : Option.none()

// oxlint marks a type's definition `Type`, which `DefinitionType` does not list.
const isTypeDefinition = ({ type }: { readonly type: string }): boolean => type === "Type"

// A type and a value can share a name, `type Place = ...` then `const Place =
// Data.taggedEnum<Place>()`, in either order: the value is what code calls.
const valueDefinitionOf = (variable: Variable): Option.Option<Definition> =>
  Option.orElse(
    Array.findFirst(variable.defs, (definition) => !isTypeDefinition(definition)),
    () => Array.head(variable.defs)
  )

export const bindings = Effect.gen(function* () {
  const { sourceCode } = yield* RuleContext

  const variableOf = (id: Identifier): Option.Option<Variable> => Scope.findVariableUp(sourceCode.getScope(id), id.name)

  const definitionOf = (id: Identifier): Option.Option<Definition> =>
    Option.flatMap(variableOf(id), (variable) => valueDefinitionOf(variable))

  const importOf = (id: Identifier): Option.Option<Import> =>
    Option.flatMap(definitionOf(id), (definition) => importedAs(definition))

  /**
   * Whether `id` names what no code can change: a `const`, a parameter never
   * assigned, or an import that `isConstant` says its module cannot change.
   * An import is a live binding of the export, which its module may assign.
   */
  const isUnchanging = (id: Identifier, isConstant: (imported: Import) => boolean): boolean =>
    Option.exists(variableOf(id), (variable) =>
      Option.exists(
        valueDefinitionOf(variable),
        (definition) =>
          isConst(definition) ||
          (definition.type === "Parameter" && !Scope.isWritten(variable)) ||
          Option.exists(importedAs(definition), (imported) => isConstant(imported))
      )
    )

  /**
   * What `node`, a name or a chain of members, reads from effect: the module
   * it is imported from and the names that lead to it there. `String.split`
   * with `import { String } from "effect"` is `effect` and `["String",
   * "split"]`; `R.ParsedSearchParams` with `import * as R from
   * "effect/http/HttpServerRequest"` is that module and `["ParsedSearchParams"]`.
   */
  const effectNameOf = (node: ESTree.Node): Option.Option<EffectName> =>
    Option.flatMap(chainOf(node, []), ([root, members]) =>
      Option.map(
        Option.filter(importOf(root), (imported) => isEffect(imported.from)),
        ({ from, name }) => [from, name === "*" ? members : [name, ...members]] as const
      )
    )

  return { definitionOf, importOf, isUnchanging, effectNameOf }
})
