/** Which letters of a title are the ones that someone typed. */
import { Array, Option, String } from "effect"
import { wordsOf } from "./rank.ts"

export interface Piece {
  readonly text: string
  readonly isMarked: boolean
}

export const marked = (title: string, typed: string): ReadonlyArray<Piece> => {
  const lower = String.toLowerCase(title)
  const spans = Array.getSomes(
    Array.map(wordsOf(typed), (word) =>
      Option.map(String.indexOf(lower, word), (at) => ({ from: at, to: at + word.length }))
    )
  )
  const isMarked = (at: number) => Array.some(spans, ({ from, to }) => at >= from && at < to)
  return Array.reduce(Array.fromIterable(String.split(title, "")), Array.empty<Piece>(), (pieces, letter, at) => {
    const last = pieces.at(-1)
    return last !== undefined && last.isMarked === isMarked(at)
      ? [...pieces.slice(0, -1), { text: last.text + letter, isMarked: last.isMarked }]
      : [...pieces, { text: letter, isMarked: isMarked(at) }]
  })
}
