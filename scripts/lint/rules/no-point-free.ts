/**
 * Pass a callback as a lambda that calls the function, `Effect.map((x) => f(x))`,
 * never the function itself, `Effect.map(f)`, and build no function with
 * `flow`. A function passed point-free receives whatever the caller passes (an
 * index, a second argument), loses its generics and overloads, and hides what
 * it is called with. The arguments of `pipe` and the pipeables after an
 * `Effect.fn` body transform an effect rather than being called back, so they
 * stay as they are.
 *
 * Without types, the rule knows a function by its declaration: a function or
 * an arrow in the same file, a `const` built by `Effect.fn` or by a call that
 * gives back a function, a call of one of Effect's functions that gives back
 * one, a call of a curried arrow in the same file, a lower-case export of one
 * of Effect's modules (imported from an entry point, `effect/http`, or from
 * one of its modules, `effect/http/HttpServerRequest`), an export of one of
 * this repo's files, a member of a tagged union or enum, however deep the
 * chain that reads it, and `Number`, `Boolean` and the like.
 */
import { Array, Effect, Option, Predicate } from "effect"
import { Diagnostic, type ESTree, Rule, RuleContext, Visitor } from "effect-oxlint"
import { type Import, initOf, isConst, isEffect, qualifiedName } from "../bindings.ts"
import { callees, callsDataLast } from "../callees.ts"
import { givesFunction } from "../declarations.ts"
import { effectExport, effectFn, isListed, makesFunction } from "../effect-modules.ts"
import { type Identifier, hasSpread, isPipe, memberName, nameOf, property } from "../nodes.ts"
import { declaresFunction } from "../repo-modules.ts"

/** Globals that code passes point-free most often, `Array.map(xs, Number)`. */
const globalFunctions: ReadonlyArray<string> = [
  "Boolean",
  "Number",
  "String",
  "BigInt",
  "parseInt",
  "parseFloat",
  "encodeURIComponent",
  "decodeURIComponent",
  "encodeURI",
  "decodeURI",
  "isNaN",
  "isFinite"
]

/** A name that starts lower case: a function or a value, never a class, schema or tag. */
const isLowerCase = (name: string): boolean => /^[a-z]/.test(name)

/** The arguments of `call` that are called back: all of them, but only the body of an `Effect.fn`. */
const callbacksOf = (call: ESTree.CallExpression): ReadonlyArray<ESTree.Argument> => {
  const callee = call.callee.type === "CallExpression" ? call.callee.callee : call.callee
  const isFn = Option.exists(memberName(callee), (name) => name === "fn" || name === "fnUntraced")
  return isFn ? Array.take(call.arguments, 1) : call.arguments
}

/** An argument, or the values of an options object (`{ onSome: f }`) other than shorthands. */
const candidatesOf = (argument: ESTree.Argument): ReadonlyArray<ESTree.Node> =>
  argument.type === "ObjectExpression"
    ? Array.flatMap(argument.properties, (entry) =>
        entry.type === "Property" && !entry.shorthand ? [entry.value] : []
      )
    : [argument]

export const noPointFree = Rule.define({
  name: "no-point-free",
  meta: Rule.meta({
    type: "suggestion",
    description: "Pass callbacks as lambdas, never point-free, and build no function with flow."
  }),
  create: function* () {
    const context = yield* RuleContext
    const { definitionOf, effectNameOf, exportIn, exportOf, importOf, signaturesOf, taggedMemberOf } = yield* callees

    /** Whether `call` gives back a function, as the overloads of what it calls declare. */
    const callGivesFunction = (call: ESTree.CallExpression): boolean =>
      !hasSpread(call.arguments) && givesFunction(signaturesOf(call.callee), call.arguments.length)

    /** Whether an imported name is a function. */
    const importIsFunction = (imported: Import): boolean =>
      isEffect(imported.from)
        ? Predicate.isFunction(effectExport(imported))
        : Option.exists(exportOf(imported), (exported) => declaresFunction(exported))

    /** Whether `init`, a `const`'s value, is a function. */
    const initIsFunction = (init: ESTree.Node): boolean => {
      if (init.type !== "CallExpression") {
        return init.type === "ArrowFunctionExpression" || init.type === "FunctionExpression"
      }
      const callee = init.callee
      return callee.type === "CallExpression"
        ? // `Effect.fn("name")(function* () {})`
          Option.exists(effectNameOf(callee.callee), (name) => isListed(effectFn, name))
        : Option.exists(effectNameOf(callee), (name) => isListed(makesFunction, name)) || callGivesFunction(init)
    }

    /** Whether `id` names a function: declared as one here, or imported as one. */
    const identifierIsFunction = (id: Identifier): boolean =>
      Option.match(definitionOf(id), {
        onNone: () => Array.contains(globalFunctions, id.name),
        onSome: (definition) =>
          isLowerCase(id.name) &&
          (definition.type === "FunctionName" ||
            (isConst(definition) && Option.exists(initOf(definition), (init) => initIsFunction(init))) ||
            Option.exists(importOf(id), (imported) => importIsFunction(imported)))
      })

    // `Match.string` and the like are patterns, which `Match.when` takes as they are.
    const isMatch = (object: ESTree.Node): boolean =>
      Option.exists(effectNameOf(object), (module) => Option.contains(Array.last(qualifiedName(module)), "Match"))

    /** Whether `member` reads a function: `Module.name` of an imported module, or a member of a `Tagged` value. */
    const memberIsFunction = (member: ESTree.MemberExpression): boolean => {
      const object = member.object
      return (
        Option.isSome(taggedMemberOf(member)) ||
        (object.type === "Identifier" &&
          !isMatch(object) &&
          Option.exists(
            Option.all([Option.filter(memberName(member), (name) => isLowerCase(name)), importOf(object)]),
            ([name, imported]) =>
              isEffect(imported.from)
                ? Predicate.isFunction(property(effectExport(imported), name))
                : Option.exists(exportIn(imported, name), (exported) => declaresFunction(exported))
          ))
      )
    }

    /** Whether `callee` names an arrow of this file's that is curried, `(a) => (b) => ...`. */
    const isCurriedArrow = (callee: ESTree.Node): boolean =>
      callee.type === "Identifier" &&
      Option.exists(
        Option.flatMap(definitionOf(callee), (definition) => initOf(definition)),
        (init) => init.type === "ArrowFunctionExpression" && init.body.type === "ArrowFunctionExpression"
      )

    const isFunction = (node: ESTree.Node): boolean =>
      node.type === "Identifier"
        ? identifierIsFunction(node)
        : node.type === "MemberExpression"
          ? memberIsFunction(node)
          : node.type === "CallExpression" && (callGivesFunction(node) || isCurriedArrow(node.callee))

    // `flow`, `Function.flow`, or `flow` imported under another name.
    const isFlow = (callee: ESTree.Node): boolean =>
      Option.exists(effectNameOf(callee), ([, path]) => Option.contains(Array.last(path), "flow"))

    const report = (node: ESTree.Node) => {
      const name = nameOf(node)
      // A dual called data-last reads best called data-first: `(x) => String.split(x, ",")`.
      const example =
        node.type === "CallExpression" && callsDataLast(signaturesOf(node.callee), node.arguments.length)
          ? `(x) => ${nameOf(node.callee)}(x, ...)`
          : `(x) => ${name}(x)`
      return context.report(
        Diagnostic.make({
          node,
          message: `Pass a lambda that calls ${name}, such as ${example}, not ${name} point-free: it would receive every argument the caller passes and lose its generics.`
        })
      )
    }

    return Visitor.on("CallExpression", (call) => {
      if (isFlow(call.callee)) {
        return context.report(
          Diagnostic.make({ node: call, message: "Write the function out instead of composing it with flow." })
        )
      }
      const candidates = isPipe(call) ? [] : Array.flatMap(callbacksOf(call), (argument) => candidatesOf(argument))
      return Effect.forEach(
        Array.filter(candidates, (candidate) => isFunction(candidate)),
        (candidate) => report(candidate),
        { discard: true }
      )
    })
  }
})
