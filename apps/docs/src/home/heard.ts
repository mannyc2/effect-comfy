/** What a program hears of a run, by what it is about: its place in the queue, the nodes, the steps and the file. */
import { Array, Option } from "effect"
import { Output } from "../program/Output.ts"

export interface Heard {
  readonly queued: Option.Option<number>
  readonly nodes: ReadonlyArray<{
    readonly name: string
    readonly type: string
    readonly from: number
    readonly to: number
  }>
  readonly steps: ReadonlyArray<{ readonly at: number; readonly step: number; readonly of: number }>
  readonly file: Option.Option<{ readonly at: number; readonly path: string; readonly href: string }>
  /** How long all of it took, in milliseconds. */
  readonly lasts: number
}

const { Queued, Saved, Stepped, Worked } = Output.guards

export const heardOf = (outputs: ReadonlyArray<Output>): Heard => {
  const lasts = Option.match(Array.last(outputs), { onNone: () => 0, onSome: ({ at }) => at })
  const worked = Array.filter(outputs, (each) => Worked(each))
  return {
    queued: Option.map(
      Array.findFirst(outputs, (each) => Queued(each)),
      ({ at }) => at
    ),
    nodes: Array.flatMap(worked, ({ at, node }, index) =>
      node === undefined
        ? []
        : [
            {
              name: node.name,
              type: node.type,
              from: at,
              to: Option.match(Array.get(worked, index + 1), { onNone: () => lasts, onSome: (next) => next.at })
            }
          ]
    ),
    steps: Array.map(
      Array.filter(outputs, (each) => Stepped(each)),
      ({ at, step, steps }) => ({ at, step, of: steps })
    ),
    file: Option.flatMap(
      Array.findFirst(outputs, (each) => Saved(each)),
      ({ at, href, path }) => Option.map(Option.fromUndefinedOr(href), (known) => ({ at, path, href: known }))
    ),
    lasts
  }
}

/** The same run as far as it was at a moment. */
export const until = (heard: Heard, at: number): Heard => ({
  ...heard,
  queued: Option.filter(heard.queued, (when) => when <= at),
  nodes: Array.map(
    Array.filter(heard.nodes, ({ from }) => from <= at),
    (node) => ({ ...node, to: Math.min(node.to, at) })
  ),
  steps: Array.filter(heard.steps, (step) => step.at <= at),
  file: Option.filter(heard.file, (file) => file.at <= at)
})
