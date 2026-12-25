/** How much of a long value is shown. */
import { Array, Option, Predicate, String } from "effect"

const ellipsis = "\u{2026}"

export interface Limits {
  readonly items: number
  readonly keys: number
  readonly depth: number
}

/** From nearly all of it to its outline. The first is taken with which it is short. */
export const attempts: Array.NonEmptyReadonlyArray<Limits> = [
  { items: 8, keys: 40, depth: 7 },
  { items: 3, keys: 16, depth: 5 },
  { items: 2, keys: 12, depth: 4 },
  { items: 2, keys: 9, depth: 3 },
  { items: 1, keys: 9, depth: 3 },
  { items: 1, keys: 6, depth: 3 },
  { items: 1, keys: 9, depth: 2 },
  { items: 1, keys: 9, depth: 1 }
]

/** What takes no more room than the sign that it is left out, or not much more, is never left out. */
export const isSmall = (text: string) => text.length <= 26

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

// An id says nothing more in full, and takes a line of its own.
export const cut = (text: string, longest: number) =>
  uuid.test(text)
    ? `${String.slice(text, 0, 8)}${ellipsis}`
    : text.length <= longest
      ? text
      : `${String.slice(text, 0, longest - 1)}${ellipsis}`

/** Values that came one after the other, with nothing where there were more of a kind that is already shown. */
export const story = (values: ReadonlyArray<unknown>): ReadonlyArray<Option.Option<unknown>> => {
  if (values.length <= 6) {
    return Array.map(values, (value) => Option.some(value))
  }
  const seen = new Set<unknown>()
  const shown: Array<Option.Option<unknown>> = []
  for (const value of values) {
    const { _tag: kind } = Predicate.hasProperty(value, "_tag") ? value : { _tag: "value" }
    if (!seen.has(kind)) {
      seen.add(kind)
      shown.push(Option.some(value))
    } else if (Option.exists(Array.last(shown), (last) => Option.isSome(last))) {
      shown.push(Option.none())
    }
  }
  return shown
}
