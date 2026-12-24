/**
 * Read a record by a key the code does not spell out with `Record.get`, never
 * `record[key]` followed by `??`, `||` or `?.`, and check such a key with
 * `Record.has` before writing it with `??=` or `||=`. On a plain object,
 * `record[key]` also finds `Object.prototype`'s keys (`toString`,
 * `constructor`), so a caller's `"toString"` reads a function where the code
 * expects nothing, and `??=` keeps that function and sets nothing. The rule
 * sees the lookup through a cast or an assertion (`(record[key] as T) ?? x`,
 * `record[key]!`) and an optional step before the key (`record?.[key]`). A
 * literal key (`inputs["seed"]`, `row[0]`) is allowed, and so is an index the
 * code computes (`row[i - 1]`, `row[row.length]`); without types the rule
 * cannot tell an array read by a plain variable from a record, so read an
 * array with `Array.get` too.
 */
import { Array, Effect, Option } from "effect"
import { Diagnostic, type ESTree, Rule, RuleContext, Visitor } from "effect-oxlint"
import { memberName, unwrapped } from "../nodes.ts"

// A key the code spells out or computes: a literal, arithmetic, a negation or
// a `.length`, which reads an array or a known field rather than a caller's key.
const isFixedKey = (key: ESTree.Node): boolean =>
  key.type === "Literal" ||
  (key.type === "TemplateLiteral" && Array.isReadonlyArrayEmpty(key.expressions)) ||
  key.type === "UnaryExpression" ||
  (key.type === "BinaryExpression" && Array.contains(["+", "-", "*", "/", "%"], key.operator)) ||
  Option.contains(memberName(key), "length")

// `record[key]` whose key comes from data.
const isKeyLookup = (node: ESTree.Node): boolean =>
  node.type === "MemberExpression" && node.computed && !isFixedKey(node.property)

/**
 * The expression that feeds into an outer fallback or optional step: `node`
 * unwrapped, stepping down the right side of any nested `??` or `||` chain
 * (`override ?? record[key] ?? 0` parses as `(override ?? record[key]) ?? 0`).
 */
const fallbackTarget = (node: ESTree.Node): ESTree.Node => {
  const target = unwrapped(node)
  return target.type === "LogicalExpression" && target.operator !== "&&" ? fallbackTarget(target.right) : target
}

export const recordGet = Rule.define({
  name: "record-get",
  meta: Rule.meta({
    type: "problem",
    description:
      "Read a record by a key from data with Record.get, not record[key] with ??, || or ?., and check the key with Record.has before writing it with ??= or ||=."
  }),
  create: function* () {
    const context = yield* RuleContext

    const checkRead = (node: ESTree.Node) => {
      const target = fallbackTarget(node)
      return isKeyLookup(target)
        ? context.report(
            Diagnostic.make({
              node: target,
              message:
                "Read this key with Record.get (or Array.get for an array): record[key] also finds Object.prototype's keys, such as toString."
            })
          )
        : Effect.void
    }

    const checkWrite = (node: ESTree.Node, operator: string) => {
      const target = unwrapped(node)
      return isKeyLookup(target)
        ? context.report(
            Diagnostic.make({
              node: target,
              message: `Check this key with Record.has before writing it: record[key] ${operator} value also finds Object.prototype's keys, such as toString, and keeps that function instead of setting the key.`
            })
          )
        : Effect.void
    }

    // A prototype's function is truthy, so `||` keeps it as `??` does, and
    // `??=` and `||=` keep it rather than write the key.
    return Visitor.merge(
      Visitor.on("LogicalExpression", (node) => (node.operator === "&&" ? Effect.void : checkRead(node.left))),
      Visitor.on("AssignmentExpression", (node) =>
        node.operator === "??=" || node.operator === "||=" ? checkWrite(node.left, node.operator) : Effect.void
      ),
      Visitor.on("MemberExpression", (node) => (node.optional ? checkRead(node.object) : Effect.void)),
      Visitor.on("CallExpression", (node) => (node.optional ? checkRead(node.callee) : Effect.void))
    )
  }
})
