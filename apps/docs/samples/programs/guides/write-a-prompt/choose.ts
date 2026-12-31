// @name prompt.ts
import { NodeRuntime } from "@effect/platform-node"
import { Console, Effect, Layer } from "effect"
import { ComfyClient, LanguageDecisionModel } from "effect-comfy"
import * as Skills from "effect-comfy/skills"
import { write } from "./write.ts"
import { Writer } from "./writer.ts"

const request = "a wooden sign with the lettering SET SAIL"

const program = Effect.gen(function* () {
  const comfy = yield* ComfyClient.ComfyClient
  const files = yield* comfy("ListModels", {
    folder: "diffusion_models"
  })
  const skill = yield* Effect.fromOption(
    yield* Skills.choose(request, Skills.forModels(files))
  )
  yield* Console.log("for", skill.frontmatter.name)
  yield* Console.log(yield* write(skill, request))
})

const Chooser = LanguageDecisionModel.layer.pipe(
  Layer.provideMerge(Writer)
)

program.pipe(Effect.provide(Chooser), NodeRuntime.runMain)
