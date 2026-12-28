/** The answers to what someone typed: a few of each area, and first those of the area with the best one. */
import { Array, Option, Order, String } from "effect"
import type { AreaId, Entry } from "./Entry.ts"
import { isFiller, isNamedIn, rank } from "./rank.ts"

export interface Area {
  readonly id: AreaId
  readonly entries: ReadonlyArray<Entry>
}

/** How many there are to see of an area. The first one has room for more, when no other has an answer as good. */
const most = { first: 8, equal: 5, other: 4 }

interface Scored {
  readonly entry: Entry
  readonly score: number
}

const byScore = Order.mapInput(Order.Number, ({ score }: Scored) => score)

export const resultsOf = (typed: string, areas: ReadonlyArray<Area>): ReadonlyArray<Area> => {
  const score = rank(typed)
  const scored = Array.flatMap(areas, ({ entries, id }) => {
    const found = Array.sort(
      Array.flatMap(entries, (entry) => {
        const at = score(entry)
        return Option.isSome(at) ? [{ entry, score: at.value }] : []
      }),
      byScore
    )
    const [best] = found
    return best === undefined ? [] : [{ id, found, best: best.score }]
  })
  const areasByBest = Array.sortWith(scored, ({ best }) => Math.floor(best), Order.Number)
  const [first, second] = areasByBest
  const isAlone = first !== undefined && (second === undefined || Math.floor(first.best) < Math.floor(second.best))
  return Array.map(areasByBest, ({ found, id }, index) => ({
    id,
    entries: Array.map(found.slice(0, index > 0 ? most.other : isAlone ? most.first : most.equal), ({ entry }) => entry)
  }))
}

/** How many words of a text to look at. A message says what it is about at its beginning. */
const longest = 24

/** The words of a text, without the signs around each. */
const wordsIn = (text: string): ReadonlyArray<string> =>
  Array.take(
    Array.filter(
      Array.map(String.split(text, /\s+/), (word) => String.replace(word, /^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "")),
      (word) => String.isNonEmpty(word)
    ),
    longest
  )

export interface Nearest {
  /** The part of the text that finds it. */
  readonly words: string
  readonly areas: ReadonlyArray<Area>
}

/**
 * What the longest part of a text finds, for when nothing has all of it.
 * People paste what ComfyUI told them, with paths and numbers that no page has.
 */
export const nearestOf = (typed: string, areas: ReadonlyArray<Area>): Option.Option<Nearest> => {
  const entries = Array.flatMap(areas, (area) => area.entries)
  const words = Array.map(wordsIn(typed), (word) => ({
    word,
    // One that only fills is in all of them.
    having: isFiller(String.toLowerCase(word)) ? null : new Set(Array.filter(entries, (each) => isNamedIn(each, word)))
  }))
  const haveAll = (part: typeof words): boolean => {
    const [first, ...others] = Array.getSomes(Array.map(part, ({ having }) => Option.fromNullOr(having)))
    return (
      first !== undefined &&
      others.length > 0 &&
      Array.some(Array.fromIterable(first), (each) => Array.every(others, (having) => having.has(each)))
    )
  }
  const parts = Array.flatMap(
    Array.makeBy(Math.max(0, words.length - 2), (index) => words.length - 1 - index),
    (size) => Array.makeBy(words.length - size + 1, (start) => words.slice(start, start + size))
  )
  // A word alone has to be a telling one: the rarest of those that are not short, and of two the longer.
  const alone = Array.sortWith(
    Array.filter(words, ({ having, word }) => having !== null && having.size > 0 && word.length > 4),
    ({ having, word }) => (having?.size ?? 0) - Math.min(word.length, 99) / 100,
    Order.Number
  )
  const ends = (part: typeof words) => part[0]?.having !== null && part.at(-1)?.having !== null
  return Option.map(
    Option.orElse(
      Array.findFirst(parts, (part) => ends(part) && haveAll(part)),
      () => Option.map(Array.head(alone), (one) => [one])
    ),
    (part) => {
      const text = Array.join(
        Array.map(part, ({ word }) => word),
        " "
      )
      return { words: text, areas: resultsOf(text, areas) }
    }
  )
}
