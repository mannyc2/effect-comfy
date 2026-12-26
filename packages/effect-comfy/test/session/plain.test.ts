/** The number, text or boolean that a program gets, out of what the add-on says that an output gave. */
import { assert, it } from "@effect/vitest"
import { Option, Result } from "effect"
import { readPlain } from "../../src/session/internal/plain.ts"
import type { Summary } from "../../src/session/internal/wire.ts"

const integer = (value: bigint): Summary => ({ kind: "integer", integer: value })
const largest = BigInt(Number.MAX_SAFE_INTEGER)

it.each<readonly [type: string, value: Summary, plain: boolean | number | string]>([
  ["INT", integer(3n), 3],
  ["INT", integer(largest), Number.MAX_SAFE_INTEGER],
  ["INT", integer(-largest), Number.MIN_SAFE_INTEGER],
  ["INT", { kind: "number", number: 3 }, 3],
  ["FLOAT", { kind: "number", number: 0.5 }, 0.5],
  ["FLOAT", { kind: "number", number: "-Infinity" }, Number.NEGATIVE_INFINITY],
  ["FLOAT", integer(3n), 3],
  ["STRING", { kind: "text", text: "a hill" }, "a hill"],
  ["BOOLEAN", { kind: "boolean", boolean: false }, false]
])("reads an %s of %o", (type, value, plain) => {
  assert.deepStrictEqual(readPlain(type, Option.some({ items: [value], more: 0 })), Result.succeed(plain))
})

it.each<readonly [type: string, items: ReadonlyArray<Summary>, more: number, found: string]>([
  ["INT", [], 0, "nothing"],
  ["INT", [integer(1n), integer(2n)], 98, "a list of 100 values"],
  ["INT", [integer(largest + 1n)], 0, `the integer ${largest + 1n}, which a number would round`],
  ["INT", [integer(-largest - 1n)], 0, `the integer ${-largest - 1n}, which a number would round`],
  ["INT", [{ kind: "boolean", boolean: true }], 0, "a boolean"],
  ["INT", [{ kind: "nothing" }], 0, "None"],
  ["STRING", [{ kind: "number", number: 1 }], 0, "a number"],
  ["BOOLEAN", [{ kind: "text", text: "true" }], 0, "a text"],
  ["STRING", [{ kind: "other", type: "Path" }], 0, "a Path"]
])("does not take for an %s: %o and %i more", (type, items, more, found) => {
  assert.deepStrictEqual(readPlain(type, Option.some({ items, more })), Result.fail(found))
})
