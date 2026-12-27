import { assert } from "@effect/vitest"

const isTaken = (_value: unknown): _value is never => true

/** `value`, for a place whose type does not take it: what a program that nothing type-checks passes there. */
export const untyped = (value: unknown): never => (isTaken(value) ? value : assert.fail())
