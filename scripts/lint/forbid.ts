import { Array } from "effect"
import { Diagnostic, Rule, RuleContext, Visitor } from "effect-oxlint"

/**
 * A rule that says `message` at every node one of `selectors` matches, for a
 * pattern that is wrong wherever it is written. A selector sees names, not
 * what they refer to: a rule that must know what a name is imported from
 * reads `bindings.ts` instead.
 */
export const forbid = (options: {
  readonly name: string
  readonly type: "problem" | "suggestion"
  readonly description: string
  readonly message: string
  readonly selectors: ReadonlyArray<string>
}) =>
  Rule.define({
    name: options.name,
    meta: Rule.meta({ type: options.type, description: options.description }),
    create: function* () {
      const context = yield* RuleContext
      return Visitor.merge(
        ...Array.map(options.selectors, (selector) =>
          Visitor.on(selector, (node) => context.report(Diagnostic.make({ node, message: options.message })))
        )
      )
    }
  })
