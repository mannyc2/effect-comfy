/** How long each node of a run takes. For a recipe that nobody measured, its cost is shared out by what its nodes do. */
import { Array, Number, Option, Record } from "effect"
import type { ApiWorkflow } from "effect-comfy/workflow"
import type { Cost } from "../data/Collection.ts"
import type { Take } from "../data/RecipePage.ts"
import { samplingsOf } from "./settings.ts"

// How much of the time that runs once a node of such a class has, next to the others.
const shares: ReadonlyArray<readonly [classes: RegExp, share: number]> = [
  [/^VAEDecode|^LTXVAudioVAEDecode/, 6],
  [/^VAEEncode/, 3],
  [/TextEncode|^CLIPText|^TextGenerate/, 4],
  [/CLIPVision|IPAdapter/, 2],
  [/^Save|^CreateVideo/, 1],
  [/Upscale|SeedVR2|Interpolat|RIFE/, 5],
  [/Canny|Depth|Pose|Segment|RemoveBackground|BiRefNet|RMBG/, 3],
  [/Loader|^Load(?:Image|Video|Audio)/, 0.15]
]

// And how much of the time that reading the files takes.
const files: ReadonlyArray<readonly [classes: RegExp, share: number]> = [
  [/^Checkpoint/, 9],
  [/^UNETLoader|^UnetLoader/, 7],
  [/CLIPLoader/, 4],
  [/ControlNetLoader|^ModelPatchLoader/, 2],
  [/^Lora/, 0.5],
  [/^VAELoader|^UpscaleModelLoader|^CLIPVisionLoader|Loader/, 0.4]
]

const shareIn = (all: typeof shares, classType: string): Option.Option<number> =>
  Option.map(
    Array.findFirst(all, ([classes]) => classes.test(classType)),
    ([, share]) => share
  )

const round = (value: number): number => Number.round(value, 3)

export const takesOf = (
  workflow: ApiWorkflow.Nodes,
  order: ReadonlyArray<string>,
  { load, once, step, steps }: Cost
): ReadonlyArray<Take> => {
  const sampling = Record.fromEntries(
    Array.map(samplingsOf(workflow), ({ nodeId, steps: own }) => [nodeId, Option.getOrElse(own, () => steps)] as const)
  )
  const nodes = Array.map(order, (node) => {
    const classType = Option.getOrElse(
      Option.map(Record.get(workflow, node), (each) => each.class_type),
      () => ""
    )
    return {
      node,
      once: Option.getOrElse(shareIn(shares, classType), () => 0.05),
      load: Option.getOrElse(shareIn(files, classType), () => 0)
    }
  })
  const [allOnce, allLoad] = [
    Number.sumAll(Array.map(nodes, (each) => each.once)) || 1,
    Number.sumAll(Array.map(nodes, (each) => each.load)) || 1
  ]
  const allSteps = Number.sumAll(Record.values(sampling)) || 1
  return Array.map(nodes, ({ load: loads, node, once: share }): Take => {
    const own = Record.get(sampling, node)
    return {
      node,
      seconds: round(
        Option.match(own, {
          onNone: () => (once * share) / allOnce,
          onSome: (count) => (step * steps * count) / allSteps
        })
      ),
      ...(loads > 0 && { load: round((load * loads) / allLoad) }),
      ...Record.getSomes({ steps: Option.map(own, (count) => Math.max(1, Math.round(count))) })
    }
  })
}

/** A workflow, and what a run of it costs. */
interface Priced {
  readonly workflow: ApiWorkflow.Nodes
  readonly cost: Cost
}

const ratio = (to: number, from: number): number => (from === 0 ? 1 : to / from)

/** The takes of a measured recipe once it is set to something else: each is as much longer as its part of the cost. */
export const takesWith = (takes: ReadonlyArray<Take>, from: Priced, to: Priced): ReadonlyArray<Take> => {
  const stepsIn = ({ workflow }: Priced) =>
    Record.fromEntries(
      Array.getSomes(
        Array.map(samplingsOf(workflow), ({ nodeId, steps }) => Option.map(steps, (count) => [nodeId, count] as const))
      )
    )
  const [before, after] = [stepsIn(from), stepsIn(to)]
  return Array.map(takes, (take) => {
    const { node, seconds, steps } = take
    if (steps === undefined) {
      return { ...take, seconds: round(seconds * ratio(to.cost.once, from.cost.once)) }
    }
    const more = Option.match(Option.all({ was: Record.get(before, node), is: Record.get(after, node) }), {
      onNone: () => 1,
      onSome: ({ is, was }) => ratio(is, was)
    })
    return {
      ...take,
      seconds: round(seconds * more * ratio(to.cost.step, from.cost.step)),
      steps: Math.max(1, Math.round(steps * more))
    }
  })
}
