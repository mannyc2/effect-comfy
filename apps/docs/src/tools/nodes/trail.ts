/**
 * The small graph of a chain: what gives something stands before what takes
 * it. A wire that goes past other nodes has a lane between them.
 */
import { Array, Option, Order } from "effect"
import type { Point } from "../../data/Doc.ts"
import { type Chain, depthsOf, type Wire } from "./chain.ts"

export const small = { height: 24, widest: 176 } as const
const between = { columns: 36, rows: 9 } as const
/** Between the ends of the wires at one node. */
const apart = 4

export interface TrailNode extends Point {
  readonly node: number
  readonly width: number
}
export interface TrailWire {
  readonly path: string
  readonly wire: Wire
}
export interface Trail {
  readonly width: number
  readonly height: number
  readonly nodes: ReadonlyArray<TrailNode>
  readonly wires: ReadonlyArray<TrailWire>
}

/** Something in a column: a node, or a wire on its way past it. */
interface Item {
  readonly id: string
  readonly height: number
  /** What it leads to in the next column. */
  readonly next: ReadonlyArray<string>
}

const mean = (values: ReadonlyArray<number>): number =>
  values.length === 0 ? 0 : Array.reduce(values, 0, (sum, value) => sum + value) / values.length
const sum = (values: ReadonlyArray<number>): number => Array.reduce(values, 0, (all, value) => all + value)

/** The heights of the ends of so many wires at one node, from the top. */
const spread = (count: number, index: number): number => {
  const step = Math.min(apart, (small.height - 8) / Math.max(1, count - 1))
  return (index - (count - 1) / 2) * step
}

const pathOf = (points: ReadonlyArray<Point>): string =>
  Array.join(
    Array.map(points, ({ x, y }, index) => {
      const last = points[index - 1]
      if (last === undefined) {
        return `M${x} ${y}`
      }
      const bend = Math.abs(x - last.x) / 2
      return last.y === y ? `L${x} ${y}` : `C${last.x + bend} ${last.y} ${x - bend} ${y} ${x} ${y}`
    }),
    ""
  )

export const trailOf = (chain: Pick<Chain, "nodes" | "wires">, widthOf: (name: string) => number): Trail => {
  const first = depthsOf(chain)
  const last = Math.max(0, ...first)
  // What gives something to a node far along stands right before it.
  const depths = Array.map(first, (depth, node) => {
    const next = Array.map(
      Array.filter(chain.wires, ({ from }) => from === node),
      ({ to }) => Option.getOrElse(Array.get(first, to), () => depth)
    )
    return next.length === 0 ? depth : Math.max(depth, Math.min(...next) - 1)
  })
  const depthOf = (node: number): number => Option.getOrElse(Array.get(depths, node), () => 0)
  const widths = Array.map(chain.nodes, (name) => Math.min(small.widest, widthOf(name)))

  /** What a wire is in a column: the node that it goes to, or itself on its way there. */
  const at = (wire: Wire, index: number, depth: number): string =>
    depth === depthOf(wire.to) ? `node ${wire.to}` : `wire ${index} ${depth}`
  const columns = Array.makeBy(last + 1, (depth): ReadonlyArray<Item> => [
    ...Array.flatMap(chain.nodes, (_, node) =>
      depthOf(node) === depth
        ? [
            {
              id: `node ${node}`,
              height: small.height,
              next: Array.flatMap(chain.wires, (wire, index) =>
                wire.from === node ? [at(wire, index, depth + 1)] : []
              )
            }
          ]
        : []
    ),
    ...Array.flatMap(chain.wires, (wire, index) =>
      depthOf(wire.from) < depth && depth < depthOf(wire.to)
        ? [{ id: `wire ${index} ${depth}`, height: 3, next: [at(wire, index, depth + 1)] }]
        : []
    )
  ])

  // From the end to the start, each stands at the height of what it leads to.
  const middles = new Map<string, number>()
  const middleOf = (id: string): number => middles.get(id) ?? 0
  for (const column of Array.reverse(columns)) {
    const wanted = Array.sortWith(
      Array.map(column, (item, index) => ({
        item,
        at: mean(Array.map(item.next, (id) => middleOf(id))) + index / 100
      })),
      ({ at: middle }: { readonly at: number }) => middle,
      Order.Number
    )
    const total = sum(Array.map(wanted, ({ item }) => item.height)) + (wanted.length - 1) * between.rows
    let y = mean(Array.map(wanted, ({ at: middle }) => middle)) - total / 2
    for (const { item } of wanted) {
      middles.set(item.id, Math.round(y + item.height / 2))
      y += item.height + between.rows
    }
  }
  const items = Array.flatten(columns)
  const top = Math.min(...Array.map(items, ({ height, id }) => middleOf(id) - height / 2))
  const bottom = Math.max(...Array.map(items, ({ height, id }) => middleOf(id) + height / 2))

  const wide = Array.map(
    Array.makeBy(last + 1, (depth) => depth),
    (depth) => Math.max(0, ...Array.map(widths, (width, node) => (depthOf(node) === depth ? width : 0)))
  )
  const startOf = (depth: number): number => sum(Array.take(wide, depth)) + depth * between.columns
  const nodes = Array.map(widths, (width, node): TrailNode => {
    const depth = depthOf(node)
    const room = Option.getOrElse(Array.get(wide, depth), () => 0) - width
    // Wires leave at the right, so that is where the nodes of a column are in line.
    return {
      node,
      width,
      x: startOf(depth) + (depth === last ? 0 : room),
      y: middleOf(`node ${node}`) - small.height / 2 - top
    }
  })

  /** The wires at one side of a node, in the order of what they come from, or go to. */
  const endOf = (index: number, side: "from" | "to"): number => {
    const node = Option.getOrUndefined(Array.get(chain.wires, index))?.[side]
    const own = Array.sortWith(
      Array.flatMap(chain.wires, (wire, other) => {
        const next = side === "from" ? at(wire, other, depthOf(wire.from) + 1) : `wire ${other} ${depthOf(wire.to) - 1}`
        return wire[side] === node
          ? [{ other, y: middles.get(next) ?? middleOf(`node ${side === "from" ? wire.to : wire.from}`) }]
          : []
      }),
      ({ y }: { readonly y: number }) => y,
      Order.Number
    )
    return spread(own.length, Array.findFirstIndex(own, ({ other }) => other === index).pipe(Option.getOrElse(() => 0)))
  }
  return {
    width: startOf(last) + Option.getOrElse(Array.get(wide, last), () => 0),
    height: bottom - top,
    nodes,
    wires: Array.getSomes(
      Array.map(chain.wires, (wire, index) =>
        Option.map(Option.all([Array.get(nodes, wire.from), Array.get(nodes, wire.to)]), ([source, target]) => {
          const middle = small.height / 2
          const lanes = Array.makeBy(Math.max(1, depthOf(wire.to) - depthOf(wire.from)), (step) => step).slice(1)
          return {
            wire,
            path: pathOf([
              { x: source.x + source.width, y: source.y + middle + endOf(index, "from") },
              ...Array.flatMap(lanes, (step) => {
                const depth = depthOf(wire.from) + step
                const y = middleOf(`wire ${index} ${depth}`) - top
                return [
                  { x: startOf(depth), y },
                  { x: startOf(depth) + Option.getOrElse(Array.get(wide, depth), () => 0), y }
                ]
              }),
              { x: target.x, y: target.y + middle + endOf(index, "to") }
            ])
          }
        })
      )
    )
  }
}
