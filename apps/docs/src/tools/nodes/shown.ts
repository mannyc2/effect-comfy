/** What the canvas shows: a board, and the way from the one before it. A frame needs the same ones again. */
import { Array, Option, Predicate, Schema } from "effect"
import { type Board, boardOf, type Opened, rooms } from "./board.ts"
import { alone, Chain, print } from "./chain.ts"
import type { NodeCard, NodeIndex } from "./Data.ts"
import { knownOf } from "./known.ts"
import { type Moment, still, wayBetween } from "./motion.ts"

export const Shown = Schema.Struct({
  board: Schema.declare((value): value is Board => Predicate.hasProperty(value, "pills")),
  chain: Chain,
  /** Another one makes another board. */
  version: Schema.String,
  /** The titles of the nodes that someone came by are known. */
  isNamed: Schema.Boolean
})
export type Shown = typeof Shown.Type

export const shownOf = (
  card: NodeCard,
  chain: Chain,
  options: { readonly isNarrow: boolean; readonly opened: Opened | null; readonly index: Option.Option<NodeIndex> }
): Shown => {
  const { index, isNarrow, opened } = options
  return {
    board: boardOf(card, {
      chain,
      opened,
      room: isNarrow ? rooms.narrow : rooms.wide,
      titleOf: knownOf(index).titleOf
    }),
    chain,
    version: Array.join(
      [
        card.name,
        print(chain).chain ?? "",
        `${chain.at}`,
        opened === null ? "" : `${opened.side}/${opened.key}`,
        `${isNarrow}`
      ],
      " "
    ),
    isNamed: chain.nodes.length === 1 || Option.isSome(index)
  }
}

const firsts = new WeakMap<NodeCard, Shown>()
/** What the page shows before anything has changed, which the build writes. */
export const firstOf = (card: NodeCard): Shown => {
  const known =
    firsts.get(card) ?? shownOf(card, alone(card.name), { isNarrow: false, opened: null, index: Option.none() })
  firsts.set(card, known)
  return known
}

type Way = (ms: number) => Moment

const ways = new WeakMap<Board, WeakMap<Board, Way>>()
export const wayOf = (from: Board, to: Board): Way => {
  const known = ways.get(from) ?? new WeakMap<Board, Way>()
  ways.set(from, known)
  const way = known.get(to) ?? wayBetween(from, to)
  known.set(to, way)
  return way
}

const stills = new WeakMap<Board, Moment>()
export const stillOf = (board: Board): Moment => {
  const known = stills.get(board) ?? still(board)
  stills.set(board, known)
  return known
}
