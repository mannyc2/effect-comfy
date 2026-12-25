/** Finds a chain of nodes in the templates: the same classes, connected the same way. */
import { Array, Option } from "effect"
import type { Chain } from "./chain.ts"
import type { Flow, Flows } from "./Data.ts"

/** The nodes in an order in which each hangs on one before it. */
const inOrder = ({ nodes, wires }: Pick<Chain, "nodes" | "wires">): ReadonlyArray<number> => {
  const order: Array<number> = nodes.length === 0 ? [] : [0]
  for (const one of order) {
    for (const { from, to } of wires) {
      for (const [end, other] of [
        [from, to],
        [to, from]
      ] as const) {
        if (end === one && !order.includes(other)) {
          order.push(other)
        }
      }
    }
  }
  return order
}

const holds = (chain: Pick<Chain, "nodes" | "wires">, classes: ReadonlyArray<number>, flow: Flow): boolean => {
  const order = inOrder(chain)
  const has = (from: number, output: number, to: number, key: string): boolean =>
    Array.some(flow.wires, (wire) => wire[0] === from && wire[1] === output && wire[2] === to && wire[3] === key)
  /** The node of the template that each node of the chain is, as far as they are found. */
  const found = new Map<number, number>()
  const find = (step: number): boolean => {
    const node = order[step]
    if (node === undefined) {
      return true
    }
    const own = Array.filter(chain.wires, ({ from, to }) => from === node || to === node)
    return Array.some(flow.nodes, (name, place) => {
      if (name !== classes[node] || Array.contains([...found.values()], place)) {
        return false
      }
      found.set(node, place)
      const isIt =
        Array.every(own, ({ from, key, output, to }) => {
          const [source, target] = [found.get(from), found.get(to)]
          return source === undefined || target === undefined || has(source, output, target, key)
        }) && find(step + 1)
      if (!isIt) {
        found.delete(node)
      }
      return isIt
    })
  }
  return find(0)
}

/** The templates that have the chain, those that are opened most often first. */
export const templatesWith = (
  chain: Pick<Chain, "nodes" | "wires">,
  { classes, flows }: Flows
): ReadonlyArray<Flow> => {
  const own = Option.all(Array.map(chain.nodes, (name) => Array.findFirstIndex(classes, (each) => each === name)))
  return Option.match(own, {
    onNone: () => [],
    onSome: (names) => Array.filter(flows, (flow) => holds(chain, names, flow))
  })
}
