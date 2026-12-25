/**
 * What a caller most likely meant by a name or value that matches nothing:
 * the few candidates closest to it, to suggest in a problem's text.
 *
 * Case is ignored. A candidate is close when it is the same text, when it
 * ends in the given text after a `.`, `/` or `\` (`"3.steps"` for `"steps"`,
 * `"SDXL/model.safetensors"` for `"model.safetensors"`), when it is a few
 * edits away, or when it contains the given text. They rank in that order,
 * nearer edits first, and only the nearest rank is suggested: `"seed"`
 * suggests `"3.seed"`, not also `"seen"` (one edit), and `"Positive.txt"`
 * suggests `"Positive.text"` (one edit), not also `"Negative.text"` (four).
 *
 * An edit puts in, takes out or changes one character, or swaps two side by
 * side. A few is at most a third of the given text's length, and at least one,
 * and never every character of it: a candidate that shares nothing with a short
 * name (`"7"` for `"9"`, `"a"` for `"x"`) is not near it.
 */
import { Array, Option, Result, String } from "effect"

const MAX_SUGGESTIONS = 3

// Shorter text is contained in too many candidates to say anything.
const MIN_CONTAINED = 4

const separators = [".", "/", "\\"]

// Longer text is compared whole and by what it contains, not by its edits,
// whose count takes time that grows with the product of both lengths. No file
// name is longer.
const MAX_EDITED = 255

const at = (distances: Uint32Array, j: number): number => distances.at(j) ?? 0

// The fewest single-character insertions, deletions and substitutions, and
// swaps of two characters side by side (`widht` for `width`), that turn `a`
// into `b`, or `None` when it takes more than `limit`: a row of the table at a
// time, until every distance in one is over.
const editDistance = (a: string, b: string, limit: number): Option.Option<number> => {
  const from = String.split(a, "")
  const to = String.split(b, "")
  // The distances from the characters of `a` read so far to each start of `b`,
  // and the two rows before.
  let row = Uint32Array.from({ length: b.length + 1 }, (_, j) => j)
  let above = new Uint32Array(b.length + 1)
  let aboveThat = new Uint32Array(b.length + 1)
  for (let i = 1; i <= a.length; i++) {
    ;[aboveThat, above, row] = [above, row, aboveThat]
    row[0] = i
    let lowest = i
    for (let j = 1; j <= b.length; j++) {
      const isSwap = i > 1 && j > 1 && from[i - 1] === to[j - 2] && from[i - 2] === to[j - 1]
      const distance = Math.min(
        at(above, j) + 1,
        at(row, j - 1) + 1,
        at(above, j - 1) + (from[i - 1] === to[j - 1] ? 0 : 1),
        isSwap ? at(aboveThat, j - 2) + 1 : Number.POSITIVE_INFINITY
      )
      row[j] = distance
      lowest = Math.min(lowest, distance)
    }
    if (lowest > limit) {
      return Option.none()
    }
  }
  return Option.liftPredicate(at(row, b.length), (distance) => distance <= limit)
}

// How far `candidate` is from `given` (both lower case), or `None` when it is
// not close: 0 for the same text, 1 for a suffix after a separator, 1 more
// than the edit distance up to `limit`, and `limit + 2` for containing it, so
// that every kind ranks below the one before it.
const scoreOf = (given: string, candidate: string, limit: number): Option.Option<number> => {
  if (candidate === given) {
    return Option.some(0)
  }
  // No text is the end of every text, so it is after no separator.
  if (
    String.isNonEmpty(given) &&
    Array.some(separators, (separator) => String.endsWith(candidate, `${separator}${given}`))
  ) {
    return Option.some(1)
  }
  if (Math.abs(candidate.length - given.length) <= limit && Math.max(candidate.length, given.length) <= MAX_EDITED) {
    const distance = Option.filter(editDistance(given, candidate, limit), (edits) => edits < given.length)
    if (Option.isSome(distance)) {
      return Option.some(1 + distance.value)
    }
  }
  return given.length >= MIN_CONTAINED && String.includes(candidate, given) ? Option.some(limit + 2) : Option.none()
}

/**
 * The candidates nearest to `given`: all those that tie for nearest, up to
 * three, in their given order. A candidate goes by the nearest of the texts
 * `textsOf` gives it (a parameter's address and its names, say), so it is
 * suggested once however many of them are near.
 */
export const closest = <A>(
  given: string,
  candidates: ReadonlyArray<A>,
  textsOf: (candidate: A) => ReadonlyArray<string>
): ReadonlyArray<A> => {
  const wanted = String.toLowerCase(given)
  const limit = Math.max(1, Math.floor(wanted.length / 3))
  const scored = Array.getSomes(
    Array.map(candidates, (candidate) =>
      Option.map(
        Array.reduce(textsOf(candidate), Option.none<number>(), (best, text) =>
          Option.match(scoreOf(wanted, String.toLowerCase(text), limit), {
            onNone: () => best,
            onSome: (score) =>
              Option.some(Option.match(best, { onNone: () => score, onSome: (low) => Math.min(low, score) }))
          })
        ),
        (score) => ({ candidate, score })
      )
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

/**
 * The one of `texts` nearest to `given`, the first of them on a tie: which of
 * a candidate's names to suggest.
 */
export const nearestText = (given: string, texts: ReadonlyArray<string>): Option.Option<string> =>
  Array.head(closest(given, texts, (text) => [text]))
