/**
 * Puts a node below the one that feeds it, as people do with a loader and its
 * LoRA or a decoder and what saves its picture. It takes the nodes on the
 * longest way through the workflow, which is what makes a picture wide.
 */
import { Array } from "effect"
import type { Bend, Point } from "../../WorkflowView.ts"
import { down, left, movedBy, type Nudges, type Part, type Plan, placeOf, spacing, widest, type Wire } from "./graph.ts"

// The space that each output takes between two nodes when it runs there.
const wireHeight = 7

// Nodes above each other that count as one part.
interface Stack {
  readonly parts: ReadonlyArray<Part>
  readonly height: number
}

const heightWith = (above: Stack, below: Stack, sources: number): number =>
  above.height + below.height + spacing.stack + sources * wireHeight

// The stacks that each one feeds, and how many outputs do.
type Next = ReadonlyMap<Stack, ReadonlyMap<Stack, ReadonlySet<string>>>

const nextOf = (stacks: ReadonlyArray<Stack>, wires: ReadonlyArray<Wire>, back: boolean): Next => {
  const stackOf = new Map(Array.flatMap(stacks, (stack) => Array.map(stack.parts, (part) => [part, stack] as const)))
  const next = new Map(Array.map(stacks, (stack) => [stack, new Map<Stack, Set<string>>()] as const))
  for (const { from, source, to } of wires) {
    const [a, b] = [stackOf.get(back ? to : from), stackOf.get(back ? from : to)]
    if (a !== undefined && b !== undefined && a !== b) {
      const own = next.get(a)
      const sources = own?.get(b) ?? new Set()
      own?.set(b, sources.add(source))
    }
  }
  return next
}

// How wide the longest way from each stack on is, itself included.
const lengthsOf = (next: Next): ReadonlyMap<Stack, number> => {
  const lengths = new Map<Stack, number>()
  // Each comes back after all it feeds.
  const path = [...next.keys()]
  for (let stack = path.pop(); stack !== undefined; stack = path.pop()) {
    const feeds = [...(next.get(stack)?.keys() ?? [])]
    const open = Array.filter(feeds, (each) => !lengths.has(each))
    if (open.length > 0) {
      path.push(stack, ...open)
    } else if (!lengths.has(stack)) {
      const rest = Array.reduce(feeds, 0, (most, each) => Math.max(most, lengths.get(each) ?? 0))
      lengths.set(stack, rest + widest(stack.parts) + spacing.column)
    }
  }
  return lengths
}

// Whether there is another way from one to the other, on which the two would
// close a loop as one part.
const isAround = (next: Next, from: Stack, to: Stack): boolean => {
  const seen = new Set<Stack>()
  const path = Array.filter([...(next.get(from)?.keys() ?? [])], (stack) => stack !== to)
  for (let stack = path.pop(); stack !== undefined; stack = path.pop()) {
    if (stack === to) {
      return true
    }
    if (!seen.has(stack)) {
      seen.add(stack)
      path.push(...(next.get(stack)?.keys() ?? []))
    }
  }
  return false
}

// Nodes and groups can, but not what has its place at one side of all.
const canStack = ({ parts }: Stack): boolean =>
  Array.every(parts, ({ kind, pinned }) => kind !== "Port" && pinned === "No")

interface Pair {
  readonly above: Stack
  readonly below: Stack
  readonly height: number
}

// The lowest two of these that can go below each other.
const lowestPair = (next: Next, isWanted: (pair: Pair) => boolean): Pair | undefined => {
  let best: Pair | undefined
  for (const [above, feeds] of next) {
    for (const [below, sources] of feeds) {
      const pair = { above, below, height: heightWith(above, below, sources.size) }
      if (
        pair.height < (best?.height ?? Infinity) &&
        isWanted(pair) &&
        canStack(above) &&
        canStack(below) &&
        !isAround(next, above, below)
      ) {
        best = pair
      }
    }
  }
  return best
}

// The lowest two that make the longest way shorter.
const pairOnWay = (stacks: ReadonlyArray<Stack>, wires: ReadonlyArray<Wire>, most: number): Pair | undefined => {
  const next = nextOf(stacks, wires, false)
  const after = lengthsOf(next)
  const before = lengthsOf(nextOf(stacks, wires, true))
  const [ahead, behind] = [(stack: Stack) => after.get(stack) ?? 0, (stack: Stack) => before.get(stack) ?? 0]
  const longest = Array.reduce(stacks, 0, (length, stack) => Math.max(length, ahead(stack)))
  return lowestPair(next, ({ above, below, height }) => height <= most && behind(above) + ahead(below) > longest - 1)
}

/** The parts and wires that are left when some nodes are stacked, and how to get a plan of all from one of those. */
export interface Stacked {
  readonly count: number
  readonly parts: ReadonlyArray<Part>
  readonly wires: ReadonlyArray<Wire>
  readonly spread: (plan: Plan) => Plan
}

// How far beside a stack its wires run, and how close to a turn they start to.
const beside = 13
const turn = 16

// The way of a wire from a node to one below it: out, down beside what is
// between, back above where it goes, and down to its socket.
const wayDown = (
  {
    ends,
    x
  }: { readonly ends: readonly [start: number, end: number]; readonly x: readonly [from: number, to: number] },
  y: number,
  index: number
): ReadonlyArray<Bend> => {
  const [start, end] = ends
  const [out, into] = [x[1] + beside + index * 6, x[0] - beside - index * 6]
  return [
    { x: out, y: Math.min(start + turn, (start + y) / 2), angle: down },
    ...(y - start > 44 ? [{ x: out, y: y - turn, angle: down }] : []),
    { x: out - turn, y, angle: left },
    { x: into + turn, y, angle: left },
    ...(end - y > 44 ? [{ x: into, y: y + turn, angle: down }] : []),
    { x: into, y: Math.max(end - turn, (end + y) / 2), angle: down }
  ]
}

/**
 * Stacks the parts that a nudge joins to another. Then it stacks two, so many
 * times or until there are no more to stack, where the two are no higher than
 * `height` together. `count` is how often it did that.
 */
export const stacked = (
  parts: ReadonlyArray<Part>,
  wires: ReadonlyArray<Wire>,
  { height, nudges, times }: { readonly height: number; readonly nudges: Nudges; readonly times: number }
): Stacked => {
  let stacks: ReadonlyArray<Stack> = Array.map(parts, (part) => ({ parts: [part], height: part.height }))
  const join = ({ above, below, height: both }: Pair): void => {
    const joined = { parts: [...above.parts, ...below.parts], height: both }
    stacks = Array.flatMap(stacks, (stack) => (stack === above ? [joined] : stack === below ? [] : [stack]))
  }
  for (const part of parts) {
    const joins = nudges.get(part.id)?.joins
    const pair =
      joins === undefined
        ? undefined
        : lowestPair(nextOf(stacks, wires, false), ({ above, below }) =>
            joins === "Below" ? below.parts[0] === part : above.parts.at(-1) === part
          )
    if (pair !== undefined) {
      join(pair)
    }
  }
  let count = 0
  for (let pair = pairOnWay(stacks, wires, height); count < times && pair !== undefined; count += 1) {
    join(pair)
    pair = pairOnWay(stacks, wires, height)
  }
  const wholes = new Map<Part, { readonly whole: Part; readonly parts: ReadonlyArray<Part>; readonly y: number }>()
  // The outputs that run into the space above a node from the nodes over it.
  const arriving = new Map<Part, ReadonlyArray<string>>()
  for (const stack of stacks) {
    const own = new Set(stack.parts)
    const sourcesOf = (part: Part) =>
      Array.dedupe(
        Array.map(
          Array.filter(wires, ({ from, to }) => to === part && own.has(from)),
          ({ source }) => source
        )
      )
    const [end, tops] = Array.mapAccum(stack.parts, 0, (y, part, index) => {
      const sources = sourcesOf(part)
      arriving.set(part, sources)
      const top = index === 0 ? 0 : y + spacing.stack + sources.length * wireHeight
      return [top + part.height, top] as const
    })
    const [first] = stack.parts
    if (first !== undefined) {
      const whole: Part =
        stack.parts.length === 1 ? first : { ...first, kind: "Whole", width: widest(stack.parts), height: end }
      for (const [part, y] of Array.zip(stack.parts, tops)) {
        wholes.set(part, { whole, parts: stack.parts, y })
      }
    }
  }
  const wholeOf = (part: Part) => wholes.get(part) ?? { whole: part, parts: [part], y: 0 }
  const [between, within] = [
    Array.filter(wires, ({ from, to }) => wholeOf(from).whole !== wholeOf(to).whole),
    Array.filter(wires, ({ from, to }) => wholeOf(from).whole === wholeOf(to).whole)
  ]
  return {
    count,
    parts: Array.dedupe(Array.map(parts, (part) => wholeOf(part).whole)),
    wires: Array.map(between, (wire) => {
      const [from, to] = [wholeOf(wire.from), wholeOf(wire.to)]
      return { ...wire, from: from.whole, out: wire.out + from.y, to: to.whole, into: wire.into + to.y }
    }),
    spread: (plan) => {
      const at = (part: Part): Point => {
        const { whole, y } = wholeOf(part)
        return movedBy(placeOf(plan, whole), { x: 0, y })
      }
      const ways = Array.map(within, (wire) => {
        const [from, to] = [at(wire.from), at(wire.to)]
        const { parts: own } = wholeOf(wire.to)
        const passed = own.slice(own.indexOf(wire.from), own.indexOf(wire.to))
        const index = (arriving.get(wire.to) ?? []).indexOf(wire.source)
        const sources = arriving.get(wire.to)?.length ?? 0
        const y = to.y - spacing.stack / 2 - (sources - index) * wireHeight
        const ends = [from.y + wire.out, to.y + wire.into] as const
        return [wire.name, wayDown({ ends, x: [from.x, from.x + widest(passed)] }, y, index)] as const
      })
      return {
        ...plan,
        places: new Map(Array.map(parts, (part) => [part, at(part)] as const)),
        ways: new Map([...plan.ways, ...ways])
      }
    }
  }
}
