// @name once.ts
// @talk looks
import { NodeRuntime } from "@effect/platform-node"
import { Console, Effect, Stream } from "effect"
import { ComfyClient, ComfySchema } from "effect-comfy"
import { Comfy } from "./comfy.ts"
import { picture } from "./workflow.ts"

const workflow = picture("a rainbow over the mountains")

const program = Effect.gen(function* () {
  const comfy = yield* ComfyClient.ComfyClient
  const promptId = yield* ComfySchema.randomPromptId

  yield* comfy("QueuePrompt", { workflow, promptId })
  yield* Console.log("queued")
  yield* comfy("QueueStatus").pipe(
    Stream.takeUntil(
      ({ pending, running }) => pending.length + running.length === 0
    ),
    Stream.runDrain
  )
  yield* Console.log("nothing left in the queue")

  const outputs = yield* ComfySchema.outputsOf(
    comfy("Run", { workflow, promptId })
  )
  yield* Console.log(ComfySchema.imagesOf(outputs)[0]?.filename)
})

program.pipe(Effect.provide(Comfy), NodeRuntime.runMain)
