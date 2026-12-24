/** What the rules read of a syntax node of any type. */
import { Array, Option, Predicate } from "effect"
import type { ESTree } from "effect-oxlint"

export type Identifier = Extract<ESTree.Node, { readonly type: "Identifier" }>

export const property = (value: unknown, name: string): unknown =>
  Predicate.hasProperty(value, name) ? value[name] : undefined

export const isNode = (value: unknown): value is ESTree.Node =>
  Predicate.hasProperty(value, "type") && Predicate.isString(value.type)

/** The name a member is read by, `b` for `a.b`, unless it is computed, `a[b]`. */
export const memberName = (node: ESTree.Node): Option.Option<string> =>
  node.type === "MemberExpression" && !node.computed ? Option.some(node.property.name) : Option.none()

/**
 * The name a chain of members starts from, and the names after it, followed
 * by `after`: `RunEvent` and `["guards", "Started"]` for `RunEvent.guards.Started`.
 */
export const chainOf = (
  node: ESTree.Node,
  after: ReadonlyArray<string>
): Option.Option<readonly [root: Identifier, path: ReadonlyArray<string>]> =>
  node.type === "Identifier"
    ? Option.some([node, after] as const)
    : node.type === "MemberExpression"
      ? Option.flatMap(memberName(node), (name) => chainOf(node.object, [name, ...after]))
      : Option.none()

const isName = (
  node: ESTree.Node
): node is Extract<ESTree.Node, { readonly type: "Identifier" | "PrivateIdentifier" }> =>
  node.type === "Identifier" || node.type === "PrivateIdentifier"

/** What a message calls a node: `Schema.is(...)` for `Schema.is(schema)`. */
export const nameOf = (node: ESTree.Node): string =>
  isName(node)
    ? node.name
    : node.type === "CallExpression"
      ? `${nameOf(node.callee)}(...)`
      : node.type === "MemberExpression"
        ? `${nameOf(node.object)}.${isName(node.property) ? node.property.name : ""}`
        : ""

/** `node` without the casts, assertions and chain around it: `record[key]` for `(record[key] as T)!`. */
export const unwrapped = (node: ESTree.Node): ESTree.Node =>
  node.type === "ChainExpression" ||
  node.type === "TSAsExpression" ||
  node.type === "TSTypeAssertion" ||
  node.type === "TSNonNullExpression" ||
  node.type === "TSSatisfiesExpression"
    ? unwrapped(node.expression)
    : node

/** Whether `call` is `pipe(...)` or `x.pipe(...)`, whose arguments transform its value. */
export const isPipe = ({ callee }: ESTree.CallExpression): boolean =>
  (callee.type === "Identifier" && callee.name === "pipe") || Option.contains(memberName(callee), "pipe")

export const hasSpread = (passed: ReadonlyArray<ESTree.Argument>): boolean =>
  Array.some(passed, (argument) => argument.type === "SpreadElement")
