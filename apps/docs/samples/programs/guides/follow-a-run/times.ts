// @name follow.ts
import { NodeRuntime } from "@effect/platform-node"
import { Console, Effect, Option, Record, Stream } from "effect"
import { ComfyClient, PromptState } from "effect-comfy"
import { Comfy } from "./comfy.ts"
import { picture } from "./workflow.ts"

const workflow = picture("palm trees on an island")

const program = Effect.gen(function* () {
  const comfy = yield* ComfyClient.ComfyClient
  const states = PromptState.fold(comfy("Run", { workflow }), {
    workflow
  })
  const last = yield* Stream.runLast(states)
  if (Option.isSome(last)) {
    const { elapsedMs, nodeMs = {} } = last.value
    yield* Console.log("all of it:", elapsedMs, "ms")
    for (const [id, ms] of Record.toEntries(nodeMs)) {
      yield* Console.log(workflow[id]?.class_type, ms, "ms")
    }
  }
})

program.pipe(Effect.provide(Comfy), NodeRuntime.runMain)
