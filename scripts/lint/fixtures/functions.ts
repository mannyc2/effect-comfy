/**
 * Functions and values, exported in the shapes this repo's modules write them
 * in, for `no-point-free` in `../plugin.test.ts` to read.
 */
import { Array, Effect, Option, Order, Schema } from "effect"

// Type parameters that nest.
export const link = <const T extends ReadonlyArray<string>>(...types: T): Option.Option<T[number]> => Array.head(types)

// Type parameters on lines of their own, which oxfmt writes for a long signature.
export const combo = <
  const Choices extends ReadonlyArray<string>,
  const Settings extends { readonly default?: Choices[number] } = { readonly default?: Choices[number] }
>(
  choices: Choices,
  settings?: Settings
): { readonly choices: Choices; readonly settings: Settings | undefined } => ({ choices, settings })

// Parameters and a return type over several lines.
export const firstOr = <const Items extends ReadonlyArray<Readonly<Record<string, unknown>>>>(
  items: Items,
  fallback: Items[number]
): Effect.Effect<Items[number]> => Effect.succeed(Option.getOrElse(Array.head(items), () => fallback))

// Built by a call of Effect's that gives back a function, with or without type arguments.
export const decode = Schema.decodeUnknownResult(Schema.FiniteFromString)

export const decodeGeneric = Schema.decodeUnknownResult<typeof Schema.FiniteFromString>(Schema.FiniteFromString)

// Typed as an object with call signatures, without semicolons as oxfmt writes one.
export const callable: {
  readonly tag: "fn"
  (text: string): string
} = Object.assign((text: string): string => text, { tag: "fn" as const })

export const traced = Effect.fn("traced")(function* (n: number) {
  return yield* Effect.succeed(n)
})

export function declared(text: string): string {
  return text
}

// Default parameters that hold a bracket inside a regex literal, or a comparison.
export const matches = (text: string, pattern = /[(]/u): boolean => pattern.test(text)

export const positive = (n: number, isPositive = n > 0): boolean => isPositive

// Two declarators in one statement.
export const none = 0,
  twice = (n: number): number => n * 2

// A name with a letter outside ASCII.
export const café = (name: string): string => name

// Values: an Order is passed as one, as Effect's own are, and a number is no function.
export const byLength: Order.Order<string> = Order.mapInput(Order.Number, (text: string) => text.length)

export const limit = 10
