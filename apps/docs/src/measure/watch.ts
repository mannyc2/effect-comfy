/** Times a run as it is heard of. What comes of it is a number for each part, and nothing of what it made. */
import { Array, Option, Record, Schema } from "effect"
import { Cost } from "../data/Collection.ts"
import { samplingsOf, type Api } from "../estimate/settings.ts"
import type { Run } from "../estimate/runs.ts"
import { Heard } from "../run/Heard.ts"

/** What a run is of. */
export const About = Schema.Struct({ workflow: Schema.String, cost: Cost })
export type About = typeof About.Type

/** The first and the last step that a sampler told of. */
interface Steps {
  readonly first: { readonly value: number; readonly at: number }
  readonly last: { readonly value: number; readonly at: number }
}

export interface Watched {
  readonly kept: ReadonlyArray<string>
  readonly ran: ReadonlyArray<string>
  readonly steps: Readonly<Record<string, Steps>>
  readonly seconds: Option.Option<number>
}

export const nothing: Watched = { kept: [], ran: [], steps: {}, seconds: Option.none() }

export const watched = (all: Watched, event: Heard): Watched =>
  Heard.match(event, {
    Queued: () => all,
    Preview: () => all,
    Executed: () => all,
    Cached: ({ nodes }) => ({ ...all, kept: nodes }),
    Executing: ({ nodeId }) => ({ ...all, ran: Array.dedupe([...all.ran, nodeId]) }),
    Progress: ({ at, nodeId, value }) => {
      if (at === undefined) {
        return all
      }
      const now = { value, at }
      const first = Option.match(Record.get(all.steps, nodeId), { onNone: () => now, onSome: (steps) => steps.first })
      return {
        ...all,
        ran: Array.dedupe([...all.ran, nodeId]),
        steps: Record.set(all.steps, nodeId, { first, last: now })
      }
    },
    Succeeded: ({ at }) => ({ ...all, seconds: Option.fromUndefinedOr(at) })
  })

const isLoader = (classType: string): boolean => /Loader/.test(classType)

/** Nothing, if ComfyUI had too much of it from before for its time to say anything. */
export const runOf = (
  { cost, workflow: id }: About,
  workflow: Api,
  { kept, ran, seconds, steps }: Watched
): Option.Option<Run> => {
  const samplers = Array.map(samplingsOf(workflow), ({ nodeId }) => nodeId)
  const loaders = Array.filter(Record.keys(workflow), (node) =>
    Option.exists(Record.get(workflow, node), ({ class_type: classType }) => isLoader(classType))
  )
  const isWhole =
    samplers.length > 0
      ? Array.every(samplers, (node) => Array.contains(ran, node))
      : ran.length > 0 && Array.every(kept, (node) => Array.contains(loaders, node))
  const told = Array.getSomes(Array.map(samplers, (node) => Record.get(steps, node)))
  // The first step has the model's way to the card in it.
  const [count, took] = Array.reduce(told, [0, 0], ([values, times], { first, last }) => [
    values + last.value - first.value,
    times + last.at - first.at
  ])
  return Option.map(
    Option.filter(seconds, () => isWhole),
    (all) => ({
      workflow: id,
      cost,
      seconds: all,
      ...(count > 0 && took > 0 && { step: took / count }),
      isFirst: Array.some(loaders, (node) => Array.contains(ran, node))
    })
  )
}
