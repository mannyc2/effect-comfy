/** The nodes that lead from what someone has to what they want, as the templates go there. */
import { Array, Option, Order, Record, String } from "effect"
import { jsonOf } from "../../value/json.ts"
import type { Chain } from "../nodes/chain.ts"
import { often } from "../nodes/counting.ts"
import type { Entry, Flow, Flows, NodeIndex, Template } from "../nodes/Data.ts"
import { knownOf } from "../nodes/known.ts"

export interface Asked {
  /** The type of what someone has, if they have something. */
  readonly have: string | undefined
  readonly want: string
}

export interface Way extends Chain {
  /** What someone has, and what it is on the way to what they want. */
  readonly types: ReadonlyArray<string>
  /** The input of its first node that the way comes in by. A way from nothing has none. */
  readonly key: string
  /** The output of its last node that the way leaves by. */
  readonly output: number
  /** The templates that go this way, those that are opened most often first. */
  readonly templates: ReadonlyArray<Template>
}

/** A type as a socket has it can be several, such as `INT,FLOAT`. */
export const isOf = (type: string, wanted: string): boolean =>
  type === wanted || String.split(type, ",").includes(wanted)

/** A number that a node takes out of a picture has nothing of the picture any more. */
const isNumber = (type: string): boolean => Array.some(["INT", "FLOAT", "BOOLEAN"], (each) => isOf(type, each))

/** What a node works with, and not on: nobody starts to make a picture with a VAE. */
const isTool = (type: string): boolean =>
  isNumber(type) || Array.contains(["VAE", "NOISE", "SAMPLER", "SIGMAS", "CLIP_VISION", "CONTROL_NET"], type)

/** It gives back what it gets, or saves it, and so it would be on the way to everything. */
export const isPassing = ({ gives, isEnd, takes }: Entry): boolean =>
  isEnd === true || (takes.includes("*") && gives.includes("*"))

const longest = 6
/** Of ways that go by the same types, such as all that only change a picture. */
const alike = 4

/** A step within a template: over a wire of it, or into it. */
interface Hop {
  readonly from: number
  readonly output: number
  readonly to: number
  readonly key: string
  readonly type: string
}
type Found = Omit<Way, "templates">
/** How far someone is on a way. */
interface Going {
  readonly node: number
  readonly path: ReadonlyArray<Hop>
}

/** The shortest ways of one template from each node that a way can start at. */
const waysOf = (
  flow: Flow,
  { have, want }: Asked,
  entryOf: (node: number) => Entry | undefined,
  hops: ReadonlyArray<Hop>
): ReadonlyArray<Found> => {
  const isOpen = (node: number): boolean => {
    const entry = entryOf(node)
    return entry !== undefined && !isPassing(entry)
  }
  const leaving = Array.groupBy(hops, ({ from }) => `${from}`)
  const outOf = (node: number): ReadonlyArray<Hop> => Option.getOrElse(Record.get(leaving, `${node}`), () => [])
  const starts =
    have === undefined
      ? Array.flatMap(flow.nodes, (_, node) => {
          const entry = entryOf(node)
          return entry !== undefined && entry.needs.length === 0 && !Array.every(entry.gives, (type) => isTool(type))
            ? [{ node, key: "" }]
            : []
        })
      : Array.map(
          Array.filter(hops, ({ type }) => isOf(type, have)),
          ({ key, to }) => ({ node: to, key })
        )
  return Array.flatMap(starts, (start) => {
    const seen = new Set([start.node])
    const found: Array<Found> = []
    let level: ReadonlyArray<Going> = [{ node: start.node, path: [] }]
    while (level.length > 0) {
      const next: Array<Going> = []
      for (const { node, path } of level) {
        if (!isOpen(node)) {
          continue
        }
        const last = Array.findFirst(outOf(node), ({ type }) => isOf(type, want))
        if (Option.isSome(last)) {
          const all = [start.node, ...Array.map(path, ({ to }) => to)]
          found.push({
            nodes: Array.map(all, (each) => entryOf(each)?.name ?? ""),
            wires: Array.map(path, ({ key, output }, step) => ({ from: step, output, to: step + 1, key })),
            at: all.length - 1,
            types: Array.dedupeAdjacent([
              ...(have === undefined ? [] : [have]),
              ...Array.map(path, ({ type }) => type),
              want
            ]),
            key: start.key,
            output: last.value.output
          })
          continue
        }
        for (const hop of outOf(node)) {
          // What is still the same has a way of its own, from there.
          const isSame = path.length === 0 && have !== undefined && isOf(hop.type, have)
          const isLost = isTool(hop.type) && !(have !== undefined && isNumber(have))
          if (!isSame && !isLost && path.length + 1 < longest) {
            next.push({ node: hop.to, path: [...path, hop] })
          }
        }
      }
      // Of two ways that are as long, the one by what a node is about: the pictures of a video, not its sound.
      const isAside = ({ path }: Going): number => {
        const hop = path.at(-1)
        return hop === undefined || entryOf(hop.to)?.needs[0]?.[0] === hop.key ? 0 : 1
      }
      level = Array.filter(
        Array.sortWith(next, (each) => isAside(each), Order.Number),
        ({ node }) => {
          const isNew = !seen.has(node)
          seen.add(node)
          return isNew
        }
      )
    }
    return found
  })
}

const nameOf = ({ nodes }: Pick<Way, "nodes">): string => Array.join(nodes, " ")

/** What most templates do comes first. */
export const waysIn = ({ classes, flows }: Flows, index: NodeIndex, asked: Asked, most: number): ReadonlyArray<Way> => {
  const known = knownOf(Option.some(index))
  const entries = Array.map(classes, (name) => Option.getOrUndefined(known.entryOf(name)))
  const all = Array.flatMap(flows, (flow) => {
    const entryOf = (node: number): Entry | undefined =>
      Option.getOrUndefined(
        Array.get(
          entries,
          Option.getOrElse(Array.get(flow.nodes, node), () => -1)
        )
      )
    const nodes = Array.map(flow.nodes, (place) => Option.getOrElse(Array.get(classes, place), () => ""))
    const hops = Array.map(flow.wires, ([from, output, to, key]): Hop => ({
      from,
      output,
      to,
      key,
      type: known.typeOf({ nodes }, { from, output, to, key })
    }))
    return Array.map(
      waysOf(flow, asked, (each) => entryOf(each), hops),
      (way) => ({ way, flow })
    )
  })
  const counted = Array.map(
    Record.values(Array.groupBy(all, ({ way }) => `${nameOf(way)} ${jsonOf([way.wires, way.key, way.output])}`)),
    (same) => {
      const { way } = Array.headNonEmpty(same)
      const templates = Array.dedupe(Array.map(same, ({ flow }) => flow))
      return { ...way, templates, count: templates.length }
    }
  )
  // The same nodes can be connected in several ways, of which one is enough.
  const best = Array.dedupeWith(
    Array.sort(
      counted,
      Order.combine(
        often,
        Order.mapInput(Order.Number, ({ nodes }: (typeof counted)[number]) => nodes.length)
      )
    ),
    (one: Way, other: Way) => nameOf(one) === nameOf(other)
  )
  const routes = new Map<string, number>()
  return Array.take(
    Array.filter(best, ({ types }) => {
      const route = Array.join(types, " ")
      routes.set(route, (routes.get(route) ?? 0) + 1)
      return (routes.get(route) ?? 0) <= alike
    }),
    most
  )
}
