/** What the templates connect and set, counted by class. */
import { Array, Option, Order, Record, String } from "effect"
import { ApiWorkflow } from "effect-comfy/workflow"
import type { Value } from "../../data/Doc.ts"
import { isValue } from "../../data/isValue.ts"

/** A wire between two classes. */
export interface Tie {
  readonly from: string
  readonly output: number
  readonly to: string
  readonly key: string
  readonly count: number
}

export interface Counted {
  readonly value: Value
  readonly count: number
}

interface Uses {
  /** How many nodes there are of it, and how many workflows have one. */
  readonly nodes: number
  readonly flows: number
  /** The values of each input, most often first. */
  readonly values: Readonly<Record<string, ReadonlyArray<Counted>>>
  /** How often a wire comes to each input. */
  readonly wired: Readonly<Record<string, number>>
}

export interface Counts {
  readonly uses: Readonly<Record<string, Uses>>
  /** Most often first. */
  readonly ties: ReadonlyArray<Tie>
}

/** What is there most often comes first. */
export const often = Order.flip(Order.mapInput(Order.Number, ({ count }: { readonly count: number }) => count))

/** How often each of them is there. */
export const tally = <A>(all: ReadonlyArray<A>, nameOf: (each: A) => string) =>
  Array.sort(
    Array.map(Record.values(Array.groupBy(all, nameOf)), (same) => ({
      one: Array.headNonEmpty(same),
      count: same.length
    })),
    often
  )

/** The socket of a node that an input is at. One is drawn for all inputs of a list, which are a wire more each. */
export const socketFor = (sockets: ReadonlyArray<string>, key: string): string => {
  const [list, ...rest] = String.split(key, ".")
  return Array.contains(sockets, key) || rest.length === 0
    ? key
    : Option.getOrElse(
        Array.findFirst(sockets, (each) => String.startsWith(each, `${list}.`)),
        () => key
      )
}

/** What the wires of one socket lead to, by the class and its socket. */
export interface End {
  readonly name: string
  readonly at: string
  readonly count: number
}

/** What is connected to an input, or to an output, of a class. */
export const endsAt = (
  ties: ReadonlyArray<Tie>,
  socket:
    | { readonly side: "inputs"; readonly name: string; readonly key: string }
    | { readonly side: "outputs"; readonly name: string; readonly output: number }
): ReadonlyArray<End> =>
  socket.side === "inputs"
    ? Array.map(
        Array.filter(ties, ({ key, to }) => to === socket.name && key === socket.key),
        ({ count, from, output }) => ({ name: from, at: `${output}`, count })
      )
    : Array.map(
        Array.filter(ties, ({ from, output }) => from === socket.name && output === socket.output),
        ({ count, key, to }) => ({ name: to, at: key, count })
      )

/** Counts workflows. Each wire is counted at the socket that its input has on `socketsOf` its class. */
export const countsOf = (
  workflows: ReadonlyArray<ApiWorkflow.ApiWorkflow>,
  socketsOf: (name: string) => ReadonlyArray<string> = () => []
): Counts => {
  const nodes = Array.flatMap(workflows, (workflow, flow) =>
    Array.map(Record.values(workflow), ({ class_type: name, inputs }) => ({ flow, inputs, name, workflow }))
  )
  const inputs = Array.flatMap(nodes, ({ inputs: own, name, workflow }) =>
    Array.map(Record.toEntries(own), ([key, value]) => ({
      name,
      key,
      value,
      source: Option.flatMap(ApiWorkflow.followLink(workflow, value), ({ id, slot }) =>
        Option.map(Record.get(workflow, id), ({ class_type: from }) => ({ from, output: slot }))
      )
    }))
  )
  const ties = Array.getSomes(
    Array.map(inputs, ({ key, name, source }) =>
      Option.map(source, ({ from, output }) => ({ from, output, to: name, key: socketFor(socketsOf(name), key) }))
    )
  )
  const inputsOf = Array.groupBy(inputs, ({ name }) => name)
  return {
    uses: Record.map(
      Array.groupBy(nodes, ({ name }) => name),
      (same, name): Uses => {
        const byKey = Array.groupBy(
          Option.getOrElse(Record.get(inputsOf, name), () => []),
          ({ key }) => key
        )
        return {
          nodes: same.length,
          flows: Array.dedupe(Array.map(same, ({ flow }) => flow)).length,
          values: Record.map(byKey, (each) =>
            Array.map(
              tally(
                Array.filter(
                  Array.map(each, ({ value }) => value),
                  (value) => isValue(value)
                ),
                (value) => `${value}`
              ),
              ({ count, one }): Counted => ({ value: one, count })
            )
          ),
          wired: Record.map(byKey, (each) => Array.filter(each, ({ source }) => Option.isSome(source)).length)
        }
      }
    ),
    ties: Array.map(
      tally(ties, ({ from, key, output, to }) => `${from} ${output} ${to} ${key}`),
      ({ count, one }): Tie => ({ ...one, count })
    )
  }
}
