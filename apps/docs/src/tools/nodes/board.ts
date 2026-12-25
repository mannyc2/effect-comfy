/**
 * Where everything is around the node that someone is at: what people connect
 * to its inputs at the left, and where they take its outputs at the right. All
 * of it is measured from the corner of the node.
 */
import { Array, Option } from "effect"
import type { Point } from "../../data/Doc.ts"
import { type Chain, type Here, type Picked, wiresHere } from "./chain.ts"
import type { NodeCard, Socket } from "./Data.ts"

interface Room {
  /** How far the other nodes are away. */
  readonly gap: number
  /** The height that a board always fits in. */
  readonly height: number
}
/** Of a canvas with the width for all of a board, and of one that shows the node, and goes on at both sides. */
export const rooms = {
  wide: { gap: 113, height: 660 },
  narrow: { gap: 50, height: 520 }
} as const satisfies Record<string, Room>
/** The size of a folded node, and where its wires are. */
export const folded = { height: 28, middle: 14, widest: 225 } as const
/** A node that is taller is cut off, as the sheet has all of its values. */
export const tallest = 600

const row = 34
const moreRow = 20
const least = { between: 10, rows: 1 } as const
const usual = 24
/** A node that is, or could be, at the other end of a wire. */
export interface Pill {
  /** What it is on this board, and on the next one while its node is the same. */
  readonly id: string
  readonly picked: Picked
  readonly title: string
  readonly count: number
  readonly x: number
  readonly y: number
  readonly width: number
  /** Where the wire is on the open node. */
  readonly socket: Point
  readonly type: string
  readonly color: string
  /** How heavy the wire is. */
  readonly weight: number
  /** The input that it is about, where its class is at the socket more than once. */
  readonly which: string | undefined
  /** Which one it is at its side, from the top. */
  readonly order: number
  /** `chosen` is in the chain, and `passed` is what could be there instead. Nobody connects what only `fits`. */
  readonly state: "free" | "chosen" | "passed" | "fits"
}

/** How much more people connect to a socket than there is room for. */
export interface More {
  readonly side: Picked["side"]
  readonly key: string
  readonly type: string
  readonly count: number
  readonly x: number
  readonly y: number
  /** All that a page can show of it is there. */
  readonly isOpen: boolean
}

export interface Board {
  readonly card: NodeCard
  /** The place of the node in the chain. */
  readonly node: number
  readonly width: number
  readonly height: number
  readonly pills: ReadonlyArray<Pill>
  readonly mores: ReadonlyArray<More>
  /** The height that is in the middle of the canvas. */
  readonly middle: number
}

/** The socket that someone wants to see more of. */
export interface Opened {
  readonly side: Picked["side"]
  readonly key: string
}

type Wanted = Omit<Pill, "x" | "y" | "weight" | "order" | "which">

interface Group {
  readonly socket: Socket
  readonly all: ReadonlyArray<Wanted>
  readonly shown: number
  readonly most: number
  readonly isOpen: boolean
}

export const idOf = ({ at, key, name, side }: Picked): string => `${side}/${key}/${name}/${at}`

/** Where a value is on its node, for a wire that sets it. */
const rowOf = (card: NodeCard, key: string): Option.Option<Socket> =>
  Option.flatMap(
    Array.findFirst(card.fields, (field) => field.key === key),
    ({ row: place, type }) =>
      Option.map(Option.fromUndefinedOr(place), ({ height, y }) => ({
        key,
        label: key,
        type,
        color: "#a3a3a3",
        at: { x: 0, y: y + height / 2 },
        neighbors: [],
        others: 0
      }))
  )

const wantedAt = (side: Picked["side"], socket: Socket, here: ReadonlyArray<Here>, titleOf: Titles) => {
  const own = Array.filter(here, (each) => each.side === side && each.key === socket.key)
  const isChosen = (picked: Picked): boolean => Array.some(own, (each) => idOf(each) === idOf(picked))
  const wantedOf = (picked: Picked, title: string, width: number, count: number): Wanted => ({
    id: idOf(picked),
    picked,
    title,
    count,
    width,
    socket: socket.at,
    type: socket.type,
    color: socket.color,
    state: isChosen(picked) ? "chosen" : side === "inputs" && own.length > 0 ? "passed" : count === 0 ? "fits" : "free"
  })
  const known = Array.map(socket.neighbors, ({ at, count, name, title, width }) =>
    wantedOf({ side, key: socket.key, name, at }, title, width, count)
  )
  // Someone can get to a node by a wire that is a rare one from its other end.
  const rest = Array.filter(own, (each) => !Array.some(known, ({ id }) => id === idOf(each)))
  return [
    ...known,
    ...Array.map(rest, ({ node: _, ...picked }) => {
      const { title, width } = titleOf(picked.name)
      return wantedOf(picked, title, width, 0)
    })
  ]
}

/** The first of them, and with them what is in the chain. */
const shownOf = ({ all, shown }: Group): ReadonlyArray<Wanted> => {
  const [first, rest] = [Array.take(all, shown), Array.drop(all, shown)]
  const chosen = Array.filter(rest, ({ state }) => state === "chosen")
  const kept = Array.filter(first, ({ state }) => state === "chosen")
  return chosen.length === 0 ? first : [...Array.take(first, Math.max(kept.length, shown - chosen.length)), ...chosen]
}

const hiddenOf = ({ all, shown, socket }: Group): number => socket.others + Math.max(0, all.length - shown)

/** Whether there is more of a socket to show, or less. */
const hasMore = (group: Group): boolean => hiddenOf(group) > 0 || (group.isOpen && group.all.length > least.rows)

const heightOf = (groups: ReadonlyArray<Group>, between: number): number =>
  Array.reduce(
    groups,
    Math.max(0, groups.length - 1) * between,
    (sum, group) => sum + group.shown * row + (hasMore(group) ? moreRow : 0)
  )

interface Most {
  readonly index: number
  readonly count: number
}
const noRoom = Option.getOrUndefined(Option.none<Most>())

/** Gives each socket room for more of what people connect there, the most frequent first, while there is some. */
const filled = (groups: ReadonlyArray<Group>, height: number): ReadonlyArray<Group> => {
  const next = Array.reduce(groups, noRoom, (best, group, index): Most | undefined => {
    const count = group.shown < group.most ? Option.getOrUndefined(Array.get(group.all, group.shown))?.count : undefined
    return count !== undefined && (best === undefined || count > best.count) ? { index, count } : best
  })
  if (next === undefined) {
    return groups
  }
  const more = Array.map(groups, (group, index) =>
    index === next.index ? { ...group, shown: group.shown + 1 } : group
  )
  return heightOf(more, least.between) > height - 40 ? groups : filled(more, height)
}

/** What to call a class, and how wide it is when it is folded. */
export type Titles = (name: string) => { readonly title: string; readonly width: number }

export const boardOf = (
  card: NodeCard,
  options: {
    readonly chain: Chain
    readonly opened: Opened | null
    readonly room: Room
    readonly titleOf: Titles
  }
): Board => {
  const { chain, opened, room, titleOf } = options
  const here = wiresHere(chain)
  const width = card.open.width
  const height = Math.min(card.open.height, tallest)
  // A wide node takes the room from its wires.
  const gap = Math.max(48, room.gap - (width - 280) / 2)
  const highest = Math.max(
    12,
    ...Array.flatMap([...card.inputs, ...card.outputs], ({ neighbors }) => Array.map(neighbors, ({ count }) => count))
  )

  const sideOf = (side: Picked["side"]) => {
    const isLeft = side === "inputs"
    const values = isLeft
      ? Array.getSomes(
          Array.map(
            Array.filter(here, (each) => each.side === side && !Array.some(card.inputs, ({ key }) => key === each.key)),
            ({ key }) => rowOf(card, key)
          )
        )
      : []
    const sockets = Array.filter(
      Array.map([...card[side], ...values], (socket) => ({ socket, all: wantedAt(side, socket, here, titleOf) })),
      ({ all }) => all.length > 0
    )
    const groups = filled(
      Array.map(sockets, ({ all, socket }): Group => {
        const isOpen = opened !== null && opened.side === side && opened.key === socket.key
        return {
          socket,
          all,
          isOpen,
          shown: isOpen ? all.length : Math.min(all.length, least.rows),
          most: sockets.length === 1 ? 10 : 6
        }
      }),
      room.height
    )
    const content = heightOf(groups, 0)
    const between = Math.min(
      usual,
      Math.max(least.between, (room.height - 60 - content) / Math.max(1, groups.length - 1))
    )
    const total = heightOf(groups, between)
    const level = Array.reduce(groups, 0, (sum, { socket }) => sum + socket.at.y) / Math.max(1, groups.length)
    let y = (level + height / 2) / 2 - total / 2
    let order = 0
    const pills: Array<Pill> = []
    const mores: Array<More> = []
    for (const group of groups) {
      const shown = shownOf(group)
      for (const wanted of shown) {
        const isOne = Array.filter(shown, ({ picked }) => picked.name === wanted.picked.name).length === 1
        pills.push({
          ...wanted,
          which: isOne || isLeft ? undefined : wanted.picked.at,
          x: isLeft ? -gap - wanted.width : width + gap,
          y: y + (row - folded.height) / 2,
          weight: 1.25 + (9.75 * wanted.count) / highest,
          order
        })
        order += 1
        y += row
      }
      if (hasMore(group)) {
        const { key, type } = group.socket
        mores.push({ side, key, type, count: hiddenOf(group), x: isLeft ? -gap : width + gap, y, isOpen: group.isOpen })
        y += moreRow
      }
      y += between
    }
    return { pills, mores, top: groups.length === 0 ? 0 : (level + height / 2) / 2 - total / 2, bottom: y - between }
  }
  const [left, right] = [sideOf("inputs"), sideOf("outputs")]
  const [top, bottom] = [Math.min(0, left.top, right.top), Math.max(height, left.bottom, right.bottom)]
  return {
    card,
    node: chain.at,
    width,
    height,
    pills: [...left.pills, ...right.pills],
    mores: [...left.mores, ...right.mores],
    middle: (top + bottom) / 2
  }
}
