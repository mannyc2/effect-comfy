/** How long each node of a run takes. For a recipe that nobody measured, its cost is shared out by what its nodes do. */
import { Array, Number, Option, Record } from "effect"
import type { ApiWorkflow } from "effect-comfy/workflow"
import type { Cost, Task } from "../data/Collection.ts"
import type { Take } from "../data/RecipePage.ts"
import { costWith, loadOf, workOf } from "./cost.ts"
import { longestOf, samplingsOf, settingsAt } from "./settings.ts"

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
  workflow: ApiWorkflow.ApiWorkflow,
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
  readonly workflow: ApiWorkflow.ApiWorkflow
  readonly cost: Cost
  readonly takes: ReadonlyArray<Take>
}

const ratio = (to: number, from: number): number => (from === 0 ? 1 : to / from)

/**
 * A measured workflow once it is set to something else. Each sampler makes its
 * own steps, which take their own time, so all of it is worked out node by node.
 */
export const pricedWith = (from: Priced, workflow: ApiWorkflow.ApiWorkflow, task: Task): Priced => {
  // Another sampler can come to have the most steps, so each is compared with itself.
  const settingsIn = (node: string) => [settingsAt(from.workflow, node), settingsAt(workflow, node)] as const
  const cost = Option.match(longestOf(from.workflow), {
    onNone: () => from.cost,
    onSome: ({ nodeId }) => costWith(from.cost, task, ...settingsIn(nodeId))
  })
  const once = ratio(cost.once, from.cost.once)
  const takes = Array.map(from.takes, (take): Take => {
    const { node, seconds, step, steps } = take
    if (step === undefined || steps === undefined) {
      return { ...take, seconds: round(seconds * once) }
    }
    const [before, after] = settingsIn(node)
    const [was, is] = [loadOf(task, before), loadOf(task, after)]
    const count = Math.max(1, Math.round(steps * ratio(is.steps, was.steps)))
    const each = step * ratio(workOf(is), workOf(was))
    return { ...take, seconds: round(seconds + count * each - steps * step), steps: count, step: each }
  })
  const sampling = Array.filter(takes, ({ step }) => step !== undefined)
  const steps = Number.sumAll(Array.map(sampling, (take) => take.steps ?? 0))
  const stepping = Number.sumAll(Array.map(sampling, (take) => (take.step ?? 0) * (take.steps ?? 0)))
  return { workflow, takes, cost: { ...cost, steps, step: steps === 0 ? 0 : stepping / steps } }
}
