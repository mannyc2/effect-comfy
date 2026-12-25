/** What runs through wires: the types that someone can have or want, and which of them the templates turn into which. */
import { Array, Option, Order, pipe, Record, String } from "effect"
import { often } from "../nodes/counting.ts"
import type { Entry, NodeIndex } from "../nodes/Data.ts"
import { isOf, isPassing } from "./ways.ts"

/** The nodes that take one type and give another one, as many as the templates have. */
export interface Turn {
  readonly from: string
  readonly to: string
  readonly count: number
}
export interface Types {
  /** What people make things from and into, then what ComfyUI makes them with, and numbers. */
  readonly usual: ReadonlyArray<string>
  /** The others, those that most wires have first. */
  readonly rare: ReadonlyArray<string>
  /** Most often first. */
  readonly turns: ReadonlyArray<Turn>
}

const usual = [
  "IMAGE",
  "MASK",
  "VIDEO",
  "AUDIO",
  "STRING",
  "MESH",
  "MODEL",
  "CLIP",
  "CONDITIONING",
  "LATENT",
  "VAE",
  "GUIDER",
  "SIGMAS",
  "SAMPLER",
  "NOISE",
  "INT",
  "FLOAT",
  "BOOLEAN"
] as const

/** Someone who has nothing yet starts with a node that needs nothing. */
export const nothing = "nothing"

const make = ({ entries, ties }: NodeIndex): Types => {
  const wires = new Map<string, number>()
  for (const [, , , , type, count] of ties) {
    wires.set(type, (wires.get(type) ?? 0) + count)
  }
  const turns = Array.flatMap(entries, (entry): ReadonlyArray<Turn> =>
    entry.nodes === 0 || isPassing(entry)
      ? []
      : Array.flatMap(entry.takes, (from) =>
          Array.map(Array.dedupe(entry.gives), (to) => ({ from, to, count: entry.nodes }))
        )
  )
  return {
    usual,
    rare: Array.map(
      Array.sortWith(
        Array.filter(
          [...wires],
          ([type]) => type !== "*" && !String.includes(type, ",") && !Array.some(usual, (each) => each === type)
        ),
        ([, count]: readonly [string, number]) => -count,
        Order.Number
      ),
      ([type]) => type
    ),
    turns: Array.sort(
      Array.map(Record.values(Array.groupBy(turns, ({ from, to }) => `${from} ${to}`)), (same) => {
        const { from, to } = Array.headNonEmpty(same)
        return { from, to, count: Array.reduce(same, 0, (sum, { count }) => sum + count) }
      }),
      often
    )
  }
}

const all = new WeakMap<NodeIndex, Types>()
export const typesOf = (index: NodeIndex): Types => {
  const known = all.get(index) ?? make(index)
  all.set(index, known)
  return known
}

export interface Picked {
  readonly have?: string | undefined
  readonly want?: string | undefined
}

/** Whether a node takes what someone has, and gives what they want. */
export const goesWith = ({ gives, needs, takes }: Entry, { have, want }: Picked): boolean =>
  (have === undefined || (have === nothing ? needs.length === 0 : Array.some(takes, (type) => isOf(type, have)))) &&
  (want === undefined || Array.some(gives, (type) => isOf(type, want)))

/** How many classes there would be with this type picked as well. */
export const countWith = ({ entries }: NodeIndex, picked: Picked): number =>
  Array.countBy(entries, (entry) => goesWith(entry, picked))

/** What the nodes of the templates make most of one type, or most often make another one from. */
export const mostly = ({ turns }: Types, side: keyof Picked, type: string): ReadonlyArray<string> =>
  pipe(
    turns,
    Array.filter(({ from, to }) => (side === "have" ? from : to) === type),
    Array.take(2),
    Array.map(({ from, to }) => (side === "have" ? to : from))
  )

/** Both sides of the canvas have the same rows, and what is picked is one of them. */
export const rowsOf = (types: Types, { have, want }: Picked): ReadonlyArray<string> =>
  Array.dedupe([
    ...types.usual,
    ...Array.filter(
      Array.getSomes(Array.map([have, want], (type) => Option.fromUndefinedOr(type))),
      (type) => type !== nothing
    )
  ])
