/** How long each node of a run takes: the recipe's cost, shared out by what its nodes do. Made up, as that is. */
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
