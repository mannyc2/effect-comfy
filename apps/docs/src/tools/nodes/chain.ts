/** The way that someone walked from node to node: a workflow in the making, which an address can hold. */
import { Array, Option, Record, Schema, String } from "effect"
import type { ApiWorkflow } from "effect-comfy/workflow"

export const Wire = Schema.Struct({
  /** The place of its node in the chain, and the number of the output there. */
  from: Schema.Int,
  output: Schema.Int,
  to: Schema.Int,
  key: Schema.String
})
export type Wire = typeof Wire.Type

export const Chain = Schema.Struct({
  /** The class of each node, in the order in which they came. */
  nodes: Schema.Array(Schema.String),
  wires: Schema.Array(Wire),
  /** The node that someone is at. */
  at: Schema.Int
})
export type Chain = typeof Chain.Type

/** What is connected to the node that someone is at. */
export interface Picked {
  readonly side: "inputs" | "outputs"
  /** The key of the input, or the number of the output, that they pick something for. */
  readonly key: string
  readonly name: string
  /** The number of the output, or the key of the input, on what they pick. */
  readonly at: string
}

export const alone = (name: string): Chain => ({ nodes: [name], wires: [], at: 0 })

const wireText = /^(\d+)\.(\d+)\.(\d+)\.(.+)$/

/** As an address has it, without anything where nobody walked yet. */
export const print = (chain: Chain): { readonly chain?: string; readonly at?: number } =>
  chain.nodes.length === 1
    ? {}
    : {
        chain: Array.join(
          [...chain.nodes, ...Array.map(chain.wires, ({ from, key, output, to }) => `${from}.${output}.${to}.${key}`)],
          "~"
        ),
        at: chain.at
      }

/** Reads an address. One that doesn't lead to this class is of no use, and then the way starts there. */
export const parse = (
  name: string,
  address: { readonly chain?: string | undefined; readonly at?: number | undefined }
): Chain => {
  const parts = Array.filter(String.split(address.chain ?? "", "~"), (part) => part !== "")
  const nodes = Array.filter(parts, (part) => !wireText.test(part))
  const wires = Array.getSomes(
    Array.map(parts, (part) =>
      Option.map(Option.fromNullishOr(wireText.exec(part)), ([, from = "", output = "", to = "", key = ""]) => ({
        from: Number(from),
        output: Number(output),
        to: Number(to),
        key
      }))
    )
  )
  const at = address.at ?? nodes.lastIndexOf(name)
  return nodes[at] === name
    ? { nodes, wires: Array.filter(wires, ({ from, to }) => from < nodes.length && to < nodes.length), at }
    : alone(name)
}

/** The nodes that this one gets something from, directly or by way of others, and itself. */
const before = ({ wires }: Pick<Chain, "wires">, node: number): ReadonlyArray<number> => {
  const seen: Array<number> = [node]
  for (const one of seen) {
    for (const { from, to } of wires) {
      if (to === one && !seen.includes(from)) {
        seen.push(from)
      }
    }
  }
  return seen
}

/** The nodes that hang together with this one. */
const joined = ({ wires }: Pick<Chain, "wires">, node: number): ReadonlyArray<number> => {
  const seen: Array<number> = [node]
  for (const one of seen) {
    for (const { from, to } of wires) {
      for (const [end, other] of [
        [from, to],
        [to, from]
      ] as const) {
        if (end === one && !seen.includes(other)) {
          seen.push(other)
        }
      }
    }
  }
  return seen
}

/** The chain without what nothing connects to the node that someone is at any more. */
const tidied = (chain: Chain): Chain => {
  const kept = Array.sort(joined(chain, chain.at), (a: number, b: number) => (a < b ? -1 : a > b ? 1 : 0))
  const placeOf = (node: number): number => kept.indexOf(node)
  return {
    nodes: Array.getSomes(Array.map(kept, (node) => Array.get(chain.nodes, node))),
    wires: Array.map(
      Array.filter(chain.wires, ({ from }) => kept.includes(from)),
      (wire) => ({ ...wire, from: placeOf(wire.from), to: placeOf(wire.to) })
    ),
    at: placeOf(chain.at)
  }
}

/** The wire that a pick is, if the chain has it already. */
export const wireOf = (chain: Chain, { at, key, name, side }: Picked): Option.Option<Wire> =>
  Array.findFirst(chain.wires, (wire) =>
    side === "inputs"
      ? wire.to === chain.at && wire.key === key && `${wire.output}` === at && chain.nodes[wire.from] === name
      : wire.from === chain.at && `${wire.output}` === key && wire.key === at && chain.nodes[wire.to] === name
  )

/**
 * Connects something to the node that someone is at, and goes there. A node of
 * that class that is in the chain already is taken where it can be: a loader
 * gives its model, its text encoder and its VAE, and one node takes several
 * things. It can't where it would be the same thing for two inputs, where its
 * input is taken, and where the chain would go round in a circle.
 */
export const pick = (chain: Chain, picked: Picked): Chain => {
  const known = Option.getOrUndefined(wireOf(chain, picked))
  if (known !== undefined) {
    return { ...chain, at: picked.side === "inputs" ? known.from : known.to }
  }
  const { at: here, nodes, wires } = chain
  const isInput = picked.side === "inputs"
  const wireTo = (node: number): Wire =>
    isInput
      ? { from: node, output: Number(picked.at), to: here, key: picked.key }
      : { from: here, output: Number(picked.key), to: node, key: picked.at }
  const others = Array.filter(wires, ({ key, to }) => !(isInput && to === here && key === picked.key))
  const isFree = (node: number): boolean => {
    const { from, key, output, to } = wireTo(node)
    return isInput
      ? !Array.some(others, (wire) => wire.from === from && wire.output === output && wire.to === to)
      : !Array.some(others, (wire) => wire.to === to && wire.key === key)
  }
  const there = Array.findFirst(
    Array.makeBy(nodes.length, (node) => node),
    (node) =>
      nodes[node] === picked.name &&
      isFree(node) &&
      (isInput ? !before({ wires: others }, node).includes(here) : !before({ wires: others }, here).includes(node))
  )
  const node = Option.getOrElse(there, () => nodes.length)
  return tidied({
    nodes: node === nodes.length ? [...nodes, picked.name] : nodes,
    wires: [...others, wireTo(node)],
    at: node
  })
}

export const goTo = (chain: Chain, node: number): Chain => ({ ...chain, at: node })

/** A wire at the node that someone is at, and the node at its other end. */
export interface Here extends Picked {
  readonly node: number
}

export const wiresHere = ({ at, nodes, wires }: Chain): ReadonlyArray<Here> =>
  Array.getSomes(
    Array.map(wires, ({ from, key, output, to }): Option.Option<Here> => {
      if (to === at) {
        return Option.map(Array.get(nodes, from), (name) => ({
          side: "inputs",
          key,
          name,
          at: `${output}`,
          node: from
        }))
      }
      return from === at
        ? Option.map(Array.get(nodes, to), (name) => ({ side: "outputs", key: `${output}`, name, at: key, node: to }))
        : Option.none()
    })
  )

/** How many nodes come before each on the longest way to it. */
export const depthsOf = ({ nodes, wires }: Pick<Chain, "nodes" | "wires">): ReadonlyArray<number> => {
  const depths = new Map<number, number>()
  const depthOf = (node: number): number => {
    const known = depths.get(node)
    if (known !== undefined) {
      return known
    }
    // A chain in an address can go round in a circle, though nobody can walk one.
    depths.set(node, 0)
    const depth = Math.max(
      0,
      ...Array.map(
        Array.filter(wires, ({ to }) => to === node),
        ({ from }) => depthOf(from) + 1
      )
    )
    depths.set(node, depth)
    return depth
  }
  return Array.map(nodes, (_, node) => depthOf(node))
}

/** The longest way through a chain: where it starts, and where it ends. */
export const endsOf = (chain: Pick<Chain, "nodes" | "wires">): readonly [start: number, end: number] => {
  const depths = depthsOf(chain)
  const end = Math.max(0, depths.indexOf(Math.max(...depths)))
  const back = (node: number): number =>
    Option.match(
      Array.findFirst(
        chain.wires,
        ({ from, to }) =>
          to === node &&
          Option.getOrElse(Array.get(depths, from), () => 0) === Option.getOrElse(Array.get(depths, node), () => 0) - 1
      ),
      { onNone: () => node, onSome: ({ from }) => back(from) }
    )
  return [back(end), end]
}

/** The inputs that still need a wire. */
export const openInputs = (
  { nodes, wires }: Chain,
  needsOf: (name: string) => ReadonlyArray<readonly [key: string, type: string]>
): ReadonlyArray<{ readonly node: number; readonly name: string; readonly key: string; readonly type: string }> =>
  Array.flatMap(nodes, (name, node) =>
    Array.map(
      Array.filter(needsOf(name), ([key]) => !Array.some(wires, (wire) => wire.to === node && wire.key === key)),
      ([key, type]) => ({ node, name, key, type })
    )
  )

/** The chain as ComfyUI takes a prompt. What no wire brings has the value that the node starts with. */
export const promptOf = (
  { nodes, wires }: Chain,
  valuesOf: (name: string) => Readonly<Record<string, unknown>>
): ApiWorkflow.ApiWorkflow =>
  Record.fromEntries(
    Array.map(nodes, (name, node) => [
      `${node + 1}`,
      {
        class_type: name,
        inputs: {
          ...valuesOf(name),
          ...Record.fromEntries(
            Array.map(
              Array.filter(wires, ({ to }) => to === node),
              ({ from, key, output }) => [key, [`${from + 1}`, output]] as const
            )
          )
        }
      }
    ])
  )
