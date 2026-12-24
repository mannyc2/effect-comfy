/**
 * Test for a lone surrogate with `String.isWellFormed` and replace one with
 * `String.toWellFormed`, never with a regex of `\p{Surrogate}` (or `\p{Cs}`,
 * `\p{gc=Cs}`, ...), in a literal or `new RegExp("...")`. The regex copies what
 * Effect's `String` already does, and each copy is one more to get right.
 */
import { forbid } from "../forbid.ts"

// `\p{Surrogate}` or `\P{Surrogate}` under any of its names (`Cs`,
// `General_Category=Surrogate`, `gc=Cs`, ...), unless its backslash is escaped.
const surrogate = /(?<!\\)(?:\\\\)*\\[pP]\{(?:(?:General_Category|gc)=)?(?:Surrogate|Cs)\}/

// `new RegExp("\\p{Surrogate}", "u")`, or `RegExp(...)` without `new`.
const newRegExp = ":matches(NewExpression, CallExpression)[callee.type=Identifier][callee.name=RegExp]"

export const wellFormed = forbid({
  name: "well-formed",
  type: "suggestion",
  description: "Find and replace lone surrogates with String.isWellFormed and String.toWellFormed.",
  message:
    "Test for a lone surrogate with String.isWellFormed, and replace one with String.toWellFormed: \\p{Surrogate} copies what Effect's String does.",
  selectors: [
    `Literal[regex.pattern=${surrogate}]`,
    `${newRegExp} > Literal.arguments:first-child[value=${surrogate}]`,
    `${newRegExp} > TemplateLiteral.arguments:first-child[expressions.length=0][quasis.0.value.cooked=${surrogate}]`
  ]
})
