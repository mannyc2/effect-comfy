/**
 * What a caller most likely meant by a name or value that matches nothing:
 * the few candidates closest to it, to suggest in a problem's text.
 *
 * Case is ignored. A candidate is close when it is the same text, when it
 * ends in the given text after a `.`, `/` or `\` (`"3.steps"` for `"steps"`,
 * `"SDXL/model.safetensors"` for `"model.safetensors"`), when it is a few
 * edits away (at most a third of the given text's length, and at least two),
 * or when it contains the given text. They rank in that order, nearer edits
 * first, and only the nearest rank is suggested: `"Positive.txt"` suggests
 * `"Positive.text"` (one edit), not also `"Negative.text"` (four).
 */
import { Array, Option, Result, String } from "effect"

const MAX_SUGGESTIONS = 3

// Shorter text is contained in too many candidates to say anything.
const MIN_CONTAINED = 4

const separators = [".", "/", "\\"]

// The fewest single-character insertions, deletions and substitutions that
// turn `a` into `b` (Levenshtein distance), one row of the table at a time.
const editDistance = (a: string, b: string): number => {
  let previous: ReadonlyArray<number> = Array.makeBy(b.length + 1, (j) => j)
  for (let i = 1; i <= a.length; i++) {
    const current = [i]
    for (let j = 1; j <= b.length; j++) {
      const substitution = (previous[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1)
      current.push(Math.min((previous[j] ?? 0) + 1, (current[j - 1] ?? 0) + 1, substitution))
    }
    previous = current
  }
  return previous[b.length] ?? 0
}

// How far `candidate` is from `given` (both lower case), or `None` when it is
// not close: 0 for the same text, 1 for a suffix after a separator, the edit
// distance up to `limit`, and `limit + 1` for containing it.
const scoreOf = (given: string, candidate: string, limit: number): Option.Option<number> => {
  if (candidate === given) {
    return Option.some(0)
  }
  if (Array.some(separators, (separator) => String.endsWith(`${separator}${given}`)(candidate))) {
    return Option.some(1)
  }
  if (Math.abs(candidate.length - given.length) <= limit) {
    const distance = editDistance(given, candidate)
    if (distance <= limit) {
      return Option.some(distance)
    }
  }
  return given.length >= MIN_CONTAINED && String.includes(given)(candidate) ? Option.some(limit + 1) : Option.none()
}

/**
 * The candidates nearest to `given`, compared by the text `textOf` gives each
 * one: all those that tie for nearest, up to three, in their given order.
 */
export const closest = <A>(
  given: string,
  candidates: ReadonlyArray<A>,
  textOf: (candidate: A) => string
): ReadonlyArray<A> => {
  const wanted = String.toLowerCase(given)
  const limit = Math.max(2, Math.floor(wanted.length / 3))
  const scored = Array.getSomes(
    Array.map(candidates, (candidate) =>
      Option.map(scoreOf(wanted, String.toLowerCase(textOf(candidate)), limit), (score) => ({ candidate, score }))
    )
  )
  const nearest = Array.reduce(scored, Number.POSITIVE_INFINITY, (low, { score }) => Math.min(low, score))
  return Array.take(
    Array.dedupe(
      Array.filterMap(scored, ({ candidate, score }) =>
        score === nearest ? Result.succeed(candidate) : Result.failVoid
      )
    ),
    MAX_SUGGESTIONS
  )
}
