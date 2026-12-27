// @name follow.ts
import { NodeRuntime } from "@effect/platform-node"
import { Console, Effect, Option, Record, Stream } from "effect"
import { ComfyClient, PromptState } from "effect-comfy"
import { Comfy } from "./comfy.ts"
import { picture } from "./workflow.ts"

const workflow = picture("palm trees on an island")

const program = Effect.gen(function* () {
  const comfy = yield* ComfyClient.ComfyClient
  const last = yield* comfy("Run", { workflow }).pipe(
    PromptState.fold(),
    Stream.runLast
  )
  if (
    Option.isSome(last) &&
    PromptState.guards.Succeeded(last.value)
  ) {
    const { nodeMs, timing } = last.value
    yield* Console.log("all of it:", timing?.elapsedMs, "ms")
    for (const [id, ms] of Record.toEntries(nodeMs)) {
      yield* Console.log(workflow[id]?.class_type, ms, "ms")
    }
  }
})

program.pipe(Effect.provide(Comfy), NodeRuntime.runMain)
