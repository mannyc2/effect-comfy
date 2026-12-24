/**
 * Read a request's query with `UrlParams.getFirst` (or `getAll`), never
 * through `HttpServerRequest`'s `ParsedSearchParams` or `searchParamsFromURL`.
 * These give a repeated parameter as an array, so a read that expects a string
 * (`params.x === "true"`, `Predicate.isString(params.x)`) takes `?x=a&x=b` for
 * no `x` at all, where a server such as aiohttp reads the first value.
 * `UrlParams` makes every read pick which value it means. `schemaSearchParams`
 * is allowed: a schema that expects a string fails on an array rather than
 * reading it as absent.
 */
import { Array, Effect, Option } from "effect"
import { Diagnostic, type ESTree, Rule, RuleContext, Visitor } from "effect-oxlint"
import { type EffectName, bindings, qualifiedName } from "../bindings.ts"

const isQueryRecord = (name: string): boolean => Array.contains(["ParsedSearchParams", "searchParamsFromURL"], name)

// `HttpServerRequest.ParsedSearchParams`, from `effect/http` or `effect/http/HttpServerRequest`.
const queryRecordOf = (effectName: EffectName): Option.Option<string> => {
  const [subpath, module, name = "", ...rest] = qualifiedName(effectName)
  return subpath === "http" && module === "HttpServerRequest" && Array.isReadonlyArrayEmpty(rest) && isQueryRecord(name)
    ? Option.some(name)
    : Option.none()
}

export const searchParams = Rule.define({
  name: "search-params",
  meta: Rule.meta({
    type: "problem",
    description: "Read a request's query with UrlParams.getFirst or getAll, not ParsedSearchParams."
  }),
  create: function* () {
    const context = yield* RuleContext
    const { effectNameOf } = yield* bindings

    const report = (node: ESTree.Node, name: string) =>
      context.report(
        Diagnostic.make({
          node,
          message: `Read the query with UrlParams.getFirst (or getAll), not ${name}: it gives a repeated parameter as an array, which a read that expects a string takes for absent, where a server such as aiohttp reads the first value.`
        })
      )

    return Visitor.merge(
      Visitor.on("MemberExpression", (node) =>
        Option.match(
          Option.flatMap(effectNameOf(node), (name) => queryRecordOf(name)),
          { onNone: () => Effect.void, onSome: (name) => report(node, name) }
        )
      ),
      // `import { ParsedSearchParams } from "effect/http/HttpServerRequest"`
      Visitor.on("ImportDeclaration", (node) =>
        Effect.forEach(
          node.source.value === "effect/http/HttpServerRequest" ? node.specifiers : [],
          (specifier) =>
            specifier.type === "ImportSpecifier" &&
            specifier.imported.type === "Identifier" &&
            isQueryRecord(specifier.imported.name)
              ? report(specifier, specifier.imported.name)
              : Effect.void,
          { discard: true }
        )
      )
    )
  }
})
