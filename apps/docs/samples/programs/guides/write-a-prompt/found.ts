// @name picture.ts
import { NodeRuntime, NodeServices } from "@effect/platform-node"
import { Console, Effect, FileSystem } from "effect"
import { ComfyClient, ComfySchema } from "effect-comfy"
import * as Skills from "effect-comfy/skills"
import { paint } from "./workflow.ts"
import { write } from "./write.ts"
import { Writer } from "./writer.ts"

const request = "a red sailboat at sunset"

const program = Effect.gen(function* () {
  const comfy = yield* ComfyClient.ComfyClient
  const fs = yield* FileSystem.FileSystem

  const skill = yield* Effect.fromOption(
    Skills.forWorkflow(paint(request).workflow)
  )
  const text = yield* write(skill, request)
  yield* Console.log(`${skill.frontmatter.name}: ${text}`)

  const outputs = yield* ComfySchema.outputsOf(
    comfy("Run", { workflow: paint(text).workflow })
  )
  for (const image of ComfySchema.imagesOf(outputs)) {
    const bytes = yield* comfy("GetImage", image)
    yield* fs.writeFile(image.filename, bytes)
  }
})

program.pipe(
  Effect.provide([Writer, NodeServices.layer]),
  NodeRuntime.runMain
)
