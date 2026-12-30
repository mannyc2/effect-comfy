/**
 * The nodes of a recorded workflow without their settings, and where each is.
 *
 * Where a node is shows in what is above it, which is all that it reads from, and
 * in what is below it, which is all that reads from it. Two workflows are
 * compared by that. An id tells less: ComfyUI's editor keeps it, but a `Graph`
 * numbers its nodes anew each time, or names them after what they do.
 */
import { Array, Order } from "effect"

/** Where a node gets an input from: another node, and which of its outputs. */
export type Link = readonly [source: string, slot: number]

/** What a node is, and what it reads from. */
export interface Wired {
  readonly id: string
  readonly classType: string
  /** The inputs that another node feeds. */
  readonly links: ReadonlyMap<string, Link>
}

/** A node of a shape, and where in it that is. */
export interface Place extends Wired {
  /** Where in the list of its shape. */
  readonly index: number
  /** Larger than that of any node it reads from. */
  readonly rank: number
  /**
   * Numbers that are the same for two nodes, also of two shapes, when they are of one class and have the
   * same above them, the same below them, or both.
   */
  readonly above: number
  readonly below: number
  readonly whole: number
}

/** A node that reads from another. */
export interface Reader {
  readonly id: string
  readonly input: string
  readonly slot: number
}

/**
 * What of a shape doesn't depend on the ids. Two workflows share one when they have the same nodes, in the same order
 * and linked in the same way. A program that gives its nodes new ids in each run has as many shapes as runs, of a few
 * forms.
 */
export interface Form {
  readonly places: ReadonlyArray<Pick<Place, "above" | "below" | "classType" | "rank" | "whole">>
  /** How many nodes of each class there are. */
  readonly counts: ReadonlyMap<string, number>
  /** The classes that have several nodes in the same place. */
  readonly doubled: ReadonlySet<string>
}

/** The nodes of a workflow without their settings. Runs that have the same share one. */
export interface Shape {
  readonly form: Form
  readonly places: ReadonlyArray<Place>
  readonly byId: ReadonlyMap<string, Place>
  /** Which nodes read from each. */
  readonly readers: ReadonlyMap<string, ReadonlyArray<Reader>>
  /** The nodes with each `whole`. */
  readonly alike: ReadonlyMap<number, ReadonlyArray<Place>>
}

/** Gives the same number for the same text. */
export type NumberOf = (text: string) => number

export const numbering = (): NumberOf => {
  const known = new Map<string, number>()
  return (text) => {
    const number = known.get(text) ?? known.size
    known.set(text, number)
    return number
  }
}

/**
 * Works out something for each node once it is known for those that it goes by. It keeps its own list
 * of what is left, as a long chain is deeper than the call stack. In a loop, which ComfyUI refuses,
 * one of them does without.
 */
export const inTurn = (
  ids: Iterable<string>,
  goesBy: (id: string) => ReadonlyArray<string>,
  numberFor: (id: string, known: ReadonlyMap<string, number>) => number
): ReadonlyMap<string, number> => {
  const known = new Map<string, number>()
  const begun = new Set<string>()
  const left = Array.fromIterable(ids)
  for (let id = left.at(-1); id !== undefined; id = left.at(-1)) {
    const missing = begun.has(id) ? [] : Array.filter(goesBy(id), (each) => !begun.has(each))
    begun.add(id)
    if (missing.length > 0) {
      left.push(...missing)
    } else {
      left.pop()
      if (!known.has(id)) {
        known.set(id, numberFor(id, known))
      }
    }
  }
  return known
}

const sorted = (lines: ReadonlyArray<string>): string => Array.join(Array.sort(lines, Order.String), "\n")

/** Which nodes read from each. */
export const readersIn = (nodes: ReadonlyArray<Wired>): ReadonlyMap<string, ReadonlyArray<Reader>> => {
  const readers = new Map<string, Array<Reader>>()
  for (const { id, links } of nodes) {
    for (const [input, [source, slot]] of links) {
      const others = readers.get(source) ?? []
      others.push({ id, input, slot })
      readers.set(source, others)
    }
  }
  return readers
}

const formOf = (nodes: ReadonlyArray<Wired>, readers: Shape["readers"], numberOf: NumberOf): Form => {
  const known = new Map(Array.map(nodes, (node) => [node.id, node]))
  const classOf = (id: string): string => known.get(id)?.classType ?? ""
  const linksOf = (id: string): ReadonlyArray<readonly [string, Link]> => Array.fromIterable(known.get(id)?.links ?? [])
  const readersOf = (id: string): ReadonlyArray<Reader> => readers.get(id) ?? []

  const above = inTurn(
    known.keys(),
    (id) => Array.flatMap(linksOf(id), ([, [source]]) => (known.has(source) ? [source] : [])),
    (id, numbers) =>
      numberOf(
        `above ${classOf(id)}\n${sorted(
          Array.map(linksOf(id), ([input, [source, slot]]) => `${input} ${numbers.get(source) ?? "?"} ${slot}`)
        )}`
      )
  )
  const below = inTurn(
    known.keys(),
    (id) => Array.map(readersOf(id), (reader) => reader.id),
    (id, numbers) =>
      numberOf(
        `below ${classOf(id)}\n${sorted(
          Array.map(readersOf(id), (reader) => `${reader.input} ${numbers.get(reader.id) ?? "?"} ${reader.slot}`)
        )}`
      )
  )
  const ranks = new Map(Array.map(Array.fromIterable(above.keys()), (id, rank) => [id, rank]))
  const places = Array.map(nodes, ({ classType, id }) => {
    const [over, under] = [above.get(id) ?? 0, below.get(id) ?? 0]
    return { classType, rank: ranks.get(id) ?? 0, above: over, below: under, whole: numberOf(`whole ${over} ${under}`) }
  })
  const [counts, taken, doubled] = [new Map<string, number>(), new Set<number>(), new Set<string>()]
  for (const { classType, whole } of places) {
    counts.set(classType, (counts.get(classType) ?? 0) + 1)
    if (taken.has(whole)) {
      doubled.add(classType)
    }
    taken.add(whole)
  }
  return { places, counts, doubled }
}

/** Reads where each node is in a workflow. Only shapes that were read by the same function can be compared. */
export const shaping = (): ((nodes: ReadonlyArray<Wired>) => Shape) => {
  const numberOf = numbering()
  const forms = new Map<string, Form>()
  return (nodes) => {
    const readers = readersIn(nodes)
    const at = new Map(Array.map(nodes, ({ id }, index) => [id, index]))
    let text = ""
    for (const { classType, links } of nodes) {
      text += `\n\n${classType}`
      for (const [input, [source, slot]] of links) {
        text += `\n${input} ${at.get(source) ?? `missing ${source}`} ${slot}`
      }
    }
    const form = forms.get(text) ?? formOf(nodes, readers, numberOf)
    forms.set(text, form)
    const places = Array.flatMap(form.places, (its, index): ReadonlyArray<Place> => {
      const node = nodes[index]
      return node === undefined ? [] : [{ ...its, id: node.id, links: node.links, index }]
    })
    const alike = new Map<number, Array<Place>>()
    for (const place of places) {
      const others = alike.get(place.whole) ?? []
      others.push(place)
      alike.set(place.whole, others)
    }
    return { form, places, byId: new Map(Array.map(places, (place) => [place.id, place])), readers, alike }
  }
}
