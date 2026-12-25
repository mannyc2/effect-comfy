/** How long each node of a run takes: the recipe's cost, shared out by what its nodes do. A guess, as that is. */
import { Array, Number, Option, Record } from "effect"
import type { ApiWorkflow } from "effect-comfy/workflow"
import type { Cost } from "../data/Collection.ts"
import type { Take } from "../data/RecipePage.ts"
import { passesOf } from "./passes.ts"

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

const shareIn = (classType: string): Option.Option<number> =>
  Option.map(
    Array.findFirst(shares, ([classes]) => classes.test(classType)),
    ([, share]) => share
  )

const round = (value: number): number => Number.round(value, 3)

export const takesOf = (
  workflow: ApiWorkflow.Nodes,
  order: ReadonlyArray<string>,
  { once, step, steps }: Cost
): ReadonlyArray<Take> => {
  const sampling = Record.fromEntries(
    Array.map(passesOf(workflow), ({ node, steps: own }) => [node, Option.getOrElse(own, () => steps)] as const)
  )
  const nodes = Array.map(order, (node) => {
    const classType = Option.getOrElse(
      Option.map(Record.get(workflow, node), (each) => each.class_type),
      () => ""
    )
    return {
      node,
      once: Option.getOrElse(shareIn(classType), () => 0.05)
    }
  })
  const allOnce = Number.sumAll(Array.map(nodes, (each) => each.once)) || 1
  const allSteps = Number.sumAll(Record.values(sampling)) || 1
  return Array.map(nodes, ({ node, once: share }): Take => {
    const own = Record.get(sampling, node)
    return {
      node,
      seconds: round(
        Option.match(own, {
          onNone: () => (once * share) / allOnce,
          onSome: (count) => (step * steps * count) / allSteps
        })
      ),
      ...Record.getSomes({ steps: Option.map(own, (count) => Math.max(1, Math.round(count))) })
    }
  })
}
