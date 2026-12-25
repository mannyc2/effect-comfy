/**
 * Puts a node below the one that feeds it, as people do with a loader and its
 * LoRA or a decoder and what saves its picture. It takes the nodes on the
 * longest way through the workflow, which is what makes a picture wide.
 */
import { Array } from "effect"
import type { Bend, Point } from "../../WorkflowView.ts"
import { at } from "../lists.ts"
import { down, left, movedBy, type Part, type Plan, placeOf, spacing, widest, type Wire } from "./graph.ts"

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

// The lowest two that can go below each other and make the longest way shorter.
const pairOf = (stacks: ReadonlyArray<Stack>, wires: ReadonlyArray<Wire>, most: number): Pair | undefined => {
  const next = nextOf(stacks, wires, false)
  const after = lengthsOf(next)
  const before = lengthsOf(nextOf(stacks, wires, true))
  const [ahead, behind] = [(stack: Stack) => after.get(stack) ?? 0, (stack: Stack) => before.get(stack) ?? 0]
  const longest = Array.reduce(stacks, 0, (length, stack) => Math.max(length, ahead(stack)))
  let best: Pair | undefined
  for (const [above, feeds] of next) {
    for (const [below, sources] of feeds) {
      const height = heightWith(above, below, sources.size)
      if (
        height <= most &&
        height < (best?.height ?? Infinity) &&
        behind(above) + ahead(below) > longest - 1 &&
        canStack(above) &&
        canStack(below) &&
        !isAround(next, above, below)
      ) {
        best = { above, below, height }
      }
    }
  }
  return best
}

/**
 * The parts in stacks, after two were put below each other so many times, or
 * until there are no more that are no higher than `height` together.
 */
export const stacksOf = (
  parts: ReadonlyArray<Part>,
  wires: ReadonlyArray<Wire>,
  { height, times }: { readonly height: number; readonly times: number }
): ReadonlyArray<ReadonlyArray<Part>> => {
  let stacks: ReadonlyArray<Stack> = Array.map(parts, (part) => ({ parts: [part], height: part.height }))
  for (let count = 0; count < times; count += 1) {
    const pair = pairOf(stacks, wires, height)
    if (pair === undefined) {
      break
    }
    const { above, below } = pair
    const both = { parts: [...above.parts, ...below.parts], height: pair.height }
    stacks = Array.flatMap(stacks, (stack) => (stack === above ? [both] : stack === below ? [] : [stack]))
  }
  return Array.map(stacks, (stack) => stack.parts)
}

/** The stacks as one part each, in their order, with the wires between those, and how to get a plan of all from one of these. */
export interface Stacked {
  readonly parts: ReadonlyArray<Part>
  /** The part that this one is in, and what else is in that, from the top down. */
  readonly wholeOf: (part: Part) => Part
  readonly within: (whole: Part) => ReadonlyArray<Part>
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

// A part of a stack: the stack as one part, all in it, how far down this one is,
// and the outputs that run into the space above it from what is over it.
interface Layer {
  readonly whole: Part
  readonly parts: ReadonlyArray<Part>
  readonly y: number
  readonly arriving: ReadonlyArray<string>
}

const layersOf = (parts: ReadonlyArray<Part>, wires: ReadonlyArray<Wire>): ReadonlyArray<Layer> => {
  const [first] = parts
  if (first === undefined) {
    return []
  }
  if (parts.length === 1) {
    return [{ whole: first, parts, y: 0, arriving: [] }]
  }
  const own = new Set(parts)
  const [height, tops] = Array.mapAccum(parts, 0, (end, part, index) => {
    const arriving = Array.dedupe(
      Array.map(
        Array.filter(wires, ({ from, to }) => to === part && own.has(from)),
        ({ source }) => source
      )
    )
    const y = index === 0 ? 0 : end + spacing.stack + arriving.length * wireHeight
    return [y + part.height, { y, arriving }] as const
  })
  const whole: Part = { ...first, kind: "Whole", width: widest(parts), height }
  return Array.map(tops, (top) => ({ ...top, whole, parts }))
}

/** Each of these stacks as one part. */
export const stacked = (stacks: ReadonlyArray<ReadonlyArray<Part>>, wires: ReadonlyArray<Wire>): Stacked => {
  const layers = new Map(
    Array.flatMap(stacks, (parts) =>
      Array.map(layersOf(parts, wires), (layer, index) => [at(parts, index) ?? layer.whole, layer] as const)
    )
  )
  const layerOf = (part: Part): Layer => layers.get(part) ?? { whole: part, parts: [part], y: 0, arriving: [] }
  const wholes = new Map(Array.map(Array.fromIterable(layers.values()), ({ parts, whole }) => [whole, parts] as const))
  const isWithin = ({ from, to }: Wire): boolean => layerOf(from).whole === layerOf(to).whole
  return {
    parts: Array.fromIterable(wholes.keys()),
    wholeOf: (part) => layerOf(part).whole,
    within: (whole) => wholes.get(whole) ?? [whole],
    wires: Array.flatMap(wires, (wire) => {
      const [from, to] = [layerOf(wire.from), layerOf(wire.to)]
      return from.whole === to.whole
        ? []
        : [{ ...wire, from: from.whole, out: wire.out + from.y, to: to.whole, into: wire.into + to.y }]
    }),
    spread: (plan) => {
      const cornerOf = (part: Part): Point => {
        const { whole, y } = layerOf(part)
        return movedBy(placeOf(plan, whole), { x: 0, y })
      }
      const ways = Array.map(
        Array.filter(wires, (wire) => isWithin(wire)),
        (wire) => {
          const [from, to] = [cornerOf(wire.from), cornerOf(wire.to)]
          const { arriving, parts: own } = layerOf(wire.to)
          const passed = own.slice(own.indexOf(wire.from), own.indexOf(wire.to))
          const index = arriving.indexOf(wire.source)
          const y = to.y - spacing.stack / 2 - (arriving.length - index) * wireHeight
          const ends = [from.y + wire.out, to.y + wire.into] as const
          return [wire.name, wayDown({ ends, x: [from.x, from.x + widest(passed)] }, y, index)] as const
        }
      )
      return {
        ...plan,
        places: new Map(Array.map(Array.fromIterable(layers.keys()), (part) => [part, cornerOf(part)] as const)),
        ways: new Map([...plan.ways, ...ways])
      }
    }
  }
}
