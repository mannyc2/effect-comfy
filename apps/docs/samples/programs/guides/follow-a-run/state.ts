// @name follow.ts
// @graph
import { NodeRuntime } from "@effect/platform-node"
import { Console, Effect, Stream, String } from "effect"
import { ComfyClient, PromptState } from "effect-comfy"
import { Comfy } from "./comfy.ts"
import { picture } from "./workflow.ts"

const workflow = picture("palm trees on an island")

const program = Effect.gen(function* () {
  const comfy = yield* ComfyClient.ComfyClient
  const states = PromptState.fold(comfy("Run", { workflow }), {
    workflow
  })
  yield* states.pipe(
    Stream.runForEach(({ currentNodeTitle, overallProgress = 0 }) => {
      const done = Math.round(overallProgress * 24)
      const bar = String.padEnd(String.repeat("█", done), 24, "░")
      return Console.log(bar, currentNodeTitle ?? "")
    })
  )
})

program.pipe(Effect.provide(Comfy), NodeRuntime.runMain)
