/**
 * Call one of Effect's duals with its data first, `String.endsWith(name, ".png")`,
 * never data-last and applied at once, `String.endsWith(".png")(name)`: the
 * curried call builds a function only to call it, and reads backwards. A dual
 * is known by its overloads in effect's `.d.ts`, as `no-point-free` knows them:
 * one that takes the arguments given, its first not named `self`, gives back a
 * function, and one that takes one more, the first named `self`, gives back
 * the result. A curried function with no data-first form
 * (`String.normalize("NFC")(s)`, `Schema.decodeUnknownSync(schema)(input)`) is
 * left as it is, and so are `Layer.effect(tag)(effect)`, whose data-first form
 * takes the tag first too, and `Semaphore.withPermit(lock)(effect)` or
 * `FiberSet.run(set)(effect)`, which take their data first in both forms.
 *
 * `oxlint --fix` moves the data in front when that cannot change what either
 * gives: when neither does anything as it is evaluated (a call, `yield`, an
 * assignment, or reading a member, which can run a getter), or when the other
 * is stable. Stable is a literal, a function, a `const`, a parameter never
 * assigned, an import of a namespace or of an export the plugin sees is a
 * `const` or a function, and an array or object of these; a template, a sign
 * (`-n`) or a computed key only of literals, since turning a name into a
 * string or a number calls its `toString` or `valueOf`. Otherwise it reports
 * and leaves the order to you.
 */
import { Array, Effect, Option, Predicate, Record, String } from "effect"
import { Diagnostic, type ESTree, type OxlintToken, Rule, RuleContext, Visitor } from "effect-oxlint"
import { callees, callsDataLast } from "../callees.ts"
import { hasSpread, isNode, nameOf, property, unwrapped } from "../nodes.ts"

// What evaluating an expression can do that another one evaluated before or
// after it could see: call or build something, wait, or write. Reading a
// member can too, since a getter may run. A function's body runs later, so
// what it holds does none of these then.
const effectful: ReadonlyArray<string> = [
  "MemberExpression",
  "CallExpression",
  "NewExpression",
  "YieldExpression",
  "AwaitExpression",
  "AssignmentExpression",
  "UpdateExpression",
  "TaggedTemplateExpression",
  "ImportExpression"
]

const isFunctionExpression = (node: ESTree.Node): boolean =>
  node.type === "ArrowFunctionExpression" || node.type === "FunctionExpression"

export const dataFirst = Rule.define({
  name: "data-first",
  meta: Rule.meta({
    type: "suggestion",
    fixable: "code",
    description:
      'Call one of Effect\'s duals with its data first, String.endsWith(name, ".png"), not data-last and applied at once, String.endsWith(".png")(name).'
  }),
  create: function* () {
    const context = yield* RuleContext
    const { isUnchanging, signaturesOf } = yield* callees
    const code = context.sourceCode
    const slice = (from: number, to: number): string => String.slice(code.text, from, to)

    const childrenOf = (node: ESTree.Node): ReadonlyArray<ESTree.Node> =>
      Array.flatMap(
        Option.getOrElse(Record.get(code.visitorKeys, node.type), () => []),
        (key) => {
          const value = property(node, key)
          return Array.filter(Array.isArray(value) ? value : [value], (child) => isNode(child))
        }
      )

    const hasEffect = (node: ESTree.Node): boolean =>
      Array.contains(effectful, node.type) ||
      (node.type === "UnaryExpression" && node.operator === "delete") ||
      (!isFunctionExpression(node) && Array.some(childrenOf(node), (child) => hasEffect(child)))

    /**
     * Whether nothing evaluated before or after `node` can change what it
     * gives: a literal; a function, whose body runs later; an array or an
     * object of such, or `!`, `typeof` or `void` of one, in a cast or not; a
     * template, a sign (`-1`) or a computed key of literals only; or a name
     * no code can change. A member (`options.limit`) is not: a call can change it.
     */
    const isStable = (wrapped: ESTree.Node): boolean => {
      const node = unwrapped(wrapped)
      if (node.type === "ArrayExpression") {
        return Array.every(
          node.elements,
          (element) => element === null || (element.type !== "SpreadElement" && isStable(element))
        )
      }
      if (node.type === "ObjectExpression") {
        return Array.every(
          node.properties,
          (entry) =>
            entry.type === "Property" && (!entry.computed || entry.key.type === "Literal") && isStable(entry.value)
        )
      }
      // A template, a sign or a computed key turns what it holds into a string
      // or a number, which runs its `toString` or `valueOf` unless it is a literal.
      if (node.type === "TemplateLiteral") {
        return Array.every(node.expressions, (part) => part.type === "Literal")
      }
      if (node.type === "UnaryExpression") {
        return Array.contains(["!", "typeof", "void"], node.operator)
          ? isStable(node.argument)
          : node.argument.type === "Literal"
      }
      return node.type === "Identifier" ? isUnchanging(node) : node.type === "Literal" || isFunctionExpression(node)
    }

    const openAfter = (node: ESTree.Node): Option.Option<OxlintToken> =>
      Option.fromNullishOr(code.getTokenAfter(node, { filter: (token) => token.value === "(" }))

    // What a call's parentheses hold, as written, comments and all, without a
    // comma after the last argument.
    const inside = (open: OxlintToken, close: OxlintToken): string => {
      const last = code.getTokenBefore(close)
      return last !== null && last.value === "," && last.range[0] >= open.range[1]
        ? slice(open.range[1], last.range[0]) + slice(last.range[1], close.range[0])
        : slice(open.range[1], close.range[0])
    }

    /**
     * `F(args)(data)` written `F(data, args)`, from the text between each
     * call's own parentheses, so that an argument in parentheses or a comment
     * stays whole. None when either call has type arguments: those of the
     * data-last form (`Effect.map<A, B>(f)`) are not the data-first form's,
     * and those of the call of what it gives back have no place there. None
     * too with a comment between the two calls, which would have nowhere to go.
     */
    const rewritten = (call: ESTree.CallExpression, curried: ESTree.CallExpression): Option.Option<string> => {
      const tokens = Option.all({
        openArgs: openAfter(curried.callee),
        closeArgs: Option.fromNullishOr(code.getLastToken(curried)),
        openData: openAfter(curried),
        closeData: Option.fromNullishOr(code.getLastToken(call))
      })
      return Option.map(
        Option.filter(
          tokens,
          ({ closeArgs, openData }) =>
            Predicate.isNullish(curried.typeArguments) &&
            Predicate.isNullish(call.typeArguments) &&
            !code.commentsExistBetween(closeArgs, openData)
        ),
        ({ closeArgs, closeData, openArgs, openData }) =>
          `${slice(curried.range[0], openArgs.range[1])}${inside(openData, closeData)}, ${inside(openArgs, closeArgs)})`
      )
    }

    // `F(args)(data)`: the call of what a call of a dual, data-last, gives back.
    return Visitor.on("CallExpression", (call) => {
      const curried = call.callee
      const [data, ...others] = call.arguments
      if (
        curried.type !== "CallExpression" ||
        call.optional ||
        curried.optional ||
        data === undefined ||
        Array.isReadonlyArrayNonEmpty(others) ||
        Array.isReadonlyArrayEmpty(curried.arguments) ||
        hasSpread([...curried.arguments, data]) ||
        !callsDataLast(signaturesOf(curried.callee), curried.arguments.length)
      ) {
        return Effect.void
      }
      const name = nameOf(curried.callee)
      const diagnostic = Diagnostic.make({
        node: call,
        message: `Call ${name} with its data first, ${name}(data, ...), not data-last and applied at once, ${name}(...)(data).`
      })
      // Moved in front, the data is evaluated before the other arguments. That
      // changes nothing when neither does anything, or when the one that does
      // cannot change what the other gives; otherwise the order is left to
      // whoever writes it.
      const argumentsAct = Array.some(curried.arguments, (argument) => hasEffect(argument))
      const dataActs = hasEffect(data)
      const keepsOrder = argumentsAct
        ? !dataActs && isStable(data)
        : !dataActs || Array.every(curried.arguments, (argument) => isStable(argument))
      return context.report(
        Option.match(keepsOrder ? rewritten(call, curried) : Option.none(), {
          onNone: () => diagnostic,
          onSome: (text) => Diagnostic.withFix(diagnostic, (fixer) => fixer.replaceTextRange(call.range, text))
        })
      )
    })
  }
})
