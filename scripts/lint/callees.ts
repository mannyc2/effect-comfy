/**
 * What a call calls. A rule gets no types from oxlint, so a function is known
 * by its declaration: one of Effect's by its overloads in the published
 * `.d.ts` (`effect-modules.ts`), one of this repo's by its source
 * (`repo-modules.ts`), and a member of a tagged union or enum by what built it
 * (`tagged.ts`).
 */
import { Array, Effect, Option, Record } from "effect"
import { type ESTree, RuleContext } from "effect-oxlint"
import { type Import, bindings, initOf, isConst, isEffect, qualifiedName } from "./bindings.ts"
import type { Signature } from "./declarations.ts"
import { effectSignatures, isDeclared } from "./effect-modules.ts"
import { type Identifier, chainOf, isPipe } from "./nodes.ts"
import { type Exported, repoModulesFor } from "./repo-modules.ts"
import { type Tagged, makesTagged, taggedOfInit } from "./sources.ts"
import { taggedMemberAt } from "./tagged.ts"

/** The `Tagged` value that an export of one of this repo's files is. */
const taggedExport = (exported: Option.Option<Exported>): Option.Option<Tagged> =>
  Option.flatMap(exported, ([declaration]) => Option.flatMap(declaration.init, (init) => taggedOfInit(init)))

export const callees = Effect.gen(function* () {
  const { filename } = yield* RuleContext
  const { definitionOf, effectNameOf, importOf, isUnchanging: isUnchangingWith } = yield* bindings
  const { exportIn, exportOf, isNamespace } = repoModulesFor(filename)

  /**
   * Whether the module an import names cannot change what it imports: a
   * namespace (`* as X`, or one a barrel exports with `export * as`), which
   * is always the same object, or a `const` or a function,
   * as effect's `.d.ts` or one of this repo's files declares it (TypeScript
   * and `no-func-assign` keep a function declaration from being assigned).
   * Anything else, a `let` or what a file the plugin cannot read exports, its
   * module may assign after it is imported.
   */
  const isConstantImport = (imported: Import): boolean =>
    imported.name === "*" ||
    isNamespace(imported) ||
    (isEffect(imported.from) ? isDeclared(imported) : Option.isSome(exportOf(imported)))

  const isUnchanging = (id: Identifier): boolean => isUnchangingWith(id, (imported) => isConstantImport(imported))

  /** The module and name of the Effect function `node` calls, `Schema.TaggedUnion`. */
  const makerOf = (node: ESTree.Node): Option.Option<string> =>
    node.type === "CallExpression"
      ? Option.map(effectNameOf(node.callee), (name) => Array.join(Array.takeRight(qualifiedName(name), 2), "."))
      : Option.none()

  /**
   * What `init`, a `const`'s value, builds: `Schema.TaggedUnion({...})`,
   * `Data.taggedEnum<A>()`, or a pipe whose last step is `Schema.toTaggedUnion(tag)`.
   */
  const taggedInit = (init: ESTree.Node): Option.Option<Tagged> =>
    init.type === "CallExpression" && isPipe(init)
      ? Option.as(
          Option.filter(
            Option.flatMap(Array.last(init.arguments), (step) => makerOf(step)),
            (maker) => maker === "Schema.toTaggedUnion"
          ),
          "TaggedUnion" as const
        )
      : Option.flatMap(makerOf(init), (maker) => Record.get(makesTagged, maker))

  /**
   * The `Tagged` value a chain of members starts from, and the names of the
   * member it reads: `root` declared in this file, imported from one of this
   * repo's files, or a namespace of one (`ComfySchema` in `ComfySchema.RunEvent.guards.Started`).
   */
  const taggedValueOf = (
    root: Identifier,
    path: ReadonlyArray<string>
  ): Option.Option<readonly [tagged: Tagged, members: ReadonlyArray<string>]> =>
    Option.flatMap(definitionOf(root), (definition) => {
      if (definition.type === "Variable") {
        return Option.map(
          Option.flatMap(isConst(definition) ? initOf(definition) : Option.none(), (init) => taggedInit(init)),
          (tagged) => [tagged, path] as const
        )
      }
      return Option.flatMap(importOf(root), (imported) => {
        const [name = "", ...members] = path
        return Option.orElse(
          Option.map(taggedExport(exportOf(imported)), (tagged) => [tagged, path] as const),
          () => Option.map(taggedExport(exportIn(imported, name)), (tagged) => [tagged, members] as const)
        )
      })
    })

  /** The signatures of the member of a `Tagged` value that `node` reads, if it is a function. */
  const taggedMemberOf = (node: ESTree.Node): Option.Option<ReadonlyArray<Signature>> =>
    Option.flatMap(chainOf(node, []), ([root, path]) =>
      Option.flatMap(taggedValueOf(root, path), ([tagged, members]) => taggedMemberAt(tagged, members))
    )

  /** The signatures of what `callee` names: one of Effect's functions, as its `.d.ts` declares it, or a member of a `Tagged` value. */
  const signaturesOf = (callee: ESTree.Node): ReadonlyArray<Signature> =>
    Option.getOrElse(
      Option.orElse(
        Option.flatMap(effectNameOf(callee), (name) => effectSignatures(name)),
        () => taggedMemberOf(callee)
      ),
      () => []
    )

  return { definitionOf, importOf, effectNameOf, isUnchanging, exportOf, exportIn, taggedMemberOf, signaturesOf }
})

/** Whether `overload` takes `count` arguments. */
const takes = (overload: Signature, count: number): boolean =>
  overload.minArguments <= count && count <= overload.maxArguments

/**
 * Whether a call with `count` arguments of a function with these overloads
 * calls a dual data-last: one of the overloads that take that many gives back
 * a function and does not take `self` first, and one that takes one more, its
 * data first, gives back the result. `String.slice(1)` is one, though
 * `String.slice(s)` is a whole call too. `Effect.fn("name")` and
 * `Context.Service<A, B>()` are not: neither has an overload that takes `self`
 * first. Nor is `Semaphore.withPermit(lock)`: it takes its data first, and
 * gives back a function of the effect that `withPermit(lock, effect)` takes second.
 */
export const callsDataLast = (signatures: ReadonlyArray<Signature>, count: number): boolean =>
  Array.some(signatures, (s) => s.returnsFunction && !s.selfFirst && takes(s, count)) &&
  Array.some(signatures, (s) => !s.returnsFunction && s.selfFirst && takes(s, count + 1))
