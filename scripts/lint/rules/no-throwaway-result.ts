/**
 * Keep the values of the `Option`s a callback gives with `getSomes`,
 * `Array.getSomes(Array.map(xs, (x) => option))`, not by turning each into a
 * `Result` that `filterMap` takes apart again,
 * `Array.filterMap(xs, (x) => Result.fromOption(option, () => undefined))`.
 * `filterMap` drops every failure, so the one written here is never read.
 * `Record.filterMap` is the same; `Stream` has no `getSomes`.
 *
 * Only a callback that is nothing but the `Result.fromOption` call is
 * reported. One that chooses between it, `Result.succeed` and
 * `Result.failVoid` has a use for `Result`, and so has a function that reads
 * the failure (`Array.partition`).
 *
 * `oxlint --fix` rewrites the call unless that would lose a comment or a type,
 * or could change what the code does: when making the failure may do something
 * (a call), or when a rest parameter would also take the array that `map`
 * passes. A call in a pipe, which becomes two steps, is left to you too.
 * `Array.filterMap` takes any iterable and `Array.map` only an array, so for
 * another iterable the fix does not type-check: use `Iterable.map` there.
 */
import { Array, Effect, Option, Predicate, Record, String } from "effect"
import { Diagnostic, type ESTree, Rule, RuleContext, Visitor } from "effect-oxlint"
import { bindings, qualifiedName } from "../bindings.ts"
import { hasSpread } from "../nodes.ts"

/** The module whose `map` and `getSomes` do the work of each `filterMap`. */
const modules: Readonly<Record<string, string>> = { "Array.filterMap": "Array", "Record.filterMap": "Record" }

/** Whether `onNone` only names or spells out the failure it gives, `() => undefined`. */
const isIdle = (onNone: ESTree.Argument): boolean =>
  onNone.type === "ArrowFunctionExpression" && (onNone.body.type === "Identifier" || onNone.body.type === "Literal")

export const noThrowawayResult = Rule.define({
  name: "no-throwaway-result",
  meta: Rule.meta({
    type: "suggestion",
    fixable: "code",
    description:
      "Keep the values of Options with getSomes, Array.getSomes(Array.map(xs, (x) => option)), not through a Result whose failure filterMap drops."
  }),
  create: function* () {
    const context = yield* RuleContext
    const { effectNameOf } = yield* bindings
    const code = context.sourceCode

    /** The Effect function `call` calls, `Array.filterMap`. */
    const calledBy = (call: ESTree.CallExpression): Option.Option<string> =>
      Option.map(effectNameOf(call.callee), (name) => Array.join(qualifiedName(name), "."))

    /**
     * The first argument of `converted`, `Result.fromOption(option, ...)`, as
     * written, with the parentheses and comments around it. None when the call
     * holds a comment anywhere else, or when the argument starts with a brace,
     * which would start the callback's body.
     */
    const optionText = (converted: ESTree.CallExpression, option: ESTree.Argument): Option.Option<string> =>
      Option.map(
        Option.filter(
          Option.all({
            start: Option.fromNullishOr(code.getFirstToken(converted)),
            open: Option.fromNullishOr(
              code.getTokenAfter(converted.callee, { filter: (token) => token.value === "(" })
            ),
            comma: Option.fromNullishOr(code.getTokenAfter(option, { filter: (token) => token.value === "," })),
            end: Option.fromNullishOr(code.getLastToken(converted))
          }),
          ({ comma, end, open, start }) =>
            !code.commentsExistBetween(start, open) &&
            !code.commentsExistBetween(comma, end) &&
            code.getFirstToken(option)?.value !== "{"
        ),
        ({ comma, open }) => String.slice(code.text, open.range[1], comma.range[0])
      )

    return Visitor.on("CallExpression", (call) => {
      const { callee } = call
      const callback = Option.getOrUndefined(Array.last(call.arguments))
      if (callback?.type !== "ArrowFunctionExpression" || callback.body.type !== "CallExpression") {
        return Effect.void
      }
      const converted = callback.body
      const module = Option.flatMap(calledBy(call), (name) => Record.get(modules, name))
      if (Option.isNone(module) || !Option.contains(calledBy(converted), "Result.fromOption")) {
        return Effect.void
      }
      const name = module.value
      const diagnostic = Diagnostic.make({
        node: call,
        message: `Write ${name}.getSomes(${name}.map(xs, (x) => option)): ${name}.filterMap drops the failure that Result.fromOption makes here.`
      })
      const [option, onNone] = converted.arguments
      if (
        callee.type !== "MemberExpression" ||
        call.arguments.length !== 2 ||
        converted.arguments.length !== 2 ||
        option === undefined ||
        onNone === undefined ||
        !isIdle(onNone) ||
        hasSpread([...call.arguments, option]) ||
        Array.some(callback.params, (parameter) => parameter.type === "RestElement") ||
        Array.some([call.typeArguments, converted.typeArguments, callback.returnType], (type) =>
          Predicate.isNotNullish(type)
        )
      ) {
        return context.report(diagnostic)
      }
      const written = code.getText(callee.object)
      return context.report(
        Option.match(optionText(converted, option), {
          onNone: () => diagnostic,
          onSome: (text) =>
            Diagnostic.withFix(diagnostic, (fixer) => [
              fixer.replaceText(callee, `${written}.getSomes(${written}.map`),
              fixer.replaceText(converted, text),
              fixer.insertTextAfter(call, ")")
            ])
        })
      )
    })
  }
})
