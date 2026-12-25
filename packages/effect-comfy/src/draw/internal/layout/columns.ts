/**
 * Puts parts in columns of a bounded height, each to the right of all that
 * feeds it, as people lay a workflow out by hand. A column that would get too
 * high goes on in the next.
 */
import { Array } from "effect"
import { type Part, spacing, type Wire } from "./graph.ts"

/** The same wire, laid out the other way round. */
export const turnedRound = (wire: Wire): Wire => ({
  ...wire,
  from: wire.to,
  out: wire.into,
  to: wire.from,
  into: wire.out,
  turned: !wire.turned
})

/** The wires with those that would close a loop turned round, found by a walk along them, depth first. */
export const withoutLoops = (parts: ReadonlyArray<Part>, wires: ReadonlyArray<Wire>): ReadonlyArray<Wire> => {
  const leaving = new Map(Array.map(parts, (part) => [part, Array.empty<Wire>()] as const))
  const fed = new Set<Part>()
  for (const wire of wires) {
    leaving.get(wire.from)?.push(wire)
    fed.add(wire.to)
  }
  const state = new Map<Part, "Open" | "Done">()
  const turned = new Set<Wire>()
  // What nothing feeds goes first, so that a loop is cut where it comes back.
  const starts = [...Array.filter(parts, (part) => !fed.has(part)), ...Array.filter(parts, (part) => fed.has(part))]
  for (const start of starts) {
    if (state.has(start)) {
      continue
    }
    state.set(start, "Open")
    const path = [{ part: start, rest: [...(leaving.get(start) ?? [])] }]
    for (let last = path.at(-1); last !== undefined; last = path.at(-1)) {
      const wire = last.rest.shift()
      if (wire === undefined) {
        state.set(last.part, "Done")
        path.pop()
      } else if (state.get(wire.to) === "Open") {
        turned.add(wire)
      } else if (!state.has(wire.to)) {
        state.set(wire.to, "Open")
        path.push({ part: wire.to, rest: [...(leaving.get(wire.to) ?? [])] })
      }
    }
  }
  return Array.map(wires, (wire) => (turned.has(wire) ? turnedRound(wire) : wire))
}

// A part while it waits for its column. Columns count from the side that parts
// are pulled to: `ahead` is what has to be nearer to that side.
interface Waiting {
  readonly part: Part
  readonly ahead: Array<Waiting>
  readonly behind: Array<Waiting>
  open: number
  depth: number
  column: number
}

// How many parts are behind this one at the most, one behind the other.
const measureDepths = (all: ReadonlyArray<Waiting>): void => {
  const open = new Map(Array.map(all, (each) => [each, each.behind.length] as const))
  const ready = Array.filter(all, ({ behind }) => behind.length === 0)
  for (const each of ready) {
    for (const next of each.ahead) {
      next.depth = Math.max(next.depth, each.depth + 1)
      const left = (open.get(next) ?? 0) - 1
      open.set(next, left)
      if (left === 0) {
        ready.push(next)
      }
    }
  }
}

const nearest = ({ ahead }: Waiting): number => Array.reduce(ahead, 0, (most, { column }) => Math.max(most, column + 1))

// Whether one goes before another: what has the longest way still behind it,
// then what can be nearest to the side, then what is highest.
const isBefore = (a: Waiting, b: Waiting): boolean =>
  a.depth !== b.depth
    ? a.depth > b.depth
    : nearest(a) !== nearest(b)
      ? nearest(a) < nearest(b)
      : a.part.height > b.part.height

/**
 * The columns, left to right, none higher than `height` but for one part that
 * is so alone. `pull` is the side parts go to when there is a choice: with
 * `Right` each is near what it feeds, and with `Left` near what feeds it. The
 * wires have no loops.
 */
export const columnsOf = (
  parts: ReadonlyArray<Part>,
  wires: ReadonlyArray<Wire>,
  { height, pull }: { readonly height: number; readonly pull: "Left" | "Right" }
): ReadonlyArray<ReadonlyArray<Part>> => {
  const free = Array.filter(parts, ({ pinned }) => pinned === "No")
  const all = Array.map(free, (part): Waiting => ({ part, ahead: [], behind: [], open: 0, depth: 0, column: -1 }))
  const waiting = new Map(Array.map(all, (each) => [each.part, each] as const))
  for (const { from, to } of wires) {
    const [ahead, behind] = pull === "Right" ? [to, from] : [from, to]
    const [near, far] = [waiting.get(ahead), waiting.get(behind)]
    if (near !== undefined && far !== undefined && near !== far) {
      far.ahead.push(near)
      far.open += 1
      near.behind.push(far)
    }
  }
  measureDepths(all)
  const columns: Array<{ readonly parts: Array<Part>; height: number }> = []
  const ready = new Set(Array.filter(all, ({ open }) => open === 0))
  while (ready.size > 0) {
    const [first, ...others] = ready
    if (first === undefined) {
      break
    }
    const next = Array.reduce(others, first, (best, each) => (isBefore(each, best) ? each : best))
    ready.delete(next)
    const tall = next.part.height
    const isFull = (column: { readonly height: number }) =>
      column.height > 0 && column.height + spacing.part + tall > height
    let index = nearest(next)
    for (let column = columns[index]; column !== undefined && isFull(column); column = columns[index]) {
      index += 1
    }
    while (columns.length <= index) {
      columns.push({ parts: [], height: 0 })
    }
    const column = columns[index]
    if (column !== undefined) {
      column.height += tall + (column.height > 0 ? spacing.part : 0)
      column.parts.push(next.part)
    }
    next.column = index
    for (const each of next.behind) {
      each.open -= 1
      if (each.open === 0) {
        ready.add(each)
      }
    }
  }
  const filled = Array.filter(
    Array.map(columns, (column) => column.parts),
    (column) => column.length > 0
  )
  const pinned = (side: Part["pinned"]) => {
    const own = Array.filter(parts, (part) => part.pinned === side)
    return own.length > 0 ? [own] : []
  }
  return [...pinned("First"), ...(pull === "Right" ? Array.reverse(filled) : filled), ...pinned("Last")]
}
