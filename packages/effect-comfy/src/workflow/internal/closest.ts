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
 * A few edits is at most a third of the given text's length, and at least
 * one, and never every character of it: a candidate that shares nothing with
 * a short name (`"7"` for `"9"`, `"a"` for `"x"`) is not near it.
 */
import { Array, Option, Result, String } from "effect"

const MAX_SUGGESTIONS = 3

// Shorter text is contained in too many candidates to say anything.
const MIN_CONTAINED = 4

const separators = [".", "/", "\\"]

// One row of the edit distance table: the distances from the first `row`
// characters of one text, the last of them `char`, to each start of `others`,
// given the row before it.
const nextRow = (
  previous: Array.NonEmptyReadonlyArray<number>,
  char: string,
  row: number,
  others: ReadonlyArray<string>
): Array.NonEmptyReadonlyArray<number> =>
  Array.scan(
    Array.zip(Array.zip(previous, Array.tailNonEmpty(previous)), others),
    row,
    (left, [[diagonal, up], other]) => Math.min(up + 1, left + 1, diagonal + (char === other ? 0 : 1))
  )

// The characters of `text` (`String.split` gives `[""]` for no text).
const charsOf = (text: string): ReadonlyArray<string> => (String.isEmpty(text) ? [] : String.split(text, ""))

// The fewest single-character insertions, deletions and substitutions that
// turn `a` into `b` (Levenshtein distance), one row of the table at a time.
const editDistance = (a: string, b: string): number => {
  const others = charsOf(b)
  const first: Array.NonEmptyReadonlyArray<number> = Array.makeBy(b.length + 1, (j) => j)
  return Array.lastNonEmpty(
    Array.reduce(charsOf(a), first, (previous, char, i) => nextRow(previous, char, i + 1, others))
  )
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
    Array.some(separators, (separator) => String.endsWith(`${separator}${given}`)(candidate))
  ) {
    return Option.some(1)
  }
  if (Math.abs(candidate.length - given.length) <= limit) {
    const distance = editDistance(given, candidate)
    if (distance <= limit && distance < given.length) {
      return Option.some(1 + distance)
    }
  }
  return given.length >= MIN_CONTAINED && String.includes(given)(candidate) ? Option.some(limit + 2) : Option.none()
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
