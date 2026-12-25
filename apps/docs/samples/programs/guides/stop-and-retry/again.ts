// @name once.ts
// @away 127.0.0.1:8188 1500 4800
// @talk
import { NodeRuntime, NodeSocket } from "@effect/platform-node"
import { Console, Effect, Layer, Predicate, Schedule } from "effect"
import { FetchHttpClient } from "effect/http"
import { ComfyClient, ComfyError, ComfySchema } from "effect-comfy"
import { picture } from "./workflow.ts"

const Comfy = ComfyClient.layer({
  baseUrl: new URL("http://127.0.0.1:8188"),
  connectTimeout: "1 second",
  checkAfter: "500 millis",
  unreachableAfter: "1 second"
}).pipe(
  Layer.provide([
    FetchHttpClient.layer,
    NodeSocket.layerWebSocketConstructor
  ])
)

const workflow = picture("a rainbow over the mountains")

const program = Effect.gen(function* () {
  const comfy = yield* ComfyClient.ComfyClient
  const promptId = yield* ComfySchema.randomPromptId
  const run = ComfySchema.outputsOf(
    comfy("Run", { workflow, promptId })
  )

  const outputs = yield* run.pipe(
    Effect.tapError((error) => Console.error(error.message)),
    Effect.retry({
      while: (error) =>
        Predicate.isTagged(error, "PromptNotFound") ||
        (Predicate.isTagged(error, "ComfyRequestError") &&
          ComfyError.isTransient(error)),
      schedule: Schedule.spaced("1 second"),
      times: 10
    })
  )
  yield* Console.log(ComfySchema.imagesOf(outputs)[0]?.filename)
})

program.pipe(Effect.provide(Comfy), NodeRuntime.runMain)
