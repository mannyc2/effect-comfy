// @name picture.ts
// @graph
import { NodeRuntime, NodeServices } from "@effect/platform-node"
import { Effect, FileSystem } from "effect"
import { ComfyClient, ComfySchema } from "effect-comfy"
import type { PromptElement } from "effect-comfy/workflow"
import { Comfy } from "./comfy.ts"
import * as Nodes from "./nodes.ts"
import { paint } from "./workflow.ts"

const elements: ReadonlyArray<PromptElement.PromptElement> = [
  {
    type: "obj",
    bbox: [430, 670, 550, 790],
    desc: "the sun, low over the water"
  },
  {
    type: "obj",
    bbox: [515, 190, 870, 450],
    desc: "a small boat with one red sail"
  }
]

const program = Effect.gen(function* () {
  const comfy = yield* ComfyClient.ComfyClient
  const fs = yield* FileSystem.FileSystem

  const { workflow } = paint(
    Nodes.Flux3LayoutPrompt({
      prompt: "a red sailboat on the sea at sunset",
      element: elements
    })
  )
  const outputs = yield* ComfySchema.outputsOf(
    comfy("Run", { workflow })
  )
  for (const image of ComfySchema.imagesOf(outputs)) {
    const bytes = yield* comfy("GetImage", image)
    yield* fs.writeFile(image.filename, bytes)
  }
})

program.pipe(
  Effect.provide([Comfy, NodeServices.layer]),
  NodeRuntime.runMain
)
