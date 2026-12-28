/**
 * Whose each moment of a run was, from what the add-on noted inside ComfyUI.
 *
 * ComfyUI's worker is in one node at a time: the last one that began and has not ended,
 * as a node that made others, or waits for an answer, lets them run meanwhile. So each
 * moment belongs to one node or to none, and together they are all of the run.
 */
import { Array, Option, Order, Record } from "effect"
import type { Inside, Moment, NodeInside } from "../RunInside.ts"

export interface Turn {
  readonly id: string
  readonly node: NodeInside
  readonly at: number
  readonly until: number
}

/** The nodes that ran. The one that began last comes last, and of two at once the shorter one, which is inside the other. */
export const turnsOf = ({ ms, nodes }: Inside): ReadonlyArray<Turn> =>
  Array.sort(
    Array.map(Record.toEntries(nodes), ([id, node]): Turn => {
      // Each time is rounded by itself, so that a node can seem to end after the run.
      const at = Math.min(ms, node.at)
      return { id, node, at, until: node.ms === undefined ? ms : Math.min(ms, at + node.ms) }
    }),
    Order.combine(
      Order.mapInput(Order.Number, (turn: Turn) => turn.at),
      Order.mapInput(Order.Number, (turn: Turn) => -turn.until)
    )
  )

// The pieces of time between all of these moments, in order.
const pieces = (moments: ReadonlyArray<number>): ReadonlyArray<readonly [from: number, until: number]> => {
  const inOrder = Array.sort(Array.dedupe(moments), Order.Number)
  return Array.zip(inOrder, Array.drop(inOrder, 1))
}

export interface Stretch {
  /** The node that the worker was in, or none. */
  readonly id: string | undefined
  readonly from: number
  readonly until: number
}

export const stretchesOf = (turns: ReadonlyArray<Turn>, ms: number): ReadonlyArray<Stretch> =>
  Array.map(pieces([0, ms, ...Array.flatMap(turns, ({ at, until }) => [at, until])]), ([from, until]) => ({
    id: Option.getOrUndefined(Array.findLast(turns, (turn) => turn.at <= from && turn.until >= until))?.id,
    from,
    until
  }))

/** What the worker was busy with in each moment of the nodes, in order. */
export const momentsOf = (inside: Inside): ReadonlyArray<Moment> => {
  const spansOf = Array.groupBy(inside.spans, ({ node }) => node)
  const moments = Array.flatMap(stretchesOf(turnsOf(inside), inside.ms), ({ from, id, until }) => {
    if (id === undefined) {
      return []
    }
    const spans = Array.filter(
      Option.getOrElse(Record.get(spansOf, id), () => []),
      (span) => span.at < until && span.at + span.ms > from
    )
    const edges = Array.flatMap(spans, ({ at, ms }) => [Math.max(from, at), Math.min(until, at + ms)])
    return Array.map(pieces([from, until, ...edges]), ([at, end]): Moment => {
      const busy = Array.findLast(spans, (span) => span.at <= at && span.at + span.ms >= end)
      const what = Option.getOrUndefined(busy)?.what
      return { node: id, what: what === undefined || what === "other" ? "work" : what, at, ms: end - at }
    })
  })
  // A node goes on after another that ran inside it, and one span can end where the next begins.
  const joined: Array<Moment> = []
  for (const moment of moments) {
    const last = joined.at(-1)
    if (last?.node === moment.node && last.what === moment.what && last.at + last.ms === moment.at) {
      joined[joined.length - 1] = { ...last, ms: last.ms + moment.ms }
    } else {
      joined.push(moment)
    }
  }
  return joined
}
