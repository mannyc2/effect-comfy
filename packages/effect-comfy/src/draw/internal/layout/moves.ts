/**
 * Small changes to an arrangement, picked at random: a part or a stack goes to
 * another place, or below or above one it has a wire to, or a column goes to the
 * next row. None makes a wire run back. Each gives nothing where it can't be made.
 */
import { Array, Option } from "effect"
import { at } from "../lists.ts"
import type { Arrangement } from "./flow.ts"

/** Gives a whole number from zero that is below `count`. */
export type Random = (count: number) => number

/** What feeds each part, and what each part feeds, by their ids. */
export interface Ties {
  readonly before: ReadonlyMap<string, ReadonlySet<string>>
  readonly after: ReadonlyMap<string, ReadonlySet<string>>
}

/** A part to move, what it is tied to, and what to pick by. */
export interface Move {
  readonly id: string
  readonly ties: Ties
  readonly random: Random
}

type Stack = ReadonlyArray<string>
type Column = ReadonlyArray<Stack>

const inserted = <A>(all: ReadonlyArray<A>, index: number, one: A): ReadonlyArray<A> => [
  ...all.slice(0, index),
  one,
  ...all.slice(index)
]

const replaced = <A>(all: ReadonlyArray<A>, index: number, one: A): ReadonlyArray<A> =>
  Array.map(all, (each, place) => (place === index ? one : each))

const filled = <A>(all: ReadonlyArray<ReadonlyArray<A>>): ReadonlyArray<ReadonlyArray<A>> =>
  Array.filter(all, (each) => each.length > 0)

// What is left without these, with no empty stack, column or row.
const without = (arrangement: Arrangement, ids: Stack): Arrangement =>
  filled(
    Array.map(arrangement, (row) =>
      filled(Array.map(row, (column) => filled(Array.map(column, (stack) => Array.difference(stack, ids)))))
    )
  )

// Where a column is: its row, its place there, and that among all columns.
interface Place {
  readonly row: number
  readonly inRow: number
  readonly column: number
}

// Where a part is: its stack in the column, and how many are above it in that.
interface Spot extends Place {
  readonly stack: number
  readonly depth: number
}

const placesOf = (arrangement: Arrangement): ReadonlyArray<Place> =>
  Array.map(
    Array.flatMap(arrangement, (columns, row) => Array.map(columns, (_, inRow) => ({ row, inRow }))),
    (place, column) => ({ ...place, column })
  )

const columnAt = (arrangement: Arrangement, { inRow, row }: Place): Column =>
  at(at(arrangement, row) ?? [], inRow) ?? []

const spotsOf = (arrangement: Arrangement): ReadonlyMap<string, Spot> =>
  new Map(
    Array.flatMap(placesOf(arrangement), (place) =>
      Array.flatMap(columnAt(arrangement, place), (ids, stack) =>
        Array.map(ids, (id, depth) => [id, { ...place, stack, depth }] as const)
      )
    )
  )

const withColumn = (arrangement: Arrangement, place: Place, column: Column): Arrangement =>
  replaced(arrangement, place.row, replaced(at(arrangement, place.row) ?? [], place.inRow, column))

// This part alone, with all that is stacked with it, or with what is below it there.
const taken = (arrangement: Arrangement, { id, random }: Move): Stack => {
  const ids = Option.getOrElse(
    Array.findFirst(Array.flatten(Array.flatten(arrangement)), (stack) => stack.includes(id)),
    () => [id]
  )
  return ids.length === 1 ? ids : (at([[id], ids, ids.slice(ids.indexOf(id))], random(3)) ?? ids)
}

// What these are tied to on one side, but for each other.
const beside = (ids: Stack, ties: ReadonlyMap<string, ReadonlySet<string>>): ReadonlyArray<string> =>
  Array.difference(
    Array.flatMap(ids, (id) => Array.fromIterable(ties.get(id) ?? [])),
    ids
  )

/** Puts a part in another column, elsewhere in its own, or in a new one. */
export const elsewhere = (arrangement: Arrangement, move: Move): Arrangement | undefined => {
  const { random, ties } = move
  const ids = taken(arrangement, move)
  const rest = without(arrangement, ids)
  const [places, spots] = [placesOf(rest), spotsOf(rest)]
  const columnOf = (id: string): number | undefined => spots.get(id)?.column
  // It can be in the columns from the first up to the last, or in a new one before any of these or the last.
  const first = Array.reduce(beside(ids, ties.before), 0, (most, id) => Math.max(most, (columnOf(id) ?? -1) + 1))
  const last = Array.reduce(beside(ids, ties.after), places.length, (least, id) =>
    Math.min(least, columnOf(id) ?? places.length)
  )
  if (last < first) {
    return undefined
  }
  if (last === first || random(4) === 0) {
    const index = first + random(last - first + 1)
    const [before, after] = [places[index - 1], places[index]]
    // Between two rows it can be at the end of one or at the start of the next.
    const isAtEnd = after === undefined || (before !== undefined && before.row < after.row && random(2) === 0)
    const { inRow, row } = isAtEnd ? { row: before?.row ?? 0, inRow: (before?.inRow ?? -1) + 1 } : after
    return row < rest.length ? replaced(rest, row, inserted(at(rest, row) ?? [], inRow, [ids])) : [[[ids]]]
  }
  const place = at(places, first + random(last - first))
  if (place === undefined) {
    return undefined
  }
  const column = columnAt(rest, place)
  return withColumn(rest, place, inserted(column, random(column.length + 1), ids))
}

/** Stacks a part with one that it has a wire to. */
export const joined = (arrangement: Arrangement, move: Move): Arrangement | undefined => {
  const { random, ties } = move
  const ids = taken(arrangement, move)
  const [before, after] = [beside(ids, ties.before), beside(ids, ties.after)]
  const partner = at([...before, ...after], random(before.length + after.length))
  const rest = without(arrangement, ids)
  const spots = spotsOf(rest)
  const spot = partner === undefined ? undefined : spots.get(partner)
  if (partner === undefined || spot === undefined) {
    return undefined
  }
  const depth = before.includes(partner) ? spot.depth + 1 : spot.depth
  // Whether one is in a column on this side, or in the stack and there above or below.
  const isOn = (side: "Before" | "After", id: string): boolean => {
    const own = spots.get(id)
    return (
      own === undefined ||
      (own.column === spot.column
        ? own.stack === spot.stack && own.depth < depth === (side === "Before")
        : own.column < spot.column === (side === "Before"))
    )
  }
  if (!Array.every(before, (id) => isOn("Before", id)) || !Array.every(after, (id) => isOn("After", id))) {
    return undefined
  }
  const column = columnAt(rest, spot)
  const stack = at(column, spot.stack) ?? []
  return withColumn(rest, spot, replaced(column, spot.stack, [...stack.slice(0, depth), ...ids, ...stack.slice(depth)]))
}

/** Ends a row a column earlier or later, or cuts one in two. */
export const recut = (arrangement: Arrangement, random: Random): Arrangement | undefined => {
  const index = random(arrangement.length)
  const [row = [], next] = [arrangement[index], arrangement[index + 1]]
  const isInTwo = next === undefined || random(4) === 0
  const columns = isInTwo ? row : [...row, ...next]
  const end = isInTwo ? 1 + random(row.length - 1) : row.length + (random(2) === 0 ? 1 : -1)
  return isInTwo && row.length < 2
    ? undefined
    : [
        ...arrangement.slice(0, index),
        ...filled([columns.slice(0, end), columns.slice(end)]),
        ...arrangement.slice(index + (isInTwo ? 1 : 2))
      ]
}
