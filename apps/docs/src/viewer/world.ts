/**
 * The one world that a camera flies over: a workflow's canvas, with what is in
 * each subgraph small on the subgraph's node, and so on inward.
 */
import { Array, Option, pipe, Record, String } from "effect"
import type { Turn } from "../run/Recording.ts"
import {
  type Box,
  type Doc,
  edge,
  type Input,
  type Key,
  type Level,
  type Node,
  type Point,
  type Statement,
  type Wire
} from "../data/Doc.ts"

/** Where a canvas is in the world: a point of it is at `x + point.x * scale`, and the same for `y`. */
export interface Place extends Point {
  readonly scale: number
}

export interface Placed {
  readonly level: Level
  readonly place: Place
}

/** What someone looks at: a node, and one of its inputs. */
export interface Focus {
  readonly node: string
  readonly input?: string | undefined
}

/** What the camera shows whole, around its middle. It comes no closer than `most`. */
export interface Frame extends Point {
  readonly width: number
  readonly height: number
  readonly most: number
}

/** A node, the canvas it is on and the lines that write it. */
export interface Found extends Placed {
  readonly node: Node
  readonly statement: Option.Option<{ readonly typescript: Statement; readonly json: Statement }>
}

type Levels = Array.NonEmptyReadonlyArray<Placed>

/** The picture that the workflow made, on the node that shows it. */
export interface Result extends Placed {
  readonly node: string
  readonly href: string
  readonly box: Box
}

/** Everything of a workflow by its id. */
export interface World {
  readonly levels: Levels
  readonly nodes: Readonly<Record<string, Found>>
  /** The inputs of subgraphs' nodes that set an input inside, the outermost first, by the name that `nameOf` gives it. */
  readonly outside: Readonly<Record<string, ReadonlyArray<Key>>>
  readonly result: Option.Option<Result>
}

/** The canvas that a subgraph's node is on. */
const above = (id: string): string =>
  Option.match(String.lastIndexOf(id, ":"), { onNone: () => "", onSome: (end) => String.slice(id, 0, end) })

const origin: Place = { x: 0, y: 0, scale: 1 }

const placeIn = ({ place }: Placed, { box, shown = box }: Level): Place => {
  // Both are the same shape, so what the one is larger by is what the other leaves around it.
  const scale = shown.width / (box.width + 2 * edge)
  return {
    scale: place.scale * scale,
    x: place.x + (shown.x - (box.x - edge) * scale) * place.scale,
    y: place.y + (shown.y - (box.y - edge) * scale) * place.scale
  }
}

const resultOn = (placed: Placed): Option.Option<Result> =>
  Option.map(Option.fromUndefinedOr(placed.level.result), (result) => ({ ...placed, ...result }))

const nameOf = ({ key, node }: Key): string => `${node}/${key}`

const lines = (statements: ReadonlyArray<Statement>) =>
  Record.fromEntries(Array.map(statements, (each) => [each.node, each] as const))

const make = (doc: Doc): World => {
  const [outer, ...inner] = doc.levels
  const first: Levels = [{ level: outer, place: origin }]
  const levels = Array.reduce(inner, first, (placed, level): Levels =>
    Array.append(placed, {
      level,
      place: Option.match(
        Array.findFirst(placed, (each) => each.level.id === above(level.id)),
        { onNone: () => origin, onSome: (outside) => placeIn(outside, level) }
      )
    })
  )
  const { json, typescript } = doc.code

  const [inTypescript, inJson] = [lines(typescript.statements), lines(json.statements)]
  // The canvases come outermost first, and so do the places that show the same value.
  const outside = Array.flatMap(levels, ({ level }) =>
    Array.flatMap(level.nodes, (node) =>
      Array.flatMap(node.inputs, ({ key, sets = [] }) =>
        Array.map(sets, (set): readonly [string, Key] => [nameOf(set), { node: node.id, key }])
      )
    )
  )
  return {
    levels,
    outside: Record.map(
      Array.groupBy(outside, ([name]) => name),
      (places) => Array.map(places, ([, place]) => place)
    ),
    result: Option.firstSomeOf(Array.map(levels, (placed) => resultOn(placed))),
    nodes: Record.fromEntries(
      Array.flatMap(levels, (placed) =>
        Array.map(placed.level.nodes, (node): readonly [string, Found] => [
          node.id,
          {
            ...placed,
            node,
            statement: Option.all({ typescript: Record.get(inTypescript, node.id), json: Record.get(inJson, node.id) })
          }
        ])
      )
    )
  }
}

const made = new WeakMap<Doc, World>()

/** The world of a workflow. It is made once for each. */
export const worldOf = (doc: Doc): World => {
  const world = made.get(doc) ?? make(doc)
  made.set(doc, world)
  return world
}

export const find = (world: World, focus: Focus | null): Option.Option<Found> =>
  Option.flatMap(Option.fromNullOr(focus), ({ node }) => Record.get(world.nodes, node))

export const inputOf = ({ inputs }: Node, key: string | undefined): Option.Option<Input> =>
  Array.findFirst(inputs, (input) => input.key === key)

/** Something to light: a node with one of its inputs, or with all of its wires. */
export interface Lighted {
  readonly found: Found
  readonly input: string | undefined
}

/** Whether a node or a canvas is in a subgraph, however deep. */
export const isIn = (node: string, subgraph: string): boolean => String.startsWith(node, `${subgraph}:`)
export const isAtOrIn = (level: string, outer: string): boolean => outer === "" || level === outer || isIn(level, outer)

/**
 * Where someone on a canvas sees what they look at. A value that a subgraph
 * shows on its outside is on the subgraph's node, for one who is outside of it.
 */
export const seen = (world: World, focus: Focus, level: string): Option.Option<Lighted> => {
  const { input, node } = focus
  const outer = input === undefined ? [] : Option.getOrElse(Record.get(world.outside, `${node}/${input}`), () => [])
  const places = Array.getSomes(
    Array.map([...outer, { node, key: input }], (place) =>
      Option.map(Record.get(world.nodes, place.node), (found): Lighted => ({ found, input: place.key }))
    )
  )
  return Option.orElse(
    Array.findFirst(places, ({ found }) => isAtOrIn(found.level.id, level)),
    () => Array.last(places)
  )
}

/** An input on the outside of a subgraph's node stands for the first one inside that it sets. */
export const meant = (world: World, focus: Focus): Focus =>
  Option.match(
    Option.flatMap(find(world, focus), ({ node }) => inputOf(node, focus.input)),
    {
      onNone: () => focus,
      onSome: ({ sets = [] }) =>
        Option.match(Array.head(sets), { onNone: () => focus, onSome: ({ key, node }) => ({ node, input: key }) })
    }
  )

/** All the inputs that change with this one, because a subgraph has one input for them. */
export const together = (world: World, { input, node }: Focus): ReadonlyArray<Key> =>
  input === undefined
    ? []
    : Option.getOrElse(
        Option.flatMap(
          Option.flatMap(Record.get(world.outside, `${node}/${input}`), (each) => Array.head(each)),
          (outer) =>
            Option.flatMap(Record.get(world.nodes, outer.node), (found) =>
              Option.flatMap(inputOf(found.node, outer.key), ({ sets }) => Option.fromUndefinedOr(sets))
            )
        ),
        () => [{ node, key: input }]
      )

const framed = ({ place }: Pick<Placed, "place">, box: Box, around: number, most: number): Frame => {
  const { scale, x, y } = place
  return {
    x: x + (box.x + box.width / 2) * scale,
    y: y + (box.y + box.height / 2) * scale,
    width: (box.width + 2 * around) * scale,
    height: (box.height + 2 * around) * scale,
    most: most / scale
  }
}

/** All that is on one canvas. */
export const frameOf = (placed: Placed): Frame => framed(placed, placed.level.box, 36, 1)

/** A node with what is around it, as large as the editor shows it. */
export const closeUp = ({ node, place }: Found): Frame => framed({ place }, node.box, 90, 1.1)

/** Just the node. */
export const boxOf = ({ node, place }: Found): Frame => framed({ place }, node.box, 0, 1)

/** The canvas of a subgraph, if it is the node of one. */
export const canvasIn = (world: World, node: string): Option.Option<Placed> =>
  node === "" ? Option.none() : Array.findFirst(world.levels, ({ level }) => level.id === node)

/** The canvas that a node is on, and those that it is in, the outermost first. */
export const pathTo = (world: World, node: string): ReadonlyArray<Placed> =>
  pipe(
    Array.unfold(node, (id) => (id === "" ? Option.none() : Option.some([above(id), above(id)] as const))),
    Array.reverse,
    Array.map((id) => Array.findFirst(world.levels, ({ level }) => level.id === id)),
    Array.getSomes
  )

/** The wires that come to an input, or all that come to a node and leave it. */
export const wiresOf = ({ level, node }: Found, input: string | undefined): ReadonlyArray<Wire> =>
  Array.filter(level.wires, ({ from, to }) =>
    input === undefined ? from.node === node.id || to.node === node.id : to.node === node.id && to.key === input
  )

/** What of a canvas a run has come to, by the ids of its nodes, and those of them that are done. */
export const reachedOn = ({ nodes, wires }: Level, { done, now }: Turn) => {
  const over = new Set(done)
  const [started, ended] = [new Set<string>(), new Set<string>()]
  for (const { id, kind, runs } of nodes) {
    if (runs) {
      if (over.has(id)) {
        ended.add(id)
      }
      if (over.has(id) || now?.node === id) {
        started.add(id)
      }
    } else if (kind === "Subgraph") {
      const isNow = now !== null && isIn(now.node, id)
      if (isNow || Array.some(done, (each) => isIn(each, id))) {
        started.add(id)
        if (!isNow) {
          ended.add(id)
        }
      }
    }
  }
  // What only hands something on is reached with what it hands on. A few can be one after the other.
  const passing = Array.filter(nodes, ({ kind, runs }) => !runs && kind !== "Subgraph")
  for (const { id, kind } of [...passing, ...passing, ...passing]) {
    const isReached =
      kind === "Inputs" ? started.size > 0 : Array.some(wires, ({ from, to }) => to.node === id && ended.has(from.node))
    if (isReached) {
      started.add(id)
      ended.add(id)
    }
  }
  return { started, ended }
}

/** A node's own name on its canvas, as its drawing knows it. */
export const nameOn = (level: Level, node: string): string =>
  level.id === "" ? node : String.slice(node, level.id.length + 1)
