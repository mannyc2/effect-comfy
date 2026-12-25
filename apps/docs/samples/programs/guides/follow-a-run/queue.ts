// @name follow.ts
// @queue
import { NodeRuntime } from "@effect/platform-node"
import { Console, Effect, Stream } from "effect"
import { ComfyClient } from "effect-comfy"
import { Comfy } from "./comfy.ts"
import { picture } from "./workflow.ts"

const workflows = [
  picture("palm trees on an island"),
  picture("a cactus at dusk"),
  picture("a lighthouse in a storm")
]

const program = Effect.gen(function* () {
  const comfy = yield* ComfyClient.ComfyClient
  yield* comfy("QueueStatus").pipe(
    Stream.runForEach(({ pending, running }) =>
      Console.log("runs:", running.length, "wait:", pending.length)
    ),
    Effect.forkChild
  )
  yield* Effect.forEach(
    workflows,
    (workflow) => Stream.runDrain(comfy("Run", { workflow })),
    { concurrency: 3 }
  )
})

program.pipe(Effect.provide(Comfy), NodeRuntime.runMain)
