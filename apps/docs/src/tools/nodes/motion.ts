/**
 * The way from one board to the next. The node that someone picks goes to the
 * middle and unfolds, the one that was there folds and stays at the other end
 * of the wire, and what else was around goes back into its socket.
 */
import { Array, Option } from "effect"
import type { Point } from "../../data/Doc.ts"
import { type Board, folded, type More, type Pill } from "./board.ts"

/** An open node, or one that isn't quite. Everything here is measured from the middle of the canvas. */
export interface NodeAt extends Point {
  readonly board: Board
  /** 0 is folded, 1 is open. */
  readonly open: number
  readonly opacity: number
}
export interface PillAt extends Point {
  readonly pill: Pill
  /** 0 is in its socket, 1 is in its place. */
  readonly out: number
}
export interface WireAt {
  readonly id: string
  readonly pill: Pill
  readonly from: Point
  readonly to: Point
  readonly opacity: number
}
export interface Moment {
  readonly nodes: ReadonlyArray<NodeAt>
  readonly pills: ReadonlyArray<PillAt>
  readonly wires: ReadonlyArray<WireAt>
  readonly mores: ReadonlyArray<More & { readonly opacity: number }>
  /** How far the canvas has moved. */
  readonly moved: Point
}

export const duration = 1150

const clamp = (value: number): number => Math.min(1, Math.max(0, value))
const inOut = (share: number): number => {
  const at = clamp(share)
  return at < 0.5 ? 4 * at ** 3 : 1 - (-2 * at + 2) ** 3 / 2
}
const out = (share: number): number => 1 - (1 - clamp(share)) ** 3

const mix = (from: number, to: number, share: number): number => from + (to - from) * share
const between = (from: Point, to: Point, share: number): Point => ({
  x: mix(from.x, to.x, share),
  y: mix(from.y, to.y, share)
})
const plus = (one: Point, other: Point): Point => ({ x: one.x + other.x, y: one.y + other.y })
const minus = (one: Point, other: Point): Point => ({ x: one.x - other.x, y: one.y - other.y })

/** Where a node has its corner when it is the one in the middle. */
const cornerOf = ({ middle, width }: Board): Point => ({ x: -width / 2, y: -middle })

/** Where a wire is on a folded node. */
const endOf = ({ picked, width }: Pill): Point => ({
  x: picked.side === "inputs" ? width : 0,
  y: folded.middle
})

interface Around {
  readonly pills: ReadonlyArray<PillAt>
  readonly wires: ReadonlyArray<WireAt>
}

/** Where a socket is on a node that is as open as that. */
const socketOn = ({ card }: Board, { picked, socket }: Pill, open: number): Point =>
  between({ x: picked.side === "inputs" ? 0 : card.width, y: folded.middle }, socket, open)

/** The nodes around one whose corner is there, each as far out of its socket as `shareOf` says. */
const around = (
  board: Board,
  pills: ReadonlyArray<Pill>,
  { open, ...corner }: Point & { readonly open: number },
  shareOf: (pill: Pill) => number
): Around => {
  const all = Array.map(pills, (pill) => {
    const share = shareOf(pill)
    const socket = plus(corner, socketOn(board, pill, open))
    const end = endOf(pill)
    const at = between(minus(socket, end), plus(corner, pill), share)
    return { pill, share, socket, at, end: plus(at, end) }
  })
  return {
    pills: Array.map(all, ({ at, pill, share }) => ({ ...at, pill, out: share })),
    wires: Array.map(all, ({ end, pill, share, socket }): WireAt => ({
      id: `${board.card.name}/${pill.id}`,
      pill,
      ...(pill.picked.side === "inputs" ? { from: end, to: socket } : { from: socket, to: end }),
      opacity: clamp(share * 2.5)
    }))
  }
}

export const still = (board: Board): Moment => {
  const corner = cornerOf(board)
  return {
    nodes: [{ ...corner, board, open: 1, opacity: 1 }],
    ...around(board, board.pills, { ...corner, open: 1 }, () => 1),
    mores: Array.map(board.mores, (more) => ({ ...more, ...plus(corner, more), opacity: 1 })),
    moved: { x: 0, y: 0 }
  }
}

/** The wire between two boards, as each of them has it. */
interface Link {
  readonly there: Pill
  readonly back: Pill
}
const linkOf = (from: Board, to: Board): Option.Option<Link> =>
  Array.head(
    Array.getSomes(
      Array.map(
        Array.filter(to.pills, ({ picked, state }) => state === "chosen" && picked.name === from.card.name),
        (back) =>
          Option.map(
            Array.findFirst(
              from.pills,
              ({ picked }) =>
                picked.name === to.card.name &&
                picked.side !== back.picked.side &&
                picked.key === back.picked.at &&
                picked.at === back.picked.key
            ),
            (there) => ({ there, back })
          )
      )
    )
  )

const leaves = (ms: number, { order }: Pill): number => 1 - inOut((ms - order * 5) / 300)
const comes = (ms: number, { order }: Pill): number => out((ms - 470 - order * 16) / 420)
const moresOf = (board: Board, corner: Point, opacity: number) =>
  opacity === 0 ? [] : Array.map(board.mores, (more) => ({ ...more, ...plus(corner, more), opacity }))

/** Along the wire that both boards have. */
const along = (from: Board, to: Board, { back, there }: Link) => {
  const [start, end] = [cornerOf(from), cornerOf(to)]
  const [last, first] = [plus(end, back), plus(start, there)]
  const way = { x: (last.x - start.x + end.x - first.x) / 2, y: (last.y - start.y + end.y - first.y) / 2 }

  return (ms: number): Moment => {
    const share = inOut((ms - 40) / 800)
    const [closing, opening] = [1 - inOut(ms / 560), inOut((ms - 240) / 620)]
    const [old, next] = [between(start, last, share), between(first, end, share)]
    const [gone, come] = [
      around(
        from,
        Array.filter(from.pills, ({ id }) => id !== there.id),
        { ...old, open: closing },
        (pill) => leaves(ms, pill)
      ),
      around(
        to,
        Array.filter(to.pills, ({ id }) => id !== back.id),
        { ...next, open: opening },
        (pill) => comes(ms, pill)
      )
    ]
    const ends = [
      plus(old, between(endOf(back), there.socket, closing)),
      plus(next, between(endOf(there), back.socket, opening))
    ] as const
    return {
      nodes: [
        { ...old, board: from, open: closing, opacity: 1 },
        { ...next, board: to, open: opening, opacity: 1 }
      ],
      pills: [...gone.pills, ...come.pills],
      wires: [
        ...gone.wires,
        ...come.wires,
        {
          id: "link",
          pill: { ...back, weight: mix(there.weight, back.weight, share) },
          ...(there.picked.side === "outputs" ? { from: ends[0], to: ends[1] } : { from: ends[1], to: ends[0] }),
          opacity: 1
        }
      ],
      mores: [...moresOf(from, old, 1 - clamp(ms / 160)), ...moresOf(to, next, clamp((ms - 900) / 250))],
      moved: { x: way.x * share, y: way.y * share }
    }
  }
}

const isIn = (pills: ReadonlyArray<Pill>, pill: Pill): boolean => Array.some(pills, ({ id }) => id === pill.id)

/** The same node with other things around it. */
const rearranged = (from: Board, to: Board) => {
  const [start, end] = [cornerOf(from), cornerOf(to)]
  return (ms: number): Moment => {
    const share = inOut(ms / 420)
    const corner = between(start, end, share)

    const moved = Array.map(
      Array.filter(to.pills, (pill) => isIn(from.pills, pill)),
      (pill) =>
        Option.match(
          Array.findFirst(from.pills, ({ id }) => id === pill.id),
          {
            onNone: () => pill,
            onSome: (before) => ({
              ...pill,
              ...between(before, pill, share),
              weight: mix(before.weight, pill.weight, share)
            })
          }
        )
    )
    const parts = [
      around(
        from,
        Array.filter(from.pills, (pill) => !isIn(to.pills, pill)),
        { ...corner, open: 1 },
        (pill) => leaves(ms, pill)
      ),
      around(to, moved, { ...corner, open: 1 }, () => 1),
      around(
        to,
        Array.filter(to.pills, (pill) => !isIn(from.pills, pill)),
        { ...corner, open: 1 },
        (pill) => out((ms - 120 - pill.order * 14) / 380)
      )
    ]
    return {
      nodes: [{ ...corner, board: to, open: 1, opacity: 1 }],
      pills: Array.flatMap(parts, ({ pills }) => pills),
      wires: Array.flatMap(parts, ({ wires }) => wires),
      mores: [...moresOf(from, corner, 1 - clamp(ms / 160)), ...moresOf(to, corner, clamp((ms - 300) / 250))],
      moved: { x: 0, y: 0 }
    }
  }
}

/** To a node that no wire leads to from here. */
const elsewhere = (from: Board, to: Board) => {
  const [start, end] = [cornerOf(from), cornerOf(to)]
  return (ms: number): Moment => {
    const [closing, opening] = [1 - inOut(ms / 360), inOut((ms - 240) / 560)]
    const [gone, come] = [
      around(from, from.pills, { ...start, open: closing }, (pill) => leaves(ms, pill)),
      around(to, to.pills, { ...end, open: opening }, (pill) => comes(ms, pill))
    ]
    return {
      nodes: [
        ...(closing > 0 ? [{ ...start, board: from, open: closing, opacity: clamp(closing * 2) }] : []),
        ...(opening > 0 ? [{ ...end, board: to, open: opening, opacity: clamp(opening * 4) }] : [])
      ],
      pills: [...gone.pills, ...come.pills],
      wires: [...gone.wires, ...come.wires],
      mores: [...moresOf(from, start, 1 - clamp(ms / 160)), ...moresOf(to, end, clamp((ms - 900) / 250))],
      moved: { x: 0, y: 0 }
    }
  }
}

/** What the canvas shows a moment after someone left one board for the other. */
export const wayBetween = (from: Board, to: Board): ((ms: number) => Moment) =>
  from.card.name === to.card.name
    ? rearranged(from, to)
    : Option.match(linkOf(from, to), {
        onNone: () => elsewhere(from, to),
        onSome: (link) => along(from, to, link)
      })
